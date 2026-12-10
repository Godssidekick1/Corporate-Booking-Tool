import { describe, it, expect } from 'vitest'
import { ruleChanges, type RuleValue } from './ruleChanges'

const r = (limit_key: string, v: Partial<RuleValue>): RuleValue =>
  ({ travel_type: 'domestic', limit_key, limit_value: null, limit_bool: null, limit_list: null, ...v })

describe('ruleChanges', () => {
  it('lists only the limits whose value changed, added or went', () => {
    const before = [r('max_fare', { limit_value: '10000' }), r('allow_business', { limit_bool: false }), r('blocked_airlines', { limit_list: ['AI'] })]
    const after = [r('max_fare', { limit_value: 12000 }), r('allow_business', { limit_bool: false }), r('advance_days', { limit_value: 7 })]
    expect(ruleChanges(before, after)).toEqual({
      'domestic/advance_days': { from: null, to: 7 },
      'domestic/blocked_airlines': { from: ['AI'], to: null },
      'domestic/max_fare': { from: 10000, to: 12000 },
    })
  })

  it('a first version lists every limit; an unchanged save lists none', () => {
    const rules = [r('max_fare', { limit_value: 5000 })]
    expect(ruleChanges([], rules)).toEqual({ 'domestic/max_fare': { from: null, to: 5000 } })
    expect(ruleChanges(rules, [r('max_fare', { limit_value: '5000' })])).toEqual({})
  })
})
