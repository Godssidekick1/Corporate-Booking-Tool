# CBT handoff: start here

This folder is the handbook for the **Corporate Booking Tool (CBT)**, the
product the app's screens call **TravelDesk by Amadeus**. It is written for
someone who has used the app a little and has never opened the code. Read it
in order the first time; after that, use it as a reference.

> **Status (3 December 2026).** About 85,000 lines of TypeScript, 62 pages,
> 140 API routes, 49 database migrations, 109 test files and 513 commits made
> between 6 July and 3 December 2026. Branch `policy-master-refactor` on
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
