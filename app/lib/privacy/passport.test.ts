import { describe, it, expect } from 'vitest'
import { maskPassport, passportMask } from './passport'

describe('passport masking', () => {
  it('keeps only the last four characters', () => {
    expect(passportMask('Z1234567')).toBe('••••4567')
    expect(passportMask('123')).toBe('••••')
  })

  it('takes the number out of the profile and leaves the rest', () => {
    const row = { id: 'e1', traveler_profile: { passportNumber: 'Z1234567', nationality: 'IN' } }
    expect(maskPassport(row)).toEqual({ id: 'e1', traveler_profile: { passportMasked: '••••4567', nationality: 'IN' } })
    expect(row.traveler_profile.passportNumber).toBe('Z1234567')
  })

  it('leaves a profile with no passport, or no profile, alone', () => {
    expect(maskPassport({ traveler_profile: { nationality: 'IN', passportNumber: '' } })).toEqual({ traveler_profile: { nationality: 'IN' } })
    expect(maskPassport({ traveler_profile: null })).toEqual({ traveler_profile: null })
  })
})
