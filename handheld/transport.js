export async function api(path, options = {}) {
  const res = await fetch('/api/' + path, options);
  if (res.status === 304) return { tag: options.headers?.['If-None-Match'], body: null };
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.message || '暂时无法读取调度台'), {
    code: body.code, info: body.detail, status: res.status,
  });
  return { tag: res.headers.get('ETag'), body };
}

export async function load(path, signal) {
  return (await api(path, { signal })).body;
}

export function send(body, operation = crypto.randomUUID()) {
  return api('actions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Water-Operation': operation },
    body: JSON.stringify(body),
  });
}
