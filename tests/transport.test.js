import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildAll } from '../measure/build.js';
import { metrics, sessionShift } from '../measure/window.js';
import { service } from '../dispatch/server.js';

const booking = { action:'reserve', plot:'N1', vehicle:'V1', slot:0, liters:200, note:'养护站批准', revision:0 };

async function withApp(task) {
  const base = await mkdtemp(join(tmpdir(),'ridge-http-'));
  const instance = service(join(base,'split')).listen(0, '127.0.0.1');
  await once(instance,'listening');
  const url = 'http://127.0.0.1:' + instance.address().port;
  const get = (path,opts) => fetch(url + path, opts);
  const post = (operation,body,raw = false) => get('/api/actions', {
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'X-Water-Operation': operation },
    body:raw ? body : JSON.stringify(body),
  });
  try { await task({ get, post, base }); }
  finally {
    const closed = once(instance,'close');
    instance.close();
    await closed;
    await rm(base,{ recursive:true,force:true });
  }
}

test('车辆窄屏仅取本车版本，ETag 对无变化返回空体', async () => withApp(async ({ get,post }) => {
  const response = await get('/api/vehicle/V1');
  assert.equal(response.status,200);
  const old = response.headers.get('etag');
  assert.equal(old,'"truck-V1-0"');
  assert.equal((await response.json()).trip,null);
  const conditional = await get('/api/vehicle/V1',{ headers:{ 'If-None-Match':old } });
  assert.equal(conditional.status,304);
  assert.equal(await conditional.text(),'');
  await post('booking-1',booking);
  const updated = await get('/api/vehicle/V1',{ headers:{ 'If-None-Match':old } });
  assert.equal(updated.status,200);
  const tag = updated.headers.get('etag');
  assert.equal(tag,'"truck-V1-1"');
  const original = await updated.json();
  assert.equal(original.trip.plotName,'北梁幼苗区');
  assert.equal(original.vehicle,'窄道轻车');
  assert.equal(original.trip.actions[0].to,6);
  assert.equal(original.trip.route.at(-1),'北梁幼苗区');
  assert.equal(original.plots,undefined);
  const notMine = await get('/api/vehicle/V2',{ headers:{ 'If-None-Match':tag } });
  assert.equal(notMine.status,200);
  assert.equal((await notMine.json()).trip,null);
  const read = await get('/api/vehicle/V9');
  assert.equal(read.status,404);
  assert.equal((await read.json()).code,'unknown');
}));

test('HTTP 竞争请求只有一个消费资源，幂等重试和过期修订各有返回', async () => withApp(async ({ get,post }) => {
  const outcomes = await Promise.all([post('request-A',booking), post('request-B',{ ...booking,slot:100 })]);
  const status = outcomes.map(row => row.status).toSorted();
  assert.deepEqual(status,[201,409]);
  const winner = outcomes.findIndex(row => row.status === 201);
  const key = winner === 0 ? 'request-A' : 'request-B';
  const payload = winner === 0 ? booking : { ...booking,slot:100 };
  const first = await outcomes[winner].json();
  const rejected = await outcomes[1-winner].json();
  assert.equal(rejected.code,'stale');
  assert.equal(rejected.detail.revision,1);
  const duplicate = await post(key,payload);
  assert.equal(duplicate.status,200);
  assert.deepEqual(await duplicate.json(),first);
  const differ = await post(key,{ ...payload,liters:190 });
  assert.equal(differ.status,409);
  assert.equal((await differ.json()).code,'reuse');
  const state = await (await get('/api/desk')).json();
  assert.equal(state.revision,1);
  assert.equal(state.trips.length,1);
  assert.equal(state.figures.stock,1320);
  assert.equal(state.figures.usable,1120);
  assert.equal(state.figures.reserved,200);
}));

test('解析异常不会创建新回执，结算可回读原事实', async () => withApp(async ({ get,post }) => {
  for (const raw of ['[1]', 'null', '{broken']) {
    const bad = await post('correct-key',raw,true);
    assert.equal(bad.status,400);
    assert.equal((await bad.json()).code,'body');
  }
  const bare = await get('/api/actions',{ method:'POST',body:'{}' });
  assert.equal(bare.status,415);
  assert.equal((await bare.json()).code,'media');
  const big = await post('correct-key',{ note:'长'.repeat(18000) });
  assert.equal(big.status,413);
  const absent = await get('/api/settlement?trip=T0500');
  assert.equal(absent.status,404);
  const negative = await get('/api/options?from=-3');
  assert.equal(negative.status,422);
  const first = await post('correct-key',booking);
  assert.equal(first.status,201);
  const record = await (await get('/api/settlement?trip=T0001')).json();
  assert.equal(record.revision,1);
  assert.equal(record.plot,'北梁幼苗区');
  assert.equal(record.amounts.loaded,null);
  assert.equal(record.amounts.requested,200);
  const link = await get('/api/water.csv?version=1&trip=T0001');
  assert.equal(link.headers.get('content-disposition'),'attachment; filename="watering-register.csv"');
  assert.match(await link.text(),/养护站批准/);
  const empty = await get('/api/water.csv?version=0&trip=T0001');
  assert.doesNotMatch(await empty.text(),/养护站批准/);
}));

test('内容哈希的缓存边界与拆分入口和路线图文件相符', async () => withApp(async ({ get,base }) => {
  const { split,single } = await buildAll(base);
  assert.equal(single.files.length,1);
  assert.ok(split.files.length >= 6);
  const compact = split.files.find(part => part.href === split.entry);
  const map = split.files.find(part => part.source.includes('handheld/slope-map.js'));
  const art = split.files.find(part => part.source.includes('handheld/map-paint.js'));
  const history = split.files.find(part => part.source.includes('handheld/history-view.js'));
  const mobile = split.files.find(part => part.source.includes('handheld/mobile-shift.js'));
  assert.ok(compact.dynamic.includes(mobile.href));
  assert.ok(!compact.imports.includes(history.href));
  assert.ok(!compact.imports.includes(art.href));
  assert.ok(finite(compact.brotli) && compact.brotli < compact.bytes);
  assert.ok(compact.bytes < single.files[0].bytes * .65);
  assert.ok(map.dynamic.includes(art.href));
  assert.ok(compact.dynamic.includes(map.href));
  const route = await get('/mobile/V1');
  assert.equal(route.status,200);
  assert.match(route.headers.get('content-type'),/^text\/html/);
  const html = await route.text();
  assert.ok(html.includes(split.entry));
  assert.ok(!html.includes(art.href));
  const bundle = await get(art.href);
  assert.equal(bundle.status,200);
  assert.match(bundle.headers.get('cache-control'),/immutable/);
  assert.match(bundle.headers.get('content-type'),/^text\/javascript/);
  const expected = await readFile(join(base,'split',art.href),'utf8');
  assert.equal(await bundle.text(),expected);
  const css = await get('/ridge.css');
  assert.equal(css.status,200);
  assert.equal(css.headers.get('cache-control'),'no-cache');
  const missing = await get('/unavailable');
  assert.equal(missing.status,404);
}));
function finite(num) { return Number.isFinite(num) && num > 0; }

test('浏览器汇总按流量类型切分并扣除不在同一布局窗口的指标', () => {
  const shifts = [
    { at:0,size:.05 }, { at:800,size:.09 }, { at:2000,size:.11 },
    { at:2600,size:.02 }, { at:9000,size:.07 },
  ];
  assert.equal(sessionShift(shifts),.14);
  assert.equal(sessionShift([]),0);
  const compact = metrics({ elapsed:190, shifts, overflow:false, long:[{ duration:52.4 }], entries:[
    { path:'/static/entry-a.js', body:7000, wire:7300 },
    { path:'/api/vehicle/V1', body:380, wire:680 },
    { path:'/api/vehicle/V1', body:0, wire:300 },
    { path:'/ridge.css', body:520, wire:820 },
  ] });
  assert.deepEqual(compact.long,[52]);
  assert.equal(compact.elapsed,190);
  assert.equal(compact.overflow,false);
  assert.equal(compact.cls,.14);
  assert.equal(compact.scripts.body,7000);
  assert.equal(compact.scripts.transfer,7300);
  assert.equal(compact.data.runs.length,2);
  assert.equal(compact.data.body,380);
  assert.equal(compact.data.transfer,980);
  assert.equal(compact.assets.transfer,820);
});

test('路线与确认使用同一个快照，选择其他趟时不能看到同一车辆的原据', async () => withApp(async ({ get,post }) => {
  await post('booking-first',booking);
  await post('booking-extra',{ ...booking, vehicle:'V2', plot:'N3', liters:100, revision:1 });
  const view = await (await get('/api/map?trip=T0001')).json();
  const evidence = await (await get('/api/history?trip=T0001&version=2')).json();
  assert.equal(view.revision,evidence.version);
  assert.equal(view.trip.id,'T0001');
  assert.equal(view.trip.out.nodes.at(-1),'N1');
  assert.equal(view.trip.back.nodes.at(-1),'W0');
  assert.equal(view.plotWater.N1.promised,200);
  assert.equal(view.plotWater.N3.promised,100);
  assert.equal(evidence.events.length,1);
  assert.equal(evidence.events[0].vehicle,'窄道轻车');
  assert.equal(evidence.events[0].trip,'T0001');
  assert.equal(evidence.next,null);
}));

test('时段核查接口支持整班与短时段、ETag 与异议办理', () => withApp(async ({ get,post }) => {
  await post('booking-first',booking);
  const empty = await (await get('/api/audit?from=0&to=90')).json();
  assert.deepEqual(empty.trips,[]);
  assert.equal(empty.summary.pending,0);
  await post('draw-first',{ action:'draw',revision:1,id:'T0001',at:3,note:'井口取水' });
  const pending = await (await get('/api/audit?from=0&to=90')).json();
  assert.equal(pending.summary.pending,1);
  assert.equal(pending.summary.concluded,0);
  assert.equal(pending.trips[0].id,'T0001');
  assert.equal(pending.trips[0].reason,'delivery');
  assert.equal(pending.trips[0].loss,null);
  const etag = '"audit-2-0-90"';
  const cached = await get('/api/audit?from=0&to=90',{ headers:{ 'If-None-Match':etag } });
  assert.equal(cached.status,304);
  assert.equal(await cached.text(),'');
  const wrong = await get('/api/audit?from=90&to=10');
  assert.equal(wrong.status,422);
  const absent = await get('/api/audit/trip?id=T0900');
  assert.equal(absent.status,404);
  await post('object-first',{ action:'object',revision:2,id:'T0001',at:40,
    segment:'draw',toAt:8,note:'取水回执晚' });
  const detail = await (await get('/api/audit/trip?id=T0001&from=0&to=50')).json();
  assert.equal(detail.open.length,1);
  assert.equal(detail.open[0].id,'O0001');
  assert.equal(detail.segments[0].changed,false);
  assert.equal(detail.evidence.at(-1).action,'object');
  assert.equal(detail.evidence.at(-1).amount,null);
  const list = await (await get('/api/audit?from=0&to=50')).json();
  assert.equal(list.trips[0].open,1);
  await post('confirm-first',{ action:'confirm',revision:3,id:'T0001',at:45,
    objection:'O0001',note:'回执核实' });
  const settled = await (await get('/api/audit?from=0&to=50')).json();
  assert.equal(settled.trips[0].open,0);
  assert.equal(settled.trips[0].changed,true);
  const changed = await (await get('/api/audit/trip?id=T0001&from=0&to=50')).json();
  assert.equal(changed.segments[0].at,8);
  assert.equal(changed.segments[0].originalAt,3);
  assert.equal(changed.changes.length,1);
}));
