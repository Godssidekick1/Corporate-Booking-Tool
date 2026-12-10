import { requireUser } from '@/app/lib/auth/session'
import * as policy from '@/app/lib/repositories/policy'
import * as employees from '@/app/lib/repositories/employees'
import { route } from '@/app/lib/http/handler'
import { requireTmcPermission } from '@/app/lib/permissions/requireTmcPermission'
import { NextRequest } from 'next/server'
import { db, transaction } from '@/app/lib/db'
import { record } from '@/app/lib/audit/record'
import { ruleChanges } from '@/app/lib/audit/ruleChanges'
import { checkLimits, type LimitValue } from '@/app/lib/policy/checkLimits'

// ── GET /api/tmc/policy-rules?groupId=<uuid> ──────────────────────────────
// The latest version's rules for one policy group. ONE set, not one per rank:
// the group's rank set says who it covers, the rules say what they get.
//
// ── POST /api/tmc/policy-rules ────────────────────────────────────────────
// Inserts a new version (append-only — same versioning pattern as before,
// genuinely unchanged). Rules used to carry band_rank as well, which let a
// group covering ranks 1-3 hold three sets of limits free to disagree. Ranks
// needing different limits are a different group, which is what a policy group
// was always supposed to mean.
//
// Refused with 400 when the set of limits is impossible (per expense above
// per day, a ₹0 beside other limits, a negative, a 101% grace, a choice that
// doesn't exist): app/lib/policy/checkLimits.ts, the check the editor runs.
// ─────────────────────────────────────────────────────────────────────────────

interface RuleInput {
  travel_type: string
  limit_key: string
  limit_value?: number | null
  limit_bool?: boolean | null
  // Codes: airline codes, or fare types (app/lib/policy/fareTypes.ts).
  limit_list?: string[] | null
}

// A list holds short codes, never prose: an airline code is two characters and
// a fare type is one of a fixed set. Bounded so a bad client cannot store an
// unbounded array in every version of every rule.
const LIST_ITEM = /^[A-Za-z0-9]{1,16}$/
const LIST_MAX = 200

export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()

  const groupId = req.nextUrl.searchParams.get('groupId')

  if (!groupId) {
    return Response.json({ error: 'groupId is required' }, { status: 400 })
  }

  // No clientId to check per-client access against anymore — just confirm
  // the caller manages policy for the TMC that owns this group.
  const group = await policy.groupOwner(db, groupId)

  if (!group) {
    return Response.json({ error: 'Policy group not found' }, { status: 404 })
  }

  const auth = await requireTmcPermission(db, user.id, 'manage_policy')
  if (!auth.authorized) {
    return Response.json({ error: auth.error }, { status: auth.status ?? 403 })
  }

  if (auth.tmcId !== group.tmc_id) {
    return Response.json({ error: 'This policy group belongs to a different TMC' }, { status: 403 })
  }

  const version = await policy.latestVersion(db, groupId)
  const [rows, clientOverrides] = await Promise.all([
    version > 0 ? policy.rulesAtVersion(db, groupId, version) : [],
    policy.withinPolicyOverrides(db, groupId),
  ])

  // clientOverrides: linked companies whose own Corporate Setting decides
  // within-policy approval, named in the editor beside this group's rule.
  return Response.json({ ok: true, version, rows, clientOverrides })
})

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()

  const { policyGroupId, rules }: {
    policyGroupId: string
    rules: RuleInput[]
  } = await req.json()

  if (!policyGroupId || !rules || !Array.isArray(rules) || rules.length === 0) {
    return Response.json({ error: 'policyGroupId and rules are required' }, { status: 400 })
  }

  const group = await policy.groupOwner(db, policyGroupId)

  if (!group) {
    return Response.json({ error: 'Policy group not found' }, { status: 404 })
  }

  const auth = await requireTmcPermission(db, user.id, 'manage_policy')
  if (!auth.authorized) {
    return Response.json({ error: auth.error }, { status: auth.status ?? 403 })
  }

  if (auth.tmcId !== group.tmc_id) {
    return Response.json({ error: 'This policy group belongs to a different TMC' }, { status: 403 })
  }

  // Still checked, and for the same reason as before: a group covering no ranks
  // reaches nobody, so its rules could never resolve. The check is no longer
  // PER RULE — rules are not filed against a rank any more — but a group with an
  // empty rank set is still an empty policy, and saving limits into one is
  // almost certainly not what the admin thinks they are doing.
  const coveredRanks = (await policy.bandRanksByGroup(db, [policyGroupId])).get(policyGroupId) ?? []

  if (coveredRanks.length === 0) {
    return Response.json(
      { error: 'This policy group covers no band ranks yet. Add at least one rank before saving rules.' },
      { status: 400 }
    )
  }

  const currentVersion = await policy.latestVersion(db, policyGroupId)
  const updatedBy = (await employees.traveller(db, user.id))?.id ?? null

  const seen = new Set<string>()
  const newRows: policy.NewRule[] = []

  for (const input of rules) {
    if (!input.travel_type || !input.limit_key) {
      return Response.json({ error: 'Each rule needs travel_type and limit_key' }, { status: 400 })
    }

    const isNumeric = input.limit_value !== undefined && input.limit_value !== null
    const isBool = input.limit_bool !== undefined && input.limit_bool !== null
    const isList = input.limit_list !== undefined && input.limit_list !== null
    const kinds = [isNumeric, isBool, isList].filter(Boolean).length

    if (kinds === 0) {
      return Response.json(
        { error: `Rule (${input.travel_type}/${input.limit_key}) needs a limit_value, limit_bool or limit_list` },
        { status: 400 }
      )
    }
    if (kinds > 1) {
      return Response.json(
        { error: `Rule (${input.travel_type}/${input.limit_key}) can set only one of limit_value, limit_bool and limit_list` },
        { status: 400 }
      )
    }

    let list: string[] | null = null
    if (isList) {
      const raw = input.limit_list
      if (!Array.isArray(raw) || raw.length > LIST_MAX || raw.some(v => typeof v !== 'string' || !LIST_ITEM.test(v))) {
        return Response.json(
          { error: `Rule (${input.travel_type}/${input.limit_key}) has an invalid list: up to ${LIST_MAX} short codes` },
          { status: 400 }
        )
      }
      list = [...new Set(raw.map(v => v.toUpperCase()))].sort()
    }

    const dedupeKey = `${input.travel_type}::${input.limit_key}`
    if (seen.has(dedupeKey)) {
      return Response.json({ error: `Duplicate rule: ${dedupeKey}` }, { status: 400 })
    }
    seen.add(dedupeKey)

    newRows.push({
      tmc_id: group.tmc_id,
      policy_group_id: policyGroupId,
      travel_type: input.travel_type,
      limit_key: input.limit_key,
      limit_value: isNumeric ? Number(input.limit_value) : null,
      limit_bool: isBool ? Boolean(input.limit_bool) : null,
      limit_list: list,
      version: currentVersion + 1,
      updated_by: updatedBy,
    })
  }

  // The set as a whole: the editor holds the save on these too, but a request
  // need not come from the editor.
  const values: Record<string, LimitValue> = Object.fromEntries(newRows.map(r => [r.limit_key, r.limit_value ?? r.limit_bool ?? r.limit_list]))
  const problems = checkLimits(values)
  if (problems.length) {
    return Response.json({ ok: false, error: problems.map(p => p.message).join(' ') }, { status: 400 })
  }

  // One statement, so the new version lands whole or not at all; its audit
  // entry (only the limits that changed) commits with it.
  const before = currentVersion > 0 ? await policy.rulesAtVersion(db, policyGroupId, currentVersion) : []
  await transaction(async tx => {
    await policy.insertRules(tx, newRows)
    await record(tx, 'policy.rules_saved', {
      entityType: 'policy_group', entityId: policyGroupId, tmcId: group.tmc_id, clientId: null,
      metadata: { from_version: currentVersion, to_version: currentVersion + 1, changes: ruleChanges(before, newRows) },
    })
  })

  return Response.json({ ok: true, newVersion: currentVersion + 1 })
})
