import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { addUser } from './helpers.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'migrations');
const NOTE_TEXT = 'Called customer, waiting on reply.';

// Simulates production after migrations 001-003 have already been applied,
// with a note written before migration 003 added the `content` column.
function createProductionDbAt003() {
  const db = openDb(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const apply = (name) => {
    db.exec(readFileSync(join(MIGRATIONS_DIR, name), 'utf8'));
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, '2026-01-01T00:00:00.000Z');
  };

  apply('001_init.sql');
  apply('002_notes.sql');
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  db.prepare('INSERT INTO leads (id, name, email, message) VALUES (1, ?, ?, ?)').run(
    'Pre-Migration Lead',
    'pre@mail.example',
    'Hello',
  );
  db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (1, 1, ?)').run(NOTE_TEXT);
  apply('003_notes_content.sql');

  migrate(db);
  return db;
}

test('migration backfills notes.content when 003 was already applied', () => {
  const db = createProductionDbAt003();
  const row = db.prepare('SELECT content FROM notes WHERE lead_id = 1').get();
  assert.equal(row.content, NOTE_TEXT);
});

test('GET /api/leads/:id returns pre-migration note text', async (t) => {
  const db = createProductionDbAt003();
  const server = await new Promise((resolve) => {
    const s = createApp({ db }).listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads/1`, {
    headers: { 'x-user-id': '1' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.notes[0].text, NOTE_TEXT);
});
