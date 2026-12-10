import { requireUser } from '@/app/lib/auth/session'
import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import * as employees from '@/app/lib/repositories/employees'
import { route } from '@/app/lib/http/handler'
import { decideApproval } from '@/app/lib/approval-engine/decideApproval'

// ── PATCH /api/approvals/[approvalId] ────────────────────────────────────
//   { decision: 'approve' | 'reject', note? }
// One approver's decision on one request: a flight booking, or a whole trip's
// sign-off. The rules (the caller must be the assigned approver; the decision,
// the booking or trip status and the next tier in one transaction) live in
// app/lib/approval-engine/decideApproval.ts, shared with the bulk decision
// (POST /api/approvals/bulk).
// ─────────────────────────────────────────────────────────────────────────────

interface DecisionBody {
  decision?: unknown
  note?: string | null
}

const MAX_NOTE = 1000

export const PATCH = route(async (
  req: NextRequest,
  { params }: { params: Promise<{ approvalId: string }> }
) => {
  const { approvalId } = await params
  const user = await requireUser()

  const caller = await employees.traveller(db, user.id)
  if (!caller) {
    return Response.json({ error: 'Employee record not found' }, { status: 404 })
  }

  const body = await req.json().catch(() => ({})) as DecisionBody
  const { decision } = body
  if (decision !== 'approve' && decision !== 'reject') {
    return Response.json({ error: 'decision must be "approve" or "reject"' }, { status: 400 })
  }
  // The note goes to the traveller: text, and not a document.
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return Response.json({ error: 'The note must be text.' }, { status: 400 })
  }
  const note = body.note?.trim() || null
  if (note && note.length > MAX_NOTE) {
    return Response.json({ error: `The note can be at most ${MAX_NOTE} characters.` }, { status: 400 })
  }

  const result = await decideApproval(caller.id, approvalId, decision, note, user.id)
  return Response.json(result.body, { status: result.status })
})
