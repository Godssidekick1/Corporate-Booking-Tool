# CBT handoff: start here

This folder is the handbook for the **Corporate Booking Tool (CBT)**, the
product the app's screens call **TravelDesk by Amadeus**. It is written for
someone who has used the app a little and has never opened the code. Read it
in order the first time; after that, use it as a reference.

> **Status (8 December 2026).** About 81,000 lines of application code in 486
> files (average 167 lines, half under 105), 62 pages, 140 API routes, 50
> database migrations, 111 test files (19,000 lines) and 521 commits made
> between 6 July and 8 December 2026. Branch `policy-master-refactor` on
> GitHub (`Godssidekick1/Corporate-Booking-Tool`). Not yet in production: see
> [10 · Known issues and roadmap](10-known-issues-and-roadmap.md).
>
> This folder replaces `CBT-Architecture.docx`, written on 11 September 2026
> when the app still ran on Supabase (the database, sign-in and testing have
> all changed since). It was removed from the repository on 3 December 2026
> and remains in git history.

---

## What the product is, in one paragraph

A **TMC** (travel management company: a business that books travel for other
companies) uses CBT to run corporate travel for its **client companies**. The
TMC sets up each client: its people and their seniority (bands), its travel
policy, who approves what, its negotiated airline deals, the TMC's markups and
fees, and how each booking is paid for. The client's employees then search
and book flights themselves (or the TMC's desk books for them). Every fare is
judged against the company's policy, routed to the right approvers, booked and
ticketed with the airline through **Amadeus's flight API**, and can later be
cancelled and refunded. Since November 2026 employees can also claim
**expenses** (taxis, meals, parking), with the receipt read on their own
computer by OCR, checked for duplicates and fakes, approved and paid back.

## Who uses it

| Who | What they do | Where in the app |
|---|---|---|
| **Platform admin** (the operator of the whole product) | Creates TMCs, enters the flight provider's credentials | `/platform` |
| **TMC admin** | Sets up and runs everything for the TMC's clients | `/tmc/...` |
| **Travel counsellor** ("TC") | TMC staff with a portfolio of clients and specific permissions | `/tmc/...` (what their permissions open) |
| **Corporate admin** | Runs their own company: people, hierarchy, settings, reports | `/dashboard`, `/settings`, `/reports` |
| **Finance** | Reports, expense review, paying claims back | `/reports`, `/expense-review` |
| **Employee / traveller** | Books travel, approves for their team if they manage people, claims expenses | `/dashboard`, `/book`, `/approvals`, `/expenses` |

A "manager" is not a role: anyone with people reporting to them approves for
them (see [05 · Policy and approvals](05-features/04-policy-and-approvals.md)).

## Get it running (about 15 minutes on a ready machine)

Full instructions, every variable and every error we have met are in
[02 · Setup and running](02-setup-and-running.md). The short version, from the
project folder in PowerShell:

```powershell
npm.cmd ci                     # install exactly what package-lock.json says
npm.cmd run db:create          # empty database from schema/baseline.sql (needs MIGRATE_DATABASE_URL)
npm.cmd run db:app-login       # the app's restricted database login, written into .env.local
node scripts/load-cities.mjs   # the city list (downloads ~10 MB once)
npm.cmd run demo:seed          # a made-up TMC to click through; sign-ins in demo-logins.txt
npm.cmd run dev                # http://localhost:3000
```

## Your first week, if you have never seen this folder

You do not need to read the whole codebase. Read it the way a request
travels, one feature at a time.

| Day | Do | Read |
|---|---|---|
| 1 | Get it running, then sign in as each demo role (`demo-logins.txt`) and do the main journeys: as an employee, search and book a flight; as their approver, approve it; as the TMC admin, open a client and its policy group; as an employee, add an expense with a receipt and claim it; as finance, review it | [01 · The product](01-the-product.md), [02 · Setup](02-setup-and-running.md) |
| 2 | Learn the shape: pages call API routes, routes call `app/lib`, only `app/lib/repositories` talks to the database. Open the **bold** files in the map | [03 · Architecture](03-architecture.md), [04 · Codebase map](04-codebase-map.md) |
| 3 | Follow one request end to end. A good first one: saving an expense. `app/(corporate)/expenses/new/page.tsx` → `app/api/expenses/route.ts` → `app/lib/expenses/saveItem.ts` → `assess.ts` → `app/lib/repositories/expenses.ts` | [05·6 · Expenses](05-features/06-expenses-and-ocr.md) |
| 4 | Run the checks (types, lint, tests) and make a small change behind them | [06 · Testing](06-testing.md) |
| 5 | Learn why things are the way they are before changing them | [08 · History and decisions](08-history-and-decisions.md), [10 · Known issues](10-known-issues-and-roadmap.md) |

### Where do I change…?

| To change… | Look in |
|---|---|
| A screen | `app/<area>/…/page.tsx`: corporate screens under `app/(corporate)`, the TMC's under `app/tmc`, booking under `app/book`, the operator's under `app/platform` ([04](04-codebase-map.md#app-pages) maps every URL to its folder) |
| What an API call does | `app/api/<path>/route.ts`. It only reads the request, checks who is calling and calls `app/lib` |
| A business rule | `app/lib/<feature>/`: policy in `rule-engine` and `policy`, approvals in `approval-engine`, money in `commercials` and `refunds`, expenses in `expenses` |
| A database query | `app/lib/repositories/<area>.ts`, the only place SQL is written |
| The database schema | A **new** file in `db/migrations/` (never edit an applied one), then `npm run migrate` and `node scripts/generate-db-types.mjs` |
| A travel or expense policy setting | [app/lib/policy/fields.ts](../../app/lib/policy/fields.ts); limits that must sit in order go in its `LIMIT_ORDER`, checked by [checkLimits.ts](../../app/lib/policy/checkLimits.ts) |
| Who may see or do what | `app/lib/permissions`, `app/lib/navigation`, and the `access.ts` of the feature |
| A call to the flight provider | [app/lib/amadeus/client.ts](../../app/lib/amadeus/client.ts); what users read when it fails: [app/lib/book/providerErrors.ts](../../app/lib/book/providerErrors.ts) |
| How a receipt is read | `app/lib/expenses/`: `readReceipt.ts` (in the browser), `receiptParser.ts`, `alcohol.ts` |
| Bringing another database up to date | `npm run db:update-kit -- <date of its dump>`: migrations, a plain-words list of changes, and one script for pgAdmin ([07](07-debugging-and-operations.md#deploying)) |

**Long files.** Most files are short, but 30 are over 500 lines and they are
the ones you will meet first: the flight details page
(`app/book/details/[flightKey]/page.tsx`, 2,000 lines), the Amadeus client,
the employees and clients repositories, the ticket and confirm pages, and
the forms-of-payment and traveller-profile settings. Read the comment at
the top, then search for what you need rather than reading top to bottom.

## How this handbook is organised

| # | Part | Read it when |
|---|---|---|
| 01 | [The product, without code](01-the-product.md) | First. The vocabulary everything else uses |
| 02 | [Setup and running](02-setup-and-running.md) | Before you touch anything |
| 03 | [Architecture](03-architecture.md) | To understand how a request travels and why the layers exist |
| 04 | [The codebase, folder by folder](04-codebase-map.md) | When you need to find where something lives |
| 05 | Feature deep dives, how the logic works: | When you work on that feature |
| | · [Sign-in and sessions](05-features/01-sign-in-and-sessions.md) | |
| | · [Tenants, permissions and the database layer](05-features/02-tenants-and-database.md) | |
| | · [Flight booking and the Amadeus API](05-features/03-flight-booking-and-amadeus.md) | |
| | · [Policy and approvals](05-features/04-policy-and-approvals.md) | |
| | · [Money: commercials, deal codes, payment, cancellation and refunds](05-features/05-money-and-refunds.md) | |
| | · [Expenses and the receipt reader (OCR)](05-features/06-expenses-and-ocr.md) | |
| | · [Reports, trips, email and smaller pieces](05-features/07-reports-trips-and-the-rest.md) | |
| | · [The audit trail](05-features/08-audit-trail.md) | |
| 06 | [Testing](06-testing.md) | Before you change anything, and before you commit |
| 07 | [Debugging and operations](07-debugging-and-operations.md) | When something breaks, and when you deploy |
| 08 | [History and design decisions](08-history-and-decisions.md) | To understand *why* the code is the way it is |
| 09 | [Interview companion](09-interview-companion.md) | To explain the project to someone else |
| 10 | [Known issues and roadmap](10-known-issues-and-roadmap.md) | Before you plan new work |
| A | [Appendix: reference tables](appendix.md) | Environment variables, npm scripts, every API route, every table |

## Five habits that will save you time

1. **Read the comment at the top of a file first.** Almost every file starts
   with a block explaining what it is for, why it is built that way, and what
   went wrong before. Those comments are the project's real design notes.
2. **Business rules live in `app/lib`, SQL lives only in
   `app/lib/repositories`.** A route file only reads the request, checks who is
   calling, calls `app/lib`, and answers. A test enforces this
   ([03 · Architecture](03-architecture.md)).
3. **Never edit a migration that has been applied.** Write a new one.
   `npm run migrate` refuses a changed file.
4. **Run the tests before you commit** (`npx vitest run`, then `npm run lint`).
   They run against a real, anonymised database, as the same restricted login
   the app uses ([06 · Testing](06-testing.md)).
5. **Never put real secrets or real passenger data anywhere in git.** `.env*`,
   database dumps and `demo-logins.txt` are git-ignored for that reason.
