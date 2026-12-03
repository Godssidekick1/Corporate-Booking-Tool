# 05·3 · Flight booking and the Amadeus API

**Files:** [app/lib/amadeus/client.ts](../../../app/lib/amadeus/client.ts),
[app/api/book/](../../../app/api/book/), [app/lib/book/](../../../app/lib/book/),
[app/book/](../../../app/book/) (pages), [app/components/book/](../../../app/components/book/).
**Tables:** `bookings`, `price_quotes`, `search_fares`, `amadeus_session`,
`provider_credentials`, `trips`, `approvals`, `audit_log`.
**Tests:** [tests/routes/bookingFlow.test.ts](../../../tests/routes/bookingFlow.test.ts),
`bookingFlowFailures`, `roundTripSearch`, `roundTripPairs`, `refreshFare`,
`cancellation`, `airlineNoAnswer`, `providerErrors`, `passengerNames`,
`sameFlight`, `fareRules`, `selfBooking`, `bookOnBehalf`; recorded provider
responses in [tests/fixtures/amadeus](../../../tests/fixtures/amadeus).

## The provider

The flight API is **Amadeus's South Asia flight aggregator** (UAT for
testing). It is a JSON-over-HTTPS API with one `POST` per operation. Every
call goes through **one file**, [client.ts](../../../app/lib/amadeus/client.ts),
exported as `amadeus`:

| Method | Endpoint | Used by |
|---|---|---|
| (login) | `flight/Authenticate` | `getSessionId()`, when there is no live session |
| `searchFlights` | `Flight/Availability` | search |
| `pricing` | `Flight/Pricing` | price, refresh fare, booking (re-price) |
| `fareRule` | `Flight/FareRule` | fare rules |
| `seatMap` | `Flight/SeatMap` | the passengers page |
| `addPassenger` | `Flight/AddPassengerDetails` | add-passenger |
| `booking` | `Flight/Booking` | book (the airline holds it, PNR) |
| `ticket` | `Flight/Ticket` | ticket |
| `bookingStatus`, `getBookingDetails` | `Flight/GetBookingDetails` | finding out what happened after a timeout |
| `cancelBooking` | `Flight/CancelBooking` | cancel |

Credentials come from the `provider_credentials` row (set by a platform admin
in `/platform`; password encrypted with AES-256-GCM under
`PROVIDER_CREDENTIALS_KEY`, [secretBox.ts](../../../app/lib/crypto/secretBox.ts)),
or from the `AMADEUS_*` environment variables until that row exists
([credentials.ts](../../../app/lib/amadeus/credentials.ts)). They are held in
memory for a minute.

### What `client.ts` does around every call
1. **Session.** One provider `SessionID` is reused for about 25 minutes
   (sessions die at about 30). It is cached in memory and in the
   `amadeus_session` row, so a cold server does not log in again
   ([sessionStore.ts](../../../app/lib/amadeus/sessionStore.ts)). The memory
   copy exists because reading the row cost ~200 ms on every call to the
   remote database.
2. **Retry once on "session expired".** `withSession` detects an expired
   session in the response, logs in again and retries the call once.
3. **Time limits.** 20 s to log in, 30 s for GetBookingDetails, **90 s** for
   Booking, Ticket and CancelBooking, 60 s otherwise. A timeout becomes an
   `AmadeusError` with code `TIMEOUT`; unreachable becomes `NETWORK`.
4. **Key normalisation.** In August 2026 the provider switched its JSON from
   `PascalCase` to `lowerCamelCase`. Rather than rewrite every type and
   page, every response is turned back into PascalCase straight after
   parsing (`normalizeKeysToPascalCase`), with a list of acronyms
   (`pnr` → `PNR`, `ssrInfo` → `SSRInfo` …) because first-letter capitalising
   turns `pnr` into `Pnr`.
5. **One error type.** Anything the provider refuses becomes `AmadeusError`
   (message, code, category, request id). A failure with no reason given is
   put into words from what the response does say (`silentFailure`).
6. **Redaction.** Every request and response is logged with a request id,
   after `sanitizeAmadeusDiagnostic` has removed passwords, session ids and
   personal details.

"Accepted" statuses differ per endpoint: `Booking` succeeds with
`Status: "Hold"`, and `SeatMap` returns `Status: null` even when it works.

## The five steps

```mermaid
flowchart LR
  S["1 Search<br/>POST /api/book/search"] --> P["2 Price<br/>POST /api/book/price<br/>(+ /fare-rules)"]
  P --> A["3 Passengers<br/>POST /api/book/add-passenger<br/>creates the booking,<br/>policy, approval"]
  A -->|approved| B["4 Book<br/>POST /api/book/booking<br/>held, PNR"]
  A -->|pending_approval| AP["Approver decides<br/>PATCH /api/approvals/:id"]
  AP -->|approved| B
  B --> T["5 Ticket<br/>POST /api/book/ticket<br/>ticket numbers"]
```

Before step 3 nothing is saved except the price quote: search results and the
chosen fare live in the browser's `sessionStorage`
([flowStorage.ts](../../../app/lib/book/flowStorage.ts)), which dies with the
tab, on purpose (fares go stale). From step 3 on, the page carries only the
`bookingId`.

**Who is booking for whom** is decided in one place,
[bookingActor.ts](../../../app/lib/book/bookingActor.ts): yourself (if your
company self-books); a corporate admin for anyone at their client; a TMC
admin for anyone at the TMC's clients; a counsellor holding `book_on_behalf`
for their portfolio. A traveller you may not book for gets the same answer as
one who does not exist.

### 1 · Search ([search/route.ts](../../../app/api/book/search/route.ts))
- Rate limited (30 per minute per person: each is a paid provider call).
- **One-way**, **combined** (an international return: one result, one price
  for both directions, `RTF: true`) or **split**: a domestic return runs
  **three searches at once** (`Promise.allSettled`): onward one-ways, return
  one-ways, and the airlines' special paired return fares.
- **Overlapped work:** loading the client's commercial context (five
  queries) and the traveller's policy lists start *before* the provider call
  and are awaited after it, so their cost hides inside the provider's wait.
- The provider's flat segment list is grouped into journeys (by its `Flight`
  index, not `Leg`), stops, durations and baggage are worked out per
  direction (a baggage value of `"0"` is "not filed", not "no bags").
- **Markup is folded into each fare** (base and total together, so the
  breakdown still adds up) and the airline's own figures are removed from the
  response, since anything sent is visible in the browser's devtools.
- **Fares the policy forbids are removed** (blocked airlines, fare types
  outside the allowed list), and every remaining fare gets a verdict.
- What was shown is saved in `search_fares` for the lowest-logical-fare
  check later.
- New airline names are recorded **after** the response is sent (`after()`).

### 2 · Price ([price/route.ts](../../../app/api/book/price/route.ts))
- Re-prices the chosen fare with the airline; refuses a fare the policy
  forbids, judged on the airline's answer, not on what the browser sent.
- Runs the **full commercials pipeline** (discount, markup, fee: these need
  passenger and sector counts), and resolves deal codes and the form of
  payment ([Money](05-money-and-refunds.md)).
- **Saves a price quote** (`price_quotes`, upserted on key and reference). This
  is what takes price authority away from the browser: the browser never
  learns the airline's figure, so the server must be able to recover it.
  A quote is **held 30 minutes** ([quoteHold.ts](../../../app/lib/book/quoteHold.ts)).
- **Fare rules are started beside the price call but not awaited.** They take
  7 to 22 s; the page shows the price at once and asks
  `/api/book/fare-rules` for the rules, which joins the same in-flight call.
- Logs a readable block saying which commercial rules applied and, for
  each that did not, which two values disagreed. This is the only place a
  hidden markup can be confirmed.

### 3 · Passengers ([add-passenger/route.ts](../../../app/api/book/add-passenger/route.ts))
The booking row is **created here**. In order:
1. The company's controls ([controls](../../../app/api/book/controls/route.ts)):
   personal trips, guests, a reason required for out-of-policy, blocking red
   fares, the duplicate check.
2. The quote must exist, belong to the caller and be within its 30 minutes;
   otherwise the fare is priced again.
3. Passengers checked as the airline will
   ([passengerChecks.ts](../../../app/lib/book/passengerChecks.ts)): ages on
   the travel date, infants, passport for international, names of letters and
   spaces only (airlines refuse digits: a real booking failed on "ADMIN DEMO
   00003").
4. "Already on this flight?" is asked, never a hard block.
5. `AddPassengerDetails` with the provider.
6. The booking row (traveller in `employee_id`, booker in `booked_by`,
   frozen `traveler_snapshot`, the sell price and its components).
7. **Policy** ([checkBookingAgainstPolicy](../../../app/lib/rule-engine/checkBookingAgainstPolicy.ts))
   and **approval** (`startApprovalForBooking`): status becomes `approved` or
   `pending_approval` ([Policy and approvals](04-policy-and-approvals.md)).
   At a CBT-only client the desk books on guidance: amber/red need a reason
   code, no chain runs.

`/api/book/policy-preview` gives the same verdict live while the form is
filled. It is a preview only and never gates anything.

### 4 · Book ([booking/route.ts](../../../app/api/book/booking/route.ts))
- Allowed only when the booking is `approved` (server-side, whatever the
  page does).
- Calls `Booking`; success is status `held`.
- **No database transaction here, deliberately.** The writes are single-row
  updates separated by calls to the airline. Holding a transaction open
  across a 90-second third-party call would hold a row lock and a pool
  connection hostage to the airline's latency, and still could not roll back
  a booking that exists at the airline. Instead: mark failures, log loudly,
  give the traveller the airline's reference.
- **The airline did not answer** (timeout): the booking is marked
  `provider_unconfirmed`. The next attempt first asks `GetBookingDetails`
  what happened; it books again only if the airline says it failed, and
  refuses ("we still can't tell") rather than risk a second PNR.
- **Stale keys after a long approval.** A search's keys live ~25 minutes; an
  approval can take hours. If booking fails with a session-shaped error, the
  route re-prices with the stored keys; if *that* also fails the same way, the
  search itself is gone (`SEARCH_EXPIRED`, search again); otherwise it adds
  the passengers again under the fresh keys and books once more. It
  deliberately recovers only from session-shaped errors, so a real sold-out
  fare is never hidden behind a confusing re-price.
- **The fare rose after approval.** Past the company's threshold the booking
  goes back for approval with the new price: the approver signed off a price,
  not "whatever the airline asks now".

### 5 · Ticket ([ticket/route.ts](../../../app/api/book/ticket/route.ts))
- Issues the ticket; reads the PNR and **one ticket number per passenger**
  (an early version read only index 0 and lost every other passenger's
  ticket number).
- A failed ticket call does **not** mark the booking failed: the PNR from
  step 4 is real, and ticketing can be retried.
- Same "the airline never answered" handling as booking.
- The ticket page (`/book/ticket/[id]`) prints, and offers a share link
  (`/t/[token]`, public, rate limited) with a QR code.

## Booking statuses

`bookings.status` ∈ `priced`, `passenger_added`, `pending_approval`,
`approved`, `approval_misconfigured` (the chain named nobody), `rejected`,
`held`, `ticketed`, `cancelled`, `failed`; plus `cancel_requested` while the
airline confirms a cancellation. [trips/status.ts](../../../app/lib/trips/status.ts)
turns them into words for people.

## Round trips (domestic)

The traveller picks an onward and a return from the two columns (or one
special return fare). Two one-way choices become **two linked bookings** (a
round-trip pair, `20261111000000_round_trip_pairs`): one passenger form,
**one approval judged by the worse verdict**, one decision for both, booked
and ticketed together, withdrawn together.

## Refresh fare and re-approval

An approver can press **Refresh fare**
([refresh-fare](../../../app/api/approvals/[approvalId]/refresh-fare/route.ts)).
If the booking's keys are stale, [refindFare.ts](../../../app/lib/book/refindFare.ts)
runs a new search for the same route and date, finds the same flight (every
segment's carrier and number), the same fare (brand, else fare basis, else
the first fare in the same booking class), and prices it. The new price
becomes the booking's, with commercials and policy recomputed. "The fare or
the flight is no longer sold" is an answer, not an error. The approver
always decides on the refreshed price.

## Cancelling ([cancellation.ts](../../../app/lib/book/cancellation.ts), [cancel route](../../../app/api/book/[bookingId]/cancel/route.ts))

| Booking is | What happens |
|---|---|
| pending approval, approved, priced, passenger added | **Withdrawn here.** No provider call; open approval steps close as "withdrawn" |
| held or ticketed | `CancelBooking` with the booking's reference; the answer is recorded. Each cancelled ticket enters the TMC's refund queue ([Money](05-money-and-refunds.md#cancellation-and-refunds)) |
| already cancelled, failed, rejected | Refused |

Anyone who may act on the booking may cancel; no approval (cancelling never
costs the company more). A double click gets "already in progress", never a
second provider call. Travellers see the airline's charges and "refund being
processed", never the airline's refund figure (set against the price paid, it
would reveal the markup).

## When the provider says no

[providerErrors.ts](../../../app/lib/book/providerErrors.ts): the traveller
sees a plain sentence for that step and a short **reference** (the first
eight characters of the request id). They never see the provider's name,
endpoint, error text or payload. The server log has everything under the full
request id; TMC staff also get the provider's message in the response.
To investigate a traveller's "it failed at 14:32", search the server log for
their reference.

## Known open questions (with the provider)

[docs/provider-questions.md](../../provider-questions.md): which special meals
a flight accepts; paid meals and baggage on low-cost carriers; what
`SSRDetails` means after booking; the airline's duplicate-booking rules; the
full list of `BookingStatus` values. Each says what the app does meanwhile.
Search's cabin value (`PreferredClass`) for non-economy is marked
"unverified against UAT" in the code.

## How fast is search?

Most of a search's time is the provider. The code already overlaps the
database work with the provider call and runs the three domestic return
searches in parallel. Ideas still open (not done): one shared login when
several requests find the session expired at once; saving `search_fares`
after the response; timing logs per stage to measure before changing
anything. See [10 · Roadmap](../10-known-issues-and-roadmap.md).
