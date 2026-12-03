# 08 · History and design decisions

Why the code is the way it is. The decisions below are taken from the
code's own comments, the commit messages and the docs, not reconstructed
after the fact.

## Timeline: 513 commits, 6 July to 3 December 2026

| When | Phase | What happened |
|---|---|---|
| **Jul** (102 commits) | **First build, on Supabase and Vercel** | Sign-in through Supabase Auth; the TMC invites companies; dashboards; employee CSV import; the TMC shell; client groups; a first rule engine; the whole flight flow search → price → passengers → book → ticket against Amadeus (first ticket "in one try" on 30 Jul); the provider session kept in a table (27 Jul) |
| **Aug** (80) | **The business model takes shape** | Passenger edit, trips, traveller profiles, a pricing page, verdict banners, the first approval chain, refresh fare. The provider switches its JSON to camelCase. **Policy master** refactor: TMC-owned policy groups by band rank (24 to 26 Aug); approval **structure split from approver identity** (27 Aug) |
| **1 to 20 Sep** | **Scaling the TMC side** | Persistent TMC shell, server-side paging and search, one rule set per group, band-level approval routing, the **platform admin** console (8 Sep), approval categories (air/hotel/misc), Corporate Settings, commercials defaults, round-trip e-tickets. The `employees` RLS **recursion incident** (3 Sep) |
| **21 to 27 Sep** | **Leaving Supabase** | Schema captured into git; every one of the PostgREST call sites inventoried; a compatibility **shim**; type parsers to keep values identical; every route's behaviour **recorded as tests on the shim**; each area moved onto repositories; the shim deleted (24 Sep); a migration runner (25 Sep); **our own sign-in** (25 to 27 Sep). Supabase gone |
| **Oct** (95) | **Hardening, scale, and the booking rules** | Everyone gets a login; places and airports; the restricted `cbt_app` role and tests run as it (8 Oct); the **cross-tenant leak sweep** (8 to 9 Oct); the **scale harness** at 10,000 clients and indexes; **row-level security** in the database (12 Oct); **book on behalf** (12 to 13 Oct); trips and their sign-off (16 Oct); policy controls and the three outcomes (19 to 21 Oct); reports and the dashboard from real figures (22 Oct) |
| **Nov** (110) | **Towards production** | Dependency security updates and foreign-key indexes (2 Nov); the COO's demo and the **go-live checklist** (4 Nov); **cancellation** (5 Nov); **refunds** and credit notes (10 Nov); round-trip pairs; fare rules on their own request; passenger checks as airlines apply them; re-approval when a fare rises; approvers see cheaper options; **sealed sign-in** v1 to v3 (19 to 25 Nov); the **IIS deployment package** (20 Nov); provider credentials in the database (26 Nov); the **receipt reader and expenses** (27 Nov to 1 Dec) |
| **Dec** | **Handover** | Built on a fresh laptop with a local PostgreSQL; receipt reader fixes; this handbook |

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

### D15 · Escalation on the server's own timer
- **Why:** escalation is a matter of time passing, which no request notices;
  a host scheduler was one more thing to operate. Several servers are safe
  because each approval is claimed by one conditional update.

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
