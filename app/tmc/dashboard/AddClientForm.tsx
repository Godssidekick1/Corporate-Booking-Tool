'use client'

import { useEffect, useMemo, useState } from 'react'
import BandLadderEditor, { type BandDraft } from './BandLadderEditor'
import RosterInput, { type RosterRow } from './RosterInput'
import SearchableSelect from '@/app/components/SearchableSelect'
import { useLookup } from '@/app/hooks/useLookup'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'

// ── Add a client (TMC dashboard) ─────────────────────────────────────────────
// Four numbered sections, each saying what it is for beside its fields (user,
// 2026-12-08: a cleaner form):
//   1 Client           name, industry, size, booking mode, client group;
//                      registration details folded away until wanted
//   2 Bands & policy   the band ladder and, optionally, a policy group
//   3 Corporate admin  who gets the invite
//   4 Employees        optional: one by one, or a CSV (RosterInput)
// The footer says what will be created. One request creates it all
// (/api/tmc/create-corporate/bulk); a duplicate name asks before going on.
// ─────────────────────────────────────────────────────────────────────────────

interface PolicyGroupOption {
  id: string
  name: string
  code: string | null
  bandRanks: number[]
}

const SIZES = ['1-50', '51-200', '201-1000', '1001+']
const BOOKING_MODES: { value: string; label: string }[] = [
  { value: 'sbt', label: 'Self-booking (SBT)' },
  { value: 'cbt', label: 'Consultant-booking (CBT)' },
  { value: 'both', label: 'Both (hybrid)' },
]

const initialForm = {
  corporateName: '', adminName: '', adminEmail: '',
  registeredAddress: '', gstNumber: '', industry: '', primaryContactPhone: '',
  size: '', bookingMode: 'sbt', client_groupId: '', policyGroupId: '',
}

// A starting point only: the TMC edits these to whatever the client calls its
// bands. Every client's ladder is its own.
const initialBands: BandDraft[] = [
  { code: 'L1', label: 'Junior', rank: 1 },
  { code: 'L2', label: 'Associate', rank: 2 },
  { code: 'L3', label: 'Senior', rank: 3 },
]

export default function AddClientForm({ onCreated, onCancel }: { onCreated: (message: string) => void; onCancel: () => void }) {
  const [form, setForm] = useState(initialForm)
  const [bands, setBands] = useState<BandDraft[]>(initialBands)
  const [policyGroups, setPolicyGroups] = useState<PolicyGroupOption[]>([])
  const [roster, setRoster] = useState<RosterRow[]>([])
  const [showRegistration, setShowRegistration] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const ask = useConfirm()

  const groupLookup = useLookup('/api/tmc/client-groups', form.client_groupId, {
    enabled: true,
    toOption: row => ({
      id: String(row.id),
      label: String(row.name),
      sublabel: [row.group_code, row.city].filter(Boolean).join(' · ') || undefined,
    }),
  })

  // Existing policy groups, so a new client can reuse one from the start.
  useEffect(() => {
    fetch('/api/tmc/policy-groups').then(r => r.json()).then(d => { if (d.ok) setPolicyGroups(d.groups) })
  }, [])

  const set = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm(prev => ({ ...prev, [e.target.name]: e.target.value }))

  // Band validity follows the ladder being edited on this same form: changing
  // a code re-checks the people straight away instead of failing on submit.
  const validated = useMemo(() => {
    const byLowerCode = new Map(bands.filter(b => b.code.trim()).map(b => [b.code.trim().toLowerCase(), b.code.trim()]))
    const mostJunior = bands.reduce<BandDraft | null>((low, b) => (!low || b.rank < low.rank ? b : low), null)
    return roster.map(row => {
      if (row._error) return row
      const raw = row.band.trim()
      // An empty band means the most junior: the only default that holds
      // whatever the client calls its bands.
      const resolved = raw ? byLowerCode.get(raw.toLowerCase()) : mostJunior?.code.trim()
      if (!resolved) {
        return { ...row, _valid: false, _error: raw ? `Band "${raw}" is not one of this client's bands` : 'No band given and no bands defined' }
      }
      return { ...row, band: resolved, _valid: true, _error: undefined }
    })
  }, [roster, bands])
  const invalid = validated.filter(r => !r._valid).length
  const ready = validated.length - invalid
  const policyGroup = policyGroups.find(g => g.id === form.policyGroupId)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (invalid > 0) {
      setError(`Fix or remove ${invalid} ${invalid === 1 ? 'person' : 'people'} in the employee list first.`)
      return
    }
    setSubmitting(true)
    try {
      const employees = validated.filter(r => r._valid).map(r => ({
        email: r.email, full_name: r.full_name, role: r.role,
        band: r.band, department: r.department || undefined, cost_centre: r.cost_centre || undefined,
      }))
      const post = (confirmDuplicateName: boolean) => fetch('/api/tmc/create-corporate/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: {
            ...form,
            client_groupId: form.client_groupId || null,
            policyGroupId: form.policyGroupId || null,
            confirmDuplicateName,
            // The label falls back to the code, so a ladder built by holding
            // Tab can be submitted without a description for every rung.
            bands: bands.map(b => ({ code: b.code.trim(), label: b.label.trim() || b.code.trim(), rank: Number(b.rank) })),
          },
          employees,
        }),
      })

      let res = await post(false)
      let data = await res.json()
      // 409: a client of this name exists. A warning, not a rule (real
      // subsidiaries share names): the existing ones are shown with what tells
      // them apart, and the same request is repeated if confirmed.
      if (res.status === 409 && Array.isArray(data.duplicates)) {
        const details = (data.duplicates as Array<{ name: string; client_code: string | null; city: string | null; created_at: string }>).map(d => ({
          label: `${d.name}${d.client_code ? ` (${d.client_code})` : ''}`,
          value: `${d.city ? `${d.city} · ` : ''}added ${new Date(d.created_at).toLocaleDateString('en-IN')}`,
        }))
        const proceed = await ask({
          title: 'Create a second client with this name?',
          message: `${data.error}\n\nThey will look identical in every picker, so give the new one a client code if you continue.`,
          details, confirmLabel: 'Create anyway', cancelLabel: 'Go back',
        })
        if (!proceed) { setError('Not created: a client with this name already exists.'); return }
        res = await post(true)
        data = await res.json()
      }
      if (!res.ok) { setError(data.error || 'Something went wrong.'); return }

      const people = employees.length > 0 ? ` ${data.employeesCreated} of ${employees.length} employees added.` : ''
      onCreated(`"${form.corporateName}" created. Invite sent to ${form.adminEmail}.${people}`)
    } finally {
      setSubmitting(false)
    }
  }

  const bandCount = bands.filter(b => b.code.trim()).length
  const summary = [
    `${form.corporateName.trim() || 'The client'} with ${bandCount} ${bandCount === 1 ? 'band' : 'bands'}`,
    policyGroup ? `policy “${policyGroup.name}”` : 'no policy group yet',
    form.adminEmail.trim() ? `an invite to ${form.adminEmail.trim()}` : null,
    ready > 0 ? `${ready} ${ready === 1 ? 'employee' : 'employees'}` : null,
  ].filter(Boolean).join(' · ')

  return (
    <form onSubmit={submit} style={s.card} aria-labelledby="add-client-title">
      <div style={s.head}>
        <div>
          <h2 id="add-client-title" style={s.title}>Add a client</h2>
          <p style={s.sub}>Creates the client with its bands and emails their admin an invite. Employees can be added now or later.</p>
        </div>
        <button type="button" onClick={onCancel} style={s.close} aria-label="Close">✕</button>
      </div>

      <Section n={1} title="Client" hint="Who they are and how they book.">
        <div style={s.grid}>
          <Field label="Client name" required>
            <input name="corporateName" value={form.corporateName} onChange={set} required placeholder="Acme Corp" style={s.input} />
          </Field>
          <Field label="Industry">
            <input name="industry" value={form.industry} onChange={set} placeholder="e.g. Manufacturing" style={s.input} />
          </Field>
          <Field label="Size">
            <select name="size" value={form.size} onChange={set} style={s.input}>
              <option value="">Choose…</option>
              {SIZES.map(sz => <option key={sz} value={sz}>{sz} employees</option>)}
            </select>
          </Field>
          <Field label="Booking mode">
            <select name="bookingMode" value={form.bookingMode} onChange={set} style={s.input}>
              {BOOKING_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>
          <Field label="Client group" wide plain hint={<>Managed in <a href="/tmc/configurations/client-groups" style={s.link}>Client groups</a>. Leave unassigned if none fits.</>}>
            {/* Server-searched: client groups are paged. */}
            <SearchableSelect
              value={form.client_groupId}
              onChange={id => setForm(prev => ({ ...prev, client_groupId: id }))}
              options={groupLookup.options}
              onSearch={groupLookup.onSearch}
              loading={groupLookup.loading}
              selectedLabel={groupLookup.selectedLabel}
              placeholder="Unassigned"
              emptyMessage="No client groups match"
              allowClear clearLabel="Unassigned"
            />
          </Field>
        </div>

        <button type="button" onClick={() => setShowRegistration(v => !v)} aria-expanded={showRegistration} style={s.disclosure}>
          <span aria-hidden="true" style={{ display: 'inline-block', transform: showRegistration ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>›</span>
          Registration details <span style={{ color: '#9CA3AF', fontWeight: 400 }}>(optional: address, GST, phone)</span>
        </button>
        {showRegistration && (
          <div style={s.grid}>
            <Field label="Registered address" wide>
              <input name="registeredAddress" value={form.registeredAddress} onChange={set} placeholder="Street, city, state" style={s.input} />
            </Field>
            <Field label="GSTIN / tax ID">
              <input name="gstNumber" value={form.gstNumber} onChange={set} placeholder="22AAAAA0000A1Z5" style={s.input} />
            </Field>
            <Field label="Primary contact phone">
              <input name="primaryContactPhone" value={form.primaryContactPhone} onChange={set} placeholder="+91 98765 43210" style={s.input} />
            </Field>
          </div>
        )}
      </Section>

      <Section n={2} title="Bands & policy" hint="The client's grades, junior to senior, and the policy that applies to them.">
        <BandLadderEditor bands={bands} onChange={setBands} disabled={submitting} />
        <Field label="Policy group" hint="Reuse one of your policy templates. Without one, bookings aren't checked against any policy until a group is linked.">
          <select name="policyGroupId" value={form.policyGroupId} onChange={set} style={s.input}>
            <option value="">None yet: assign later</option>
            {policyGroups.map(g => (
              <option key={g.id} value={g.id}>
                {g.name}{g.code ? ` (${g.code})` : ''}{g.bandRanks.length > 0 ? ` · ranks ${g.bandRanks.join(', ')}` : ' · no ranks yet'}
              </option>
            ))}
          </select>
        </Field>
      </Section>

      <Section n={3} title="Corporate admin" hint="Gets the invite and sets up the rest of the company.">
        <div style={s.grid}>
          <Field label="Full name" required>
            <input name="adminName" value={form.adminName} onChange={set} required placeholder="Jane Smith" style={s.input} />
          </Field>
          <Field label="Work email" required>
            <input name="adminEmail" type="email" value={form.adminEmail} onChange={set} required placeholder="jane@acmecorp.com" style={s.input} />
          </Field>
        </div>
      </Section>

      <Section n={4} title="Employees" hint="Optional. Add a few by hand, or many at once from a CSV. More can be added later on Traveller profiles." last>
        <RosterInput rows={validated} setRows={setRoster} bands={bands} adminEmail={form.adminEmail} disabled={submitting} />
      </Section>

      {error && <p role="alert" style={s.error}>{error}</p>}

      <div style={s.footer}>
        <span style={s.summary}>{summary}</span>
        <span style={{ display: 'flex', gap: 10 }}>
          <button type="button" onClick={onCancel} style={s.ghostBtn}>Cancel</button>
          <button type="submit" disabled={submitting} style={{ ...s.primaryBtn, opacity: submitting ? 0.7 : 1 }}>
            {submitting ? 'Creating…' : 'Create client'}
          </button>
        </span>
      </div>
    </form>
  )
}

function Section({ n, title, hint, last, children }: { n: number; title: string; hint: string; last?: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={title} style={{ ...s.section, ...(last ? { borderBottom: 0 } : {}) }}>
      <div style={s.sectionSide}>
        <span style={s.step}>{n}</span>
        <div>
          <h3 style={s.sectionTitle}>{title}</h3>
          <p style={s.sectionHint}>{hint}</p>
        </div>
      </div>
      <div style={s.sectionBody}>{children}</div>
    </section>
  )
}

// plain: a <div>, for a control with buttons of its own (a picker), which a
// <label> must not wrap.
function Field({ label, required, wide, plain, hint, children }: { label: string; required?: boolean; wide?: boolean; plain?: boolean; hint?: React.ReactNode; children: React.ReactNode }) {
  const Tag = plain ? 'div' : 'label'
  return (
    <Tag style={{ ...s.field, gridColumn: wide ? '1 / -1' : undefined }}>
      <span style={s.label}>{label}{required && <span style={{ color: '#B91C1C' }} aria-hidden="true"> *</span>}</span>
      {children}
      {hint && <span style={s.hint}>{hint}</span>}
    </Tag>
  )
}

const s: Record<string, React.CSSProperties> = {
  card: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 14, marginBottom: 24, overflow: 'hidden' },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, padding: '20px 24px', borderBottom: '1px solid #F3F4F6' },
  title: { fontSize: 17, fontWeight: 700, color: '#111827', margin: 0, letterSpacing: '-0.2px' },
  sub: { fontSize: 13, color: '#6B7280', margin: '4px 0 0', lineHeight: 1.5 },
  close: { width: 32, height: 32, borderRadius: 8, background: 'transparent', border: '1px solid #E5E7EB', color: '#6B7280', fontSize: 13, cursor: 'pointer', flex: 'none' },
  section: { display: 'flex', flexWrap: 'wrap', gap: '14px 32px', padding: '22px 24px', borderBottom: '1px solid #F3F4F6' },
  sectionSide: { flex: '0 1 230px', display: 'flex', gap: 12, alignItems: 'flex-start' },
  step: { width: 24, height: 24, borderRadius: 999, background: '#000835', color: '#fff', fontSize: 12, fontWeight: 700, display: 'grid', placeItems: 'center', flex: 'none', marginTop: 1 },
  sectionTitle: { fontSize: 14, fontWeight: 600, color: '#111827', margin: 0 },
  sectionHint: { fontSize: 12.5, color: '#6B7280', margin: '3px 0 0', lineHeight: 1.5 },
  sectionBody: { flex: '1 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 },
  field: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
  label: { fontSize: 12.5, fontWeight: 500, color: '#374151' },
  hint: { fontSize: 12, color: '#9CA3AF', lineHeight: 1.5 },
  input: { height: 40, padding: '0 12px', fontSize: 13.5, color: '#111827', background: '#fff', border: '1px solid #D1D5DB', borderRadius: 8, outline: 'none', width: '100%', boxSizing: 'border-box' },
  link: { color: '#000835', fontWeight: 600, textDecoration: 'underline' },
  disclosure: { alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8, background: 'none', border: 0, padding: 0, fontSize: 13, fontWeight: 600, color: '#111827', cursor: 'pointer' },
  error: { fontSize: 13, color: '#B91C1C', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '10px 12px', margin: '0 24px 16px' },
  footer: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap', padding: '16px 24px', background: '#F9FAFB', borderTop: '1px solid #E5E7EB' },
  summary: { fontSize: 12.5, color: '#4B5563', minWidth: 0, flex: '1 1 300px' },
  ghostBtn: { height: 40, padding: '0 18px', background: '#fff', color: '#374151', fontSize: 13.5, fontWeight: 500, border: '1px solid #D1D5DB', borderRadius: 8, cursor: 'pointer' },
  primaryBtn: { height: 40, padding: '0 20px', background: '#000835', color: '#fff', fontSize: 13.5, fontWeight: 600, border: 0, borderRadius: 8, cursor: 'pointer' },
}
