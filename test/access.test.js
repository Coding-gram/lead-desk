import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

async function setupTeamLeads(t) {
  const s = await startTestServer();
  t.after(() => s.close());
  addUser(s.db, { id: 2, role: 'manager', team: 'sales' });
  const sales = await s.request('/api/leads', {
    method: 'POST',
    body: { name: 'Sales Lead', email: 'sales@mail.example', message: 'Quote', team: 'sales' },
  });
  const accounts = await s.request('/api/leads', {
    method: 'POST',
    body: { name: 'Accounts Lead', email: 'accounts@mail.example', message: 'Invoice', team: 'accounts' },
  });
  return { ...s, salesId: sales.body.id, accountsId: accounts.body.id };
}

test('sales manager only sees sales leads in list', async (t) => {
  const s = await setupTeamLeads(t);
  const res = await s.request('/api/leads', { userId: 2 });
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.map((l) => l.team),
    ['sales'],
  );
});

test('sales manager cannot view an accounts lead by id', async (t) => {
  const s = await setupTeamLeads(t);
  const res = await s.request(`/api/leads/${s.accountsId}`, { userId: 2 });
  assert.equal(res.status, 404);
});

test('sales manager cannot add a note to an accounts lead', async (t) => {
  const s = await setupTeamLeads(t);
  const res = await s.request(`/api/leads/${s.accountsId}/notes`, {
    method: 'POST',
    userId: 2,
    body: { text: 'Should be rejected' },
  });
  assert.equal(res.status, 404);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = ?').get(s.accountsId).n, 0);
});
