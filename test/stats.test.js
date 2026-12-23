import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

async function startInstance(t, db, clock) {
  const app = createApp({ db, mailer: createMailer(db, { delayMs: 0 }), clock });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async request(path, { method = 'GET', body } = {}) {
      const res = await fetch(base + path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    },
  };
}

test('leadsToday is shared across app instances using the same DB', async (t) => {
  const db = openDb(':memory:');
  migrate(db);
  const instanceA = await startInstance(t, db);
  const instanceB = await startInstance(t, db);

  const created = await instanceA.request('/api/leads', {
    method: 'POST',
    body: { name: 'Lambda Lead', email: 'lambda@mail.example', message: 'Hi' },
  });
  assert.equal(created.status, 201);

  const stats = await instanceB.request('/api/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body.leadsToday, 1);
});

test('leadsToday counts only today in IST even when server TZ is UTC', async (t) => {
  const prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  });

  const db = openDb(':memory:');
  migrate(db);
  // 2026-12-24 01:00:00 IST (still 2026-12-23 in UTC)
  const server = await startInstance(t, db, () => new Date('2026-12-24T01:00:00+05:30'));

  const insert = db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)');
  // Previous IST day: 2026-12-23 23:59:59.999 IST
  insert.run('Yesterday IST', 'y@mail.example', 'Hi', '2026-12-23T18:29:59.999Z');
  // Current IST day start: 2026-12-24 00:00:00.000 IST
  insert.run('Midnight IST', 'm@mail.example', 'Hi', '2026-12-23T18:30:00.000Z');
  // Current IST day: 2026-12-24 00:45:00.000 IST
  insert.run('After Midnight IST', 'a@mail.example', 'Hi', '2026-12-23T19:15:00.000Z');

  const stats = await server.request('/api/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body.leadsToday, 2);
});
