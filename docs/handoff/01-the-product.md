# 01 · The product, without code

Everything in the code is named after the business. Learn these words first;
the rest of the handbook assumes them.

## The three tiers of tenant

```
Platform  (the operator; one)
 └── TMC  (a travel management company; many)
      ├── branches, staff (TMC admins, travel counsellors)
      ├── masters it sets up once: policy groups, approval templates, deal codes,
      │   commercial rules, forms of payment, buckets, client groups
      └── Client  (a corporate customer of that TMC; many per TMC)
           ├── bands (seniority levels), employees, reporting lines
           ├── Corporate Settings: what the company allows and switches on
           └── bookings, trips, approvals, expenses, refunds
```

- A **TMC** never sees another TMC's data. A **client** never sees another
  client's data, even at the same TMC. This is enforced twice: by the code and
  by the database itself ([Tenants and database](05-features/02-tenants-and-database.md)).
- A **travel counsellor** sees only the clients in their **portfolio**
  (`employee_client_access`), and only does what their **permissions** allow.
  A TMC admin holds every permission.

## The people

| Role (`employees.role`) | Side | Notes |
|---|---|---|
| `tmc_admin` | TMC | Every permission at their TMC |
| `tc` | TMC | Travel counsellor. Permissions: `manage_policy`, `manage_users`, `manage_approvals`, `manage_clients`, `manage_client_groups`, `manage_deal_codes`, `manage_branches`, `manage_fops`, `manage_commercials`, `view_reports`, `book_on_behalf`, `process_refunds` ([permissionKeys.ts](../../app/lib/permissions/permissionKeys.ts)) |
| `admin` | Client | Corporate admin: people, hierarchy, company settings, reports |
| `finance` | Client | Reports, expense review and payback |
| `employee` | Client | Everyone else. Becomes an approver by having people report to them (`manager_id`) |
| platform admin | Platform | Not an employee at all: a row in `platform_admins` |

There used to be a `manager` role; it was removed on 6 October 2026
(`20261006000000_no_manager_role.sql`) because a role could disagree with the
reporting line. **Who manages whom is decided by `manager_id` alone.**

## The words

### Organisation
- **Band**: a seniority level at a client (e.g. "L3", "Associate"). Each band
  has a **rank** (1, 2, 3 …), and the rank is what policy and approval rules
  key on, so two clients can name their bands differently and share rules.
- **Branch**: one of the TMC's offices. Its state matters for GST.
- **Client group**: a set of clients the TMC treats alike (e.g. "IT sector").
- **Bucket**: another grouping of clients, used to assign deals and rules in
  bulk.
- **Cost centre**: a client's accounting unit; bookings, trips and expenses
  can carry one.
- **Traveller profile**: an employee's travel details (passport, frequent
  flyer numbers, meal and seat preference), used to fill the passenger form.
- **Mandatory info**: extra fields a client wants on every booking (project
  code, etc.).

### Booking
- **SBT / CBT / both** (`clients.booking_mode`): **S**elf-**B**ooking **T**ool
  (employees book themselves), **C**orporate **B**ooking **T**ool (only the
  TMC's desk books, "CBT-only"), or both. At a CBT-only client the desk books
  on policy *guidance* with a reason code, and no approval chain runs.
- **Book on behalf**: the desk or a corporate admin booking for someone else.
  `bookings.employee_id` is always the **traveller**; `bookings.booked_by` is
  whoever booked.
- **Search → price → passengers → book → ticket**: the five steps of a flight
  booking, mirroring the provider's API
  ([Flight booking](05-features/03-flight-booking-and-amadeus.md)).
- **Held** booking: the airline has the booking and a PNR, but no ticket yet.
- **PNR**: Passenger Name Record, the booking's reference in the airline
  system. There are two: the provider's and the **airline's own PNR**.
- **Ticketed**: the e-ticket numbers exist; the traveller can fly.
- **BSP / LCC**: a full-service airline sold through IATA's settlement plan
  vs a low-cost carrier. Many rules differ by this.
- **Domestic / international**: decided from the airports (every Indian IATA
  airport is listed in `app/lib/data/indianAirports.generated.ts`).
- **Fare rules**: the airline's conditions for a fare (refundable? change
  fee?), fetched separately because they take 7 to 12 seconds.
- **RBD**: Reservation Booking Designator, the one-letter booking class (Y, M,
  K …) inside a cabin.
- **Round-trip pair**: a domestic return priced as two linked one-way
  bookings with one approval.

### Policy and approval
- **Policy group**: a reusable set of travel limits (max fare, cabin, advance
  booking, stops …) at the TMC, covering a set of band ranks, linked to one or
  more clients.
- **Verdict**: how a fare compares to the policy, stored as a colour:
  - **green** "Within policy";
  - **amber** "Needs approval" (over a fare cap but within the group's
    **grace**, or a cheaper fare departs within the **lowest-fare window**);
  - **red** "Out of policy" (beyond grace, or a rule broken).
  Policy **never blocks** by itself, except where a company switches on
  "block out-of-policy fares".
- **Lowest logical fare**: a cheaper fare on the same route that left within
  N minutes of the chosen one. Choosing the dearer one needs approval.
- **Approval chain**: who approves, in tiers (the traveller's manager, any
  manager at or above a rank, a specific person, finance …). Built from
  **approval templates** at the TMC and assigned to an employee, a band, or as
  a client's default.
- **Approval category**: what a chain is for: `air`, `hotel`, `misc`, `trip`
  (the whole trip's sign-off) or `expense` (expense claims).
- **Escalation**: an approval that waits too long passes to the approver's
  manager, automatically.
- **Within-policy approval**: a company switch: does a green booking still go
  for approval, or is it approved automatically?

### Money
- **Commercial rules**: the TMC's **markup** (hidden inside the fare),
  **discount** (shown, given to the client) and **processing fee** (shown,
  per passenger per sector).
- **Sell price**: what the client is charged: airline fare + markup −
  discount + fee ([Money](05-features/05-money-and-refunds.md)).
- **Margin**: what the TMC makes. It can be negative and is shown that way.
- **Deal code**: a code the TMC negotiated with an airline. Five types:
  `TC` tour code, `PF` private fare, `DC` deal code, `TR` tracking code, `PC`
  promotion code. One winner per airline and type.
- **Form of payment (FOP)**: how a ticket is paid. Four types: **agency**
  (the TMC pays and bills the client), **corporate** (the client's own card or
  credit), **BTA/CTA** (in this product: the traveller's own stored card),
  **BTA/CTA manual** (the traveller types card details at the gateway). Note
  that BTA/CTA here does *not* mean a corporate lodged account as it usually
  does in the industry.
- **Coverage report**: for each client, which deal codes and commercial rules
  actually reach it, and which lost to which.
- **Cancellation queue**: where the TMC's desk processes refunds for
  cancelled tickets, one refund per passenger.
- **Credit note**: the document a processed refund issues, numbered
  `CN/2026-27/00001` per TMC and financial year, never reused.
- **GSTIN**: India's 15-character GST registration number; the last
  character is a check digit. **CGST + SGST** when buyer and seller are in
  the same state, **IGST** across states.
- **ITC (input tax credit)**: GST a company can claim back; only possible
  from a proper tax invoice with the seller's GSTIN.

### Expenses
- **Expense**: one spend (a taxi, a meal) with its receipt.
- **Claim**: several expenses submitted together, numbered
  `EXP/2026-27/00042` per client and financial year.
- **Receipt reader**: reads a receipt on the employee's own computer (PDF
  text, or OCR for photos) and fills only the fields it is sure of.
- **Signals**: evidence finance sees about each expense: duplicates, an
  edited or AI-made file, figures that do not add up, an amount unusual for
  this person. **Nothing is rejected automatically.**

## The journeys

### 1 · A traveller books a flight
1. **Search** (`/book/flights`): from, to, dates, passengers, cabin. Results
   show each fare's verdict; fares the policy forbids (blocked airlines,
   disallowed fare types) are not shown at all.
2. **Choose a fare** (`/book/price/...`): the price is re-checked with the
   airline, and the fare rules load beside it.
3. **Passengers** (`/book/details/...`): names, documents, seats, meals, and
   a reason if the fare is out of policy. The verdict updates live.
4. Submitting creates the **booking**. Depending on the verdict and the
   company's chain, it is **approved** at once or **pending approval**.
5. Once approved: **Book** (the airline holds it, PNR) and **Ticket** (ticket
   numbers). The ticket page can be printed or shared by link with a QR code.

### 2 · An approver decides
`/approvals` shows what waits for them, with the flight, the fare compared to
cheaper options, the verdict and the reason. Approve passes it to the next
tier (or approves the booking); reject ends it. If the fare has risen in the
meantime, "Refresh fare" re-finds it; a rise that breaks policy goes back to
the traveller.

### 3 · The TMC sets up a client
`/tmc/clients` → a client → Corporate Settings, bands, people, policy groups,
approvals; `/tmc/configurations` holds the TMC-wide masters (policy, approval
templates, deal codes, markup, discounts, processing fees, forms of payment,
buckets, client groups, branches, cost centres, traveller profiles, users,
integrations, queues).

### 4 · A booking is cancelled and refunded
"Cancel booking" on the booking's page. Before the airline has it, it is
simply withdrawn; after, the airline is asked to cancel. Each cancelled
ticket appears in the TMC's **cancellation queue**, where the desk confirms
the deductions and processes the refund, which issues a credit note. The
traveller sees "Refunded ₹X on <date>".

### 5 · An employee claims expenses
`/expenses/new`: drop the receipt, check the fields the reader filled, add
what it was for. Several expenses become one **claim**, which goes through the
company's "Expense claims" chain (finance by default). Finance reviews it in
`/expense-review` with the bill beside what was typed, decides line by line,
and marks it paid back.
