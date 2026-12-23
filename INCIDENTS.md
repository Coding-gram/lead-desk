# Lead Desk — Incident Report

## 1. Late-night leads missing from next morning's summary
- **How I found it:** _TBD_
- **Root cause:** _TBD_
- **Fix:** _TBD_
- **Verification:** _TBD_

## 2. "Leads today" counter drops back to zero on the live site
- **How I found it:** _TBD_
- **Root cause:** _TBD_
- **Fix:** _TBD_
- **Verification:** _TBD_

## 3. Leads list takes several seconds with a few hundred leads
- **How I found it:** _TBD_
- **Root cause:** _TBD_
- **Fix:** _TBD_
- **Verification:** _TBD_

## 4. Sales manager can see leads belonging to the Accounts team
- **How I found it:** Inspected `server/lib/access.js`, `server/app.js`, and `server/seed.js`. Seed users and lead teams were assigned properly, so I traced how `GET /api/leads` and the single-lead routes enforce team authorization.
- **Root cause:** Three backend access-control gaps:
  1. In `server/lib/access.js`, `leadScope()` grouped `manager` together with `admin` (`if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] }`), giving managers visibility into leads from all teams instead of only their own.
  2. In `server/app.js`, `GET /api/leads/:id` queried `SELECT * FROM leads WHERE id = ?` without applying `leadScope(req.user)`, allowing a sales manager (or any authenticated user) to read an Accounts lead and its notes directly by ID.
  3. In `server/app.js`, `POST /api/leads/:id/notes` also checked only `WHERE id = ?`, allowing notes to be posted to out-of-scope leads by ID.
- **Fix:**
  - Updated `leadScope()` in `server/lib/access.js` to scope `manager` to `leads.team = ?` (`[user.team]`), kept `admin` unrestricted and `member` scoped to their team's owned/unassigned leads, and defaulted unknown roles to fail closed (`1 = 0`).
  - Applied `leadScope(req.user)` in `server/app.js` on both `GET /api/leads/:id` and `POST /api/leads/:id/notes` using `WHERE id = ? AND (${scope.where})`, returning `404` when out of scope so lead existence is not leaked.
- **Verification:** Added 3 regression tests in `test/access.test.js` covering list scoping, detail access by ID, and note creation by ID. All 3 failed before the fix and all 7 tests pass after (`node --test test/*.test.js`).


## 5. Notes on every lead show up empty after latest database migration
- **How I found it:** _TBD_
- **Root cause:** _TBD_
- **Fix:** _TBD_
- **Verification:** _TBD_

## 6. Duplicate thank-you messages and duplicate leads in the list
- **How I found it:** _TBD_
- **Root cause:** _TBD_
- **Fix:** _TBD_
- **Verification:** _TBD_

