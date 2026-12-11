import { AUDIT_ACTIONS, isAuditAction } from './actions'

// ── One audit entry, in plain words ──────────────────────────────────────────
// The permanent log holds ids, never names (a person may ask to be erased),
// so the sentence is made when the entry is read, from today's names. A person
// the reader cannot see, or who was deleted, reads "a former user". Pure:
// entry and names in, words out (describe.test.ts).
// ─────────────────────────────────────────────────────────────────────────────

export interface DescribableEntry {
  action: string
  entity_type: string
  user_id: string | null
  actor_role: string | null
  subject_employee_id: string | null
  client_id: string | null
  tmc_id: string | null
  metadata: Record<string, unknown>
}

export interface Names {
  people: Record<string, string>
  clients: Record<string, string>
  tmcs: Record<string, string>
}

export interface Described {
  sentence: string
  actor: string
  subject: string | null
  label: string
  // For the detail panel: what changed (record.*) or the facts recorded.
  changes: { field: string; from: string; to: string }[]
  facts: { key: string; value: string }[]
}

// The tables the database records changes of (20261210000100), as nouns.
const TABLE_NOUN: Record<string, string> = {
  approval_chain_templates: 'approval chain', approval_tier_approvers: 'approver of a chain step',
  band_approval_templates: 'band approval chain', client_default_approval_templates: 'default approval chain',
  employee_approval_templates: 'personal approval chain',
  commercial_rules: 'commercial rule', commercial_rule_assignments: 'commercial rule assignment',
  deal_codes: 'deal code', deal_code_assignments: 'deal code assignment', deal_code_categories: 'deal code category',
  deal_code_category_types: 'deal code type', forms_of_payment: 'form of payment', fop_assignments: 'payment method assignment',
  fop_gds_entries: 'GDS payment entry', fop_payment_types: 'payment type',
  bands: 'band', cost_centres: 'cost centre', client_expense_categories: 'expense category',
  client_gst_registrations: 'GST registration', client_mandatory_info: 'mandatory booking field',
  clients: 'company settings', branches: 'branch', client_groups: 'client group', buckets: 'bucket',
  bucket_clients: 'bucket membership', tmcs: 'TMC settings',
  policy_groups: 'policy group', client_policy_groups: 'policy group link', policy_group_band_ranks: 'policy group band rank',
  employees: 'profile', employee_permissions: 'permission', employee_client_access: 'client access',
  platform_admins: 'platform admin', trips: 'trip', expense_items: 'expense',
}

const ROLE_WORD: Record<string, string> = {
  tmc_admin: 'TMC admin', tc: 'travel counsellor', admin: 'company admin', finance: 'finance', employee: 'employee',
  platform: 'platform admin', system: 'system',
}

const words = (key: string) => key.replace(/_/g, ' ')

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (Array.isArray(v)) return v.length ? v.map(show).join(', ') : '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function person(names: Names, id: string | null): string | null {
  if (!id) return null
  return names.people[id] ?? 'a former user'
}

export function describe(e: DescribableEntry, names: Names): Described {
  const m = e.metadata ?? {}
  const label = isAuditAction(e.action) ? AUDIT_ACTIONS[e.action].label : words(e.action)
  const actor = person(names, e.user_id)
    ?? (e.actor_role === 'system' || !e.actor_role ? 'The system' : `A ${ROLE_WORD[e.actor_role] ?? e.actor_role}`)
  const subjectName = person(names, e.subject_employee_id)
  const whose = subjectName && e.subject_employee_id !== e.user_id ? `${subjectName}'s` : 'their'
  const changes: Described['changes'] = []
  const facts: Described['facts'] = []

  let sentence: string
  if (e.action.startsWith('record.')) {
    const noun = TABLE_NOUN[e.entity_type] ?? words(e.entity_type)
    const raw = (m.changes ?? {}) as Record<string, unknown>
    for (const [field, change] of Object.entries(raw)) {
      if (change === 'changed') changes.push({ field: words(field), from: '(hidden)', to: '(hidden)' })
      else if (change && typeof change === 'object') {
        const c = change as { from?: unknown; to?: unknown }
        changes.push({ field: words(field), from: show(c.from), to: show(c.to) })
      }
    }
    for (const [k, v] of Object.entries((m.key ?? {}) as Record<string, unknown>)) facts.push({ key: words(k), value: show(v) })
    const list = changes.map(c => c.field)
    const fields = list.length ? `: ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}` : ''
    const of = e.entity_type === 'employees' && subjectName ? ` of ${subjectName}` : ''
    sentence = e.action === 'record.created' ? `${actor} added a ${noun}${of}`
      : e.action === 'record.deleted' ? `${actor} removed a ${noun}${of}`
      : `${actor} changed the ${noun}${of}${fields}`
  } else {
    for (const [k, v] of Object.entries(m)) facts.push({ key: words(k), value: show(v) })
    switch (e.action) {
      case 'approval.decided': {
        const what = e.entity_type === 'trip' ? 'trip' : 'booking'
        const verb = m.decision === 'reject' ? 'rejected' : 'approved'
        sentence = `${actor} ${verb} ${whose} ${what}${typeof m.bulk === 'number' && m.bulk > 1 ? ` (one of ${m.bulk} decided together)` : ''}`
        break
      }
      case 'booking.requested':
        sentence = `${actor} requested a booking${subjectName && e.subject_employee_id !== e.user_id ? ` for ${subjectName}` : ''}`
          + `${m.route ? `: ${m.route}` : ''}${m.verdict ? ` (${m.verdict})` : ''}`
        break
      case 'booking.fare_refreshed':
        sentence = m.outcome
          ? `${actor} refreshed the fare of ${whose} booking: no longer sold`
          : `${actor} refreshed the fare of ${whose} booking: ${show(m.previous_total)} → ${show(m.new_total)}`
        break
      case 'booking.desk_override':
        sentence = `${actor} booked past the policy for ${subjectName ?? 'a traveller'}${m.reason_code ? ` (${m.reason_code})` : ''}`
        break
      case 'booking.cancelled':
        sentence = `${actor} cancelled ${whose} booking`
        break
      case 'data.exported':
        sentence = `${actor} exported ${typeof m.rows === 'number' ? `${m.rows} rows` : 'data'}${m.file ? ` (${m.file})` : ''}`
        break
      case 'data.imported':
        sentence = `${actor} imported ${m.import ? words(String(m.import)) : 'a file'}`
        break
      case 'data.passport_revealed':
        sentence = `${actor} viewed ${whose} passport number`
        break
      case 'access.denied':
        sentence = `${actor} was refused ${m.route ? show(m.route) : 'a page'}`
        break
      default:
        sentence = subjectName && e.subject_employee_id !== e.user_id
          ? `${actor}: ${label.toLowerCase()} (${subjectName})`
          : `${actor}: ${label.toLowerCase()}`
    }
  }
  return { sentence, actor, subject: subjectName, label, changes, facts }
}
