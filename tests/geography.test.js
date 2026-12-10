import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areas, fleet, roads, station } from '../watershed/terrain.js';
import { itinerary, pathBetween } from '../watershed/pathfinder.js';
import { allocation, authorizeReservation, quote } from '../dispatch/candidates.js';
import { freshDay, record } from '../dispatch/shift.js';
import { totals } from '../dispatch/quantities.js';

const add = (day, fields = {}) => record(day, {
  action: 'reserve', revision: day.revision, plot: 'N1', vehicle: 'V1', slot: 0, liters: 200,
  note: '预约北梁补水', ...fields,
}).day;

test('大车绕开青石陡坡，轻车走满足坡宽的最短路', () => {
  const light = itinerary(areas.N1, fleet.V1);
  assert.deepEqual(light.out.nodes, ['W0','G0','G1','G3','N1']);
  assert.deepEqual(light.out.roads, ['a','b','d','f']);
  assert.equal(light.out.minutes, 29);
  assert.equal(light.back.minutes, 29);
  assert.equal(light.watering, 16);
  assert.equal(light.elapsed, 74);
  assert.equal(light.names[0], '院井');
  assert.equal(light.names.at(-1), '北梁幼苗区');
  const truck = itinerary(areas.N1, fleet.V2);
  assert.deepEqual(truck.out.nodes, ['W0','G0','G2','G3','N1']);
  assert.equal(truck.out.minutes, 39);
  assert.equal(truck.elapsed, 94);
  assert.ok(!truck.out.nodes.includes('G1'));
  assert.deepEqual(truck.back.nodes, truck.out.nodes.toReversed());
});

test('有单向离井坡时往返由实际方向分别决定', () => {
  const graph = roads.map(row => row.id === 'b' ? { ...row, oneWay: true } : row);
  const route = itinerary(areas.N1, fleet.V1, graph);
  assert.ok(route);
  assert.equal(route.out.minutes, 29);
  assert.equal(route.back.minutes, 39);
  assert.ok(route.out.roads.includes('b'));
  assert.ok(!route.back.roads.includes('b'));
  assert.equal(route.elapsed, 84);
  const blocked = graph.map(row => row.id === 'a' ? { ...row, oneWay: true } : row);
  assert.ok(pathBetween('W0','N1',fleet.V1,blocked));
  assert.equal(pathBetween('N1','W0',fleet.V1,blocked), null);
  assert.equal(itinerary(areas.N1, fleet.V1, blocked), null);
});

test('仅有最后一条窄坡通行时，不足宽度和过陡都不可预约', () => {
  assert.equal(itinerary(areas.N5, fleet.V2), null);
  assert.equal(itinerary(areas.N5, fleet.V3), null);
  assert.ok(itinerary(areas.N5, fleet.V1));
  const closed = roads.map(row => row.id === 'j' ? { ...row, closed: true } : row);
  assert.equal(itinerary(areas.N5, fleet.V1, closed), null);
  const blocked = quote(freshDay(), { plot:'N5', vehicle:'V2', from:0 });
  assert.equal(blocked.name, '南沟幼苗区');
  assert.equal(blocked.reason, 'route');
  assert.equal(blocked.route, undefined);
  assert.throws(() => add(freshDay(), { plot:'N5', vehicle:'V2' }), { code:'route' });
  assert.throws(() => quote(freshDay(), { plot:'constructor', vehicle:'V1', from:0 }), { code:'unknown' });
  assert.throws(() => quote(freshDay(), { plot:'N1', vehicle:'V9', from:0 }), { code:'unknown' });
});

test('报价分离建议与确认，过时的预约入口不可偷用替代时段', () => {
  const first = freshDay();
  const candidates = allocation(first);
  assert.equal(candidates.from, 0);
  assert.equal(candidates.revision, 0);
  assert.equal(candidates.choices.length, 15);
  assert.equal(candidates.recommendation.plot, 'N1');
  assert.equal(candidates.recommendation.vehicle, 'V2');
  assert.equal(candidates.recommendation.capacity, 420);
  const day = add(first);
  const query = quote(day, { plot:'N2', vehicle:'V1', from:10 });
  assert.equal(query.reason, null);
  assert.equal(query.conflict, 'T0001');
  assert.equal(query.at, 80);
  assert.equal(query.end, 166);
  assert.throws(() => authorizeReservation(day, { plot:'N2', vehicle:'V1', slot:10, liters:120 }),
    error => error.code === 'occupied' && error.detail.at === 80);
  const next = add(day, { plot:'N2', slot:80, liters:120 });
  assert.equal(next.trips.T0002.slot, 80);
  assert.equal(next.trips.T0002.until, 166);
  assert.equal(day.trips.T0002, undefined);
});

test('在车上仍有实物时不能作新的车辆承诺，结清后再开放', () => {
  const first = add(freshDay());
  const loaded = record(first, { action:'draw', revision:1, id:'T0001', at:2, note:'装水完成' }).day;
  const wait = quote(loaded, { plot:'N3', vehicle:'V1', from:100 });
  assert.equal(wait.reason, 'out');
  assert.equal(wait.conflict, 'T0001');
  assert.equal(quote(loaded, { plot:'N3', vehicle:'V2', from:100 }).reason, null);
  const entered = record(loaded, { action:'deliver', revision:2, id:'T0001', at:34, actual:190, note:'井队送达' }).day;
  assert.equal(quote(entered, { plot:'N3', vehicle:'V1', from:100 }).reason, 'out');
  const closed = record(entered, { action:'settle', revision:3, id:'T0001', at:66, back:10, note:'实返十升' }).day;
  assert.equal(quote(closed, { plot:'N3', vehicle:'V1', from:100 }).reason, null);
  assert.equal(totals(closed).onTruck, 0);
  assert.equal(totals(closed).stock, station.water - 190);
});

test('收班和地块到达允许精确等于界限，超出一分即拒绝', () => {
  const day = freshDay();
  const light = itinerary(areas.N1, fleet.V1);
  const last = 330 - light.out.minutes - 6;
  const accepted = quote(day, { plot:'N1', vehicle:'V1', from:last });
  assert.equal(accepted.at, last);
  assert.equal(accepted.reason, null);
  assert.equal(quote(day, { plot:'N1', vehicle:'V1', from:last + 1 }).reason, 'late');
  const south = itinerary(areas.N4, fleet.V2);
  const late = station.close - south.elapsed - 6;
  assert.equal(quote(day, { plot:'N4', vehicle:'V2', from:late }).end, station.close);
  assert.equal(quote(day, { plot:'N4', vehicle:'V2', from:late + 1 }).reason, 'late');
  assert.equal(allocation(day, 700).recommendation, null);
  assert.throws(() => quote(day, { plot:'N4', vehicle:'V2', from:2.5 }), { code:'number' });
  assert.throws(() => quote(day, { plot:'N4', vehicle:'V2', from:-30 }), { code:'number' });
});

test('已有预约将共同水源与当前地块需求同时扣减', () => {
  let day = add(freshDay(), { vehicle:'V2', liters:420 });
  let choice = quote(day, { plot:'N1', vehicle:'V1', from:0 });
  assert.equal(choice.demand.open, 40);
  assert.equal(choice.minimum, 40);
  assert.equal(choice.capacity, 40);
  assert.throws(() => add(day, { liters:41 }), { code:'number' });
  day = add(day, { liters:40 });
  assert.equal(quote(day, { plot:'N1', vehicle:'V3', from:0 }).reason, 'met');
  day = add(day, { plot:'N2', vehicle:'V2', slot:100, liters:390 });
  day = add(day, { plot:'N3', vehicle:'V2', slot:220, liters:310 });
  const stock = totals(day);
  assert.equal(stock.stock, 1320);
  assert.equal(stock.usable, 160);
  assert.equal(stock.reserved, 1160);
  choice = quote(day, { plot:'N4', vehicle:'V3', from:0 });
  assert.equal(choice.capacity, 160);
  assert.equal(choice.minimum, 90);
  day = add(day, { plot:'N4', vehicle:'V3', liters:160 });
  const noWater = quote(day, { plot:'N5', vehicle:'V1', from:190 });
  assert.equal(noWater.reason, 'water');
  assert.equal(noWater.capacity, 0);
  assert.equal(totals(day).ledgerWater, 1320);
});
