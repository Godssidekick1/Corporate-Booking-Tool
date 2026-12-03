'use client'

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { SkeletonTable } from '@/app/components/Skeleton'
import SearchableSelect from '@/app/components/SearchableSelect'
import { useLookup, clientOption } from '@/app/hooks/useLookup'
import Tabs, { useUrlTab } from '@/app/components/Tabs'
import StepApprovers, { type TemplateStep } from './StepApprovers'
import DirectChain from './DirectChain'
import { APPROVAL_CATEGORY_OPTIONS } from '@/app/lib/approval-engine/categories'
import { STEP_CONDITIONS } from '@/app/lib/policy/verdictLabels'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'

// NOTE: no TmcShell here. app/tmc/configurations/layout.tsx supplies the
// Settings sidebar and page chrome for everything under /tmc/configurations —
// wrapping again nests a second sidebar inside the first.

// ── Types ─────────────────────────────────────────────────────────────────────


type ChainMode = 'sequential' | 'parallel'
type ChainQuorum = 'any' | 'all'

interface Chain {
  id: string
  name: string
  code: string | null
  mode: ChainMode
  quorum: ChainQuorum
  tiers: TemplateStep[]
  client_id: string | null
  employeeCount: number
  defaultForClients: number
  version: number
}

interface RosterEmployee {
  id: string
  full_name: string
  email: string
  band_code: string | null
  assignments: Record<string, string | null>
}

// The middle rung. One assignment here covers everyone in the band, which is
// what gives a template a reason to exist rather than being indirection around
// a per-person mapping.
interface RosterBand {
  code: string
  label: string | null
  rank: number
  assignments: Record<string, string | null>
}

// ── Constants ─────────────────────────────────────────────────────────────────

// One list, shared with the engine (app/lib/approval-engine/categories.ts).
const CATEGORIES = APPROVAL_CATEGORY_OPTIONS


const MODES = ['direct', 'template', 'assign'] as const
type Mode = typeof MODES[number]

function emptyStep(n: number): TemplateStep {
  return { tier: n, min_verdict: 'green', label: '' }
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function TmcApprovalsPage() {
  // Linkable, so "Assign chains →" on a client's settings can land on the right
  // mode instead of the top of this page.
  const [mode, setMode] = useUrlTab<Mode>('mode', 'direct', MODES)

  const [chains, setChains] = useState<Chain[]>([])
  const [loading, setLoading] = useState(true)

  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const successTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function showSuccess(msg: string) {
    setSuccess(msg)
    if (successTimer.current) clearTimeout(successTimer.current)
    successTimer.current = setTimeout(() => setSuccess(''), 4000)
  }

  useEffect(() => { loadAll() }, [])

  async function loadAll() {
    setLoading(true); setError('')
    try {
      const chainData = await fetch('/api/tmc/approval-templates').then(r => r.json())
      if (!chainData.ok) { setError(chainData.error || 'Could not load approval chains.'); return }
      setChains(chainData.templates)
    } finally { setLoading(false) }
  }

  const sharedChains = chains.filter(c => !c.client_id)

  return (
    <div style={s.root}>
      <div style={s.pageHeader}>
        <h1 style={s.heading}>Approval routing</h1>
        <p style={s.sub}>
          Map approvers straight onto a client, or build a reusable chain and assign it.
        </p>
      </div>

      <Tabs<Mode>
        active={mode}
        onChange={setMode}
        tabs={[
          {
            id: 'direct',
            label: 'Direct mapping',
            hint: 'Build an approval chain for one client and name who does each step. Nothing is shared with other clients.',
          },
          {
            id: 'template',
            label: 'Make a template',
            hint: 'Define the shape of a chain — the steps and what triggers each. Who fills them is chosen per client when you assign it.',
          },
          // Only meaningful once something exists to assign.
          ...(sharedChains.length > 0
            ? [{
                id: 'assign' as const,
                label: 'Assign a template',
                hint: 'Put a template to work at a client: name who does each step, then choose who it applies to.',
              }]
            : []),
        ]}
      />

      {error && (
        <div style={s.errorBanner}>
          <span style={s.icon}>⚠</span> {error}
          <button onClick={() => setError('')} style={s.bannerClose}>✕</button>
        </div>
      )}
      {success && <div style={s.successBanner}><span style={s.icon}>✓</span> {success}</div>}

      {loading ? (
        <SkeletonTable rows={5} cols={4} />
      ) : mode === 'direct' ? (
        <DirectChain />
      ) : mode === 'template' ? (
        <TemplateBuilder
          chains={sharedChains}
          onChanged={loadAll}
          onError={setError}
          onSuccess={showSuccess}
        />
      ) : (
        <AssignTemplate
          chains={sharedChains}
          onChanged={loadAll}
          onError={setError}
          onSuccess={showSuccess}
        />
      )}
    </div>
  )
}


// ── Template builder ──────────────────────────────────────────────────────────

function TemplateBuilder({ chains, onChanged, onError, onSuccess }: {
  chains: Chain[]
  onChanged: () => void
  onError: (m: string) => void
  onSuccess: (m: string) => void
}) {
  const [selectedId, setSelectedId] = useState('')
  const [form, setForm] = useState({ name: '', code: '' })
  const [creating, setCreating] = useState(false)

  const selected = chains.find(c => c.id === selectedId)

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault(); setCreating(true)
    try {
      const d = await fetch('/api/tmc/approval-templates', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          code: form.code || undefined,
          mode: 'sequential',
          tiers: [emptyStep(1)],
        }),
      }).then(r => r.json())
      if (!d.ok) { onError(d.error || 'Could not create the template.'); return }
      setForm({ name: '', code: '' })
      onChanged()
      setSelectedId(d.template.id)
      onSuccess('Template created.')
    } finally { setCreating(false) }
  }

  const ask = useConfirm()
  async function handleDelete(id: string, name: string) {
    if (!(await ask({ title: `Delete ${name}?`, message: 'This approval template is removed for good.', tone: 'danger', confirmLabel: 'Delete' }))) return
    const d = await fetch(`/api/tmc/approval-templates/${id}`, { method: 'DELETE' }).then(r => r.json())
    if (!d.ok) { onError(d.error || 'Could not delete.'); return }
    if (selectedId === id) setSelectedId('')
    onChanged()
    onSuccess('Template deleted.')
  }

  return (
    <>
      <div style={s.card}>
        <form onSubmit={handleCreate} style={s.form}>
          <input
            type="text" required placeholder="Template name — e.g. Manager then finance"
            value={form.name}
            onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
            style={{ ...s.input, flex: 2, minWidth: 200 }}
          />
          <input
            type="text" placeholder="Code (optional)"
            value={form.code}
            onChange={e => setForm(p => ({ ...p, code: e.target.value }))}
            style={{ ...s.input, width: 140 }}
          />
          {/* No category picker. A template is a sequence of steps and verdict
              thresholds — nothing in it is flight-specific or hotel-specific.
              Which kind of spend it routes is chosen when it is ASSIGNED, so one
              template now serves flights, hotels and everything else instead of
              being built three times over. */}
          <button type="submit" disabled={creating} style={s.primaryBtn}>
            {creating ? 'Creating…' : 'Create'}
          </button>
        </form>

        {chains.length === 0 ? (
          <div style={s.empty}>
            <p style={s.emptyTitle}>No templates yet</p>
            <p style={s.emptyDesc}>Create one to reuse the same approval shape across clients.</p>
          </div>
        ) : (
          <div style={s.grid}>
            {chains.map(c => (
              <div
                key={c.id}
                onClick={() => setSelectedId(c.id === selectedId ? '' : c.id)}
                style={{
                  ...s.chainCard,
                  borderColor: c.id === selectedId ? '#000835' : '#E5E7EB',
                  background: c.id === selectedId ? '#F5F7FF' : '#fff',
                }}
              >
                <div style={s.cardTop}>
                  <span style={s.chainName}>{c.name}</span>
                  <button
                    onClick={ev => { ev.stopPropagation(); handleDelete(c.id, c.name) }}
                    style={s.deleteBtn}
                  >✕</button>
                </div>
                <div style={s.tagRow}>
                  <span style={s.stepBadge}>{c.tiers.length} step{c.tiers.length === 1 ? '' : 's'}</span>
                </div>
                <p style={s.cardMeta}>
                  {c.employeeCount === 0 && c.defaultForClients === 0
                    ? 'Not in use yet'
                    : [
                        c.employeeCount > 0 ? `${c.employeeCount} employee${c.employeeCount === 1 ? '' : 's'}` : null,
                        c.defaultForClients > 0 ? `default at ${c.defaultForClients}` : null,
                      ].filter(Boolean).join(' · ')}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {selected && (
        <div style={s.card}>
          <div style={s.noteBanner}>
            A template holds the <strong>shape</strong> of a chain only. Who fills each step is
            chosen per client — a person exists at one client, so naming one here could never
            travel.
          </div>
          {/* Keyed by template and version: a different template, or a newer
              save of this one, starts the editor afresh from what was saved. */}
          <StepEditor key={`${selected.id}:${selected.version}`} chain={selected}onChanged={onChanged} onError={onError} onSuccess={onSuccess} />
        </div>
      )}
    </>
  )
}

// ── Step editor (structure) ───────────────────────────────────────────────────

function StepEditor({ chain, onChanged, onError, onSuccess }: {
  chain: Chain
  onChanged: () => void
  onError: (m: string) => void
  onSuccess: (m: string) => void
}) {
  const [steps, setSteps] = useState<TemplateStep[]>(chain.tiers)
  const [mode, setMode] = useState<ChainMode>(chain.mode)
  const [quorum, setQuorum] = useState<ChainQuorum>(chain.quorum)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  // The modes read step numbers differently: sequential walks distinct numbers
  // in order, parallel raises everything at once and the engine collapses them
  // onto one number anyway.
  function switchMode(next: ChainMode) {
    if (next === mode) return
    setMode(next)
    setSteps(prev => prev.map((t, i) => ({ ...t, tier: next === 'parallel' ? 1 : i + 1 })))
    setDirty(true)
  }

  function update(i: number, patch: Partial<TemplateStep>) {
    setSteps(prev => prev.map((t, idx) => (idx === i ? { ...t, ...patch } : t)))
    setDirty(true)
  }

  function add() {
    setSteps(prev => [...prev, emptyStep(mode === 'parallel' ? 1 : prev.length + 1)])
    setDirty(true)
  }

  function remove(i: number) {
    setSteps(prev => prev.filter((_, idx) => idx !== i).map((t, idx) => ({
      ...t, tier: mode === 'parallel' ? 1 : idx + 1,
    })))
    setDirty(true)
  }

  async function save() {
    setSaving(true)
    try {
      const d = await fetch(`/api/tmc/approval-templates/${chain.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, quorum, tiers: steps }),
      }).then(r => r.json())
      if (!d.ok) { onError(d.error || 'Could not save.'); return }
      setDirty(false)
      onChanged()
      onSuccess('Steps saved.')
    } finally { setSaving(false) }
  }

  return (
    <div style={s.editor}>
      <div style={s.editorTop}>
        <h3 style={s.sectionTitle}>Steps</h3>
        <div style={s.editorActions}>
          {dirty && <span style={s.unsaved}>Unsaved</span>}
          <button onClick={save} disabled={saving || !dirty} style={{ ...s.primaryBtn, opacity: saving || !dirty ? 0.5 : 1 }}>
            {saving ? 'Saving…' : 'Save steps'}
          </button>
        </div>
      </div>

      <div style={s.toggleRow}>
        <div style={s.toggle}>
          <button onClick={() => switchMode('sequential')} style={{ ...s.toggleBtn, ...(mode === 'sequential' ? s.toggleActive : {}) }}>
            Multi-tier
          </button>
          <button onClick={() => switchMode('parallel')} style={{ ...s.toggleBtn, ...(mode === 'parallel' ? s.toggleActive : {}) }}>
            Multiple approvers
          </button>
        </div>
        {mode === 'parallel' && (
          <select
            value={quorum}
            onChange={e => { setQuorum(e.target.value as ChainQuorum); setDirty(true) }}
            style={{ ...s.input, width: 210 }}
          >
            <option value="all">Everyone must approve</option>
            <option value="any">Any one person approves</option>
          </select>
        )}
        <span style={s.hint}>
          {mode === 'sequential'
            ? 'Each step starts once the previous one approves.'
            : 'Every approver is asked at the same time. A rejection from anyone stops the booking.'}
        </span>
      </div>

      {steps.map((step, i) => (
        <div key={i} style={s.stepRow}>
          <span style={s.stepNum}>{mode === 'sequential' ? `Step ${i + 1}` : `#${i + 1}`}</span>
          <input
            type="text"
            placeholder="What is this step? e.g. Line manager"
            value={step.label ?? ''}
            onChange={e => update(i, { label: e.target.value })}
            style={{ ...s.input, flex: 1, minWidth: 200 }}
          />
          <select
            value={step.min_verdict}
            onChange={e => update(i, { min_verdict: e.target.value })}
            style={{ ...s.input, width: 240 }}
          >
            {STEP_CONDITIONS.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}
          </select>
          <button onClick={() => remove(i)} disabled={steps.length === 1} style={{ ...s.deleteBtn, opacity: steps.length === 1 ? 0.3 : 1 }}>
            ✕
          </button>
        </div>
      ))}

      <button onClick={add} style={s.ghostBtn}>+ Add step</button>

      {mode === 'parallel' && steps.length < 2 && (
        <p style={s.inlineWarn}>Multiple approvers needs at least two steps.</p>
      )}
    </div>
  )
}

// ── Assign a template ─────────────────────────────────────────────────────────

function AssignTemplate({ chains, onChanged, onError, onSuccess }: {
  chains: Chain[]
  onChanged: () => void
  onError: (m: string) => void
  onSuccess: (m: string) => void
}) {
  const [templateId, setTemplateId] = useState('')
  const [clientId, setClientId] = useState('')
  // Server-searched (the clients endpoint is paged); also names a client
  // arriving by ?clientId= that is not on the first page.
  const clientLookup = useLookup('/api/tmc/clients', clientId, { toOption: clientOption })

  // Arriving from a client's Corporate Settings: start on that client. Read
  // straight off the URL for the reasons given in Tabs.tsx — useSearchParams
  // forces a Suspense boundary and can serve a stale value under Cache
  // Components. Mount only.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('clientId')
    // Same trade as useUrlTab in app/components/Tabs.tsx: reading the URL during
    // render would prerender a different selection than hydrates.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fromUrl) setClientId(fromUrl)
  }, [])

  // Chosen here rather than read off the template. A chain no longer belongs to
  // one kind of spend, which is what lets the SAME template cover flights and
  // hotels for one client and only flights for another — the arrangement that
  // was impossible while air and hotel shared a category.
  const [category, setCategory] = useState('air')

  const template = chains.find(c => c.id === templateId)

  return (
    <div style={s.card}>
      <div style={s.filterRow}>
        <div style={s.field}>
          <label style={s.label}>Template</label>
          <select value={templateId} onChange={e => setTemplateId(e.target.value)} style={{ ...s.input, width: 260 }}>
            <option value="">Select a template…</option>
            {chains.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <div style={s.field}>
          <label style={s.label}>Client</label>
          <div style={{ width: 280 }}>
            <SearchableSelect
              value={clientId}
              onChange={setClientId}
              options={clientLookup.options}
              onSearch={clientLookup.onSearch}
              loading={clientLookup.loading}
              selectedLabel={clientLookup.selectedLabel}
              placeholder="Search clients by name, code or city…"
              emptyMessage="No clients match"
            />
          </div>
        </div>
        <div style={s.field}>
          <label style={s.label}>For</label>
          <select value={category} onChange={e => setCategory(e.target.value)} style={{ ...s.input, width: 180 }}>
            {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </div>
      </div>

      {!template || !clientId ? (
        <p style={s.muted}>Pick a template and a client to continue.</p>
      ) : (
        <>
          <h3 style={s.sectionTitle}>Who does each step at {clientLookup.selectedLabel}</h3>
          <StepApprovers
            clientId={clientId}
            templateId={template.id}
            steps={template.tiers}
          />
          <AppliesTo
            key={`${clientId}:${category}`}
            clientId={clientId}
            category={category}
            templateId={template.id}
            onError={onError}
            onSuccess={onSuccess}
          />
        </>
      )}
    </div>
  )
}

// ── Applies to ────────────────────────────────────────────────────────────────
// Whether this chain covers the whole client or named employees. Shared by
// both flows so "assign" means the same thing in each.

function AppliesTo({ clientId, category, templateId, onError, onSuccess }: {
  clientId: string
  category: string
  templateId: string
  onError: (m: string) => void
  onSuccess: (m: string) => void
}) {
  const [roster, setRoster] = useState<RosterEmployee[]>([])
  const [bands, setBands] = useState<RosterBand[]>([])
  const [defaults, setDefaults] = useState<Record<string, string | null>>({})
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  // Reads the roster and shows it.
  async function readRoster() {
    try {
      const d = await fetch(`/api/tmc/approval-assignments?clientId=${clientId}`).then(r => r.json())
      if (!d.ok) { onError(d.error || 'Could not load the roster.'); return }
      setRoster(d.employees); setBands(d.bands ?? []); setDefaults(d.defaults); setSelected(new Set())
    } finally { setLoading(false) }
  }

  // After an assignment: the spinner, then the roster again.
  async function load() {
    setLoading(true)
    await readRoster()
  }

  // The parent keys this component by client and category, so every new pick
  // mounts it afresh with `loading` already true, and an answer still on its
  // way for the previous pick lands on an unmounted component and is dropped.
  const readRosterOnMount = useEffectEvent(() => { readRoster() })
  useEffect(() => { readRosterOnMount() }, [])

  // One writer for all three rungs, so "assign" means the same thing wherever
  // it is called from and the ladder cannot drift apart across three functions.
  async function assign(target: { employeeIds?: string[]; bandCode?: string } = {}) {
    setBusy(true)
    try {
      const d = await fetch('/api/tmc/approval-assignments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, category, templateId, ...target }),
      }).then(r => r.json())
      if (!d.ok) { onError(d.error || 'Could not assign.'); return }
      await load()
      onSuccess(
        target.employeeIds
          ? `Applied to ${target.employeeIds.length} employee${target.employeeIds.length === 1 ? '' : 's'}.`
          : target.bandCode
            ? `Applied to everyone in band ${target.bandCode}.`
            : 'Set as the client default.'
      )
    } finally { setBusy(false) }
  }

  async function clearBand(bandCode: string) {
    setBusy(true)
    try {
      const qs = `clientId=${clientId}&category=${category}&bandCode=${encodeURIComponent(bandCode)}`
      const d = await fetch(`/api/tmc/approval-assignments?${qs}`, { method: 'DELETE' }).then(r => r.json())
      if (!d.ok) { onError(d.error || 'Could not clear the band.'); return }
      await load()
      onSuccess(`Band ${bandCode} now falls back to the client default.`)
    } finally { setBusy(false) }
  }

  const isDefault = defaults[category] === templateId
  const bandTemplate = (code: string | null) =>
    code ? bands.find(b => b.code === code)?.assignments[category] ?? null : null

  return (
    <div style={s.appliesTo}>
      <h3 style={s.sectionTitle}>Who this applies to</h3>
      <p style={s.ladderHint}>
        Routing resolves most-specific-first: <strong>the person</strong>, then <strong>their
        band</strong>, then <strong>the client default</strong>. Assigning a band covers everyone in
        it without naming them one at a time.
      </p>

      <div style={s.applyRow}>
        <button onClick={() => assign()} disabled={busy || isDefault} style={{ ...s.primaryBtn, opacity: busy || isDefault ? 0.5 : 1 }}>
          {isDefault ? 'Already the client default' : 'Apply to everyone at this client'}
        </button>
        {selected.size > 0 && (
          <button onClick={() => assign({ employeeIds: Array.from(selected) })} disabled={busy} style={s.ghostBtn}>
            Apply to {selected.size} selected
          </button>
        )}
      </div>

      {!loading && bands.length > 0 && (
        <div style={{ ...s.tableWrap, marginBottom: 16 }}>
          <table style={s.table}>
            <thead>
              <tr>{['Band', 'Rank', 'Routes through', ''].map(h => <th key={h} style={s.th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {bands.map((b, i) => {
                const assigned = b.assignments[category]
                return (
                  <tr key={b.code} style={{ background: i % 2 === 0 ? '#fff' : '#FAFAFA' }}>
                    <td style={s.td}>
                      <span style={s.bandBadge}>{b.code}</span>
                      {b.label && <span style={s.empEmail}> {b.label}</span>}
                    </td>
                    <td style={s.td}><span style={s.muted}>{b.rank}</span></td>
                    <td style={s.td}>
                      {assigned === templateId
                        ? <span style={s.onThis}>This chain</span>
                        : assigned
                          ? <span style={s.muted}>Another chain</span>
                          : defaults[category]
                            ? <span style={s.muted}>Client default</span>
                            : <span style={s.noRoute}>No approval</span>}
                    </td>
                    <td style={{ ...s.td, textAlign: 'right' }}>
                      {assigned === templateId ? (
                        <button onClick={() => clearBand(b.code)} disabled={busy} style={s.ghostBtn}>
                          Clear
                        </button>
                      ) : (
                        <button onClick={() => assign({ bandCode: b.code })} disabled={busy} style={s.ghostBtn}>
                          Apply to band
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {loading ? (
        <SkeletonTable rows={6} cols={4} />
      ) : (
        <div style={s.tableWrap}>
          <table style={s.table}>
            <thead>
              <tr>
                <th style={{ ...s.th, width: 34 }}>
                  <input
                    type="checkbox"
                    checked={roster.length > 0 && selected.size === roster.length}
                    onChange={() => setSelected(selected.size === roster.length ? new Set() : new Set(roster.map(e => e.id)))}
                  />
                </th>
                {['Employee', 'Band', 'Routes through'].map(h => <th key={h} style={s.th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {roster.map((emp, i) => {
                const assigned = emp.assignments[category]
                return (
                  <tr key={emp.id} style={{ background: i % 2 === 0 ? '#fff' : '#FAFAFA' }}>
                    <td style={s.td}>
                      <input
                        type="checkbox"
                        checked={selected.has(emp.id)}
                        onChange={() => setSelected(prev => {
                          const next = new Set(prev)
                          if (next.has(emp.id)) next.delete(emp.id); else next.add(emp.id)
                          return next
                        })}
                      />
                    </td>
                    <td style={s.td}>
                      <div style={s.empName}>{emp.full_name}</div>
                      <div style={s.empEmail}>{emp.email}</div>
                    </td>
                    <td style={s.td}>
                      {emp.band_code ? <span style={s.bandBadge}>{emp.band_code}</span> : <span style={s.muted}>—</span>}
                    </td>
                    {/* Reads the ladder in the same order the engine does, so
                        what this cell says is what will actually happen. An
                        inherited route names the rung it came from — "Band L2"
                        and "Client default" behave identically until one of
                        them changes, and then they do not. */}
                    <td style={s.td}>
                      {(() => {
                        const viaBand = bandTemplate(emp.band_code)
                        if (assigned === templateId) return <span style={s.onThis}>This chain</span>
                        if (assigned) return <span style={s.muted}>Another chain</span>
                        if (viaBand === templateId) {
                          return <span style={s.onThis}>This chain · via band {emp.band_code}</span>
                        }
                        if (viaBand) return <span style={s.muted}>Band {emp.band_code}</span>
                        if (defaults[category]) return <span style={s.muted}>Client default</span>
                        return <span style={s.noRoute}>No approval</span>
                      })()}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s: Record<string, React.CSSProperties> = {
  root: { fontFamily: "'Inter', -apple-system, sans-serif", paddingBottom: 60 },
  pageHeader: { marginBottom: 20 },
  heading: { fontSize: 22, fontWeight: 700, color: '#0A0A14', margin: '0 0 4px', letterSpacing: '-0.4px' },
  sub: { fontSize: 13, color: '#6B7280', margin: 0 },

  // The segmented mode row became the shared tab row — see app/components/Tabs.tsx.
  // Its per-mode hint line survived as the `hint` prop.

  errorBanner: { display: 'flex', alignItems: 'center', gap: 8, background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#DC2626', marginBottom: 16 },
  successBanner: { display: 'flex', alignItems: 'center', gap: 8, background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#065F46', marginBottom: 16 },
  noteBanner: { background: '#F5F7FF', border: '1px solid #C7D2FE', borderRadius: 8, padding: '12px 14px', fontSize: 12, color: '#000835', marginBottom: 16, lineHeight: 1.6 },
  inlineWarn: { fontSize: 11, color: '#92400E', margin: '10px 0 0' },
  icon: { fontSize: 14, flexShrink: 0 },
  bannerClose: { marginLeft: 'auto', background: 'transparent', border: 'none', color: '#DC2626', cursor: 'pointer', fontSize: 13 },

  card: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 12, padding: 20, marginBottom: 16 },
  sectionTitle: { fontSize: 13, fontWeight: 600, color: '#111827', margin: '0 0 12px' },
  cardMeta: { fontSize: 11, color: '#9CA3AF', margin: 0 },

  form: { display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' },
  filterRow: { display: 'flex', gap: 16, marginBottom: 18, flexWrap: 'wrap' },
  field: { display: 'flex', flexDirection: 'column', gap: 6 },
  label: { fontSize: 11, fontWeight: 600, color: '#6B7280', textTransform: 'uppercase', letterSpacing: '0.6px' },
  input: { height: 38, padding: '0 10px', fontSize: 13, color: '#111827', background: '#fff', border: '1px solid #D1D5DB', borderRadius: 7, outline: 'none' },
  ghostBtn: { height: 34, padding: '0 14px', background: '#fff', color: '#374151', fontSize: 12, fontWeight: 500, border: '1px solid #D1D5DB', borderRadius: 7, cursor: 'pointer', whiteSpace: 'nowrap' },
  primaryBtn: { height: 36, padding: '0 18px', background: '#000835', color: '#fff', fontSize: 13, fontWeight: 600, border: 'none', borderRadius: 7, cursor: 'pointer', whiteSpace: 'nowrap' },
  deleteBtn: { background: 'transparent', border: 'none', color: '#9CA3AF', cursor: 'pointer', fontSize: 12, padding: '0 2px', flexShrink: 0 },

  empty: { padding: '24px 0', textAlign: 'center' },
  emptyTitle: { fontSize: 13, fontWeight: 600, color: '#374151', margin: '0 0 4px' },
  emptyDesc: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  muted: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  hint: { fontSize: 11, color: '#9CA3AF' },

  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 },
  chainCard: { border: '1.5px solid', borderRadius: 10, padding: '14px 16px', cursor: 'pointer' },
  cardTop: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 },
  chainName: { fontSize: 13, fontWeight: 600, color: '#111827', flex: 1 },
  tagRow: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 },
  catBadge: { display: 'inline-block', padding: '2px 7px', background: '#F0FDF4', color: '#14532D', fontSize: 10, fontWeight: 600, borderRadius: 4 },
  stepBadge: { display: 'inline-block', padding: '2px 7px', background: '#F3F4F6', color: '#4B5563', fontSize: 10, fontWeight: 600, borderRadius: 4 },
  bandBadge: { display: 'inline-block', padding: '2px 7px', background: '#EEF2FF', color: '#3730A3', fontSize: 10, fontWeight: 700, borderRadius: 4 },

  editor: { marginBottom: 20 },
  editorTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 16 },
  editorActions: { display: 'flex', alignItems: 'center', gap: 10 },
  unsaved: { fontSize: 11, fontWeight: 500, color: '#92400E', background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 4, padding: '3px 8px' },

  toggleRow: { display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 },
  toggle: { display: 'inline-flex', border: '1px solid #D1D5DB', borderRadius: 8, overflow: 'hidden', background: '#fff' },
  toggleBtn: { padding: '7px 14px', background: 'transparent', border: 'none', fontSize: 12, color: '#6B7280', cursor: 'pointer' },
  toggleActive: { background: '#000835', color: '#fff', fontWeight: 600 },

  stepRow: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 },
  stepNum: { fontSize: 11, fontWeight: 700, color: '#3730A3', background: '#EEF2FF', borderRadius: 4, padding: '4px 8px', minWidth: 54, textAlign: 'center' },

  appliesTo: { borderTop: '1px solid #E5E7EB', paddingTop: 18, marginTop: 6 },
  applyRow: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 },
  ladderHint: { fontSize: 12, color: '#6B7280', lineHeight: 1.6, margin: '0 0 14px', maxWidth: 620 },

  tableWrap: { overflowX: 'auto' },
  table: { borderCollapse: 'collapse', width: '100%' },
  th: { padding: '8px 12px', textAlign: 'left', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', whiteSpace: 'nowrap', fontSize: 11, fontWeight: 600, color: '#374151' },
  td: { padding: '8px 12px', borderBottom: '1px solid #F3F4F6', fontSize: 12, verticalAlign: 'middle' },
  empName: { fontSize: 13, fontWeight: 500, color: '#111827' },
  empEmail: { fontSize: 11, color: '#9CA3AF' },
  onThis: { fontSize: 11, fontWeight: 600, color: '#065F46', background: '#ECFDF5', borderRadius: 4, padding: '2px 8px' },
  noRoute: { fontSize: 11, fontWeight: 600, color: '#92400E', background: '#FEF3C7', borderRadius: 4, padding: '2px 8px' },
}
