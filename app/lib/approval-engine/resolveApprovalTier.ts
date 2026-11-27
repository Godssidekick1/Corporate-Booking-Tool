import type { Verdict, VerdictBreach } from '@/app/lib/rule-engine/evaluateBooking'
import type { Queryable } from '@/app/lib/db'
import * as approvals from '@/app/lib/repositories/approvals'
import * as employees from '@/app/lib/repositories/employees'
import * as clients from '@/app/lib/repositories/clients'
import {
  resolveTemplateForEmployee,
  getTierApprovers,
  mergeTiers,
  type ChainMode,
  type ChainQuorum,
  type TemplateTier,
} from './linkedApprovalTemplates'
import { categoryForTravelType, type ApprovalCategory } from './categories'
import { breachLine } from '@/app/lib/policy/breachText'
import { withinPolicyApprovalFor } from '@/app/lib/rule-engine/withinPolicyApproval'

// Every function here takes `db` -- the pool, or a transaction's connection,
// which is where approval writes belong: a decision, the booking's status and
// the next step's approval commit together or not at all.

// ── Approval Engine v3 ───────────────────────────────────────────────────
// A chain is resolved for (employee, category) down a three-rung ladder —
// employee, band, client default — where category collapses travelType's finer
// granularity (flight_domestic, flight_international, hotel, ...) into
// three routing buckets:
//   'air'   — flight_domestic, flight_international, ...
//   'hotel' — hotel stays
//   'misc'  — everything else (car rentals, expenses, ...)
// Policy rules (the Rule Engine) still use the finer travelType split for
// evaluating limits — this collapsing is ONLY for approval routing.
//
// Air and hotel were one bucket until Corporate Settings needed them apart: a
// client routinely wants flights approved before booking and hotels not at all,
// and that was inexpressible while both shared a category.
//
// approver_type: 'manager' resolves via manager_id, 'any_manager_at' resolves
// via band rank among active managers/admins — who is ELIGIBLE to approve is a
// band-scoped concept, and separate from which chain applies.
//
// tiers (jsonb on approval_chains) shape — walked in tier order:
//   { tier: number, approver_type: ApproverType, min_verdict: Verdict,
//     approver_user_id?: string,      // only for 'specific_user'
//     min_band_rank?: number }        // only for 'any_manager_at'
// ─────────────────────────────────────────────────────────────────────────────

// The categories live in ./categories (pure, so the TMC screens import the
// same list); re-exported for the callers that import them from here.
export {
  APPROVAL_CATEGORIES, APPROVAL_CATEGORY_LABELS, categoryForTravelType, isApprovalCategory,
  type ApprovalCategory,
} from './categories'

// 'unbound' is not a choice anyone makes — it is what a step resolves to when
// this client has not said who fills it. Modelled as a type rather than a
// separate flag so it falls through resolveApproverForTier to null, which
// raiseApprovals already treats as an unresolvable approver.
export type ApproverType =
  | 'manager' | 'finance_role' | 'specific_user' | 'admin' | 'self' | 'any_manager_at'
  | 'unbound'

export interface ChainTier {
  tier: number
  approver_type: ApproverType
  min_verdict: string
  // What the template calls this step. Display only — carried through so error
  // logs can name the step an admin sees rather than a bare number.
  label?: string | null
  approver_user_id?: string | null
  min_band_rank?: number | null
}

const VERDICT_RANK: Record<Verdict, number> = { green: 0, amber: 1, red: 2 }

// ── verdictRank ──────────────────────────────────────────────────────────
// tiers is jsonb with no DB-level CHECK on min_verdict's contents, so an
// unrecognized value is even more possible here than the old column-based
// design. Unknown values fail toward 'red' (strictest) rather than
// silently never triggering — wrong direction to fail for spend policy.
// ─────────────────────────────────────────────────────────────────────────────

function verdictRank(value: string): number {
  if (value in VERDICT_RANK) return VERDICT_RANK[value as Verdict]
  console.error(`approval_chains.tiers has an unrecognized min_verdict: "${value}" — treating as 'red' (strictest) rather than silently skipping this tier.`)
  return VERDICT_RANK.red
}

export interface TierOutcome {
  requiresApproval: boolean
  approvalId?: string
  tier?: number
  approverId?: string
  // True when this tier resolved to approver_type 'self' — the caller
  // should still log a record to `approvals` (status pre-set to 'approved',
  // no human ever acted), just never block the booking on it.
  selfApproved?: boolean
  // Parallel mode raises several approvals at once. approvalId/approverId
  // stay populated with the first for callers that only handle one.
  approvalIds?: string[]
  approverIds?: string[]
  // Parallel 'all' quorum: this approval is in, others at the same step are
  // still outstanding. Nothing new was raised, and nothing is wrong -- the
  // subject simply stays pending (it is NOT a misconfiguration).
  awaitingOthers?: boolean
  // Set when a template applied but not one of its approvers could be
  // resolved to a real person — e.g. the tier wants a finance user and the
  // client has none active. The booking is NOT held on an approval nobody
  // can see; the caller decides what to do, but this says why.
  unresolvedApprovers?: boolean
}

// ── buildReason ────────────────────────────────────────────────────────────
export function buildReason(breaches: VerdictBreach[]): string {
  return breaches.length > 0 ? breaches.map(breachLine).join('; ') : 'Within policy'
}

// ── resolveChainForEmployee ──────────────────────────────────────────────────
// Which approval template applies to this employee for this booking.
//
// A three-rung ladder: employee, then band, then client default. Most specific
// wins, so a new hire is routed from day one by their band or the default
// rather than silently bypassing approval until somebody configures them.
//
// The band rung is what gives a template a reason to exist — one assignment
// covering everyone at that rank. WHO fills each step is still not band-derived:
// two people at the same rank routinely report to different managers, so
// approver identity comes from the client's bindings and the employee's own
// manager_id. Bands pick the chain, not the person.
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolvedChain {
  templateId: string
  name: string
  mode: ChainMode
  quorum: ChainQuorum
  tiers: ChainTier[]
}

async function resolveChainForEmployee(
  db: Queryable,
  employeeId: string,
  clientId: string,
  category: ApprovalCategory
): Promise<ResolvedChain | null> {
  const resolved = await resolveTemplateForEmployee(db, employeeId, clientId, category)

  if (!resolved) return null

  // Structure comes from the template, identity from this client's bindings.
  // Merged here so everything downstream keeps working in one tier shape.
  const approvers = await getTierApprovers(db, clientId, resolved.template.id)

  return {
    templateId: resolved.template.id,
    name: resolved.template.name,
    mode: resolved.template.mode,
    quorum: resolved.template.quorum,
    tiers: mergeTiers(resolved.template.tiers, approvers),
  }
}

// ── eligibleTiers ────────────────────────────────────────────────────────────
// The tier entries this booking's verdict actually triggers, in tier order.
// Shared by both modes: sequential takes the first, parallel takes all of them.
// ─────────────────────────────────────────────────────────────────────────────

function eligibleTiers(tiers: ChainTier[], verdict: Verdict): ChainTier[] {
  return [...tiers]
    .sort((a, b) => a.tier - b.tier)
    .filter(t => verdictRank(verdict) >= verdictRank(t.min_verdict))
}

// ── stepsFor ─────────────────────────────────────────────────────────────────
// Where something SENT for approval goes: the steps its outcome triggers, or
// the chain's first step when none does. A fare within grace must reach a
// person, and so must every booking at a company that sends within-policy
// bookings too; a chain whose only step is "out of policy only" (finance, say)
// would otherwise wave those through with nobody having looked.
// ─────────────────────────────────────────────────────────────────────────────

function stepsFor(tiers: ChainTier[], verdict: Verdict): ChainTier[] {
  const eligible = eligibleTiers(tiers, verdict)
  if (eligible.length > 0) return eligible
  const first = [...tiers].sort((a, b) => a.tier - b.tier)[0]
  return first ? [first] : []
}

// ── Choosing an approver ─────────────────────────────────────────────────────
// Three outcomes, not two. "Nobody" splits into a configuration gap and a
// legitimate absence — the person at the top of the hierarchy has no manager
// by definition, and reporting that as a misconfiguration would mean the owner
// of a client could never have a clean approval setup.
//
// Split in two: pickApprover DECIDES, from facts it is handed, and is pure --
// every rank and tie-break rule is tested directly against it.
// resolveApproverForTier fetches exactly the facts one step's approver type
// needs and hands them over. Which rows count as candidates (active, at this
// client, in the right role) is the repository's SQL; how they rank is here.
// ─────────────────────────────────────────────────────────────────────────────

export type ApproverResolution =
  | { kind: 'approver'; approverId: string }
  | { kind: 'unresolved' }
  | { kind: 'no_approval_needed'; reason: string }

export interface ApproverFacts {
  // 'manager': the traveller's own reporting line.
  reporting?: { manager_id: string | null; top_of_hierarchy: boolean } | null
  // 'any_manager_at': the client's active managers and admins, and its bands.
  candidates?: { id: string; band_code: string | null; created_at: string }[]
  rankByCode?: Map<string, number>
  // 'finance_role' / 'admin': the longest-serving active holder of the role.
  roleHolder?: string | null
}

export function pickApprover(tier: ChainTier, employeeId: string, facts: ApproverFacts): ApproverResolution {
  if (tier.approver_type === 'specific_user') {
    return tier.approver_user_id
      ? { kind: 'approver', approverId: tier.approver_user_id }
      : { kind: 'unresolved' }
  }

  if (tier.approver_type === 'manager') {
    const line = facts.reporting

    if (line?.manager_id) {
      return { kind: 'approver', approverId: line.manager_id }
    }

    // Nobody above them, deliberately. Blocking the booking forever would be
    // worse than recording that this step had nobody to ask.
    if (line?.top_of_hierarchy) {
      return {
        kind: 'no_approval_needed',
        reason: 'no manager to approve — this employee is at the top of the hierarchy',
      }
    }

    return { kind: 'unresolved' }
  }

  // Band-scoped authority: approve via ANY active manager/admin whose own
  // band rank is >= min_band_rank, regardless of the traveler's specific
  // manager_id. This is what makes "an L4 manager can approve for L1/L2
  // travelers" expressible even when the traveler's direct manager_id
  // points somewhere else, or isn't set at all. Picks the lowest-rank
  // qualifying approver (closest in seniority to the traveler) rather than
  // always escalating to the most senior person available.
  if (tier.approver_type === 'any_manager_at') {
    const minRank = tier.min_band_rank ?? 0
    const rankByCode = facts.rankByCode ?? new Map<string, number>()

    const chosen = (facts.candidates ?? [])
      .map(c => ({
        id: c.id,
        // An unrecognised band_code sorts to -1, below every real rank, so it
        // fails `>= minRank` for any minRank of 0 or more. Excluding rather
        // than defaulting is the safe direction: a manager whose band was
        // renamed should not silently satisfy a rank requirement.
        rank: rankByCode.get(c.band_code ?? '') ?? -1,
        createdAt: String(c.created_at ?? ''),
      }))
      .filter(c => c.rank >= minRank)
      // TIE-BREAK, AND IT MATTERS. Rank alone is not a total order: two active
      // managers commonly share a band. Longest-serving wins, then id, which
      // makes the choice stable whatever order the candidates arrive in.
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      })[0]

    if (!chosen) return { kind: 'unresolved' }

    // The traveller can qualify against their own booking: a manager at the
    // minimum rank is, by the rule, the approver closest in seniority to
    // themselves. Approving your own booking and needing no approval are the
    // same outcome, so it is reported as the latter -- raiseApprovals logs it
    // as an approved row with a reason, so the booking keeps an audit trail.
    if (chosen.id === employeeId) {
      return {
        kind: 'no_approval_needed',
        reason: 'the traveller is themselves the closest qualifying approver at this rank',
      }
    }

    return { kind: 'approver', approverId: chosen.id }
  }

  if (tier.approver_type === 'finance_role' || tier.approver_type === 'admin') {
    return facts.roleHolder
      ? { kind: 'approver', approverId: facts.roleHolder }
      : { kind: 'unresolved' }
  }

  // Includes 'unbound' — a step this client has not said who fills — and any
  // approver type added to the union without a branch here.
  return { kind: 'unresolved' }
}

// Fetches what this step's approver type needs, and nothing else.
export async function resolveApproverForTier(
  db: Queryable,
  tier: ChainTier,
  employeeId: string,
  clientId: string
): Promise<ApproverResolution> {
  const facts: ApproverFacts = {}

  if (tier.approver_type === 'manager') {
    facts.reporting = await employees.reportingLine(db, employeeId)
  } else if (tier.approver_type === 'any_manager_at') {
    const [candidates, rankByCode] = await Promise.all([
      employees.rankedApprovers(db, clientId),
      employees.bandRanks(db, clientId),
    ])
    facts.candidates = candidates
    facts.rankByCode = rankByCode
  } else if (tier.approver_type === 'finance_role' || tier.approver_type === 'admin') {
    const role = tier.approver_type === 'finance_role' ? 'finance' : 'admin'
    facts.roleHolder = await employees.longestServing(db, clientId, role)
  }

  return pickApprover(tier, employeeId, facts)
}


// ── raiseApprovals ────────────────────────────────────────────────────────────
// Creates the approval rows for a set of eligible tier entries.
//
// 'self' entries are logged as already-approved and never block. Everything
// else becomes a pending row. In parallel mode every row is written at the SAME
// tier number, because quorum finds siblings by (subject, tier) — entries
// carrying different tier numbers in the template would otherwise fragment one
// parallel group into several that each clear independently.
// ─────────────────────────────────────────────────────────────────────────────

interface RaiseContext {
  // A booking (air approval) or a trip (its sign-off).
  subject: approvals.Subject
  clientId: string
  employeeId: string
  verdict: Verdict
  reason: string
}

async function raiseApprovals(
  db: Queryable,
  chain: ResolvedChain,
  entries: ChainTier[],
  ctx: RaiseContext
): Promise<TierOutcome> {
  const groupTier = chain.mode === 'parallel'
    ? Math.min(...entries.map(e => e.tier))
    : entries[0].tier

  // A step that needs nobody, logged as already approved so the booking keeps
  // an audit trail. approver_id is NOT NULL, so the traveller is recorded as
  // their own approver and the reason makes clear no human reviewed it.
  const loggedAsApproved = (reason: string): approvals.NewApproval => ({
    client_id: ctx.clientId,
    subject: ctx.subject,
    approver_id: ctx.employeeId,
    tier: groupTier,
    status: 'approved',
    reason,
    chain_template_id: chain.templateId,
    verdict: ctx.verdict,
    actioned: true,
  })

  const selfApprovalIds: string[] = []
  const pending: { approverId: string }[] = []
  let unresolved = false

  for (const entry of entries) {
    if (entry.approver_type === 'self') {
      // Logged but never blocking.
      const [row] = await approvals.raise(db, [
        loggedAsApproved(`Self-approved (this band requires no review): ${ctx.reason}`),
      ])
      selfApprovalIds.push(row.id)
      continue
    }

    const resolution = await resolveApproverForTier(db, entry, ctx.employeeId, ctx.clientId)
    const stepName = entry.label ? `"${entry.label}"` : `step ${entry.tier}`

    // Nobody to ask, and that is correct — the traveller is at the top of the
    // hierarchy. Recorded like a self-approval so the booking has an audit
    // trail, but never blocking. Distinct from 'unresolved' below: this is not
    // a configuration gap and must not be reported as one.
    if (resolution.kind === 'no_approval_needed') {
      const [row] = await approvals.raise(db, [
        loggedAsApproved(`Auto-approved at ${stepName} — ${resolution.reason}: ${ctx.reason}`),
      ])
      selfApprovalIds.push(row.id)
      continue
    }

    if (resolution.kind === 'unresolved') {
      // Two ways to land here: the client never said who fills this step
      // ('unbound'), or it did but nobody matches — e.g. the step wants a
      // finance user and the client has none active. Both are recorded rather
      // than silently dropped: previously this produced a booking held for
      // approval with no approvals row, invisible to every queue and
      // unresolvable without touching the database.
      console.error(
        entry.approver_type === 'unbound'
          ? `Approval chain "${chain.name}" ${stepName} has no approver set for client ${ctx.clientId}.`
          : `Approval chain "${chain.name}" ${stepName} (${entry.approver_type}) resolved to nobody ` +
            `for employee ${ctx.employeeId} at client ${ctx.clientId}.`
      )
      unresolved = true
      continue
    }

    // One person appearing twice in a parallel group would have to approve
    // the same booking twice before 'all' quorum could clear.
    if (pending.some(p => p.approverId === resolution.approverId)) continue

    pending.push({ approverId: resolution.approverId })
  }

  if (pending.length === 0) {
    return {
      requiresApproval: false,
      selfApproved: selfApprovalIds.length > 0,
      approvalId: selfApprovalIds[0],
      approvalIds: selfApprovalIds,
      tier: groupTier,
      unresolvedApprovers: unresolved,
    }
  }

  // How long the company lets a step wait before it passes to the approver's
  // manager (app/lib/approval-engine/escalate.ts).
  const escalateAfter = (await clients.approvalModes(db, ctx.clientId))?.approval_escalation_hours ?? null
  const inserted = await approvals.raise(db, pending.map((p): approvals.NewApproval => ({
    client_id: ctx.clientId,
    subject: ctx.subject,
    approver_id: p.approverId,
    tier: groupTier,
    status: 'pending',
    reason: ctx.reason,
    chain_template_id: chain.templateId,
    verdict: ctx.verdict,
    actioned: false,
    escalate_after_hours: escalateAfter,
  })))

  return {
    requiresApproval: true,
    approvalId: inserted[0].id,
    approverId: inserted[0].approver_id,
    approvalIds: inserted.map(a => a.id),
    approverIds: inserted.map(a => a.approver_id),
    tier: groupTier,
    unresolvedApprovers: unresolved,
  }
}

// ── startApprovalForBooking ───────────────────────────────────────────────────
export async function startApprovalForBooking(
  db: Queryable,
  params: {
    bookingId: string
    clientId: string
    employeeId: string
    travelType: string
    verdict: Verdict
    reason: string
    // Sent whatever the outcome: a fare that rose past the company's
    // threshold after approval goes back to a person.
    alwaysSend?: boolean
  }
): Promise<TierOutcome> {
  const { bookingId, clientId, employeeId, travelType, verdict, reason, alwaysSend } = params

  // Corporate Settings can switch approval off per product — a client commonly
  // wants flights reviewed and hotels not. Checked before the chain is resolved
  // rather than after: with the mode off there is nothing to route, and looking
  // up a chain we would then discard is work for nobody.
  //
  // Deliberately NOT the same as having no template assigned. This keeps the
  // configured chain intact while it is switched off, so turning approval back
  // on does not mean rebuilding it.
  const category = categoryForTravelType(travelType)
  if (category === 'air' || category === 'hotel') {
    const modes = await clients.approvalModes(db, clientId)
    const mode = category === 'air' ? modes?.air_approval_mode : modes?.hotel_approval_mode
    if (mode === 'not_required') {
      return { requiresApproval: false }
    }
    // A within-policy booking (or one not evaluated, routed the same) is sent
    // only when the company, or else the traveller's policy group, says so.
    // Needs-approval and out-of-policy always are.
    if (verdict === 'green' && !alwaysSend
      && (await withinPolicyApprovalFor(db, employeeId, clientId, modes?.within_policy_approval)) !== 'required') {
      return { requiresApproval: false }
    }
  }

  const chain = await resolveChainForEmployee(db, employeeId, clientId, category)

  if (!chain || chain.tiers.length === 0) {
    // No template covers this employee's band for this category, so there is
    // nothing to route to and the booking proceeds unapproved.
    //
    // This is a fail-open, unchanged from the previous behaviour. It matters
    // far less than it did: coverage is inherited from the employee's band
    // now, so a client with templates linked routes new hires automatically
    // instead of leaving everyone unconfigured until someone got to them.
    return { requiresApproval: false }
  }

  const eligible = stepsFor(chain.tiers, verdict)

  // Sequential stops at the first triggered tier and walks the rest as each
  // approval comes back. Parallel raises every triggered entry at once.
  const entries = chain.mode === 'parallel' ? eligible : [eligible[0]]

  return raiseApprovals(db, chain, entries, {
    subject: { booking: bookingId }, clientId, employeeId, verdict, reason,
  })
}

// ── startApprovalForTrip ──────────────────────────────────────────────────────
// The trip's sign-off: once, when the trip is ready, over everything in it --
// separate from each booking's air approval, which ran at booking time. Routed
// by the chain assigned for category 'trip' (employee > band > client default,
// as for air). The verdict is the worst among the trip's bookings, so a step
// that fires only on red still fires for a trip holding a red booking.
//
// The client's switch is checked here too, though the submit route refuses
// first: with sign-off off, nothing is raised. No chain assigned -> nothing to
// route, the same documented fail-open as a booking with no template.
export async function startApprovalForTrip(
  db: Queryable,
  params: { tripId: string; clientId: string; employeeId: string; verdict: Verdict; reason: string }
): Promise<TierOutcome> {
  const { tripId, clientId, employeeId, verdict, reason } = params
  const modes = await clients.approvalModes(db, clientId)
  if (modes?.trip_approval_mode !== 'on_submit') return { requiresApproval: false }

  const chain = await resolveChainForEmployee(db, employeeId, clientId, 'trip')
  if (!chain || chain.tiers.length === 0) return { requiresApproval: false }

  // A submitted trip is asking for its sign-off: always sent, whatever the
  // verdicts of its bookings, to the steps they trigger or the first.
  const eligible = stepsFor(chain.tiers, verdict)

  const entries = chain.mode === 'parallel' ? eligible : [eligible[0]]
  return raiseApprovals(db, chain, entries, { subject: { trip: tripId }, clientId, employeeId, verdict, reason })
}

// ── startApprovalForClaim ─────────────────────────────────────────────────────
// A submitted expense claim, routed by the chain assigned for category
// 'expense' (employee > band > client default), set apart from flights and
// hotels. The company's switch (Corporate settings › Approvals):
//   every_claim   every claim goes to the chain
//   flagged_only  only a claim with a policy flag or a duplicate/authenticity
//                 warning; a clean one is approved on submit
//   not_required  approved on submit
// The verdict is the claim's worst line, so a step set to "Out of policy
// only" fires only for claims holding an out-of-policy line.
//
// requiresApproval false means the caller approves the claim itself. Unlike a
// booking, a company that turned claim approval ON but assigned no chain gets
// requiresApproval true with no tier: the claim waits, visible to finance,
// rather than being paid out unseen.
export async function startApprovalForClaim(
  db: Queryable,
  params: { claimId: string; clientId: string; employeeId: string; verdict: Verdict; flagged: boolean; reason: string; mode: string }
): Promise<TierOutcome> {
  const { claimId, clientId, employeeId, verdict, flagged, reason, mode } = params
  if (mode === 'not_required' || (mode === 'flagged_only' && !flagged)) return { requiresApproval: false }

  const chain = await resolveChainForEmployee(db, employeeId, clientId, 'expense')
  if (!chain || chain.tiers.length === 0) return { requiresApproval: true, awaitingOthers: true }

  const eligible = stepsFor(chain.tiers, verdict)
  const entries = chain.mode === 'parallel' ? eligible : [eligible[0]]
  return raiseApprovals(db, chain, entries, { subject: { claim: claimId }, clientId, employeeId, verdict, reason })
}

// ── advanceApprovalChain ──────────────────────────────────────────────────────
// Called after an approval is approved, to decide whether its subject (the
// booking, or the trip) is done.
//
// The caller has already flipped the acted-on row to 'approved' before this
// runs, so anything still pending is genuinely outstanding.
// ─────────────────────────────────────────────────────────────────────────────
export async function advanceApprovalChain(
  db: Queryable,
  params: {
    subject: approvals.Subject
    clientId: string
    employeeId: string
    chainTemplateId: string
    completedTier: number
    verdict: Verdict
    reason: string
  }
): Promise<TierOutcome> {
  const { subject, clientId, employeeId, chainTemplateId, completedTier, verdict, reason } = params

  const template = await approvals.template(db, chainTemplateId)

  if (!template) {
    // The template was deleted mid-flight. Finalising is the safer failure
    // here than holding a booking nobody can now advance.
    return { requiresApproval: false }
  }

  // Structure from the template, identity from this client's bindings --
  // exactly as resolveChainForEmployee builds it. The stored tiers carry NO
  // approver: read raw, every step after the first had approver_type
  // undefined, resolved to nobody, and the booking was auto-approved with the
  // remaining steps silently skipped.
  const approvers = await getTierApprovers(db, clientId, template.id)

  const chain: ResolvedChain = {
    templateId: template.id,
    name: template.name,
    mode: template.mode as ChainMode,
    quorum: template.quorum as ChainQuorum,
    tiers: mergeTiers((template.tiers as TemplateTier[] | null) ?? [], approvers),
  }

  if (chain.mode === 'parallel') {
    const outstanding = await approvals.pendingAtTier(db, subject, completedTier)

    if (chain.quorum === 'any') {
      // The first approval carries it. Retire the rest so they stop appearing
      // as live work in other approvers' queues.
      await approvals.supersede(db, outstanding)
      return { requiresApproval: false, tier: completedTier }
    }

    // quorum 'all' — still blocked while anyone has yet to act. Nothing new is
    // raised: the others' rows are already in their queues.
    return outstanding.length > 0
      ? { requiresApproval: true, awaitingOthers: true, tier: completedTier }
      : { requiresApproval: false, tier: completedTier }
  }

  const sorted = [...chain.tiers].sort((a, b) => a.tier - b.tier)
  const nextTier = sorted.find(t => t.tier > completedTier)

  if (!nextTier || verdictRank(verdict) < verdictRank(nextTier.min_verdict)) {
    return { requiresApproval: false }
  }

  return raiseApprovals(db, chain, [nextTier], {
    subject, clientId, employeeId, verdict, reason,
  })
}
