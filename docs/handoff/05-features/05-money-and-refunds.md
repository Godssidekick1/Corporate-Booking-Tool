# 05·5 · Money: commercials, deal codes, payment, cancellation and refunds

**Files:** [app/lib/commercials/](../../../app/lib/commercials/),
[app/lib/deal-codes/](../../../app/lib/deal-codes/), [app/lib/fop/](../../../app/lib/fop/),
[app/lib/coverage/](../../../app/lib/coverage/), [app/lib/refunds/](../../../app/lib/refunds/),
[app/lib/clients/clientGates.ts](../../../app/lib/clients/clientGates.ts),
TMC screens under [app/tmc/configurations](../../../app/tmc/configurations/)
(markup, discounts, processing-fees, deal-codes, forms-of-payment,
cancellation-queues).
**Tables:** `commercial_rules`, `commercial_rule_assignments`, `deal_codes`,
`deal_code_assignments`, `deal_code_categories`, `forms_of_payment`,
`fop_assignments`, `fop_payment_types`, `fop_gds_entries`, `buckets`,
`bucket_clients`, `client_groups`, `commercial_coverage`, `deal_code_coverage`,
`coverage_state`, `refunds`, `refund_attachments`, `credit_note_counters`,
`price_quotes`, `bookings`.
**Tests:** [composeSellPrice.test.ts](../../../app/lib/commercials/composeSellPrice.test.ts),
[resolveCommercials.test.ts](../../../app/lib/commercials/resolveCommercials.test.ts),
[fareComponents.test.ts](../../../app/lib/commercials/fareComponents.test.ts),
[rbdSpec.test.ts](../../../app/lib/fop/rbdSpec.test.ts),
[compute.test.ts](../../../app/lib/refunds/compute.test.ts),
[penaltyFromRules.test.ts](../../../app/lib/refunds/penaltyFromRules.test.ts),
[tests/lib/bookingStamps.test.ts](../../../tests/lib/bookingStamps.test.ts),
routes `commercials`, `dealCodes`, `fop`, `coverage`, `refunds`, `cancellation`.

All money decisions follow one pattern, worth knowing before reading any of
them:

> A **pure resolver** (data in, decision out, no database, unit tested)
> decides; an impure **stamp** function loads the data, calls it, freezes the
> result on the booking, and **never throws** (a markup lookup failing must
> not fail a search: it falls back to the airline fare).

## How a rule reaches a client

Every master (commercial rules, deal codes, forms of payment) is assigned to
clients in one of three ways, and they rank in the same order everywhere:

1. **direct** to a client (most explicit),
2. through a **bucket** the client is in,
3. through the client's **client group** (weakest: membership is an
   organisational fact, not a commercial decision);

and for forms of payment, 4. the TMC's chosen **default**.

"A counsellor who has learned how one master decides precedence has learned
all of them" (resolveCommercials.ts).

Only the assignments that reach the client are loaded
(`fragments.ts` `reaching`), with partial indexes per target; this took
deal-code lookup at booking from 121 ms to 5 ms at 10,000 clients
([docs/scale-results.md](../../scale-results.md)).

## Commercials: markup, discount, processing fee

### Which rule applies ([resolveCommercials.ts](../../../app/lib/commercials/resolveCommercials.ts))
**One winner per kind** (you are not marked up twice). A rule matches on
category (domestic/international × BSP/LCC), airline, cabin, booking class
(RBD) and fare type, and must be live on the quote date. Between eligible
rules, the ladder:

1. how it reached the client (direct > bucket > group);
2. one airline beats all airlines;
3. a cabin beats any cabin;
4. a narrower set of booking classes beats a wider one;
5. one fare type beats all;
6. the most recently negotiated.

Two rules the ladder cannot separate are **reported as a tie**, never picked
silently ("the wrong answer here is a wrongly-billed booking"). Every rule
that did not apply carries its reason ("filed against classes Y, B, M; this
flight books into S"), logged by `/api/book/price`.

A rate is calculated on a **basis** ([calcOnByKind.ts](../../../app/lib/commercials/calcOnByKind.ts)):
base fare, YQ (fuel surcharge), YR (carrier fee), base+YQ, base+YQ+YR, total
fare, or other taxes. A client's Corporate Settings can switch a kind off
for that client, which is recorded differently from "no rule".

### The sell price ([composeSellPrice.ts](../../../app/lib/commercials/composeSellPrice.ts))
One ordered, **pure** pass:

| Step | Kind | Shown to the traveller? |
|---|---|---|
| 1 | **Discount** (reduces) | Yes, its own line |
| 2 | **Markup** (adds), calculated on the discounted amount | **Never**: folded into the fare |
| 3 | **Processing fee** × passengers × sectors | Yes, its own line |
| 4, 5 | Deal code, form of payment | Zero today (declared slots) |

```
Fare              18,738   ← airline 18,450 + markup 288, indistinguishable
Discount          −  760
Processing fee    + 1,500
Total             19,478
```

- **Why markup on the discounted amount:** the discount is the client's
  benefit, not TMC margin, so marking up the reduced figure is consistent.
- **Why markup is invisible:** it is folded into base *and* total, so the
  breakdown still adds up; the airline's own figures are deleted (not hidden)
  from every response, because anything sent is visible in devtools. TMC
  staff see the full statement ([deskView.ts](../../../app/lib/commercials/deskView.ts)).
- **Margin can be negative** and is reported that way. The deal code cannot
  be sent to the aggregator, so the airline does not fund a discount: it
  comes from the TMC's margin. Clamping at zero "hides a pricing mistake
  behind a plausible number".
- Tax maths warning ([fareComponents.ts](../../../app/lib/commercials/fareComponents.ts)):
  the provider's `OtherTax` and `FuelSurcharge` are siblings, so
  `base + otherTax` is not reliably the total; the tax lines are the authority.

Search shows a markup-only estimate; **price** runs the full pipeline (the
fee needs passenger and sector counts) and freezes it on the quote, then the
booking.

## Deal codes ([resolveDealCodes.ts](../../../app/lib/deal-codes/resolveDealCodes.ts))

Five types: `TC` tour code, `PF` private fare, `DC` deal code, `TR` tracking
code, `PC` promotion code (LCC categories allow only DC, TR, PC). They are not
alternatives: a private fare, a tour code and a tracking code can all apply
to one ticket, so it resolves **one winner per (airline, type)**. Ladder:
reach, then a deal filed against specific flights beats one for the whole
airline (tighter beats wider), then the most recent. Sales and travel windows
decide whether it is live.

**Today the aggregator API has no field for these codes**, so the winners
are stamped on the booking for the desk to enter manually. When the API
allows it, only the call site changes.

## Forms of payment ([resolveFop.ts](../../../app/lib/fop/resolveFop.ts))

**One winner.** The ladder, in order:
1. **whose money** first: the client's preference order over the four
   payment types (agency, corporate, BTA/CTA, BTA/CTA manual; default order
   corporate → agency → BTA/CTA → manual). "Whose money" is a commercial
   decision and outranks bookkeeping about how a card was assigned;
2. how it reached the client; 3. a branch-specific card over a TMC-wide one;
4. one airline over any; 5. narrower booking classes; 6. recency.

- Payer types the client switched off drop out first.
- A traveller's own card pays **only for that traveller**.
- **Fails closed on booking class:** every leg must be in the card's RBD set;
  a missing code cannot be shown to be, so it falls back. A card the airline
  rejects at the counter is worse than the default.
- The **default** is chosen, not inferred. (It used to be "any unassigned
  card", so adding the first assignment to a card silently removed it as
  everyone else's fallback.)

## Coverage reports

"Which deals and rules actually reach each client, and what each beat":
[coverage/](../../../app/lib/coverage/). Computed by the same resolvers as
booking, **stored** per TMC and searched and paged in SQL. A report is current
when it was built from the latest change counter (triggers on every source
table bump it) **and** for today (deals open and close by date with nothing
written). Otherwise the first reader rebuilds it inside a transaction under a
per-TMC lock. A coverage row keeps the five candidates its winner most nearly
beat and counts the rest (keeping every loser made the report 39 MB).
Result: page 1 went from 21.5 s to 16 ms at 10,000 clients.

## Corporate Settings gates ([clientGates.ts](../../../app/lib/clients/clientGates.ts))

The switches that actually stop something, read by the booking and ticket
routes, the rule engine and the payment resolver from one file, so a
switch's meaning cannot drift between them. They **fail open**: they are
commercial switches, not security boundaries, and a database blip must not
stop a company travelling. (`hold_auto_issue` and `sbt_ticketing` exist as
columns but are labelled reserved: there is nothing for them to gate yet.)

## Cancellation and refunds

Cancelling itself is in [Flight booking](03-flight-booking-and-amadeus.md) ("Cancelling").
What happens after, built 10 November 2026:

1. Each cancelled **ticket** (one per passenger) appears in **Configurations →
   Queues → Cancellation queues** (`/tmc/configurations/cancellation-queues`),
   first "awaiting the airline's confirmation" (the desk can **Mark
   cancelled**), then "refund pending", then settled. Filters: status, client,
   dates, airline, booker. Who may work it: TMC admins and counsellors with
   `process_refunds` ([access.ts](../../../app/lib/refunds/access.ts)).
2. The **refund panel** ([panel.ts](../../../app/lib/refunds/panel.ts),
   arithmetic in [compute.ts](../../../app/lib/refunds/compute.ts)), pure and
   unit tested:

| Section | What |
|---|---|
| A · Charged | The ticket's airline fare and taxes, seat fees, markup, fee, discount, total. Booking-level figures are shared out by each passenger's airline fare; the last ticket takes the rounding remainder, so tickets always add up to the booking |
| B · Deductions | The airline's charge and its tax, any penalty (prefilled from the fare rules: [penaltyFromRules.ts](../../../app/lib/refunds/penaltyFromRules.ts)), the TMC's cancellation fee and GST on it, and any markup or fee the client's rule does not refund. Every line is editable |
| C · GST split | CGST + SGST when the TMC branch and the client are in the same state; IGST across states |
| D · Result | Refund to the company (to the rupee, round-off shown), expected back from the airline, what the TMC keeps |

3. **The client's refund rule** (Corporate Settings → Refunds, or the queue's
   Refund rules tab): refund the markup or not, refund the processing fee or
   not, a TMC cancellation fee (₹ or %), the GST rate.
4. **Processing** issues a **credit note** number `CN/2026-27/00001`, per TMC
   and financial year, taken inside the transaction from
   `credit_note_counters`: never twice, no gaps, even when two are processed
   at the same moment. The lines are frozen; it is audited; the credit note
   prints. **Rejecting** needs a reason.
5. **Attachments** (PDF, JPG, PNG, ≤5 MB) are checked by their own bytes, not
   their name, and stored in the database
   ([attachments.ts](../../../app/lib/refunds/attachments.ts)).
6. The traveller and the company see "Refunded ₹X on <date>" with the credit
   note number, or the reason it was declined. **Never what the TMC keeps.**
7. Reports: TMC revenue shows refunded and kept on cancellations; corporate
   spend shows cancellation charges.

Still open (go-live checklist): the TMC finance team must confirm the GST
treatment in `compute.ts`; money actually returning to the payer happens
outside the app; invoice numbers at ticketing so a credit note can name its
invoice.

## Things that went wrong, and what they taught

- **The NaN comparator.** Ranking code once subtracted breadths;
  unrestricted reports `Infinity`, and `Infinity - Infinity` is `NaN`. A
  comparator returning `NaN` makes `Array.sort` arbitrary, so every
  tie-break after it never ran and two markups were separated by array order.
  Now compared, not subtracted (the comment is left in all three resolvers).
- **The missing fuel surcharge.** The price page showed base 12,358 + tax
  2,246 against a total of 15,702: the provider's `OtherTax` excludes the
  sibling `FuelSurcharge` (1,098). An unexplained gap in a breakdown "invites
  exactly one guess" (a hidden markup). Tax is now total − base, which
  reconciles by construction.
- **Commercial rules were invisible when they failed.** Hence the reason per
  rule and the readable log block at pricing.
- **Coverage took 21 s** at 10,000 clients; fixed by loading only what
  reaches a client, indexes per target, reusing resolver maps across
  clients, then storing the report.
