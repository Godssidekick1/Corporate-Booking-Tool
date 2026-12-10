# 05·7 · Reports, trips, onboarding, email and smaller pieces

## Reports

**Files:** [app/lib/reports/](../../../app/lib/reports/),
[app/lib/repositories/reports.ts](../../../app/lib/repositories/reports.ts) (800
lines of SQL), [app/components/reports/ReportsScreen.tsx](../../../app/components/reports/ReportsScreen.tsx),
routes [api/reports](../../../app/api/reports/) and [api/tmc/reports](../../../app/api/tmc/reports/).
**Tests:** [tests/routes/reports.test.ts](../../../tests/routes/reports.test.ts).

Every figure is counted from bookings (and expenses) already made; nothing
is estimated. Every table downloads as CSV. One shape for every report
([types.ts](../../../app/lib/reports/types.ts)), a registry by key
([registry.ts](../../../app/lib/reports/registry.ts)), filters read from the
query string ([filters.ts](../../../app/lib/reports/filters.ts)).

| Company reports (`/reports`; admins and finance; sell-side figures only) | TMC reports (`/tmc/reports`; a counsellor sees their portfolio) |
|---|---|
| **Spend** (with invoices) | **Revenue** (by client; cancelled tickets) |
| **Policy compliance** (rules broken, by department, reasons given) | **Client activity** |
| **Savings** (lowest-fare misses) | **Airlines & deals** (by airline, deal codes applied) |
| **Approvals** (by approver) | **Desk productivity** (by person) |
| **Trips & budgets** | **Compliance across clients** |
| **Travel patterns** | **Payments** (by client and payer) |
| **Expenses**, **GST input tax credit** | **Bookings**; one booking's money line by line (`/tmc/reports/bookings/[id]`) |

Who may read what: [access.ts](../../../app/lib/reports/access.ts). Notes:
savings count only what the policy recorded (lowest-fare windows since
20 Oct 2026); the provider calls Air India Express "Air India", so reports
show the code beside the name.

## Trips

**Files:** [app/lib/trips/](../../../app/lib/trips/), [repositories/trips.ts](../../../app/lib/repositories/trips.ts),
[app/components/trips/](../../../app/components/trips/), routes
[api/trips](../../../app/api/trips/).

A **trip** groups a traveller's bookings with what it is for: travel type,
billable, cost centre, currency, budget, project (free text), and who
arranged it. One card, form and page on every side. The **trip sign-off**
(off by default per client, `clients.trip_approval_mode`) approves the whole
trip once, when every booking in it is booked, through the chain assigned for
category `trip`; the verdict is the worst among its bookings. The desk plans
and submits trips for travellers (`/tmc/book`, `/tmc/trips/[id]`). Hotels and
cabs inside the sign-off are planned for when they exist.

**Which trip a booking goes into** (since 9 December 2026). The flight search
asks it for every booking
([TripChoice.tsx](../../../app/components/book/search/TripChoice.tsx)): just
this booking, add to a trip being planned, or start a new trip (created when
the search starts, `resolveTrip`). One's own trips, or the colleague's when
an admin books for one. "+ Add flight" on a trip (its page, and every live
trip's card on My trips) arrives with that trip chosen. Every step after the
search shows the trip in a bar under the steps
([BookingFlowChrome.tsx](../../../app/book/BookingFlowChrome.tsx)), with
"Change trip" until the passengers step creates the booking. The choice
travels in sessionStorage with whose trip it is (`flowStorage.setTripId`),
and `add-passenger` refuses a trip that isn't the traveller's.

## Onboarding: how tenants and people come to exist

**Files:** [app/lib/onboarding/](../../../app/lib/onboarding/).

| Who creates | What | How |
|---|---|---|
| Platform admin | A **TMC** and its first admin | `/platform` (or `POST /api/internal/create-tmc` with `INTERNAL_API_SECRET`). [onboardTmc.ts](../../../app/lib/onboarding/onboardTmc.ts): TMC, account, employee row and invite in **one transaction**, email last; any failure rolls all of it back |
| TMC | A **client**, with its bands and policy groups | [onboardClient.ts](../../../app/lib/onboarding/onboardClient.ts) (validates the bands); `POST /api/tmc/create-corporate/bulk` for several |
| TMC or corporate admin | **Employees** | [addEmployee.ts](../../../app/lib/onboarding/addEmployee.ts); CSV import of traveller profiles and staff |
| TMC admin | Counsellors and their permissions and portfolios | `/tmc/configurations/users` |

Reporting lines are validated so no one manages themselves through a cycle
([validateManagerAssignment.ts](../../../app/lib/hierarchy/validateManagerAssignment.ts):
one recursive SQL query). A client always keeps at least one admin; the TMC
makes or removes corporate admins.

The first corporate login goes to `/profile?first=1` to complete the
traveller profile before anything else.

## Email

[app/lib/mail/index.ts](../../../app/lib/mail/index.ts): one function,
`sendMail()`.
- `MAIL_TRANSPORT=smtp` with `SMTP_URL` (`smtp[s]://user:pass@host:port`) and
  `MAIL_FROM`;
- `MAIL_TRANSPORT=log`: printed to the server log (development only: the log
  then holds live invite and reset links);
- default: SMTP when `SMTP_URL` is set, log in development, and in
  production **nothing: `sendMail` throws**, because an invite that silently
  goes nowhere is worse than an error.

Templates ([templates.ts](../../../app/lib/mail/templates.ts)): invite and
password reset only. Booking, approval, escalation and claim emails are
planned once production SMTP exists (today those events show in queues and
dashboards). Tests replace mail with a fake outbox
([tests/harness/mail.ts](../../../tests/harness/mail.ts)).

## The public ticket

`/t/[token]` and [GET /api/public/ticket/[token]](../../../app/api/public/ticket/[token]/route.ts):
the e-ticket for whoever holds the link, with **no sign-in, by design**: it is
what the ticket's QR code opens, on a phone at an airport. It has **its own
list of columns**, deliberately not a relaxed copy of the signed-in booking
route ("a change to the authenticated response would silently widen the
unauthenticated one"). Rate limited per IP. A company can add footer text to
its e-tickets (`ticket_footer_text`).

## Reference data and places

- `airports` (from OurAirports, [build-airports.mjs](../../../scripts/build-airports.mjs)),
  `airlines` (seeded, then **learned from searches**:
  [harvestAirlines.ts](../../../app/lib/reference/harvestAirlines.ts)),
  `countries`, `regions` and `cities` (GeoNames, CC BY 4.0, see
  [NOTICE.md](../../../NOTICE.md)).
- Pickers search the server (`/api/reference/*`); airports match old names
  and Indian states.
- Airline logos: [AirlineMark.tsx](../../../app/components/AirlineMark.tsx)
  with images in `public/airlines/`.

## The platform console

`/platform` (platform admins only, 404 to everyone else): list and create
TMCs, a TMC's staff via CSV, and the **flight provider** credentials with
"Test the connection" ([api/platform](../../../app/api/platform/)). The
password is encrypted at rest and never returned.

## Internal routes

`/api/internal/*` require the `INTERNAL_API_SECRET` header: `create-tmc`,
`escalate` (manual escalation run, used by `npm run escalate`),
`test-amadeus`. For operators and schedulers, not people.

## Not built yet

- **Hotels and cabs**: `/book/hotels` and `/book/cabs` are "coming soon"
  stubs; the policy fields for them exist.
- **A payment gateway**: forms of payment are resolved and recorded, but no
  card is charged by the app; settlement happens at the airline/BSP or
  outside the app.
- **Booking emails** (see Email).
- Full list: [10 · Roadmap](../10-known-issues-and-roadmap.md).
