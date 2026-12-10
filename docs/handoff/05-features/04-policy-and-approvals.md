# 05·4 · Policy and approvals

**Files:** [app/lib/rule-engine/](../../../app/lib/rule-engine/),
[app/lib/policy/](../../../app/lib/policy/),
[app/lib/approval-engine/](../../../app/lib/approval-engine/),
[app/api/approvals/](../../../app/api/approvals/),
[app/(corporate)/approvals](../../../app/%28corporate%29/approvals/),
[app/tmc/configurations/policy](../../../app/tmc/configurations/policy/),
[app/tmc/configurations/approvals](../../../app/tmc/configurations/approvals/),
repositories [policy.ts](../../../app/lib/repositories/policy.ts) and [approvals.ts](../../../app/lib/repositories/approvals.ts).
**Tables:** `policy_groups`, `policy_group_band_ranks`, `client_policy_groups`,
`policy_rules`, `bands`, `approval_chain_templates`, `approval_tier_approvers`,
`employee_approval_templates`, `band_approval_templates`,
`client_default_approval_templates`, `approvals`, `clients` (switches).
**Tests:** [lowestLogicalFare.test.ts](../../../app/lib/policy/lowestLogicalFare.test.ts),
[classifyTrip.test.ts](../../../app/lib/rule-engine/classifyTrip.test.ts),
[resolveApprovalTier.test.ts](../../../app/lib/approval-engine/resolveApprovalTier.test.ts),
[resolveApproverForTier.test.ts](../../../app/lib/approval-engine/resolveApproverForTier.test.ts),
[escalationTimer.test.ts](../../../app/lib/approval-engine/escalationTimer.test.ts),
[tests/lib/policyChecks.test.ts](../../../tests/lib/policyChecks.test.ts),
[tests/lib/approverCandidates.test.ts](../../../tests/lib/approverCandidates.test.ts),
routes `policy`, `policyAgrees`, `policyLists`, `bookingControls`, `approvals`,
`tripApproval`, `escalation`.

Two engines, deliberately separate:
- the **rule engine** says how a fare compares to the policy (a verdict);
- the **approval engine** decides who, if anyone, must agree.

The rule engine **never blocks** by itself. Blocking is a company switch.

## Part 1 · The rule engine: from a person to a verdict

### Which policy applies

[resolveEffectivePolicy.ts](../../../app/lib/rule-engine/resolveEffectivePolicy.ts):

```
employee ─ band_code ─▶ that client's band row ─▶ rank (1, 2, 3 …)
        ─▶ the client's linked policy groups ─▶ the ONE group covering that rank
        ─▶ that group's latest rule set
```

- A **policy group** is a reusable template at the TMC, covering an explicit
  **set** of ranks (`policy_group_band_ranks`, e.g. {1, 4, 7}), linked to
  clients many-to-many. The same group can be shared live by many clients.
- **Rules belong to the group**, not to a rank in it. (They used to be keyed
  by rank too, letting one group hold three sets of limits that disagreed. A
  group whose ranks need different limits is a different group.)
- Rank is positional: "L3", "A3" or "C" are all just rank 3 to the rules.
- **Exactly one group** may cover a rank at a client: constraint triggers on
  `client_policy_groups` and `policy_group_band_ranks` refuse overlaps. If two
  match anyway, that is its own "blocked" reason, never a silent pick.
- **No policy configured** is a system gap: `checkBookingAgainstPolicy`
  returns `ok: false` (the booking shows as not evaluated). Once a policy
  exists it never blocks.
- Rule sets are **versioned**; rows and version are read in one query, so a
  rule retired mid-read cannot make a booking "unevaluated".

### What a policy can say

[fields.ts](../../../app/lib/policy/fields.ts) is the single vocabulary
shared by the TMC editor and the company's read-only view (they had two
copies once, which drifted: `cabin_class_short` vs `cabin_class_short_haul`).

| Group | Keys |
|---|---|
| Fare | `max_fare_domestic`, `max_fare_intl`, `fare_grace` + `fare_grace_unit` (% or ₹), `lowest_fare_window_minutes`, `max_seat_selection_fee` |
| Flight | `cabin_class_short_haul` (≤8 h), `cabin_class_long_haul`, `carrier_tier`, `max_stops`, `max_journey_hours`, `max_layover_hours`, `advance_booking_days`, `red_eye_restricted` |
| Fare conditions | `refundable_fare_required`, `max_cancel_penalty`, `baggage_extra_bags` |
| Who and what | `within_policy_approval`, `personal_trips_allowed`, `guest_bookings_allowed` |
| Lists | `blocked_airlines`, `preferred_airlines`, `allowed_fare_types` |
| Hotel, car, general | `max_rate_major_city`, `max_rate_other_city`, `max_hotel_stars`, `breakfast_included`, `max_car_rate_per_day`, `sponsored_transport_allowed`, `per_diem_allowance`, `max_trip_duration` (hotels and cars are not bookable yet; `per_diem` is not evaluated) |
| Expenses | `expense_grace`(+unit), `expense_receipt_above`, `expense_alcohol`, and per category `expense_<code>_item` / `_month` (`_day` was removed on 8 Dec 2026) |

### Limits that cannot be saved

[checkLimits.ts](../../../app/lib/policy/checkLimits.ts), since 8 December
2026, after a TMC saved Expenses › Other as ₹10,000 per expense, ₹0 per day
and ₹200 per month. It refuses: limits that must rise but don't (per expense
above per month: `LIMIT_ORDER` in fields.ts), ₹0 beside a non-zero limit
(₹0 means "nothing in this category", fine for a band only if all are 0),
negatives, fractions in whole-number fields, a % grace over 100, and a
choice that doesn't exist. The editor outlines the fields, explains in the
section and holds Save; the save route (`/api/tmc/policy-rules`) refuses the
same, since the browser is not the only way in. Only pairs that are
impossible go in `LIMIT_ORDER`, not ones that are merely unusual.

### Judging a fare

[evaluateBooking.ts](../../../app/lib/rule-engine/evaluateBooking.ts) is
**pure**: the rules and a description of the booking in, a verdict and its
breaches out. [buildPolicyInputs.ts](../../../app/lib/rule-engine/buildPolicyInputs.ts)
builds that description from a priced fare (cabin rank, stops, hours,
layovers, days ahead, cancel penalty, flights covered, what the search
showed).

| Outcome (stored as) | Means | Then |
|---|---|---|
| **Within policy** (`green`) | Every cap and rule met | Approved automatically, or sent, as the company chooses (`within_policy_approval`) |
| **Needs approval** (`amber`) | Over a fare cap but within the group's **grace**; or a cheaper fare left within the **lowest-fare window** | Always sent for approval; never blocked |
| **Out of policy** (`red`) | Beyond grace, or any other rule broken | Sent for approval, or refused where the company blocks out-of-policy fares |

Details worth knowing:
- **Only fare caps have grace.** One cabin above entitlement is a broken rule,
  not "somewhat over".
- A **fare cap is per flight**: a round trip priced together is judged
  against twice the cap.
- Grace is rounded to the paisa, so 10% over ₹50,000 is exactly ₹55,000.
- `max_stops` of 3 means "any". A stop over a limit of 0 is red (the old
  "connecting flights not allowed").
- **Lowest logical fare** ([lowestLogicalFare.ts](../../../app/lib/policy/lowestLogicalFare.ts)):
  a fare that costs more than another the traveller was shown, same route,
  leaving within N minutes. Both prices come from the same search response,
  so they compare on one basis. For a round trip the cheaper one counts only
  if its return also leaves within the window.
- **Domestic or international** ([classifyTrip.ts](../../../app/lib/rule-engine/classifyTrip.ts))
  comes from the airport codes, because the provider's airport objects carry
  no country. The list is every Indian IATA airport (generated from
  OurAirports). An unknown code counts as international: the safe direction
  (asking for a passport that is not needed). It used to be a hand-made list
  of ~30 airports, and Coimbatore or Rajkot made a domestic trip
  "international": passports demanded, the wrong fare cap, the wrong deals.

### Forbidden is not "out of policy"

Blocked airlines and fare types outside the allowed list are **not shown**:
removed from search results on the server, and refused by price and
add-passenger for a fare that arrives another way (a stale tab, a request
built by hand) ([searchFilter.ts](../../../app/lib/policy/searchFilter.ts)).
Preferred airlines are only **marked**, never favoured in price or order.

### Where verdicts are computed
- every **search result** ([searchVerdicts.ts](../../../app/lib/policy/searchVerdicts.ts));
- live on the passengers page ([policy-preview](../../../app/api/book/policy-preview/route.ts));
- **authoritatively in add-passenger**, stored on the booking with its
  breaches;
- again whenever a fare is re-priced (refresh fare, booking after approval).

The TMC can try a fare against any policy without booking at
`/tmc/configurations/rule-engine-test` ([rule-engine/test](../../../app/api/rule-engine/test/route.ts)).

## Part 2 · The approval engine: from a verdict to people

[resolveApprovalTier.ts](../../../app/lib/approval-engine/resolveApprovalTier.ts)
("Approval Engine v3").

### Structure vs identity
- An **approval template** (`approval_chain_templates`) is the *structure*:
  ordered **tiers**, each with an **approver type** and a **minimum
  verdict** that triggers it, plus a **mode** (`sequential` or `parallel`)
  and **quorum** (`any` or `all`).
- **Who** fills a tier comes from the client's bindings
  (`approval_tier_approvers`) and the traveller's own `manager_id`, not from
  the template. Two people at the same rank usually have different managers.

### Which chain applies: a three-rung ladder
For (employee, category): the **employee's** own assignment, else their
**band's**, else the **client default**. Most specific wins, so a new hire is
routed from day one by band or default.

**Categories** ([categories.ts](../../../app/lib/approval-engine/categories.ts)):
`air` (all flights), `hotel`, `misc`, `trip` (the whole trip's sign-off), and
`expense` (claims). Air and hotel were split because companies routinely want
flights approved and hotels not.

### Who approves a tier
| Approver type | Resolves to |
|---|---|
| `manager` | The traveller's `manager_id` |
| `any_manager_at` | Any active manager or admin at or above a band rank: the **lowest qualifying rank** (closest in seniority), ties broken by longest-serving then id (a total order, so the choice is stable) |
| `finance_role`, `admin` | The longest-serving active holder of that role at the client |
| `specific_user` | A named person |
| `self` | Logged as approved, never blocks |
| `unbound` | The client never said who fills this step |

Three outcomes, not two. "Nobody" splits into:
- **a legitimate absence**: the person at the top has no manager. Recorded
  as approved with a reason, never blocking (otherwise a company's owner
  could never have a clean setup);
- **a configuration gap**: `unbound`, or no finance user exists. Recorded
  as `approval_misconfigured` so it is visible, never a booking held with no
  approval row that nobody can see (that bug existed once).

The rule "pick" is a **pure function** (`pickApprover`), tested directly;
`resolveApproverForTier` only fetches the facts it needs.

### Running a chain
- **Which tiers fire:** those whose minimum verdict the booking meets. Anything
  *sent* for approval reaches at least the first tier, so a chain whose only
  step is "out of policy only" cannot wave through a within-grace fare
  unseen (`stepsFor`). Unknown `min_verdict` values count as `red`: the
  strict direction.
- **Sequential:** raise the first, then the next as each approves.
- **Parallel:** raise every triggered tier at once at the same tier number;
  `any` clears on the first approval, `all` on the last.
- **Decisions** ([PATCH /api/approvals/[id]](../../../app/api/approvals/[approvalId]/route.ts)):
  only the assigned approver (never an id sent by the browser). **Reject at
  any tier ends it**; approve calls `advanceApprovalChain`, which raises the
  next tier or marks the booking `approved`.
- `startApprovalForBooking`, `startApprovalForTrip`, `startApprovalForClaim`
  are the three entry points. An `approvals` row points at a booking, a trip
  or a claim.

### Company switches that change routing (Corporate Settings)
| Switch | Effect |
|---|---|
| Approval per product on/off | Flights reviewed, hotels not, etc. Keeps the chain intact while off |
| `within_policy_approval` | Green bookings auto-approved, or sent. Falls back to the traveller's policy group when the company does not say |
| Block out-of-policy fares | Red is refused instead of sent |
| Reason required for out-of-policy | From everyone, before the airline is called |
| `fare_rise_reapproval` (% or ₹) | A re-priced fare that rose more than this goes back for approval |
| `approval_escalation_hours` (1 to 720) | A step waiting this long passes to the approver's manager, once |
| Trip sign-off on/off | Whether finished trips need sign-off |
| Expense claim approval | `every_claim`, `flagged_only`, `not_required` |

### Escalation
[escalate.ts](../../../app/lib/approval-engine/escalate.ts): an approval past
its `escalates_at` passes to the approver's own manager: a new pending row
(recording `escalated_from`), the old row becomes `escalated` and can no
longer be decided. Once per step. An approver with no active manager keeps
the step, and its `escalates_at` is cleared so the sweep stops retrying.
**Nothing is ever approved without a person.** The sweep runs on the
server's own timer (see [03 · Architecture](../03-architecture.md#the-background-job)).

### No chain at all
A booking whose employee has no chain for the category **proceeds
unapproved** (fail-open, documented). It matters less since chains are
inherited from bands. A **claim** is the exception: if claim approval is on
but no chain exists, the claim waits, visible to finance, rather than being
paid out unseen.

## What the approver sees

`/approvals`: the flight in full, the verdict and breaches in words
([breachText.ts](../../../app/lib/policy/breachText.ts)), how the fare
compares (cheaper on the same flight, cheapest that day, the options the
traveller passed over, which can be suggested in the note), the traveller's
reason, Refresh fare, and quick notes. Never the airline's figure: the
approver is an ordinary employee.

"Suggest this" on a cheaper option writes the suggestion into the note,
scrolls the note box into view and focuses it, and the card says so ("Cheaper
fare suggested in your note to …: approve or reject to send it") until the
decision is made or the text is edited away. After a Refresh fare or a
decision the list reloads quietly: no spinner, the scroll stays where it was,
and the card updates in place.

**Finding one among many** (since 9 December 2026, after a demo manager had
216 waiting and couldn't find one person). The pending list is searched,
filtered and sorted in SQL, across every page
([approvals.ts](../../../app/lib/repositories/approvals.ts) `pendingFor`,
the URL read by [queueFilter.ts](../../../app/lib/approval-engine/queueFilter.ts)):
- **search** by traveller name or email, PNR, trip name, or an airport code
  or city (each word must match one of them);
- **filters**: out of policy, needs approval, within policy, leaving within
  48 hours, trip sign-offs, flight has left. Each chip shows its count
  (`pendingFacets`);
- **sort**: waiting longest (default), newest requests first, or departing
  soonest (flights still to come first; those that have left go after them).

Departure times are compared as local wall-clock strings, the way
itineraries store them, with "now" written in India's time.

**Several at once** (`POST /api/approvals/bulk`, at most 50). Each request is
decided exactly as one click would: the decision logic lives in
[decideApproval.ts](../../../app/lib/approval-engine/decideApproval.ts), shared
by the single PATCH and the bulk route, each request in its own transaction.
[bulkDecision.ts](../../../app/lib/approval-engine/bulkDecision.ts) sets the
limits, the same on the page and the server:
- **approve**: within policy or needs approval only. Never out of policy
  (look at those one by one), never a flight that has already left.
- **reject**: anything, with a note the travellers read.

The answer lists what happened to each, since some may have been decided
elsewhere meanwhile.

**What the traveller sees after approval.** The confirm page used to repeat
the booking-time verdict ("Out of policy") after the request was approved.
Now an approved request reads "Approved by <name>", with the approver's note,
and below it the booking-time verdict and its reasons as the record of why it
went for approval.

## Things that went wrong, and what they taught

- **A `manager` role disagreed with the reporting line.** Someone with the
  role and no team was offered as an approver; someone with a team but no
  role was not. Removed: `manager_id` decides alone.
- **Approval amounts** ("auto-approve under", "finance over") sat in the
  flight policy. They were a spend question, removed on 20 Oct and later
  served by expense management's own limits.
- **Approvals could wait forever**: `escalates_at` existed and nothing set
  or read it, until escalation was built (Oct 20), and later moved onto the
  server's own timer (Nov 2) because the Vercel test host had no long-lived
  process.
- **A fare re-priced after approval was booked at any price.** Fixed with
  `fare_rise_reapproval`: the approver signed off a price.
