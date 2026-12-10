export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}
export const anchor = (href, label) => h('a', { href }, label);
export const box = (...items) => h('section', { class: 'box' }, items);
export const text = (value, kind = 'minor') => h('p', { class: kind }, value);
export const button = (value, type = 'button') => h('button', { type }, value);
export const status = (value, error) => h('p', { class: error ? 'error' : 'feedback', role: error ? 'alert' : 'status' }, value);
export const notice = value => h('p', { class: 'notice', role: 'status' }, value);
export function field(label, input) {
  return h('label', {}, h('span', {}, label), input);
}
export function select(name, options, value) {
  const node = h('select', { name }, options.map(([id, label]) => h('option', { value: id }, label)));
  if (value !== undefined) node.value = value;
  return node;
}
export function number(name, value, lower, upper) {
  return h('input', { name, type: 'number', step: 1, min: lower, max: upper, value, required: true });
}
export function time(minute) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}
export function table(name, fields, data) {
  return h('div', { class: 'scroller', tabindex: 0, 'aria-label': name, role: 'region' }, h('table', {},
    h('caption', {}, name),
    h('thead', {}, h('tr', {}, fields.map(title => h('th', { scope: 'col' }, title)))),
    h('tbody', {}, data.map(row => h('tr', {}, row.map(cell => h('td', {}, cell)))))));
}
export function submit(form, control, run) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (control.disabled) return;
    control.disabled = true;
    try { await run(new FormData(form)); }
    finally { control.disabled = false; }
  });
}
