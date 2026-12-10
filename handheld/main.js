import { anchor, h, status } from './dom.js';

const routes = {
  '/': () => import('./well-desk.js'),
  '/map': () => import('./slope-map.js'),
  '/settlement': () => import('./settlement-view.js'),
  '/audit': () => import('./audit-view.js'),
  '/history': () => import('./history-view.js'),
};
const path = location.pathname;
const sub = /^\/mobile\/([A-Z][0-9])$/.exec(path);
const main = document.querySelector('main');
const mast = document.querySelector('#masthead');
const scope = new AbortController();
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
window.addEventListener('pagehide', () => scope.abort(), { once: true });
mast.replaceChildren(h('strong', {}, '山地补水'), !sub && h('nav', { 'aria-label': '调度导航' },
  anchor('/', '井边调度'), anchor('/audit', '时段核查'), anchor('/map', '路况图'), anchor('/history', '班次证据')));
async function openPage() {
  if (sub) {
    const { mobile } = await import('./mobile-shift.js');
    if (scope.signal.aborted) return;
    return mobile(main, sub[1], scope.signal);
  }
  if (Object.hasOwn(routes, path)) {
    const module = await routes[path]();
    await module.show(main, scope.signal);
  }
}
openPage().catch(err => {
  if (!scope.signal.aborted) main.replaceChildren(status(err.message, true), anchor('/', '返回井边调度'));
});
