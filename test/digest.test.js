import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('9:00 AM IST digest includes after-midnight IST leads even when server TZ is UTC', async (t) => {
  const prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  });

  const s = await startTestServer({ clock: () => new Date('2026-12-24T09:00:00+05:30') });
  t.after(() => s.close());

  const insert = s.db.prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)');
  // Outside window (previous IST day: 2026-12-22 23:59:59.999 IST)
  insert.run('Day Before IST', 'before@mail.example', 'Hi', '2026-12-22T18:29:59.999Z');
  // Inside window: 2026-12-23 00:30:00 IST (previous UTC day!)
  insert.run('After Midnight IST', 'midnight@mail.example', 'Hi', '2026-12-22T19:00:00.000Z');
  // Inside window: 2026-12-23 05:29:00 IST (previous UTC day!)
  insert.run('Before Dawn IST', 'dawn@mail.example', 'Hi', '2026-12-22T23:59:00.000Z');
  // Inside window: 2026-12-23 23:59:00 IST
  insert.run('Late Evening IST', 'evening@mail.example', 'Hi', '2026-12-23T18:29:00.000Z');
  // Outside window (next IST day: 2026-12-24 00:00:00.000 IST)
  insert.run('Next Day IST', 'next@mail.example', 'Hi', '2026-12-23T18:30:00.000Z');

  const res = await s.request('/api/internal/digest', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(res.body.date, '2026-12-23');
  assert.deepEqual(
    res.body.leads.map((l) => l.name),
    ['After Midnight IST', 'Before Dawn IST', 'Late Evening IST'],
  );
});
