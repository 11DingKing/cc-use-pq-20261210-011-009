import { anchor, box, button, field, h, notice, number, status, submit, table, text, time } from './dom.js';
import { api, send } from './transport.js';

const stateNames = { concluded: '已回井', pending: '待核' };
const reasonNames = { delivery: '缺送达回执', return: '尚未回井' };
const amount = value => value === null || value === undefined ? '—' : value + ' 升';
const rangeLabel = data => time(data.from) + '—' + time(data.to) + ' · 第 ' + data.revision + ' 版';

function summaryBox(data) {
  const figures = [
    ['核查结论', data.summary.concluded + ' 趟可办结'],
    ['待核', data.summary.pending + ' 趟'],
    ['时段内取水', amount(data.summary.drawn)],
    ['时段内实送', amount(data.summary.delivered)],
    ['已回井', data.summary.concluded ? amount(data.summary.returned) : '待核'],
    ['有据损耗', data.summary.concluded ? amount(data.summary.lost) : '待核'],
    ['待核在途', amount(data.summary.pendingCargo)],
  ];
  return h('div', {}, h('h2', {}, '所选时段结论'),
    h('p', { class: 'minor' }, '核查范围 ' + rangeLabel(data)),
    h('dl', { class: 'totals' }, figures.map(([name, value]) =>
      h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    data.summary.pending
      ? notice('有 ' + data.summary.pending + ' 趟尚在途或缺回执，列为待核，未按零损耗办结。')
      : status('本时段各趟均已回井，水量与有据损耗可办结。'));
}

function tripTable(data, choose, currentId) {
  if (!data.trips.length) return text('此时段没有出井记录。');
  const rows = data.trips.map(row => [
    (() => {
      const open = h('button', { type: 'button', class: 'linkish', 'data-id': row.id,
        'aria-pressed': row.id === currentId ? 'true' : null }, row.id);
      open.addEventListener('click', () => choose(row.id));
      return open;
    })(),
    row.vehicle, row.plot,
    h('span', { class: 'tag ' + row.state }, stateNames[row.state]
      + (row.reason ? ' · ' + reasonNames[row.reason] : '')),
    amount(row.drawn), amount(row.delivered), amount(row.returned),
    row.state === 'concluded' ? amount(row.loss) : '待核',
    row.changed ? '归属已核定' : row.open ? '异议待核定' : '—',
  ]);
  return table('时段内出井趟次', ['趟次', '车辆', '地块', '结论', '取水', '实送', '回井', '损耗', '异议'], rows);
}

function conclusionDetail(row) {
  if (row.state === 'concluded') return '已回井，损耗 ' + amount(row.loss);
  return '待核' + (row.reason ? '（' + reasonNames[row.reason] + '）' : '');
}

function diff(previous, next) {
  if (!previous) return [];
  const before = new Map(previous.trips.map(row => [row.id, row]));
  const changes = [];
  for (const row of next.trips) {
    const old = before.get(row.id);
    if (!old) {
      changes.push(row.id + ' 进入本时段，结论为' + conclusionDetail(row));
    } else if (old.state !== row.state) {
      changes.push(row.id + ' 结论由' + conclusionDetail(old) + '改为' + conclusionDetail(row));
    } else if (old.loss !== row.loss) {
      changes.push(row.id + ' 损耗由 ' + amount(old.loss) + ' 改为 ' + amount(row.loss));
    } else if (old.reason !== row.reason) {
      changes.push(row.id + ' 待核原因变为' + (reasonNames[row.reason] ?? '无'));
    } else if (old.changed !== row.changed) {
      changes.push(row.id + ' 归属' + (row.changed ? '已核定' : '不再标记核定') + '，结论未变');
    } else if (old.open !== row.open) {
      changes.push(row.id + ' 待核异议由 ' + old.open + ' 条变为 ' + row.open + ' 条，结论未变');
    }
  }
  for (const old of previous.trips) if (!next.trips.some(row => row.id === old.id)) {
    changes.push(old.id + ' 已移出本时段');
  }
  return changes;
}

export async function show(main, signal) {
  const query = new URLSearchParams(location.search);
  const feedback = h('div', { 'aria-live': 'polite' });
  const changes = h('div', { 'aria-live': 'polite' });
  const summary = h('div');
  const list = h('div');
  const detail = h('div');
  const from = number('from', query.get('from') ?? '', 0, 1440);
  const to = number('to', query.get('to') ?? '', 0, 1440);
  const find = button('核查此时段', 'submit');
  const reread = button('读取最新核定');
  const handoff = anchor('/audit', '本时段核查链接');
  const form = h('form', {}, h('div', { class: 'field-grid' }, field('起算分钟', from),
    field('截止分钟', to), h('div', { class: 'actions' }, find)));
  let range = null;
  let tag = '';
  let currentId = query.get('trip') || null;
  let detailData = null;
  let detailView = null;
  let previous = null;
  let evidenceOpen = false;
  let focusedId = null;

  detail.addEventListener('toggle', event => {
    if (event.target.matches('details.evidence')) evidenceOpen = event.target.open;
  }, true);
  const rangeParams = () => new URLSearchParams({ from: String(range.from), to: String(range.to) });

  function remember() {
    if (!range) return;
    const params = rangeParams();
    if (currentId) params.set('trip', currentId);
    history.replaceState(null, '', '/audit?' + params);
  }

  function paintList() {
    summary.replaceChildren(summaryBox(range));
    list.replaceChildren(tripTable(range, choose, currentId));
  }

  function paint() {
    summary.replaceChildren(summaryBox(range));
    list.replaceChildren(tripTable(range, choose, currentId));
    if (detailView && detailData) {
      detailView.render(detail, detailData, { act, evidenceOpen });
    } else {
      detail.replaceChildren();
    }
    const target = focusedId && list.querySelector('button[data-id="' + focusedId + '"]');
    if (target) target.focus();
  }

  function choose(id) {
    focusedId = id;
    return select(id);
  }

  async function loadDetail(id) {
    if (!detailView) {
      detailView = await import('./audit-detail.js');
      if (signal.aborted) return false;
    }
    const params = new URLSearchParams({ id, from: String(range.from), to: String(range.to) });
    detailData = (await api('audit/trip?' + params, { signal })).body;
    return !signal.aborted;
  }

  async function select(id) {
    find.disabled = true;
    try {
      if (currentId !== id) evidenceOpen = false;
      currentId = id;
      if (!(await loadDetail(id))) return;
      paint();
      feedback.replaceChildren(status('已打开 ' + id + ' 在 ' + rangeLabel(range) + ' 的核查。'));
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(status(error.message, true));
    } finally { find.disabled = false; }
  }

  async function act(body, message) {
    find.disabled = true;
    try {
      await send(body);
      if (signal.aborted) return;
      await pull(range.from, range.to, true);
      if (signal.aborted) return;
      paint();
      feedback.replaceChildren(status(message + '；核查范围仍是 ' + rangeLabel(range) + '。'));
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(status(error.message, true));
    } finally { find.disabled = false; }
  }

  async function pull(nextFrom, nextTo, keepDetail) {
    const params = new URLSearchParams();
    if (nextFrom !== undefined && nextFrom !== '' && !Number.isNaN(nextFrom)) params.set('from', String(nextFrom));
    if (nextTo !== undefined && nextTo !== '' && !Number.isNaN(nextTo)) params.set('to', String(nextTo));
    const result = await api('audit?' + params, { signal });
    if (signal.aborted) return false;
    const arrived = diff(previous, result.body);
    range = result.body;
    tag = result.tag ?? '';
    from.value = range.from;
    to.value = range.to;
    if (arrived.length) changes.replaceChildren(status('核查更新：' + arrived.join('；')));
    if (!keepDetail || !range.trips.some(row => row.id === currentId)) {
      currentId = null;
      detailData = null;
      evidenceOpen = false;
    }
    if (currentId && !(await loadDetail(currentId))) return false;
    previous = range;
    return true;
  }

  submit(form, find, async data => {
    const nextFrom = data.get('from') === '' ? undefined : Number(data.get('from'));
    const nextTo = data.get('to') === '' ? undefined : Number(data.get('to'));
    find.disabled = true;
    try {
      if (!(await pull(nextFrom, nextTo, false))) return;
      paint();
      feedback.replaceChildren(status('已核查 ' + rangeLabel(range) + '。'));
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(status(error.message, true));
    } finally { find.disabled = false; }
  });

  reread.addEventListener('click', async () => {
    if (reread.disabled) return;
    reread.disabled = true;
    try {
      const result = await api('audit?' + rangeParams(), { signal });
      if (signal.aborted) return;
      const arrived = diff(range, result.body);
      range = result.body;
      tag = result.tag ?? tag;
      if (currentId && !(await loadDetail(currentId))) return;
      paint();
      changes.replaceChildren(arrived.length
        ? status('期间到达核定结果：' + arrived.join('；')) : status('已核对，所选时段结论暂无变化。'));
    } catch (error) {
      if (!signal.aborted) changes.replaceChildren(status(error.message, true));
    } finally { reread.disabled = false; }
  });

  if (!(await pull(query.get('from') === null ? undefined : Number(query.get('from')),
    query.get('to') === null ? undefined : Number(query.get('to')), false))) return;
  if (currentId) {
    if (range.trips.some(row => row.id === currentId)) await select(currentId);
    else currentId = null;
  }
  if (signal.aborted) return;
  paint();
  main.replaceChildren(h('h1', {}, '时段核查'),
    box(h('p', {}, '选一个连续时段：已回井水量与有据损耗形成结论；尚在途或缺回执的趟次列为待核，不记作零损耗。'), form),
    h('div', { class: 'actions' }, reread, handoff, anchor('/history', '全班证据'), anchor('/', '返回井边调度')),
    summary, changes, list, detail, feedback);

  const timer = setInterval(async () => {
    if (document.hidden || signal.aborted || !range) return;
    try {
      const result = await api('audit?' + rangeParams(), { signal,
        headers: tag ? { 'If-None-Match': tag } : {} });
      if (signal.aborted || !result.body) return;
      const arrived = diff(range, result.body);
      range = result.body;
      tag = result.tag ?? tag;
      if (!arrived.length) return;
      changes.replaceChildren(status('期间到达核定结果：' + arrived.join('；')));
      if (currentId && !(await loadDetail(currentId))) return;
      if (signal.aborted) return;
      const editing = detail.contains(document.activeElement)
        && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
      if (editing) paintList(); else paint();
    } catch { /* 保留已显示的区间，下次再核对 */ }
  }, 15000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
