import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { service } from '../dispatch/server.js';
import { browserWindow } from './window.js';

async function call(origin, body, operation) {
  const request = body && {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Water-Operation': operation ?? randomUUID() },
    body: JSON.stringify(body),
  };
  const response = await fetch(origin + (body ? '/api/actions' : '/api/desk'), request);
  return { code: response.status, body: await response.json() };
}

async function booking(page, origin) {
  await page.goto(origin);
  await page.getByRole('heading', { name: '北梁养护站' }).waitFor();
  await page.getByText('比较各车和地块').click();
  const summary = page.getByRole('table', { name: '当前可办条件' });
  await summary.waitFor();
  assert.match(await summary.getByRole('row').filter({ hasText: '南沟幼苗区' }).filter({ hasText: '补水大车' }).innerText(), /不通行/);
  await page.getByLabel('目标地块').selectOption('N1');
  await page.getByLabel('调度车辆').selectOption('V1');
  await page.getByLabel('预约水量（升）').fill('200');
  await page.getByLabel('预约说明').fill('北坡幼苗补水');
  await page.getByRole('button', { name: '确认预约' }).click();
  await page.getByText('已创建预约 T0001').waitFor();
}
async function perform(page, label, at, memo, version, water) {
  await page.getByLabel('现场分钟').fill(String(at));
  if (water) await page.getByLabel(water.label).fill(String(water.liters));
  await page.getByLabel('办理说明').fill(memo);
  await page.getByRole('button', { name: label }).click();
  await page.locator('.mobile[data-revision="' + version + '"]').waitFor();
}
async function download(page) {
  const waiting = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载补水 CSV' }).click();
  const file = await waiting;
  assert.equal(file.suggestedFilename(), 'watering-register.csv');
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

async function auditShift(desk, origin) {
  const page = desk.page;
  const phase = desk.phase;
  const extra = await call(origin, { action:'reserve', plot:'N3', vehicle:'V2', slot:80, liters:200,
    note:'第二趟仍在外', revision:4 });
  assert.equal(extra.code, 201);
  const loaded = await call(origin, { action:'draw', id:'T0002', at:82, note:'大车装水', revision:5 });
  assert.equal(loaded.code, 201);
  await page.goto(origin + '/map');
  const cold = await phase('冷开时段核查直到可选待核趟次', async () => {
    await page.goto(origin + '/audit?from=0&to=90');
    await page.getByRole('button', { name: 'T0002' }).waitFor();
    await page.getByText('00:00—01:30 · 第 6 版').waitFor();
    const table = page.getByRole('table', { name: '时段内出井趟次' });
    const done = await table.getByRole('row').filter({ hasText: 'T0001' }).innerText();
    const waiting = await table.getByRole('row').filter({ hasText: 'T0002' }).innerText();
    assert.match(done, /已回井/);
    assert.match(done, /\t5 升\t/);
    assert.match(waiting, /待核 · 缺送达回执/);
    assert.doesNotMatch(waiting, /损耗\s*0 升/);
    assert.equal(await page.getByText('有 1 趟尚在途或缺回执，列为待核，未按零损耗办结。').count(), 1);
    return page.locator('main').innerText();
  }, true);
  assert.match(cold, /待核/);
  assert.match(cold, /00:00—01:30/);
  const range = await phase('限定连续短时段', async () => {
    await page.getByLabel('起算分钟').fill('40');
    await page.getByLabel('截止分钟').fill('50');
    await page.getByRole('button', { name: '核查此时段' }).click();
    await page.getByText('已核查 00:40—00:50').waitFor();
    const summary = await page.locator('dl.totals').innerText();
    assert.match(summary, /待核[\s\S]*1 趟/);
    assert.match(summary, /待核在途[\s\S]*40 升/);
    assert.match(summary, /有据损耗\s*待核/);
    assert.doesNotMatch(summary, /有据损耗\s*0 升/);
    assert.match(await page.locator('main').innerText(), /00:40—00:50/);
    return page.locator('main').innerText();
  });
  const detail = await phase('展开原据仍盯住同一时段', async () => {
    await page.getByRole('button', { name: 'T0001' }).click();
    await page.getByText('趟次 T0001').waitFor();
    await page.getByText('展开本时段原据 · 00:40—00:50 第 6 版').click();
    const rows = page.getByRole('table', { name: '时段核查原据' });
    await rows.waitFor();
    assert.equal(await rows.getByRole('row').count(), 3);
    assert.match(await rows.innerText(), /井口取水/);
    assert.match(await rows.innerText(), /地块实送/);
    assert.match(await rows.innerText(), /此前依据/);
    assert.equal(await page.getByText('00:40—00:50 第 6 版').count() > 0, true);
    return page.locator('main').innerText();
  });
  await phase('核定期间到达的异议只改归属', async () => {
    const row = page.getByRole('row', { name: /回井/ });
    await row.getByText('提出归属异议').click();
    const form = row.locator('form');
    await form.getByLabel('归属分钟').fill('48');
    await form.getByLabel('异议说明').fill('回井清点在时段内');
    await form.getByRole('button', { name: '提交异议' }).click();
    await page.getByText(/已提交回井段归属异议/).waitFor();
    const pending = await call(origin, { action:'confirm', revision:7, id:'T0001', objection:'O0001', at:85, note:'回执时间核实' });
    assert.ok([200, 201].includes(pending.code), JSON.stringify(pending));
    await page.getByRole('button', { name: '读取最新核定' }).click();
    await page.getByText(/期间到达核定结果：T0001/).waitFor();
    assert.match(await page.getByText(/期间到达核定结果：T0001/).innerText(), /结论由待核（尚未回井）改为已回井，损耗 5 升/);
    const text = await page.locator('main').innerText();
    assert.match(text, /把回井段由 01:15 归到 00:48/);
    assert.match(text, /00:40—00:50 · 第 8 版/);
    assert.match(text, /取水、实送和回井水量均保留原值/);
    assert.match(text, /T0001 结论由待核（尚未回井）改为已回井，损耗 5 升/);
    assert.match(text, /回井\t01:15\t00:48（已核定）\t35 升\t在时段内/);
    assert.match(text, /影响 00:40—00:50 的结论/);
    assert.doesNotMatch(text, /损耗\s*0 升/);
  });
  return { cold, range, detail };
}

async function denseShift(desk, origin) {
  const phase = desk.phase;
  const post = async body => {
    const result = await call(origin, body);
    if (![200, 201].includes(result.code)) throw new Error(JSON.stringify(result.body));
    return result.body;
  };
  let revision = (await (await fetch(origin + '/api/desk')).json()).revision;
  const now = (await (await fetch(origin + '/api/desk')).json()).minute;
  const made = [];
  let clock = now + 10;
  for (let index = 0; index < 15; index++) {
    const quote = await (await fetch(origin + '/api/options?from=' + clock)).json();
    const pick = quote.recommendation;
    if (!pick) throw new Error('no cancellation candidate at ' + clock);
    const booked = await post({ action:'reserve', plot:pick.plot, vehicle:pick.vehicle,
      slot:pick.at, liters:pick.minimum,
      note:'密集班次撤回 ' + (index + 1), revision: revision++ });
    await post({ action:'cancel', id: booked.id, at: pick.at, note:'临时撤回', revision: revision++ });
    clock = pick.at + 1;
  }
  for (let index = 0; index < 4; index++) {
    const slot = clock + 20 + index * 140;
    const quote = await (await fetch(origin + '/api/options?from=' + slot)).json();
    const pick = quote.recommendation;
    if (!pick) throw new Error('no recommendation at ' + slot);
    const liters = pick.minimum;
    const booked = await post({ action:'reserve', plot:pick.plot, vehicle:pick.vehicle,
      slot:pick.at, liters, note:'密集班次第 ' + (index + 1) + ' 趟', revision: revision++ });
    await post({ action:'draw', id: booked.id, at: pick.at + 1, note:'井口装水', revision: revision++ });
    await post({ action:'deliver', id: booked.id, at: pick.at + 1 + pick.route.out.minutes + 2,
      actual: liters - 10, note:'地块收水', revision: revision++ });
    await post({ action:'settle', id: booked.id, at: pick.at + 1 + pick.route.out.minutes + 2
      + pick.route.back.minutes + 2, back: 8, note:'回井余量', revision: revision++ });
    made.push({ id: booked.id, slot: pick.at });
  }
  const second = made[1];
  const third = made[2];
  const whole = await phase('密集班次查整班', async () => {
    await desk.page.goto(origin + '/audit?from=0&to=1440');
    const list = desk.page.getByRole('table', { name: '时段内出井趟次' });
    await list.waitFor();
    const rows = await list.getByRole('row').count();
    const text = await desk.page.locator('main').innerText();
    assert.match(text, /核查范围 00:00—24:00/);
    return { rows, text };
  }, true);
  const short = await phase('同一班次只查连续短时段', async () => {
    await desk.page.getByLabel('起算分钟').fill(String(second.slot + 1));
    await desk.page.getByLabel('截止分钟').fill(String(third.slot));
    await desk.page.getByRole('button', { name: '核查此时段' }).click();
    await desk.page.getByText(/已核查 \d\d:\d\d—\d\d:\d\d/).waitFor();
    const list = desk.page.getByRole('table', { name: '时段内出井趟次' });
    const rows = await list.getByRole('row').count();
    const wholeTotals = await fetch(origin + '/api/audit?from=0&to=1440').then(row => row.json());
    const partTotals = await fetch(origin + '/api/audit?from=' + (second.slot + 1)
      + '&to=' + third.slot).then(row => row.json());
    return { rows, text: await desk.page.locator('main').innerText(),
      totals: await desk.page.locator('dl.totals').innerText(), wholeTotals, partTotals };
  });
  assert.ok(whole.rows - 1 >= 6, whole.text);
  assert.ok(short.rows - 1 >= 2 && short.rows < whole.rows, String(short.rows));
  assert.equal(short.partTotals.trips.length, short.rows - 1);
  assert.equal(short.partTotals.revision, short.wholeTotals.revision);
  assert.ok(short.wholeTotals.revision > 50, 'events ' + short.wholeTotals.revision);
  assert.equal(short.partTotals.summary.concluded + short.partTotals.summary.pending,
    short.rows - 1);
  assert.ok(short.partTotals.trips.every(row => whole.text.includes(row.id)));
  assert.ok(short.partTotals.summary.drawn < short.wholeTotals.summary.drawn);
  assert.ok(short.partTotals.summary.delivered < short.wholeTotals.summary.delivered);
  assert.ok(short.partTotals.summary.lost < short.wholeTotals.summary.lost);
  assert.equal(short.partTotals.summary.lost,
    short.partTotals.trips.reduce((sum, row) => sum + (row.loss ?? 0), 0));
  assert.match(short.totals, /核查结论[\s\S]*\d+ 趟可办结/);
  return { whole: whole.text, short: short.text, rows: [whole.rows, short.rows],
    summary: [short.wholeTotals.summary, short.partTotals.summary] };
}

async function pageLoad(page, url) {
  await page.goto(url);
}

async function showcase(browser, mode) {
  const local = service(resolve('dist', mode));
  await new Promise(done => local.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + local.address().port;
  const desk = await browserWindow(browser, false);
  const truck = await browserWindow(browser, true);
  try {
    await desk.phase('井边预约', () => booking(desk.page, origin), true);
    await truck.phase('车辆冷开', async () => {
      await truck.page.goto(origin + '/mobile/V1');
      await truck.page.getByRole('heading', { name: '北梁幼苗区' }).waitFor();
      await truck.page.getByRole('button', { name: '井口取水' }).waitFor();
    }, true);
    await truck.phase('取水与陈旧动作', async () => {
      await perform(truck.page, '井口取水', 3, '井口装水', 2);
      const stale = await call(origin, { action: 'cancel', id: 'T0001', revision: 1, at: 3, note: '旧端拟撤回' });
      assert.equal(stale.code, 409);
      assert.equal(stale.body.code, 'stale');
      await truck.page.getByRole('button', { name: '确认实送' }).waitFor();
    });
    await truck.phase('断线确认和重试同一个回执', async () => {
      await truck.offline(true);
      await truck.page.getByLabel('现场分钟').fill('45');
      await truck.page.getByLabel('实送升数').fill('160');
      await truck.page.getByLabel('办理说明').fill('石阶上只送到一部分');
      await truck.page.getByRole('button', { name: '确认实送' }).click();
      await truck.page.getByRole('button', { name: '重试刚才办理' }).waitFor();
      assert.equal((await call(origin)).body.figures.cargo, 200);
      await truck.offline(false);
      await truck.page.getByRole('button', { name: '重试刚才办理' }).click();
      await truck.page.locator('.mobile[data-revision="3"]').waitFor();
      await truck.page.getByRole('button', { name: '结清回井' }).waitFor();
    });
    await truck.phase('回井计量', async () => {
      await perform(truck.page, '结清回井', 75, '其余有 5 升途中损耗', 4, { label: '回井升数', liters: 35 });
      await truck.page.getByRole('heading', { name: '暂无待办' }).waitFor();
    });
    const totals = (await call(origin)).body.figures;
    assert.deepEqual(totals, { stock: 1155, usable: 1155, reserved: 0, cargo: 0, delivered: 160, lost: 5, starting: 1320 });

    await desk.phase('打开路线详情', async () => {
      await desk.page.goto(origin + '/map?trip=T0001');
      await desk.page.getByRole('table', { name: '推荐路线' }).waitFor();
    }, true);
    await desk.phase('按需展开山路图', async () => {
      await desk.page.getByRole('button', { name: '展开山路图' }).click();
      await desk.page.getByRole('img', { name: '补水路线示意图' }).waitFor();
      await desk.page.getByLabel('图示方向').selectOption('all');
    });
    await desk.phase('从账房查该趟结算', async () => {
      await desk.page.goto(origin + '/settlement?trip=T0001');
      await desk.page.getByRole('table', { name: '预约与实际办理' }).waitFor();
      await desk.page.getByText('出井水量中有 5 升按回井清点归为损耗。').waitFor();
    }, true);
    const csv = await desk.phase('按任务读取原据', async () => {
      await desk.page.getByRole('link', { name: '查看同版本原据' }).click();
      const evidence = desk.page.getByRole('table', { name: '现场水量原据' });
      await evidence.getByText('地块实送').waitFor();
      assert.equal(await evidence.getByRole('row').count(), 5);
      const text = await download(desk.page);
      assert.match(text, /"回井水量"|车辆回井/);
      assert.doesNotMatch(text, /旧端拟撤回/);
      return text;
    }, true);
    const audit = await auditShift(desk, origin);
    const dense = await denseShift(desk, origin);
    const small = await truck.report();
    const operator = await desk.report();
    assert.deepEqual(small.error, []);
    assert.deepEqual(operator.error, []);
    assert.ok(small.phases.every(row => !row.overflow));
    return { small, operator, totals, csv, audit, dense };
  } finally {
    await Promise.all([truck.close(), desk.close()]);
    local.closeAllConnections();
    await new Promise(done => local.close(done));
  }
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? undefined,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const manifest = JSON.parse(await readFile('dist/split/manifest.json', 'utf8'));
  const split = await showcase(browser, 'split');
  const single = await showcase(browser, 'single');
  assert.deepEqual(split.totals, single.totals);
  assert.equal(split.csv, single.csv);
  const cold = split.small.phases[0];
  const all = single.small.phases[0];
  const entryFile = manifest.files.find(row => row.href === manifest.entry);
  const coldScripts = cold.scripts.runs.map(row => row.path);
  assert.equal(coldScripts[0], manifest.entry);
  const reachable = new Set([manifest.entry]);
  for (let changed = true; changed;) {
    changed = false;
    for (const file of manifest.files) {
      if (!reachable.has(file.href)) continue;
      for (const path of [...file.imports, ...file.dynamic]) {
        if (!reachable.has(path)) { reachable.add(path); changed = true; }
      }
    }
  }
  assert.ok(coldScripts.every(path => reachable.has(path)), coldScripts.join(','));
  assert.equal(coldScripts.some(path => path === manifest.files.find(row =>
    row.source.includes('handheld/audit-view.js')).href), false);
  assert.ok(cold.scripts.body < all.scripts.body * .65);
  assert.deepEqual(cold.data.runs.map(row => row.path), ['/api/vehicle/V1']);
  assert.ok(cold.scripts.body < all.scripts.body * .65);
  const map = manifest.files.find(row => row.source.includes('handheld/map-paint.js'));
  assert.equal(split.operator.phases.find(p => p.name === '打开路线详情').scripts.runs.some(row => row.path === map.href), false);
  assert.equal(split.operator.phases.find(p => p.name === '按需展开山路图').scripts.runs.some(row => row.path === map.href), true);
  const auditCold = split.operator.phases.find(p => p.name === '冷开时段核查直到可选待核趟次');
  assert.ok(auditCold.data.transfer <= 9 * 1024, 'audit data wire ' + auditCold.data.transfer);
  assert.ok(auditCold.scripts.transfer <= 18 * 1024, 'audit scripts wire ' + auditCold.scripts.transfer);
  assert.deepEqual(auditCold.data.runs.map(row => row.path), ['/api/audit']);
  assert.deepEqual(split.audit.range, single.audit.range);
  assert.deepEqual(split.audit.detail, single.audit.detail);
  console.log(JSON.stringify({ chromium: browser.version(),
    cold: { split: cold.scripts.body, single: all.scripts.body,
      splitWire: cold.scripts.transfer, singleWire: all.scripts.transfer },
    results: [split, single],
  }, null, 2));
} finally { await browser.close(); }
