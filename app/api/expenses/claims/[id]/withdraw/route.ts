import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db, transaction } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'
import * as approvals from '@/app/lib/repositories/approvals'
import * as audit from '@/app/lib/repositories/audit'
import { expenseCaller } from '@/app/lib/expenses/access'

// ── POST /api/expenses/claims/[id]/withdraw ──────────────────────────────────
// The employee takes back a claim nobody has decided yet: its expenses become
// unsubmitted again (to fix and claim later), and its waiting approvals are
// retired so they leave the approvers' queues. Once any line is decided: 409.
// ─────────────────────────────────────────────────────────────────────────────

export const POST = route(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })
  const { id } = await params
  const claim = isUuid(id) ? await expenses.claim(db, caller.me.client_id, id) : null
  if (!claim || claim.employee_id !== caller.me.id) return Response.json({ error: 'Claim not found' }, { status: 404 })

  const done = await transaction(async tx => {
    if (!(await expenses.withdraw(tx, caller.me.client_id, caller.me.id, id))) return false
    await approvals.supersedePendingForClaim(tx, id)
    await audit.append(tx, {
      action: 'expense_claim.withdrawn', entityType: 'expense_claim', entityId: id, userId: user.id, clientId: caller.me.client_id,
      metadata: { claim_no: claim.claim_no },
    })
    return true
  })
  return done
    ? Response.json({ ok: true })
    : Response.json({ error: 'This claim has already been decided, so it can no longer be withdrawn.' }, { status: 409 })
})
