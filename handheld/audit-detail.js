import { field, h, notice, number, submit, table, text, time } from './dom.js';

const amount = value => value === null || value === undefined ? '—' : value + ' 升';
const reasonNames = { delivery: '缺送达回执', return: '尚未回井' };

function objectionForm(detail, segment, act) {
  const at = number('at', detail.now, detail.now, 1440);
  const to = number('to', segment.at, 0, 1440);
  const remark = h('input', { name: 'note', maxlength: 100, required: true });
  const go = h('button', { type: 'submit' }, '提交异议');
  const form = h('form', { class: 'compact' }, field('登记分钟', at), field('归属分钟', to),
    field('异议说明', remark), go);
  submit(form, go, data => act({
    action: 'object', revision: detail.revision, id: detail.id, at: Number(data.get('at')),
    segment: segment.action, toAt: Number(data.get('to')), note: data.get('note'),
  }, '已提交' + segment.label + '段归属异议'));
  return form;
}

function segmentsBlock(detail, act) {
  const rows = detail.segments.map(segment => [
    segment.label,
    time(segment.originalAt),
    time(segment.at) + (segment.changed ? '（已核定）' : ''),
    amount(segment.liters),
    segment.inRange ? '在时段内' : '时段外',
    segment.open.length ? '异议 ' + segment.open.map(row => row.id + '→' + time(row.to)).join('、')
      : h('details', {}, h('summary', {}, '提出归属异议'), objectionForm(detail, segment, act)),
  ]);
  return table('取水、实送与回井归属', ['段', '原记录', '现归属', '水量', '时段', '异议'], rows);
}

function confirmForm(detail, objection, act) {
  const at = number('at', detail.now, detail.now, 1440);
  const remark = h('input', { name: 'note', maxlength: 100, required: true });
  const go = h('button', { type: 'submit' }, '核定归属');
  const form = h('form', { class: 'compact' }, field('核定分钟', at), field('核定说明', remark), go);
  submit(form, go, data => act({
    action: 'confirm', revision: detail.revision, id: detail.id, objection: objection.id,
    at: Number(data.get('at')), note: data.get('note'),
  }, '已核定 ' + objection.id + '，原记录保留'));
  return form;
}

function objectionBlock(detail, act) {
  if (!detail.open.length) return null;
  return h('div', {}, h('h2', {}, '待核定异议'), detail.open.map(objection => h('div', { class: 'objection' },
    h('p', {}, objection.id + ' · ' + objection.label + '段 ' + time(objection.from)
      + ' → ' + time(objection.to) + ' · 第 ' + objection.submittedRevision + ' 版提交'),
    confirmForm(detail, objection, act))));
}

function impactBlock(detail) {
  if (!detail.changes.length) return null;
  const notes = detail.changes.map(change => {
    const scope = change.bands.length
      ? '影响 ' + change.bands.map(band => time(band.from) + '—' + time(band.to)).join('、') + ' 的结论'
      : '所选时段结论未改变';
    return h('li', {}, change.id + ' 把' + change.label + '段由 ' + time(change.from) + ' 归到 '
      + time(change.to) + '（' + change.note + '），' + scope + '。');
  });
  return h('div', {}, h('h2', {}, '已核定异议的影响'), h('ul', {}, notes),
    text('取水、实送和回井水量均保留原值，只改实际归属时间。'));
}

function evidenceBlock(detail) {
  const rows = detail.evidence.map(row => [
    row.seq, row.label, time(row.at), amount(row.amount), row.note,
    row.inRange ? '本时段' : '此前依据',
  ]);
  return h('div', {}, h('h2', {}, '结论所依据的原据'),
    text('与 ' + time(detail.from) + '—' + time(detail.to) + ' 第 ' + detail.revision + ' 版一致，展开不再另取范围。'),
    h('details', { class: 'evidence' },
      h('summary', {}, '展开本时段原据 · ' + time(detail.from) + '—' + time(detail.to) + ' 第 ' + detail.revision + ' 版'),
      table('时段核查原据', ['版次', '动作', '现场分钟', '水量', '说明', '范围'], rows)),
    h('div', { class: 'actions' },
      h('a', { href: '/history?trip=' + encodeURIComponent(detail.id) + '&version=' + detail.revision }, '查看该趟全部原据'),
      h('a', { href: '/api/water.csv?trip=' + encodeURIComponent(detail.id) + '&version=' + detail.revision }, '下载该趟 CSV')));
}

export function render(host, detail, { act, evidenceOpen }) {
  const box = h('section', { class: 'box' },
    h('h2', {}, '趟次 ' + detail.id + ' · ' + detail.plot + ' · ' + detail.vehicle),
    detail.state === 'concluded'
      ? h('p', { class: 'phase' }, '所选时段内已回井，形成核查结论')
      : notice('所选时段内待核：' + reasonNames[detail.reason] + '，尚未形成损耗结论'),
    text('下面水量为本趟累计原值，不因时段或异议改写。'),
    h('dl', { class: 'inline' }, [
      ['取水（全班累计）', amount(detail.drawn)],
      ['实送（全班累计）', amount(detail.delivered)],
      ['回井（全班累计）', amount(detail.returned)],
      ['损耗（本时段结论）', detail.state === 'concluded' ? amount(detail.loss) : '待核'],
    ].map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    segmentsBlock(detail, act), objectionBlock(detail, act), impactBlock(detail), evidenceBlock(detail));
  host.replaceChildren(box);
  const open = host.querySelector('details.evidence');
  if (open && evidenceOpen) open.open = true;
}
