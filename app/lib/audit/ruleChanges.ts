// ── What changed between two versions of a policy group's limits ────────────
// For the policy.rules_saved audit entry: each save inserts a whole new
// version, so a trigger would record every row of it. This records only the
// limits whose value differs, keyed travel_type/limit_key.
// ─────────────────────────────────────────────────────────────────────────────

export interface RuleValue {
  travel_type: string
  limit_key: string
  limit_value: number | string | null
  limit_bool: boolean | null
  limit_list: string[] | null
}

type Value = number | boolean | string[] | null

const valueOf = (r: RuleValue): Value =>
  r.limit_value !== null && r.limit_value !== undefined ? Number(r.limit_value)
    : r.limit_bool !== null && r.limit_bool !== undefined ? r.limit_bool
    : r.limit_list ?? null

const same = (a: Value, b: Value) => JSON.stringify(a) === JSON.stringify(b)

export function ruleChanges(before: readonly RuleValue[], after: readonly RuleValue[]): Record<string, { from: Value; to: Value }> {
  const key = (r: RuleValue) => `${r.travel_type}/${r.limit_key}`
  const old = new Map(before.map(r => [key(r), valueOf(r)]))
  const now = new Map(after.map(r => [key(r), valueOf(r)]))
  const out: Record<string, { from: Value; to: Value }> = {}
  for (const k of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    const from = old.get(k) ?? null
    const to = now.get(k) ?? null
    if (!same(from, to)) out[k] = { from, to }
  }
  return out
}
