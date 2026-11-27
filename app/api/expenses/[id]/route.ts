import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import { expenseCaller } from '@/app/lib/expenses/access'
import { parseItem } from '@/app/lib/expenses/itemInput'
import { saveItem } from '@/app/lib/expenses/saveItem'
import { todayIst } from '@/app/lib/expenses/today'
import { employeeItem } from '@/app/lib/expenses/views'

// ── PATCH /api/expenses/[id] ─────────────────────────────────────────────────
// Edits one of the employee's own unsubmitted expenses (the whole expense is
// sent, as on add). Once it is in a claim it can no longer change: 409.
//
// ── DELETE /api/expenses/[id] ────────────────────────────────────────────────
// Removes one of the employee's own unsubmitted expenses, and its receipt.
// Someone else's expense, or a submitted one, is "not found".
// ─────────────────────────────────────────────────────────────────────────────

type Ctx = { params: Promise<{ id: string }> }

export const PATCH = route(async (req: NextRequest, { params }: Ctx) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const { id } = await params

  const existing = isUuid(id) ? await expenses.item(db, caller.me.client_id, id) : null
  if (!existing || existing.employee_id !== caller.me.id) return Response.json({ error: 'Expense not found' }, { status: 404 })
  if (existing.line_status !== 'draft') return Response.json({ error: 'This expense is already in a claim and can no longer be changed.' }, { status: 409 })

  const parsed = parseItem(await req.json().catch(() => null), todayIst())
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

  const saved = await saveItem(db, caller.me, parsed.item, existing)
  if (!saved.ok) return Response.json({ error: saved.error }, { status: saved.status })
  return Response.json({ item: employeeItem(saved.item) })
})

export const DELETE = route(async (_req: NextRequest, { params }: Ctx) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const { id } = await params
  const gone = isUuid(id) && (await expenses.deleteDraft(db, caller.me.client_id, caller.me.id, id))
  return gone ? Response.json({ ok: true }) : Response.json({ error: 'Expense not found' }, { status: 404 })
})
