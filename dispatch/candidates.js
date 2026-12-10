import { areas, fleet, plots, points, station, vehicles } from '../watershed/terrain.js';
import { itinerary } from '../watershed/pathfinder.js';
import { ensure, integer, selected } from './input.js';
import { continuing, shortfall, totals } from './quantities.js';

function timeRange(day, vehicle, from, travel) {
  const prior = Object.values(day.trips).filter(trip =>
    trip.vehicle === vehicle.id && continuing.has(trip.status));
  const blocked = prior.find(trip => trip.status !== 'reserved');
  if (blocked) return { reason: 'out', conflict: blocked.id };

  const load = 6;
  const rounds = travel.elapsed + load;
  const between = prior.toSorted((a, b) => a.slot - b.slot);
  let at = from;
  for (const trip of between) {
    if (at + rounds <= trip.slot) break;
    if (at < trip.until) at = trip.until;
  }
  return { at, end: at + rounds, load, rounds, conflict: at !== from ?
    between.find(trip => from < trip.until && trip.slot < from + rounds)?.id : undefined };
}

export function quote(day, options, accounting = totals(day)) {
  const plot = selected(areas, options.plot, '地块');
  const vehicle = selected(fleet, options.vehicle, '车辆');
  const from = integer(options.from, '取水时段', day.now, 1440);
  const demand = shortfall(plot, accounting);
  const capacity = Math.min(demand.open, vehicle.tank, accounting.usable);
  const route = itinerary(plot, vehicle);
  const common = { plot: plot.id, name: points[plot.id].name, vehicle: vehicle.id, demand,
    capacity, minimum: Math.min(plot.minimum, demand.open), cutoff: Math.min(plot.before, station.close) };
  if (!route) return { ...common, reason: 'route' };
  if (!demand.open) return { ...common, reason: 'met' };
  if (capacity < common.minimum) return { ...common, reason: 'water', route };
  const range = timeRange(day, vehicle, from, route);
  if (range.reason) return { ...common, ...range, route };
  if (range.at + range.load + route.out.minutes > plot.before || range.end > station.close) {
    return { ...common, ...range, reason: 'late', route };
  }
  return { ...common, ...range, route, reason: null };
}

export function allocation(day, from = day.now) {
  integer(from, '取水时段', day.now, 1440);
  const accounting = totals(day);
  const candidates = plots.flatMap(plot => vehicles.map(vehicle =>
    quote(day, { plot: plot.id, vehicle: vehicle.id, from }, accounting)));
  const viable = candidates.filter(row => !row.reason).sort((a, b) =>
    areas[b.plot].dryness - areas[a.plot].dryness || a.at - b.at
    || b.capacity - a.capacity || a.end - b.end || a.vehicle.localeCompare(b.vehicle));
  return { revision: day.revision, from, recommendation: viable[0] ?? null, choices: candidates };
}

export function authorizeReservation(day, raw) {
  const quoteAt = quote(day, { plot: raw.plot, vehicle: raw.vehicle, from: raw.slot });
  ensure(!quoteAt.reason, quoteAt.reason, '该组合目前不可预约', 409, quoteAt);
  ensure(quoteAt.at === raw.slot, 'occupied', '车辆已在所选时间预约，查看建议取水时间', 409, quoteAt);
  integer(raw.liters, '预留水量', quoteAt.minimum, quoteAt.capacity);
  return quoteAt;
}
