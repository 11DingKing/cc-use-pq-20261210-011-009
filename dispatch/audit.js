import { fleet, points, station } from '../watershed/terrain.js';
import { ensure, integer } from './input.js';
import { phaseNames } from './quantities.js';

export const segmentLabels = { draw: '取水', deliver: '实送', settle: '回井' };
export const bandWidth = 30;
const order = ['draw', 'deliver', 'settle'];
const lifecycle = new Set(['draw', 'deliver', 'settle', 'object', 'confirm']);

function originalTimes(trip, version = Infinity) {
  const seen = (value, at) => value !== null && value !== undefined
    && (at === undefined || at <= version) ? value : null;
  return {
    draw: seen(trip.drawnAt, trip.drawnRevision),
    deliver: seen(trip.deliveredAt, trip.deliveredRevision),
    settle: trip.status === 'closed' ? seen(trip.settledAt ?? null, trip.settledRevision) : null,
  };
}

function objectionsOf(trip, version = Infinity) {
  return (trip.objections ?? []).filter(row => row.submittedRevision <= version).map(row => ({
    ...row,
    status: row.status === 'confirmed' && (row.confirmedRevision ?? Infinity) <= version
      ? 'confirmed' : 'open',
  }));
}

function effectiveTimes(trip, version = Infinity, exclude) {
  const times = originalTimes(trip, version);
  for (const row of objectionsOf(trip, version)) {
    if (row.status === 'confirmed' && row.id !== exclude) times[row.segment] = row.toAt;
  }
  return times;
}

function segmentAmount(trip, segment) {
  if (segment === 'draw') return trip.liters;
  if (segment === 'deliver') return trip.actual;
  return trip.returned;
}

function assertOrder(times, segment, toAt) {
  ensure(times[segment] !== null, 'segment', '该段尚未发生，不能提出归属异议', 409);
  const index = order.indexOf(segment);
  const before = order.slice(0, index).reverse().find(name => times[name] !== null);
  const after = order.slice(index + 1).find(name => times[name] !== null);
  ensure(toAt >= (before === undefined ? 0 : times[before]),
    'attribution', '该段不能早于前一段的实际时间', 409, { after: before });
  ensure(toAt <= (after === undefined ? 1440 : times[after]),
    'attribution', '该段不能晚于后一段的实际时间', 409, { before: after });
}

export function raiseObjection(trip, raw, day) {
  const segment = raw.segment;
  ensure(Object.hasOwn(segmentLabels, segment), 'segment', '请选择要核定的实际段', 422);
  const times = effectiveTimes(trip);
  ensure(times[segment] !== null, 'segment', '该段尚无实际记录，不能提出异议', 409);
  const toAt = integer(raw.toAt, '异议归属分钟', 0, 1440);
  assertOrder(times, segment, toAt);
  ensure(!(trip.objections ?? []).some(row => row.status === 'open' && row.segment === segment),
    'objection', '该段已有待核定异议', 409);
  const objection = {
    id: 'O' + String(day.nextObjection++).padStart(4, '0'),
    segment, fromAt: times[segment], toAt, status: 'open',
    submittedAt: raw.at, submittedRevision: day.revision + 1,
    confirmedAt: null, confirmedRevision: null, note: null,
  };
  trip.objections ??= [];
  trip.objections.push(objection);
  return objection;
}

export function confirmObjection(trip, raw, day) {
  const objection = (trip.objections ?? []).find(row => row.id === raw.objection);
  ensure(objection, 'objection', '找不到待核定的异议', 404);
  ensure(objection.status === 'open', 'objection', '该异议已经核定', 409);
  const times = effectiveTimes(trip, Infinity, objection.id);
  assertOrder(times, objection.segment, objection.toAt);
  objection.status = 'confirmed';
  objection.confirmedAt = raw.at;
  objection.confirmedRevision = day.revision + 1;
  objection.note = raw.note;
  return objection;
}

function bandOf(minute) {
  return Math.floor(minute / bandWidth) * bandWidth;
}

function stateIn(times, trip, from, to) {
  if (times.draw === null || times.draw > to) return null;
  if (times.settle !== null && times.settle < from) return null;
  const delivered = times.deliver !== null && times.deliver <= to;
  const returned = times.settle !== null && times.settle <= to;
  return {
    state: returned && delivered ? 'concluded' : 'pending',
    reason: delivered ? 'return' : 'delivery',
    delivered: delivered ? trip.actual : null,
    loss: returned ? trip.loss : null,
    returned: returned ? trip.returned : null,
    cargo: returned ? 0 : delivered ? trip.liters - trip.actual : trip.liters,
  };
}

function segmentsIn(trip, times, from, to) {
  return order.filter(name => times[name] !== null && times[name] >= from && times[name] <= to);
}

function tripRow(trip, from, to, version) {
  if (!['loaded', 'delivered', 'closed'].includes(trip.status) || trip.drawnAt === null) return null;
  const times = effectiveTimes(trip, version);
  const view = stateIn(times, trip, from, to);
  if (!view) return null;
  const objections = objectionsOf(trip, version);
  const here = segmentsIn(trip, times, from, to);
  const firstAt = here.length ? Math.min(...here.map(name => times[name]))
    : Math.max(times.draw, from);
  return {
    id: trip.id, plot: points[trip.plot].name, vehicle: fleet[trip.vehicle].name,
    state: view.state, reason: view.state === 'pending' ? view.reason : null,
    segments: here,
    drawn: trip.liters,
    delivered: view.delivered,
    returned: view.returned,
    loss: view.loss,
    cargo: view.cargo, firstAt,
    changed: objections.some(row => row.status === 'confirmed'),
    open: objections.filter(row => row.status === 'open').length,
  };
}

function summarize(day, trips, from, to, version) {
  const sum = { concluded: 0, pending: 0, drawn: 0, delivered: 0, returned: 0, lost: 0, pendingCargo: 0 };
  for (const row of trips) {
    const trip = day.trips[row.id];
    const times = effectiveTimes(trip, version);
    sum.concluded += row.state === 'concluded' ? 1 : 0;
    sum.pending += row.state === 'pending' ? 1 : 0;
    sum.drawn += row.segments.includes('draw') ? trip.liters : 0;
    sum.delivered += row.segments.includes('deliver') ? trip.actual : 0;
    sum.returned += row.state === 'concluded' ? trip.returned : 0;
    sum.lost += row.state === 'concluded' ? trip.loss : 0;
    sum.pendingCargo += row.cargo;
  }
  return sum;
}

export function auditRange(day, options = {}) {
  const from = integer(options.from ?? 0, '核查起算分钟', 0, 1440);
  const to = integer(options.to ?? day.now, '核查截止分钟', 0, 1440);
  ensure(from <= to, 'range', '核查起算不能晚于截止', 422);
  const version = integer(options.version ?? day.revision, '证据版本', 0, day.revision);
  const trips = Object.values(day.trips)
    .map(trip => tripRow(trip, from, to, version)).filter(Boolean)
    .sort((a, b) => (a.state === b.state ? 0 : a.state === 'pending' ? -1 : 1)
      || a.firstAt - b.firstAt || a.id.localeCompare(b.id));
  return { revision: version, now: day.now, close: station.close, from, to,
    summary: summarize(day, trips, from, to, version),
    trips: trips.map(({ firstAt, ...row }) => row) };
}

function impactOf(trip, objection, from, to, version) {
  const before = effectiveTimes(trip, version, objection.id);
  const after = effectiveTimes(trip, version);
  const bands = [];
  for (let at = bandOf(from); at < to; at += bandWidth) {
    const start = Math.max(at, from);
    const end = Math.min(at + bandWidth, to);
    const was = stateIn(before, trip, start, end);
    const now = stateIn(after, trip, start, end);
    const mark = row => row ? [row.state, row.reason, row.loss, row.returned].join(':') : 'absent';
    if (mark(was) !== mark(now)) {
      bands.push({ from: start, to: end,
        before: was?.state ?? 'absent', beforeReason: was?.reason ?? null,
        after: now?.state ?? 'absent', afterReason: now?.reason ?? null,
        loss: now?.loss ?? null });
    }
  }
  return {
    id: objection.id, segment: objection.segment, label: segmentLabels[objection.segment],
    from: objection.fromAt, to: objection.toAt,
    moved: bandOf(objection.fromAt) !== bandOf(objection.toAt),
    submittedRevision: objection.submittedRevision,
    confirmedRevision: objection.confirmedRevision, confirmedAt: objection.confirmedAt,
    note: objection.note, bands,
  };
}

function evidenceOf(day, trip, from, to, version) {
  const rows = day.events.filter(row => row.seq <= version && row.trip === trip.id && lifecycle.has(row.action));
  const inside = rows.filter(row => row.at >= from && row.at <= to);
  const opening = rows.filter(row => row.at < from && row.action !== 'object' && row.action !== 'confirm').at(-1);
  const trail = rows.filter(row => row.action === 'object' || row.action === 'confirm');
  const used = [opening, ...inside, ...trail].filter(Boolean)
    .filter((row, index, list) => list.indexOf(row) === index)
    .sort((a, b) => a.seq - b.seq);
  return used.map(row => ({
    seq: row.seq, action: row.action, label: row.label, at: row.at,
    amount: row.amount, note: row.note, inRange: row.at >= from && row.at <= to,
  }));
}

export function auditDetail(day, options = {}) {
  const trip = Object.hasOwn(day.trips, options.id ?? '') ? day.trips[options.id] : null;
  ensure(trip, 'trip', '找不到该趟补水任务', 404);
  const from = integer(options.from ?? 0, '核查起算分钟', 0, 1440);
  const to = integer(options.to ?? day.now, '核查截止分钟', 0, 1440);
  ensure(from <= to, 'range', '核查起算不能晚于截止', 422);
  const version = integer(options.version ?? day.revision, '证据版本', 0, day.revision);
  const original = originalTimes(trip, version);
  const times = effectiveTimes(trip, version);
  const view = stateIn(times, trip, from, to);
  const objections = objectionsOf(trip, version);
  return {
    revision: version, now: day.now, from, to, id: trip.id,
    plot: points[trip.plot].name, vehicle: fleet[trip.vehicle].name,
    current: phaseNames[trip.status],
    state: view?.state ?? 'absent', reason: view?.state === 'pending' ? view.reason : null,
    original, effective: times,
    drawn: trip.liters, delivered: trip.actual, returned: trip.returned, loss: trip.loss,
    segments: order.filter(name => times[name] !== null).map(name => ({
      action: name, label: segmentLabels[name],
      originalAt: original[name], at: times[name], liters: segmentAmount(trip, name),
      changed: original[name] !== times[name],
      inRange: times[name] >= from && times[name] <= to,
      open: objections.filter(row => row.status === 'open' && row.segment === name)
        .map(row => ({ id: row.id, to: row.toAt })),
    })),
    changes: objections.filter(row => row.status === 'confirmed')
      .map(row => impactOf(trip, row, from, to, version)),
    open: objections.filter(row => row.status === 'open').map(row => ({
      id: row.id, segment: row.segment, label: segmentLabels[row.segment],
      from: row.fromAt, to: row.toAt, submittedRevision: row.submittedRevision,
    })),
    evidence: evidenceOf(day, trip, from, to, version),
  };
}
