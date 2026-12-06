import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bunny-smoke-'));
const file = path.join(root, 'bunny.sqlite');
try {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.exec('CREATE TABLE users (telegram_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const write = db.prepare('INSERT INTO users (telegram_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at');
  const writeSetting = db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
  db.transaction(() => write.run('123456789', JSON.stringify({ tok: 42, h: [{ r: 'u', t: 'smoke' }] }), Date.now()))();
  db.transaction(() => writeSetting.run('config', JSON.stringify({ maintenance: { on: true } }), Date.now()))();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  db.close();

  const reopened = new Database(file);
  const row = reopened.prepare('SELECT data FROM users WHERE telegram_id = ?').get('123456789');
  assert.deepEqual(JSON.parse(row.data), { tok: 42, h: [{ r: 'u', t: 'smoke' }] });
  assert.deepEqual(JSON.parse(reopened.prepare('SELECT value FROM app_settings WHERE key = ?').get('config').value), { maintenance: { on: true } });
  reopened.pragma('wal_checkpoint(TRUNCATE)');
  reopened.close();

  JSON.parse(fs.readFileSync(new URL('../railway.json', import.meta.url), 'utf8'));
  JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  console.log('SQLite WAL + transaction + restart persistence: PASS');
  console.log('Railway/package JSON configuration: PASS');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
