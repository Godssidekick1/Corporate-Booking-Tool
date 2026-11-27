import { NextRequest } from 'next/server'
import { requireUser } from '@/app/lib/auth/session'
import { db } from '@/app/lib/db'
import { route } from '@/app/lib/http/handler'
import * as employees from '@/app/lib/repositories/employees'
import * as expenses from '@/app/lib/repositories/expenses'
import { EXPENSE_CATEGORIES, isDefaultCategory } from '@/app/lib/expenses/categories'

// ── /api/settings/expenses ───────────────────────────────────────────────────
// The company admin's own expense settings (Settings › Expenses; company
// admins only, user 2026-11-27): which categories are in use, each one's GL
// code for the accounts export, and the company's own extra categories.
// What the travel desk sets (expenses on or off, the receipt limit, how old
// an expense may be, who approves claims, the limits per band) is shown here
// read-only.
//
//   GET  the categories with their settings, and the travel desk's switches
//   PUT  { categories: [{ code?, name?, glCode, active }] }  (a new own
//        category has a name and no code; its code is made from the name)
// ─────────────────────────────────────────────────────────────────────────────

async function admin(userId: string) {
  const caller = await employees.clientScope(db, userId)
  if (!caller?.client_id || caller.role !== 'admin') return null
  return { clientId: caller.client_id }
}

export const GET = route(async () => {
  const user = await requireUser()
  const me = await admin(user.id)
  if (!me) return Response.json({ error: 'Only your company’s admins can see this' }, { status: 403 })
  const [own, settings] = await Promise.all([expenses.clientCategories(db, me.clientId), expenses.clientExpenseSettings(db, me.clientId)])
  const byCode = new Map(own.map(c => [c.code, c]))
  return Response.json({
    travelDesk: settings && {
      enabled: settings.expenses_enabled, receiptRequiredAbove: Number(settings.expense_receipt_required_above),
      maxAgeDays: settings.expense_max_age_days, approvalMode: settings.expense_approval_mode,
    },
    categories: [
      ...EXPENSE_CATEGORIES.map(c => ({ code: c.code, name: c.name, icon: c.icon, own: false, glCode: byCode.get(c.code)?.gl_code ?? null, active: byCode.get(c.code)?.active ?? true })),
      ...own.filter(c => !isDefaultCategory(c.code)).map(c => ({ code: c.code, name: c.name ?? c.code, icon: 'dots', own: true, glCode: c.gl_code, active: c.active })),
    ],
  })
})

export const PUT = route(async (req: NextRequest) => {
  const user = await requireUser()
  const me = await admin(user.id)
  if (!me) return Response.json({ error: 'Only your company’s admins can change this' }, { status: 403 })
  const body = (await req.json().catch(() => null)) as { categories?: unknown } | null
  const list = Array.isArray(body?.categories) ? body.categories : null
  if (!list || list.length > 60) return Response.json({ error: 'Send the categories as a list (at most 60).' }, { status: 400 })

  const existing = new Set((await expenses.clientCategories(db, me.clientId)).map(c => c.code))
  const rows: expenses.ClientCategory[] = []
  for (const raw of list as Record<string, unknown>[]) {
    const glCode = typeof raw.glCode === 'string' && raw.glCode.trim() ? raw.glCode.trim() : null
    if (glCode && glCode.length > 30) return Response.json({ error: 'A GL code can be at most 30 characters.' }, { status: 400 })
    const active = raw.active !== false
    let code = typeof raw.code === 'string' ? raw.code : ''
    let name: string | null = null
    if (code && isDefaultCategory(code)) {
      rows.push({ code, name: null, gl_code: glCode, active })
      continue
    }
    name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ') : ''
    if (!name || name.length > 60) return Response.json({ error: 'Give each of your own categories a name (at most 60 characters).' }, { status: 400 })
    if (code && !existing.has(code)) return Response.json({ error: 'One of the categories was not found. Refresh and try again.' }, { status: 400 })
    if (!code) {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'category'
      code = `own_${slug}`
      if (rows.some(r => r.code === code) || existing.has(code)) return Response.json({ error: `You already have a category called “${name}”.` }, { status: 409 })
    }
    rows.push({ code, name, gl_code: glCode, active })
  }
  for (const r of rows) await expenses.saveClientCategory(db, me.clientId, r)
  return Response.json({ ok: true })
})
