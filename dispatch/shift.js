import { areas, fleet, points, station } from '../watershed/terrain.js';
import { authorizeReservation } from './candidates.js';
import { confirmObjection, raiseObjection } from './audit.js';
import { actionNames, continuing, verifyAmounts } from './quantities.js';
import { ensure, integer, note, revision } from './input.js';

export function freshDay() {
  return { revision: 0, now: 0, stock: station.water, next: 1, nextObjection: 1, trips: {}, events: [] };
}

function runState(trip, needed) {
  ensure(trip.status === needed, 'phase', '本趟状态已变化，请核对办理顺序', 409, { current: trip.status });
}
function atTime(day, raw) {
  return integer(raw.at, '现场分钟', day.now, 1440);
}

const commands = {
  reserve(day, raw) {
    const options = authorizeReservation(day, raw);
    const id = 'T' + String(day.next++).padStart(4, '0');
    const trip = {
      id, plot: options.plot, vehicle: options.vehicle, liters: raw.liters,
      slot: options.at, until: options.end, route: options.route, loadMinutes: options.load,
      status: 'reserved', acceptedAt: day.now, at: day.now, drawnAt: null, deliveredAt: null,
      cargo: 0, actual: 0, returned: 0, loss: 0,
    };
    day.trips[id] = trip;
    return { trip, amount: trip.liters };
  },
  cancel(day, raw, trip) {
    runState(trip, 'reserved');
    atTime(day, raw);
    trip.status = 'cancelled';
    return { trip, amount: trip.liters };
  },
  draw(day, raw, trip) {
    runState(trip, 'reserved');
    atTime(day, raw);
    ensure(raw.at >= trip.slot && raw.at <= trip.slot + trip.loadMinutes,
      'slot', '未到取水窗口或预约已过时，需撤回再约', 409, { from: trip.slot, to: trip.slot + trip.loadMinutes });
    const busy = Object.values(day.trips).find(row => row.vehicle === trip.vehicle && row.id !== trip.id
      && continuing.has(row.status) && row.status !== 'reserved');
    ensure(!busy, 'occupied', '车辆仍承担上一趟补水', 409, { trip: busy?.id });
    ensure(day.stock >= trip.liters, 'stock', '井边实物不足', 409);
    trip.drawnAt = raw.at;
    trip.cargo = trip.liters;
    day.stock -= trip.liters;
    trip.status = 'loaded';
    return { trip, amount: trip.liters };
  },
  deliver(day, raw, trip) {
    runState(trip, 'loaded');
    const at = atTime(day, raw);
    const actual = integer(raw.actual, '交收水量', 0, trip.cargo);
    ensure(at >= trip.drawnAt + trip.route.out.minutes, 'early', '预计尚未到达地块', 409,
      { earliest: trip.drawnAt + trip.route.out.minutes });
    trip.status = 'delivered';
    trip.actual = actual;
    trip.cargo -= actual;
    trip.deliveredAt = at;
    return { trip, amount: actual };
  },
  settle(day, raw, trip) {
    runState(trip, 'delivered');
    const at = atTime(day, raw);
    trip.settledAt = at;
    ensure(at >= trip.deliveredAt + trip.route.back.minutes, 'early', '预计尚未返回井口', 409,
      { earliest: trip.deliveredAt + trip.route.back.minutes });
    const back = integer(raw.back, '回井水量', 0, trip.cargo);
    trip.returned = back;
    trip.loss = trip.cargo - back;
    trip.status = 'closed';
    trip.cargo = 0;
    day.stock += back;
    return { trip, amount: back };
  },
  object(day, raw, trip) {
    atTime(day, raw);
    const objection = raiseObjection(trip, raw, day);
    return { trip, amount: null, objection };
  },
  confirm(day, raw, trip) {
    atTime(day, raw);
    const objection = confirmObjection(trip, raw, day);
    return { trip, amount: null, objection };
  },
};

export function record(input, raw) {
  revision(raw.revision, input.revision);
  ensure(Object.hasOwn(commands, raw.action), 'action', '不支持这项办理', 404);
  const reason = note(raw.note);
  const trip = raw.action === 'reserve' ? undefined : Object.hasOwn(input.trips, raw.id) && input.trips[raw.id];
  ensure(raw.action === 'reserve' || trip, 'trip', '找不到该趟补水任务', 404);

  const day = structuredClone(input);
  const outcome = commands[raw.action](day, raw, trip ? day.trips[trip.id] : undefined);
  const { trip: changed, amount, objection } = outcome;
  day.revision++;
  day.now = raw.action === 'reserve' ? day.now : raw.at;
  changed.at = day.now;
  if (raw.action === 'draw') changed.drawnRevision = day.revision;
  if (raw.action === 'deliver') changed.deliveredRevision = day.revision;
  if (raw.action === 'settle') changed.settledRevision = day.revision;
  const report = verifyAmounts(day);
  const entry = {
    seq: day.revision, trip: changed.id, action: raw.action, label: actionNames[raw.action], at: day.now,
    plot: points[changed.plot].name, vehicle: fleet[changed.vehicle].name,
    amount, status: changed.status, note: reason, available: report.usable,
    inTransit: report.onTruck, accounted: report.ledgerWater,
  };
  day.events.push(entry);
  return { day, receipt: { revision: day.revision, id: changed.id,
    plot: areas[changed.plot].id, status: changed.status, event: entry,
    ...(objection ? { objection } : {}) } };
}
