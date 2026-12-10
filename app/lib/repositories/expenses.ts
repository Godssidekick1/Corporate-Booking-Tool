import { sql, empty, many, maybeOne, one, exec, json, type Queryable } from '@/app/lib/db/sql'
import type { Row } from '@/app/lib/db/types.generated'
import { financialYear } from '@/app/lib/repositories/refunds'

// ── Expenses ─────────────────────────────────────────────────────────────────
// Owns: expense_receipts, expense_items, expense_claims, expense_claim_counters,
// client_expense_categories.
//
// Who may touch what is decided by the routes (an employee: their own drafts
// and claims; the expense chain's approvers: the claims they are asked to
// decide; the client's finance and admins: reimbursement). Every query here
// still filters by client, so a borrowed id from another tenant finds nothing.
// ─────────────────────────────────────────────────────────────────────────────

// ── Receipts ─────────────────────────────────────────────────────────────────
export interface NewReceipt {
  clientId: string
  employeeId: string
  filename: string
  contentType: string
  bytes: Buffer
  sha256: string
  phash: string | null
  evidence: unknown
  quality: unknown
}

export async function addReceipt(db: Queryable, r: NewReceipt): Promise<{ id: string }> {
  return one(db, sql`
    insert into expense_receipts (client_id, employee_id, filename, content_type, size, sha256, phash, bytes, evidence, quality)
    values (${r.clientId}, ${r.employeeId}, ${r.filename}, ${r.contentType}, ${r.bytes.length}, ${r.sha256}, ${r.phash},
            ${r.bytes}, ${json(r.evidence ?? null)}, ${json(r.quality ?? null)})
    returning id`)
}

export type ReceiptMeta = Pick<Row<'expense_receipts'>, 'id' | 'client_id' | 'employee_id' | 'filename' | 'content_type' | 'size' | 'sha256' | 'phash' | 'evidence' | 'quality' | 'uploaded_at'>

export async function receipt(db: Queryable, clientId: string, id: string): Promise<ReceiptMeta | null> {
  return maybeOne(db, sql`
    select id, client_id, employee_id, filename, content_type, size, sha256, phash, evidence, quality, uploaded_at
    from expense_receipts where id = ${id} and client_id = ${clientId}`)
}

export async function receiptFile(db: Queryable, clientId: string, id: string): Promise<{ filename: string; content_type: string; bytes: Buffer; employee_id: string } | null> {
  return maybeOne(db, sql`
    select filename, content_type, bytes, employee_id from expense_receipts where id = ${id} and client_id = ${clientId}`)
}

// Who may open a receipt: the employee who uploaded it, an approver asked
// to decide the claim that holds it, and the company's finance and admins.
export async function mayViewReceipt(
  db: Queryable, clientId: string, receiptId: string, viewer: { id: string; role: string },
): Promise<boolean> {
  if (viewer.role === 'finance' || viewer.role === 'admin') {
    return !!(await maybeOne(db, sql`select 1 from expense_receipts where id = ${receiptId} and client_id = ${clientId}`))
  }
  return !!(await maybeOne(db, sql`
    select 1 from expense_receipts r
    where r.id = ${receiptId} and r.client_id = ${clientId}
      and (r.employee_id = ${viewer.id}
           or exists (select 1 from expense_items i join approvals a on a.claim_id = i.claim_id
                      where i.receipt_id = r.id and a.approver_id = ${viewer.id}))`))
}

// A receipt not attached to any expense yet, uploaded by this employee: the
// only kind an expense may be given (no borrowing someone else's file).
export async function ownFreeReceipt(db: Queryable, clientId: string, employeeId: string, id: string): Promise<boolean> {
  const row = await maybeOne(db, sql`
    select 1 from expense_receipts r
    where r.id = ${id} and r.client_id = ${clientId} and r.employee_id = ${employeeId}
      and not exists (select 1 from expense_items i where i.receipt_id = r.id)`)
  return !!row
}

// ── Items ────────────────────────────────────────────────────────────────────
export type ExpenseItem = Pick<Row<'expense_items'>,
  | 'id' | 'client_id' | 'employee_id' | 'claim_id' | 'receipt_id' | 'category_code' | 'merchant' | 'expense_date'
  | 'amount' | 'original_currency' | 'original_amount' | 'description' | 'payment_mode' | 'trip_id' | 'cost_centre_id'
  | 'billable' | 'vendor_gstin' | 'invoice_no' | 'taxable_value' | 'cgst' | 'sgst' | 'igst' | 'cess'
  | 'no_receipt_reason' | 'read' | 'policy_flags' | 'risk' | 'alcohol' | 'approved_amount' | 'line_status' | 'reject_reason' | 'created_at' | 'updated_at'>

const ITEM = sql`
  i.id, i.client_id, i.employee_id, i.claim_id, i.receipt_id, i.category_code, i.merchant, i.expense_date,
  i.amount, i.original_currency, i.original_amount, i.description, i.payment_mode, i.trip_id, i.cost_centre_id,
  i.billable, i.vendor_gstin, i.invoice_no, i.taxable_value, i.cgst, i.sgst, i.igst, i.cess,
  i.no_receipt_reason, i.read, i.policy_flags, i.risk, i.alcohol, i.approved_amount, i.line_status, i.reject_reason, i.created_at, i.updated_at`

export interface ItemInput {
  receiptId: string | null
  categoryCode: string
  merchant: string | null
  expenseDate: string
  amount: number
  originalCurrency: string | null
  originalAmount: number | null
  description: string | null
  paymentMode: string
  tripId: string | null
  costCentreId: string | null
  billable: boolean
  vendorGstin: string | null
  invoiceNo: string | null
  invoiceNoNorm: string | null
  taxableValue: number | null
  cgst: number | null
  sgst: number | null
  igst: number | null
  cess: number | null
  noReceiptReason: string | null
  read: unknown
  policyFlags: unknown
  risk: unknown
  alcohol: unknown
}

const itemValues = (i: ItemInput) => sql`
  receipt_id = ${i.receiptId}, category_code = ${i.categoryCode}, merchant = ${i.merchant}, expense_date = ${i.expenseDate},
  amount = ${i.amount}, original_currency = ${i.originalCurrency}, original_amount = ${i.originalAmount},
  description = ${i.description}, payment_mode = ${i.paymentMode}, trip_id = ${i.tripId}, cost_centre_id = ${i.costCentreId},
  billable = ${i.billable}, vendor_gstin = ${i.vendorGstin}, invoice_no = ${i.invoiceNo}, invoice_no_norm = ${i.invoiceNoNorm},
  taxable_value = ${i.taxableValue}, cgst = ${i.cgst}, sgst = ${i.sgst}, igst = ${i.igst}, cess = ${i.cess},
  no_receipt_reason = ${i.noReceiptReason}, read = ${json(i.read ?? null)}, policy_flags = ${json(i.policyFlags ?? null)},
  risk = ${json(i.risk ?? null)}, alcohol = ${json(i.alcohol ?? null)}`

export async function createItem(db: Queryable, clientId: string, employeeId: string, i: ItemInput): Promise<ExpenseItem> {
  const { id } = await one<{ id: string }>(db, sql`
    insert into expense_items (client_id, employee_id, category_code, expense_date, amount)
    values (${clientId}, ${employeeId}, ${i.categoryCode}, ${i.expenseDate}, ${i.amount})
    returning id`)
  await exec(db, sql`update expense_items set ${itemValues(i)} where id = ${id}`)
  return (await item(db, clientId, id)) as ExpenseItem
}

// Only a draft (not yet in a claim) of its own employee can change.
export async function updateDraft(db: Queryable, clientId: string, employeeId: string, id: string, i: ItemInput): Promise<ExpenseItem | null> {
  const n = await exec(db, sql`
    update expense_items set ${itemValues(i)}, updated_at = now()
    where id = ${id} and client_id = ${clientId} and employee_id = ${employeeId} and line_status = 'draft'`)
  return n === 1 ? item(db, clientId, id) : null
}

export async function deleteDraft(db: Queryable, clientId: string, employeeId: string, id: string): Promise<boolean> {
  const row = await maybeOne<{ receipt_id: string | null }>(db, sql`
    delete from expense_items where id = ${id} and client_id = ${clientId} and employee_id = ${employeeId} and line_status = 'draft'
    returning receipt_id`)
  if (!row) return false
  // Its receipt goes with it: nobody else can attach it.
  if (row.receipt_id) await exec(db, sql`delete from expense_receipts where id = ${row.receipt_id} and client_id = ${clientId}`)
  return true
}

export async function item(db: Queryable, clientId: string, id: string): Promise<ExpenseItem | null> {
  return maybeOne(db, sql`select ${ITEM} from expense_items i where i.id = ${id} and i.client_id = ${clientId}`)
}

export async function drafts(db: Queryable, clientId: string, employeeId: string): Promise<ExpenseItem[]> {
  return many(db, sql`
    select ${ITEM} from expense_items i
    where i.client_id = ${clientId} and i.employee_id = ${employeeId} and i.line_status = 'draft'
    order by i.expense_date desc, i.created_at desc`)
}

export async function itemsOfClaim(db: Queryable, clientId: string, claimId: string): Promise<ExpenseItem[]> {
  return many(db, sql`
    select ${ITEM} from expense_items i where i.client_id = ${clientId} and i.claim_id = ${claimId}
    order by i.expense_date, i.created_at`)
}

// What the employee already spent in a category in that month, for the
// policy's month limit. Rejected lines don't count.
export async function spentInCategory(
  db: Queryable, clientId: string, employeeId: string, category: string, date: string, excludeId: string | null,
): Promise<{ month: number }> {
  return one(db, sql`
    select coalesce(sum(amount), 0)::numeric as month
    from expense_items
    where client_id = ${clientId} and employee_id = ${employeeId} and category_code = ${category}
      and line_status <> 'rejected'
      and date_trunc('month', expense_date) = date_trunc('month', ${date}::date)
      ${excludeId ? sql`and id <> ${excludeId}` : empty}`)
}

// ── The trip and the person, for the context checks ─────────────────────────
// The trip's bookings (all of them: tripContext leaves out rejected and
// cancelled ones) and the search terms of the airports they touch, which name
// an Indian airport's state. app/lib/expenses/tripContext.ts builds the rest.
export async function tripBookingsForChecks(db: Queryable, clientId: string, tripId: string): Promise<{ status: string; itinerary: unknown }[]> {
  return many(db, sql`
    select status, itinerary from bookings where trip_id = ${tripId} and client_id = ${clientId} order by created_at`)
}

export async function airportTerms(db: Queryable, codes: readonly string[]): Promise<{ code: string; terms_search: string }[]> {
  if (codes.length === 0) return []
  return many(db, sql`select code, terms_search from airports where code = any(${[...codes]})`)
}

// This person's usual amount in a category: the median of their approved
// expenses there, and how many there were (the check needs a few to mean
// anything). This expense itself is left out.
export async function usualInCategory(
  db: Queryable, clientId: string, employeeId: string, category: string, excludeId: string | null,
): Promise<{ median: number | null; count: number }> {
  return one(db, sql`
    select percentile_cont(0.5) within group (order by amount)::float8 as median, count(*)::int as count
    from expense_items
    where client_id = ${clientId} and employee_id = ${employeeId} and category_code = ${category}
      and line_status = 'approved' ${excludeId ? sql`and id <> ${excludeId}` : empty}`)
}

// ── Earlier expenses, for the duplicate checks ───────────────────────────────
// Candidates only; app/lib/expenses/riskSignals.ts decides. Across EVERY
// employee of the client: a colleague claiming the same bill is the point.
export interface PriorRow {
  id: string
  employee_id: string
  claim_no: string | null
  rejected: boolean
  merchant: string | null
  expense_date: string
  amount: number
  category_code: string
  vendor_gstin: string | null
  invoice_no: string | null
  sha256: string | null
  phash: string | null
  has_receipt: boolean
}

export async function priorCandidates(
  db: Queryable,
  clientId: string,
  q: { excludeId: string | null; sha256: string | null; gstin: string | null; invoiceNoNorm: string | null; date: string; amount: number; employeeId: string },
): Promise<PriorRow[]> {
  return many(db, sql`
    select i.id, i.employee_id, c.claim_no, i.line_status = 'rejected' as rejected, i.merchant, i.expense_date, i.amount,
           i.category_code, i.vendor_gstin, i.invoice_no, r.sha256, r.phash, i.receipt_id is not null as has_receipt
    from expense_items i
    left join expense_receipts r on r.id = i.receipt_id
    left join expense_claims c on c.id = i.claim_id
    where i.client_id = ${clientId}
      ${q.excludeId ? sql`and i.id <> ${q.excludeId}` : empty}
      and (
        ${q.sha256 ? sql`r.sha256 = ${q.sha256}` : sql`false`}
        or ${q.gstin && q.invoiceNoNorm ? sql`(i.vendor_gstin = ${q.gstin} and i.invoice_no_norm = ${q.invoiceNoNorm})` : sql`false`}
        or (i.expense_date = ${q.date}::date and abs(i.amount - ${q.amount}) <= 1)
        or (i.expense_date between ${q.date}::date - 45 and ${q.date}::date + 45
            and i.employee_id = ${q.employeeId} ${q.gstin ? sql`and i.vendor_gstin = ${q.gstin}` : sql`and false`})
        or (i.employee_id = ${q.employeeId} and i.receipt_id is null and i.expense_date > ${q.date}::date - 60)
      )
    order by i.expense_date desc
    limit 200`)
}

export async function priorById(db: Queryable, clientId: string, itemId: string): Promise<PriorRow | null> {
  return maybeOne(db, sql`
    select i.id, i.employee_id, c.claim_no, i.line_status = 'rejected' as rejected, i.merchant, i.expense_date, i.amount,
           i.category_code, i.vendor_gstin, i.invoice_no, r.sha256, r.phash, i.receipt_id is not null as has_receipt
    from expense_items i
    left join expense_receipts r on r.id = i.receipt_id
    left join expense_claims c on c.id = i.claim_id
    where i.client_id = ${clientId} and i.id = ${itemId}`)
}

// Perceptual hashes of the client's receipts from the last 18 months, for the
// "same bill photographed again" check. Compared in code (Hamming distance),
// so it runs on any PostgreSQL version.
export async function recentPhashes(db: Queryable, clientId: string, excludeReceiptId: string | null): Promise<{ receipt_id: string; phash: string; item_id: string | null }[]> {
  return many(db, sql`
    select r.id as receipt_id, r.phash, i.id as item_id
    from expense_receipts r left join expense_items i on i.receipt_id = r.id
    where r.client_id = ${clientId} and r.phash is not null and r.uploaded_at > now() - interval '18 months'
      ${excludeReceiptId ? sql`and r.id <> ${excludeReceiptId}` : empty}
    order by r.uploaded_at desc
    limit 20000`)
}

// ── Claims ───────────────────────────────────────────────────────────────────
export type ExpenseClaim = Pick<Row<'expense_claims'>,
  | 'id' | 'client_id' | 'employee_id' | 'claim_no' | 'title' | 'purpose' | 'trip_id' | 'status' | 'total_claimed'
  | 'total_approved' | 'policy_verdict' | 'declared_at' | 'submitted_at' | 'decided_at' | 'reimbursed_at'
  | 'reimbursed_by' | 'reimbursement_ref' | 'reimbursement_mode' | 'created_at' | 'updated_at'>

const CLAIM = sql`
  c.id, c.client_id, c.employee_id, c.claim_no, c.title, c.purpose, c.trip_id, c.status, c.total_claimed,
  c.total_approved, c.policy_verdict, c.declared_at, c.submitted_at, c.decided_at, c.reimbursed_at,
  c.reimbursed_by, c.reimbursement_ref, c.reimbursement_mode, c.created_at, c.updated_at`

export interface SubmitInput {
  clientId: string
  employeeId: string
  itemIds: string[]
  title: string
  purpose: string | null
  verdict: 'green' | 'amber' | 'red'
}

// Why a claim could not be made, when it is not a race: the expenses belong
// to different trips.
export type SubmitRefusal = 'mixed_trips'

// Turns the employee's chosen drafts into a numbered claim. Run inside a
// transaction: the drafts are locked first, so the same expense cannot go
// into two claims at once, and a failure after the number is taken gives it
// back (numbers stay gap-free, like credit notes). Null when any chosen item
// is not one of the employee's drafts any more.
// One claim, one trip (user, 2026-12-08): the claim takes the trip its
// expenses belong to, and expenses of different trips (or with and without a
// trip) can't share a claim, so a trip's cost is never split across or mixed
// into other claims. Null when a draft was changed or claimed meanwhile.
export async function submitClaim(db: Queryable, s: SubmitInput): Promise<ExpenseClaim | SubmitRefusal | null> {
  const locked = await many<{ id: string; amount: number; trip_id: string | null }>(db, sql`
    select id, amount, trip_id from expense_items
    where id = any(${s.itemIds}) and client_id = ${s.clientId} and employee_id = ${s.employeeId} and line_status = 'draft'
    for update`)
  if (locked.length !== new Set(s.itemIds).size) return null
  const trips = new Set(locked.map(r => r.trip_id))
  if (trips.size > 1) return 'mixed_trips'
  const tripId = locked[0]?.trip_id ?? null
  const total = locked.reduce((a, r) => a + Number(r.amount), 0)

  const fy = financialYear(new Date())
  const { last_no } = await one<{ last_no: number }>(db, sql`
    insert into expense_claim_counters (client_id, financial_year, last_no) values (${s.clientId}, ${fy}, 1)
    on conflict (client_id, financial_year) do update set last_no = expense_claim_counters.last_no + 1
    returning last_no`)
  const claimNo = `EXP/${fy}/${String(last_no).padStart(5, '0')}`

  const { id } = await one<{ id: string }>(db, sql`
    insert into expense_claims (client_id, employee_id, claim_no, title, purpose, trip_id, total_claimed, policy_verdict, declared_at)
    values (${s.clientId}, ${s.employeeId}, ${claimNo}, ${s.title}, ${s.purpose}, ${tripId}, ${Math.round(total * 100) / 100}, ${s.verdict}, now())
    returning id`)
  await exec(db, sql`
    update expense_items set claim_id = ${id}, line_status = 'pending', updated_at = now()
    where id = any(${s.itemIds}) and client_id = ${s.clientId}`)
  return claim(db, s.clientId, id)
}

export async function claim(db: Queryable, clientId: string, id: string): Promise<ExpenseClaim | null> {
  return maybeOne(db, sql`select ${CLAIM} from expense_claims c where c.id = ${id} and c.client_id = ${clientId}`)
}

export async function claimsOfEmployee(db: Queryable, clientId: string, employeeId: string): Promise<(ExpenseClaim & { lines: number; rejected_lines: number })[]> {
  return many(db, sql`
    select ${CLAIM},
           (select count(*)::int from expense_items i where i.claim_id = c.id) as lines,
           (select count(*)::int from expense_items i where i.claim_id = c.id and i.line_status = 'rejected') as rejected_lines
    from expense_claims c where c.client_id = ${clientId} and c.employee_id = ${employeeId}
    order by c.submitted_at desc
    limit 200`)
}

// Withdrawing gives the lines back as drafts; only while nobody has decided.
export async function withdraw(db: Queryable, clientId: string, employeeId: string, id: string): Promise<boolean> {
  const n = await exec(db, sql`
    update expense_claims set status = 'withdrawn', updated_at = now()
    where id = ${id} and client_id = ${clientId} and employee_id = ${employeeId} and status = 'submitted'
      and not exists (select 1 from expense_items i where i.claim_id = ${id} and i.line_status <> 'pending')`)
  if (n !== 1) return false
  await exec(db, sql`
    update expense_items set claim_id = null, line_status = 'draft', updated_at = now()
    where claim_id = ${id} and client_id = ${clientId}`)
  return true
}

// ── Deciding ─────────────────────────────────────────────────────────────────
// approvedAmount: less than claimed (finance leaving out the alcohol, say);
// null approves the line as claimed. appeal: the approver's answer to the
// employee's "this isn't alcohol", recorded on the line's alcohol finding.
export interface LineDecision {
  itemId: string
  approve: boolean
  reason: string | null
  approvedAmount?: number | null
  appeal?: 'accepted' | 'declined' | null
}

// Applies finance's line decisions and settles the claim's status and the
// approved total. A claim with every line rejected is rejected; some, partly
// approved. Null when the claim is not waiting for a decision.
export async function decide(db: Queryable, clientId: string, claimId: string, lines: LineDecision[]): Promise<ExpenseClaim | null> {
  if (!(await setLineDecisions(db, clientId, claimId, lines))) return null
  return settle(db, clientId, claimId)
}

// Records line decisions on a claim still waiting (a later step of a chain
// may change an earlier step's line decision). False when it is not waiting.
export async function setLineDecisions(db: Queryable, clientId: string, claimId: string, lines: LineDecision[]): Promise<boolean> {
  const open = await maybeOne(db, sql`
    select id from expense_claims where id = ${claimId} and client_id = ${clientId} and status = 'submitted' for update`)
  if (!open) return false
  for (const l of lines) {
    await exec(db, sql`
      update expense_items set line_status = ${l.approve ? 'approved' : 'rejected'},
        reject_reason = ${l.approve && !l.approvedAmount ? null : l.reason},
        approved_amount = ${l.approve ? l.approvedAmount ?? null : null},
        alcohol = case when alcohol is null or ${l.appeal ?? null}::text is null then alcohol
                       else alcohol || jsonb_build_object('decision', jsonb_build_object('appeal', ${l.appeal ?? null}::text, 'at', now())) end,
        updated_at = now()
      where id = ${l.itemId} and claim_id = ${claimId} and client_id = ${clientId}`)
  }
  return true
}

// The chain is done: the claim's status and approved total follow its lines.
// Null when a line is still undecided.
export async function settle(db: Queryable, clientId: string, claimId: string): Promise<ExpenseClaim | null> {
  const t = await one<{ approved: number; rejected: number; pending: number; total: number }>(db, sql`
    select count(*) filter (where line_status = 'approved')::int as approved,
           count(*) filter (where line_status = 'rejected')::int as rejected,
           count(*) filter (where line_status = 'pending')::int as pending,
           coalesce(sum(coalesce(approved_amount, amount)) filter (where line_status = 'approved'), 0)::numeric as total
    from expense_items where claim_id = ${claimId}`)
  if (t.pending > 0) return null // every line must be decided
  const status = t.approved === 0 ? 'rejected' : t.rejected > 0 ? 'partly_approved' : 'approved'
  await exec(db, sql`
    update expense_claims set status = ${status}, total_approved = ${t.total}, decided_at = now(), updated_at = now()
    where id = ${claimId}`)
  return claim(db, clientId, claimId)
}

// ── Expense review ───────────────────────────────────────────────────────────
export type ReviewRow = ExpenseClaim & {
  employee_name: string
  employee_email: string | null
  department: string | null
  band_code: string | null
  lines: number
  flagged_lines: number
}

const REVIEW_COLS = sql`
  ${CLAIM}, e.full_name as employee_name, e.email as employee_email, e.department, e.band_code,
  (select count(*)::int from expense_items i where i.claim_id = c.id) as lines,
  (select count(*)::int from expense_items i where i.claim_id = c.id
     and (coalesce(i.policy_flags->>'verdict', 'green') <> 'green' or coalesce(i.risk->>'level', 'ok') <> 'ok')) as flagged_lines`

// Waiting on this person: a pending step of theirs, or (for finance) a claim
// whose company turned approval on but assigned no chain, so it would
// otherwise sit unseen.
export async function toApprove(db: Queryable, clientId: string, me: { id: string; role: string }): Promise<ReviewRow[]> {
  return many(db, sql`
    select ${REVIEW_COLS}
    from expense_claims c join employees e on e.id = c.employee_id
    where c.client_id = ${clientId} and c.status = 'submitted'
      and (exists (select 1 from approvals a where a.claim_id = c.id and a.approver_id = ${me.id} and a.status = 'pending')
           or (${me.role === 'finance'} and not exists (select 1 from approvals a where a.claim_id = c.id and a.status in ('pending', 'approved'))))
    order by c.submitted_at
    limit 500`)
}

// Decided claims: all of the company's for finance and admins; for anyone
// else, the ones they decided a step of.
export async function history(db: Queryable, clientId: string, me: { id: string; role: string }): Promise<ReviewRow[]> {
  const everyone = me.role === 'finance' || me.role === 'admin'
  return many(db, sql`
    select ${REVIEW_COLS}
    from expense_claims c join employees e on e.id = c.employee_id
    where c.client_id = ${clientId} and c.status in ('approved', 'partly_approved', 'rejected', 'reimbursed')
      ${everyone ? empty : sql`and exists (select 1 from approvals a where a.claim_id = c.id and a.approver_id = ${me.id})`}
    order by coalesce(c.decided_at, c.submitted_at) desc
    limit 300`)
}

export async function reviewClaim(db: Queryable, clientId: string, claimId: string): Promise<ReviewRow | null> {
  return maybeOne(db, sql`
    select ${REVIEW_COLS} from expense_claims c join employees e on e.id = c.employee_id
    where c.id = ${claimId} and c.client_id = ${clientId}`)
}

export async function claimSteps(db: Queryable, claimId: string): Promise<{ id: string; tier: number; status: string; approver_id: string; approver_name: string | null; decision_note: string | null; actioned_at: string | null }[]> {
  return many(db, sql`
    select a.id, a.tier, a.status, a.approver_id, e.full_name as approver_name, a.decision_note, a.actioned_at
    from approvals a left join employees e on e.id = a.approver_id
    where a.claim_id = ${claimId} order by a.tier, a.created_at`)
}

// This person's waiting step on the claim, if any.
export async function myPendingStep(db: Queryable, claimId: string, approverId: string): Promise<{ id: string; tier: number; chain_template_id: string | null; verdict: string | null; reason: string | null } | null> {
  return maybeOne(db, sql`
    select id, tier, chain_template_id, verdict, reason from approvals
    where claim_id = ${claimId} and approver_id = ${approverId} and status = 'pending'
    order by tier limit 1`)
}

export async function hasLiveSteps(db: Queryable, claimId: string): Promise<boolean> {
  return !!(await maybeOne(db, sql`select 1 from approvals where claim_id = ${claimId} and status in ('pending', 'approved') limit 1`))
}

// ── Reimbursement ────────────────────────────────────────────────────────────
export async function toReimburse(db: Queryable, clientId: string): Promise<(ExpenseClaim & { employee_name: string; employee_email: string | null })[]> {
  return many(db, sql`
    select ${CLAIM}, e.full_name as employee_name, e.email as employee_email
    from expense_claims c join employees e on e.id = c.employee_id
    where c.client_id = ${clientId} and c.status in ('approved', 'partly_approved')
    order by c.decided_at
    limit 500`)
}

// Approved lines of the claims waiting to be paid back, for the accounts CSV.
export async function approvedLinesToReimburse(db: Queryable, clientId: string): Promise<{
  claim_no: string; employee_name: string; employee_email: string | null; expense_date: string; category_code: string
  gl_code: string | null; merchant: string | null; vendor_gstin: string | null; invoice_no: string | null
  taxable_value: number | null; cgst: number | null; sgst: number | null; igst: number | null; cess: number | null; amount: number
  cost_centre: string | null; billable: boolean
}[]> {
  return many(db, sql`
    select c.claim_no, e.full_name as employee_name, e.email as employee_email, i.expense_date, i.category_code,
           cat.gl_code, i.merchant, i.vendor_gstin, i.invoice_no, i.taxable_value, i.cgst, i.sgst, i.igst, i.cess,
           coalesce(i.approved_amount, i.amount) as amount,
           cc.code as cost_centre, i.billable
    from expense_items i
    join expense_claims c on c.id = i.claim_id
    join employees e on e.id = c.employee_id
    left join client_expense_categories cat on cat.client_id = i.client_id and cat.code = i.category_code
    left join cost_centres cc on cc.id = i.cost_centre_id
    where i.client_id = ${clientId} and i.line_status = 'approved' and c.status in ('approved', 'partly_approved')
    order by c.claim_no, i.expense_date, i.created_at
    limit 20000`)
}

export async function markReimbursed(
  db: Queryable, clientId: string, claimIds: string[],
  p: { date: string; mode: string; ref: string | null; by: string },
): Promise<number> {
  return exec(db, sql`
    update expense_claims set status = 'reimbursed', reimbursed_at = ${p.date}, reimbursement_mode = ${p.mode},
      reimbursement_ref = ${p.ref}, reimbursed_by = ${p.by}, updated_at = now()
    where id = any(${claimIds}) and client_id = ${clientId} and status in ('approved', 'partly_approved')`)
}

// ── Categories a client uses ─────────────────────────────────────────────────
export type ClientCategory = Pick<Row<'client_expense_categories'>, 'code' | 'name' | 'gl_code' | 'active'>

export async function clientCategories(db: Queryable, clientId: string): Promise<ClientCategory[]> {
  return many(db, sql`select code, name, gl_code, active from client_expense_categories where client_id = ${clientId} order by code`)
}

export async function saveClientCategory(db: Queryable, clientId: string, c: ClientCategory): Promise<void> {
  await exec(db, sql`
    insert into client_expense_categories (client_id, code, name, gl_code, active)
    values (${clientId}, ${c.code}, ${c.name}, ${c.gl_code}, ${c.active})
    on conflict (client_id, code) do update set name = excluded.name, gl_code = excluded.gl_code,
      active = excluded.active, updated_at = now()`)
}

// Who is asking: an active employee at a client, with the company's expense
// switches. Null for TMC staff and unknown people.
export interface ExpenseCallerRow {
  id: string
  client_id: string
  role: string
  full_name: string
  expenses_enabled: boolean
  expense_max_age_days: number
  expense_receipt_required_above: number
  expense_approval_mode: string
}

export async function callerRow(db: Queryable, employeeId: string): Promise<ExpenseCallerRow | null> {
  return maybeOne(db, sql`
    select e.id, e.client_id, e.role, e.full_name, c.expenses_enabled, c.expense_max_age_days,
           c.expense_receipt_required_above, c.expense_approval_mode
    from employees e join clients c on c.id = e.client_id
    where e.id = ${employeeId} and e.status = 'active' and c.status = 'active'`)
}

// The same person whether or not the company has expenses switched on (for
// opening old receipts and claims).
export async function callerRowAnyState(db: Queryable, employeeId: string): Promise<{ id: string; client_id: string; role: string } | null> {
  return maybeOne(db, sql`
    select e.id, e.client_id, e.role from employees e
    where e.id = ${employeeId} and e.status = 'active' and e.client_id is not null`)
}

// Is this person an approver anywhere in the client's expense chains (so
// Expense review is theirs)? Any step assigned to them by name, any step for
// finance when they are finance, or any claim waiting on them.
export async function isExpenseApprover(db: Queryable, clientId: string, employeeId: string): Promise<boolean> {
  const row = await maybeOne(db, sql`
    select 1 from approvals where client_id = ${clientId} and approver_id = ${employeeId} and claim_id is not null
    union all
    select 1 from approval_tier_approvers t
      join employees me on me.id = ${employeeId}
     where t.client_id = ${clientId}
       and t.template_id in (
         select template_id from client_default_approval_templates where client_id = ${clientId} and category = 'expense'
         union select template_id from band_approval_templates where client_id = ${clientId} and category = 'expense'
         union select template_id from employee_approval_templates where category = 'expense'
           and employee_id in (select id from employees where client_id = ${clientId}))
       and (t.approver_user_id = ${employeeId}
            or (t.approver_type = 'finance_role' and me.role = 'finance')
            or (t.approver_type = 'admin' and me.role = 'admin'))
    limit 1`)
  return !!row
}

// The employee's own live trips, for the type-to-search trip picker.
export async function tripsForPicker(db: Queryable, clientId: string, employeeId: string): Promise<{ id: string; name: string; status: string; created_at: string }[]> {
  return many(db, sql`
    select id, name, status, created_at from trips
    where client_id = ${clientId} and created_by = ${employeeId} and status <> 'deleted'
    order by updated_at desc limit 100`)
}

export async function ownTrip(db: Queryable, clientId: string, employeeId: string, tripId: string): Promise<boolean> {
  return !!(await maybeOne(db, sql`
    select 1 from trips where id = ${tripId} and client_id = ${clientId} and created_by = ${employeeId} and status <> 'deleted'`))
}

// A trip's expenses: what its traveller added against it, claimed or not,
// with where each stands. For the trip page's Expenses card.
export interface TripExpense {
  id: string; merchant: string | null; category_code: string; expense_date: string; amount: number
  line_status: string; claim_no: string | null; claim_status: string | null
}

export async function forTrip(db: Queryable, clientId: string, tripId: string, travellerId: string): Promise<TripExpense[]> {
  return many(db, sql`
    select i.id, i.merchant, i.category_code, to_char(i.expense_date, 'YYYY-MM-DD') as expense_date, i.amount::float8 as amount,
           i.line_status, c.claim_no, c.status as claim_status
    from expense_items i left join expense_claims c on c.id = i.claim_id
    where i.client_id = ${clientId} and i.trip_id = ${tripId} and i.employee_id = ${travellerId}
    order by i.expense_date, i.created_at
    limit 200`)
}

// The company's expense switches (Corporate settings).
export async function clientExpenseSettings(db: Queryable, clientId: string): Promise<Pick<Row<'clients'>,
  'expenses_enabled' | 'expense_max_age_days' | 'expense_receipt_required_above' | 'expense_approval_mode'> | null> {
  return maybeOne(db, sql`
    select expenses_enabled, expense_max_age_days, expense_receipt_required_above, expense_approval_mode
    from clients where id = ${clientId}`)
}
