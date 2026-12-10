import { anchor, box, button, field, h, status, table, text, time } from './dom.js';
import { load } from './transport.js';

function rows(list) {
  return table('现场水量原据', ['版次', '任务', '发生时间', '地块', '动作', '水量', '说明'], list.map(row => [
    row.seq, row.trip, time(row.at), row.plot, row.label,
    row.amount === null || row.amount === undefined ? '—' : row.amount + ' 升', row.note,
  ]));
}
export async function show(main, signal) {
  const query = new URLSearchParams(location.search);
  const trip = query.get('trip') ?? '';
  const feed = h('div');
  const feedback = h('div', { 'aria-live': 'polite' });
  const follow = button('查看下一页');
  const all = anchor('/history', '全班证据');
  const trips = h('input', { value: trip, name: 'trip', maxlength: 24 });
  const find = button('查看任务证据', 'submit');
  const form = h('form', {}, field('按任务号查证', trips), find);
  form.addEventListener('submit', event => {
    event.preventDefault();
    location.assign('/history?' + new URLSearchParams(trips.value.trim() ? { trip: trips.value.trim() } : {}));
  });
  const first = new URLSearchParams({ take: '8' });
  if (trip) first.set('trip', trip);
  if (query.has('version')) first.set('version', query.get('version'));
  let page = await load('history?' + first, signal);
  if (signal.aborted) return;
  const version = page.version;
  const held = new URLSearchParams({ version });
  if (trip) held.set('trip', trip);
  let records = [...page.events];

  function render() {
    feed.replaceChildren(records.length ? rows(records) : text('所选范围暂无记录。'));
    follow.hidden = page.next === null;
  }
  follow.addEventListener('click', async () => {
    if (follow.disabled || page.next === null) return;
    follow.disabled = true;
    try {
      const params = new URLSearchParams(held);
      params.set('cursor', String(page.next));
      params.set('take', '8');
      page = await load('history?' + params, signal);
      if (signal.aborted) return;
      records = [...records, ...page.events];
      render();
    } catch (error) {
      if (!signal.aborted) feedback.replaceChildren(status(error.message, true));
    } finally { follow.disabled = false; }
  });
  render();
  main.replaceChildren(h('h1', {}, '班次证据'),
    box(h('p', {}, '截至第 ' + version + ' 版 · ' + (trip || '全班')),
      h('div', { class: 'actions' }, anchor('/api/water.csv?' + held, '下载补水 CSV'),
        anchor('/history?' + held, '打开此证据版本'), trip ? all : null), form, feed, follow, feedback));
}
