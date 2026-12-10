import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { freshDay, record } from '../dispatch/shift.js';
import { totals, verifyAmounts } from '../dispatch/quantities.js';
import { auditRange, auditDetail } from '../dispatch/audit.js';
import { deskSnapshot, evidenceCsv, historyPage, vehicleSnapshot } from '../dispatch/readout.js';
import { settlement } from '../dispatch/settlement.js';
import { register } from '../dispatch/register.js';

const reserve = { action:'reserve', plot:'N1', vehicle:'V1', slot:0, liters:200, note:'保留首趟' };
const act = (day, action, fields = {}) => record(day, {
  revision: day.revision, action, id:'T0001', note:'当班办理', ...fields,
}).day;
const book = (day = freshDay(), fields = {}) => record(day, {
  revision:day.revision, ...reserve, ...fields,
}).day;

test('预约、取水、部分实送、回井各自守恒并分开承诺和实物', () => {
  const empty = freshDay();
  const plan = book(empty);
  assert.equal(plan.revision, 1);
  assert.equal(plan.trips.T0001.liters, 200);
  assert.equal(plan.trips.T0001.until, 80);
  assert.equal(plan.trips.T0001.status, 'reserved');
  assert.equal(totals(empty).usable, 1320);
  assert.equal(totals(plan).stock, 1320);
  assert.equal(totals(plan).usable, 1120);
  assert.deepEqual(totals(plan).byPlot.N1, { delivered:0, promised:200 });
  const full = act(plan, 'draw', { at:3 });
  assert.equal(full.trips.T0001.drawnAt, 3);
  assert.equal(totals(full).stock, 1120);
  assert.equal(totals(full).reserved, 0);
  assert.equal(totals(full).onTruck, 200);
  assert.deepEqual(totals(full).byPlot.N1, { delivered:0, promised:200 });
  const delivered = act(full, 'deliver', { at:45, actual:160 });
  assert.equal(delivered.trips.T0001.deliveredAt, 45);
  assert.deepEqual(totals(delivered).byPlot.N1, { delivered:160, promised:0 });
  assert.equal(totals(delivered).onTruck, 40);
  assert.equal(deskSnapshot(delivered).plots[0].open, 300);
  assert.equal(totals(delivered).lost, 0);
  const end = act(delivered, 'settle', { at:75, back:35 });
  assert.equal(end.now, 75);
  assert.equal(end.events.length, 4);
  assert.equal(end.trips.T0001.returned, 35);
  assert.equal(end.trips.T0001.loss, 5);
  assert.equal(totals(end).ledgerWater, 1320);
  assert.deepEqual(deskSnapshot(end).figures, {
    stock:1155, usable:1155, reserved:0, cargo:0, delivered:160, lost:5, starting:1320,
  });
  assert.equal(vehicleSnapshot(end,'V1').trip, null);
  assert.deepEqual(end.events.map(row => row.amount), [200,200,160,35]);
  assert.deepEqual(end.events.map(row => row.available), [1120,1120,1120,1155]);
  assert.ok(end.events.every(row => row.accounted === 1320));
});

test('未取水可撤回，重复授权与非法动作不消耗需求', () => {
  const start = book();
  const missing = { action:'cancel', revision:1, id:'__proto__', at:0, note:'无效请求' };
  assert.throws(() => record(start, missing), { code:'trip' });
  assert.throws(() => act(start,'deliver',{ at:80, actual:100 }), { code:'phase' });
  assert.throws(() => act(start,'__proto__',{ at:0 }), { code:'action' });
  assert.throws(() => act(start,'draw',{ at:0, note:'\t无效' }), { code:'remark' });
  assert.throws(() => act(start,'draw',{ at:8 }), { code:'slot' });
  assert.throws(() => act(start,'cancel',{ at:0, revision:0 }), { code:'stale' });
  const cancelled = act(start,'cancel',{ at:6 });
  assert.equal(cancelled.trips.T0001.status, 'cancelled');
  assert.equal(totals(cancelled).usable, 1320);
  assert.equal(totals(cancelled).reserved, 0);
  assert.equal(totals(cancelled).byPlot.N1.promised, 0);
  assert.equal(cancelled.events.at(-1).amount, 200);
  assert.throws(() => act(cancelled,'draw',{ at:6 }), { code:'phase' });
  const again = book(cancelled, { slot:6 });
  assert.equal(again.trips.T0002.status, 'reserved');
  assert.equal(again.trips.T0001.status, 'cancelled');
  const statement = settlement(again,'T0001');
  assert.equal(statement.amounts.loaded, null);
  assert.equal(statement.cancelled.at, 6);
  assert.deepEqual(statement.findings.map(row => row.kind), ['released']);
});

test('时间、水量、重复办理和拒送沿同一趟校验', () => {
  const start = book(freshDay(),{ slot:20 });
  assert.throws(() => act(start,'draw',{ at:19 }), { code:'slot' });
  const full = act(start,'draw',{ at:26 });
  assert.equal(full.now, 26);
  assert.throws(() => act(full,'cancel',{ at:27 }), { code:'phase' });
  assert.throws(() => act(full,'draw',{ at:27 }), { code:'phase' });
  assert.throws(() => act(full,'deliver',{ at:54, actual:150 }), { code:'early' });
  assert.throws(() => act(full,'deliver',{ at:55, actual:201 }), { code:'number' });
  assert.throws(() => act(full,'deliver',{ at:55, actual:0.5 }), { code:'number' });
  const refused = act(full,'deliver',{ at:55, actual:0 });
  assert.equal(refused.trips.T0001.actual, 0);
  assert.equal(totals(refused).byPlot.N1.promised, 0);
  assert.equal(totals(refused).onTruck, 200);
  assert.equal(settlement(refused,'T0001').amounts.received, 0);
  assert.equal(settlement(refused,'T0001').amounts.returned, null);
  assert.throws(() => act(refused,'deliver',{ at:72, actual:200 }), { code:'phase' });
  assert.throws(() => act(refused,'settle',{ at:83, back:200 }), { code:'early' });
  assert.throws(() => act(refused,'settle',{ at:84, back:201 }), { code:'number' });
  const returned = act(refused,'settle',{ at:84, back:200 });
  assert.equal(totals(returned).stock, 1320);
  assert.equal(totals(returned).lost, 0);
  assert.equal(totals(returned).ledgerWater, 1320);
  assert.throws(() => act(returned,'settle',{ at:90, back:200 }), { code:'phase' });
});

test('过期预约仍占水，手机优先不显示过期的后续可执行窗口', () => {
  let day = book();
  day = book(day, { slot:80, plot:'N2', liters:140 });
  day = book(day, { slot:10, plot:'N3', vehicle:'V2', liters:200 });
  day = act(day,'draw',{ id:'T0003',at:12 });
  let truck = vehicleSnapshot(day,'V1');
  assert.equal(truck.expired, 1);
  assert.equal(truck.pending, 2);
  assert.equal(truck.trip.id, 'T0002');
  assert.equal(truck.trip.actions[0].from, 80);
  assert.equal(truck.trip.actions[0].to, 86);
  assert.equal(totals(day).reserved, 340);
  const statement = settlement(day,'T0001');
  assert.equal(statement.findings[0].kind, 'window');
  assert.equal(statement.checkpoints[1].actual, null);
  day = act(day,'cancel',{ id:'T0001',at:20 });
  truck = vehicleSnapshot(day,'V1');
  assert.equal(truck.pending, 1);
  assert.equal(truck.expired, 0);
  assert.equal(truck.trip.id, 'T0002');
  assert.equal(totals(day).reserved, 140);
});

test('同车顺延预约即使到点，也必须等待上趟实物回井', () => {
  let day = book();
  day = book(day, { slot:80, plot:'N2', liters:120 });
  day = act(day,'draw',{ at:3 });
  day = act(day,'deliver',{ at:58, actual:190 });
  assert.equal(vehicleSnapshot(day,'V1').trip.id, 'T0001');
  assert.throws(() => act(day,'draw',{ id:'T0002',at:80 }), { code:'occupied' });
  const waiting = settlement(day,'T0001');
  assert.equal(waiting.findings.find(row => row.kind === 'returning').kind, 'returning');
  day = act(day,'settle',{ at:87,back:10 });
  assert.equal(day.trips.T0001.status, 'closed');
  assert.equal(vehicleSnapshot(day,'V1').trip.actions.length, 0);
  assert.throws(() => act(day,'draw',{ id:'T0002',at:87 }), { code:'slot' });
  const set = settlement(day,'T0001');
  assert.equal(set.checkpoints[3].delay, 7);
  assert.equal(set.amounts.deficit, 10);
  assert.deepEqual(set.findings.map(row => row.kind), ['short','delay']);
});

test('带版本分页和 CSV 共同引用当时的范围，且说明可安全用于表格', () => {
  let day = book();
  day = act(day,'draw',{ at:0,note:'=清点"完成' });
  day = act(day,'deliver',{ at:30,actual:200 });
  day = act(day,'settle',{ at:60,back:0 });
  day = book(day,{ slot:60,plot:'N2',liters:100 });
  const first = historyPage(day,{ version:4,cursor:0,take:2,trip:'T0001' });
  assert.equal(first.next, 2);
  assert.equal(first.version, 4);
  assert.equal(first.trip, 'T0001');
  assert.deepEqual(first.events.map(row => row.seq), [1,2]);
  const second = historyPage(day,{ version:4,cursor:first.next,take:2,trip:'T0001' });
  assert.deepEqual(second.events.map(row => row.seq), [3,4]);
  assert.equal(second.next, null);
  assert.deepEqual(historyPage(day,{ version:4,cursor:4,take:2,trip:'T0002' }).events, []);
  assert.throws(() => historyPage(day,{ version:4,cursor:5,take:2 }), { code:'number' });
  assert.throws(() => historyPage(day,{ version:6,cursor:0,take:2 }), { code:'number' });
  assert.throws(() => historyPage(day,{ version:4,cursor:0,take:51 }), { code:'number' });
  assert.throws(() => historyPage(day,{ version:4,cursor:0,take:2,trip:'T0303' }), { code:'unknown' });
  const csv = evidenceCsv(day,{ version:4,trip:'T0001' });
  assert.ok(csv.startsWith('\ufeff"证据版本","4","办理范围","T0001"'));
  assert.ok(csv.includes('"\'=清点""完成"'));
  assert.ok(csv.includes('"4","T0001"'));
  assert.ok(!csv.includes('"T0002"'));
});

test('SQLite 重启仍能返回相同办理号的旧结果，竞争后记录只追加一次', async () => {
  const dir = await mkdtemp(join(tmpdir(),'ridge-water-'));
  const path = join(dir,'water.sqlite');
  try {
    const writer = register(path);
    const competitor = register(path);
    let initial;
    try {
      const request = { ...reserve,revision:0 };
      initial = writer.write('same-op-1',request);
      assert.equal(initial.replay, false);
      assert.equal(initial.receipt.revision, 1);
      assert.throws(() => competitor.write('old-candidate-2',{ ...request,plot:'N2' }), { code:'stale' });
      assert.throws(() => competitor.write('same-op-1',{ ...request,plot:'N2' }), { code:'reuse' });
      assert.throws(() => competitor.write('?',request), { code:'request' });
      const reply = competitor.write('actual-1',{ revision:1,action:'draw',id:'T0001',at:0,note:'实井取水' });
      assert.equal(reply.receipt.status,'loaded');
      assert.equal(writer.desk().revision,2);
      assert.equal(writer.round('V1').trip.cargo,200);
      assert.equal(writer.round('V2').trip,null);
    } finally {
      writer.close();
      competitor.close();
    }
    const reopened = register(path);
    try {
      const replay = reopened.write('same-op-1',{ revision:0,...reserve });
      assert.equal(replay.replay,true);
      assert.deepEqual(replay.receipt,initial.receipt);
      assert.equal(reopened.history({ cursor:0,take:20 }).events.length,2);
      assert.equal(reopened.history({ cursor:0,take:20 }).events[1].note,'实井取水');
      assert.equal(reopened.desk().figures.stock,1120);
    } finally { reopened.close(); }
  } finally { await rm(dir,{ recursive:true,force:true }); }
});

test('守恒校验会揭示独立修改井水而未记录任何交收', () => {
  const day = freshDay();
  day.stock--;
  assert.throws(() => verifyAmounts(day), /不守恒/);
  const plan = book();
  plan.trips.T0001.liters = 1400;
  assert.throws(() => verifyAmounts(plan), { code:'stock' });
});

test('时段核查只把已回井且有回执的趟次办结，在途和缺回执记为待核', () => {
  let day = book(freshDay(), { vehicle:'V1', plot:'N1', liters:200 });
  day = act(day,'draw',{ at:3 });
  day = act(day,'deliver',{ at:45, actual:160 });
  day = record(day, { revision:3, action:'reserve', plot:'N3', vehicle:'V2', slot:60, liters:200, note:'第二趟' }).day;
  day = record(day, { revision:4, action:'draw', id:'T0002', at:63, note:'装水' }).day;
  const openRange = auditRange(day, { from:0, to:50 });
  assert.equal(openRange.summary.concluded, 0);
  assert.equal(openRange.summary.pending, 1);
  assert.equal(openRange.summary.drawn, 200);
  assert.equal(openRange.summary.delivered, 160);
  assert.equal(openRange.summary.lost, 0);
  assert.equal(openRange.summary.pendingCargo, 40);
  const first = openRange.trips.find(row => row.id === 'T0001');
  assert.equal(first.state, 'pending');
  assert.equal(first.reason, 'return');
  assert.equal(first.loss, null);
  assert.equal(first.cargo, 40);
  assert.equal(first.delivered, 160);
  const wide = auditRange(day, { from:0, to:90 });
  const second = wide.trips.find(row => row.id === 'T0002');
  assert.equal(second.reason, 'delivery');
  assert.equal(second.cargo, 200);
  assert.equal(wide.trips[0].id, 'T0001');
  assert.ok(wide.trips.every(row => row.state === 'pending'));
  const settled = act(day,'settle',{ at:75, back:35 });
  const later = auditRange(settled, { from:0, to:90 });
  assert.deepEqual(later.summary, { concluded:1, pending:1, drawn:400, delivered:160,
    returned:35, lost:5, pendingCargo:200 });
  assert.equal(later.trips[0].id, 'T0002');
  assert.equal(later.trips[1].id, 'T0001');
  const narrow = auditRange(settled, { from:40, to:50 });
  assert.equal(narrow.trips.length, 1);
  assert.equal(narrow.trips[0].id, 'T0001');
  assert.equal(narrow.trips[0].state, 'pending');
  assert.deepEqual(narrow.summary, { concluded:0, pending:1, drawn:0, delivered:160,
    returned:0, lost:0, pendingCargo:40 });
  const after = auditRange(settled, { from:76, to:90 });
  assert.deepEqual(after.trips.map(row => [row.id, row.state, row.cargo]), [['T0002', 'pending', 200]]);
  assert.equal(after.summary.drawn, 0);
  assert.throws(() => auditRange(settled, { from:40, to:30 }), { code:'range' });
  assert.throws(() => auditRange(settled, { from:-1, to:30 }), { code:'number' });
});

test('异议核定保留原取水实送回井数，指出改动段和受影响时段', () => {
  let day = book(freshDay(), { vehicle:'V1', plot:'N1', liters:200 });
  day = act(day,'draw',{ at:3 });
  day = act(day,'deliver',{ at:45, actual:160 });
  day = act(day,'settle',{ at:75, back:35 });
  assert.throws(() => record(day, { revision:4, action:'object', id:'T0001', at:80,
    segment:'deliver', toAt:90, note:'晚于回井' }), { code:'attribution' });
  assert.throws(() => record(day, { revision:4, action:'object', id:'T0001', at:80,
    segment:'draw', toAt:50, note:'晚于实送' }), { code:'attribution' });
  assert.throws(() => record(day, { revision:4, action:'object', id:'T0001', at:80,
    segment:'weigh', toAt:50, note:'无此段' }), { code:'segment' });
  const raised = record(day, { revision:4, action:'object', id:'T0001', at:80,
    segment:'deliver', toAt:58, note:'回执盖章晚于此' });
  day = raised.day;
  assert.equal(raised.receipt.objection.id, 'O0001');
  assert.equal(raised.receipt.objection.status, 'open');
  assert.equal(raised.receipt.event.amount, null);
  const pendingView = auditDetail(day, { id:'T0001', from:0, to:90 });
  assert.equal(pendingView.open.length, 1);
  assert.equal(pendingView.segments.find(row => row.action === 'deliver').changed, false);
  assert.throws(() => record(day, { revision:5, action:'object', id:'T0001', at:81,
    segment:'deliver', toAt:60, note:'重复' }), { code:'objection' });
  assert.throws(() => record(day, { revision:5, action:'confirm', id:'T0001', at:82,
    objection:'O0500', note:'不存在' }), { code:'objection' });
  const confirmed = record(day, { revision:5, action:'confirm', id:'T0001', at:82,
    objection:'O0001', note:'回执时间核实' });
  day = confirmed.day;
  const view = auditDetail(day, { id:'T0001', from:0, to:90 });
  assert.equal(view.drawn, 200);
  assert.equal(view.delivered, 160);
  assert.equal(view.returned, 35);
  assert.equal(view.loss, 5);
  const deliver = view.segments.find(row => row.action === 'deliver');
  assert.deepEqual({ original:deliver.originalAt, at:deliver.at, changed:deliver.changed },
    { original:45, at:58, changed:true });
  assert.equal(view.changes.length, 1);
  assert.equal(view.changes[0].segment, 'deliver');
  assert.deepEqual(view.changes[0].bands, []);
  const shifted = auditDetail(day, { id:'T0001', from:30, to:60 });
  assert.deepEqual(shifted.changes[0].bands, []);
  const csv = evidenceCsv(day, { version: day.revision, trip:'T0001' });
  assert.match(csv, /异议登记/);
  assert.match(csv, /异议核定/);
  assert.match(csv, /回执时间核实/);
});

test('异议核定只改实际归属，可回看核定前的版本', () => {
  let day = book(freshDay(), { vehicle:'V1', plot:'N1', liters:200 });
  day = act(day,'draw',{ at:3 });
  day = act(day,'deliver',{ at:45, actual:160 });
  day = act(day,'settle',{ at:75, back:35 });
  day = record(day, { revision:4, action:'object', id:'T0001', at:80,
    segment:'settle', toAt:100, note:'回井清点延后' }).day;
  day = record(day, { revision:5, action:'confirm', id:'T0001', at:82,
    objection:'O0001', note:'清点属实' }).day;
  const before = auditRange(day, { from:60, to:90, version:4 });
  const after = auditRange(day, { from:60, to:90, version:6 });
  assert.equal(before.trips[0].returned, 35);
  assert.equal(before.trips[0].state, 'concluded');
  assert.equal(after.trips[0].returned, null);
  assert.equal(after.trips[0].state, 'pending');
  assert.equal(after.summary.lost, 0);
  assert.throws(() => auditRange(day, { from:0, to:90, version:9 }), { code:'number' });
  const view = auditDetail(day, { id:'T0001', from:60, to:90, version:6 });
  assert.deepEqual(view.changes[0].bands,
    [{ from:60, to:90, before:'concluded', beforeReason:'return',
      after:'pending', afterReason:'return', loss:null }]);
  assert.equal(view.changes[0].moved, true);
  assert.equal(view.returned, 35);
  assert.equal(view.loss, 5);
  assert.equal(view.effective.settle, 100);
  assert.equal(view.original.settle, 75);
});

test('按证据版本核查只承认当时已经发生的段，之后办理不改旧结论', () => {
  let day = book(freshDay(), { vehicle:'V1', plot:'N1', liters:200 });
  day = act(day,'draw',{ at:3 });
  const drawnVersion = day.revision;
  day = act(day,'deliver',{ at:45, actual:160 });
  day = act(day,'settle',{ at:75, back:35 });
  const atDraw = auditRange(day, { from:0, to:90, version:drawnVersion });
  assert.equal(atDraw.trips[0].state, 'pending');
  assert.equal(atDraw.trips[0].reason, 'delivery');
  assert.equal(atDraw.trips[0].delivered, null);
  assert.equal(atDraw.trips[0].returned, null);
  const atDeliver = auditRange(day, { from:0, to:90, version:drawnVersion + 1 });
  assert.equal(atDeliver.trips[0].delivered, 160);
  assert.equal(atDeliver.trips[0].returned, null);
  assert.equal(atDeliver.summary.concluded, 0);
  const detail = auditDetail(day, { id:'T0001', from:0, to:90, version:drawnVersion });
  assert.deepEqual(detail.segments.map(row => row.action), ['draw']);
  assert.deepEqual(detail.evidence.map(row => row.action), ['draw']);
  assert.equal(day.trips.T0001.drawnRevision, drawnVersion);
  assert.equal(day.trips.T0001.settledRevision, day.revision);
});
