import { describe, it, expect, beforeAll } from 'vitest'
import { db } from '@/app/lib/db'
import { sql, one, exec } from '@/app/lib/db/sql'
import { GET, PUT } from '@/app/api/settings/expenses/route'
import { GET as overview, POST as addExpense } from '@/app/api/expenses/route'
import { call } from '../harness/call'
import { actors, type Actors } from '../harness/actors'
import { resetDatabase } from '../harness/db'

// ── Settings › Expenses (company admins) ─────────────────────────────────────
// Only the company's admins change it; a category switched off can't be
// picked; the company's own category can; GL codes are kept for the export.
// ─────────────────────────────────────────────────────────────────────────────

const HAS_DB = Boolean(process.env.DATABASE_URL)
const d = HAS_DB ? describe : describe.skip

d('expense settings', () => {
  let a: Actors
  let admin: { id: string; client_id: string }
  let employee: { id: string }

  beforeAll(async () => {
    await resetDatabase()
    a = await actors()
    admin = { id: a.corpAdmin.id, client_id: a.corpAdmin.client_id! }
    employee = await one(db, sql`
      select id from employees where client_id = ${admin.client_id} and role = 'employee' and status = 'active' order by created_at, id limit 1`)
    await exec(db, sql`update clients set expenses_enabled = true where id = ${admin.client_id}`)
  })

  it('is for the company admins only', async () => {
    expect((await call(GET, { as: employee, url: '/api/settings/expenses' })).status).toBe(403)
    expect((await call(PUT, { as: a.tmcAdmin, method: 'PUT', url: '/api/settings/expenses', body: { categories: [] } })).status).toBe(403)
    const res = await call(GET, { as: admin, url: '/api/settings/expenses' })
    expect(res.status).toBe(200)
    expect((res.json as { travelDesk: { enabled: boolean } }).travelDesk.enabled).toBe(true)
  })

  it('switches a category off, adds its own, and keeps GL codes', async () => {
    const put = (categories: object[]) => call(PUT, { as: admin, method: 'PUT', url: '/api/settings/expenses', body: { categories } })
    expect(await put([{ name: '' }])).toMatchObject({ status: 400 })
    expect(await put([{ code: 'meals', glCode: '6430-01', active: false }, { name: 'Trade-show passes', glCode: '6600-04', active: true }])).toMatchObject({ status: 200 })

    const cats = ((await call(GET, { as: admin, url: '/api/settings/expenses' })).json as { categories: { code: string; glCode: string | null; active: boolean }[] }).categories
    expect(cats.find(c => c.code === 'meals')).toMatchObject({ glCode: '6430-01', active: false })
    expect(cats.find(c => c.code === 'own_trade_show_passes')).toMatchObject({ glCode: '6600-04', active: true })

    // The employee no longer sees Meals, and can't use it; the company's own category works.
    const mine = (await call(overview, { as: employee, url: '/api/expenses' })).json as { categories: { code: string }[] }
    expect(mine.categories.map(c => c.code)).not.toContain('meals')
    expect(mine.categories.map(c => c.code)).toContain('own_trade_show_passes')
    const base = { expenseDate: '2026-11-20', amount: 300 }
    expect((await call(addExpense, { as: employee, method: 'POST', url: '/api/expenses', body: { ...base, categoryCode: 'meals' } })).status).toBe(422)
    expect((await call(addExpense, { as: employee, method: 'POST', url: '/api/expenses', body: { ...base, categoryCode: 'own_trade_show_passes' } })).status).toBe(201)
  })
})
