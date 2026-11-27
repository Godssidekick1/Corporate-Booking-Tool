import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import * as expenses from '@/app/lib/repositories/expenses'

// ── GET /api/expenses/receipts/[id] ──────────────────────────────────────────
// The receipt file, shown inline (the reviewer always sees the bill beside
// what was submitted). Only for the employee who uploaded it, an approver
// asked to decide its claim, and the company's finance and admins. Anyone
// else, or another company's receipt: "not found". Works whether or not the
// company currently has expenses on, so old claims stay reviewable.
// ─────────────────────────────────────────────────────────────────────────────

export const GET = route(async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser()
  const me = await expenses.callerRowAnyState(db, user.id)
  const { id } = await params
  if (!me || !isUuid(id) || !(await expenses.mayViewReceipt(db, me.client_id, id, me))) {
    return Response.json({ error: 'Receipt not found' }, { status: 404 })
  }
  const file = await expenses.receiptFile(db, me.client_id, id)
  if (!file) return Response.json({ error: 'Receipt not found' }, { status: 404 })
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': file.content_type,
      'Content-Disposition': `inline; filename="${file.filename.replace(/"/g, '')}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
