import { plots, station } from '../watershed/terrain.js';
import { ensure } from './input.js';

export const continuing = new Set(['reserved', 'loaded', 'delivered']);
export const phaseNames = {
  reserved: '已预约', loaded: '已取水', delivered: '已送达', closed: '已回井', cancelled: '已撤回',
};
export const actionNames = {
  reserve: '预约补水', cancel: '撤回预约', draw: '井口取水', deliver: '地块实送', settle: '车辆回井',
  object: '异议登记', confirm: '异议核定',
};

export function totals(day) {
  let reserved = 0;
  let onTruck = 0;
  let delivered = 0;
  let lost = 0;
  const area = Object.fromEntries(plots.map(row => [row.id, { promised: 0, delivered: 0 }]));
  for (const trip of Object.values(day.trips)) {
    const row = area[trip.plot];
    if (trip.status === 'reserved') {
      reserved += trip.liters;
      row.promised += trip.liters;
    }
    if (trip.status === 'loaded') row.promised += trip.liters;
    if (trip.status === 'loaded' || trip.status === 'delivered') onTruck += trip.cargo;
    row.delivered += trip.actual;
    delivered += trip.actual;
    lost += trip.loss;
  }
  return {
    stock: day.stock, usable: day.stock - reserved, reserved, onTruck,
    delivered, lost, ledgerWater: day.stock + onTruck + delivered + lost, byPlot: area,
  };
}

export function verifyAmounts(day) {
  const summary = totals(day);
  ensure(summary.usable >= 0, 'stock', '井水不足以履行已有预约', 409);
  if (summary.ledgerWater !== station.water) throw new Error('井水、在途、实送与损耗不守恒');
  for (const plot of plots) {
    const row = summary.byPlot[plot.id];
    if (row.promised < 0 || row.delivered < 0 || row.promised + row.delivered > plot.target) {
      throw new Error('地块实送和承诺超出本日需水');
    }
  }
  return summary;
}

export function shortfall(plot, project) {
  const row = project.byPlot[plot.id];
  return { ...row, open: plot.target - row.promised - row.delivered };
}
