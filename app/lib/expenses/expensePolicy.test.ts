import { describe, it, expect } from 'vitest'
import { checkExpense, worstVerdict, type ExpenseToCheck } from './expensePolicy'
import { suggestCategory } from './categories'
import { ALL_FIELDS } from '@/app/lib/policy/fields'

const company = { receiptRequiredAbove: 50000, maxAgeDays: 60, today: '2026-11-27' }
const meal = (over: Partial<ExpenseToCheck> = {}): ExpenseToCheck => ({
  category: 'entertainment', amount: 128400, date: '2026-11-23', hasReceipt: true, sameMonth: 0, ...over,
})

describe('expense policy', () => {
  it('is within policy with no limits set', () => {
    expect(checkExpense(meal(), {}, company)).toEqual({ verdict: 'green', flags: [] })
  })

  it('needs approval over a limit but within the grace, and is out of policy beyond it', () => {
    const limits = { expense_entertainment_item: 1000, expense_grace: 50, expense_grace_unit: 0 }
    expect(checkExpense(meal(), limits, company).verdict).toBe('amber')
    expect(checkExpense(meal({ amount: 160000 }), limits, company).verdict).toBe('red')
    // Grace in rupees.
    expect(checkExpense(meal(), { expense_entertainment_item: 1000, expense_grace: 200, expense_grace_unit: 1 }, company).verdict).toBe('red')
    expect(checkExpense(meal(), { expense_entertainment_item: 1000 }, company).verdict).toBe('red')
  })

  it('counts the month limit with the other expenses', () => {
    const limits = { expense_conveyance_month: 1500 }
    expect(checkExpense(meal({ category: 'conveyance', amount: 41200, sameMonth: 120000 }), limits, company).flags[0]).toMatchObject({ code: 'over_month', verdict: 'red' })
    expect(checkExpense(meal({ category: 'conveyance', amount: 41200, sameMonth: 50000 }), limits, company).verdict).toBe('green')
  })

  it('no longer reads a per-day limit saved before', () => {
    expect(checkExpense(meal({ category: 'conveyance', amount: 41200 }), { expense_conveyance_day: 100 }, company).verdict).toBe('green')
  })

  it("asks for a receipt above the group's limit, else the company's", () => {
    expect(checkExpense(meal({ hasReceipt: false, amount: 60000 }), {}, company).flags[0]).toMatchObject({ code: 'no_receipt', verdict: 'red' })
    expect(checkExpense(meal({ hasReceipt: false, amount: 40000 }), {}, company).verdict).toBe('green')
    expect(checkExpense(meal({ hasReceipt: false, amount: 40000 }), { expense_receipt_above: 0 }, company).verdict).toBe('red')
  })

  it('is out of policy when older than the company allows', () => {
    expect(checkExpense(meal({ date: '2026-09-01' }), {}, company).flags.map(f => f.code)).toEqual(['too_old'])
  })

  it('takes the worst line for a claim', () => {
    expect(worstVerdict(['green', 'amber'])).toBe('amber')
    expect(worstVerdict(['green', 'red', 'amber'])).toBe('red')
    expect(worstVerdict([])).toBe('green')
  })

  it('has a policy field for every limit key it reads', () => {
    const keys = new Set(ALL_FIELDS.map(f => f.key))
    for (const k of ['expense_grace', 'expense_grace_unit', 'expense_receipt_above', 'expense_meals_item', 'expense_conveyance_month', 'expense_other_month']) {
      expect(keys.has(k), k).toBe(true)
    }
  })
})

describe('category suggestion', () => {
  it('suggests from keywords, and prefers what finance approved before', () => {
    expect(suggestCategory('Uber', '')).toEqual({ code: 'conveyance', why: 'keywords' })
    expect(suggestCategory('Toit Brewpub', '')).toEqual({ code: 'entertainment', why: 'keywords' })
    expect(suggestCategory('Corner Cafe', '')).toEqual({ code: 'meals', why: 'keywords' })
    expect(suggestCategory('Corner Cafe', '', { cornercafe: { entertainment: 3, meals: 1 } })).toEqual({ code: 'entertainment', why: 'learned' })
    expect(suggestCategory('Acme Pvt Ltd', '')).toBeNull()
  })
})
