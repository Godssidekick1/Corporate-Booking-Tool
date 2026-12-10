import { describe, it, expect, beforeAll } from 'vitest'
import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import { sql, one, exec, maybeOne } from '@/app/lib/db/sql'
import { GET as overview, POST as addExpense } from '@/app/api/expenses/route'
import { PATCH as editExpense, DELETE as deleteExpense } from '@/app/api/expenses/[id]/route'
import { POST as uploadReceipt } from '@/app/api/expenses/receipts/route'
import { GET as receiptFile } from '@/app/api/expenses/receipts/[id]/route'
import { POST as submitClaim } from '@/app/api/expenses/claims/route'
import { GET as claimDetail } from '@/app/api/expenses/claims/[id]/route'
import { POST as withdrawClaim } from '@/app/api/expenses/claims/[id]/withdraw/route'
import { GET as tripGet } from '@/app/api/trips/[tripId]/route'
import { call } from '../harness/call'
import { actAs } from '../harness/session'
import { actors, type Actors } from '../harness/actors'
import { resetDatabase } from '../harness/db'

// ── Expenses: the employee's side ────────────────────────────────────────────
// Proven here: expenses only for a company that has them on; an employee
// touches only their own drafts; the server checks and assesses every save
// (policy, figures, duplicates across colleagues) and keeps authenticity
// signals from the claimant; receipts open only for their owner, the claim's
// approvers and finance; submitting numbers claims without gaps and starts the
// Expense claims chain, or approves at once when the company needs no approval.
// ─────────────────────────────────────────────────────────────────────────────

const HAS_DB = Boolean(process.env.DATABASE_URL)
const d = HAS_DB ? describe : describe.skip

// A PDF whose producer is an online editor: an authenticity signal.
const pdf = (marker: string, producer = 'Uber Receipts') =>
  Buffer.from(`%PDF-1.7\n<< /Producer (${producer}) >>\n${marker}\n%%EOF`)

async function upload(as: { id: string }, bytes: Buffer, name = 'bill.pdf', quality?: object) {
  actAs(as)
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), name)
  if (quality) form.append('quality', JSON.stringify(quality))
  const res = await uploadReceipt(new NextRequest(new URL('/api/expenses/receipts', 'http://localhost'), { method: 'POST', body: form }), { params: Promise.resolve({}) })
  return { status: res.status, json: (await res.json()) as { receipt?: { id: string }; error?: string } }
}

type Item = { id: string; verdict: string; policyFlags: { code: string }[]; warnings: { code: string }[]; lineStatus: string; tripId: string | null }

d('expenses: employee', () => {
  let a: Actors
  let me: { id: string; client_id: string }
  let colleague: { id: string }
  let finance: { id: string }
  const add = (as: { id: string }, body: object) => call(addExpense, { as, method: 'POST', url: '/api/expenses', body })
  const base = { categoryCode: 'meals', expenseDate: '2026-11-20', amount: 366, merchant: 'Corner Cafe' }

  beforeAll(async () => {
    await resetDatabase()
    a = await actors()
    me = { id: a.employee!.id, client_id: a.employee!.client_id! }
    colleague = await one(db, sql`
      select id from employees where client_id = ${me.client_id} and id <> ${me.id} and status = 'active' and role = 'employee'
      order by created_at, id limit 1`)
    finance = await one(db, sql`
      select id from employees where client_id = ${me.client_id} and id not in (${me.id}, ${colleague.id}) and status = 'active'
      order by created_at, id limit 1`)
    await exec(db, sql`update employees set role = 'finance' where id = ${finance.id}`)
  })

  it('is refused until the company turns expenses on', async () => {
    const res = await call(overview, { as: me, url: '/api/expenses' })
    expect(res).toMatchObject({ status: 403, json: { error: expect.stringMatching(/aren't turned on/) } })
    expect((await call(overview, { url: '/api/expenses' })).status).toBe(401)
    expect((await call(overview, { as: a.tmcAdmin, url: '/api/expenses' })).status).toBe(403)
    await exec(db, sql`update clients set expenses_enabled = true, expense_approval_mode = 'not_required' where id = ${me.client_id}`)
    const on = await call(overview, { as: me, url: '/api/expenses' })
    expect(on.status).toBe(200)
    expect((on.json as { categories: { code: string }[] }).categories.map(c => c.code)).toContain('meals')
  })

  it('adds an expense, and refuses bad input with what to fix', async () => {
    expect(await add(me, { ...base, amount: 0 })).toMatchObject({ status: 400, json: { error: expect.stringMatching(/amount/) } })
    expect(await add(me, { ...base, categoryCode: 'own_unknown' })).toMatchObject({ status: 422 })
    const res = await add(me, base)
    expect(res.status).toBe(201)
    expect((res.json as { item: Item }).item).toMatchObject({ verdict: 'green', lineStatus: 'draft' })
  })

  it('flags a missing receipt above the limit, never blocking it', async () => {
    const res = await add(me, { ...base, amount: 1200, expenseDate: '2026-11-21' })
    expect(res.status).toBe(201)
    expect((res.json as { item: Item }).item).toMatchObject({ verdict: 'red', policyFlags: [expect.objectContaining({ code: 'no_receipt' })] })
  })

  it("warns about a colleague's same bill, but keeps authenticity signals from the claimant", async () => {
    const up = await upload(colleague, pdf('shared-dinner', 'iLovePDF'))
    expect(up.status).toBe(201)
    const theirs = await add(colleague, { ...base, expenseDate: '2026-11-19', amount: 2400, merchant: 'Toit', receiptId: up.json.receipt!.id })
    expect(theirs.status).toBe(201)
    // The editor in the PDF is NOT shown to the employee who claimed it.
    expect((theirs.json as { item: Item }).item.warnings).toEqual([])
    const stored = await one<{ risk: { signals: { code: string }[] } }>(db, sql`select risk from expense_items where id = ${(theirs.json as { item: Item }).item.id}`)
    expect(stored.risk.signals.map(s => s.code)).toContain('edited_file')

    // Same file uploaded again by me: the duplicate is shown to me.
    const again = await upload(me, pdf('shared-dinner', 'iLovePDF'))
    const mine = await add(me, { ...base, expenseDate: '2026-11-19', amount: 2400, merchant: 'Toit', receiptId: again.json.receipt!.id })
    expect((mine.json as { item: Item }).item.warnings.map(w => w.code)).toContain('duplicate_file')
  })

  it("never lets anyone use or change someone else's expense or receipt", async () => {
    const up = await upload(colleague, pdf('colleague-only'))
    expect(await add(me, { ...base, receiptId: up.json.receipt!.id })).toMatchObject({ status: 422, json: { error: expect.stringMatching(/not available/) } })
    const theirs = await one<{ id: string }>(db, sql`select id from expense_items where employee_id = ${colleague.id} limit 1`)
    expect((await call(editExpense, { as: me, method: 'PATCH', url: `/api/expenses/${theirs.id}`, params: { id: theirs.id }, body: base })).status).toBe(404)
    expect((await call(deleteExpense, { as: me, method: 'DELETE', url: `/api/expenses/${theirs.id}`, params: { id: theirs.id } })).status).toBe(404)
    // Their receipt does not open for me; it does for finance.
    expect((await call(receiptFile, { as: me, url: `/api/expenses/receipts/${up.json.receipt!.id}`, params: { id: up.json.receipt!.id } })).status).toBe(404)
    expect((await call(receiptFile, { as: finance, url: `/api/expenses/receipts/${up.json.receipt!.id}`, params: { id: up.json.receipt!.id } })).status).toBe(200)
  })

  it('flags a cut-off or blurred receipt photo, to the employee and to finance', async () => {
    const up = await upload(me, pdf('cut-off-photo'), 'bill.pdf', { cutOff: ['bottom'], sharp: false, tooDark: false, glare: false })
    const res = await add(me, { ...base, expenseDate: '2026-11-18', amount: 210, receiptId: up.json.receipt!.id })
    const item = (res.json as { item: Item & { warnings: { code: string; message: string }[] } }).item
    expect(item.warnings).toEqual([expect.objectContaining({ code: 'incomplete_receipt', message: expect.stringMatching(/bottom.*blurred/) })])
    const stored = await one<{ risk: { level: string } }>(db, sql`select risk from expense_items where id = ${item.id}`)
    expect(stored.risk.level).toBe('warn')
  })

  it("shows an expense on its trip's page, and only the traveller's own trips can be picked", async () => {
    const trip = await one<{ id: string }>(db, sql`
      insert into trips (client_id, created_by, name, status) values (${me.client_id}, ${me.id}, 'Expense test trip', 'open') returning id`)
    const theirTrip = await one<{ id: string }>(db, sql`
      insert into trips (client_id, created_by, name, status) values (${me.client_id}, ${colleague.id}, 'Colleague trip', 'open') returning id`)
    expect(await add(me, { ...base, tripId: theirTrip.id })).toMatchObject({ status: 422, json: { error: expect.stringMatching(/not one of yours/) } })
    const res = await add(me, { ...base, expenseDate: '2026-11-17', amount: 180, merchant: 'Metro card', categoryCode: 'conveyance', tripId: trip.id })
    expect(res.status).toBe(201)
    const page = await call(tripGet, { as: me, url: `/api/trips/${trip.id}`, params: { tripId: trip.id } })
    expect((page.json as { expenses: { merchant: string; amount: number; line_status: string }[] }).expenses)
      .toEqual([expect.objectContaining({ merchant: 'Metro card', amount: 180, line_status: 'draft' })])
  })

  it('refuses a file that is not a JPG, PNG or PDF, by its bytes', async () => {
    expect(await upload(me, Buffer.from('MZ not really a pdf'), 'bill.pdf')).toMatchObject({ status: 415 })
  })

  it('submits a claim that is approved at once when the company needs no approval', async () => {
    const drafts = (await call(overview, { as: me, url: '/api/expenses' })).json as { drafts: Item[] }
    // The expenses without a trip; the trip's own expense is claimed with its trip, below.
    const ids = drafts.drafts.filter(i => !i.tripId).map(i => i.id)
    const onTrip = drafts.drafts.find(i => i.tripId)!
    // One claim, one trip: a trip's expense can't go in with the rest.
    expect(await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: [...ids, onTrip.id], title: 'Mixed', declared: true } }))
      .toMatchObject({ status: 422, json: { error: expect.stringMatching(/different trips/) } })
    // Nor can a claim for a trip hold expenses that aren't on it.
    expect(await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: ids, title: 'Wrong', tripId: onTrip.tripId, declared: true } }))
      .toMatchObject({ status: 422, json: { error: expect.stringMatching(/not on this trip/) } })
    expect(await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: ids, title: 'Pune visit' } }))
      .toMatchObject({ status: 400, json: { error: expect.stringMatching(/genuine/) } })
    const res = await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: ids, title: 'Pune visit', declared: true } })
    expect(res.status).toBe(201)
    const claim = (res.json as { claim: { id: string; claimNo: string; status: string } }).claim
    expect(claim.claimNo).toMatch(/^EXP\/\d{4}-\d{2}\/00001$/)
    expect(claim.status).toBe('approved')
    // Submitted expenses can no longer be edited, and the claim is not another employee's to read.
    expect((await call(editExpense, { as: me, method: 'PATCH', url: `/api/expenses/${ids[0]}`, params: { id: ids[0] }, body: base })).status).toBe(409)
    expect((await call(claimDetail, { as: colleague, url: `/api/expenses/claims/${claim.id}`, params: { id: claim.id } })).status).toBe(404)
    // An expense already in a claim can't go into another.
    expect((await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: [ids[0]], title: 'Again', declared: true } })).status).toBe(409)

    // The trip's expense, claimed with its trip: the claim takes the trip.
    const tripClaim = await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: [onTrip.id], title: 'Trip', tripId: onTrip.tripId, declared: true } })
    expect(tripClaim.status).toBe(201)
    const tc = (tripClaim.json as { claim: { id: string } }).claim
    expect(await one(db, sql`select trip_id from expense_claims where id = ${tc.id}`)).toEqual({ trip_id: onTrip.tripId })
  })

  it("routes a claim to the company's Expense claims chain and numbers claims without gaps", async () => {
    await exec(db, sql`update clients set expense_approval_mode = 'every_claim' where id = ${me.client_id}`)
    const tmcId = (await one<{ tmc_id: string }>(db, sql`select tmc_id from clients where id = ${me.client_id}`)).tmc_id
    const tpl = await one<{ id: string }>(db, sql`
      insert into approval_chain_templates (tmc_id, name, mode, quorum, tiers)
      values (${tmcId}, 'Finance only', 'sequential', 'any', ${JSON.stringify([{ tier: 1, min_verdict: 'green' }])}::jsonb) returning id`)
    await exec(db, sql`insert into client_default_approval_templates (client_id, category, template_id) values (${me.client_id}, 'expense', ${tpl.id})`)
    await exec(db, sql`insert into approval_tier_approvers (client_id, template_id, tier, approver_type) values (${me.client_id}, ${tpl.id}, 1, 'finance_role')`)

    const item = (await add(me, { ...base, expenseDate: '2026-11-22', amount: 250 })).json as { item: Item }
    const res = await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds: [item.item.id], title: 'Taxi', declared: true } })
    expect(res.status).toBe(201)
    const claim = (res.json as { claim: { id: string; claimNo: string; status: string }; approvalRequired: boolean })
    expect(claim).toMatchObject({ approvalRequired: true, claim: { status: 'submitted', claimNo: expect.stringMatching(/00003$/) } })
    expect(await maybeOne(db, sql`select approver_id from approvals where claim_id = ${claim.claim.id} and status = 'pending'`)).toEqual({ approver_id: finance.id })

    // Withdrawn: the expense is back to unsubmitted, finance's step retired.
    expect((await call(withdrawClaim, { as: me, method: 'POST', url: `/api/expenses/claims/${claim.claim.id}/withdraw`, params: { id: claim.claim.id } })).status).toBe(200)
    expect(await one(db, sql`select line_status, claim_id from expense_items where id = ${item.item.id}`)).toEqual({ line_status: 'draft', claim_id: null })
    expect(await one(db, sql`select status from approvals where claim_id = ${claim.claim.id}`)).toEqual({ status: 'superseded' })
  })

  it('cannot see another company\'s expenses at all', async () => {
    const other = await one<{ id: string }>(db, sql`
      select e.id from employees e join clients c on c.id = e.client_id
      where e.client_id <> ${me.client_id} and e.status = 'active' order by e.created_at limit 1`)
    const mine = await one<{ id: string }>(db, sql`select id from expense_items where employee_id = ${me.id} limit 1`)
    expect((await call(deleteExpense, { as: other, method: 'DELETE', url: `/api/expenses/${mine.id}`, params: { id: mine.id } })).status).toBe(403)
  })
})
