import { describe as suite, it, expect } from 'vitest'
import { describe, type DescribableEntry, type Names } from './describe'

const names: Names = {
  people: { mgr: 'Asha Manager', trav: 'Ravi Traveller' },
  clients: {}, tmcs: {},
}
const entry = (e: Partial<DescribableEntry>): DescribableEntry => ({
  action: 'auth.signin', entity_type: 'account', user_id: null, actor_role: null,
  subject_employee_id: null, client_id: null, tmc_id: null, metadata: {}, ...e,
})

suite('describe an audit entry', () => {
  it('an approval, with whose booking and the bulk count', () => {
    const d = describe(entry({ action: 'approval.decided', entity_type: 'booking', user_id: 'mgr', subject_employee_id: 'trav',
      metadata: { decision: 'approve', bulk: 3 } }), names)
    expect(d.sentence).toBe("Asha Manager approved Ravi Traveller's booking (one of 3 decided together)")
  })

  it('a setting changed, listing the fields; hidden values stay hidden', () => {
    const d = describe(entry({ action: 'record.updated', entity_type: 'employees', user_id: 'mgr', subject_employee_id: 'trav',
      metadata: { key: {}, changes: { role: { from: 'employee', to: 'finance' }, full_name: 'changed' } } }), names)
    expect(d.sentence).toBe('Asha Manager changed the profile of Ravi Traveller: role, full name')
    expect(d.changes).toEqual([
      { field: 'role', from: 'employee', to: 'finance' },
      { field: 'full name', from: '(hidden)', to: '(hidden)' },
    ])
  })

  it('a deleted or unseen person is "a former user"; no actor is the system', () => {
    expect(describe(entry({ action: 'booking.cancelled', entity_type: 'booking', user_id: 'gone' }), names).sentence)
      .toBe('a former user cancelled their booking')
    expect(describe(entry({ action: 'record.updated', entity_type: 'clients', actor_role: 'system',
      metadata: { changes: { status: { from: 'active', to: 'inactive' } } } }), names).sentence)
      .toBe('The system changed the company settings: status')
  })

  it('an action without its own sentence uses its label', () => {
    expect(describe(entry({ action: 'auth.signin', user_id: 'trav' }), names).sentence).toBe('Ravi Traveller: signed in')
  })
})
