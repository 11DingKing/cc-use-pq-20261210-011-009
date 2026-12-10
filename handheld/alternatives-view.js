import { box, h, status, table, text, time } from './dom.js';

const blocked = {
  route: '存在不通行的窄段或陡坡', water: '达不到本地块起送线',
  out: '本车上一趟尚未回井', met: '该地块需水已被覆盖', late: '到场或回井超时',
};

function briefing(selection, vehicles) {
  if (!selection) return status('从当前班次起点没有可直接办理的车辆与地块组合。', true);
  return h('p', {}, '建议优先给 ' + selection.name + ' 补水，使用 ' + vehicles.get(selection.vehicle)
    + ' 于 ' + time(selection.at) + ' 取 ' + selection.capacity + ' 升水。');
}

function viewRows(result, vehicles) {
  return result.choices.map(option => {
    const canTake = !option.reason;
    const range = canTake ? time(option.at) + '—' + time(option.end) : '—';
    const supply = canTake ? option.minimum + '—' + option.capacity + ' 升' : '—';
    const notes = canTake ? option.conflict ? '避让 ' + option.conflict + ' 后可办理' : '可办理'
      : blocked[option.reason];
    const route = option.route ? option.route.out.minutes + ' / ' + option.route.back.minutes + ' 分钟' : '—';
    return [option.name, vehicles.get(option.vehicle), range, supply, route, notes];
  });
}

export function alternativesBox(info, result) {
  const vehicles = new Map(info.vehicles.map(row => [row.id,row.name]));
  const matched = info.revision === result.revision;
  const details = h('details', {}, h('summary', {}, '比较各车和地块'), matched
    ? table('当前可办条件', ['地块','车辆','占用时段','可约水量','去程 / 回程','办理条件'],
      viewRows(result, vehicles))
    : status('配水建议来自较新的账面，请刷新井边台再确认。', true));
  return box(h('h2', {}, '本班配水建议'), matched ? briefing(result.recommendation, vehicles) : null,
    text('建议先满足旱情紧急的地块，候选仍受井水、车辆、地形和收班时间约束。'), details);
}
