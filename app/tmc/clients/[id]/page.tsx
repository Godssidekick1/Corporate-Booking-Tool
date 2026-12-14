'use client'

import { useEffect, useRef, useState } from 'react'
import { SkeletonHeader, SkeletonTabs, SkeletonRecord } from '@/app/components/Skeleton'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import CountryDropdown from '@/app/components/CountryDropdown'
import StateDropdown from '@/app/components/StateDropdown'
import CityDropdown from '@/app/components/CityDropdown'
import SearchableSelect from '@/app/components/SearchableSelect'
import Tabs, { useUrlTab } from '@/app/components/Tabs'
import { useLookup } from '@/app/hooks/useLookup'
import Toggle from './Toggle'
import GstTab from './GstTab'
import AllocationsTab from './AllocationsTab'
import { Field, s, type Client } from './shared'
import { APPROVAL_CATEGORIES, APPROVAL_CATEGORY_LABELS } from '@/app/lib/approval-engine/categories'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'

// ── Corporate Settings ───────────────────────────────────────────────────────
// Everything the TMC configures about one client, in one place.
//
// THIS IS THE CLIENT DETAIL PAGE, not a screen beside it. Every per-client
// concern in this app — policy groups, approval templates, corporate cards,
// buckets — was configured master-first: pick the policy group, then the client.
// There was never a client-first view of any of it, and this route edited only
// the columns on the `clients` row and linked nowhere.
//
// Two doors onto one row is fine; two rows holding one fact is not. So the
// masters still DEFINE what a policy group or a chain contains, and this screen
// decides which one a client GETS.
//
// TABS, NOT AN ACCORDION. Nine collapsed panels meant the shape of the screen
// depended on what you had opened, and no two people saw the same page. Six tabs
// with the policy row's styling means one place is open at a time and the URL
// says which.
// ─────────────────────────────────────────────────────────────────────────────

interface AdminUser { id: string; full_name: string; email: string; status: string }
interface PolicyLink { policyGroupId: string; group: { id: string; name: string; bandRanks: number[] } | null }

const SIZES = ['1-50', '51-200', '201-1000', '1001+']
const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York']
const BOOKING_MODES = [
  { value: 'sbt', label: 'SBT — travellers book for themselves' },
  { value: 'cbt', label: 'CBT — counsellors book on their behalf' },
  { value: 'both', label: 'Hybrid — both' },
]
const APPROVAL_MODES = [
  { value: 'before_booking', label: 'Required before booking' },
  { value: 'not_required', label: 'Not required' },
]

// The trip sign-off: the whole trip, approved once when it is ready -- not each
// booking (that is air approval, above). Off unless a company wants it.
const TRIP_APPROVAL_MODES = [
  { value: 'not_required', label: 'Not required' },
  { value: 'on_submit', label: 'Required when the trip is submitted' },
]

// Expense claims (app/lib/expenses): set apart from flights and hotels, with
// their own chain ("Expense claims" in the approval chain screens).
const EXPENSE_APPROVAL_MODES = [
  { value: 'every_claim', label: 'Every claim' },
  { value: 'flagged_only', label: 'Only claims with a flag' },
  { value: 'not_required', label: 'Not required (approved on submit)' },
]

const TAB_IDS = ['identity', 'gst', 'contacts', 'controls', 'allocations', 'policy', 'refunds'] as const
type TabId = typeof TAB_IDS[number]

export default function CorporateSettingsPage() {
  const params = useParams()
  const clientId = params.id as string

  // Deep-linkable: "take me to this client's policy" is one href from anywhere.
  const [tab, setTab] = useUrlTab<TabId>('tab', 'identity', TAB_IDS)

  const [client, setClient] = useState<Client | null>(null)
  const [form, setForm] = useState<Partial<Client>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [dirty, setDirty] = useState(false)

  const [admins, setAdmins] = useState<AdminUser[]>([])
  const [policyLinks, setPolicyLinks] = useState<PolicyLink[]>([])
  const [approvalDefaults, setApprovalDefaults] = useState<Record<string, string | null>>({})
  const [gstCount, setGstCount] = useState<number | undefined>(undefined)
  // The outcome of "Send reset", shown under that admin's row, not at the top
  // of the page where it was out of sight of the button.
  const [resetNote, setResetNote] = useState<{ id: string; ok: boolean; text: string } | null>(null)

  function set<K extends keyof Client>(key: K, value: Client[K]) {
    setForm(prev => ({ ...prev, [key]: value }))
    setDirty(true); setSuccess('')
  }

  const groupLookup = useLookup('/api/tmc/client-groups', form.client_group_id ?? '', {
    toOption: row => ({
      id: String(row.id),
      label: String(row.name),
      sublabel: [row.group_code, row.city].filter(Boolean).join(' · ') || undefined,
    }),
  })
  const branchLookup = useLookup('/api/tmc/branches', form.branch_id ?? '', {
    toOption: row => ({
      id: String(row.id),
      label: String(row.name),
      sublabel: row.branch_no ? `Office ${row.branch_no}` : undefined,
    }),
  })

  // Server-searched, like every other picker here. A plain fetch of
  // /api/tmc/tcs would show only the first ten counsellors — that endpoint has
  // been paged since pagination landed — so a TMC with a large desk could not
  // pick most of its own people as account manager.
  const managerLookup = useLookup('/api/tmc/tcs', form.managed_by ?? '', {
    toOption: row => ({
      id: String(row.id),
      label: String(row.full_name),
      sublabel: row.email ? String(row.email) : undefined,
    }),
  })

  useEffect(() => {
    fetch(`/api/tmc/clients/${clientId}`)
      .then(r => r.json())
      .then(clientData => {
        if (!clientData.ok) { setError(clientData.error || 'Could not load client.'); return }
        setClient(clientData.client)
        setForm(clientData.client)
      })
      .catch(() => setError('Could not load client.'))
      .finally(() => setLoading(false))
  }, [clientId])

  // Loaded when their tab is first opened rather than on page load — four round
  // trips for panels most visits never reach is three too many. The accordion
  // did this through onFirstOpen; with tabs it is keyed on which tab has been
  // seen, which is the same idea with a simpler trigger.
  //
  // A ref, not state: "which tabs have been visited" is bookkeeping that nothing
  // renders, so putting it in state would cause a second render on every first
  // visit for no visible change.
  const seen = useRef<Set<TabId>>(new Set(['identity']))

  useEffect(() => {
    if (seen.current.has(tab)) return
    seen.current.add(tab)

    if (tab === 'policy') {
      fetch(`/api/tmc/client-policy-groups?clientId=${clientId}`).then(r => r.json())
        .then(d => { if (d.ok) setPolicyLinks(d.links) })
      fetch(`/api/tmc/approval-assignments?clientId=${clientId}`).then(r => r.json())
        .then(d => { if (d.ok) setApprovalDefaults(d.defaults ?? {}) })
    }
    if (tab === 'contacts') {
      fetch(`/api/tmc/clients/${clientId}/admin-access`).then(r => r.json())
        .then(d => { if (d.ok) setAdmins(d.admins) })
    }
  }, [tab, clientId])

  async function save() {
    setSaving(true); setError(''); setSuccess('')
    try {
      const res = await fetch(`/api/tmc/clients/${clientId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error || 'Could not save changes.'); return }
      setClient(data.client)
      setForm(data.client)
      setDirty(false)
      setSuccess('Saved.')
    } finally { setSaving(false) }
  }

  const ask = useConfirm()
  async function sendReset(admin: AdminUser) {
    if (!(await ask({
      title: 'Send a password reset?',
      message: 'They will get a link to choose a new password. You will not see it: nobody but them ever does.',
      details: [{ label: 'To', value: admin.email }],
      confirmLabel: 'Send reset link',
    }))) return

    setResetNote(null)
    const d = await fetch(`/api/tmc/clients/${clientId}/admin-access`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeId: admin.id }),
    }).then(r => r.json()).catch(() => ({ ok: false, error: 'Could not send the reset. Check your connection and try again.' }))

    setResetNote({ id: admin.id, ok: !!d.ok, text: d.ok ? d.message : d.error || 'Could not send the reset.' })
  }

  if (loading) return <div className="page-frame medium" style={s.root}><SkeletonHeader /><SkeletonTabs count={6} /><SkeletonRecord /></div>
  if (!client) return <div className="page-frame medium" style={s.root}><p style={s.error}>{error || 'Client not found.'}</p></div>

  const offCount = [
    form.booking_activation, form.hold_activation, form.dom_ticketing,
    form.intl_ticketing, form.policy_controlling,
  ].filter(v => v === false).length

  return (
    <div className="page-frame medium" style={s.root}>
      <div style={s.header}>
        <Link href="/tmc/clients" style={s.backLink}>← All clients</Link>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <h1 style={s.heading}>{client.name}</h1>
          {/* The desk books for this client's people (/tmc/book), narrowed to them. */}
          <Link href={`/tmc/book?client=${client.id}`} style={s.backLink}>Book for someone here →</Link>
        </div>
        <p style={s.sub}>
          Corporate settings — what this client can do, which masters apply to them, and who to
          contact.
        </p>
      </div>

      {/* Whose settings these are, kept on screen across every tab. */}
      <div style={s.idStrip}>
        {client.client_code && <span style={{ ...s.idChipStrong, ...s.mono }}>{client.client_code}</span>}
        <span style={s.idChip}>{groupLookup.selectedLabel || 'No client group'}</span>
        <span style={s.idChip}>{client.status === 'active' ? 'Active' : 'Inactive'}</span>
        <span style={s.idChip}>Registered {new Date(client.created_at).toLocaleDateString()}</span>
      </div>

      {error && <div style={s.errorBanner}>{error}</div>}
      {success && <div style={s.successBanner}>{success}</div>}

      <Tabs<TabId>
        active={tab}
        onChange={setTab}
        tabs={[
          { id: 'identity', label: 'Identity', hint: 'Who this client is, the references your finance system knows them by, and where they are registered.' },
          { id: 'gst', label: 'GST', count: gstCount, hint: 'Every registration this client bills under.' },
          { id: 'contacts', label: 'Contacts & access', hint: 'Which office looks after them, who owns the relationship, and their own administrators.' },
          { id: 'controls', label: 'Controls', count: offCount || undefined, hint: 'What this client’s people can actually do. Each switch says what it stops.' },
          { id: 'allocations', label: 'Allocations', hint: 'Buckets, deal codes, payment methods and who pays — everything handed to this client.' },
          { id: 'policy', label: 'Policy & approvals', hint: 'Which policy governs them and whether bookings need approval. Edited on the masters.' },
          { id: 'refunds', label: 'Refunds', hint: 'What this client gets back when a ticket is cancelled: the starting point of every refund, which the desk can still change per refund.' },
        ]}
      />

      {/* ── Identity ─────────────────────────────────────────────────────── */}
      {tab === 'identity' && (
        <>
          <div style={s.grid}>
            <Field label="Client name">
              <input value={form.name ?? ''} onChange={e => set('name', e.target.value)} style={s.input} />
            </Field>
            <Field label="Client code" hint="Quoted on invoices. Unique across your TMC.">
              <input
                value={form.client_code ?? ''}
                onChange={e => set('client_code', e.target.value.toUpperCase())}
                placeholder="15A003" style={{ ...s.input, ...s.mono }}
              />
            </Field>
            <Field label="Client group">
              <SearchableSelect
                value={form.client_group_id ?? ''}
                onChange={id => set('client_group_id', id || null)}
                options={groupLookup.options} onSearch={groupLookup.onSearch}
                loading={groupLookup.loading} selectedLabel={groupLookup.selectedLabel}
                placeholder="Unassigned" emptyMessage="No client groups match"
                allowClear clearLabel="Unassigned"
              />
            </Field>

            <Field label="SAP customer code" hint="Recorded only — nothing here talks to SAP.">
              <input
                value={form.sap_customer_code ?? ''}
                onChange={e => set('sap_customer_code', e.target.value)}
                style={{ ...s.input, ...s.mono }}
              />
            </Field>
            <Field label="SAP group code">
              <input
                value={form.sap_group_code ?? ''}
                onChange={e => set('sap_group_code', e.target.value)}
                style={{ ...s.input, ...s.mono }}
              />
            </Field>
            <Field label="User category" hint="Who does the booking. Called booking mode elsewhere.">
              <select value={form.booking_mode ?? 'sbt'} onChange={e => set('booking_mode', e.target.value as Client['booking_mode'])} style={s.input}>
                {BOOKING_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>

            <Field label="Industry">
              <input value={form.industry ?? ''} onChange={e => set('industry', e.target.value)} style={s.input} />
            </Field>
            <Field label="Size">
              <select value={form.size ?? ''} onChange={e => set('size', e.target.value || null)} style={s.input}>
                <option value="">Not recorded</option>
                {SIZES.map(v => <option key={v} value={v}>{v} employees</option>)}
              </select>
            </Field>
            <Field label="Status">
              <select value={form.status ?? 'active'} onChange={e => set('status', e.target.value)} style={s.input}>
                <option value="active">Active</option>
                <option value="inactive">Inactive — no new bookings</option>
              </select>
            </Field>

            <Field label="Timezone">
              <select value={form.timezone ?? 'Asia/Kolkata'} onChange={e => set('timezone', e.target.value)} style={s.input}>
                {TIMEZONES.map(tz => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </Field>
          </div>

          <p style={s.subLabel}>Address</p>
          <p style={s.blockDesc}>
            Where this client is registered. Your own registered address — the one you raise
            invoices from — lives on branches instead. A GST registration can carry its own
            address, on the GST tab.
          </p>
          <div style={s.grid}>
            <Field label="Address line 1" span={2}>
              <input value={form.address_1 ?? ''} onChange={e => set('address_1', e.target.value)} style={s.input} />
            </Field>
            <Field label="Address line 2">
              <input value={form.address_2 ?? ''} onChange={e => set('address_2', e.target.value)} style={s.input} />
            </Field>
            <Field label="Country">
              {/* A new country's states are different ones: clear state and city. */}
              <CountryDropdown value={form.country ?? ''} onChange={v => {
                if (v !== (form.country ?? '')) { set('state', null); set('city', null) }
                set('country', v)
              }} />
            </Field>
            <Field label="State">
              <StateDropdown value={form.state ?? ''} onChange={v => set('state', v)} country={form.country ?? undefined} />
            </Field>
            <Field label="City">
              <CityDropdown value={form.city ?? ''} onChange={v => set('city', v)} country={form.country ?? undefined} state={form.state ?? undefined} />
            </Field>
            <Field label="Pincode">
              <input value={form.pincode ?? ''} onChange={e => set('pincode', e.target.value)} style={s.input} />
            </Field>
          </div>

          {client.registered_address && (
            <p style={s.legacyNote}>
              <strong>Previously recorded as one line:</strong> {client.registered_address}
              <br />
              Kept as-is rather than split automatically — nobody can tell where that string&rsquo;s
              commas were meant to go. Copy what you need into the fields above.
            </p>
          )}
        </>
      )}

      {/* ── GST ──────────────────────────────────────────────────────────── */}
      {tab === 'gst' && <GstTab clientId={clientId} onCount={setGstCount} />}

      {/* ── Contacts & access ────────────────────────────────────────────── */}
      {tab === 'contacts' && (
        <>
          <div style={s.grid}>
            <Field label="Branch / sales office" hint="Drives which branch-scoped payment method applies.">
              <SearchableSelect
                value={form.branch_id ?? ''}
                onChange={id => set('branch_id', id || null)}
                options={branchLookup.options} onSearch={branchLookup.onSearch}
                loading={branchLookup.loading} selectedLabel={branchLookup.selectedLabel}
                placeholder="No branch" emptyMessage="No branches match"
                allowClear clearLabel="No branch"
              />
            </Field>
            <Field label="Account manager (KAM)">
              <SearchableSelect
                value={form.managed_by ?? ''}
                onChange={id => set('managed_by', id || null)}
                options={managerLookup.options} onSearch={managerLookup.onSearch}
                loading={managerLookup.loading} selectedLabel={managerLookup.selectedLabel}
                placeholder="Unassigned" emptyMessage="No staff match"
                allowClear clearLabel="Unassigned"
              />
            </Field>
            <Field label="Email">
              <input type="email" value={form.email ?? ''} onChange={e => set('email', e.target.value)} style={s.input} />
            </Field>

            <Field label="Mobile">
              <input value={form.primary_contact_phone ?? ''} onChange={e => set('primary_contact_phone', e.target.value)} style={s.input} />
            </Field>
            <Field label="Phone" span={2}>
              <input value={form.phone ?? ''} onChange={e => set('phone', e.target.value)} style={s.input} />
            </Field>

            <Field label="Collections contact">
              <input value={form.collections_name ?? ''} onChange={e => set('collections_name', e.target.value)} style={s.input} />
            </Field>
            <Field label="Collections email">
              <input type="email" value={form.collections_email ?? ''} onChange={e => set('collections_email', e.target.value)} style={s.input} />
            </Field>
            <Field label="Collections mobile">
              <input value={form.collections_mobile ?? ''} onChange={e => set('collections_mobile', e.target.value)} style={s.input} />
            </Field>
          </div>

          <p style={s.subLabel}>Admin access</p>
          <p style={s.blockDesc}>
            The client&rsquo;s own administrators. You can send them a reset link — you cannot see
            or set a password, and neither can anyone else here.
          </p>
          {admins.length === 0 ? (
            <p style={s.hint}>No corporate admins on this client yet.</p>
          ) : (
            <ul style={s.linkList}>
              {admins.map(a => (
                <li key={a.id} style={s.linkItem}>
                  <span style={s.linkName}>{a.full_name}</span>
                  <span style={s.muted}>{a.email} · {a.status}</span>
                  <button onClick={() => sendReset(a)} style={s.ghostBtn}>Send reset</button>
                  {resetNote?.id === a.id && (
                    <p role={resetNote.ok ? 'status' : 'alert'} style={{ ...(resetNote.ok ? s.successNote : s.errorNote), flexBasis: '100%', margin: '4px 0 0' }}>
                      {resetNote.text}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p style={s.hint}>
            To make someone a corporate admin, or remove one, open them in{' '}
            <Link href={`/tmc/configurations/traveller-profiles?client=${clientId}&admins=1`}>Traveller profiles</Link>.
          </p>
        </>
      )}

      {/* ── Controls ─────────────────────────────────────────────────────── */}
      {tab === 'controls' && (
        <>
          {offCount > 0 && (
            <p style={s.hint}>
              <span style={s.warnBadge}>{offCount} switched off</span>
            </p>
          )}
          <div style={s.toggles}>
            <Toggle
              label="Booking activation" checked={form.booking_activation !== false}
              onChange={v => set('booking_activation', v)}
              effect="Off: no new bookings can be confirmed at all."
            />
            <Toggle
              label="Hold activation" checked={form.hold_activation !== false}
              onChange={v => set('hold_activation', v)}
              effect="Off: a PNR cannot be held unticketed. Holding is what booking-without-ticketing means here."
            />
            <Toggle
              label="Domestic ticketing" checked={form.dom_ticketing !== false}
              onChange={v => set('dom_ticketing', v)}
              effect="Off: domestic bookings can be held but not ticketed."
            />
            <Toggle
              label="International ticketing" checked={form.intl_ticketing !== false}
              onChange={v => set('intl_ticketing', v)}
              effect="Off: international bookings can be held but not ticketed."
            />
            <Toggle
              label="Policy controlling" checked={form.policy_controlling !== false}
              onChange={v => set('policy_controlling', v)}
              effect="Off: bookings are recorded as unchecked rather than compliant — not the same as green."
            />
            <Toggle
              label="Personal bookings" checked={form.personal_bookings_allowed === true}
              onChange={v => set('personal_bookings_allowed', v)}
              effect="On: travellers whose policy group allows personal trips may mark a trip as personal: not checked against policy, no approval, paid by their own card."
            />
            <Toggle
              label="Guest bookings" checked={form.guest_bookings_allowed !== false}
              onChange={v => set('guest_bookings_allowed', v)}
              effect="Off: every booking is for an employee; the ‘A guest’ option is not offered. On: a policy group can still refuse guests for its bands."
            />
            <Field label="Ticket footer" hint="Printed at the foot of this company's e-tickets: a helpline, a travel desk address. Up to 500 characters.">
              <textarea
                value={form.ticket_footer_text ?? ''}
                maxLength={500} rows={3}
                onChange={e => set('ticket_footer_text', e.target.value)}
                style={{ ...s.input, height: 'auto', padding: '8px 10px', resize: 'vertical' as const }}
              />
            </Field>
            <Toggle
              label="Hold auto-issue" checked={form.hold_auto_issue === true}
              onChange={v => set('hold_auto_issue', v)}
              effect="Would ticket a held booking automatically. No auto-issue path exists yet."
              reserved
            />
            <Toggle
              label="SBT ticketing" checked={form.sbt_ticketing !== false}
              onChange={v => set('sbt_ticketing', v)}
              effect="Would decide whether self-booking travellers may ticket. The rule has not been settled."
              reserved
            />
          </div>

          <p style={s.subLabel}>Commercials</p>
          <p style={s.blockDesc}>
            Whether each kind of commercial rule is applied to this client&rsquo;s fares. Switching
            one off leaves the rules assigned to them intact — turning it back on does not mean
            rebuilding anything. Which rules actually reach them is on the Allocations tab.
          </p>
          <div style={s.toggles}>
            <Toggle
              label="Markup" checked={form.markup_active !== false}
              onChange={v => set('markup_active', v)}
              effect="Off: this client sees the airline fare. On: markup is added to it and never shown as a separate line."
            />
            <Toggle
              label="Discount" checked={form.discount_active !== false}
              onChange={v => set('discount_active', v)}
              effect="Off: no discount is applied even where one reaches them. On, the airline does not fund it — it comes out of your margin."
            />
            <Toggle
              label="Processing fee" checked={form.processing_fee_active !== false}
              onChange={v => set('processing_fee_active', v)}
              effect="Off: no fee is charged even where one reaches them. On, it is its own line, multiplied by passengers and, if charged per sector, by sectors."
            />
          </div>
        </>
      )}

      {/* ── Allocations ──────────────────────────────────────────────────── */}
      {tab === 'allocations' && <AllocationsTab clientId={clientId} form={form} set={set} />}

      {/* ── Policy & approvals ───────────────────────────────────────────── */}
      {tab === 'policy' && (
        <>
          <div style={s.grid}>
            <Field label="Air approval">
              <select
                value={form.air_approval_mode ?? 'before_booking'}
                onChange={e => set('air_approval_mode', e.target.value)}
                style={s.input}
              >
                {APPROVAL_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="Hotel approval">
              <select
                value={form.hotel_approval_mode ?? 'before_booking'}
                onChange={e => set('hotel_approval_mode', e.target.value)}
                style={s.input}
              >
                {APPROVAL_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="Trip sign-off" hint="Travellers submit a finished trip; the chain assigned for 'Trip sign-off' approves it.">
              <select
                value={form.trip_approval_mode ?? 'not_required'}
                onChange={e => set('trip_approval_mode', e.target.value)}
                style={s.input}
              >
                {TRIP_APPROVAL_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="Expense claims approval" hint="Who approves is the chain assigned for 'Expense claims', usually finance. A flag is a policy limit passed, a missing receipt, a possible duplicate or an unclear photo.">
              <select
                value={form.expense_approval_mode ?? 'every_claim'}
                onChange={e => set('expense_approval_mode', e.target.value)}
                style={s.input}
              >
                {EXPENSE_APPROVAL_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="Expenses" hint="Employees add expenses with receipts and claim them; finance approves and pays them back. Limits per band are in each policy group's Expenses sections.">
              <select
                value={form.expenses_enabled ? 'on' : 'off'}
                onChange={e => set('expenses_enabled', e.target.value === 'on')}
                style={s.input}
              >
                <option value="off">Off</option>
                <option value="on">On, for everyone at the company</option>
              </select>
            </Field>
            <Field label="Receipt needed above (₹)" hint="Below this an expense can be claimed without a receipt. 0: every expense needs one. A policy group can set its own.">
              <input
                type="number" min={0} step={1}
                value={form.expense_receipt_required_above ?? 500}
                onChange={e => set('expense_receipt_required_above', e.target.value === '' ? 0 : Number(e.target.value))}
                style={s.input}
              />
            </Field>
            <Field label="Oldest expense that can be claimed (days)">
              <input
                type="number" min={1} max={365} step={1}
                value={form.expense_max_age_days ?? 60}
                onChange={e => set('expense_max_age_days', e.target.value === '' ? 60 : Math.round(Number(e.target.value)))}
                style={s.input}
              />
            </Field>
            <Field label="Within-policy bookings" hint="A fare within every cap and rule. Set here, this overrides every policy group linked to the company; left to the group, each band follows its own (approved automatically if the group says nothing). A fare needing approval, or out of policy, always goes for approval.">
              <select
                value={form.within_policy_approval ?? ''}
                onChange={e => set('within_policy_approval', e.target.value === '' ? null : e.target.value)}
                style={s.input}
              >
                <option value="">Follow the policy group</option>
                <option value="auto">Approved automatically, for everyone</option>
                <option value="required">Sent for approval, for everyone</option>
              </select>
            </Field>
            <Field label="Out-of-policy fares" hint="Beyond a fare cap's grace, or a rule broken. A fare that only needs approval can always be booked.">
              <select
                value={form.out_of_policy_handling ?? 'approve'}
                onChange={e => set('out_of_policy_handling', e.target.value)}
                style={s.input}
              >
                <option value="approve">Allow, with approval</option>
                <option value="block_red">Block out-of-policy fares</option>
              </select>
            </Field>
            <Field label="Reason for out-of-policy fares" hint="Whoever books a fare that needs approval or is out of policy says why; the approver sees it. The desk at a CBT-only client always does.">
              <select
                value={form.out_of_policy_reason_required ? 'yes' : 'no'}
                onChange={e => set('out_of_policy_reason_required', e.target.value === 'yes')}
                style={s.input}
              >
                <option value="no">Not asked</option>
                <option value="yes">Required from everyone</option>
              </select>
            </Field>
            <Field label="Re-approve a fare that rises" hint="Booking an approved fare whose price has to be checked again: a rise above this sends it back for approval. Empty: never.">
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="number" min={0} step="any" placeholder="e.g. 5"
                  value={form.fare_rise_reapproval ?? ''}
                  onChange={e => set('fare_rise_reapproval', e.target.value === '' ? null : Number(e.target.value))}
                  style={{ ...s.input, flex: 1 }}
                />
                <select
                  value={form.fare_rise_reapproval_unit ?? 'pct'}
                  onChange={e => set('fare_rise_reapproval_unit', e.target.value)}
                  style={{ ...s.input, width: 150 }}
                >
                  <option value="pct">% of the fare</option>
                  <option value="inr">₹</option>
                </select>
              </div>
            </Field>
            <Field label="Escalate a waiting approval" hint="After this many hours, the step passes to the approver's own manager, once. Empty: never.">
              <input
                type="number" min={1} max={720} step={1} placeholder="e.g. 24"
                value={form.approval_escalation_hours ?? ''}
                onChange={e => set('approval_escalation_hours', e.target.value === '' ? null : Math.round(Number(e.target.value)))}
                style={s.input}
              />
            </Field>
            <Field label="Duplicate bookings" hint="The traveller already has a live booking on the same route and day.">
              <select
                value={form.duplicate_booking_check ?? 'off'}
                onChange={e => set('duplicate_booking_check', e.target.value)}
                style={s.input}
              >
                <option value="off">Not checked</option>
                <option value="warn">Warn, and ask to confirm</option>
                <option value="block">Block the second booking</option>
              </select>
            </Field>
            <Field label="Policy control" hint="Switching this off is on the Controls tab.">
              <input
                readOnly disabled
                value={form.policy_controlling !== false ? 'Enforced' : 'Not enforced'}
                style={{ ...s.input, ...s.readOnly }}
              />
            </Field>
          </div>

          <p style={s.subLabel}>Policy groups covering this client</p>
          {policyLinks.length === 0 ? (
            <p style={s.hint}>
              None linked. Bookings will resolve to no policy and be reported as unevaluated.{' '}
              <Link href={`/tmc/configurations/policy?tab=clients&clientId=${clientId}`} style={s.inlineLink}>
                Link one →
              </Link>
            </p>
          ) : (
            <ul style={s.linkList}>
              {policyLinks.map(l => (
                <li key={l.policyGroupId} style={s.linkItem}>
                  {/* Straight to that group's rules, the way a chain name goes
                      to its template. Reading "ranks 1, 4, 9" and having to go
                      find the group yourself is a page switch for nothing. */}
                  <Link
                    href={`/tmc/configurations/policy?tab=groups&groupId=${l.policyGroupId}`}
                    style={{ ...s.linkName, ...s.inlineLink }}
                  >
                    {l.group?.name ?? 'Unknown group'}
                  </Link>
                  {l.group?.bandRanks?.length ? (
                    <span style={s.muted}>ranks {l.group.bandRanks.join(', ')}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p style={s.hint}>
            <Link href={`/tmc/configurations/policy?tab=clients&clientId=${clientId}`} style={s.inlineLink}>
              Edit policies →
            </Link>
          </p>

          <p style={s.subLabel}>Default approval chain</p>
          <ul style={s.linkList}>
            {APPROVAL_CATEGORIES.map(cat => (
              <li key={cat} style={s.linkItem}>
                <span style={s.linkName}>{APPROVAL_CATEGORY_LABELS[cat]}</span>
                <span style={s.muted}>
                  {approvalDefaults[cat]
                    ? 'Chain assigned'
                    : cat === 'trip' ? 'No chain — submitted trips are signed off at once' : 'No chain — bookings go through unapproved'}
                </span>
              </li>
            ))}
          </ul>
          <p style={s.hint}>
            <Link href={`/tmc/configurations/approvals?clientId=${clientId}`} style={s.inlineLink}>
              Assign chains →
            </Link>
          </p>
        </>
      )}

      {/* ── Refunds ──────────────────────────────────────────────────────── */}
      {/* The same rule as Configurations → Queues → Cancellation queues →
          Refund rules: one set of columns, edited from either place. */}
      {tab === 'refunds' && (
        <>
          <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
            <Toggle
              label="Refund the markup" checked={form.refund_markup === true}
              onChange={v => set('refund_markup', v)}
              effect="Off: the markup on a cancelled ticket is kept by the TMC and not paid back."
            />
            <Toggle
              label="Refund the processing fee" checked={form.refund_processing_fee === true}
              onChange={v => set('refund_processing_fee', v)}
              effect="Off: the processing fee is kept by the TMC and not paid back."
            />
          </div>
          <div style={s.grid}>
            <Field label="TMC cancellation fee" hint="Charged by the TMC on every cancelled ticket, on top of the airline's own charges. 0: none.">
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="number" min={0} step="any" placeholder="0"
                  value={form.tmc_cancellation_fee ?? 0}
                  onChange={e => set('tmc_cancellation_fee', e.target.value === '' ? 0 : Number(e.target.value))}
                  style={{ ...s.input, flex: 1 }}
                />
                <select
                  value={form.tmc_cancellation_fee_unit ?? 'amount'}
                  onChange={e => set('tmc_cancellation_fee_unit', e.target.value)}
                  style={{ ...s.input, width: 170 }}
                >
                  <option value="amount">₹ per ticket</option>
                  <option value="percent">% of what was paid</option>
                </select>
              </div>
            </Field>
            <Field label="GST rate on TMC charges" hint="Applied to the TMC cancellation fee: CGST + SGST within the same state, IGST across states.">
              <input
                type="number" min={0} max={100} step="any"
                value={form.gst_rate ?? 18}
                onChange={e => set('gst_rate', e.target.value === '' ? 0 : Number(e.target.value))}
                style={s.input}
              />
            </Field>
          </div>
          <p style={s.hint}>
            The airline&apos;s own cancellation charges always come off the refund. Every refund can still be
            adjusted line by line before it is processed.{' '}
            <Link href="/tmc/configurations/cancellation-queues" style={s.inlineLink}>Cancellation queues →</Link>
          </p>
        </>
      )}

      {dirty && (
        <div style={s.stickyBar}>
          <span style={s.stickyText}>You have unsaved changes.</span>
          <button onClick={save} disabled={saving} style={s.stickyBtn}>
            {saving ? 'Saving…' : 'Save changes →'}
          </button>
        </div>
      )}
    </div>
  )
}
