import { requireUser } from '@/app/lib/auth/session'
import { NextRequest } from 'next/server'
import { db } from '@/app/lib/db'
import * as employees from '@/app/lib/repositories/employees'
import * as approvals from '@/app/lib/repositories/approvals'
import { route } from '@/app/lib/http/handler'
import { isUuid } from '@/app/lib/book/bookingActor'
import { decideApproval } from '@/app/lib/approval-engine/decideApproval'
import { bulkRefusal } from '@/app/lib/approval-engine/bulkDecision'
import { localIst } from '@/app/lib/approval-engine/queueFilter'

// ── POST /api/approvals/bulk ─────────────────────────────────────────────
//   { approvalIds: string[], decision: 'approve' | 'reject', note? }
// Several of the caller's requests decided at once (user, 2026-12-09: a
// manager with hundreds waiting). Each is decided exactly as one click would
// decide it (app/lib/approval-engine/decideApproval.ts): the caller must be
// its approver, and each has its own transaction, so one failure never undoes
// or blocks the others. The answer says what happened to each.
//
// What bulk will not do (app/lib/approval-engine/bulkDecision.ts):
//   approve  an out-of-policy request (it needs looking at on its own), or a
//            flight that has already left (nothing can be booked)
//   reject   without a note: the travellers are told why
// At most 50 at a time.
// ─────────────────────────────────────────────────────────────────────────────

const MAX = 50
const MAX_NOTE = 1000

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await employees.traveller(db, user.id)
  if (!caller) return Response.json({ error: 'Employee record not found' }, { status: 404 })

  const body = await req.json().catch(() => null) as { approvalIds?: unknown; decision?: unknown; note?: unknown } | null
  const decision = body?.decision
  if (decision !== 'approve' && decision !== 'reject') {
    return Response.json({ error: 'decision must be "approve" or "reject"' }, { status: 400 })
  }
  const ids = Array.isArray(body?.approvalIds) ? [...new Set(body.approvalIds.filter((x): x is string => typeof x === 'string' && isUuid(x)))] : []
  if (ids.length === 0) return Response.json({ error: 'Pick at least one request.' }, { status: 400 })
  if (ids.length > MAX) return Response.json({ error: `At most ${MAX} requests at a time.` }, { status: 400 })
  if (body?.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return Response.json({ error: 'The note must be text.' }, { status: 400 })
  }
  const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim() : null
  if (note && note.length > MAX_NOTE) return Response.json({ error: `The note can be at most ${MAX_NOTE} characters.` }, { status: 400 })
  if (decision === 'reject' && !note) {
    return Response.json({ error: 'Say why, for rejecting several at once: each traveller reads it.' }, { status: 400 })
  }

  // What each request is, for the rules above. Decided one by one, in order.
  const now = localIst(Date.now())
  const facts = new Map((await approvals.bulkFacts(db, ids)).map(f => [f.id, f]))
  const results: { approvalId: string; ok: boolean; error?: string }[] = []
  for (const id of ids) {
    const f = facts.get(id)
    const refusal = f ? bulkRefusal(decision, { verdict: f.verdict, departs: f.departs }, now) : null
    if (refusal) { results.push({ approvalId: id, ok: false, error: refusal }); continue }
    const r = await decideApproval(caller.id, id, decision, note, user.id, ids.length)
    results.push({ approvalId: id, ok: r.body.ok, ...(r.body.ok ? {} : { error: r.body.error }) })
  }

  const done = results.filter(r => r.ok).length
  return Response.json({ ok: true, done, skipped: results.length - done, results })
})
