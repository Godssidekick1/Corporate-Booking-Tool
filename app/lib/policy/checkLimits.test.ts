import { describe, it, expect } from 'vitest'
import { checkLimits } from './checkLimits'

describe('checking a policy group’s limits', () => {
  it('refuses what a TMC actually saved: ₹10,000 per expense, ₹200 per month (and the ₹0 per day, now gone, ignored)', () => {
    const problems = checkLimits({ expense_other_item: 10000, expense_other_day: 0, expense_other_month: 200 })
    expect(problems).toHaveLength(1)
    expect(problems[0].keys).toEqual(['expense_other_item', 'expense_other_month'])
    expect(problems[0].section).toBe('Expenses: Other')
    expect(problems[0].message).toMatch(/^Expenses: Other: per expense ₹10,000 is more than per month ₹200/)
  })

  it('refuses ₹0 beside a limit above 0', () => {
    const [p] = checkLimits({ expense_other_item: 0, expense_other_month: 200 })
    expect(p.message).toBe(
      'Expenses: Other: per expense is ₹0, which means nothing can be claimed in this category, so per month ₹200 can never be used. ' +
        'To rule the category out for this band, set both to 0; for no limit, leave a field empty.',
    )
  })

  it('names both values when a limit is below a shorter period’s', () => {
    const [p] = checkLimits({ expense_meals_item: 10000, expense_meals_month: 200 })
    expect(p.message).toBe(
      "Expenses: Meals: per expense ₹10,000 is more than per month ₹200. A limit for a longer period can't be lower than one for a shorter period. Lower the first, or raise the second.",
    )
  })

  it('accepts limits that rise, equal limits, and empty ones', () => {
    expect(checkLimits({ expense_meals_item: 500, expense_meals_month: 20000 })).toEqual([])
    expect(checkLimits({ expense_meals_item: 1500, expense_meals_month: 1500 })).toEqual([])
    expect(checkLimits({ expense_meals_item: 500, expense_meals_month: undefined })).toEqual([])
    expect(checkLimits({})).toEqual([])
  })

  it('accepts ₹0 everywhere: the category ruled out for the band', () => {
    expect(checkLimits({ expense_entertainment_item: 0, expense_entertainment_month: 0 })).toEqual([])
    // One zero alone is a ban too, and fine.
    expect(checkLimits({ expense_entertainment_month: 0 })).toEqual([])
  })

  it('refuses negatives and fractions where a whole number is needed', () => {
    expect(checkLimits({ max_fare_domestic: -1 })[0]).toMatchObject({ keys: ['max_fare_domestic'], message: "Fares: Max domestic fare can't be negative." })
    expect(checkLimits({ advance_booking_days: 2.5 })[0].message).toBe('Routing & timing: Book at least should be a whole number.')
    // A negative is reported once, not again as an ordering problem.
    expect(checkLimits({ expense_fuel_item: -5, expense_fuel_month: 100 })).toHaveLength(1)
  })

  it('refuses a grace of more than 100% of the cap, but not in rupees', () => {
    expect(checkLimits({ fare_grace: 150 })[0].keys).toEqual(['fare_grace'])
    expect(checkLimits({ fare_grace: 150, fare_grace_unit: 0 })).toHaveLength(1)
    expect(checkLimits({ fare_grace: 1500, fare_grace_unit: 1 })).toEqual([])
    expect(checkLimits({ expense_grace: 100 })).toEqual([])
    expect(checkLimits({ expense_grace: 101 })[0].section).toBe('Expenses: general')
  })

  it('refuses a choice that is not one of the field’s', () => {
    expect(checkLimits({ cabin_class_short_haul: 7 })[0].message).toBe('Cabin & airline: Cabin (up to 8 h) is not one of its choices. Pick one again.')
    expect(checkLimits({ expense_alcohol: 2 })).toEqual([])
    expect(checkLimits({ expense_alcohol: 3 })).toHaveLength(1)
  })

  it('ignores keys it does not know and booleans', () => {
    expect(checkLimits({ some_retired_key: -5, red_eye_restricted: true })).toEqual([])
  })
})
