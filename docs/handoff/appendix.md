# Appendix · Reference tables

## Environment variables

Set in `.env.local` (git-ignored). Read by Next.js automatically and by the
scripts themselves.

| Variable | Required | Used by | Meaning |
|---|---|---|---|
| `DATABASE_URL` | Yes | the app | What the app connects as. Written by `npm run db:app-login` (the restricted `cbt_app_login`) |
| `MIGRATE_DATABASE_URL` | For scripts | migrate, db:create, demo, tests | The database **owner** |
| `TEST_OWNER_DATABASE_URL` | For tests (`.env.test.local`) | Vitest | Owner of a *local* PostgreSQL where tests may create databases |
| `ALLOW_REMOTE_TEST_DATABASE` | No | Vitest | `1` to allow test databases on a non-local server |
| `DATABASE_CA_CERT` | Remote DB | [pool.ts](../../app/lib/db/pool.ts) | The database's CA certificate (PEM, `\n` allowed) so TLS is verified. Or `?sslmode=disable` on the URL for a server with no TLS |
| `DB_POOL_MODE` | No | [db/index.ts](../../app/lib/db/index.ts) | `transaction` behind a transaction pooler (automatic on Vercel) |
| `NEXT_PUBLIC_APP_URL` | Yes | emails, ticket QR, release | The site's own address; fixed into each release package |
| `INTERNAL_API_SECRET` | Yes | `/api/internal/*`, `npm run escalate` | A long random string |
| `PROVIDER_CREDENTIALS_KEY` | Yes | [secretBox.ts](../../app/lib/crypto/secretBox.ts) | 32 random bytes, base64; encrypts the provider password in the database |
| `AMADEUS_API_BASE_URL`, `AMADEUS_CLIENT_CODE`, `AMADEUS_USERNAME`, `AMADEUS_PASSWORD` | Until set in `/platform` | [credentials.ts](../../app/lib/amadeus/credentials.ts) | The old way to give the provider account; ignored once the database row exists |
| `MAIL_TRANSPORT` | Yes | [mail](../../app/lib/mail/index.ts) | `smtp` or `log` |
| `SMTP_URL`, `MAIL_FROM` | With smtp | mail | `smtp[s]://user:pass@host:port`; the sender address |
| `TRUSTED_PROXY_HOPS` | No | [request.ts](../../app/lib/auth/request.ts) | Proxies in front of the app (default 1, IIS); for the client IP |
| `ESCALATION_SWEEP_MINUTES` | No | [instrumentation.ts](../../instrumentation.ts) | Escalation interval (default 5) |
| `ESCALATION_SWEEP` | No | escalation timer | `off` to disable |
| `NODE_ENV` | (set by Next) | session cookie, HSTS | `production` turns on `__Host-` cookies and HSTS |
| `SCALE_CLIENTS` | No | `npm run scale` | Size of the scale run |

## npm scripts

| Script | Runs | Does |
|---|---|---|
| `dev` | `next dev` (after `predev`) | Development server with hot reload |
| `build` | `next build` (after `prebuild`) | Production build, standalone output |
| `start` | `next start` | Serve a build |
| `predev`, `prebuild`, `ocr:assets` | `scripts/copy-ocr-assets.mjs` | Copy the OCR engine into `public/ocr/` |
| `lint` | `eslint` | Lint, including the architecture import rules |
| `test` | `vitest run` | The test suite |
| `test:watch` | `vitest` | Tests in watch mode |
| `scale` | `vitest run -c vitest.scale.config.mts` | The scale harness |
| `migrate` | `scripts/migrate.mjs` | Apply migrations (`--status` to list) |
| `escalate` | `scripts/escalate.mjs` | Manual escalation run |
| `release` | `scripts/publish.mjs` | Deployment package (`-- <label>`) |
| `db:create` | `scripts/create-database.mjs` | Empty database from the baseline |
| `db:app-login` | `scripts/create-app-login.mjs` | The app's restricted login |
| `db:baseline` | `scripts/capture-baseline.mjs` | Rewrite `schema/baseline.sql` |
| `db:update-kit` | `scripts/db-update-kit.mjs` | Update kit for an older database (`-- <since date>`) |
| `demo:seed`, `demo:remove` | `scripts/demo-tmc.mjs` | The made-up demo TMC |

## Database tables

Grouped by area. Every tenant table carries `tmc_id` (and client tables
`client_id`) and has an `app_access` row-level security policy. Column-level
detail: `app/lib/db/types.generated.ts` (one type per table) and
`schema/baseline.sql`.

| Area | Tables |
|---|---|
| Identity and sign-in (system scope only) | `accounts`, `sessions`, `auth_tokens`, `auth_attempts`, `signin_challenges`, `platform_admins`, `rate_limits` |
| Tenants and organisation | `tmcs`, `branches`, `clients`, `client_groups`, `buckets`, `bucket_clients`, `client_gst_registrations`, `client_mandatory_info`, `cost_centres` |
| People | `employees`, `bands`, `employee_permissions`, `employee_client_access` |
| Policy | `policy_groups`, `policy_group_band_ranks`, `client_policy_groups`, `policy_rules` |
| Approvals | `approval_chain_templates`, `approval_tier_approvers`, `employee_approval_templates`, `band_approval_templates`, `client_default_approval_templates`, `approvals` |
| Booking | `bookings`, `price_quotes`, `search_fares`, `trips`, `amadeus_session`, `provider_credentials` |
| Commercials and deals | `commercial_rules`, `commercial_rule_assignments`, `deal_codes`, `deal_code_assignments`, `deal_code_categories`, `deal_code_category_types` |
| Forms of payment | `forms_of_payment`, `fop_assignments`, `fop_payment_types`, `fop_gds_entries` |
| Coverage (stored reports) | `coverage_state`, `deal_code_coverage`, `commercial_coverage` |
| Refunds | `refunds`, `refund_attachments`, `credit_note_counters` |
| Expenses | `expense_receipts`, `expense_items`, `expense_claims`, `expense_claim_counters`, `client_expense_categories` |
| Reference data (open to all) | `airlines`, `airports`, `countries`, `regions`, `cities` |
| System | `audit_log`, `schema_migrations` |

`schema/baseline.sql` was last captured on **3 November 2026** (through
`20261103000000_drop_auth_stub`), so it does not contain the tables added
since (cancellation, refunds, sign-in challenges, provider credentials,
expenses) and still contains `trip_expenses` (dropped 27 Nov). That is
harmless: `npm run db:create` applies the 16 newer migrations after loading
it. Regenerate it with `npm run db:baseline` when convenient.

## API routes

All 140, from the files themselves. The description is the opening of each
route file's header comment (… means it continues there).

| Route | Methods | What |
|---|---|---|
| `/api/approvals/[approvalId]/refresh-fare` | POST | The assigned approver gets today's price before deciding. |
| `/api/approvals/[approvalId]` | PATCH | One approver's decision on one request (logic in approval-engine/decideApproval.ts). |
| `/api/approvals/bulk` | POST | Several requests decided at once: approve routine ones, or reject with a note. |
| `/api/approvals` | GET | Returns everything the logged-in employee needs to act on their approval… |
| `/api/auth/keepalive` | POST | A person is reading or typing without the page making requests: this keeps… |
| `/api/auth/password/change` | POST | Change your own password (sealed); the current one is required. |
| `/api/auth/password/forgot` | POST | "Forgot password" on the sign-in page. |
| `/api/auth/password/set` | POST | Accept an invite or complete a reset, from the link on /auth/confirm. |
| `/api/auth/signin/challenge` | POST | A one-off public key to seal the password to, valid two minutes and once… |
| `/api/auth/signin` | POST | Password sign-in with a sealed body; sets the session cookie. |
| `/api/auth/signout` | POST | Ends the session server-side (so the token is dead even if a copy of the… |
| `/api/auth/verify` | POST | Is this invite/reset link still good, and whose account is it for? Answers… |
| `/api/book/[bookingId]/cancel` | POST | Cancels a booking. |
| `/api/book/[bookingId]/qr` | GET | The QR for a ticket, as a PNG data URI. |
| `/api/book/[bookingId]` | GET, PATCH | Fetches a single booking row. |
| `/api/book/add-passenger` | POST | Third step in the booking chain (search → price → add-passenger → book →… |
| `/api/book/booking` | POST | Fourth step (search → price → add-passenger → book → ticket). |
| `/api/book/controls` | GET | How the traveller's company books (Corporate Settings), for the booking… |
| `/api/book/fare-rules` | POST | The airline's fare rules for a fare just priced, asked separately from the… |
| `/api/book/history` | GET | Bookings, for whoever books for other people. |
| `/api/book/policy-preview` | POST | Read-only verdict check, called from /book/details/[flightKey] — BEFORE… |
| `/api/book/price` | POST | Second step: re-prices the chosen fare with the airline, runs the commercials, saves the price quote (held 30 minutes). |
| `/api/book/search` | POST | Real flight search for the booking UI. |
| `/api/book/seatmap` | POST | Sits right after Price, before AddPassenger, in the booking chain… |
| `/api/book/ticket` | POST | Final step (search → price → add-passenger → book → ticket). |
| `/api/book/travellers/[id]` | GET | The person chosen in "Who's travelling?": who they are, what applies when… |
| `/api/book/travellers` | GET | The people the caller may book for, for the "Who's travelling?" picker: |
| `/api/bookings/actionable` | GET | For the employee dashboard's "you have a booking to finish" banner —… |
| `/api/bookings/recent` | GET | Feeds the dashboard's "Recent bookings" widget. |
| `/api/bookings` | GET | Lists bookings for the logged-in employee — this is the data behind… |
| `/api/dashboard` | GET | The figures on a corporate user's dashboard, by what they are: |
| `/api/employees/me` | GET, PATCH | Self-service profile endpoint — an employee reading/writing their OWN… |
| `/api/employees` | POST | Adds an employee to the admin's client. |
| `/api/expense-review/claims/[id]/decide` | POST |  { lines: [{ itemId, approve, approvedAmount?, appeal?, reason? }], note? }: approve, approve for less, or reject each line; answer an alcohol appeal… |
| `/api/expense-review/claims/[id]` | GET | A claim for its reviewer: who claimed it, every line with what was read… |
| `/api/expense-review/export` | GET | The claims waiting to be paid back, as CSV (finance and admins): |
| `/api/expense-review/reimburse` | POST | Finance marks approved claims as paid back, with a date and reference. |
| `/api/expense-review` | GET | Finance's side (user, 2026-11-26: only finance reviews; everyone else only… |
| `/api/expenses/[id]` | PATCH, DELETE | Edits one of the employee's own unsubmitted expenses (the whole expense is… |
| `/api/expenses/claims/[id]` | GET | One of the employee's own claims with its lines: what was approved, what… |
| `/api/expenses/claims/[id]/withdraw` | POST | The employee takes back a claim nobody has decided yet: its expenses become… |
| `/api/expenses/claims` | POST | Submits some of the employee's unsubmitted expenses as one claim: |
| `/api/expenses/nav` | GET | What the corporate rail shows for expenses: "Expenses" for everyone at a… |
| `/api/expenses/receipts/[id]` | GET | The receipt file, shown inline (the reviewer always sees the bill beside… |
| `/api/expenses/receipts` | POST | Uploads one receipt (multipart, field `file`): PDF, JPG or PNG by its own… |
| `/api/expenses` | GET, POST | Everything the employee's Expenses page needs in one go: their unsubmitted… |
| `/api/health` | GET | Can this deployment serve sign-ins? One request answers it without anyone… |
| `/api/internal/create-tmc` | POST | Called by Amadeus staff via Postman to onboard a new TMC. |
| `/api/internal/escalate` | POST | Passes every approval that has waited past its company's limit to the… |
| `/api/internal/test-amadeus` | POST | Verifies the Amadeus client end-to-end. |
| `/api/me` | GET | Who the signed-in person is, and enough about their company for the login… |
| `/api/org/people` | GET | Find anyone in one's own company, for the Organization page's search, paged. |
| `/api/org` | GET | One person's place in their company, for the Organization page (after Teams'… |
| `/api/platform/provider` | GET, PUT | The flight provider account (Amadeus): base URL, client code, user name and… |
| `/api/platform/provider/test` | POST | "Test the connection": signs in to the provider with the credentials as… |
| `/api/platform/tmcs/[id]` | GET, POST, PATCH | GET one TMC, with its staff list — the detail behind a row on /platform… |
| `/api/platform/tmcs/[id]/staff-csv` | GET, POST | GET downloads the TMC's counsellors as CSV… |
| `/api/platform/tmcs` | GET, POST | GET every TMC on the platform, with its client, staff and admin counts… |
| `/api/public/ticket/[token]` | GET | The e-ticket, for whoever holds the link. |
| `/api/reference/airlines` | GET | Carriers seen in flight searches, for the deal code and FOP pickers. |
| `/api/reference/airports` | GET | Airports for the flight search pickers: matches for a search (code, city,… |
| `/api/reference/cities` | GET | Places whose name starts with the search, biggest first, at most 20: the… |
| `/api/reference/countries` | GET | Every country (about 250), for nationality, passport issuing country and… |
| `/api/reference/regions` | GET | A country's states or provinces, for the state picker. |
| `/api/reports/[report]` | GET | One company report: ?from&to (India dates) and its filters, as JSON; with… |
| `/api/reports` | GET | The choices the company reports' filters offer: departments, cost centres… |
| `/api/rule-engine/test` | POST | Directly invokes the Rule Engine with manually-supplied booking values —… |
| `/api/settings/bands` | GET | The company's own bands (code, label, rank), for the Users screen's invite… |
| `/api/settings/company` | GET | The company admin's overview of their own company: its profile, how it books… |
| `/api/settings/expenses` | GET, PUT | The company admin's own expense settings (Settings › Expenses; company… |
| `/api/settings/hierarchy` | GET | Who reports to whom in the admin's client, one searched page at a time, each… |
| `/api/settings/policy` | GET | Read-only view of the policy in force for the corporate admin's client. |
| `/api/settings/users/[id]` | PATCH | Admin edits an existing employee: role change and/or status toggle… |
| `/api/settings/users` | GET | List all employees in the admin's client, for the settings/users table. |
| `/api/tmc/approval-assignments` | GET, POST, DELETE | The whole client's approval routing in one payload — all three rungs of the… |
| `/api/tmc/approval-chains/direct` | GET, POST | One request, one whole chain: pick a client, pick who it covers, list the… |
| `/api/tmc/approval-templates/[id]` | PATCH, DELETE | Edits a chain's name, its steps, or its mode. |
| `/api/tmc/approval-templates` | GET, POST | Lists the caller's TMC's approval templates. |
| `/api/tmc/approval-tier-approvers` | GET, POST, DELETE | Who fills each step of one approval chain at one client. |
| `/api/tmc/bands/[id]` | PATCH, DELETE | Renames a band or moves it to a different rank. |
| `/api/tmc/bands` | GET, POST | A client's bands, ordered by rank, with a count of employees on each so an… |
| `/api/tmc/bookings/[id]` | GET | One booking, all of it, for the TMC desk's booking page… |
| `/api/tmc/branches/[id]` | GET, PATCH, DELETE | GET the branch and the counsellors assigned to it… |
| `/api/tmc/branches` | GET, POST | The TMC's own offices. |
| `/api/tmc/buckets/[id]` | GET, PATCH, DELETE | GET the bucket, its client members, and what is assigned through it… |
| `/api/tmc/buckets` | GET, POST | A bucket is a curated set of CLIENTS. |
| `/api/tmc/client-groups/[id]` | PATCH, DELETE |… |
| `/api/tmc/client-groups` | GET, POST | List all client groups for this TMC. |
| `/api/tmc/client-policy-groups` | GET, POST, DELETE | Lists every policy group currently linked to a client, with the band ranks… |
| `/api/tmc/clients/[id]/admin-access` | GET, POST | GET the client's corporate admins, so the TMC can see who can let people in… |
| `/api/tmc/clients/[id]/allocations` | GET | Every deal code and form of payment that REACHES this client, and how. |
| `/api/tmc/clients/[id]/buckets` | GET, PUT | Which buckets this client belongs to, edited from the client's own screen. |
| `/api/tmc/clients/[id]/commercials` | GET | The markup, discount and processing fee in force for ONE client, for… |
| `/api/tmc/clients/[id]/gst` | GET, POST, PATCH, DELETE | The GST registrations a client bills under. |
| `/api/tmc/clients/[id]/mandatory-info` | GET, POST, DELETE | The entries a booking for this client must carry, and the GDS command each… |
| `/api/tmc/clients/[id]` | GET, PATCH, DELETE | Full detail view of one client client. |
| `/api/tmc/clients` | GET | The TMC's clients, paged and searchable; a counsellor sees only their portfolio. |
| `/api/tmc/commercial-rule-assignments` | GET, POST, DELETE | Who a markup, discount or processing fee reaches. |
| `/api/tmc/commercial-rules/[id]` | GET, PATCH, DELETE | One rule, with the targets it reaches. |
| `/api/tmc/commercial-rules/effective` | GET | What each client actually ends up with: one row per client, carrying the… |
| `/api/tmc/commercial-rules` | GET, POST | Markup, discount and processing fee. |
| `/api/tmc/cost-centres` | GET, POST, PATCH, DELETE | A client's cost centres, with how many people sit in each. |
| `/api/tmc/create-corporate/bulk` | POST | Creates ONE client (with admin invite), then its employee roster in the same… |
| `/api/tmc/deal-code-assignments` | GET, POST, DELETE | Who a deal reaches. |
| `/api/tmc/deal-code-categories` | GET | The TMC's airline categories, each with the code types it permits. |
| `/api/tmc/deal-codes/[id]` | GET, PATCH, DELETE | GET one deal with its assignments resolved to names… |
| `/api/tmc/deal-codes/csv` | GET, POST | GET download every deal code as CSV… |
| `/api/tmc/deal-codes/effective` | GET | Coverage: which code actually applies, for every client, and why. |
| `/api/tmc/deal-codes` | GET, POST | The TMC's negotiated codes. |
| `/api/tmc/employees/[id]/invite` | POST | Emails a client's employee an invite to set their password: someone who… |
| `/api/tmc/employees/[id]` | PATCH | Sets a client employee's reporting line and band. |
| `/api/tmc/employees` | GET, POST | Lists a client's employees with their band, for TMC-side screens that need to… |
| `/api/tmc/fop-assignments` | GET, POST, PATCH, DELETE | Who a form of payment applies to. |
| `/api/tmc/fop-codes` | GET | The two code lists a form of payment is built from. |
| `/api/tmc/forms-of-payment/[id]` | GET, PATCH, DELETE | GET one, with its assignments resolved to names… |
| `/api/tmc/forms-of-payment` | GET, POST | The TMC's payment methods, filtered by who is asking. |
| `/api/tmc/policy-groups/[id]` | PATCH, DELETE | Edits a group's identity and, more importantly, the set of band ranks it… |
| `/api/tmc/policy-groups` | GET, POST | Lists policy groups — reusable templates, no longer scoped to one… |
| `/api/tmc/policy-rules` | GET, POST | The latest version's rules for one policy group. |
| `/api/tmc/profile` | GET, PATCH | The TMC-side user's own account: who they are, what they can reach, and what… |
| `/api/tmc/queues/cancellations/[bookingId]/mark-cancelled` | POST | The provider accepted a cancellation but had not confirmed it… |
| `/api/tmc/queues/refund-rules` | GET | Each client's refund rule, with how many refunds are waiting, for the… |
| `/api/tmc/queues/refunds/[id]/attachments/[aid]` | GET, DELETE | GET downloads the document, always as a download (never shown inline, so… |
| `/api/tmc/queues/refunds/[id]/attachments` | POST | Adds a document to a refund (the airline's refund note, an email…). |
| `/api/tmc/queues/refunds/[id]/process` | POST | Settles a pending refund. |
| `/api/tmc/queues/refunds/[id]/reject` | POST | Declines a pending refund. |
| `/api/tmc/queues/refunds/[id]` | GET | The refund panel's data for one cancelled ticket: |
| `/api/tmc/queues/refunds` | GET | The cancellation queue: one row per cancelled ticket, awaiting confirmation… |
| `/api/tmc/reports/[report]` | GET | One TMC report over the caller's clients (a counsellor: their portfolio),… |
| `/api/tmc/reports` | GET | The client groups the TMC reports' filter offers. |
| `/api/tmc/stats` | GET | Booking activity across the TMC's clients, for the dashboard. |
| `/api/tmc/tcs/[id]` | PATCH | Replaces a TC's permission set and/or client access list wholesale… |
| `/api/tmc/tcs` | GET, POST | tmc_admin creates a new TC (travel counsellor) — either via email invite… |
| `/api/tmc/traveler-profiles/[id]` | PATCH | Edits one employee's corporate record and travel profile from the TMC side. |
| `/api/tmc/traveler-profiles/csv` | GET, POST | GET ?clientId= downloads the current roster as CSV… |
| `/api/tmc/traveler-profiles` | GET | Every employee at a client with the details the list needs up front — name,… |
| `/api/tmc/trips` | GET | The trips the travel desk looks after, each with its bookings -- the same… |
| `/api/trips/[tripId]` | GET, PATCH, DELETE | Two jobs, either or both in one request: |
| `/api/trips/[tripId]/submit` | POST | Sends a finished trip for sign-off. |
| `/api/trips/options` | GET | What the New trip form offers for one traveller: their company's cost… |
| `/api/trips` | GET, POST | A trip is a named container an employee creates to group everything for… |
