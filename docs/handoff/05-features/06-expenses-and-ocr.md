# 05·6 · Expenses and the receipt reader (OCR)

Built 27 November to 2 December 2026, the newest part of the product.

**Files:** [app/lib/expenses/](../../../app/lib/expenses/),
[app/api/expenses/](../../../app/api/expenses/), [app/api/expense-review/](../../../app/api/expense-review/),
pages [app/(corporate)/expenses](../../../app/%28corporate%29/expenses/) and
[app/(corporate)/expense-review](../../../app/%28corporate%29/expense-review/),
[app/components/expenses/](../../../app/components/expenses/),
[scripts/copy-ocr-assets.mjs](../../../scripts/copy-ocr-assets.mjs),
migration [20261127000000_expenses.sql](../../../db/migrations/20261127000000_expenses.sql),
repository [expenses.ts](../../../app/lib/repositories/expenses.ts).
**Tables:** `expense_receipts`, `expense_items`, `expense_claims`,
`expense_claim_counters`, `client_expense_categories`, `approvals.claim_id`,
`clients.expense_*`.
**Tests:** [receiptParser.test.ts](../../../app/lib/expenses/receiptParser.test.ts),
[receiptChecks.test.ts](../../../app/lib/expenses/receiptChecks.test.ts),
[receiptQuality.test.ts](../../../app/lib/expenses/receiptQuality.test.ts),
[fileEvidence.test.ts](../../../app/lib/expenses/fileEvidence.test.ts),
[riskSignals.test.ts](../../../app/lib/expenses/riskSignals.test.ts),
[expensePolicy.test.ts](../../../app/lib/expenses/expensePolicy.test.ts),
[money.test.ts](../../../app/lib/expenses/money.test.ts),
[itemInput.test.ts](../../../app/lib/expenses/itemInput.test.ts);
routes `expenses`, `expenseReview`, `expenseSettings`. The `app/lib/expenses`
tests need no database: `npx vitest run app/lib/expenses` (with the database
variables blanked, see [06](../06-testing.md)).

## The flow

```mermaid
flowchart TD
  U["Employee drops a receipt<br/>/expenses/new"] --> R["Read in the BROWSER<br/>readReceipt.ts"]
  R --> F["Fill only confident fields<br/>marked 'read'"]
  U --> UP["Upload bytes<br/>POST /api/expenses/receipts"]
  UP --> SV["Server re-inspects the bytes<br/>type, SHA-256, image hash, evidence"]
  F --> SAVE["Save expense<br/>POST /api/expenses"]
  SAVE --> AS["Server assessment<br/>policy, figures, duplicates, authenticity"]
  AS --> CL["Submit several as a claim<br/>EXP/2026-27/00042"]
  CL --> AP["'Expense claims' approval chain<br/>(finance by default)"]
  AP --> RV["Finance reviews line by line<br/>/expense-review/[id]"]
  RV --> PB["Mark paid back, CSV for payroll"]
```

**Who:** any active employee of a company with expenses switched on adds
their own expenses and claims. Reviewing is for the expense chain's
approvers; paying back for finance and admins. TMC staff configure, never
claim ([access.ts](../../../app/lib/expenses/access.ts)).

**Categories** ([categories.ts](../../../app/lib/expenses/categories.ts)):
local conveyance, meals, client entertainment, parking & tolls, fuel,
internet & phone, courier & postage, office supplies, other. Their codes
are fixed (policy limits key on them); a client may add its own (`own_…`) and
GL codes. A category is **suggested** from keywords on the merchant and
receipt text ("zomato" → meals, "parking" → parking), and later from what
finance approved for that merchant before.

## The receipt reader: everything on the employee's computer

[readReceipt.ts](../../../app/lib/expenses/readReceipt.ts) (browser only):

```
file  ─┬─ PDF with a text layer ──▶ pdf.js text, positioned into lines (exact)
       │
       ├─ scanned PDF ───────────▶ render page 1 to a canvas ─┐
       │                                                      ▼
       └─ JPG / PNG ─────────────▶ canvas (≤ 2,000 px long side)
                                         │
                                         ├─▶ quality gate (edges, sharpness, light, size)
                                         ├─▶ perceptual hash (dHash)
                                         └─▶ Tesseract OCR (English, LSTM), lines + confidences
                                               └─ mean confidence < 60? try 90°, 180°, 270°;
                                                  keep a turn only if > 10 points better
         lines ──▶ parseReceipt() ──▶ fields with confidences ──▶ the form fills ≥ 0.8
```

- **Why in the browser:** the image is never sent anywhere to be read (no
  cloud OCR, no cost per receipt, works on an intranet).
- **The engine is served from our own server.**
  [copy-ocr-assets.mjs](../../../scripts/copy-ocr-assets.mjs) copies
  Tesseract's worker and WebAssembly core, the English language data and the
  pdf.js worker into `public/ocr/` before every `dev` and `build`. A CDN may be
  unreachable on a company network. `public/ocr` is git-ignored; the packages
  are pinned in `package.json`.
- One OCR worker per page, loaded on first use (a couple of seconds the first
  time only).
- Up to 5 PDF pages; files up to 5 MB; JPG, PNG, PDF only.
- The quality gate judges the **original** resolution, not the resized copy.

### The quality gate ([receiptQuality.ts](../../../app/lib/expenses/receiptQuality.ts))
The four upload guidelines, measured: **edges** (a darker margin on all four
sides, so the whole receipt is in frame), **sharpness** (variance of the
Laplacian, at least 100), **light** (too dark, or a glare patch), **size**
(shorter side at least 800 px). It never blocks: a failing receipt can be
saved, marked incomplete for finance. Thresholds are deliberately forgiving
and the result is stored with each receipt for tuning on real uploads.

### The parser ([receiptParser.ts](../../../app/lib/expenses/receiptParser.ts)): "a wrong value is never filled in silently"

Pure: lines of text in, fields out. Each field (merchant, date, total,
currency, GSTIN, invoice number, taxable value, CGST, SGST, IGST, cess) has a
**confidence from 0 to 1**, and the form fills only those at **0.8 or more**,
marked "read" for the employee to check. Confidence comes from three
sources:

1. **How sure OCR was about the line** (a PDF text layer counts as certain;
   below 60 the characters are doubtful).
2. **How clearly the line is labelled.** "Grand total" (1.0) beats "Total
   amount" (0.95) beats a bare "Total" (0.8) beats "Net" (0.65). Lines that
   are *not* totals are excluded first: subtotal, total tax, change,
   balance, round-off, "you saved". For dates: "Invoice date", "Bill date",
   "Order time", "Ordered on" score 1; an unlabelled date 0.75; due, travel,
   delivery or validity dates 0.3; "w.e.f." dates in terms and conditions
   are ignored.
3. **Independent cross-checks** ([receiptChecks.ts](../../../app/lib/expenses/receiptChecks.ts)),
   which lift a confirmed field and cap a contradicted one below the
   threshold:
   - `arithmetic`: taxable + taxes (+ round-off) = total;
   - `amount_in_words`: "Rupees One Thousand Two Hundred..." matches the total;
   - `gstin_checksum`: the GSTIN's check digit; `gstin_state`: its state code
     matches the state printed on the bill;
   - `gst_rate`, `gst_split`, `cgst_sgst_equal`: a real GST rate, CGST+SGST
     vs IGST, and CGST = SGST;
   - `date_future`, `date_too_old` (the company's age limit).

More rules worth knowing:
- **OCR look-alikes are corrected** (`1,2B4.0O` → `1,284.00`, a GSTIN's
  `O`/`0` by position) but a corrected figure scores 0.75: below the
  threshold unless a cross-check confirms it.
- **Dates** are read day-first (Indian bills); a month-first reading is
  trusted less; a printed weekday that disagrees halves the trust; a future
  date is never filled; two equally strong dates that disagree leave it blank
  ("The bill shows different dates").
- **Merchant**: a known GSTIN's name from finance's history, else a brand list
  (Uber, Zomato, IndiGo, IRCTC, Indian Oil …), else "sold by / paid to …",
  else the first name-like line near the top, else a website domain.
- **The buyer's GSTIN** (bill-to, the company's own) is never taken as the
  seller's.
- **Kind of document**: a bill, a UPI payment proof, or a card slip, which
  changes which amounts count.
- **Unreadable** (most OCR lines below 55, or fewer than three words): every
  field is capped at 0.5, so nothing fills.
- All amounts are integer **paise** ([money.ts](../../../app/lib/expenses/money.ts)):
  `1222.86 + 30.57 + 30.57` must equal `1284.00` exactly.

### What a file says about itself ([fileEvidence.ts](../../../app/lib/expenses/fileEvidence.ts))
JPEG EXIF (camera, the software that last saved it, when taken), PNG
"Software" text (editors write it; phones save screenshots as PNG), PDF
producer/creator, created vs modified dates and how many times it was saved
(each incremental save appends another `%%EOF`), and **C2PA content
credentials**: AI image tools embed a manifest saying "trained algorithmic
media". Absence proves nothing; presence is strong. Malformed data yields
"unknown", never a crash.

## On the server: never trust the browser

- **Upload** ([inspectUpload.ts](../../../app/lib/expenses/inspectUpload.ts)):
  the real type from the file's signature (not its name or the browser's
  label), SHA-256, the same 9×8 perceptual hash computed with `sharp`, and the
  file evidence. Stored in the database with the quality result.
- **Save** ([saveItem.ts](../../../app/lib/expenses/saveItem.ts),
  [assess.ts](../../../app/lib/expenses/assess.ts)): the references are
  checked (a category the company uses, the employee's own trip, the
  company's cost centre, a receipt they uploaded that no other expense holds),
  the figures are re-checked with the same `receiptChecks`, the policy is the
  employee's own group's, and the duplicate checks look across everyone at the
  client. The result is stored on the line.

### Policy ([expensePolicy.ts](../../../app/lib/expenses/expensePolicy.ts))
Limits are rules in the band's **policy group** (per category: per expense
and per month; a grace; a "receipt needed above" amount; whether alcohol is
paid back). There is no per-day limit since 8 December 2026: a monthly limit
is what a future credit-limit ledger will track, and a daily one only
competed with it. Older per-day rules are ignored and drop out on the
group's next save. Bills split to stay under the per-expense limit are
caught by the `split_bill` signal below. A group's limits are checked
before they can be saved ([05·4](04-policy-and-approvals.md#limits-that-cannot-be-saved)). Same labels as
flights: within policy, needs approval (over a limit within grace), out of
policy (beyond grace, no receipt above the limit, or older than allowed).
Never a block; the claim takes its worst line.

### Signals ([riskSignals.ts](../../../app/lib/expenses/riskSignals.ts)): evidence, never a verdict

"No image check can prove a receipt is genuine: an AI-made bill can have
correct arithmetic and a real GSTIN." So it gathers evidence, strongest first:

| Layer | Signals |
|---|---|
| **Duplicates** (hard facts) | same file (SHA-256); the same bill photographed again (perceptual hash); same GSTIN + invoice number; same merchant, date and amount (yours: bad; a colleague's: "a shared bill claimed twice?"); several bills from one place on one day, each under the cap |
| **The file's history** | made by AI (C2PA); last saved by an editor; PDF changed after creation; no camera data (info only: WhatsApp strips it); photo taken before the bill's date |
| **The figures** | a GSTIN that fails its check digit or names another state; totals that do not add up |
| **Trip context** | dated outside the trip; a bill from a state the trip did not go to; timed after the traveller's flight had left that state (needs the bill's time, which the reader does not extract yet) |
| **Behaviour** | N times this person's usual amount in the category; several no-receipt expenses just under the receipt limit; invoice numbers from one seller running in sequence across weeks ("one bill pad") |

**Where the trip checks get their data**
([tripContext.ts](../../../app/lib/expenses/tripContext.ts), wired on
9 December 2026; before that they were written and tested but never given a
trip): when an expense is on a trip, the trip's own bookings give its dates
(first departure to the arrival home; a trip that doesn't fly home has an
open end, so the stay after a one-way flight is not "outside the trip"), its
flights, and the states it touched (an Indian airport's state is in
`airports.terms_search`). "N times the usual" uses the median of the
person's approved expenses in the category (at least 5). The signals are
worked out when the expense is saved, so a booking changed later shows up on
the expense's next save.

A perceptual hash (dHash): shrink to 9×8 grey cells, one bit per cell for
"brighter than its right neighbour". Two photos of the same bill differ by a
few of the 64 bits; different bills by about half
([imageHash.ts](../../../app/lib/expenses/imageHash.ts)). SHA-256 alone
misses a re-photographed, cropped or re-saved duplicate, which is how
duplicates are usually made.

### Alcohol on a bill ([alcohol.ts](../../../app/lib/expenses/alcohol.ts))

Added 8 December 2026. The band's policy says whether alcohol is paid back:
**reimbursable** (the default, so nothing changes until the TMC sets it),
**only for client entertainment**, or **never** (`expense_alcohol`). When it
isn't, the alcohol comes out of the claim with its tax.

- **The bill's items.** `readBill` reads the item lines (between the column
  header and the first total) and the figures below them: subtotal, service
  charge, discount, GST, VAT, round-off, total. It checks the items add up.
- **Two kinds of evidence.** *The words*: drink names, Indian brands (also
  with one letter misread), bar abbreviations ("KF", "OM"), drinks measures
  ("60 ml", "large peg"), the bar section or a BOT number; words such as
  "virgin", "mocktail", "beer-battered", "rumali roti" cancel a match.
  *The tax*: in India alcohol is outside GST and carries state VAT, so a VAT
  line is alcohol's own tax. The amount it was charged on (VAT ÷ rate) is
  matched to the one set of items that adds up to it.
- **Certain or likely.** Both kinds agree: the lines come out, shown crossed
  out with the reason. One only (or the figures couldn't be checked): the
  employee is asked "Is it alcohol?". VAT with no item recognisable: the
  VAT-taxed amount itself is put to them.
- **What comes out**: the alcohol, less its share of the discount, plus its
  share of the service charge and its VAT. GST stays (alcohol carries none).
- **Appeals.** "This isn't alcohol" keeps a line in, with a note the
  approver reads.
- **Never trust the browser.** The reading sends the bill's lines; on save
  the server runs the same `findAlcohol` on them and stores what it found in
  `expense_items.alcohol`. Flags: alcohol still in the amount (red), an
  appeal or an unanswered line (amber). The approver always sees the image.

Tested on synthetic bills (23 cases in `alcohol.test.ts`), **not yet measured
on real bills**: try 20 to 30 before relying on automatic removal.

**Who sees what** ([views.ts](../../../app/lib/expenses/views.ts)): the
employee sees policy flags and duplicate warnings (so an honest mistake is
fixed before submitting). **Authenticity signals are finance's only**: showing
them to the claimant "would only teach how to get past them".

## Claims, review and payback

- **One claim, one trip** (since 9 December 2026). An expense belongs to a
  trip or to none, as a flight can be booked without a trip. The Expenses
  page groups unsubmitted expenses by trip ("Claim this trip"; "Not on a
  trip" last), the trip page has a "Claim this trip" button
  (`/expenses?trip=<id>`), and the server refuses a claim mixing trips. The
  claim takes its expenses' trip, and both claim pages show it
  ([tripSummary.ts](../../../app/lib/expenses/tripSummary.ts),
  [TripPanel.tsx](../../../app/components/expenses/TripPanel.tsx)): its
  dates, every flight booked for it through the tool, and flights plus
  expenses as the trip's cost. Flights are paid by the company until a
  credit-limit ledger exists, so they are shown, never paid back.
- **Submit** several draft expenses as one claim; it is numbered
  `EXP/<financial year>/<n>` per client from `expense_claim_counters`, inside
  the submit transaction (no gaps, no duplicates). Claim statuses:
  `submitted`, `approved`, `partly_approved`, `rejected`, `withdrawn`,
  `reimbursed`; line statuses `draft`, `pending`, `approved`, `rejected`
  (a rejection needs a reason).
- **Routing**: `startApprovalForClaim`, chain category `expense` ("Expense
  claims"). Usually finance, but the TMC can map anyone to each step. The
  company chooses `every_claim`, `flagged_only` (only claims with a flag or
  warning) or `not_required`. A company with approval on but no chain:
  finance decides.
- **Review** (`/expense-review/[id]`): the bill always on screen beside what
  was submitted, field by field, differences marked; every signal with its
  reason; approve or reject **each line**, or approve it **for less** than
  claimed with a reason the employee reads (`expense_items.approved_amount`;
  leaving out the alcohol is offered ready-made). The approver also accepts
  or turns down an alcohol appeal. Approved totals, the payroll CSV and the
  reports use `coalesce(approved_amount, amount)`.
- **Pay back**: finance marks a claim reimbursed with a reference; CSV export
  for payroll and accounts.
- **Reports**: Expenses, and **GST input tax credit** (approved expenses with
  a vendor GSTIN, to match against GSTR-2B before claiming; only bills in the
  company's name qualify).
- **Settings**: Corporate Settings (TMC) and `/settings/expenses` (company
  admin): on/off, receipt limit, maximum age, approval mode, category GL codes.
- A trip's page shows its expenses (the unused `trip_expenses` table was
  retired in `20261127000100`).

## Known limits (tested on real receipts, 2 to 3 December 2026)

- A **Zomato order summary** reads well: merchant, date (after the "order
  time" fix), amount and order number. It has no GSTIN because it is an order
  summary, not a tax invoice, so GST credit cannot come from it.
- The restaurant behind a delivery app, the item bought (which could prefill
  "What was it for?") and an unsplit "Taxes" line are not read.
- A **tiny, faded thermal slip** (286×547 px screenshot) is correctly left
  blank: OCR read "Total Due" as 180 or 130 and "Total Paid" at 10%
  confidence; enlarging or sharpening made it worse. A real photo with a
  margin would likely read.
- A possible small improvement, not made: fill the date when several lines
  agree on it.

## Things that went wrong, and what they taught

- **PDF previews were blank.** The page used `<object>`, which the security
  header `object-src 'none'` blocks; the fallback `<img>` cannot show a PDF.
  Fixed by drawing pages with pdf.js on canvases
  ([ReceiptPreview.tsx](../../../app/components/expenses/ReceiptPreview.tsx)),
  keeping the strict header. The finance review page had the same bug.
- **Replacing a receipt kept the old values** (a parking slip kept Zomato's
  ₹308.64), and a category suggestion was labelled "suggested from …" even
  when it had not been applied. Fixed: a new upload clears what the last
  reading filled; anything the employee typed stays.
- **The Zomato date was left blank** because a "w.e.f. 1 January 2022" in
  the terms clashed with the order date. Fixed by recognising "Order time"
  and ignoring "w.e.f." dates (commit `07b14b6`, with a test).
