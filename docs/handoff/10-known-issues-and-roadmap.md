# 10 · Known issues and roadmap

Sources: [docs/go-live-checklist.md](../go-live-checklist.md),
[docs/future-changes.md](../future-changes.md),
[docs/provider-questions.md](../provider-questions.md), and what was found
in the code while writing this handbook. Keep those three docs current; this
page is a summary of them as of 8 December 2026.

## Handover checklist (15 December 2026)

What has to happen for the project to change hands cleanly, separate from
going live.

| # | Item | Who | Notes |
|---|---|---|---|
| 1 | **Move the GitHub repository to the company**, or make the mentor an admin | Ayush, mentor | It is on a personal account (`Godssidekick1/Corporate-Booking-Tool`). GitHub: Settings → General → Transfer ownership, to a company organisation. Until then the company's access depends on one person |
| 2 | **Send the mentor the database update kit and a fresh deploy package** | Ayush | UAT was restored from the 20 Nov dump and lacks 7 migrations (provider credentials, expenses, `drop_trip_expenses`, `expense_alcohol`, the three audit ones). `npm run db:update-kit -- 2026-11-21` builds one kit (already-applied files are skipped), then `npm run release` for the code; the audit migrations and their code must go together |
| 3 | **Platform admin accounts for the people taking over** | Mentor / colleague | `npm run platform:admin` on each environment; remove or hand over `platform_admin1@example.com` |
| 4 | **Secrets written down somewhere safe, not in chat** | Mentor | Per environment: `PROVIDER_CREDENTIALS_KEY` (losing it means re-entering the Amadeus password), `INTERNAL_API_SECRET`, the database passwords. A password manager or vault |
| 5 | **Amadeus UAT credentials: whose are they?** | Mentor | If issued to Ayush, have them reissued or rotated, then saved in `/platform` |
| 6 | **Open questions to the provider** | Mentor / colleague | The error-code and status lists ([provider-questions.md](../provider-questions.md) §6); the cancel refused with reference 29EB1CC7 |
| 7 | **Decisions waiting on the mentor** | Mentor | Fake-receipt checks (free: proof of payment above a limit, random audits, the e-invoice QR; paid: GSTIN lookup, maps vendor lookup); the paid options in the audit trail and OCR |
| 8 | **Walk the colleague through the handbook** | Ayush | Start at [README](README.md), then 03, 05·2, 08 |
| 9 | **Delete local copies of data from personal machines** | Ayush | Database dumps (`Downloads\CBT-handover-*`, `Documents\CBT-SMEs-LastBackup`), `.env.local`, `demo-logins.txt`, old copies of the project (OneDrive Desktop) |

## Before production (blocking)

| Item | Owner | Notes |
|---|---|---|
| Production Amadeus credentials and the provider's go-live approval | Provider | Plus any certification tests they require |
| Production SMTP (server, sender, SPF/DKIM) | Amadeus IT | Until then `MAIL_TRANSPORT=log`; invites and resets go to the log |
| Production server, domain name, TLS certificate | Amadeus IT | Sign-in needs HTTPS |
| Firewall: TCP 5432 to the database server | Mentor | Port was closed from the office network on 2 Dec 2026 |
| Switch each environment to the restricted database login, set `DATABASE_CA_CERT` | Us | `npm run db:app-login`; until then RLS is not in force there |
| Change the server's `postgres` password | Mentor | It was exposed once in a log |
| Independent security review / penetration test (OWASP Top 10) of sign-in, sessions and tenant separation | Mentor / COO | Agreed gate |
| Backups and a restore drill | Amadeus IT | |
| Privacy policy, terms, DPDP Act 2023 check (passport data is stored) | Legal | |
| GST treatment of refunds confirmed by the TMC's finance team | TMC finance | See `app/lib/refunds/compute.ts` header |
| Monitoring of `/api/health` with alerts | Us / IT | |
| Decide: do SMEs sign up by themselves, or does the TMC onboard each one? | COO | |
| Audit trail: how long to keep it (plan: 8 years, nothing deleted) | Legal | Deleting old entries breaks their seals. [05·8](05-features/08-audit-trail.md) |
| Audit trail: record what the database owner does (pgAudit, free, or `log_statement = 'mod'` for the owner role) | Mentor / IT | Without it, an owner's direct change shows as "The system", and turning triggers off is not recorded |
| Audit trail: a write-once outside copy of each day's seal (S3 Object Lock or similar) | Mentor (paid) | Without it, an owner who rewrites the log and every seal is not detected |
| The migration owner needs superuser or `pg_read_all_stats` | Mentor | So sealing sees every open transaction before sealing a day |
| Disk encryption on the database server | Amadeus IT | Only the Amadeus password is encrypted by the app; passports and the rest rely on the disk |
| Schedule `npm run audit:verify` and alert on exit code 1 | Us / IT | It exits 1 when a sealed day no longer matches |

## Open questions for the flight provider

Each has a working fallback today ([provider-questions.md](../provider-questions.md)):
special meals per flight; paid meals and baggage on low-cost carriers;
what `SSRDetails` says after booking; the airline's duplicate-booking rules;
the full list of `BookingStatus` values; the exact cancel path and every
`cancelStatus`/`changeRequestStatus`; how a later refund is reported;
cancelling one passenger of several. Also in the code: whether search's
`PreferredClass` wants a word or a letter for non-economy (marked
"unverified against UAT").

**Asked for on 7 December 2026: every error code and status value, for every
endpoint** (section 6 of provider-questions.md). A cancel on the UAT was
refused with only a generic message and nobody could see why. When the lists
arrive, map each code to plain words in
[providerErrors.ts](../../app/lib/book/providerErrors.ts) and warn before a
cancel that is too close to departure.

## Not built yet

- **Booking emails** for every event (booked for you, approval needed,
  decided, escalated, fare sent back, cancelled), scheduled report emails.
- **Hotels and cabs** (stubs; policy fields exist; trip sign-off and reports
  should include them).
- **Payment gateway** (if SMEs pay by card; card numbers are never stored).
- **Deal codes sent to the provider** (no API field today; the desk enters
  them manually).
- **Void**, **fare rules shown before booking**, **booking status kept in step
  with the airline** (GetBookingDetails), **penalty shown before confirming a
  cancellation**, **cancel from lists** (today only on the booking's page).
- **Invoice numbers at ticketing**, so a credit note can name its invoice.
- **Named travel arrangers** (an EA who may book for named people).
- **A managed project list** per company (today free text on trips).
- **A maintained airline name list** (the provider calls Air India Express
  "Air India").

## Technical debt and improvements

| Item | Where | Why it matters |
|---|---|---|
| No CI | (none) | Run lint, types and the database-free tests on every push; the full suite where a template exists |
| The full suite needs a real-data dump | [06](06-testing.md#the-test-database) | A synthetic template seeded like the demo, with snapshots re-recorded once, would let anyone run everything |
| CSP without a script policy | [next.config.ts](../../next.config.ts) | Needs per-request nonces (every page dynamic) |
| Coverage rebuild grows with the TMC | [app/lib/coverage](../../app/lib/coverage/) | 2.4 s at 10k clients (budget 5 s); past ~20k rebuild only affected clients |
| TMC dashboard stats ~0.5 s at 10k clients under RLS | [repositories/dashboard.ts](../../app/lib/repositories/dashboard.ts), tmc stats | The planner treats the query's and the policy's `tmc_id` filters as independent; a maintained counts table would make it constant |
| Provider session is one shared row | [sessionStore.ts](../../app/lib/amadeus/sessionStore.ts) | Its header still records an open question: is the provider's session safe to share across concurrent bookings? Confirm with the provider |
| Several requests can log in to the provider at once | [client.ts](../../app/lib/amadeus/client.ts) `getSessionId` | A single shared "login in progress" promise would remove duplicate logins after expiry |
| Search does its database save before answering | [search/route.ts](../../app/api/book/search/route.ts) | `saveSearchFares` could move into `after()`; measure first |
| `per_diem_allowance` is a policy field nothing evaluates | [policy/fields.ts](../../app/lib/policy/fields.ts) | Either evaluate it (expenses) or remove it |
| `seat_selection` tier in the evaluator never fires | [evaluateBooking.ts](../../app/lib/rule-engine/evaluateBooking.ts) | No config field exists; remove if never wired |
| `hold_auto_issue`, `sbt_ticketing` columns are reserved | [clientGates.ts](../../app/lib/clients/clientGates.ts) | Nothing to gate yet |
| 30 files over 500 lines | `app/book/details/[flightKey]/page.tsx` (2,000), `amadeus/client.ts`, `repositories/employees.ts` and `clients.ts`, the ticket and confirm pages, forms of payment, traveller profiles | The hardest files for a newcomer. Split the biggest pages into components when next changing them |
| Alcohol detection not measured on real bills | [alcohol.ts](../../app/lib/expenses/alcohol.ts) | Tested on 23 synthetic bills only. Measure on 20 to 30 real ones (personal details blanked) before a client relies on automatic removal |
| Receipt reader gaps | [receiptParser.ts](../../app/lib/expenses/receiptParser.ts) | Fill a date several lines agree on; read the restaurant behind a delivery app; suggest "what was it for" from the item; read an unsplit "Taxes" line |
| `npm run lint` reports 11 warnings, no errors (3 Dec 2026) | `api/internal/test-amadeus`, `book/details`, `book/flights`, `AppShell.tsx`, `platform/SignOutButton.tsx`, `tmc/dashboard`, `tmc/configurations/traveller-profiles`, `tests/routes/refreshFare.test.ts` | Unused variables, stale `eslint-disable` lines, and `window.location.href` used for in-app navigation. The 7 errors were fixed on 3 Dec 2026 (see below) |
| `schema/baseline.sql` dates from 3 Nov 2026 | [schema/](../../schema/) | Harmless (newer migrations apply on top) but worth `npm run db:baseline` |

Done on 3 December 2026: old copies, zips, stray files, `.env` backups,
`vercel.json` and the out-of-date `CBT-Architecture.docx` removed from the
root; `README.md` points to this handbook.

Also on 3 December 2026, the 7 lint errors from React's newer hook rules:
- **Approvals, direct chain and "Applies to"**: loading on every pick could
  let a slow, older answer overwrite the newer one (pick person A, then B;
  A's chain arrives last and shows under B's name). Each load now ignores an
  answer for a pick that is no longer current (`DirectChain.tsx` with a
  guard; "Applies to" by being remounted with a `key` per client and
  category).
- **Approvals, step editor**: copied its template into state with an effect;
  it is now keyed by template and version, so a different template starts it
  afresh.
- **Dashboard**: a leftover `setLoading(true)` removed (loading starts true).
- **Profile**: the load-on-open effect now follows the function it calls.
- **Price page, and the two loaders above**: an explained
  `eslint-disable-next-line`, as the round-trip and details pages already
  had. Reading sessionStorage during render would differ between server and
  browser; the loaders only change state after an `await`, which the rule
  cannot see.
- **`types.generated.ts`**: the generator writes `Record<never, never>` for
  an empty list of views instead of an empty interface.

## How to pick what to do next

1. Anything in "Before production" that is ours.
2. CI, so nothing regresses while the rest is built.
3. Measure search per stage, then decide on the search speed items.
4. The provider answers, as they arrive (each one names what changes).
5. Then features: emails, then hotels.
