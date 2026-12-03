# 09 · Interview companion

How to explain this project to someone who has never seen it. Every answer
points at the code, so you can open the file if asked to show it.

## The 30-second version

> I built a corporate travel booking platform for travel management companies:
> TMCs set up their client companies' policies, approvals, negotiated deals and
> pricing, and employees book flights through the Amadeus flight API. Every fare
> is judged against the company's policy, routed to the right approvers,
> booked, ticketed, and can be cancelled and refunded with GST credit notes. I
> also added expense claims with an in-browser receipt reader. It's Next.js and
> TypeScript on PostgreSQL, multi-tenant with row-level security, about 85,000
> lines with over a thousand tests.

## The 2-minute version

1. **The problem.** A TMC books travel for many companies, each with its own
   rules: who may fly business, fare caps, who approves, which airline deals
   apply, what the TMC charges. Doing that by email and spreadsheets is slow
   and leaks money.
2. **What I built.** A three-tier multi-tenant app: platform → TMC → client.
   The TMC configures masters once and assigns them to clients directly, via
   buckets, or via client groups. Employees search and book through the
   Amadeus aggregator API: search, price, passengers, book, ticket.
3. **The interesting logic.** A rule engine gives every fare a verdict (within
   policy, needs approval, out of policy) with grace and a lowest-logical-fare
   check. An approval engine picks a chain (employee, band, company default),
   resolves who approves each tier, supports sequential and parallel quorum,
   and escalates on a timer. A pure pricing pipeline applies discount, an
   invisible markup and a fee, and reports negative margin honestly. Refunds
   split GST by state and issue gap-free credit notes.
4. **The engineering I'm proudest of.** Migrating off Supabase to plain
   PostgreSQL without breaking anything: I recorded every route's behaviour as
   snapshot tests first, then swapped the data layer underneath. Then tenant
   isolation enforced twice, in code and by PostgreSQL row-level security,
   with a test that calls every API route as another tenant.
5. **Security.** Our own sessions (nothing in the cookie), argon2id, and
   passwords sealed in the browser with ECDH and AES-GCM so they never travel
   as text.
6. **Latest.** Expense claims: receipts read by OCR on the employee's own
   computer, filling only fields it is confident about, with duplicate and
   fake-receipt signals for finance.

## Numbers you can quote

| | |
|---|---|
| Duration | 6 July to 3 December 2026, 513 commits |
| Size | ~85,000 lines of TypeScript; 62 pages; 140 API routes; 64+ tables; 49 migrations |
| Tests | ~1,040 tests in 109 files (450 unit, 588 route) + security, schema, scale |
| Scale | Measured at 10,009 clients, 50k deal-code assignments: coverage report 21.5 s → 16 ms; booking-time deal lookup 121 → 5 ms |
| Latency | Remote DB round trip ~200 ms → in-process memo for the provider session; DB work overlapped with the provider call during search |
| Security | Sealed passwords (ECDH P-256 → HKDF → AES-256-GCM, 2,048-byte padding); argon2id 19 MiB; 10-minute idle, 14-day absolute sessions; RLS on every tenant table |

## Questions you should be able to answer

### Architecture
**Why Next.js for both front end and back end?** One language and type system,
shared types between a route and its page, one repository and deploy for a
small team. The API is `app/api/**/route.ts`. ([08 D1](08-history-and-decisions.md#d1--nextjs-for-both-the-pages-and-the-api))

**Walk me through a request.** Page: `proxy.ts` looks up the session and
redirects if needed. API: `route()` refuses cross-site writes, starts with
no tenant, `requireUser()` loads the person and narrows the context, the
route calls domain logic, repositories run SQL, and every query carries
`app.scope/app.tmc_id/app.client_id` for row-level security.
([03](03-architecture.md))

**Where does business logic live?** `app/lib`, mostly pure functions. SQL
only in `app/lib/repositories`, enforced by ESLint and an architecture test.

**Why no ORM?** Injection is impossible with the tagged template anyway, I
needed exact SQL for RLS and performance, and generated row types give
compile-time safety. ([08 D3](08-history-and-decisions.md#d3--hand-written-sql-in-one-folder-not-an-orm))

### Data and multi-tenancy
**How is tenant isolation enforced?** Twice: queries filter by tenant, and
PostgreSQL RLS policies read per-connection settings so even an unfiltered
query sees only the caller's tenant. The app connects as a role that cannot
bypass RLS; tests run as that role; a sweep calls every route as another
tenant. ([05·2](05-features/02-tenants-and-database.md))

**What's a hard database bug you fixed?** Pick one: the RLS recursion that
looked like a missing feature (S1), numeric values arriving as strings (S2),
correct-but-slow RLS policies (S4). ([08](08-history-and-decisions.md#the-hard-problems-as-stories))

**How do you handle transactions with an external API?** Not with a database
transaction: never hold a lock across a 90-second airline call. Single-row
updates, an "unconfirmed" marker, and asking the airline what happened
before retrying, so there is never a duplicate PNR. ([08 D10](08-history-and-decisions.md#d10--no-database-transaction-around-airline-calls))

**How do you number credit notes without gaps?** A counter row per TMC and
financial year, incremented inside the same transaction that processes the
refund; tested with concurrent processing.

### API integration (Amadeus)
**How do you manage the provider session?** Reused ~25 minutes, cached in
memory in front of a database row, re-login and one retry when the provider
says it expired, time limits per endpoint. ([05·3](05-features/03-flight-booking-and-amadeus.md))

**What happens when the provider changes its API?** It did: PascalCase →
camelCase in August. I normalise every response back at one boundary,
`client.ts`, with an acronym list after `pnr` became `Pnr` and every PNR was
null (S3).

**What if Amadeus is down or slow?** Every call has a time limit; failures
become one error type; the user sees a plain sentence and a reference; the
log has the full request id; a booking or ticket timeout is checked with
GetBookingDetails before retrying.

**How would you make search faster?** Measure first (per-stage timings). The
provider dominates; the DB work already overlaps it and the domestic return's
three searches run in parallel. Next: a single shared login when many requests
find the session expired, moving non-essential writes after the response,
short-lived caching of identical searches.

**Why is the markup invisible, and how do you debug it?** Commercial model;
airline figures are deleted from responses and the price lives on a
server-side quote. Debugging is a server log block explaining each rule's
match or mismatch.

### Policy and approvals
**Explain the verdicts.** Green within policy, amber needs approval (over a
fare cap within grace, or a cheaper fare within N minutes), red out of
policy. Only fare caps have grace. Policy never blocks unless the company
says so. ([05·4](05-features/04-policy-and-approvals.md))

**How is an approver chosen?** Chain by employee → band → client default;
each tier's approver by type (manager, any manager at or above a rank with
a stable tie-break, finance, a named person); "nobody" splits into a
legitimate absence (top of hierarchy) and a configuration gap.

**What stops an approval waiting forever?** Escalation to the approver's
manager after the company's hours, on a server timer; safe with several
servers because each approval is claimed once.

### Security
**How does sign-in work?** A one-off ECDH key from the server, the browser
derives an AES-GCM key and seals email+password padded to a fixed size;
the server deletes the key as it reads it (no replay), checks throttles,
argon2id, account standing, creates a session. ([05·1](05-features/01-sign-in-and-sessions.md))

**Why seal if you have HTTPS?** Bodies get logged by proxies and tools; a
seal is useless outside its form and two minutes. PCI DSS 8.3.2 was the
requirement.

**How do you stop CSRF?** `SameSite=Lax` cookies plus a check of
`Sec-Fetch-Site`/`Origin` on every write in `route()`.

**How don't you leak which emails exist?** Same message for unknown email and
wrong password, a dummy hash check to equalise timing, throttling per email
including unknown ones, and "reset sent" always.

### OCR and expenses
**How does the receipt reader work?** In the browser: PDF text via pdf.js, or
Tesseract OCR with a rotation retry; a parser assigns each field a
confidence from OCR certainty, label strength and cross-checks (GST
arithmetic, amount in words, GSTIN check digit); only ≥0.8 is filled.
([05·6](05-features/06-expenses-and-ocr.md))

**Why in the browser and not a cloud AI?** Privacy (receipts never leave the
machine), cost, intranet use. Trade-off: weaker on bad photos.

**How do you catch fake or duplicate receipts?** You cannot prove a receipt
genuine, so gather evidence: SHA-256 and perceptual hash duplicates, GSTIN +
invoice number reuse, editing software or AI content credentials in the
file, trip context, unusual amounts. Finance decides; authenticity signals
are hidden from the claimant.

### Testing and operations
**How did you test it?** Real PostgreSQL, anonymised template cloned per run,
as the restricted role; route snapshot tests; security tests; a scale
harness with budgets. ([06](06-testing.md))

**How did you migrate off Supabase safely?** Characterisation tests: record
every route's responses on the old layer, replace the layer underneath, keep
the snapshots green. ([08 D2](08-history-and-decisions.md#d2--leave-supabase-for-plain-postgresql-and-our-own-sign-in))

**How is it deployed?** A standalone package from the last commit, on Windows
behind IIS, kept alive by a scheduled task, migrations applied by a runner
that refuses edited files; health endpoint for monitoring.

**Where would it break at 10× scale?** The coverage rebuild grows with the
TMC (2.4 s at 10k clients); the TMC dashboard stats (~0.5 s at 10k under RLS);
search throughput is bounded by the provider. Fixes are listed in
[10](10-known-issues-and-roadmap.md).

## Weaknesses to admit (before you are asked)

- No CI server: tests are run by hand.
- The full test suite needs a dump of real data to build its template.
- Hotels and cabs are stubs; no payment gateway; booking emails not built.
- Deal codes cannot be sent to the aggregator yet; the desk enters them.
- Some provider behaviour is unconfirmed (cancel/refund statuses, meals).
- The script part of the Content-Security-Policy is not set (needs nonces).
- Browser OCR struggles with poor photos (by design it then fills nothing).
- An independent security review is still a go-live gate.

## What you would do next

Production SMTP and booking emails; an independent security review against
the OWASP Top 10 (a Cloudflare security-audit skill is now installed in
`.claude/skills` to help); CI running lint, types and tests on every push;
measuring search per stage before optimising; hotels; a payment gateway; the
open provider questions.
