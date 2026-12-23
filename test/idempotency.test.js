import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { createMailer } from '../server/lib/mailer.js';

async function startIdempotencyServer(t, delayMs = 30) {
  const db = openDb(':memory:');
  migrate(db);
  const app = createApp({ db, mailer: createMailer(db, { delayMs }) });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    async postLead(body) {
      const res = await fetch(`${base}/api/leads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    },
  };
}

test('sequential retry with same submission_id creates 1 lead and 1 email', async (t) => {
  const s = await startIdempotencyServer(t, 5);
  const payload = {
    name: 'Retry User',
    email: 'retry@mail.example',
    message: 'Need a quote',
    submission_id: 'sub-retry-1',
  };

  const first = await s.postLead(payload);
  const second = await s.postLead(payload);

  assert.equal(first.status, 201);
  assert.ok([200, 201].includes(second.status));
  assert.equal(second.body.id, first.body.id);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});

test('concurrent double-submit with same submission_id creates 1 lead and 1 email', async (t) => {
  const s = await startIdempotencyServer(t, 30);
  const payload = {
    name: 'Double Tap',
    email: 'double@mail.example',
    message: 'Slow connection',
    submission_id: 'sub-double-1',
  };

  const [first, second] = await Promise.all([s.postLead(payload), s.postLead(payload)]);

  assert.ok([200, 201].includes(first.status));
  assert.ok([200, 201].includes(second.status));
  assert.equal(second.body.id, first.body.id);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});

test('multiple leads without submission_id both succeed', async (t) => {
  const s = await startIdempotencyServer(t, 5);

  const first = await s.postLead({ name: 'One', email: 'one@mail.example', message: 'Hi' });
  const second = await s.postLead({ name: 'Two', email: 'two@mail.example', message: 'Hello' });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(second.body.id, first.body.id);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
});
