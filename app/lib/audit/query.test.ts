import { describe, it, expect } from 'vitest'
import { parseAuditQuery } from './query'

const now = new Date('2026-12-11T06:00:00Z') // 11 Dec, India
const q = (s: string) => parseAuditQuery(new URLSearchParams(s), now)

describe('the audit screen query', () => {
  it('defaults to the last 7 days, India time', () => {
    expect(q('').filter).toMatchObject({ from: '2026-12-05', to: '2026-12-11', categories: [] })
  })

  it('caps the range at a year and says so', () => {
    const r = q('from=2024-01-01&to=2026-12-11')
    expect(r.filter.from).toBe('2025-12-11')
    expect(r.error).toMatch(/year/)
  })

  it('keeps only known categories and actions, and ids that look like ids', () => {
    const r = q('category=booking,nonsense,approval&action=drop table&person=not-an-id&client=6f1c0d1e-1111-4222-8333-944455556666')
    expect(r.filter.categories).toEqual(['booking', 'approval'])
    expect(r.filter.action).toBeNull()
    expect(r.filter.personId).toBeNull()
    expect(r.filter.clientId).toBe('6f1c0d1e-1111-4222-8333-944455556666')
  })

  it('reads a cursor only when it is a time and a sequence number', () => {
    expect(q('cursor=2026-12-10T10:00:00.000Z|42').cursor).toEqual({ at: '2026-12-10T10:00:00.000Z', seq: '42' })
    expect(q('cursor=garbage').cursor).toBeNull()
  })
})
