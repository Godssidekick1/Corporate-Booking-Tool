// ── Passport numbers, masked until someone asks ──────────────────────────────
// (user, 2026-12-10: audit trail iteration 2) The desk's traveller list
// carried every traveller's full passport number to the browser on every page
// load. Now the list carries only the last four characters; the full number
// comes from POST /api/tmc/traveler-profiles/[id]/passport, a deliberate
// "Show" that the audit trail records (data.passport_revealed), once per
// click rather than on every page load.
//
// Saving a profile that was never revealed sends no passport number, and the
// save merges (app/api/tmc/traveler-profiles/[id]), so the stored one stays.
// ─────────────────────────────────────────────────────────────────────────────

export function passportMask(number: string): string {
  const n = number.trim()
  return n.length <= 4 ? '••••' : `••••${n.slice(-4)}`
}

// The profile without its passport number, and with passportMasked beside it
// when there is one.
export function maskPassport<T extends { traveler_profile?: unknown }>(row: T): T {
  const profile = row.traveler_profile as Record<string, unknown> | null | undefined
  if (!profile || typeof profile !== 'object') return row
  const { passportNumber, ...rest } = profile
  const masked = typeof passportNumber === 'string' && passportNumber.trim() ? { passportMasked: passportMask(passportNumber) } : {}
  return { ...row, traveler_profile: { ...rest, ...masked } }
}
