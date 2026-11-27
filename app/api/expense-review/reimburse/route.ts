import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db, transaction } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import * as audit from '@/app/lib/repositories/audit'
import { expenseCaller, canReimburse } from '@/app/lib/expenses/access'
import { todayIst } from '@/app/lib/expenses/today'

// ── POST /api/expense-review/reimburse ───────────────────────────────────────
//   { claimIds: string[], date: 'yyyy-mm-dd', mode, ref? }
// Finance marks approved claims as paid back. The money moves outside this
// app (bank transfer, payroll, cash): nothing here pays anyone, and no bank
// account numbers are stored. Only approved or partly approved claims of the
// company change; the answer says how many did.
// ─────────────────────────────────────────────────────────────────────────────

const MODES = ['bank_transfer', 'payroll', 'cash', 'other'] as const

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  if (!canReimburse(caller.me)) return Response.json({ error: 'Only finance and admins mark claims as paid back.' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const claimIds = Array.isArray(body?.claimIds) ? [...new Set(body.claimIds.filter((x): x is string => typeof x === 'string' && isUuid(x)))] : []
  if (!claimIds.length) return Response.json({ error: 'Pick the claims that were paid back.' }, { status: 400 })
  const date = typeof body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : null
  if (!date || date > todayIst()) return Response.json({ error: "Enter the date it was paid (not in the future)." }, { status: 400 })
  const mode = MODES.find(m => m === body?.mode)
  if (!mode) return Response.json({ error: 'Pick how it was paid: bank transfer, payroll, cash or other.' }, { status: 400 })
  const ref = typeof body?.ref === 'string' && body.ref.trim() ? body.ref.trim() : null
  if (ref && ref.length > 60) return Response.json({ error: 'The reference can be at most 60 characters.' }, { status: 400 })

  const updated = await transaction(async tx => {
    const n = await expenses.markReimbursed(tx, caller.me.client_id, claimIds, { date, mode, ref, by: user.id })
    await audit.append(tx, {
      action: 'expense_claim.reimbursed', entityType: 'expense_claim', entityId: claimIds[0], userId: user.id, clientId: caller.me.client_id,
      metadata: { claims: claimIds, marked: n, date, mode, ref },
    })
    return n
  })
  return Response.json({ ok: true, marked: updated, skipped: claimIds.length - updated })
})
