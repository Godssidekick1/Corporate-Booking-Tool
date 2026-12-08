# 07 · Debugging and operations

## Where to look first

| Where | What you find |
|---|---|
| **The terminal running `npm run dev`** (locally) / **`logs\server.log`** (on the server) | Everything the server logs. Lines start with a tag: `[route]` (an unexpected error in an API route, with method and path), `[proxy]`, `[db]`, `[amadeus]` (every provider request and response, redacted, with a request id), `[search]`, `[price]`, `[add-passenger]`, `[ticket]`, `[cancel]`, `[refresh-fare]`, `[escalation]`, `[rate-limit]`, `[mail]`, `[health]` |
| **The browser's devtools** (F12) → Network | The API call that failed, its status and its JSON `error` |
| **`/api/health`** | Can this deployment serve sign-ins: database, auth tables, password hashing, email, app URL. Codes only, never secrets |
| **The database** (pgAdmin or `psql`) | The row's actual state: `bookings.status`, `approvals`, `audit_log` |
| **`node scripts/migrate.mjs --status`** | Which migrations this database still needs |
| **The pricing log block** | For each priced fare, which commercial rules applied and why each other did not |

Errors shown to people are deliberately vague ("Something went wrong on our
side", or a provider failure with a **reference** like `3f9a1c2e`). The
detail is always in the server log: search it for the reference (the first
eight characters of the request id) or the path.

## Symptom → where to look

| Symptom | Likely cause | Look at |
|---|---|---|
| Redirected to `/login` on every page | No session, an expired one (10 idle minutes, 14 days), or the account was deactivated | [session.ts](../../app/lib/auth/session.ts); the `sessions` row's `revoked_reason` |
| "Invalid login credentials" | Wrong password, unknown email, or an account with no password yet (imported, or a bcrypt hash from the Supabase days) | Send a reset, or `node scripts/invite-link.mjs <email>` |
| Sign-in says it needs a secure connection | The page is on plain `http://` to a non-localhost host: browsers give Web Crypto only to HTTPS | Serve over HTTPS |
| "This page is out of date. Please refresh" at sign-in | A tab left open across a release that changed the seal version | Refresh |
| "Too many attempts" | Throttling: 5 failures per email or 30 per IP in 15 minutes | Wait, or clear `auth_attempts` rows for that key |
| An API answers 403 "Cross-site request refused" | A write from another origin (or a tool sending a foreign `Origin`) | [handler.ts](../../app/lib/http/handler.ts) `isCrossSite` |
| A list is empty that should not be | Missing tenant context (a query in a route that did not call `requireUser()`), or the user really has no access (counsellor portfolio) | `requireUser()` called? `getAccessibleClientIds`? Row-level security fails closed |
| `permission denied for table …` | A new table without grants/policy for `cbt_app`, or a migration not applied | The migration's `app_access` policy; `migrate --status` |
| `DATABASE_URL is not set` / 500 on everything | `.env.local` missing or wrong | `/api/health` names the problem |
| `ECONNREFUSED`, `28P01`, `3D000` | Database down, wrong password, wrong database name | `/api/health` explains each code |
| Search fails / "the airline system did not answer" | Provider credentials, provider down, or a timeout | `[amadeus]` log lines for that request id; `/platform` → Test the connection |
| A search is slow | Mostly the provider | `[amadeus]` request and response timestamps; [Flight booking](05-features/03-flight-booking-and-amadeus.md#how-fast-is-search) |
| "This search has expired, please search again" | The fare's keys expired (~25 min) and could not be recovered | Expected after long waits; refresh fare re-finds it |
| "We still can't tell from the airline whether this booking went through" | An earlier Booking/Ticket call timed out; the provider cannot confirm yet | `bookings.provider_unconfirmed`; try later; the desk checks with the provider |
| A markup / discount / fee did not apply | The rule's filters do not match this flight, or a stronger rule won, or the client switched the kind off | The pricing log block for that fare |
| A booking stuck in `pending_approval` with nobody to approve | Approval misconfigured (unbound step, no finance user) or the approver is away | `approvals` rows for the booking; escalation settings |
| Approvals never escalate | `approval_escalation_hours` not set for the client, the timer off (`ESCALATION_SWEEP=off`), or the approver has no manager | `[escalation]` log lines; `npm run escalate` to run by hand |
| No invite email arrives | `MAIL_TRANSPORT=log` (the link is in the server log), or SMTP settings | `[mail]` log lines; `/api/health` "email" |
| The receipt reader does nothing / errors | OCR assets missing from `public/ocr/` | `npm run ocr:assets` (runs automatically before dev/build) |
| A PDF receipt preview is blank | (Fixed 3 Dec 2026) PDFs are drawn with pdf.js | [ReceiptPreview.tsx](../../app/components/expenses/ReceiptPreview.tsx) |
| Hydration warning in the browser console | A browser extension (Grammarly) editing `<body>` | Already suppressed on `<body>`; elsewhere it is a real mismatch |
| Build or `tsc` fails on a file you did not write | A copy of the project (an unzipped release in `publish/`, an old folder) inside the project is being type-checked | Move it out, or add it to `tsconfig.json` `exclude` (`publish` is already there) |

## Debugging techniques that work here

- **Call a route as a test does.** The fastest way to reproduce a route bug
  is a route test: `call(handler, { as: actor, url, body })` against
  `cbt_test` ([06](06-testing.md#writing-a-test)).
- **Read the pure function's test file** for the rule you think is wrong
  (verdicts, prices, refunds, receipt fields): each case is a worked example.
- **Look at the frozen booking.** A booking keeps what it was priced and
  judged with: `traveler_snapshot`, the sell price components, the verdict
  and its breaches, the deal codes and form of payment stamped on it. Compare
  that with what the screen shows.
- **The policy tester** at `/tmc/configurations/rule-engine-test` runs a fare
  against any policy without booking.
- **Never point a debugging session at the production provider.** Booking
  and ticketing create real PNRs.

## Deploying

The target is a **Windows server with IIS** (decided November 2026; the old
Vercel test site lacks a long-lived process and is not the deployment).
Full, tested steps: [docs/deploy-windows.md](../deploy-windows.md). In short:

1. **Commit** what you want to ship (only committed code is packaged).
2. **Test**: `npx vitest run`, then `npm run lint`.
3. **Package** for the environment's address:
   ```powershell
   $env:NEXT_PUBLIC_APP_URL = "https://cbt-uat.example.com"
   npm.cmd run release -- uat
   Remove-Item Env:NEXT_PUBLIC_APP_URL
   ```
   [publish.mjs](../../scripts/publish.mjs) checks out the last commit in a
   temporary worktree, runs `npm ci` and `next build` (standalone output),
   and writes `publish\cbt-uat-<date>-<commit>\` plus a zip. It refuses to
   include a `.env` file or a symlink. Build on Windows x64 (argon2 is a
   native module).
4. **On the server** (once): Node 24, IIS with URL Rewrite and ARR, an HTTPS
   certificate, `deploy\iis\configure-iis.ps1` (proxy on, 3-minute timeout for
   90-second airline calls, no buffering, client IP forwarded).
5. Unzip to its own folder, create `.env.local` beside `server.js`,
   `node scripts\migrate.mjs`, `node scripts\create-app-login.mjs` (first
   time), `deploy\windows\register-task.ps1` (a scheduled task "CBT" running
   as NETWORK SERVICE, starting at boot, restarting within a minute), then the
   IIS site with `deploy\iis\web.config`.
6. Check `https://<address>/api/health`, sign in, search, price, open a booking.

**Each release**: unzip beside the old one, copy `.env.local`, migrate,
re-register the task from the new folder. **Rollback**: run the old folder's
`register-task.ps1`; migrations only add, so the old version still runs.

A database restored from an older dump is brought up to date with the kit
from `npm run db:update-kit -- <since-date>`: the migrations, a plain-words
explanation of each, and `apply-in-pgadmin.sql` for someone with pgAdmin
but no Node. That script skips files the database already records, and
pgAdmin runs it as **one** transaction: if anything fails, nothing is
applied, even files the Messages tab called "applied". New dumps are not
needed for schema changes.

## Keeping it healthy

| Task | How |
|---|---|
| Monitoring | Poll `/api/health` every minute; alert on non-200 (go-live checklist) |
| Logs | `logs\server.log` grows; archive it now and then. It never holds passwords or passenger details |
| Backups | Nightly database backups and a restore drill (to be arranged with IT) |
| Rotate the app's database password | `npm run db:app-login` again |
| Rotate the provider password | Save new credentials in `/platform`; this clears the cached session |
| `PROVIDER_CREDENTIALS_KEY` | Keep it with the server; without it the saved provider password cannot be read and must be entered again |
| Escalation | Runs inside the server every 5 minutes; nothing to schedule |
| Security headers / HSTS | On by default in production. HSTS means the host must be HTTPS before its first visit |

## Secrets: rules

- `.env.local` holds every secret; never email it, commit it, or paste it
  into a chat. It is git-ignored, and the release script refuses to package
  it.
- Database dumps (`schema/seed.sql`, `*.dump`, `*_data.sql`) are git-ignored:
  `bookings.traveler_snapshot` holds passport numbers.
- `demo-logins.txt` holds a (demo) password; git-ignored.
- The go-live checklist records that the server's `postgres` password was
  once exposed in a log and must be changed.
