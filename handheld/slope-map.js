import { anchor, box, button, field, h, select, status, table, text } from './dom.js';
import { load } from './transport.js';

function routeDetails(data) {
  if (!data.trip) return text('可从井边任务中选择一趟查看推荐去回路线。');
  const names = new Map(data.locations.map(entry => [entry.id, entry.name]));
  return table('推荐路线', ['方向', '节点', '行车时间'], [
    ['上山', data.trip.out.nodes.map(id => names.get(id)).join(' → '), data.trip.out.minutes + ' 分钟'],
    ['回井', data.trip.back.nodes.map(id => names.get(id)).join(' → '), data.trip.back.minutes + ' 分钟'],
  ]);
}
export async function show(main, signal) {
  const id = new URLSearchParams(location.search).get('trip');
  const data = await load('map' + (id ? '?trip=' + encodeURIComponent(id) : ''), signal);
  if (signal.aborted) return;
  const panel = h('div');
  const display = button('展开山路图');
  const canvas = h('canvas', { width: 1000, height: 510, role: 'img', 'aria-label': '补水路线示意图' });
  const legend = select('route', [['out', '上山'], ['all', '上山和回井']], 'out');
  display.addEventListener('click', async () => {
    display.disabled = true;
    try {
      const { renderMap } = await import('./map-paint.js');
      if (signal.aborted) return;
      const draw = () => renderMap(canvas, data, legend.value === 'all');
      draw();
      legend.addEventListener('change', draw);
      panel.replaceChildren(data.trip ? field('图示方向', legend) : null, canvas);
      display.hidden = true;
    } catch (error) {
      if (!signal.aborted) panel.replaceChildren(status(error.message, true));
    } finally { display.disabled = false; }
  });
  const names = new Map(data.locations.map(entry => [entry.id, entry.name]));
  main.replaceChildren(h('h1', {}, '山路和地块'), box(routeDetails(data), display, panel),
    box(table('路段条件', ['起点', '终点', '分钟', '宽级', '坡度'], data.roads.map(road => [
      names.get(road.from), names.get(road.to), road.minutes, road.width, road.grade + '%',
    ]))), anchor('/', '返回井边调度'));
}
