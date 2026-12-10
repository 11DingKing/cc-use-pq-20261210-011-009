import { fleet, points } from '../watershed/terrain.js';
import { selected } from './input.js';
import { phaseNames } from './quantities.js';

function checkpoints(trip, events) {
  const expected = [
    ['reserve', '预约', trip.acceptedAt],
    ['draw', '取水', trip.slot + trip.loadMinutes],
    ['deliver', '送达', trip.slot + trip.loadMinutes + trip.route.out.minutes + trip.route.watering],
    ['settle', '回井', trip.until],
  ];
  const rows = new Map(events.map(row => [row.action, row]));
  return expected.map(([action, label, target]) => {
    const actual = rows.get(action);
    return {
      action, label, target, actual: actual?.at ?? null, seq: actual?.seq ?? null,
      amount: actual?.amount ?? null, note: actual?.note ?? null,
      delay: actual ? actual.at - target : null,
    };
  });
}

function measures(trip) {
  const measured = trip.status === 'closed' || trip.status === 'delivered';
  return {
    requested: trip.liters,
    loaded: trip.drawnAt === null ? null : trip.liters,
    received: measured ? trip.actual : null,
    returned: trip.status === 'closed' ? trip.returned : null,
    lost: trip.status === 'closed' ? trip.loss : null,
    onTruck: trip.cargo,
    deficit: measured ? trip.liters - trip.actual : null,
  };
}

function findings(trip, day) {
  if (trip.status === 'cancelled') return [{ kind: 'released', text: '预约已撤回，未扣井水。' }];
  if (trip.status === 'reserved' && day.now > trip.slot + trip.loadMinutes) {
    return [{ kind: 'window', text: '该预约取水窗口已过，井水仍为此趟保留。' }];
  }
  const result = [];
  if (trip.deliveredAt !== null && trip.actual < trip.liters) {
    result.push({ kind: 'short', text: '该地块的实际收水低于预约，未送足部分已恢复可承诺。' });
  }
  if (trip.status === 'closed' && trip.loss) {
    result.push({ kind: 'loss', text: '出井水量中有 ' + trip.loss + ' 升按回井清点归为损耗。' });
  }
  if (trip.status === 'delivered' && trip.at + trip.route.back.minutes > trip.until) {
    result.push({ kind: 'returning', text: '按推荐返程预计晚于预约时段，车辆仍在外。' });
  }
  if (trip.status === 'closed' && trip.at > trip.until) {
    result.push({ kind: 'delay', text: '车辆的实际回井晚于预约时段。' });
  }
  return result;
}

export function settlement(day, id) {
  const trip = selected(day.trips, id, '趟次');
  const events = day.events.filter(row => row.trip === id);
  return {
    id,
    revision: day.revision,
    actualPhase: phaseNames[trip.status],
    vehicle: fleet[trip.vehicle].name,
    plot: points[trip.plot].name,
    route: trip.route.names,
    checkpoints: checkpoints(trip, events),
    amounts: measures(trip),
    findings: findings(trip, day),
    cancelled: events.find(row => row.action === 'cancel') ?? null,
  };
}
