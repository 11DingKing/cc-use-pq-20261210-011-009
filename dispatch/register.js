import { DatabaseSync } from 'node:sqlite';
import { allocation } from './candidates.js';
import { settlement } from './settlement.js';
import { freshDay, record } from './shift.js';
import { key, ensure } from './input.js';
import { auditDetail, auditRange } from './audit.js';
import { deskSnapshot, evidenceCsv, historyPage, mapSnapshot, vehicleSnapshot } from './readout.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  }
  return value;
}

export function register(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS journal (number INTEGER PRIMARY KEY CHECK(number=1), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS dispatch_receipt (id TEXT PRIMARY KEY, request TEXT NOT NULL, reply TEXT NOT NULL);
  `);
  db.prepare('INSERT OR IGNORE INTO journal (number,body) VALUES (1,?)').run(JSON.stringify(freshDay()));
  const state = db.prepare('SELECT body FROM journal WHERE number=1');
  const save = db.prepare('UPDATE journal SET body=? WHERE number=1');
  const find = db.prepare('SELECT request,reply FROM dispatch_receipt WHERE id=?');
  const saveReceipt = db.prepare('INSERT INTO dispatch_receipt (id,request,reply) VALUES (?,?,?)');
  const current = () => JSON.parse(state.get().body);
  return {
    write(id, input) {
      key(id);
      const request = JSON.stringify(canonical(input));
      db.exec('BEGIN IMMEDIATE');
      try {
        const seen = find.get(id);
        if (seen) {
          ensure(request === seen.request, 'reuse', '此办理号已用于另一笔动作', 409);
          db.exec('COMMIT');
          return { replay: true, receipt: JSON.parse(seen.reply) };
        }
        const { day, receipt } = record(current(), input);
        save.run(JSON.stringify(day));
        saveReceipt.run(id, request, JSON.stringify(receipt));
        db.exec('COMMIT');
        return { replay: false, receipt };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    desk: () => deskSnapshot(current()),
    round: (id) => vehicleSnapshot(current(), id),
    settlement: (id) => settlement(current(), id),
    routes: (id) => mapSnapshot(current(), id),
    allocation: (from) => allocation(current(), from),
    audit: (params) => auditRange(current(), params),
    auditTrip: (params) => auditDetail(current(), params),
    history(params) {
      const day = current();
      return historyPage(day, { ...params, version: params.version ?? day.revision });
    },
    csv(params) {
      const day = current();
      return evidenceCsv(day, { ...params, version: params.version ?? day.revision });
    },
    close: () => db.close(),
  };
}
