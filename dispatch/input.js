export class Refusal extends Error {
  constructor(code, message, status = 422, detail) {
    super(message);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}
export function ensure(ok, code, message, status, detail) {
  if (!ok) throw new Refusal(code, message, status, detail);
}
export function integer(value, name, min, max) {
  ensure(Number.isSafeInteger(value) && value >= min && value <= max,
    'number', name + '须为 ' + min + ' 至 ' + max + ' 的整数');
  return value;
}
export function note(value) {
  ensure(typeof value === 'string' && value.trim().length && value.trim().length <= 100
    && !/[\u0000-\u001f\u007f]/.test(value), 'remark', '请填写 1 至 100 个字的办理说明');
  return value.trim();
}
export function selected(all, id, name) {
  ensure(typeof id === 'string' && Object.hasOwn(all, id), 'unknown', '找不到' + name, 404);
  return all[id];
}
export function revision(given, expected) {
  ensure(given === expected, 'stale', '调度台已有更新，请读取最新情况', 409, { revision: expected });
}
export function key(id) {
  ensure(typeof id === 'string' && /^[a-zA-Z0-9-]{7,80}$/.test(id), 'request', '缺少有效办理号');
  return id;
}
