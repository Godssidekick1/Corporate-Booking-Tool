# 05·8 · The audit trail

Built in four iterations, 10 and 11 December 2026 (commits `7c4c881`,
`9c04461`, `07e8462`). A record of who did what, to what, when and from
where, that nobody can edit and whose tampering can be detected.

**Tables:** `audit_log` (the entries), `audit_config_columns` (which columns
of which tables are recorded, and how), `audit_checkpoints` (the daily
seals).
**Code:** [app/lib/audit/](../../../app/lib/audit/) and
[repositories/audit.ts](../../../app/lib/repositories/audit.ts).
**Migrations:** `20261210000000_audit_trail_foundation`,
`20261210000100_audit_record_changes`, `20261211000000_audit_checkpoints`.

## The four iterations

| # | What | The idea |
|---|---|---|
| 1 | **An append-only log** | The database refuses UPDATE, DELETE and TRUNCATE on `audit_log`, even from the app. Each entry carries who (person, role), about whom, which company and TMC, which request (one id per click), IP and browser, an action from a fixed list, a category, a severity (`info`, `notice`, `alert`) and a **visibility** (`client`, `tmc`, `platform`) |
| 2 | **Changes recorded by the database itself** | A trigger, `audit_record_change`, on 35 settings tables writes an entry for every insert, update and delete, with the changed columns before and after. `audit_config_columns` says per column: record the value, record only that it changed (names, emails, phones, passports), or skip |
| 3 | **Two screens** | `/tmc/audit` for TMC admins (their TMC and its clients) and `/platform/audit` for platform admins (everything). Filters, a person filter (did it / about them / either), search by PNR or email, 100 per page over a frozen snapshot, CSV export (which is itself recorded) |
| 4 | **Tamper evidence** | Each complete India day is sealed with a SHA-256 over its entries, chained to the previous day's seal. `npm run audit:verify` recomputes every day and names any that changed |

## How an entry gets written

Two routes in, on purpose:

- **Business events are written by the app**, with the reason and the
  context: `booking.requested`, `approval.decided` (including "one of 3" in a
  bulk decision), `booking.cancelled`, refunds, `auth.signin` and failures,
  `data.exported`, `passport_revealed`, `access.denied` (every 403, from
  `route()`). The helpers are in
  [record.ts](../../../app/lib/audit/record.ts): `record()` inside the
  caller's transaction, so the entry and the change commit or fail
  together; `recordStandalone()` for events with no transaction (a failed
  sign-in); `recordDenied()`. The list of allowed actions is
  [actions.ts](../../../app/lib/audit/actions.ts); an unknown action is a
  type error.
- **Settings changes are written by the database** (the trigger), so a
  screen added next year cannot forget, and a change made outside the app is
  still recorded.

Who did it comes from the connection's settings (`app.user_id`,
`app.actor_role`, `app.request_id`), set for every query alongside the
tenant. A change made with no such settings (someone in pgAdmin) is recorded
as "The system".

## Reading it

- **Row-level security** decides what each viewer can read: the tenant
  rules plus the entry's visibility. A company never sees `tmc`-visibility
  entries (markups, deal codes).
- **Sentences are built at read time** ([describe.ts](../../../app/lib/audit/describe.ts)).
  The log stores ids, never names; the screen looks up today's names. A
  person since deleted reads as "a former user". This is deliberate, for
  the DPDP Act: erasing someone removes their name everywhere, while the
  history stays intact.
- **Paging** is by offset over a snapshot (`asOf`, the newest sequence
  number when the screen opened), so pages never shift while you read; a
  button says how many entries arrived since. The export walks the same
  filter with a keyset cursor (exact microsecond timestamp plus sequence
  number) in batches of 1,000, up to 20,000 rows.
- **Who can open the screens** is a permission, `view_audit`, marked
  `adminOnly`: it cannot be granted to a counsellor today, but it is a
  permission, not a hard-coded role, so other roles (a branch manager) can
  be given it later.

## No foreign keys, on purpose

`audit_log` keeps company, TMC, person and record ids as plain indexed
columns with no foreign keys. Every foreign-key behaviour is wrong for a log:
*cascade* deletes a company's history with the company; *set null* edits
entries the guard refuses to edit (and would break their seals); *restrict*
makes people and companies impossible to delete. Every other table keeps its
foreign keys.

## The seals

[20261211000000_audit_checkpoints.sql](../../../db/migrations/20261211000000_audit_checkpoints.sql),
[sealTimer.ts](../../../app/lib/audit/sealTimer.ts),
[scripts/audit-seal.mjs](../../../scripts/audit-seal.mjs).

- **One function makes the hash**, `audit_day_digest(day, previous)`, used by
  sealing and verifying alike. It hashes an explicit, ordered list of
  columns in a fixed text form (never `row::text`, which can change between
  PostgreSQL versions), the date, the version (`v1`) and the previous day's
  seal.
- **A day is sealed only when complete**: 15 minutes past its end, and no
  transaction that began before its end still open (an entry's time is when
  its transaction *began*, so it can appear just after midnight).
- **The server seals by itself** every 15 minutes (and catches up after
  downtime); an advisory lock keeps two servers from sealing the same day.
  `npm run audit:seal` seals by hand.
- **`npm run audit:verify`** reports per day: matches, "entries changed
  since sealing: 7 then, 6 now", or "the chain is broken". Exit code 1 if
  anything is wrong, so it can be scheduled.
- `audit_checkpoints` is append-only like the log; the app may only read
  and add.
- Removing the demo TMC and building the test template rewrite the log on
  purpose, so they clear the seals; the server reseals.

## What it does not protect against (say so)

| Case | Result |
|---|---|
| The database **owner** changes a setting directly | Recorded, but as "The system": no person, no IP |
| The owner changes a booking or approval directly | Not recorded (those events are written by the app) |
| The owner turns maintenance mode or the triggers off | Not recorded |
| The owner edits an entry of a **sealed** day | Detected by `audit:verify`, and the day is named |
| The owner edits **today's** entries | Not detected: the day is sealed with the edit in it |
| The owner rewrites the log **and** every seal | Not detected from inside the database |

The fixes are outside the database: PostgreSQL's own statement log or the
free **pgAudit** extension for owner activity, and a write-once copy of
each day's seal (S3 Object Lock or similar, a paid option) so a rewritten
chain no longer matches. Both are decisions for the mentor (see
[10](../10-known-issues-and-roadmap.md)).

**Retention:** nothing is ever deleted (removing an old entry breaks its
day's seal). The plan is at least eight years; legal should confirm.
