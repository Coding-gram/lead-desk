# Lead Desk — Incident Report

## 1. Late-night leads missing from next morning's summary
- **How I found it:** Inspected `server/lib/digest.js`, `server/app.js`, `server/migrations/001_init.sql`, and `test/helpers.js` to trace how `leads.created_at` timestamps are stored (UTC ISO-8601 via SQLite `strftime`) and how `digestWindow()` computes the previous day's window for the 9:00 AM IST scheduler.
- **Root cause:** In `server/lib/digest.js`, `digestWindow()` parsed `end` with an explicit `+05:30` offset (`${ymd}T23:59:59.999+05:30`) but omitted the offset on `start` (`${ymd}T00:00:00`), assuming the AWS Lambda host clock in `ap-south-1` runs in IST. AWS Lambda runs in UTC regardless of region, so `start` evaluated to `00:00:00Z` (`05:30:00 IST`) instead of `18:30:00Z` the previous UTC evening (`00:00:00 IST`). Any late-night lead arriving between `00:00:00` and `05:29:59.999 IST` fell before `start` and was silently dropped from the digest (while running locally in IST masked the bug).
- **Fix:** Updated `start` in `server/lib/digest.js` to explicitly include `+05:30` (`new Date(`${ymd}T00:00:00+05:30`)`) so the digest window always covers the full IST day regardless of host timezone, and corrected the misleading inline comment.
- **Verification:** Added a regression test in `test/digest.test.js` with `TZ=UTC` and `clock` set to `2026-12-24T09:00:00+05:30`, covering leads at `00:30 IST`, `05:29 IST`, `23:59 IST`, and out-of-window boundaries. Confirmed the test failed before the fix (dropping the after-midnight leads) and all 10 tests pass after (`node --test test/*.test.js`).


## 2. "Leads today" counter drops back to zero on the live site
- **How I found it:** Inspected `server/app.js`, `server/lib/digest.js`, and `web/src/Dashboard.jsx` to trace where `stats.leadsToday` is computed and persisted.
- **Root cause:**
  1. `server/app.js` stored `leadsToday` and `counterDay` as per-instance in-memory variables inside `createApp()`. On AWS Lambda, requests are routed across multiple concurrent containers and idle containers are recycled, so any fresh or different instance starts with `leadsToday = 0`.
  2. Rollover was only checked inside `POST /api/leads` (never on `GET /api/stats`), and used `clock().toDateString()`, which relies on the host OS timezone (`UTC` on Lambda) and rolls over at `05:30 AM IST` instead of IST midnight.
- **Fix:**
  - Extracted a shared `istDayWindow(date)` helper in `server/lib/digest.js` with explicit `+05:30` boundaries (reused by `digestWindow()`).
  - Removed the in-memory `leadsToday` and `counterDay` state from `server/app.js` and updated `GET /api/stats` to query SQLite directly (`SELECT COUNT(*) AS leadsToday FROM leads WHERE created_at >= ? AND created_at <= ?`) using `istDayWindow(clock())`.
- **Verification:** Added 2 regression tests in `test/stats.test.js` covering two independent app instances sharing the same database and IST midnight boundaries under `TZ=UTC`. Both failed before the fix and all 12 tests pass after (`node --test test/*.test.js`).


## 3. Leads list takes several seconds to load on the live site
- **How I found it:** Inspected `GET /api/leads` in `server/app.js`, `web/src/LeadList.jsx`, `web/src/Dashboard.jsx`, and migrations `001_init.sql` / `002_notes.sql`, then ran `EXPLAIN QUERY PLAN` on the lead list queries. The frontend only makes a single `GET /api/leads` request on mount.
- **Root cause:**
  1. `GET /api/leads` in `server/app.js` had a 2N+1 query loop: 1 query to fetch scoped leads, followed inside `leads.map()` by up to 1 query per lead to `users` for `owner_name` and 1 query per lead to `notes` for `notes_count`. For 400 seeded leads, that executed ~669 sequential SQL round trips (up to 802 when all leads have owners)—fast on local SQLite, but ~6.7–8.0 seconds on hosted SQLite with ~10 ms network latency per round trip.
  2. Neither `notes(lead_id)` nor `leads(created_at)` was indexed, causing repeated full-table `SCAN notes` and temporary B-tree sorting on `leads.created_at`.
- **Fix:**
  - Rewrote `GET /api/leads` in `server/app.js` as a single SQL query using `LEFT JOIN users ON users.id = leads.owner_id` and `LEFT JOIN (SELECT lead_id, COUNT(*) AS notes_count FROM notes GROUP BY lead_id) n ON n.lead_id = leads.id`, preserving `leadScope(req.user)` via `WHERE (${scope.where}) ORDER BY leads.created_at DESC`.
  - Added forward migration `server/migrations/006_add_indexes.sql` (leaving `001`–`005` untouched) creating `idx_notes_lead_id` on `notes(lead_id)` and `idx_leads_created_at` on `leads(created_at)`.
- **Verification:** Added `test/performance.test.js` seeding 12 owned/unassigned leads with 0–2 notes and counting SQL statements executed during `GET /api/leads`. Statement count dropped from 22 to 2 (`requireUser` + 1 joined query; ~669 to 2 at 400 leads), response shape and ordering matched, `EXPLAIN QUERY PLAN` confirmed both new indexes are used across `GET /api/leads`, `GET /api/leads/:id`, `GET /api/stats`, and `runDigest`, and all 16 tests pass (`node --test test/*.test.js`).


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
- **How I found it:** Inspected `server/migrations/002_notes.sql`, `server/migrations/003_notes_content.sql`, `server/db.js`, `server/app.js`, `server/seed.js`, and `web/src/LeadDetail.jsx` to trace how notes are stored, migrated, queried, and rendered.
- **Root cause:**
  1. `server/migrations/003_notes_content.sql` added a nullable `content` column to `notes` and then ran `UPDATE notes SET content = body WHERE content IS NOT NULL;`. Because every pre-migration row started with `content = NULL`, the inverted `WHERE` clause updated 0 rows, leaving all existing notes with `content = NULL` while the original text remained in `body`.
  2. `GET /api/leads/:id` (`server/app.js`) selects `notes.content AS text`, returning `null`, which `web/src/LeadDetail.jsx` renders as blank paragraphs (`<p>{n.text}</p>`).
  3. Because `server/db.js` tracks applied filenames in `schema_migrations` and migrations `001`–`003` are already applied in production, editing `003` would never re-run on production databases.
  4. Additionally, `server/seed.js` still inserted notes into `body` only, causing freshly seeded local databases to also have `content = NULL`.
- **Fix:**
  - Left migrations `001`–`003` untouched and added a new forward migration `server/migrations/004_backfill_notes_content.sql` that runs `UPDATE notes SET content = body WHERE (content IS NULL OR content = '') AND body IS NOT NULL;`.
  - Updated `server/seed.js` to populate both `body` and `content` (matching `POST /api/leads/:id/notes`).
  - Kept `GET /api/leads/:id` reading `notes.content` so no new read dependency on the soon-to-be-dropped `body` column is introduced.
- **Verification:** Added 2 regression tests in `test/notes.test.js` simulating a DB with `001`–`003` already recorded in `schema_migrations` and pre-migration notes in `body`. Both failed before the fix and all 9 tests pass after (`node --test test/*.test.js`), plus verified `seed.js` produces 399 notes with 0 empty `content` values.


## 6. Duplicate thank-you emails and duplicate leads on enquiry submission
- **How I found it:** Inspected `POST /api/leads` in `server/app.js`, `server/lib/mailer.js`, `server/migrations/001_init.sql`, and `web/src/EnquiryForm.jsx`. `EnquiryForm` already generated one `submission_id` per form fill and only rotated it after success, meaning double-taps and retries already sent the same `submission_id`—but nothing enforced it.
- **Root cause:** Three gaps across the stack:
  1. **Database (`server/migrations/001_init.sql`):** `leads.submission_id` had no `UNIQUE` constraint or unique index, allowing duplicate rows across retries and concurrent Lambda instances.
  2. **Backend (`server/app.js` & `server/lib/mailer.js`):** `POST /api/leads` awaited `mailer.send()` (which waits `delayMs` and writes unconditionally to `outbox`) *before* inserting into `leads`, and never checked or conflicted on `submission_id`. Two concurrent requests both passed into `mailer.send()`, producing two leads and two emails.
  3. **Frontend (`web/src/EnquiryForm.jsx`):** The form had no in-flight `submitting` guard, leaving the `Send` button clickable so mobile double-taps on slow connections fired concurrent requests.
- **Fix:**
  - Added forward migration `server/migrations/005_unique_submission_id.sql` (leaving `001`–`004` untouched) to normalize blank `submission_id` values to `NULL`, safely clear `submission_id` on pre-existing duplicate rows while preserving all lead records (keeping `MIN(id)`), and create a partial unique index `idx_leads_submission_id` on `leads(submission_id) WHERE submission_id IS NOT NULL`.
  - Updated `POST /api/leads` in `server/app.js` to normalize `submission_id` and insert into `leads` *before* calling `mailer.send()` using `ON CONFLICT(submission_id) WHERE submission_id IS NOT NULL DO NOTHING`. Replays (`changes === 0`) return `200` with the existing lead `id` without sending another email; only the winning insert (`changes === 1`) sends the email and returns `201`.
  - Updated `web/src/EnquiryForm.jsx` to track `submitting` state, guard `submit()`, and disable the button while in flight (retaining the same `submissionId` on errors so retries remain idempotent).
- **Verification:** Added 3 regression tests in `test/idempotency.test.js` covering sequential retries, concurrent `Promise.all` double-submits with a delayed mailer, and multiple leads without `submission_id`. Both deduplication tests failed before the fix and all 15 tests pass after (`node --test test/*.test.js`), migration `005` succeeded against seeded duplicate rows without data loss, and `npm run build` succeeded.


