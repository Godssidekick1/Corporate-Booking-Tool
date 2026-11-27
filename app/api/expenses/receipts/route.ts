import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as expenses from '@/app/lib/repositories/expenses'
import { expenseCaller } from '@/app/lib/expenses/access'
import { inspectUpload, MAX_BYTES, safeFilename } from '@/app/lib/expenses/inspectUpload'

// ── POST /api/expenses/receipts ──────────────────────────────────────────────
// Uploads one receipt (multipart, field `file`): PDF, JPG or PNG by its own
// bytes, at most 5 MB. The server works out the hash, the perceptual hash and
// the file's evidence itself (app/lib/expenses/inspectUpload.ts). The browser
// may send `quality` (the photo gate's report, JSON) to be kept beside it.
// The receipt is attached to an expense when the expense is saved.
// ─────────────────────────────────────────────────────────────────────────────

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const caller = await expenseCaller(db, user.id)
  if (!caller.ok) return Response.json({ error: caller.error }, { status: caller.status })

  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!file || typeof file === 'string') return Response.json({ error: 'Choose a receipt to upload.' }, { status: 400 })
  if (file.size === 0) return Response.json({ error: 'That file is empty.' }, { status: 400 })
  if (file.size > MAX_BYTES) return Response.json({ error: 'That file is over 5 MB. Upload a smaller copy.' }, { status: 413 })

  const bytes = Buffer.from(await file.arrayBuffer())
  const inspected = await inspectUpload(bytes)
  if (!inspected) return Response.json({ error: 'Upload a JPG, PNG or PDF.' }, { status: 415 })

  let quality: unknown = null
  const q = form?.get('quality')
  if (typeof q === 'string' && q.length <= 4000) {
    try { quality = JSON.parse(q) } catch { quality = null }
  }

  const saved = await expenses.addReceipt(db, {
    clientId: caller.me.client_id, employeeId: caller.me.id, filename: safeFilename(file.name, inspected.contentType),
    contentType: inspected.contentType, bytes, sha256: inspected.sha256, phash: inspected.phash, evidence: inspected.evidence, quality,
  })
  return Response.json({ receipt: { id: saved.id, contentType: inspected.contentType } }, { status: 201 })
})
