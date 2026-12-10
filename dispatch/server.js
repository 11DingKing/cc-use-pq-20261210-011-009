import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensure, Refusal } from './input.js';
import { register } from './register.js';

const assets = /^\/static\/[a-zA-Z0-9_-]+\.js$/;
const entry = /^\/(?:mobile\/[A-Z][0-9]|map|history|audit|settlement)?$/;

function reply(res, status, content, headers = {}) {
  const type = headers['Content-Type'] ?? 'application/json; charset=utf-8';
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(type.startsWith('application/json') ? JSON.stringify(content) : content);
}

async function payload(req) {
  ensure(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''),
    'media', '办理接口需要 JSON', 415);
  const buffers = [];
  let count = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    count += chunk.length;
    if (count > 16000) {
      req.resume();
      ensure(false, 'size', '办理内容过长', 413);
    }
    buffers.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(buffers).toString('utf8')); }
  catch { throw new Refusal('body', '无法读取提交内容', 400); }
  ensure(value && typeof value === 'object' && !Array.isArray(value), 'body', '需要办理对象', 400);
  return value;
}

function opt(params, name, dflt) {
  if (!params.has(name)) return dflt;
  return /^\d+$/.test(params.get(name)) ? Number(params.get(name)) : NaN;
}

function query(store, req, res, path, params) {
  const truck = /^\/api\/vehicle\/([A-Z][0-9])$/.exec(path);
  if (truck) {
    const round = store.round(truck[1]);
    const tag = '"truck-' + round.id + '-' + round.revision + '"';
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    return reply(res, 200, round, { ETag: tag, 'Cache-Control': 'no-cache' });
  }
  if (path === '/api/desk') return reply(res, 200, store.desk());
  if (path === '/api/options') return reply(res, 200, store.allocation(opt(params, 'from')));
  const trip = params.get('trip');
  if (path === '/api/settlement') return reply(res, 200, store.settlement(trip));
  if (path === '/api/map') return reply(res, 200, store.routes(trip));
  if (path === '/api/audit') {
    const body = store.audit({ from: params.has('from') ? opt(params, 'from') : undefined,
      to: params.has('to') ? opt(params, 'to') : undefined,
      version: params.has('version') ? opt(params, 'version') : undefined });
    const tag = '"audit-' + body.revision + '-' + body.from + '-' + body.to + '"';
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    return reply(res, 200, body, { ETag: tag });
  }
  if (path === '/api/audit/trip') {
    const body = store.auditTrip({ id: params.get('id'),
      from: params.has('from') ? opt(params, 'from') : undefined,
      to: params.has('to') ? opt(params, 'to') : undefined,
      version: params.has('version') ? opt(params, 'version') : undefined });
    const tag = '"audit-' + body.id + '-' + body.revision + '-' + body.from + '-' + body.to + '"';
    if (req.headers['if-none-match'] === tag) {
      res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    return reply(res, 200, body, { ETag: tag });
  }
  const version = opt(params, 'version');
  if (path === '/api/history') {
    return reply(res, 200, store.history({ trip, version, cursor: opt(params, 'cursor', 0), take: opt(params, 'take', 20) }));
  }
  if (path === '/api/water.csv') {
    return reply(res, 200, store.csv({ trip, version }), { 'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="watering-register.csv"' });
  }
  throw new Refusal('route', '没有该办理入口', 404);
}

async function route(store, dist, req, res) {
  const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'POST' && pathname === '/api/actions') {
    const body = await payload(req);
    const result = store.write(req.headers['x-water-operation'], body);
    return reply(res, result.replay ? 200 : 201, result.receipt);
  }
  ensure(req.method === 'GET', 'method', '该入口不接受此操作', 405);
  if (pathname.startsWith('/api/')) return query(store, req, res, pathname, searchParams);
  if (assets.test(pathname)) return reply(res, 200, await readFile(join(dist, pathname)), {
    'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable',
  });
  if (pathname === '/ridge.css') return reply(res, 200, await readFile(join(dist, 'ridge.css')),
    { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
  ensure(entry.test(pathname), 'page', '找不到该页面', 404);
  return reply(res, 200, await readFile(join(dist, 'index.html')), { 'Content-Type': 'text/html; charset=utf-8' });
}

export function service(dist, file = ':memory:') {
  const store = register(file);
  const server = createServer(async (req,res) => {
    try { await route(store, dist, req, res); }
    catch (err) {
      if (res.destroyed) return;
      if (err instanceof Refusal) {
        reply(res, err.status, { code: err.code, message: err.message, detail: err.detail });
      } else {
        const missing = err.code === 'ENOENT';
        if (!missing) console.error(err);
        reply(res, missing ? 404 : 500, { code: missing ? 'build' : 'internal',
          message: missing ? '页面资源未生成，请先构建' : '暂时无法办理' });
      }
    }
  });
  server.on('close', () => store.close());
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const db = resolve(process.env.WATER_DB || 'var/water.sqlite3');
  mkdirSync(dirname(db), { recursive: true });
  const app = service(resolve(process.env.WATER_DIST || 'dist/split'), db);
  app.listen(Number(process.env.PORT || 4186), '127.0.0.1', () => {
    console.log('山地补水调度台 http://127.0.0.1:' + app.address().port);
  });
}
