import { anchor, box, button, field, h, number, select, status, submit, table, text, time } from './dom.js';
import { alternativesBox } from './alternatives-view.js';
import { load, send } from './transport.js';

const reasons = {
  route: '本车无法安全往返', water: '剩余水量达不到本地块起送量',
  out: '车辆当前未结清回井', met: '本地块实送和预约已覆盖需水',
  late: '超过到场时限或井口收班', occupied: '车辆有重叠预约',
};

const liters = value => value + ' 升';
const rowLink = id => anchor('/settlement?trip=' + encodeURIComponent(id), id);
const action = (fields, defaults = {}) => Object.assign(defaults, Object.fromEntries(fields));

function figures(info) {
  const headings = { stock: '井内实量', usable: '可预约', reserved: '待取水', cargo: '当前车载',
    delivered: '合计实送', lost: '损耗' };
  return h('dl', { class: 'totals' }, Object.entries(headings).map(([name, label]) =>
    h('div', {}, h('dt', {}, label), h('dd', {}, liters(info.figures[name])))));
}

function need(info) {
  return table('地块需水与办理进度', ['地块', '阶段', '旱情', '本日需求', '已承诺', '实送', '尚可预约'],
    info.plots.map(plot => [plot.name, plot.phase, plot.dryness, liters(plot.target), liters(plot.promised),
      liters(plot.delivered), liters(plot.open)]));
}

function trips(info) {
  if (!info.trips.length) return text('本班还没有已登记任务。');
  return table('本班任务', ['任务', '车辆', '地块', '状态', '计划', '约定', '实送', '回井', '损耗', '路线'],
    info.trips.map(trip => [rowLink(trip.id), trip.display, trip.plotName, trip.phase,
      time(trip.slot) + '—' + time(trip.until), liters(trip.liters), liters(trip.actual),
      liters(trip.returned), liters(trip.loss), anchor('/map?trip=' + trip.id, '查看')]));
}

function evaluateLine(view, plot, vehicle) {
  return view.choices.find(row => row.plot === plot.value && row.vehicle === vehicle.value);
}

function editor(info, first, reload, signal) {
  const pick = select('plot', info.plots.map(row => [row.id, row.name]), first.recommendation?.plot);
  const truck = select('vehicle', info.vehicles.map(row => [row.id, row.name]), first.recommendation?.vehicle);
  const from = number('from', first.from, info.minute, 1440);
  const amount = number('liters', first.recommendation?.capacity ?? 0, 0, 0);
  const explanation = h('div', { 'aria-live': 'polite' });
  const feedback = h('div');
  const reason = h('input', { name: 'note', required: true, maxlength: 100 });
  const confirm = button('确认预约', 'submit');
  const check = button('查询建议');
  let current = first;
  let serial = 0;

  function render() {
    const choice = evaluateLine(current, pick, truck);
    const live = choice && !choice.reason;
    amount.min = live ? choice.minimum : 0;
    amount.max = live ? choice.capacity : 0;
    amount.value = live ? choice.capacity : 0;
    confirm.disabled = !live || current.from !== Number(from.value) || current.revision !== info.revision;
    explanation.replaceChildren(choice?.reason
      ? status(reasons[choice.reason], true)
      : h('p', {}, '取水 ' + time(choice.at) + ' · 预计回井 ' + time(choice.end)
        + ' · 可约 ' + liters(choice.minimum) + ' 至 ' + liters(choice.capacity)),
    choice?.conflict && text('与 ' + choice.conflict + ' 让开车辆占用后，建议取水时间已顺延。'),
    choice?.route && text('推荐路线：' + choice.route.names.join(' → ')));
  }
  render();

  for (const input of [pick, truck, from]) input.addEventListener('change', render);
  check.addEventListener('click', async () => {
    const sequence = ++serial;
    check.disabled = true;
    try {
      current = await load('options?from=' + encodeURIComponent(from.value), signal);
      if (signal.aborted || sequence !== serial) return;
      render();
      feedback.replaceChildren(current.revision !== info.revision ? status('账面已改变，请刷新调度台。', true) : null);
    } catch (err) {
      if (!signal.aborted) feedback.replaceChildren(status(err.message, true));
    } finally { check.disabled = false; }
  });
  const form = h('form', {},
    h('div', { class: 'field-grid' }, field('目标地块', pick), field('调度车辆', truck), field('起始分钟', from),
      field('预约水量（升）', amount), field('预约说明', reason)),
    explanation, h('div', { class: 'actions' }, check, confirm), feedback);
  submit(form, confirm, async data => {
    const choice = evaluateLine(current, pick, truck);
    const values = action(data, { revision: current.revision, action: 'reserve', slot: choice.at });
    values.liters = Number(values.liters);
    delete values.from;
    try {
      const result = await send(values);
      if (!signal.aborted) await reload('已创建预约 ' + result.body.id);
    } catch (err) {
      if (!signal.aborted) feedback.replaceChildren(status(err.message, true));
    }
  });
  return box(h('h2', {}, '预约补水'), form);
}

function cancellations(info, reload, signal) {
  const live = info.trips.filter(row => row.status === 'reserved');
  if (!live.length) return null;
  const go = button('撤回预约', 'submit');
  const ask = h('input', { name: 'note', maxlength: 100, required: true });
  const list = select('id', live.map(row => [row.id, row.id + ' · ' + row.plotName]));
  const warning = h('div');
  const form = h('form', {}, field('待撤回任务', list), field('撤回原因', ask), go, warning);
  submit(form, go, async data => {
    try {
      await send(action(data, { action: 'cancel', at: info.minute, revision: info.revision }));
      if (!signal.aborted) await reload('预约已撤回，未取的水量重新可用。');
    } catch (err) {
      if (!signal.aborted) warning.replaceChildren(status(err.message, true));
    }
  });
  return box(h('h2', {}, '释放预约'), form);
}

export async function show(main, signal) {
  async function refresh(message) {
    const info = await load('desk', signal);
    const choices = await load('options', signal);
    if (signal.aborted) return;
    const station = h('div', { 'data-desk-revision': info.revision });
    const manual = button('刷新井边账');
    manual.addEventListener('click', () => refresh().catch(error => station.append(status(error.message, true))));
    station.append(...[h('h1', {}, info.title), text('班次至第 ' + info.minute + ' 分钟 · 原有 ' + liters(info.figures.starting)),
      message ? status(message) : null, figures(info), box(need(info)), alternativesBox(info, choices), editor(info, choices, refresh, signal),
      box(h('h2', {}, '值勤入口'),
        h('div', { class: 'actions' }, info.vehicles.map(row => anchor('/mobile/' + row.id, row.name)), manual)),
      box(trips(info)), cancellations(info, refresh, signal)].filter(Boolean));
    main.replaceChildren(station);
  }
  await refresh();
}
