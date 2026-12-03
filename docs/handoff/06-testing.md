# 06 · Testing

About **1,040 tests** in **109 files**: 450 unit tests beside the code in
`app/lib`, 588 route tests in `tests/routes`, plus security, schema,
architecture, auth and personal-data tests, and a separate scale harness.
Runner: **Vitest 5** ([vitest.config.mts](../../vitest.config.mts)). There is
no CI server: tests are run by hand before committing and before a release
([docs/deploy-windows.md](../deploy-windows.md) Part A says so).

## The kinds of test

| Kind | Where | What it proves | Needs a database? |
|---|---|---|---|
| **Unit** | `app/lib/**/*.test.ts` (48 files) | The pure logic: verdicts, sell prices, resolvers, refunds, receipt parsing, sealing, idle timing, SQL compilation | Mostly no (`app/lib/db/*.test.ts` and a few others do) |
| **Route** | `tests/routes/*.test.ts` (49 files) | Each API route called as a plain function, as a real user, against a real database: who may call it, status codes, what is written, the response (snapshotted) | Yes |
| **Booking flow** | `tests/routes/bookingFlow*.test.ts`, `roundTrip*`, `refreshFare`, `airlineNoAnswer` … | Search → price → book → ticket with **Amadeus faked**: the status gates, what our record says when the airline has already confirmed | Yes |
| **Security** | [tests/security/](../../tests/security/) | `rowLevelSecurity` (the database refuses other tenants even to unfiltered queries), `tenantLeaks` (every route, found on disk, called as another tenant), `headers` | Yes |
| **Auth** | [tests/auth/flows.test.ts](../../tests/auth/flows.test.ts), `routes/auth`, `routes/sealedSignin` | Who may sign in, when a session stops, links work once, nothing reveals which emails exist | Yes |
| **Schema** | [tests/schema.test.ts](../../tests/schema.test.ts) | No leftover Supabase schema; tables closed to everyone but the owner; every tenant table has a scoped policy; every foreign key indexed | Yes |
| **Architecture** | [tests/architecture.test.ts](../../tests/architecture.test.ts) | The layers hold: no inline query builders, the deleted shim stays deleted | No |
| **Personal data** | [tests/pii.test.ts](../../tests/pii.test.ts) | No passport numbers, emails etc. in committed snapshot files | No |
| **Scale** | [tests/scale/](../../tests/scale/), `npm run scale` | Times heavy endpoints at 10,000 clients against budgets; fails when one is exceeded | Yes (its own) |

## The test database

```mermaid
flowchart LR
  L[("cbt_local<br/>a restore of real data")] -->|"node scripts/make-test-template.mjs<br/>(anonymises, deterministic)"| T[("cbt_template<br/>never connected to")]
  T -->|"each run: CREATE DATABASE ... TEMPLATE<br/>(a file copy, ~1 s)"| X[("cbt_test")]
  M["db/migrations"] -->|"globalSetup migrates the template first"| T
```

- **`cbt_template`** is an **anonymised** copy of `cbt_local`, built once by
  [make-test-template.mjs](../../scripts/make-test-template.mjs) (stop the dev
  server first). Route tests snapshot real responses and the snapshots are
  committed, so names, emails, passport numbers, PNRs, ticket numbers and
  share tokens are scrubbed **once, there**, deterministically (replacements
  derived from row ids, so re-running gives identical data and stable
  snapshots).
- Every run, [tests/setup/database.ts](../../tests/setup/database.ts) applies
  any new migrations to the template (so a new migration is under test the
  moment it is written), then clones a fresh **`cbt_test`** from it.
- The suite connects as **`cbt_app_test`**, a login in the restricted
  `cbt_app` role, re-passworded at random every run, with the same 15 s / 30 s
  timeouts as the app's login. **Every test proves the app works with the
  app's real privileges and under row-level security.**
- Test databases are created only on a **local** server: set
  `TEST_OWNER_DATABASE_URL` in `.env.test.local`, or the suite refuses a
  remote host (unless `ALLOW_REMOTE_TEST_DATABASE=1`).

### ⚠ On a fresh machine
The template is built **from `cbt_local` as restored from real data**, and the
committed route snapshots were recorded against it. The template builder
refuses a `cbt_local` holding the demo TMC (`npm run demo:remove` first). A
database built only from `db:create` + demo data has neither the template nor
the data the snapshots expect. So:

- **To run the full suite** you need a dump of the real database (from the
  mentor's server), restored as `cbt_local`, then
  `node scripts/make-test-template.mjs`.
- **Without it**, run the tests that need no database. In PowerShell, through
  Git's bash so the database variables can be set to empty:

```powershell
$bash = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) 'bin\bash.exe'; & $bash -c "TEST_OWNER_DATABASE_URL= MIGRATE_DATABASE_URL= DATABASE_URL= npx vitest run app/lib/expenses app/lib/commercials app/lib/refunds"
```

On this laptop that ran 13 files and 164 tests, all passing, in under five
seconds (3 December 2026). With the database URLs empty the global setup is
skipped. (PowerShell cannot set a variable to an empty string, which is why
Git's bash is used: it is installed with Git.)

## What runs before every test file ([tests/setup/](../../tests/setup/))

| File | Does |
|---|---|
| `database.ts` | (once per run) migrate the template, clone `cbt_test`, create the test login |
| `auth.ts` | Replaces Next's `cookies()` so `actAs(user)` gives the next request a **real session row** for that user: every route test runs the real session lookup |
| `dbContext.ts` | The test's own setup queries see every tenant; requests start with none, exactly as in production |
| `mail.ts` | Email replaced by a fake outbox: no test can email a real address |
| `provider.ts` | The Amadeus base URL points at an unroutable host and `fetch` refuses it, so a forgotten mock fails loudly instead of creating a real PNR |

Helpers in [tests/harness/](../../tests/harness/): `call(GET, { as, url,
body })` calls a handler like a request; `actors` picks stable real users by
role; `actAs`; `resetDatabase()` for files that need pristine data;
`mirrorTenant` copies one TMC into another for cross-tenant tests; `seal`
seals a form like the page does; `mail` is the outbox.

## Everyday commands

| Command | Does |
|---|---|
| `npx vitest run` | Everything (several minutes) |
| `npx vitest run tests/routes/refunds.test.ts` | One file |
| `npx vitest run -t "credit note"` | Tests whose name matches |
| `npx vitest` | Watch mode: re-runs on save |
| `npx vitest run -u` | **Update snapshots.** Only when you meant to change a response; read the diff in git before committing |
| `npm.cmd run scale` | The scale harness (`SCALE_CLIENTS=50000` for bigger); results in `tests/scale/last-run.md` |
| `npm.cmd run lint`, `npx tsc --noEmit` | Lint (with the architecture rules) and types |

## Writing a test

- **Pure logic**: a `*.test.ts` beside the file; no setup. Look at
  [composeSellPrice.test.ts](../../app/lib/commercials/composeSellPrice.test.ts)
  or [receiptParser.test.ts](../../app/lib/expenses/receiptParser.test.ts).
  Use made-up data (the parser tests use synthetic GSTINs with valid check
  digits and invented shops).
- **A route**: copy the shape of a neighbouring file in `tests/routes`: pick
  actors, `actAs`, `call` the exported handler, assert status and body, and
  check the database row. Mock the Amadeus client with `vi.mock`, spreading
  the real client and replacing only the methods used. Recorded provider
  responses are in [tests/fixtures/amadeus](../../tests/fixtures/amadeus).
- **A new API route** is automatically included in the leak sweep (it finds
  routes on disk). If the sweep fails, the route leaked or forgot its tenant
  filter.
- **A new table** must get its row-level security policy, or
  `schema.test.ts` fails.

## Why the tests are built this way

- **Real database, not mocks**, because the bugs that mattered were in the
  data layer: values decoded as strings, missing tenant filters, policies
  that recursed. A mock would have passed every one of them.
- **Characterisation (snapshot) tests first**: before Supabase was removed,
  every route's behaviour was recorded against the old data layer ("Record …
  tests on the shim", 23 to 24 Sep 2026), then the data layer was replaced
  underneath and the snapshots had to stay the same. That is how 535 query
  call sites were rewritten safely.
- **As the restricted role**, so a missing grant or policy fails a test
  instead of production.
- **Anonymised once**, so no test can leak personal data into git, and a
  blunt pattern check (`pii.test.ts`) catches the day someone points a test
  at real data.
