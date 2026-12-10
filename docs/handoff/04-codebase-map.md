# 04 · The codebase, folder by folder

Paths are from the project root. **Bold** files are the ones to read first in
each area. Line counts are approximate and show where the weight is.

## The project root

| Item | What it is | Keep? |
|---|---|---|
| `app/` | The whole application: pages, API routes, logic | Yes |
| `db/migrations/` | 49 SQL migrations, applied in filename order by `npm run migrate` | Yes |
| `schema/baseline.sql` | The full schema plus reference rows, captured 3 Nov 2026; builds a new database (`npm run db:create`, which then applies the newer migrations). Regenerate with `npm run db:baseline` after adding a migration | Yes |
| `scripts/` | Node scripts for the database, demo data, releases, OCR assets | Yes |
| `tests/` | Route, security, schema and scale tests, and the test harness | Yes |
| `deploy/` | `iis/web.config`, `iis/configure-iis.ps1`, `windows/register-task.ps1`, `windows/start-server.cmd`: running on a Windows server | Yes |
| `docs/` | Design notes and checklists (listed at the end of this page); this handbook | Yes |
| `public/` | Static files: `airlines/` (logos), `ocr/` (generated, git-ignored) | Yes |
| **`proxy.ts`** | The page gate, before every page request | Yes |
| `instrumentation.ts` | Runs once at server start; starts approval escalation | Yes |
| `next.config.ts` | Security headers, standalone output, Turbopack root | Yes |
| `tsconfig.json` | TypeScript; `@/` means the project root; excludes `publish/` | Yes |
| `eslint.config.mjs` | Lint rules, including the architecture import boundaries | Yes |
| `vitest.config.mts`, `vitest.scale.config.mts` | Test runner config (normal suite, scale suite) | Yes |
| `package.json`, `package-lock.json` | Dependencies and the `npm run` scripts | Yes |
| `postcss.config.mjs` | Tailwind's PostCSS plugin | Yes |
| `skills-lock.json`, `.agents/skills/`, `.claude/skills/` | Coding-assistant skills installed with `npx skills add` (`typesafe-ai`; Cloudflare's `security-audit`) | Yes |
| `AGENTS.md`, `CLAUDE.md` | Instructions for coding assistants ("this is not the Next.js you know: read `node_modules/next/dist/docs/`") | Yes |
| `NOTICE.md` | GeoNames attribution (CC BY 4.0) for countries, states, cities | Yes, legally |
| `README.md` | Points to this handbook | Yes |
| `.env.local`, `.env.test.local` | Secrets. Git-ignored. Never share | Local only |
| `demo-logins.txt` | Demo sign-ins with a password. Git-ignored | Local only |
| `publish/` | Output of `npm run release` and `db:update-kit`. Git-ignored | Generated |
| `.next/`, `node_modules/`, `tsconfig.tsbuildinfo`, `next-env.d.ts` | Build output and dependencies | Generated |

Removed on 3 December 2026 (all still in git history where they were
tracked): an old copy of the project in `cbt/`, nine `cbt-*.zip` snapshots,
`reports-preview.html`, a stray `eng.traineddata`, old `.env.local` backups,
`vercel.json` (the old Vercel test site) and `CBT-Architecture.docx` (the
September, Supabase-era write-up this handbook replaces).

## `app/`: pages

Next.js's App Router: a folder is a URL, `page.tsx` is the page,
`layout.tsx` wraps the pages below it, `route.ts` is an API endpoint, a
folder in `(brackets)` groups pages without adding to the URL, and
`[name]` is a URL parameter. Almost every page is a client component that
fetches its data from `/api/...`.

| URL | Folder | Who | What |
|---|---|---|---|
| `/` | `app/page.tsx` | anyone | Redirects to `/login` |
| `/login` | `app/login` | anyone | Sign-in (sealed password) |
| `/auth/confirm`, `/auth/set-password` | `app/auth` | link holders | Invite and reset links; the forced password change |
| `/t/[token]` | `app/t/[token]` | anyone with the link | Public e-ticket page, no sign-in |
| `/platform` | `app/platform` | platform admins | TMCs, flight provider credentials. Its layout returns 404 to anyone else |
| `/dashboard` | `app/(corporate)/dashboard` | corporate | Own travel, approvals, the company's month |
| `/bookings` | `app/(corporate)/bookings` | corporate | Booking list |
| `/trips/[tripId]` | `app/(corporate)/trips` | corporate | One trip: its bookings, details, sign-off, expenses |
| `/approvals` | `app/(corporate)/approvals` | approvers | The approval queue and decisions |
| `/expenses`, `/expenses/new`, `/expenses/claims/[id]` | `app/(corporate)/expenses` | employees | Expenses, adding one with the receipt reader, a claim |
| `/expense-review`, `/expense-review/[id]` | `app/(corporate)/expense-review` | finance / expense approvers | Claims to review, the bill beside what was submitted, pay back, CSV |
| `/organization` | `app/(corporate)/organization` | corporate | Org chart |
| `/profile` | `app/(corporate)/profile` | corporate | Own traveller profile; first-login step |
| `/reports` | `app/(corporate)/reports` | admin, finance | Six company reports |
| `/settings/*` | `app/(corporate)/settings` | corporate admin | Company, users, hierarchy, policy (read-only), expenses, integrations |
| `/book` … | `app/book` | travellers, desk | Booking flow: `flights` (search), `flights/results`, `price/[flightKey]`, `price/round-trip`, `details/[flightKey]` (passengers), `confirm/[bookingId]`, `ticket/[bookingId]`. `hotels` and `cabs` are "coming soon" stubs |
| `/tmc/dashboard` | `app/tmc/dashboard` | TMC | Stats across clients; "Add client" (`AddClientForm.tsx`, people one by one or from a CSV in `RosterInput.tsx`) |
| `/tmc/clients`, `/tmc/clients/[id]` | `app/tmc/clients` | TMC | Client list; one client with tabs (Corporate Settings, people, bands, GST, policy groups, approvals, allocations) |
| `/tmc/book` | `app/tmc/book` | desk | Book or plan trips for travellers |
| `/tmc/trips/[tripId]` | `app/tmc/trips` | desk | A trip from the desk's side |
| `/tmc/reports`, `/tmc/reports/bookings/[id]` | `app/tmc/reports` | TMC | Six TMC reports; one booking's money line by line |
| `/tmc/configurations/*` | `app/tmc/configurations` | TMC (by permission) | The masters: `policy`, `approvals`, `deal-codes`, `markup`, `discounts`, `processing-fees`, `forms-of-payment`, `buckets`, `client-groups`, `branches`, `cost-centres`, `traveller-profiles`, `users`, `corporate-settings`, `integrations`, `cancellation-queues`, `rule-engine-test` (try a fare against a policy) |

Special files: `app/layout.tsx` (the HTML shell, fonts, idle sign-out),
`app/error.tsx` / `app/global-error.tsx` / `app/not-found.tsx` (branded error
screens), `loading.tsx` files (skeletons while a section loads),
`app/globals.css`.

## `app/api/`: 140 routes

Each folder is a URL under `/api`. The full list with methods is in the
[appendix](appendix.md#api-routes).

| Group | Routes | What |
|---|---|---|
| `auth/` | 8 | sign-in challenge, sign-in, sign-out, keepalive, verify a link, set / change / forgot password |
| `book/` | 15 | search, price, fare-rules, policy-preview, controls, seatmap, add-passenger, booking, ticket, a booking (GET/PATCH), cancel, QR, history, travellers |
| `bookings/` | 3 | booking lists (all, recent, needing action) |
| `approvals/` | 3 | the queue, decide, refresh a fare |
| `trips/` | 4 | trips, one trip, submit for sign-off, options |
| `expenses/`, `expense-review/` | 13 | expenses, receipts upload/download, claims, withdraw; review, decide, reimburse, export |
| `reports/` | 2 | the company's report catalogue and one report (JSON or CSV); the TMC's pair is under `tmc/reports` |
| `settings/` | 7 | the corporate admin's settings |
| `employees/`, `me`, `org/` | 5 | the signed-in person, profile, org chart |
| `dashboard` | 1 | corporate dashboard figures |
| `tmc/` | 63 | everything the TMC configures: clients, people, bands, branches, buckets, client groups, policy groups and rules, approval templates/chains/assignments, deal codes, commercial rules, forms of payment, cost centres, traveller profiles, queues (cancellations, refunds), reports, stats, trips |
| `platform/` | 5 | TMCs, staff CSV, provider credentials and their test |
| `reference/` | 5 | airlines, airports, cities, countries, regions (for pickers) |
| `public/ticket/[token]` | 1 | the public ticket's data |
| `internal/` | 3 | protected by `INTERNAL_API_SECRET`: create a TMC, run escalation, test Amadeus |
| `health` | 1 | can this deployment serve sign-ins? |
| `rule-engine/test` | 1 | the TMC's policy tester |

## `app/lib/`: the logic

### `db/`: the data layer's foundation
| File | What |
|---|---|
| **[index.ts](../../app/lib/db/index.ts)** | What everything imports: `db`, `transaction`, `asSystem`, errors. Sets the tenant settings before each query |
| **[context.ts](../../app/lib/db/context.ts)** | The request's tenant (`scope`, `tmcId`, `clientId`) in AsyncLocalStorage |
| [sql.ts](../../app/lib/db/sql.ts) | The `sql` tagged template: values always become `$n` placeholders (no SQL injection by construction); `many`, `one`, `maybeOne`, `exec` executors; `join`, `empty` to compose; `json()` for jsonb |
| [pool.ts](../../app/lib/db/pool.ts) | One lazy connection pool; TLS rules (`DATABASE_CA_CERT`, `sslmode=disable`) |
| [transaction.ts](../../app/lib/db/transaction.ts) | `transaction(fn)`: BEGIN/COMMIT, any throw rolls back |
| [errors.ts](../../app/lib/db/errors.ts) | "Repositories throw"; `ConstraintViolation`, `isConstraint()` for the errors a route should answer |
| [typeParsers.ts](../../app/lib/db/typeParsers.ts) | numeric → number, timestamptz → ISO string, date → `YYYY-MM-DD` |
| [systemScope.ts](../../app/lib/db/systemScope.ts) | Sign-in tables are always queried as the system |
| [fragments.ts](../../app/lib/db/fragments.ts) | Reusable SQL pieces (safe LIKE search, the "assignments reaching a client" filter) |
| types.generated.ts | One TypeScript type per table (64 tables, 726 columns), by `scripts/generate-db-types.mjs`. Do not edit by hand |

### `repositories/`: every SQL statement (about 8,000 lines)
`accounts` (identity, sessions, tokens, attempts, challenges), `approvals`,
`audit`, `bookings` (bookings and price quotes, the largest flow),
`clients` (1,000 lines), `commercials`, `coverage`, `dashboard`, `dealCodes`,
`employees` (1,200 lines: people, bands, permissions, access), `expenses`,
`fop`, `org`, `policy`, `providerCredentials`, `rateLimits`, `reference`
(airports, airlines, cities, the Amadeus session row), `refunds`, `reports`
(800 lines of report SQL), `system`, `tmcs`, `trips`.

### `auth/`: who someone is ([deep dive](05-features/01-sign-in-and-sessions.md))
| File | What |
|---|---|
| **[session.ts](../../app/lib/auth/session.ts)** | The session cookie, `currentUser()`, `requireUser()`, idle and absolute limits, refusing deactivated people |
| **[flows.ts](../../app/lib/auth/flows.ts)** | Sign in/out, password reset, invite links, password change, creating accounts |
| [password.ts](../../app/lib/auth/password.ts) | argon2id hashing; length + common-password rules; equal-time check for unknown emails |
| [sealProtocol.ts](../../app/lib/auth/sealProtocol.ts), [sealClient.ts](../../app/lib/auth/sealClient.ts), [sealed.ts](../../app/lib/auth/sealed.ts) | Sealed passwords: the shared protocol, the browser side, the server side |
| [throttle.ts](../../app/lib/auth/throttle.ts) | Sign-in, reset and link limits per email and per IP |
| [tokens.ts](../../app/lib/auth/tokens.ts) | 256-bit random tokens; only their SHA-256 is stored |
| [idle.ts](../../app/lib/auth/idle.ts) | The idle sign-out timing (pure, tested) |
| [request.ts](../../app/lib/auth/request.ts) | Client IP behind proxies (`TRUSTED_PROXY_HOPS`), user agent, app URL |
| commonPasswords.ts, ids.ts | Blocklist; account ids |

### `permissions/`, `navigation/`, `http/`
| File | What |
|---|---|
| [permissionKeys.ts](../../app/lib/permissions/permissionKeys.ts) | The 12 counsellor permissions (the only allow-list) |
| [requireTmcPermission.ts](../../app/lib/permissions/requireTmcPermission.ts) | TMC route check; `getAccessibleClientIds` (a counsellor's portfolio) |
| [requirePlatformAdmin.ts](../../app/lib/permissions/requirePlatformAdmin.ts) | Platform route check |
| [protectedPaths.ts](../../app/lib/navigation/protectedPaths.ts) | The signed-in pages (allow-list) |
| [tmcAccess.ts](../../app/lib/navigation/tmcAccess.ts), tmcNav.ts, corporateNav.ts | Which pages each person may open; the side menus |
| **[handler.ts](../../app/lib/http/handler.ts)** | `route()`, which wraps every API handler |
| [rateLimit.ts](../../app/lib/http/rateLimit.ts) | Per-minute limits on expensive endpoints |

### `amadeus/`: the flight provider ([deep dive](05-features/03-flight-booking-and-amadeus.md))
| File | What |
|---|---|
| **[client.ts](../../app/lib/amadeus/client.ts)** (1,140 lines) | Every provider call: search, pricing, add passenger, booking, ticket, booking details, cancel, fare rules, seat map. Session, retries, time limits, key normalisation, redaction |
| [sessionStore.ts](../../app/lib/amadeus/sessionStore.ts) | The provider session: in-memory copy in front of a database row |
| [credentials.ts](../../app/lib/amadeus/credentials.ts) | Credentials from the database (encrypted) or, until set, the environment |

### `book/`: the booking flow's helpers
| File | What |
|---|---|
| **[types.ts](../../app/lib/book/types.ts)** | The flattened shapes the screens use (`FlatFlightResult`, fares, passengers) |
| **[bookingActor.ts](../../app/lib/book/bookingActor.ts)** | Who is booking for whom, and whether they may |
| [flowStorage.ts](../../app/lib/book/flowStorage.ts) | `sessionStorage` for search results and the priced fare (before a booking exists) |
| [priceFare.ts](../../app/lib/book/priceFare.ts), [repriceBooking.ts](../../app/lib/book/repriceBooking.ts), [refindFare.ts](../../app/lib/book/refindFare.ts) | Pricing; pricing again; finding a booked fare again in a fresh search (refresh fare) |
| [fareRules.ts](../../app/lib/book/fareRules.ts), fetchFareRules.ts, quoteFareRules.ts | The airline's fare rules made readable; fetched early, kept on the quote |
| [passengerChecks.ts](../../app/lib/book/passengerChecks.ts), [passengerNames.ts](../../app/lib/book/passengerNames.ts) | Passengers checked as the airline will (ages, infants, passport, names: letters and spaces) |
| [providerErrors.ts](../../app/lib/book/providerErrors.ts) | Provider failures in plain words with a reference |
| [cancellation.ts](../../app/lib/book/cancellation.ts) | Cancelling a booking (withdraw before the airline has it, cancel after) |
| cabin.ts, mealCodes.ts, airlinePnr.ts, searchQuery.ts, searchPreferences.ts, resultFilters.ts, travellerView.ts, policyReasons.ts, quoteHold.ts | Cabin codes, IATA meal codes, the airline's own PNR, the search as a URL, remembered preferences, results filters, what a traveller may see, out-of-policy reasons, the 30-minute price hold |

### `rule-engine/` and `policy/`: travel policy ([deep dive](05-features/04-policy-and-approvals.md))
| File | What |
|---|---|
| **[checkBookingAgainstPolicy.ts](../../app/lib/rule-engine/checkBookingAgainstPolicy.ts)** | The single entry point: resolve the policy, judge the booking |
| **[resolveEffectivePolicy.ts](../../app/lib/rule-engine/resolveEffectivePolicy.ts)** | employee → band → rank → the client's policy group → its rules |
| **[evaluateBooking.ts](../../app/lib/rule-engine/evaluateBooking.ts)** | Pure: rules + booking → green/amber/red with each breach |
| [buildPolicyInputs.ts](../../app/lib/rule-engine/buildPolicyInputs.ts) | Turns a priced fare into what the evaluator measures |
| [classifyTrip.ts](../../app/lib/rule-engine/classifyTrip.ts) | Domestic or international, from airport codes |
| bookingRights.ts, policyLists.ts, linkedPolicyGroups.ts, withinPolicyApproval.ts | Personal/guest rights, blocked/preferred airlines, a client's groups, the within-policy switch |
| [fields.ts](../../app/lib/policy/fields.ts) | The one vocabulary of policy limits, shared by both editors |
| [checkLimits.ts](../../app/lib/policy/checkLimits.ts) | Refuses impossible or invalid limits, in the editor and on save |
| [lowestLogicalFare.ts](../../app/lib/policy/lowestLogicalFare.ts) | A cheaper fare within N minutes |
| [searchFilter.ts](../../app/lib/policy/searchFilter.ts), [searchVerdicts.ts](../../app/lib/policy/searchVerdicts.ts) | Hide forbidden fares; a verdict for every search result |
| breachText.ts, verdictLabels.ts, fareTypes.ts | How a breach and an outcome read; fare types a policy may allow |

### `approval-engine/`
| File | What |
|---|---|
| **[resolveApprovalTier.ts](../../app/lib/approval-engine/resolveApprovalTier.ts)** (660 lines) | Which chain applies, who approves each tier, `startApprovalForBooking/Trip/Claim`, `advanceApprovalChain` |
| [linkedApprovalTemplates.ts](../../app/lib/approval-engine/linkedApprovalTemplates.ts) | Templates and their tiers |
| [decideApproval.ts](../../app/lib/approval-engine/decideApproval.ts) | Deciding one approval: shared by the single decision and the bulk one |
| [queueFilter.ts](../../app/lib/approval-engine/queueFilter.ts), [bulkDecision.ts](../../app/lib/approval-engine/bulkDecision.ts) | The queue's search, filters and sort from the URL; what may be decided in bulk |
| [categories.ts](../../app/lib/approval-engine/categories.ts) | air / hotel / misc / trip / expense |
| [escalate.ts](../../app/lib/approval-engine/escalate.ts), [escalationTimer.ts](../../app/lib/approval-engine/escalationTimer.ts) | Passing overdue approvals to the manager, on a timer |

### Money: `commercials/`, `deal-codes/`, `fop/`, `coverage/`, `assignments/`, `refunds/` ([deep dive](05-features/05-money-and-refunds.md))
| File | What |
|---|---|
| **[composeSellPrice.ts](../../app/lib/commercials/composeSellPrice.ts)** | Pure pipeline: discount → markup → processing fee → total and margin |
| **[resolveCommercials.ts](../../app/lib/commercials/resolveCommercials.ts)** | Pure: which markup, discount and fee apply (one winner per kind) |
| [stampCommercials.ts](../../app/lib/commercials/stampCommercials.ts) | Loads the rules, runs the two above, never throws |
| fareComponents.ts, adjustment.ts, calcOnByKind.ts, commercialStatus.ts, deskView.ts | Fare parts, one rule's effect, the rule vocabulary, a rule's status, what the desk sees |
| [resolveDealCodes.ts](../../app/lib/deal-codes/resolveDealCodes.ts), stampBooking.ts, flightSpec.ts, dealCodeStatus.ts | Deal codes: one winner per airline and type; stamped on the booking |
| [resolveFop.ts](../../app/lib/fop/resolveFop.ts), stampFop.ts, paymentTypes.ts, rbdSpec.ts, fopStatus.ts | Form of payment: one winner, a chosen default, fails closed on booking class |
| [coverage/](../../app/lib/coverage/) | Stored coverage reports, rebuilt when out of date |
| [assignments/reachIndex.ts](../../app/lib/assignments/reachIndex.ts) | Assignments indexed by target, for the coverage builders |
| **[refunds/compute.ts](../../app/lib/refunds/compute.ts)** | Pure refund arithmetic per ticket, with GST |
| refunds/panel.ts, penaltyFromRules.ts, attachments.ts, access.ts | The refund panel's data, the airline penalty from fare rules, attachment checks, who may process |
| [clients/clientGates.ts](../../app/lib/clients/clientGates.ts) | Corporate Settings switches that stop something happening |

### `expenses/`: expenses and the receipt reader ([deep dive](05-features/06-expenses-and-ocr.md))
| File | What |
|---|---|
| **[readReceipt.ts](../../app/lib/expenses/readReceipt.ts)** | Browser: PDF text or OCR, rotation retry, quality gate, hashes |
| **[receiptParser.ts](../../app/lib/expenses/receiptParser.ts)** (600 lines) | Pure: text → merchant, date, total, GST fields, each with a confidence |
| [receiptChecks.ts](../../app/lib/expenses/receiptChecks.ts) | Arithmetic, GST rate and split, GSTIN, amount in words, dates |
| [receiptQuality.ts](../../app/lib/expenses/receiptQuality.ts) | Edges, sharpness, light, resolution |
| [fileEvidence.ts](../../app/lib/expenses/fileEvidence.ts) | EXIF, PNG text, PDF producer and edits, C2PA (AI) markers |
| [imageHash.ts](../../app/lib/expenses/imageHash.ts), [inspectUpload.ts](../../app/lib/expenses/inspectUpload.ts) | Perceptual hash; the server's own reading of the uploaded bytes |
| **[riskSignals.ts](../../app/lib/expenses/riskSignals.ts)** | Duplicates, authenticity, figures, trip context, behaviour |
| [tripContext.ts](../../app/lib/expenses/tripContext.ts), [tripSummary.ts](../../app/lib/expenses/tripSummary.ts) | A trip from its bookings, for the trip checks; the trip on a claim (dates, flights, whole cost) |
| [alcohol.ts](../../app/lib/expenses/alcohol.ts) | Pure: the bill's items, alcohol found by words and VAT, what comes out; run in the browser and again on the server |
| [assess.ts](../../app/lib/expenses/assess.ts), [expensePolicy.ts](../../app/lib/expenses/expensePolicy.ts), [saveItem.ts](../../app/lib/expenses/saveItem.ts) | Server assessment on save; limits from the policy group |
| money.ts, categories.ts, itemInput.ts, views.ts, access.ts, today.ts | Paise maths, the nine categories and the category guess, input validation, who sees what |

### Everything else in `lib/`
| Folder | What |
|---|---|
| `reports/` | Report catalogue, the corporate and TMC report builders, filters, CSV |
| `trips/` | Trip access, details, status words |
| `onboarding/` | Creating a TMC, a client (with bands and policy), an employee |
| `mail/` | `sendMail` (SMTP or log) and the invite/reset templates |
| `crypto/secretBox.ts` | AES-256-GCM for the provider password at rest |
| `data/` | GSTIN check digit, GST state codes, India's airports (generated) |
| `places/`, `reference/` | Place names, traveller-profile formats; airline codes, learning airline names from searches |
| `hierarchy/`, `org/` | Reporting-line validation (no cycles); what the org chart shows |
| `dates/calendar.ts` | Calendar arithmetic on ISO days |
| `pagination.ts` | Server-side paging for every list |

## `app/components/` and `app/hooks/`

| Component | What |
|---|---|
| `AppShell`, `CorporateShell`, `TmcShell`, `AuthShell` | The frames: side rail, header, sign-in layout |
| `IdleSignOut` | Signs out after 10 idle minutes, warning a minute before, across tabs |
| `AirlineMark`, `AirlineDropdown`, `AirportDropdown`, `CityDropdown`, `CountryDropdown`, `StateDropdown`, `SearchableSelect`, `places/PlacePickers` | Pickers and the airline logo |
| `book/` | Flight results, fare rows, filters, round-trip picker, fare rules panel, the desk's fare strip, ticket printer, cancel button, the search form |
| `expenses/` | Shared expense pieces and `ReceiptPreview` (PDFs drawn with pdf.js) |
| `policy/`, `trips/`, `reports/`, `charts/`, `config/`, `date/`, `confirm/` | Policy editors, trip cards/forms, the reports screen, bar charts, a list page, date input and calendar, the confirm dialog |
| `Pagination`, `Tabs`, `SlideOver`, `Skeleton`, `StatusScreen`, `FlowLoader`, `ChipList`, `PasswordInput`, `TripPicker`, `BookingHistory`, `ComingSoonStub` | Small shared pieces |

Hooks: `useMe` (the signed-in person), `usePagedList` (a paged server list),
`useLookup`, `useCanSelfBook`, `useFlowExits`, `useDismiss`.

## `db/migrations/`: the schema's history

Applied in filename order; each runs in its own transaction and is recorded
with its SHA-256 in `schema_migrations`. **Never edit one that has been
applied.** The eras:

| Dates | Theme | Examples |
|---|---|---|
| 25 to 26 Sep | **Leaving Supabase** | `decouple_from_supabase_auth`, `accounts_and_sessions`, `accounts_from_existing_identities`, `audit_log_outlives_its_subjects` |
| 6 to 8 Oct | Data clean-up | `no_manager_role`, `places`, `airports` |
| 9 to 12 Oct | **Hardening and scale** | `assignment_reach_indexes`, `rate_limits`, `app_role`, `coverage_tables`, `growth_indexes`, `tenant_policies`, `tenant_columns` (row-level security) |
| 13 to 22 Oct | Booking features | `book_on_behalf`, `trip_details_and_approval`, `policy_lists_and_stops`, `booking_controls`, `within_policy_approval`, `search_fares`, `reapproval_escalation_footer` |
| 2 to 3 Nov | Security | `sign_in_tables_system_only`, `foreign_key_indexes`, `drop_auth_stub` |
| 5 to 20 Nov | Cancellation, refunds, fare rules, sealed sign-in | `booking_cancellation`, `refunds`, `round_trip_pairs`, `fare_rules`, `provider_unconfirmed`, `reapproval_needed`, `signin_challenges` |
| 26 to 27 Nov | Provider credentials, expenses | `provider_credentials`, `expenses`, `drop_trip_expenses` |

[docs/db-changes-since-2026-10-22.md](../db-changes-since-2026-10-22.md)
explains each migration after 22 October in plain words.

## `scripts/`

| Script | Run as | What |
|---|---|---|
| [migrate.mjs](../../scripts/migrate.mjs) | `npm run migrate` | Apply new migrations; `--status` to list |
| [create-database.mjs](../../scripts/create-database.mjs) | `npm run db:create` | Empty database from the baseline |
| [create-app-login.mjs](../../scripts/create-app-login.mjs) | `npm run db:app-login` | The app's restricted login, into `.env.local` |
| [capture-baseline.mjs](../../scripts/capture-baseline.mjs) | `npm run db:baseline` | Rewrite `schema/baseline.sql` |
| [db-update-kit.mjs](../../scripts/db-update-kit.mjs) | `npm run db:update-kit -- <date>` | A zip to bring an older database up to date |
| [demo-tmc.mjs](../../scripts/demo-tmc.mjs) | `npm run demo:seed` / `demo:remove` | The made-up demo TMC |
| [make-test-template.mjs](../../scripts/make-test-template.mjs) | `node scripts/make-test-template.mjs` | The anonymised test template database |
| [generate-db-types.mjs](../../scripts/generate-db-types.mjs) | `node …` | `types.generated.ts` from the live schema |
| [load-cities.mjs](../../scripts/load-cities.mjs) | `node …` | GeoNames cities |
| [build-airports.mjs](../../scripts/build-airports.mjs) | `node … airports.csv` | Airports migration and India's airport list from OurAirports |
| [copy-ocr-assets.mjs](../../scripts/copy-ocr-assets.mjs) | automatic (`predev`, `prebuild`) | OCR engine into `public/ocr/` |
| [publish.mjs](../../scripts/publish.mjs) | `npm run release -- <label>` | A deployable zip from the last commit |
| [escalate.mjs](../../scripts/escalate.mjs) | `npm run escalate` | Manual escalation run |
| [invite-link.mjs](../../scripts/invite-link.mjs) | `node … email` | Print a one-time invite link |
| [pg-tools.mjs](../../scripts/pg-tools.mjs) | (library) | Finds `psql`/`pg_dump` |

## `tests/`

See [06 · Testing](06-testing.md). In short: `tests/routes` (49 route test
files with committed snapshots), `tests/security` (row-level security,
cross-tenant leak sweep, headers), `tests/auth`, `tests/lib`,
`tests/schema.test.ts`, `tests/architecture.test.ts`, `tests/pii.test.ts`,
`tests/scale` (the scale harness), `tests/harness` (helpers), `tests/setup`
(what runs before every test file), `tests/fixtures/amadeus` (recorded
provider responses). Unit tests sit beside their code in `app/lib` as
`*.test.ts`.

## `docs/`

| File | What |
|---|---|
| [deploy-windows.md](../deploy-windows.md) | Publishing and deploying on Windows/IIS, step by step |
| [database-roles.md](../database-roles.md) | Owner vs `cbt_app`, row-level security, switching an environment |
| [go-live-checklist.md](../go-live-checklist.md) | What is left before production, what is needed from others |
| [future-changes.md](../future-changes.md) | Agreed work not yet done |
| [provider-questions.md](../provider-questions.md) | Open questions for the flight provider |
| [scale-results.md](../scale-results.md) | Measured timings at 10,000 clients |
| [db-changes-since-2026-10-22.md](../db-changes-since-2026-10-22.md) | Every migration since 22 Oct, explained |
