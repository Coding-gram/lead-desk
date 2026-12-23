import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { addUser } from './helpers.js';

test('GET /api/leads fetches leads, owner_name, and notes_count in at most 2 queries', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'sales' });

  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)');

  // 12 leads: mix of owned/unassigned, teams, and 0/1/2 notes.
  for (let i = 0; i < 12; i++) {
    const ownerId = i % 3 === 0 ? null : 2;
    const team = i % 4 === 0 ? 'accounts' : 'sales';
    const createdAt = new Date(Date.UTC(2026, 11, 20, 10, i, 0)).toISOString();
    const { lastInsertRowid } = insertLead.run(`Lead ${i}`, `lead${i}@mail.example`, 'Hi', team, ownerId, createdAt);
    for (let n = 0; n < i % 3; n++) {
      insertNote.run(lastInsertRowid, 2, `Note ${n}`, `Note ${n}`);
    }
  }

  let queryCount = 0;
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    queryCount += 1;
    return origPrepare(sql);
  };

  const server = await new Promise((resolve) => {
    const s = createApp({ db }).listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));

  queryCount = 0;
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/leads`, {
    headers: { 'x-user-id': '1' },
  });
  assert.equal(res.status, 200);
  const rows = await res.json();

  assert.equal(rows.length, 12);
  // Ordered newest first (Lead 11 down to Lead 0)
  assert.deepEqual(
    rows.map((r) => r.name),
    Array.from({ length: 12 }, (_, idx) => `Lead ${11 - idx}`),
  );
  // Verify owner_name and notes_count match seeded data
  assert.equal(rows[0].owner_name, 'User 2'); // Lead 11: owner 2, 11 % 3 = 2 notes
  assert.equal(rows[0].notes_count, 2);
  assert.equal(rows[2].owner_name, null); // Lead 9: unassigned, 9 % 3 = 0 notes
  assert.equal(rows[2].notes_count, 0);
  assert.equal(rows[1].owner_name, 'User 2'); // Lead 10: owner 2, 10 % 3 = 1 note
  assert.equal(rows[1].notes_count, 1);

  assert.ok(queryCount <= 2, `Expected at most 2 SQL statements (auth + leads), got ${queryCount}`);
});
