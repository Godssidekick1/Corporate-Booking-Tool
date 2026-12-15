# 08 · History and design decisions

Why the code is the way it is. The decisions below are taken from the
code's own comments, the commit messages and the docs, not reconstructed
after the fact.

## Timeline: about 530 commits, 6 July to 15 December 2026

| When | Phase | What happened |
|---|---|---|
| **Jul** (102 commits) | **First build, on Supabase and Vercel** | Sign-in through Supabase Auth; the TMC invites companies; dashboards; employee CSV import; the TMC shell; client groups; a first rule engine; the whole flight flow search → price → passengers → book → ticket against Amadeus (first ticket "in one try" on 30 Jul); the provider session kept in a table (27 Jul) |
| **Aug** (80) | **The business model takes shape** | Passenger edit, trips, traveller profiles, a pricing page, verdict banners, the first approval chain, refresh fare. The provider switches its JSON to camelCase. **Policy master** refactor: TMC-owned policy groups by band rank (24 to 26 Aug); approval **structure split from approver identity** (27 Aug) |
| **1 to 20 Sep** | **Scaling the TMC side** | Persistent TMC shell, server-side paging and search, one rule set per group, band-level approval routing, the **platform admin** console (8 Sep), approval categories (air/hotel/misc), Corporate Settings, commercials defaults, round-trip e-tickets. The `employees` RLS **recursion incident** (3 Sep) |
| **21 to 27 Sep** | **Leaving Supabase** | Schema captured into git; every one of the PostgREST call sites inventoried; a compatibility **shim**; type parsers to keep values identical; every route's behaviour **recorded as tests on the shim**; each area moved onto repositories; the shim deleted (24 Sep); a migration runner (25 Sep); **our own sign-in** (25 to 27 Sep). Supabase gone |
| **Oct** (95) | **Hardening, scale, and the booking rules** | Everyone gets a login; places and airports; the restricted `cbt_app` role and tests run as it (8 Oct); the **cross-tenant leak sweep** (8 to 9 Oct); the **scale harness** at 10,000 clients and indexes; **row-level security** in the database (12 Oct); **book on behalf** (12 to 13 Oct); trips and their sign-off (16 Oct); policy controls and the three outcomes (19 to 21 Oct); reports and the dashboard from real figures (22 Oct) |
| **Nov** (110) | **Towards production** | Dependency security updates and foreign-key indexes (2 Nov); the COO's demo and the **go-live checklist** (4 Nov); **cancellation** (5 Nov); **refunds** and credit notes (10 Nov); round-trip pairs; fare rules on their own request; passenger checks as airlines apply them; re-approval when a fare rises; approvers see cheaper options; **sealed sign-in** v1 to v3 (19 to 25 Nov); the **IIS deployment package** (20 Nov); provider credentials in the database (26 Nov); the **receipt reader and expenses** (27 Nov to 1 Dec) |
| **Dec** | **Audit trail and handover** | Built on a fresh laptop with a local PostgreSQL; receipt reader fixes; this handbook (3 Dec); one fare = one booking, trip claims, approvals search and bulk decisions (10 Dec); the **audit trail** in four iterations: append-only log, database-recorded changes, the two screens, daily seals (10 to 11 Dec); the "Yet to book" list (14 Dec); handed to a colleague from a database dump, and merged to `main` (15 Dec) |

## Decision records

Each: the situation, the options, what was chosen, why, and what it costs.

### D1 · Next.js for both the pages and the API
- **Options:** a separate React front end plus a Node/Java backend; Next.js
  full stack.
- **Chosen:** Next.js App Router; the API is `app/api/**/route.ts`.
- **Why:** one language and type system end to end (types shared between a
  route and its page), one repository, one deploy. A small team.
- **Cost:** Next.js changes fast (16 renamed middleware to `proxy`, removed
  `next lint`); the server is one process per deploy, so background work
  (escalation) runs inside it.

### D2 · Leave Supabase for plain PostgreSQL and our own sign-in
- **Situation (Sep 2026):** every query was an HTTPS call through PostgREST,
  **~200 ms each**, and a ticketing request made four of them before calling
  the airline. No transactions, so multi-step writes used compensating
  deletes. The app used the service key, which bypasses RLS, so RLS was
  decorative. Supabase Auth's JWT carried `user_metadata` the user could edit
  (a self-granted `tmc_admin`). And the target was the company's own
  PostgreSQL server, not a hosted service.
- **Chosen:** `pg` (node-postgres) against any PostgreSQL 15+, repositories
  with hand-written SQL, our own accounts and sessions.
- **How it was done safely:** capture the schema; inventory every call site;
  build a shim that ran the old query-builder calls on the new driver;
  **record every route's responses as snapshot tests**; move one area at a
  time onto repositories while the snapshots stayed green; delete the shim;
  replace auth last. Values were kept identical with type parsers.
- **Cost:** we own sign-in security now (hence throttling, sealing, an
  independent review on the go-live list).

### D3 · Hand-written SQL in one folder, not an ORM
- **Chosen:** a `sql` tagged template, used only in `app/lib/repositories`,
  enforced by ESLint and a test.
- **Why:** SQL injection is impossible by construction (values always travel
  as parameters, and there is no raw escape hatch, because the measured need
  was zero); every query is visible and tunable (the RLS and coverage work
  needed exact SQL); types generated from the live schema give compile-time
  safety without an ORM's runtime.
- **Cost:** more code to write; joins by hand.

### D4 · Tenant isolation twice: code and row-level security
- **Chosen:** queries filter by tenant **and** the database refuses other
  tenants via session settings + `app_access` policies, the app connects as
  a role that cannot bypass them, and the tests run as that role.
- **Why:** one forgotten `where tmc_id =` in 140 routes is enough for a
  cross-company leak. Defence in depth, with a test for each layer (the leak
  sweep, the RLS test).
- **Cost:** a few settings per connection; policies had to be rewritten for
  the planner (D-story S4).

### D5 · Sessions in the database, nothing in the cookie
- **Chosen:** a random token whose SHA-256 is the session row's id; the
  person, role and flags read from the database on every request.
- **Why:** nothing to tamper with; instant revocation (deactivation and
  password changes end sessions on the next request); a leaked backup holds
  no usable token.
- **Cost:** one query per request (one join, kept to one).

### D6 · Seal passwords in the browser (ECDH + AES-GCM)
- **Why:** HTTPS protects the wire, but a body can still be logged by a proxy
  or a tool; requested citing PCI DSS 8.3.2. A seal is fixed size, opens once
  within two minutes, at one form.
- **Cost:** needs HTTPS (Web Crypto); one extra request per form; a version to
  maintain.

### D7 · Pure functions for every money and policy decision
- **Chosen:** `evaluateBooking`, `composeSellPrice`, `resolveCommercials`,
  `resolveDealCodes`, `resolveFop`, `computeRefund`, `parseReceipt`,
  `riskSignals`, `pickApprover` take data and return a decision; "stamp"
  functions do the I/O and never throw.
- **Why:** every rupee passes through them, so they must be unit-testable
  without a database; a lookup failing must never fail a search.

### D8 · Markup embedded and invisible; airline figures never sent
- **Why:** the commercial model: the traveller sees one fare, a discount and
  a fee. Anything sent to the browser is visible in devtools, so airline
  figures are deleted from responses, and the server keeps the airline price
  on a **quote** so the browser never has price authority.
- **Cost:** hard to debug "did the markup apply?", answered by the
  server-side log block per priced fare.

### D9 · Policy never blocks; approval decides
- **Why:** travel happens; a policy that blocks creates workarounds. Three
  outcomes (within, needs approval, out of policy) and the company chooses
  what is automatic, what is sent, and whether red is refused.
- Approval **structure** (templates) separated from **identity** (who fills a
  step), chains inherited employee → band → default.

### D10 · No database transaction around airline calls
- **Why:** a transaction held across a 90-second third-party call holds a
  row lock and a pool connection hostage, and still cannot roll back a PNR
  the airline made. Instead: single-row status updates, "provider
  unconfirmed" markers, asking the airline what happened before retrying.

### D11 · OCR in the browser, confidence thresholds, evidence not verdicts
- **Options:** a cloud OCR/AI service; server-side Tesseract; in the browser.
- **Chosen:** Tesseract.js and pdf.js in the browser, engine served from our
  own server.
- **Why:** receipts never leave the employee's computer; no cost per receipt;
  works on intranets. Because OCR is imperfect, every field has a confidence
  and only confident fields fill ("a blank field costs a few keystrokes; a
  wrong one costs the company money"). The server re-checks everything.
  Fraud is handled as **evidence for finance**, never automatic rejection.
- **Cost:** browser OCR is slower and weaker than cloud models on poor
  photos.

### D12 · Real-database tests on anonymised data
- **Why:** the costly bugs were data-layer bugs that mocks hide. Snapshots
  made the Supabase migration provable. Anonymising once keeps personal data
  out of git.
- **Cost:** a fresh machine needs a real dump to build the template.

### D13 · Deploy as a self-contained package on Windows/IIS
- **Situation:** the target servers are Windows; the Vercel test site has no
  long-lived process (escalation could not run) and its free cron runs once a
  day.
- **Chosen:** `next build` standalone output, packaged from the last commit,
  IIS as the HTTPS reverse proxy, a scheduled task to keep Node running.
- **Why:** the server needs only Node; uncommitted changes can never ship;
  rollback is pointing the task at the previous folder.

### D14 · Provider credentials in the database, encrypted
- **Why:** asked for on 26 Nov ("store the AIR API credentials as a table in
  the db and not env"). A platform admin can change them without a deploy;
  the password is AES-256-GCM with a key outside the database, so a dump holds
  no usable password.
- **Compared with `.env.local` alone:**

  | | In the database, encrypted | In `.env.local` |
  |---|---|---|
  | Changing them | A platform admin, in the console, no restart | Someone with server access edits a file on **every** server and restarts |
  | Several servers | One value they all read | One copy per server, kept in step by hand |
  | Who changed it, when | In the audit trail | Not recorded |
  | Testing before saving | "Test the connection" button | Restart and see |
  | A stolen database dump | Holds only ciphertext | Not affected |
  | A stolen server disk | Needs the key (in the env) and the database | The password is there in plain text |
  | One credential per TMC, later | A row per TMC | Does not fit |
  | Moving parts | A table, a key, encryption code | None |

- **Honest limit:** the encryption key still lives in the environment, so the
  environment is not eliminated, only reduced to one secret that rarely
  changes. Losing the key means re-entering the password (the key id makes
  that error clear). The step up from both is a **secrets manager**
  (Azure Key Vault, AWS Secrets Manager, HashiCorp Vault, or Windows DPAPI on
  the server) holding the key, with access logged.
- **Verdict:** right for this product, mainly because it is multi-tenant
  (one row per TMC fits the day TMCs bring their own Amadeus accounts) and is
  changed by a platform admin, not by whoever has server access. For a single
  fixed credential managed only by IT, `.env` would be equally fine.

### D15 · Escalation on the server's own timer
- **Why:** escalation is a matter of time passing, which no request notices;
  a host scheduler was one more thing to operate. Several servers are safe
  because each approval is claimed by one conditional update.

### D16 · Business rules in the app, guarantees in the database
- **Situation:** "why repositories and not stored procedures?" Both put SQL
  somewhere; the question is where the *logic* lives.
- **Options:** business logic in stored procedures (PL/pgSQL), called from a
  thin app; logic in TypeScript with SQL in repositories; a mix.
- **Chosen:** a deliberate mix with one rule. **If it must hold for every
  write, whoever makes it, it is in the database:** row-level security, the
  audit trigger and append-only guards, the seal functions, the triggers that
  fill `tmc_id`, constraints. **If it is a business decision that changes
  when the business changes, it is in TypeScript:** policy, approvals,
  pricing, refunds, expenses (pure functions, see D7), with SQL in
  `app/lib/repositories` (D3).
- **Why:** pure functions are tested in milliseconds without a database
  (hundreds of tests); TypeScript shares types with the API and the pages and
  gives stack traces and breakpoints; a rule change is an app release, not a
  database migration; far more developers can read TypeScript than PL/pgSQL.
  Procedures typed into pgAdmin also live outside git; even our database
  functions are written only in migration files.
- **What we kept from the stored-procedure argument:** performance (heavy
  work is one set-based query per screen, measured at 10,000 clients) and
  security (parameterised queries only, a restricted login, RLS, and
  `SECURITY DEFINER` functions for the few privileged operations, such as
  sealing).
- **Cost:** two places to look, so the rule above has to be known; a few
  multi-step writes manage their transaction in app code. If a second
  application ever writes to this database directly, it bypasses the
  TypeScript rules (the database-level ones still protect the data); the
  answer then is for it to call this app's API.

### D17 · The audit trail: append-only, two ways in, ids not names, no foreign keys
- **Situation (Dec 2026):** the old `audit_log` was written ad hoc, could be
  edited, and once cascaded away when a client was deleted.
- **Chosen:** ([05·8](05-features/08-audit-trail.md)) the database refuses
  any edit or deletion of the log; **business events** are written by the
  app with their reasons, inside the same transaction as the change;
  **settings changes** are written by a database trigger on 35 tables, so
  nothing can forget to record one; each entry has a visibility
  (client / TMC / platform) that RLS enforces; the log stores **ids only**
  and the screen builds sentences with today's names.
- **Why:** an audit trail that the app can edit proves nothing; triggers
  catch every path, including ones not written yet; ids instead of names
  means erasing a person (DPDP Act) removes their name everywhere without
  touching history.
- **Why no foreign keys:** cascade deletes history with its subject; set-null
  edits entries (refused by the guard, and it breaks seals); restrict makes
  people and companies undeletable. So the ids are plain indexed columns, and
  a deleted person reads as "a former user".
- **Cost:** a wrong id cannot be caught by the database at write time (low
  risk: only our own code writes entries, from rows it just read); the
  database owner can still act unrecorded (D18, and [10](10-known-issues-and-roadmap.md)).

### D18 · Tamper evidence: daily seals chained by SHA-256
- **Options:** nothing beyond append-only; a hash per entry (a chain through
  every row); a hash per day, chained; an external write-once store.
- **Chosen:** one seal per complete India day, chained to the day before,
  computed by one database function used for sealing and checking alike;
  sealed on the server's own timer; `npm run audit:verify` to check.
- **Why per day, not per row:** a per-row chain makes every write wait for
  the previous row's hash (a bottleneck and a lock on the hottest table),
  and late-committing transactions would break it constantly. A daily seal
  costs nothing on the write path and still names the day that changed.
- **Why wait before sealing:** an entry's time is when its transaction
  *began*, so it can land after midnight; a day waits 15 minutes and for
  every older transaction to finish, or a slow write would look like
  tampering.
- **Cost / limit:** the seals are in the same database, so an owner who
  rewrites the log *and* every seal is not detected. A write-once external
  copy of each seal (about 200 bytes a day) closes that; it is a paid option
  left to the mentor.

### D19 · Cryptography: the right tool for each secret
| What | Algorithm | Why this one |
|---|---|---|
| User passwords | **Argon2id** (19 MiB, 2 passes), per-password salt | Memory-hard and slow on purpose; OWASP's first choice. Replaced bcrypt, which is not memory-hard and silently ignores input past 72 bytes |
| Session cookies, invite and reset links | **256 random bits**, stored as **SHA-256** | The value is random, so a fast hash is enough; a leaked table holds nothing usable |
| Sign-in in transit | **ECDH P-256 → HKDF → AES-256-GCM**, padded (D6) | Passwords never appear as text in proxies' or tools' logs |
| The Amadeus password at rest | **AES-256-GCM**, key outside the database (D14) | Must be recoverable to send to Amadeus, so encryption, not hashing; GCM detects tampering; a key id tells a wrong key from damage |
| Audit seals, receipt duplicates | **SHA-256** | Fingerprints for detecting change, not for hiding data |
| Browser ↔ server, app ↔ database | **TLS** (HSTS on in production) | Everything on the wire |
- **Not encrypted by the app:** other data at rest, passports included. They
  rely on RLS, the restricted login, masking, and the server's disk
  encryption (an IT setting).
- **Not verified yet:** the database's TLS certificate, unless
  `DATABASE_CA_CERT` is set (the app logs a warning).
- **Y2K38:** not exposed. Every timestamp is `timestamptz` (64-bit,
  microseconds, to the year 294,276) or a JavaScript `Date` (64-bit), on
  64-bit Node and Windows.

### D20 · PostgreSQL
- **Situation:** PostgreSQL was a given: Supabase is PostgreSQL, and the
  target was the company's own PostgreSQL server (D2).
- **Why it fits anyway:** row-level security, which the whole isolation
  design rests on (D4); real transactions and constraints for money (credit
  notes without gaps, refunds); `jsonb` for flexible parts (audit details,
  receipt evidence) next to strict relational tables; triggers and functions
  for the guarantees in D16 to D18; free, with no licence per core;
  runs the same on a laptop and the company's server.
- **Checked rather than assumed:** the scale harness at 10,009 clients, as
  the restricted role under RLS, before relying on it.
- **Alternatives and why not:** MySQL has no row-level security; SQL Server
  has it but costs licences and the company runs PostgreSQL; a document
  database (MongoDB) suits neither the money (multi-row transactions,
  constraints) nor the relational masters (bands, chains, assignments).

### D21 · Nudging clients by an email link, not by sending from the app
- **Situation:** the dashboard counted clients who had never booked, with
  no way to act on it.
- **Chosen:** a list ("Yet to book": never booked, or quiet for 60 days)
  whose Email button is a `mailto:` link to the client's admins with a
  short message to edit.
- **Why:** it comes from the TMC person's own mailbox, so replies reach
  them and their Sent folder is the record; nothing to build or run on the
  server (no templates, sending, bounces or unsubscribes); free.
- **Cost:** the app cannot know an email was sent; a "nudged on" marker
  would need a button.

### D22 · Pages fetch the API instead of being server components
- **Situation:** 49 of the 65 pages are client components (`'use client'`)
  that fetch `/api/...`; the App Router's default would be server components
  reading data directly.
- **Why:** every piece of data goes through **one surface, the API**, and
  that surface is what the tests pin down: route snapshot tests, the
  cross-tenant sweep that calls every route as another tenant, the 403 audit
  in `route()`. A server component reading the database directly would be a
  second door the sweep doesn't walk through. History too: the pages were
  written against Supabase from the browser, and keeping them as API clients
  made the move to plain PostgreSQL a data-layer swap behind stable routes.
- **Cost:** a loading state and an extra round trip on first paint; more
  JavaScript in the browser. The few server layouts (the `/platform` gate)
  are where a check must happen before anything renders.
- **If starting again:** server components for read-only pages, with the
  sweep extended to cover them.

### D23 · PostgreSQL for everything; no Redis, no queue
- **Chosen:** sessions, rate limits, sign-in throttles, the provider
  session, background timers' state, stored coverage reports, the audit
  trail: all in PostgreSQL. Background work runs on timers inside the app
  (D15, the audit seals).
- **Why:** the target is the company's own Windows servers; every extra
  service (Redis, a queue, a cron host) is one more thing for IT to install,
  secure, back up and monitor. PostgreSQL already does each job well enough at
  this size, transactionally, and is backed up with everything else.
- **Cost:** a session lookup and a rate-limit count are database round trips
  (a few ms locally); with many servers and heavy traffic, Redis for sessions
  and rate limits would be the first thing to add.

### D24 · Configure once, assign many: masters, assignments and stored coverage
- **Situation:** a TMC has thousands of clients, and each needs policies,
  approval chains, commercial rules, deal codes, forms of payment.
- **Chosen:** the TMC builds each **master** once and **assigns** it to
  clients directly, through **buckets**, or through **client groups**;
  booking-time lookups resolve "which rule reaches this client" through
  indexed assignment tables ([assignments/reachIndex.ts](../../app/lib/assignments/reachIndex.ts)),
  and the coverage report (who is covered by what) is **stored and rebuilt
  when out of date** ([coverage/](../../app/lib/coverage/)).
- **Why:** editing one master updates every client that uses it; nothing is
  copied per client. Stored coverage took the report from 21.5 s to 16 ms
  at 10,009 clients.
- **Cost:** three ways to reach a client make "why does this rule apply?"
  harder to answer, hence the coverage report; the rebuild grows with the TMC
  (2.4 s at 10k clients).

### D25 · The request's identity travels with it, into every query
- **Chosen:** `route()` starts each request with **no** scope, in
  AsyncLocalStorage ([db/context.ts](../../app/lib/db/context.ts)); signing
  in sets the scope (tenant, TMC, client, person, role, request id); the
  database layer sends those settings with every query, and a pooled
  connection is reset whenever the caller changes.
- **Why:** nothing has to pass "who is asking" through every function, yet
  every query carries it, so RLS and the audit trigger always know. Starting
  from nothing means a forgotten step fails closed: an empty answer, never
  another tenant's rows.
- **Cost:** work outside a request (timers, scripts) must say what it is
  (`asSystem()`), explicitly.

### D26 · Forward-only migrations, checked by hash
- **Chosen:** plain `.sql` files in `db/migrations`, applied in order, one
  transaction each, recorded with their SHA-256; the runner refuses to run if
  an applied file changed on disk. No down-migrations. A baseline
  (`schema/baseline.sql`) builds a new database in one step.
- **Why:** every environment gets exactly the same statements; editing
  history is caught instead of silently diverging; a fix is a new migration,
  the way production databases actually change. The update kit
  (`npm run db:update-kit`) sends a dump-restored database everything it
  lacks, safely, because already-applied files are skipped.
- **Cost:** no automatic rollback; undoing is writing the reverse by hand.

### D27 · Access as permissions, not roles
- **Chosen:** a TMC user's access is a list of permission keys
  ([permissionKeys.ts](../../app/lib/permissions/permissionKeys.ts)), checked
  by `requireTmcPermission`; some are marked `adminOnly` (e.g.
  `view_audit`), so they cannot be granted to a counsellor yet.
- **Why:** the company expects several admins per TMC and per company, and
  role names that differ by TMC ("branch manager"). Permissions let a new
  role be a set of keys, not new code.
- **Cost:** a role now is a convention over keys; named roles with editable
  key sets are future work.

## The hard problems, as stories

Each is a good answer to "tell me about a difficult bug".

**S1 · The silent RLS recursion (Sep 2026).** A Supabase policy on
`employees` asked "who am I?" by querying `employees`; PostgreSQL refused
with `42P17`. Nothing crashed: the page gate discarded the error, so
`firstLoginCompleted` was `undefined`, `undefined === false` was false, and
new users silently skipped their profile setup. Fixed with `SECURITY DEFINER`
helpers (two, because both halves of the policy recursed), `search_path`
pinned. Lesson: errors must never be read as "no data", which became the
"repositories throw" rule.

**S2 · Money that was secretly a string.** node-postgres returns `numeric` as
a string (to avoid float loss). `"100.00" + 5` is `"100.005"`, `"9" > "10"`,
and a `Date` has no `localeCompare`, which the resolvers' tie-breaks called.
Type parsers fixed it, then a second time when Next's bundler gave the parser
file its own copy of `pg-types`: tests passed while a live route returned
`"10717.00"`.

**S3 · The PNR that was always null.** The provider switched to camelCase; a
generic "capitalise the first letter" turned `pnr` into `Pnr`, not `PNR`, so
every booking stored `pnr = null` while `ticketNo` worked, which made it look
like a provider problem. Fixed with an acronym list.

**S4 · Correct but slow row-level security.** The first policies took a
buckets list from 20 ms to 2.8 s at 10,000 clients: a subquery building the
whole client list per query, functions re-read per row, a `CASE` the planner
could not estimate. Rewritten as equality on each row's own `tmc_id`.

**S5 · The comparator that returned NaN.** `Infinity - Infinity` in a sort
comparator made `Array.sort` arbitrary, so two markups were picked by array
order. Compare, never subtract.

**S6 · The search keys that expired during approval.** Approvals take hours;
keys live 25 minutes. Two layers of recovery: re-price and re-add passengers
when only the session is stale; re-find the same flight and fare in a fresh
search for refresh-fare.

**S7 · The booking the airline made but did not tell us about.** A 90-second
timeout is not "not done". The booking is marked `provider_unconfirmed`, and
the next attempt asks GetBookingDetails before booking again, refusing rather
than risking a duplicate PNR.

**S8 · The domestic trip that was international.** A hand list of 30 Indian
airports made Coimbatore "international": passports demanded, wrong fare
caps, wrong deals. Replaced with every Indian IATA airport, generated.

**S9 · The fare breakdown that did not add up.** `OtherTax` excluded the
sibling `FuelSurcharge`; the gap looked like a hidden markup. Tax is now total
minus base.

**S10 · 21 seconds for a coverage report.** Fixed in stages: load only what
reaches a client, partial indexes, reuse maps across clients, then store the
report and rebuild only when a change counter or the date moves. 21.5 s → 16 ms.

**S11 · A JSON array sent as a PostgreSQL array.** `pg` encoded `[{...}]` as
a text array literal; a booking insert failed with `22P02` *after* the
passenger had reached the airline. Fixed with an explicit `json()` parameter.

**S12 · Receipts in practice.** A PDF preview blocked by our own security
header, a Zomato date lost to a "w.e.f." date in the terms, values from a
previous receipt surviving a new upload. Fixed on 3 Dec 2026 with a test.
