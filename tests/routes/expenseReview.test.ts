import { describe, it, expect, beforeAll } from 'vitest'
import { db } from '@/app/lib/db'
import { sql, one, exec, many } from '@/app/lib/db/sql'
import { POST as addExpense } from '@/app/api/expenses/route'
import { POST as submitClaim } from '@/app/api/expenses/claims/route'
import { GET as claimDetail } from '@/app/api/expenses/claims/[id]/route'
import { GET as reviewList } from '@/app/api/expense-review/route'
import { GET as reviewClaim } from '@/app/api/expense-review/claims/[id]/route'
import { POST as decide } from '@/app/api/expense-review/claims/[id]/decide/route'
import { POST as reimburse } from '@/app/api/expense-review/reimburse/route'
import { GET as exportCsv } from '@/app/api/expense-review/export/route'
import { PATCH as decideApproval } from '@/app/api/approvals/[approvalId]/route'
import * as approvals from '@/app/lib/repositories/approvals'
import { GET as corporateReport } from '@/app/api/reports/[report]/route'
import { call } from '../harness/call'
import { actors, type Actors } from '../harness/actors'
import { resetDatabase } from '../harness/db'

// ── Expense review: finance's side ───────────────────────────────────────────
// Proven here: only finance and the expense approvers reach it; a claim waits
// on its chain's approver; every line must be decided and a rejected line
// needs a reason; partly approved claims carry the approved total; nobody
// decides their own claim; only finance and admins mark claims paid back;
// claim steps stay out of the flight/trip approvals queue and its route.
// ─────────────────────────────────────────────────────────────────────────────

const HAS_DB = Boolean(process.env.DATABASE_URL)
const d = HAS_DB ? describe : describe.skip

d('expense review', () => {
  let a: Actors
  let me: { id: string; client_id: string }
  let colleague: { id: string }
  let finance: { id: string }
  let claimId: string
  let itemIds: string[]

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
    await exec(db, sql`update clients set expenses_enabled = true, expense_approval_mode = 'every_claim' where id = ${me.client_id}`)
    const tmcId = (await one<{ tmc_id: string }>(db, sql`select tmc_id from clients where id = ${me.client_id}`)).tmc_id
    const tpl = await one<{ id: string }>(db, sql`
      insert into approval_chain_templates (tmc_id, name, mode, quorum, tiers)
      values (${tmcId}, 'Finance only', 'sequential', 'any', ${JSON.stringify([{ tier: 1, min_verdict: 'green' }])}::jsonb) returning id`)
    await exec(db, sql`insert into client_default_approval_templates (client_id, category, template_id) values (${me.client_id}, 'expense', ${tpl.id})`)
    await exec(db, sql`insert into approval_tier_approvers (client_id, template_id, tier, approver_type) values (${me.client_id}, ${tpl.id}, 1, 'finance_role')`)

    itemIds = []
    // The café bill is a GST invoice (synthetic GSTIN): it should reach the GST input tax credit report.
    const gst = { vendorGstin: '29AAACX1234A1ZT', invoiceNo: 'CC/1182', taxableValue: 348.57, cgst: 8.71, sgst: 8.72 }
    for (const [merchant, amount, extra] of [['Corner Cafe', 366, gst], ['Blue Dart', 418, {}]] as const) {
      const r = await call(addExpense, { as: me, method: 'POST', url: '/api/expenses', body: { categoryCode: 'meals', expenseDate: '2026-11-20', amount, merchant, ...extra } })
      itemIds.push((r.json as { item: { id: string } }).item.id)
    }
    const res = await call(submitClaim, { as: me, method: 'POST', url: '/api/expenses/claims', body: { itemIds, title: 'Week 47', declared: true } })
    claimId = (res.json as { claim: { id: string } }).claim.id
  })

  it('is for finance and the expense approvers only', async () => {
    expect((await call(reviewList, { as: colleague, url: '/api/expense-review' })).status).toBe(403)
    const list = await call(reviewList, { as: finance, url: '/api/expense-review?tab=approve' })
    expect(list.status).toBe(200)
    expect((list.json as { claims: { id: string }[] }).claims.map(c => c.id)).toContain(claimId)
    expect((await call(reviewClaim, { as: colleague, url: `/api/expense-review/claims/${claimId}`, params: { id: claimId } })).status).toBe(404)
  })

  it("shows the reviewer every line with its stored checks", async () => {
    const res = await call(reviewClaim, { as: finance, url: `/api/expense-review/claims/${claimId}`, params: { id: claimId } })
    expect(res.status).toBe(200)
    const body = res.json as { canDecide: boolean; lines: { id: string; risk: unknown; checks: unknown }[] }
    expect(body.canDecide).toBe(true)
    expect(body.lines).toHaveLength(2)
    expect(body.lines[0]).toHaveProperty('risk')
  })

  it('keeps claim steps out of the flight and trip approvals queue', async () => {
    const step = await one<{ id: string }>(db, sql`select id from approvals where claim_id = ${claimId}`)
    expect((await approvals.pendingFor(db, finance.id, { from: 0, to: 50 }, { now: '2026-01-01T00:00:00', soon: '2026-01-03T00:00:00' })).rows.map(r => r.id)).not.toContain(step.id)
    expect(await call(decideApproval, { as: finance, method: 'PATCH', url: `/api/approvals/${step.id}`, params: { approvalId: step.id }, body: { decision: 'approve' } }))
      .toMatchObject({ status: 409, json: { error: expect.stringMatching(/Expense review/) } })
  })

  it('needs every line decided, and a reason for each rejection', async () => {
    const post = (as: { id: string }, body: object) => call(decide, { as, method: 'POST', url: `/api/expense-review/claims/${claimId}/decide`, params: { id: claimId }, body })
    expect(await post(finance, { lines: [{ itemId: itemIds[0], approve: true }] })).toMatchObject({ status: 400, json: { error: expect.stringMatching(/every line/) } })
    expect(await post(finance, { lines: [{ itemId: itemIds[0], approve: true }, { itemId: itemIds[1], approve: false }] }))
      .toMatchObject({ status: 400, json: { error: expect.stringMatching(/reason/) } })
    // The claimant can't decide their own claim; a colleague isn't asked.
    expect((await post(me, { lines: [] })).status).toBe(403)
    expect((await post(colleague, { lines: itemIds.map(i => ({ itemId: i, approve: true })) })).status).toBe(403)

    const res = await post(finance, { lines: [{ itemId: itemIds[0], approve: true }, { itemId: itemIds[1], approve: false, reason: 'Same courier receipt as last month' }] })
    expect(res).toMatchObject({ status: 200, json: { status: 'partly_approved', totalApproved: 366 } })
    // The employee sees the reason on their claim.
    const mine = await call(claimDetail, { as: me, url: `/api/expenses/claims/${claimId}`, params: { id: claimId } })
    expect((mine.json as { lines: { rejectReason: string | null }[] }).lines.map(l => l.rejectReason)).toContain('Same courier receipt as last month')
    // Decided once only.
    expect((await post(finance, { lines: itemIds.map(i => ({ itemId: i, approve: true })) })).status).toBe(409)
  })

  it('gives finance the claims to pay as CSV, for payroll and for the accounts', async () => {
    expect((await call(exportCsv, { as: me, url: '/api/expense-review/export?type=payroll' })).status).toBe(403)
    const payroll = await call(exportCsv, { as: finance, url: '/api/expense-review/export?type=payroll' })
    expect(payroll.status).toBe(200)
    const claimNo = (await one<{ claim_no: string }>(db, sql`select claim_no from expense_claims where id = ${claimId}`)).claim_no
    expect(String(payroll.json)).toContain(claimNo)
    expect(String(payroll.json)).toContain('366')
    const accounts = String((await call(exportCsv, { as: finance, url: '/api/expense-review/export?type=accounting' })).json)
    // Only the approved line, not the rejected one.
    expect(accounts).toContain('Corner Cafe')
    expect(accounts).not.toContain('Blue Dart')
  })

  it('only finance and admins mark claims paid back', async () => {
    const body = { claimIds: [claimId], date: '2026-11-26', mode: 'bank_transfer', ref: 'UTR123' }
    expect((await call(reimburse, { as: me, method: 'POST', url: '/api/expense-review/reimburse', body })).status).toBe(403)
    expect(await call(reimburse, { as: finance, method: 'POST', url: '/api/expense-review/reimburse', body: { ...body, date: '2099-01-01' } })).toMatchObject({ status: 400 })
    expect(await call(reimburse, { as: finance, method: 'POST', url: '/api/expense-review/reimburse', body })).toMatchObject({ status: 200, json: { marked: 1, skipped: 0 } })
    expect(await one(db, sql`select status, reimbursement_ref from expense_claims where id = ${claimId}`)).toEqual({ status: 'reimbursed', reimbursement_ref: 'UTR123' })
    // Paying twice changes nothing.
    expect(await call(reimburse, { as: finance, method: 'POST', url: '/api/expense-review/reimburse', body })).toMatchObject({ json: { marked: 0, skipped: 1 } })
    const audit = await many<{ action: string }>(db, sql`select action from audit_log where entity_type = 'expense_claim' order by created_at`)
    expect(audit.map(r => r.action)).toEqual(expect.arrayContaining(['expense_claim.submitted', 'expense_claim.decided', 'expense_claim.reimbursed']))
  })
})

d('expense reports', () => {
  it('count what finance approved and paid back, and list GST invoices for input tax credit', async () => {
    const a = await actors()
    const clientId = a.employee!.client_id!
    const finance = await one<{ id: string }>(db, sql`select id from employees where client_id = ${clientId} and role = 'finance' order by created_at limit 1`)
    const range = 'from=2026-11-01&to=2026-11-30'
    const exp = await call(corporateReport, { as: finance, url: `/api/reports/expenses?${range}`, params: { report: 'expenses' } })
    expect(exp.status).toBe(200)
    const report = (exp.json as { report: { headline: { label: string; value: unknown }[] } }).report
    const tile = (label: string) => report.headline.find(t => t.label === label)?.value
    expect(tile('Approved')).toBe(366)
    expect(tile('Rejected')).toBe(418)
    expect(tile('Paid back')).toBe(366)

    const gst = await call(corporateReport, { as: finance, url: `/api/reports/gst?${range}`, params: { report: 'gst' } })
    const rows = (gst.json as { report: { tables: { rows: Record<string, unknown>[] }[] } }).report.tables[0].rows
    expect(rows).toEqual([expect.objectContaining({ gstin: '29AAACX1234A1ZT', invoice: 'CC/1182', taxable: 348.57, cgst: 8.71, sgst: 8.72 })])
  })
})
