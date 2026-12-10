import { describe, it, expect } from 'vitest'
import { AUDIT_ACTIONS, isAuditAction, scrubMetadata } from './actions'

describe('audit actions', () => {
  it('every code is category.verb, and only the operator reads platform events', () => {
    for (const [code, def] of Object.entries(AUDIT_ACTIONS)) {
      expect(code, code).toMatch(/^[a-z_]+\.[a-z_]+$/)
      if (code.startsWith('platform.')) expect(def.visibility, code).toBe('platform')
    }
  })

  it('failed and refused sign-ins, lockouts and denials are alerts', () => {
    for (const code of ['auth.signin_failed', 'auth.signin_refused', 'auth.locked_out', 'access.denied'] as const) {
      expect(AUDIT_ACTIONS[code].severity, code).toBe('alert')
    }
  })

  it('the company sees the desk overriding its policy', () => {
    expect(AUDIT_ACTIONS['booking.desk_override'].visibility).toBe('client')
  })

  it('knows its own codes and nothing else', () => {
    expect(isAuditAction('approval.decided')).toBe(true)
    expect(isAuditAction('approval.decide')).toBe(false)
    expect(isAuditAction('toString')).toBe(false)
  })
})

describe('scrubMetadata', () => {
  it('drops secrets at any depth, keeps whether one changed', () => {
    expect(scrubMetadata({
      route: 'DEL-GOI', password: 'hunter2', password_changed: true,
      nested: { api_token: 'abc', passport_number: 'Z123', note: 'ok' },
      list: [{ secret: 's', keep: 1 }],
    })).toEqual({
      route: 'DEL-GOI', password_changed: true,
      nested: { note: 'ok' },
      list: [{ keep: 1 }],
    })
  })

  it('leaves plain values alone', () => {
    expect(scrubMetadata(null)).toBe(null)
    expect(scrubMetadata('x')).toBe('x')
    expect(scrubMetadata({ amount: 10, verdict: 'red' })).toEqual({ amount: 10, verdict: 'red' })
  })
})
