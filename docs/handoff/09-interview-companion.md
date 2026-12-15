# 09 · Interview companion

How to explain this project to someone who has never seen it. Every answer
points at the code, so you can open the file if asked to show it.

## The 30-second version

> I built a corporate travel booking platform for travel management companies:
> TMCs set up their client companies' policies, approvals, negotiated deals and
> pricing, and employees book flights through the Amadeus flight API. Every fare
> is judged against the company's policy, routed to the right approvers,
> booked, ticketed, and can be cancelled and refunded with GST credit notes. I
> also added expense claims with an in-browser receipt reader, and an audit
> trail nobody can edit, sealed daily so tampering is detected. It's Next.js
> and TypeScript on PostgreSQL, multi-tenant with row-level security, about
> 85,000 lines with over a thousand tests.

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
   fake-receipt signals for finance. Then the audit trail: append-only in
   the database, settings changes recorded by triggers, two screens, and a
   SHA-256 seal per day chained to the day before.

## Numbers you can quote

| | |
|---|---|
| Duration | 6 July to 15 December 2026, about 530 commits |
| Size | ~85,000 lines of TypeScript; 62 pages; 140 API routes; 64+ tables; 53 migrations |
| Audit trail | 35 tables recorded by a trigger, plus a fixed list of named business events; sealed per day with SHA-256 |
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

**Why are most pages client components, not server components?** All data
goes through one surface, the API, and that's what the tests pin down: route
snapshots, the cross-tenant sweep over every route, the 403 audit. A server
component reading the database would be a door the sweep doesn't check.
Cost: a loading state and an extra round trip. Starting again: server
components for read-only pages, with the sweep extended. ([08 D22](08-history-and-decisions.md#d22--pages-fetch-the-api-instead-of-being-server-components))

**Why no Redis or message queue?** Company Windows servers: every extra
service is one more thing to install, secure and back up. PostgreSQL holds
sessions, rate limits, throttles and the provider session; background work
is timers inside the app with database locks. Redis for sessions and rate
limits is the first addition at high traffic. ([08 D23](08-history-and-decisions.md#d23--postgresql-for-everything-no-redis-no-queue))

**How does a TMC configure thousands of clients?** Masters built once,
assigned directly, by bucket or by client group; lookups go through indexed
assignment tables, and the coverage report is stored and rebuilt when stale
(21.5 s → 16 ms at 10k clients). ([08 D24](08-history-and-decisions.md#d24--configure-once-assign-many-masters-assignments-and-stored-coverage))

**How does the database know who's asking without passing it everywhere?**
AsyncLocalStorage holds the request's identity; every query sends it as
connection settings; a pooled connection is reset when the caller changes;
a request starts with no scope, so a missed step fails closed. ([08 D25](08-history-and-decisions.md#d25--the-requests-identity-travels-with-it-into-every-query))

**How do schema changes reach each environment?** Forward-only SQL
migrations, one transaction each, recorded by SHA-256; an edited applied
file stops the runner. No down-migrations: a fix is a new migration.
([08 D26](08-history-and-decisions.md#d26--forward-only-migrations-checked-by-hash))

**Why are API credentials in the database and not `.env`?** It was
asked for, and it's the better fit here: a platform admin changes them in
the console with a connection test, every server reads one value, the change
is audited, and it extends to one credential per TMC. The password is
AES-256-GCM with the key in the environment, so a dump holds nothing usable.
Admit the limit: the key is still in the environment; a secrets manager
would be the next step. ([08 D14](08-history-and-decisions.md#d14--provider-credentials-in-the-database-encrypted))

**Roles or permissions?** Permissions: several admins per TMC and role
names that vary ("branch manager"), so a role is a set of keys, not code;
`adminOnly` keys can't be granted to counsellors yet. ([08 D27](08-history-and-decisions.md#d27--access-as-permissions-not-roles))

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

### Database choices
**Why PostgreSQL? Did you choose it?** It was a given: the company runs
PostgreSQL, and Supabase is PostgreSQL. Say so plainly, then show you
checked it fits: row-level security (the isolation design depends on it),
real transactions and constraints for money, `jsonb` next to relational
tables, triggers for the audit trail, free. And it was measured, not
assumed: the scale harness at 10,009 clients, as the restricted role.
([08 D20](08-history-and-decisions.md#d20--postgresql))

**Why not MySQL, SQL Server or MongoDB?** MySQL has no row-level security.
SQL Server has it, but costs licences and isn't what the company runs.
MongoDB suits neither multi-row money transactions nor the relational
masters (bands, chains, assignments).

**Why repositories and not stored procedures?** Business decisions
(policy, approvals, pricing, refunds) are pure TypeScript: tested in
milliseconds without a database, typed end to end, debuggable, released
like any code. Guarantees that must hold for every write (RLS, audit
triggers, append-only guards, seals) are in the database. Rule of thumb: if
it must be true whoever writes, the database; if it changes when the
business changes, the app. Don't say "we never used procedures": we did,
where they belong. ([08 D16](08-history-and-decisions.md#d16--business-rules-in-the-app-guarantees-in-the-database))

**Aren't stored procedures faster / more secure?** Faster: fewer round
trips, which we get by doing heavy work in one set-based query per screen,
measured. More secure: execute-only grants, which we get from a restricted
login, RLS and parameterised queries, plus `SECURITY DEFINER` functions for
the few privileged operations.

**Why row-level security rather than a schema or database per tenant?**
Thousands of clients per TMC, and a TMC must see across all of them:
separate schemas would mean thousands of copies of every migration, and
cross-client reports joining them. One schema with an owner label on every
row and RLS keeps one migration path and fast cross-client queries.
The cost: one missing policy would leak, which is why a test checks every
table has one.

**Why copy `tmc_id` onto rows that already reach it through the client?**
Performance. The first RLS policy said "client in this TMC's clients" and
took 2.8 s at 10,000 clients; a denormalised, indexed `tmc_id` filled by a
trigger made it an equality check (milliseconds). Denormalisation is
acceptable when a trigger keeps it right.

**Why UUIDs for ids?** Unguessable (no walking `/clients/1`, `/clients/2`),
generated anywhere without a round trip, safe to merge across databases.
Cost: bigger indexes and random insert order. The audit log adds a
`bigint` sequence number for ordering.

**Why `jsonb` for audit details and receipt evidence?** Their shape varies
by event or file type and is read whole, never joined on. Everything that is
filtered or joined is a real column.

### Audit trail
**What is recorded, and how?** Business events by the app, inside the same
transaction as the change (booking, approval, cancellation, sign-in,
export, passport shown, every 403); settings changes by a database trigger
on 35 tables, with before and after values (private fields only "changed").
([05·8](05-features/08-audit-trail.md))

**Why two ways in, not just triggers?** A trigger sees a row change, not
the reason: "approved, one of 3 in a bulk decision, with this note" only the
app knows. And a trigger on bookings would duplicate every app event.

**How do you stop anyone editing it?** A trigger refuses UPDATE, DELETE and
TRUNCATE on the log, even from the app; only a deliberate maintenance
setting for housekeeping on test copies bypasses it.

**Who can see what?** Each entry has a visibility (client, TMC, platform)
enforced by RLS on top of the tenant rules: a company never sees its TMC's
markups. The screens are behind the `view_audit` permission (TMC admins,
platform admins).

**Why no foreign keys on the log?** Cascade deletes history; set-null edits
sealed entries (and the guard refuses); restrict makes people undeletable.
Ids stay as plain indexed columns; a deleted person reads "a former user".
([08 D17](08-history-and-decisions.md#d17--the-audit-trail-append-only-two-ways-in-ids-not-names-no-foreign-keys))

**Why store ids and not names?** The DPDP Act: erasing a person must remove
their name, but an audit trail must not change. So names are looked up when
the screen is drawn.

**How is tampering detected?** Each finished day gets a SHA-256 over all its
entries in a fixed form, plus the previous day's seal, so changing one entry
breaks that day and the chain after it. `npm run audit:verify` names the
day. ([08 D18](08-history-and-decisions.md#d18--tamper-evidence-daily-seals-chained-by-sha-256))

**Why per day and not a hash chain through every row?** A per-row chain
makes every write wait for the previous row's hash, on the busiest table,
and entries that commit late would break it. A daily seal costs nothing when
writing.

**Why wait 15 minutes after midnight?** An entry's time is when its
transaction started, so it can appear after the day ended; sealing too early
would make an honest late write look like tampering. The seal also waits for
any transaction older than midnight to finish.

**Can the database owner get round it?** Yes, and say so. An owner's direct
settings change is recorded as "The system"; turning triggers off is not
recorded; editing today's entries is not detected; rewriting the log and
every seal is not detected. Fixes: pgAudit or PostgreSQL's statement log
for owner activity, and a write-once outside copy of each seal.

**How long is it kept?** Everything, at least eight years planned (legal to
confirm). Deleting old entries would break their seals.

**Why offset paging on the screen but a cursor for the export?** The screen
needs "page 7 of 12" and stable pages, so offset over a frozen snapshot
(`asOf`). The export must not skip or repeat rows across 20,000 entries, so
a keyset cursor on (exact timestamp, sequence).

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

### Cryptography
**Which algorithms, and where?** Argon2id for passwords; 256 random bits
stored as SHA-256 for sessions and links; ECDH P-256 → HKDF → AES-256-GCM
to seal sign-in; AES-256-GCM for the Amadeus password at rest; SHA-256 for
audit seals and duplicate receipts; TLS on the wire. ([08 D19](08-history-and-decisions.md#d19--cryptography-the-right-tool-for-each-secret))

**Hashing vs encryption?** Hashing is one-way (passwords, tokens, seals:
we only ever compare). Encryption is reversible with a key (the Amadeus
password, because we must send it). Never encrypt a password you only need
to check.

**Why Argon2id and not bcrypt or SHA-256?** SHA-256 is fast, so a stolen
table can be guessed at billions a second. bcrypt is slow but not
memory-hard (GPUs and ASICs scale it) and ignores input past 72 bytes.
Argon2id is slow *and* needs 19 MiB per guess, which is what makes GPU
guessing expensive; about 30 ms per sign-in.

**Then why is SHA-256 enough for session tokens?** They are 256 random bits,
not something a person chose, so there is nothing to guess. Slow hashing
only helps for guessable input.

**Why AES-GCM and not AES-CBC?** GCM is authenticated: a changed byte makes
decryption fail instead of returning garbage, and there's no padding
oracle. The purpose is bound in as associated data, so a value sealed for
one use cannot be moved to another.

**Where is the key, and how is it rotated?** `PROVIDER_CREDENTIALS_KEY` in
the server's environment, never in the database, so a dump or backup has no
usable password. Each value carries a key id; to rotate, set the new key and
re-enter the password in the platform console.

**What isn't encrypted?** Other data at rest, passports included: protected
by RLS, the restricted login and masking (showing one is itself audited),
and expected to sit on an encrypted disk (IT). The database's TLS
certificate is not verified until `DATABASE_CA_CERT` is set. Both are on
the known-issues list.

**Will Y2K38 affect you?** No. Timestamps are PostgreSQL `timestamptz`
(64-bit microseconds, to the year 294,276) and JavaScript `Date` (64-bit),
on 64-bit Node and Windows. The one 32-bit conversion is a booking's *age*
in seconds, which would need a 68-year-old booking to overflow.

### OCR and expenses
**How does the receipt reader work?** In the browser: PDF text via pdf.js, or
Tesseract OCR with a rotation retry; a parser assigns each field a
confidence from OCR certainty, label strength and cross-checks (GST
arithmetic, amount in words, GSTIN check digit); only ≥0.8 is filled.
([05·6](05-features/06-expenses-and-ocr.md))

**Why in the browser and not a cloud AI?** Privacy (receipts never leave the
machine), cost, intranet use. Trade-off: weaker on bad photos.

**Why not on the server, then?** It would still be private, but every
receipt would cost server CPU (OCR is heavy: seconds per image), all at
once at month-end, on a shared server. In the browser each person's own
computer does their own receipts, and the server stays free for bookings.
The server still re-checks every figure (it never trusts the browser).

**How does OCR run in a browser at all?** Tesseract is compiled to
WebAssembly and runs in a Web Worker, so the page doesn't freeze; pdf.js
reads PDFs (their text layer directly, which is exact, or renders a scanned
page to an image). The engine, its worker and the English language data are
copied to our own `public/ocr/` and served by us, never from a CDN, which a
company network may block. First use loads it for a couple of seconds.

**What happens before OCR?** The image is drawn to a canvas (at most
2,000 px), then a quality gate measures edges, sharpness (variance of the
Laplacian), light and size, and a perceptual hash is computed for
duplicates. If OCR's mean confidence is low, it tries the image turned 90°,
180° and 270° and keeps a turn only if clearly better.

**And after?** A pure parser turns lines into fields, each with a
confidence from OCR certainty, how clearly the line is labelled ("Grand
total" beats "Total"), and cross-checks (GST arithmetic, amount in words,
GSTIN check digit and state). Only fields at 0.8 or above are filled; money
is in integer paise so the arithmetic is exact.

**What would make you move to a cloud service?** Real-world accuracy on poor
photos that the browser can't reach, once privacy terms are agreed. It's a
paid option already written up for the mentor; the parser and checks would
stay the same, only the text source changes.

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

### Trade-offs, rapid fire
Each: what we chose, what we gave up.

| Question | Chosen | Gave up |
|---|---|---|
| Monolith or microservices? | One Next.js app (D1) | Independent scaling of parts; not needed for one team |
| JWT or sessions in the database? | Database sessions, opaque cookie (D5) | A lookup per request; gained instant sign-out and password changes ending sessions |
| ORM or SQL? | SQL in repositories (D3) | Some typing by hand; gained exact SQL for RLS and speed |
| Procedures or app code? | Both, by rule (D16) | Two places to know |
| One schema with RLS, or one per tenant? | RLS | A missing policy would leak (so a test checks every table) |
| Database transaction around the airline call? | No (D10) | Atomicity; gained no locks held for 90 s, and a safe retry |
| Cloud OCR or browser? | Browser (D11) | Accuracy on poor photos; gained privacy and zero cost |
| Background jobs: queue or in-process timer? | In-process timers for escalation and seals (D15) | Separate scaling; gained nothing to deploy or schedule, and a lock makes several servers safe |
| Live updates: websockets or polling? | A count of new entries and a refresh button | Instant updates; gained simplicity and a stable page |
| Offset or keyset paging? | Offset for screens (with a snapshot), keyset for exports | Neither alone suits both |
| Send emails from the app or open the user's mail? | `mailto:` for nudges (D21) | Knowing it was sent |
| Normalised or copy `tmc_id`? | Copy, kept by a trigger | Purity; gained milliseconds instead of seconds under RLS |
| Free or paid services? | Free built; paid ones written up for the mentor | Some accuracy and assurance (cloud OCR, write-once seals) |

### About you and how you worked
**Did you ever push back on a decision?** Pick a real one you made, with the
reason. Examples from this project: refusing hard-coded roles for the audit
screens in favour of a permission, because the company expects several
admins and other role names; building only free tools and presenting paid
ones as options rather than committing the company to cost; limiting the
audit screens to the two that were needed.

**What would you do differently?** CI from the first week; row-level
security from the start instead of retrofitting it in October; the audit
trail designed early rather than in the last week; a synthetic test
database so the full suite runs anywhere; smaller files (30 are over 500
lines).

**What was the hardest bug?** The stories in [08](08-history-and-decisions.md#the-hard-problems-as-stories),
or: sealing a day too early would make honest late writes look like
tampering, because an entry's time is when its transaction began.

**How did you use AI tools?** Be honest about it: as a pair that wrote and
reviewed code, with every change type-checked, linted, tested against a real
database and checked in the browser; decisions and the final call stayed
with you and the mentor (critiques were weighed, not followed blindly). Know
every answer in this chapter without notes.

## Weaknesses to admit (before you are asked)

- No CI server: tests are run by hand.
- The full test suite needs a dump of real data to build its template.
- Hotels and cabs are stubs; no payment gateway; booking emails not built.
- Deal codes cannot be sent to the aggregator yet; the desk enters them.
- Some provider behaviour is unconfirmed (cancel/refund statuses, meals).
- The script part of the Content-Security-Policy is not set (needs nonces).
- Browser OCR struggles with poor photos (by design it then fills nothing).
- An independent security review is still a go-live gate.
- The audit trail can't name a database owner who changes data directly,
  and its seals live in the same database (no outside copy yet).
- Only the Amadeus password is encrypted by the app; other data at rest
  relies on disk encryption. The database TLS certificate isn't verified
  until `DATABASE_CA_CERT` is set.

## What you would do next

pgAudit (or statement logging) for the database owner and a write-once copy of
each day's audit seal; production SMTP and booking emails; an independent security review against
the OWASP Top 10 (a Cloudflare security-audit skill is now installed in
`.claude/skills` to help); CI running lint, types and tests on every push;
measuring search per stage before optimising; hotels; a payment gateway; the
open provider questions.
