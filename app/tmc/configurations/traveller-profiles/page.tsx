'use client'

import { useEffect, useRef, useState } from 'react'
import { CLIENT_ROLES, CLIENT_ROLE_LABEL, isClientRole, type ClientRole } from '@/app/lib/clients/roles'
import { ListHeader, ListFilters, ListEmpty, list } from '@/app/components/config/ListPage'
import Papa from 'papaparse'
import SearchableSelect from '@/app/components/SearchableSelect'
import Pagination from '@/app/components/Pagination'
import { SkeletonTable } from '@/app/components/Skeleton'
import { usePagedList } from '@/app/hooks/usePagedList'
import { useLookup, clientOption } from '@/app/hooks/useLookup'
import Link from 'next/link'
import { CountrySelect, RegionSelect, CitySelect, DateField } from '@/app/components/places/PlacePickers'
import { genderForTitle, todayInput } from '@/app/lib/places/profileFormat'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'

// ── /tmc/configurations/traveller-profiles ─────────────────────────────────────────
// One screen for everything a travel desk maintains about a client's people:
// band, cost centre, department, designation, reporting line, and the passport
// and contact details a booking actually needs.
//
// Replaces the old Hierarchy page. Reporting line and band were two fields on a
// person; keeping them on a separate screen meant editing someone took two
// places and neither showed the whole record.
// ─────────────────────────────────────────────────────────────────────────────

interface Band { id: string; code: string; label: string; rank: number }
interface CostCentre { id: string; code: string; name: string }

interface TravelerProfile {
  title?: string
  gender?: string
  dateOfBirth?: string
  passportNumber?: string
  // The last four, from the list: the full number is a recorded "Show"
  // (app/lib/privacy/passport.ts).
  passportMasked?: string
  issuingCountry?: string
  nationality?: string
  passportExpiryDate?: string
  email?: string
  mobile?: string
  address?: string
  city?: string
  state?: string
  zipCode?: string
  country?: string
}

interface Employee {
  id: string
  // Present on the list across clients; with a client chosen, it is that one.
  client_id?: string
  client_name?: string | null
  full_name: string
  email: string
  role: string
  status: string
  band_code: string | null
  band_rank: number | null
  department: string | null
  cost_centre: string | null
  designation: string | null
  manager_id: string | null
  top_of_hierarchy: boolean
  traveler_profile: TravelerProfile | null
  trips: number
  profileComplete: boolean
  // Whether they have set a password. Invited and never accepted, or added
  // before every employee got credentials: they need an invite to sign in.
  can_sign_in: boolean
}

const TITLES = ['MR', 'MRS', 'MS', 'MSTR']
const GENDERS = ['Male', 'Female']
const TOP_OF_HIERARCHY = '__top__'

// Adding someone by hand takes only what a booking and the approval engine
// need; everything else is filled in from their profile once they are listed.
const ROLES: { value: string; label: string }[] = [
  { value: 'employee', label: 'Employee' },
  { value: 'finance', label: 'Finance' },
  { value: 'admin', label: 'Corporate admin' },
]
// What each role can do, under the role switch in the person panel.
const ROLE_HELP: Record<ClientRole, string> = {
  admin: "Manages this company's users and settings, and can book for colleagues where the company books for itself.",
  finance: 'Approves where an approval chain names finance, and sees spend reports.',
  employee: 'Travels and books for themselves.',
}

const EMPTY_PERSON = { fullName: '', email: '', role: 'employee', band: '' }

// Grouped so the panel reads as sections rather than one long column of inputs.
// How each field is entered. Countries, states and cities are picked from the
// GeoNames lists, dates from a calendar: typed free text is how a profile ended
// up with nationality "Indian", which the airline does not accept.
type FieldKind = 'text' | 'pastDate' | 'futureDate' | 'country' | 'state' | 'city'

const PROFILE_SECTIONS: { heading: string; fields: { key: keyof TravelerProfile; label: string; placeholder?: string; kind?: FieldKind }[] }[] = [
  {
    heading: 'Identity',
    fields: [
      { key: 'dateOfBirth', label: 'Date of birth', kind: 'pastDate' },
      { key: 'nationality', label: 'Nationality', kind: 'country' },
    ],
  },
  {
    heading: 'Passport',
    fields: [
      { key: 'passportNumber', label: 'Passport number' },
      { key: 'passportExpiryDate', label: 'Expiry', kind: 'futureDate' },
      { key: 'issuingCountry', label: 'Issuing country', kind: 'country' },
    ],
  },
  {
    heading: 'Contact',
    fields: [
      { key: 'mobile', label: 'Mobile' },
      { key: 'email', label: 'Contact email' },
      { key: 'address', label: 'Address' },
      { key: 'country', label: 'Country', kind: 'country' },
      { key: 'state', label: 'State', kind: 'state' },
      { key: 'city', label: 'City', kind: 'city' },
      { key: 'zipCode', label: 'Postcode' },
    ],
  },
]

export default function TravellerProfilesPage() {
  const [clientId, setClientId] = useState('')
  // Server-searched: /api/tmc/clients is paged, so a single unfiltered fetch
  // offered only the first ten clients and the rest could not be found.
  const clientLookup = useLookup('/api/tmc/clients', clientId, { toOption: clientOption })

  // employees / bands / costCentres come from the paged hook further down.

  const [selectedId, setSelectedId] = useState('')
  const [draft, setDraft] = useState<Employee | null>(null)
  const [dirty, setDirty] = useState(false)

  const [saving, setSaving] = useState(false)
  const [inviting, setInviting] = useState(false)
  // The roster narrowed to the client's corporate admins.
  const [adminsOnly, setAdminsOnly] = useState(false)
  // Changing someone's role: the role asked for (awaiting confirmation), the
  // request in flight, and what came back (shown inside the panel).
  const [roleAsk, setRoleAsk] = useState<ClientRole | null>(null)
  const [roleBusy, setRoleBusy] = useState(false)
  const [roleMsg, setRoleMsg] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [importReport, setImportReport] = useState<{ updated: number; skipped: number; errors: { row: number; email: string; error: string }[] } | null>(null)

  const [adding, setAdding] = useState(false)
  const [newPerson, setNewPerson] = useState(EMPTY_PERSON)
  const [addError, setAddError] = useState('')
  const [addBusy, setAddBusy] = useState(false)

  const fileRef = useRef<HTMLInputElement>(null)
  const successTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function showSuccess(msg: string) {
    setSuccess(msg)
    if (successTimer.current) clearTimeout(successTimer.current)
    successTimer.current = setTimeout(() => setSuccess(''), 4000)
  }

  // Server-paged and server-searched. Searching the whole roster from the client
  // meant downloading it first, which is exactly what breaks once a client has a
  // few hundred people.
  const roster = usePagedList<Employee>('/api/tmc/traveler-profiles', {
    params: { clientId: clientId || undefined, role: adminsOnly ? 'admin' : undefined },
  })

  const employees = roster.items
  // The chosen client's bands, for adding a person (only with a client chosen).
  const bands = (roster.raw?.bands as Band[] | undefined) ?? []
  // The open person's client's bands and cost centres, for the panel: loaded
  // when someone is opened, since the list can span every client.
  const [panelRefs, setPanelRefs] = useState<{ clientId: string; bands: Band[]; costCentres: CostCentre[] } | null>(null)
  const panelBands = panelRefs?.bands ?? []
  const costCentres = panelRefs?.costCentres ?? []
  const personClient = (emp: { client_id?: string } | null) => emp?.client_id ?? clientId
  // "Reports to": anyone at the same client, searched (not just this page).
  const managerLookup = useLookup('/api/tmc/traveler-profiles', draft?.manager_id ?? '', {
    params: { clientId: personClient(draft) || undefined },
    enabled: Boolean(draft && personClient(draft)),
    toOption: row => ({ id: String(row.id), label: String(row.full_name), sublabel: row.designation ? String(row.designation) : undefined }),
  })

  function load() {
    roster.refetch()
  }

  // Clear the open profile when the roster is reloaded under it: after a save,
  // an import, or a page change, the row behind the panel may no longer exist.
  useEffect(() => {
    // Syncing panel state to the list underneath it, which the server owns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedId('')
    setDraft(null)
    setDirty(false)
    setImportReport(null)
  }, [clientId, roster.page, roster.search])

  const ask = useConfirm()
  const discard = () => ask({ title: 'Discard your changes?', message: 'Your edits to this profile are not saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing' })
  async function select(emp: Employee) {
    if (dirty && !(await discard())) return
    setSelectedId(emp.id)
    setDraft(structuredClone(emp))
    // The person's client's bands and cost centres, for the panel's pickers.
    const cid = personClient(emp)
    if (cid && panelRefs?.clientId !== cid) {
      if (cid === clientId && roster.raw) {
        setPanelRefs({ clientId: cid, bands, costCentres: (roster.raw?.costCentres as CostCentre[] | undefined) ?? [] })
      } else {
        setPanelRefs(null)
        fetch(`/api/tmc/traveler-profiles?clientId=${cid}&ids=${emp.id}`).then(r => r.json())
          .then(d => setPanelRefs({ clientId: cid, bands: d.bands ?? [], costCentres: d.costCentres ?? [] }))
          .catch(() => setPanelRefs({ clientId: cid, bands: [], costCentres: [] }))
      }
    }
    setDirty(false)
    setError('')
    setRoleAsk(null)
    setRoleMsg(null)
  }

  // Shared by the backdrop, the close button and Escape, so all three honour
  // the unsaved-changes guard rather than only the one that remembered to.
  async function closePanel() {
    if (dirty && !(await discard())) return
    setSelectedId('')
    setDraft(null)
    setDirty(false)
  }

  // Escape closes the panel. Bound only while it is open so the listener isn't
  // sitting on the document for the whole page lifetime.
  useEffect(() => {
    if (!draft) return

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closePanel()
    }

    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // closePanel closes over `dirty`, which is exactly what the guard needs to
    // read at press time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty])

  function edit(patch: Partial<Employee>) {
    setDraft(prev => (prev ? { ...prev, ...patch } : prev))
    setDirty(true); setSuccess('')
  }

  // The full passport number, on purpose: the server records each reveal.
  // Into the draft without marking it edited, so closing asks nothing.
  const [revealing, setRevealing] = useState(false)
  async function revealPassport(id: string) {
    setRevealing(true); setError('')
    try {
      const d = await fetch(`/api/tmc/traveler-profiles/${id}/passport`, { method: 'POST' }).then(r => r.json())
      if (!d.ok) { setError(d.error || 'Could not show the passport number.'); return }
      setDraft(prev => prev && prev.id === id ? { ...prev, traveler_profile: { ...(prev.traveler_profile ?? {}), passportNumber: d.passportNumber } } : prev)
    } catch {
      setError('Could not show the passport number.')
    } finally {
      setRevealing(false)
    }
  }

  function editProfile(key: keyof TravelerProfile, value: string) {
    setDraft(prev => prev
      ? { ...prev, traveler_profile: { ...(prev.traveler_profile ?? {}), [key]: value } }
      : prev)
    setDirty(true); setSuccess('')
  }

  async function save() {
    if (!draft) return
    setSaving(true); setError('')
    try {
      // Two endpoints because they own different things: the profile route
      // handles the person's record, the employees route owns the reporting
      // line, which the approval engine reads.
      const profileSave = fetch(`/api/tmc/traveler-profiles/${draft.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: draft.full_name,
          band: draft.band_code ?? undefined,
          costCentre: draft.cost_centre,
          department: draft.department,
          designation: draft.designation,
          profile: draft.traveler_profile ?? {},
        }),
      }).then(r => r.json())

      const original = employees.find(e => e.id === draft.id)
      const hierarchyChanged =
        original?.manager_id !== draft.manager_id ||
        original?.top_of_hierarchy !== draft.top_of_hierarchy

      const hierarchySave = hierarchyChanged
        ? fetch(`/api/tmc/employees/${draft.id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              managerId: draft.top_of_hierarchy ? null : draft.manager_id,
              topOfHierarchy: draft.top_of_hierarchy,
            }),
          }).then(r => r.json())
        : Promise.resolve({ ok: true })

      const [profileResult, hierarchyResult] = await Promise.all([profileSave, hierarchySave])

      if (!profileResult.ok) { setError(profileResult.error || 'Could not save the profile.'); return }
      if (!hierarchyResult.ok) { setError(hierarchyResult.error || 'Could not save the reporting line.'); return }

      // Re-read rather than patching a local array we no longer own: the row's
      // derived fields (profileComplete, trips) are computed server-side.
      roster.refetch()
      setDirty(false)
      showSuccess(`${draft.full_name} saved.`)
    } finally { setSaving(false) }
  }

  // A different client means different bands, so a half-filled form doesn't
  // carry across.
  // Opened from a client's "Contacts & access" tab: that client, admins only
  // (?client=<id>&admins=1). Read once after mount; window is not there on the
  // server render.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const fromUrl = q.get('client')
    // One-off sync from the URL on arrival.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (fromUrl) setClientId(fromUrl)
    if (q.get('admins') === '1') setAdminsOnly(true)
  }, [])

  function chooseClient(id: string) {
    setClientId(id)
    setAdding(false); setNewPerson(EMPTY_PERSON); setAddError('')
  }

  async function addPerson(e: React.FormEvent) {
    e.preventDefault()
    setAddBusy(true); setAddError('')
    try {
      const d = await fetch('/api/tmc/employees', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, ...newPerson }),
      }).then(r => r.json())

      if (!d.ok) { setAddError(d.error || 'Could not add this person.'); return }
      setAdding(false); setNewPerson(EMPTY_PERSON)
      roster.refetch()
      showSuccess(d.message)
    } finally { setAddBusy(false) }
  }

  // A role change is its own request, not part of Save: it changes what the
  // person can do at their company, so it is confirmed and applied on its own.
  async function changeRole(role: ClientRole) {
    if (!draft) return
    setRoleBusy(true); setRoleMsg(null)
    try {
      const res = await fetch(`/api/tmc/employees/${draft.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }),
      })
      const d = await res.json()
      if (!res.ok) { setRoleMsg({ kind: 'error', text: d.error || 'Could not change the role.' }); return }
      setDraft(prev => prev ? { ...prev, role } : prev)
      setRoleMsg(d.note
        ? { kind: 'warn', text: d.note }
        : { kind: 'ok', text: `${draft.full_name} is now ${CLIENT_ROLE_LABEL[role]}.` })
      roster.refetch()
    } catch {
      setRoleMsg({ kind: 'error', text: 'Could not reach the server. Check your connection and try again.' })
    } finally {
      setRoleBusy(false); setRoleAsk(null)
    }
  }

  async function sendInvite() {
    if (!draft) return
    setInviting(true); setError('')
    try {
      const d = await fetch(`/api/tmc/employees/${draft.id}/invite`, { method: 'POST' }).then(r => r.json())
      if (!d.ok) { setError(d.error || 'Could not send the invite.'); return }
      showSuccess(d.message)
    } finally { setInviting(false) }
  }

  function downloadCsv() {
    // A plain navigation rather than fetch + blob: the route already sets
    // Content-Disposition, so the browser handles the filename and save dialog.
    window.location.href = `/api/tmc/traveler-profiles/csv?clientId=${clientId}`
  }

  function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setError(''); setImportReport(null); setImporting(true)

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async results => {
        try {
          const rows = results.data as Record<string, string>[]
          const d = await fetch('/api/tmc/traveler-profiles/csv', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId, rows }),
          }).then(r => r.json())

          if (!d.ok) { setError(d.error || 'Could not import the file.'); return }
          setImportReport(d)
          if (d.updated > 0) await load()
          showSuccess(`${d.updated} profile${d.updated === 1 ? '' : 's'} updated.`)
        } finally {
          setImporting(false)
          if (fileRef.current) fileRef.current.value = ''
        }
      },
      error: err => {
        setError(`Could not read the file: ${err.message}`)
        setImporting(false)
      },
    })
  }

  // No client-side filter any more: search runs on the server so it spans every
  // page rather than the ten rows currently loaded.

  const incomplete = employees.filter(e => !e.profileComplete).length

  return (
    <div style={s.root}>
      <ListHeader
        title="Traveller profiles"
        description="Everything the desk maintains for clients' people: band, cost centre, reporting line, and the passport and contact details a booking needs."
        actions={<>
          {/* Adding and importing are per client: they need one chosen. */}
          <button onClick={downloadCsv} disabled={!clientId} title={clientId ? undefined : 'Choose a client first'}
            style={{ ...list.ghostBtn, opacity: clientId ? 1 : 0.5 }}>Export CSV</button>
          <button onClick={() => fileRef.current?.click()} disabled={!clientId || importing} title={clientId ? undefined : 'Choose a client first'}
            style={{ ...list.ghostBtn, opacity: clientId ? 1 : 0.5 }}>{importing ? 'Importing…' : 'Import CSV'}</button>
          <button onClick={() => { setAdding(true); setAddError('') }} disabled={!clientId || adding} title={clientId ? undefined : 'Choose a client first'}
            style={{ ...list.primaryBtn, opacity: clientId && !adding ? 1 : 0.5 }}>Add person</button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={handleUpload} style={{ display: 'none' }} />
        </>}
      />

      <ListFilters>
        <div style={list.picker}>
          <SearchableSelect
            value={clientId} onChange={chooseClient}
            options={clientLookup.options} onSearch={clientLookup.onSearch} loading={clientLookup.loading}
            selectedLabel={clientLookup.selectedLabel}
            placeholder="All clients" emptyMessage="No clients match" allowClear clearLabel="All clients"
          />
        </div>
        <input
          type="search" value={roster.search} onChange={e => roster.setSearch(e.target.value)}
          placeholder="Search name, email, cost centre, designation" style={list.search} aria-label="Search travellers"
        />
        <label style={list.check}>
          <input type="checkbox" checked={adminsOnly} onChange={e => { setAdminsOnly(e.target.checked); roster.setPage(1) }} />
          Corporate admins only
        </label>
      </ListFilters>

      {error && <div style={s.errorBanner}>⚠ {error}</div>}
      {success && <div style={s.successBanner}>✓ {success}</div>}

      {adding && clientId && (
        <form onSubmit={addPerson} style={s.addCard}>
          <div style={s.addHead}>
            <h2 style={s.addTitle}>Add a person</h2>
            <p style={s.addHint}>
              Cost centre, reporting line and passport details can be added from
              their profile once they&apos;re on the list.
            </p>
          </div>
          <div style={s.addGrid}>
            <Field label="Full name">
              <input
                style={s.input} required autoFocus
                value={newPerson.fullName}
                onChange={e => setNewPerson(p => ({ ...p, fullName: e.target.value }))}
              />
            </Field>
            <Field label="Work email">
              <input
                style={s.input} required type="email"
                value={newPerson.email}
                onChange={e => setNewPerson(p => ({ ...p, email: e.target.value }))}
              />
            </Field>
            <Field label="Role">
              <select
                style={s.input}
                value={newPerson.role}
                onChange={e => setNewPerson(p => ({ ...p, role: e.target.value }))}
              >
                {ROLES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </Field>
            <Field label="Band">
              <select
                style={s.input} required
                value={newPerson.band}
                onChange={e => setNewPerson(p => ({ ...p, band: e.target.value }))}
              >
                <option value="">Choose a band…</option>
                {bands.map(b => (
                  <option key={b.id} value={b.code}>{b.code}{b.label && b.label !== b.code ? ` — ${b.label}` : ''}</option>
                ))}
              </select>
            </Field>
          </div>
          {!roster.loading && bands.length === 0 && (
            <div style={s.warnBanner}>This client has no bands yet. Add its bands first, then add people to them.</div>
          )}
          {addError && <div style={s.errorBanner}>⚠ {addError}</div>}
          <div style={s.addActions}>
            <button
              type="button" style={s.ghostBtn}
              onClick={() => { setAdding(false); setNewPerson(EMPTY_PERSON); setAddError('') }}
            >
              Cancel
            </button>
            <button
              type="submit" disabled={addBusy || bands.length === 0}
              style={{ ...s.primaryBtn, opacity: addBusy || bands.length === 0 ? 0.5 : 1 }}
            >
              {addBusy ? 'Adding…' : 'Add person'}
            </button>
          </div>
        </form>
      )}

      {importReport && (
        <div style={importReport.skipped > 0 ? s.warnBanner : s.successBanner}>
          <strong>{importReport.updated} updated</strong>
          {importReport.skipped > 0 && <>, {importReport.skipped} skipped</>}
          {importReport.errors.length > 0 && (
            <ul style={s.errorList}>
              {importReport.errors.slice(0, 8).map((err, i) => (
                <li key={i}>Row {err.row}{err.email ? ` (${err.email})` : ''}: {err.error}</li>
              ))}
              {importReport.errors.length > 8 && <li>…and {importReport.errors.length - 8} more</li>}
            </ul>
          )}
        </div>
      )}

      {roster.error ? (
        <p style={list.errorBanner}><strong>Could not load travellers.</strong> {roster.error}</p>
      ) : roster.loading ? (
        <SkeletonTable rows={10} cols={6} />
      ) : (
        <>
          {incomplete > 0 && (
            <div style={s.warnBanner}>
              <strong>{incomplete} profile{incomplete === 1 ? '' : 's'} incomplete.</strong>{' '}
              A traveller with no date of birth cannot be ticketed — the booking will fail at
              the passenger step rather than at search.
            </div>
          )}


          {/* Roster takes the full content width. It previously shared a row
              with the detail panel, which left each about 448px once the rail
              and sub-nav were accounted for — too narrow for either. */}
          {employees.length === 0 ? (
            <ListEmpty
              title={roster.search || adminsOnly ? 'Nobody matches' : clientId ? 'This client has no people yet' : 'No travellers yet'}
              description={roster.search || adminsOnly ? 'Search covers everyone, not just this page.' : clientId ? 'Add a person, or import them from a CSV.' : 'Clients’ people appear here once they are added.'}
            />
          ) : (
          <div style={{ ...list.tableWrap, ...(roster.refreshing ? list.dimmed : {}) }}>
            <table style={list.table}>
              <thead>
                <tr>
                  {['Employee', ...(clientId ? [] : ['Client']), 'Designation', 'Department', 'Band', 'Cost centre', 'Trips'].map(h => (
                    <th key={h} style={list.th}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {employees.map(emp => (
                  <tr
                    key={emp.id}
                    onClick={() => select(emp)}
                    style={{
                      ...s.tr,
                      background: emp.id === selectedId ? '#F5F7FF' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <td style={s.td}>
                      <div style={s.nameRow}>
                        <span style={s.name}>{emp.full_name}</span>
                        {!emp.profileComplete && <span style={s.incompleteDot} title="Profile incomplete" />}
                        {(emp.role === 'admin' || emp.role === 'finance') && (
                          <span style={emp.role === 'admin' ? s.adminTag : s.financeTag}>{CLIENT_ROLE_LABEL[emp.role]}</span>
                        )}
                        {!emp.can_sign_in && emp.status !== 'deactivated' && <span style={s.noLogin}>Can&apos;t sign in yet</span>}
                      </div>
                      <div style={s.email}>{emp.email}</div>
                    </td>
                    {!clientId && <td style={list.td}>{emp.client_name ?? <span style={list.muted}>—</span>}</td>}
                    {/* Designation and department get real columns now — they
                        used to be crammed onto a sub-line under the name. */}
                    <td style={s.td}>{emp.designation || <span style={s.muted}>—</span>}</td>
                    <td style={s.td}>{emp.department || <span style={s.muted}>—</span>}</td>
                    <td style={s.td}>
                      {emp.band_code
                        ? <span style={s.badge}>{emp.band_code}</span>
                        : <span style={s.muted}>—</span>}
                    </td>
                    <td style={s.td}>
                      {emp.cost_centre || <span style={s.muted}>—</span>}
                    </td>
                    <td style={s.td}>
                      <span style={s.trips}>{emp.trips}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}

          <Pagination
            page={roster.page} pageSize={10} total={roster.total}
            onPageChange={roster.setPage} busy={roster.refreshing} noun="travellers"
          />

          {/* ── Detail slide-over ───────────────────────────────────── */}
          {draft && (
            <>
              <div
                onClick={closePanel}
                style={s.backdrop}
                aria-hidden
              />
              <aside
                role="dialog"
                aria-modal="true"
                aria-label={`Profile for ${draft.full_name}`}
                style={s.panel}
              >
                <>
                  <div style={s.detailHead}>
                    <div>
                      <h2 style={s.detailName}>{draft.full_name}</h2>
                      <p style={s.detailSub}>
                        {draft.email} · {draft.trips} trip{draft.trips === 1 ? '' : 's'}
                      </p>
                    </div>
                    <div style={s.detailActions}>
                      {dirty && <span style={s.unsaved}>Unsaved</span>}
                      {/* The desk books for them from here (/tmc/book), with this person chosen. */}
                      <Link href={`/tmc/book?client=${personClient(draft)}&traveller=${draft.id}`} style={{ ...s.ghostBtn, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
                        Book for {draft.full_name.split(' ')[0]}
                      </Link>
                      <button
                        onClick={save}
                        disabled={!dirty || saving}
                        style={{ ...s.primaryBtn, opacity: !dirty || saving ? 0.5 : 1 }}
                      >
                        {saving ? 'Saving…' : 'Save'}
                      </button>
                      <button onClick={closePanel} style={s.closeBtn} aria-label="Close">✕</button>
                    </div>
                  </div>

                  {!draft.can_sign_in && draft.status !== 'deactivated' && (
                    <div style={s.inviteBanner}>
                      <span>
                        {draft.full_name} hasn&apos;t set a password yet, so they can&apos;t sign in to see
                        their trips and approvals. A new invite replaces any earlier link.
                      </span>
                      <button
                        onClick={sendInvite} disabled={inviting}
                        style={{ ...s.ghostBtn, flexShrink: 0, opacity: inviting ? 0.5 : 1 }}
                      >
                        {inviting ? 'Sending…' : 'Send invite'}
                      </button>
                    </div>
                  )}

                  {/* ── Role at the company ─────────────────────────── */}
                  <div style={s.roleCard}>
                    <div style={s.roleHead}>
                      <div>
                        <div style={s.roleLabel}>Role at the company</div>
                        <div style={s.roleHelp}>{ROLE_HELP[isClientRole(draft.role) ? draft.role : 'employee']}</div>
                      </div>
                      <div style={s.roleSeg} role="group" aria-label="Role">
                        {CLIENT_ROLES.map(r => (
                          <button key={r} type="button" disabled={roleBusy || draft.status === 'deactivated'}
                            aria-pressed={draft.role === r}
                            onClick={() => { setRoleMsg(null); setRoleAsk(r === draft.role ? null : r) }}
                            style={{ ...s.roleBtn, ...(draft.role === r ? s.roleBtnOn : {}) }}>
                            {CLIENT_ROLE_LABEL[r]}
                          </button>
                        ))}
                      </div>
                    </div>
                    {roleAsk && (
                      <div style={s.roleConfirm}>
                        <span>
                          {roleAsk === 'admin'
                            ? `Make ${draft.full_name} a corporate admin? They will be able to manage this company's users and settings.`
                            : draft.role === 'admin'
                              ? `Remove ${draft.full_name} as corporate admin? They will become ${CLIENT_ROLE_LABEL[roleAsk]}.`
                              : `Change ${draft.full_name} to ${CLIENT_ROLE_LABEL[roleAsk]}?`}
                        </span>
                        <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button type="button" onClick={() => changeRole(roleAsk)} disabled={roleBusy} style={s.primaryBtn}>
                            {roleBusy ? 'Saving…' : roleAsk === 'admin' ? 'Make admin' : draft.role === 'admin' ? 'Remove as admin' : 'Change role'}
                          </button>
                          <button type="button" onClick={() => setRoleAsk(null)} disabled={roleBusy} style={s.ghostBtn}>Cancel</button>
                        </span>
                      </div>
                    )}
                    {roleMsg && (
                      <div style={roleMsg.kind === 'error' ? s.roleError : roleMsg.kind === 'warn' ? s.roleWarn : s.roleOk}>{roleMsg.text}</div>
                    )}
                  </div>

                  <h3 style={s.sectionHeading}>Corporate</h3>
                  <div style={s.grid}>
                    <Field label="Full name">
                      <input
                        type="text" value={draft.full_name}
                        onChange={e => edit({ full_name: e.target.value })}
                        style={s.input}
                      />
                    </Field>

                    <Field label="Band">
                      <SearchableSelect
                        value={draft.band_code ?? ''}
                        onChange={code => edit({ band_code: code })}
                        options={panelBands.map(b => ({
                          id: b.code,
                          label: `${b.code} · ${b.label}`,
                          sublabel: `Rank ${b.rank}`,
                        }))}
                        placeholder="Pick a band…"
                        emptyMessage="No bands configured for this client"
                      />
                    </Field>

                    <Field label="Cost centre">
                      <SearchableSelect
                        value={draft.cost_centre ?? ''}
                        onChange={code => edit({ cost_centre: code || null })}
                        options={[
                          { id: '', label: 'None' },
                          ...costCentres.map(c => ({ id: c.code, label: c.code, sublabel: c.name })),
                          // A value set before this list existed — from a CSV
                          // import, say — would otherwise vanish from the
                          // options and read as "None" while still being stored.
                          ...(draft.cost_centre && !costCentres.some(c => c.code === draft.cost_centre)
                            ? [{ id: draft.cost_centre, label: draft.cost_centre, sublabel: 'Not in this client’s list' }]
                            : []),
                        ]}
                        placeholder="None"
                        emptyMessage="No cost centres match"
                      />
                    </Field>

                    <Field label="Department">
                      <input
                        type="text" value={draft.department ?? ''}
                        onChange={e => edit({ department: e.target.value || null })}
                        placeholder="Engineering"
                        style={s.input}
                      />
                    </Field>

                    <Field label="Designation">
                      <input
                        type="text" value={draft.designation ?? ''}
                        onChange={e => edit({ designation: e.target.value || null })}
                        placeholder="Head of IT"
                        style={s.input}
                      />
                    </Field>

                    <Field label="Reports to">
                      {/* Searched across the whole client, not just the people on this page. */}
                      <SearchableSelect
                        value={draft.top_of_hierarchy ? TOP_OF_HIERARCHY : (draft.manager_id ?? '')}
                        onChange={v => {
                          if (v === TOP_OF_HIERARCHY) edit({ top_of_hierarchy: true, manager_id: null })
                          else edit({ top_of_hierarchy: false, manager_id: v || null })
                        }}
                        options={[
                          { id: TOP_OF_HIERARCHY, label: 'Nobody: top of hierarchy' },
                          ...managerLookup.options.filter(o => o.id !== draft.id),
                        ]}
                        onSearch={managerLookup.onSearch}
                        loading={managerLookup.loading}
                        selectedLabel={draft.top_of_hierarchy ? 'Nobody: top of hierarchy' : managerLookup.selectedLabel}
                        placeholder="Not set yet" emptyMessage="Nobody matches"
                        allowClear clearLabel="Not set yet"
                      />
                    </Field>
                  </div>

                  <h3 style={s.sectionHeading}>Traveller</h3>
                  <div style={s.grid}>
                    <Field label="Title">
                      <select
                        value={draft.traveler_profile?.title ?? ''}
                        onChange={e => {
                          editProfile('title', e.target.value)
                          // MR / MSTR are male, MRS / MS female: filled in, still editable.
                          const g = genderForTitle(e.target.value)
                          if (g) editProfile('gender', g)
                        }}
                        style={s.input}
                      >
                        <option value="">—</option>
                        {TITLES.map(t => <option key={t} value={t}>{t}</option>)}
                      </select>
                    </Field>
                    <Field label="Gender">
                      <select
                        value={draft.traveler_profile?.gender ?? ''}
                        onChange={e => editProfile('gender', e.target.value)}
                        style={s.input}
                      >
                        <option value="">—</option>
                        {GENDERS.map(g => <option key={g} value={g}>{g}</option>)}
                      </select>
                    </Field>
                  </div>

                  {PROFILE_SECTIONS.map(section => (
                    <div key={section.heading}>
                      <h4 style={s.subHeading}>{section.heading}</h4>
                      <div style={s.grid}>
                        {section.fields.map(f => {
                          const p = draft.traveler_profile ?? {}
                          const value = p[f.key] ?? ''
                          // The address country decides which states and cities are offered.
                          const country = p.country || 'IN'
                          return (
                            <Field key={f.key} label={f.label}>
                              {f.kind === 'pastDate' || f.kind === 'futureDate' ? (
                                <DateField
                                  value={value} onChange={v => editProfile(f.key, v)} style={s.input}
                                  max={f.kind === 'pastDate' ? todayInput() : undefined}
                                  min={f.kind === 'futureDate' ? todayInput() : undefined}
                                />
                              ) : f.kind === 'country' ? (
                                <CountrySelect
                                  value={f.key === 'country' ? (value || 'IN') : value}
                                  onChange={v => {
                                    editProfile(f.key, v)
                                    // A new address country: the old state and city no longer apply.
                                    if (f.key === 'country' && v !== country) { editProfile('state', ''); editProfile('city', '') }
                                  }}
                                />
                              ) : f.kind === 'state' ? (
                                <RegionSelect
                                  country={country} value={value}
                                  onChange={v => { editProfile('state', v); if (v !== p.state) editProfile('city', '') }}
                                />
                              ) : f.kind === 'city' ? (
                                <CitySelect strict country={country} state={p.state} value={value} onChange={v => editProfile('city', v)} />
                              ) : f.key === 'passportNumber' && p.passportNumber === undefined && p.passportMasked ? (
                                // Masked until asked for; typing a new one replaces it.
                                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                  <input
                                    type="text" value="" placeholder={`${p.passportMasked} (hidden)`} style={{ ...s.input, flex: 1 }}
                                    aria-label="Passport number (hidden)"
                                    onChange={e => editProfile('passportNumber', e.target.value)}
                                  />
                                  <button type="button" style={s.ghostBtn} disabled={revealing} onClick={() => revealPassport(draft.id)}>
                                    {revealing ? 'Showing…' : 'Show'}
                                  </button>
                                </div>
                              ) : (
                                <input
                                  type="text" value={value} placeholder={f.placeholder} style={s.input}
                                  onChange={e => editProfile(f.key, e.target.value)}
                                />
                              )}
                            </Field>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </>
              </aside>
            </>
          )}
        </>
      )}
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={s.field}>
      <label style={s.label}>{label}</label>
      {children}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  root: { fontFamily: "'Inter', -apple-system, sans-serif", paddingBottom: 60 },
  header: { marginBottom: 18 },
  title: { fontSize: 20, fontWeight: 600, color: '#0A0A14', margin: '0 0 4px', letterSpacing: '-0.3px' },
  sub: { fontSize: 13, color: '#6B7280', margin: 0, lineHeight: 1.6, maxWidth: 660 },

  toolbar: { display: 'flex', gap: 16, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 16 },
  toolbarActions: { display: 'flex', gap: 8, marginLeft: 'auto' },

  field: { display: 'flex', flexDirection: 'column', gap: 5 },
  label: { fontSize: 11, fontWeight: 600, color: '#6B7280', textTransform: 'uppercase', letterSpacing: '0.5px' },
  input: { height: 36, padding: '0 10px', fontSize: 13, color: '#111827', background: '#fff', border: '1px solid #D1D5DB', borderRadius: 7, outline: 'none', width: '100%' },
  search: { height: 38, width: '100%', maxWidth: 420, padding: '0 12px', fontSize: 13, background: '#fff', border: '1px solid #D1D5DB', borderRadius: 8, outline: 'none', marginBottom: 14 },

  errorBanner: { background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#DC2626', marginBottom: 14 },
  successBanner: { background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#065F46', marginBottom: 14 },
  warnBanner: { background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 8, padding: '11px 14px', fontSize: 12, color: '#92400E', marginBottom: 14, lineHeight: 1.6 },
  errorList: { margin: '6px 0 0', paddingLeft: 18 },

  addCard: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 10, padding: '16px 18px', marginBottom: 16 },
  addHead: { marginBottom: 12 },
  addTitle: { fontSize: 14, fontWeight: 600, color: '#111827', margin: '0 0 2px' },
  addHint: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  addGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 14 },
  addActions: { display: 'flex', justifyContent: 'flex-end', gap: 8 },

  // Refetch state: the table holds its position and fades, so a search reads
  // as the rows updating rather than the page rebuilding.
  dimmed: { opacity: 0.55, transition: 'opacity 120ms ease' },
  listPane: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 10, overflow: 'hidden', overflowY: 'auto', maxHeight: '72vh' },

  // Slide-over. Fixed rather than absolute so it escapes the sub-nav's
  // stacking context and covers the full viewport height regardless of how far
  // the roster has scrolled.
  backdrop: {
    position: 'fixed', inset: 0, background: 'rgba(10,10,20,0.28)', zIndex: 40,
  },
  panel: {
    position: 'fixed', top: 0, right: 0, bottom: 0, width: 'min(560px, 92vw)',
    background: '#fff', borderLeft: '1px solid #E5E7EB',
    boxShadow: '-8px 0 32px rgba(0,0,0,0.10)',
    zIndex: 41, overflowY: 'auto', padding: 22,
  },
  closeBtn: {
    height: 30, width: 30, background: 'transparent', border: '1px solid #E5E7EB',
    borderRadius: 7, color: '#6B7280', cursor: 'pointer', fontSize: 13, flexShrink: 0,
  },

  table: { borderCollapse: 'collapse', width: '100%' },
  th: { padding: '9px 12px', textAlign: 'left', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', fontSize: 11, fontWeight: 600, color: '#374151', position: 'sticky', top: 0, zIndex: 1 },
  tr: { borderBottom: '1px solid #F3F4F6' },
  td: { padding: '9px 12px', fontSize: 13, color: '#374151', verticalAlign: 'top' },
  nameRow: { display: 'flex', alignItems: 'center', gap: 6 },
  name: { fontSize: 13, fontWeight: 500, color: '#111827' },
  email: { fontSize: 11, color: '#9CA3AF' },
  meta: { fontSize: 11, color: '#6B7280', marginTop: 2 },
  adminsToggle: { display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: '#374151', marginLeft: 14, cursor: 'pointer', verticalAlign: 'top', height: 38 },
  adminTag: { fontSize: 10, fontWeight: 700, color: '#fff', background: '#000835', borderRadius: 4, padding: '1px 6px' },
  financeTag: { fontSize: 10, fontWeight: 700, color: '#065F46', background: '#ECFDF5', borderRadius: 4, padding: '1px 6px' },
  roleCard: { border: '1px solid #E5E7EB', borderRadius: 10, padding: '12px 14px', margin: '12px 0 4px', display: 'flex', flexDirection: 'column', gap: 10 },
  roleHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  roleLabel: { fontSize: 12, fontWeight: 700, color: '#111827', textTransform: 'uppercase', letterSpacing: '0.6px' },
  roleHelp: { fontSize: 12, color: '#6B7280', marginTop: 3, maxWidth: 340, lineHeight: 1.45 },
  roleSeg: { display: 'inline-flex', background: '#F3F4F6', borderRadius: 8, padding: 3, gap: 2 },
  roleBtn: { border: 0, background: 'transparent', borderRadius: 6, padding: '6px 10px', fontSize: 12, color: '#6B7280', cursor: 'pointer' },
  roleBtnOn: { background: '#fff', color: '#111827', fontWeight: 600, boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
  roleConfirm: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', background: '#F5F7FF', border: '1px solid #E0E7FF', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, color: '#1E1B4B', lineHeight: 1.45 },
  roleOk: { fontSize: 12.5, color: '#065F46', background: '#ECFDF5', borderRadius: 8, padding: '8px 12px' },
  roleWarn: { fontSize: 12.5, color: '#92400E', background: '#FEF3C7', borderRadius: 8, padding: '8px 12px', lineHeight: 1.45 },
  roleError: { fontSize: 12.5, color: '#B91C1C', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '8px 12px', lineHeight: 1.45 },
  noLogin: { fontSize: 10, fontWeight: 600, color: '#92400E', background: '#FEF3C7', borderRadius: 4, padding: '1px 6px' },
  inviteBanner: { display: 'flex', alignItems: 'center', gap: 12, background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 8, padding: '10px 12px', fontSize: 12, color: '#92400E', lineHeight: 1.5, marginBottom: 6 },
  incompleteDot: { width: 6, height: 6, borderRadius: '50%', background: '#F59E0B', flexShrink: 0 },
  badge: { display: 'inline-block', padding: '2px 7px', background: '#EEF2FF', color: '#3730A3', fontSize: 10, fontWeight: 700, borderRadius: 4 },
  trips: { fontSize: 12, fontWeight: 600, color: '#374151' },
  muted: { color: '#9CA3AF', fontSize: 12 },

  detailHead: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 18, paddingBottom: 14, borderBottom: '1px solid #F3F4F6' },
  detailName: { fontSize: 16, fontWeight: 600, color: '#111827', margin: '0 0 3px' },
  detailSub: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  detailActions: { display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 },
  unsaved: { fontSize: 11, fontWeight: 500, color: '#92400E', background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 4, padding: '3px 8px' },

  sectionHeading: { fontSize: 12, fontWeight: 700, color: '#111827', textTransform: 'uppercase', letterSpacing: '0.6px', margin: '18px 0 10px' },
  subHeading: { fontSize: 11, fontWeight: 600, color: '#6B7280', margin: '16px 0 8px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 },

  primaryBtn: { height: 34, padding: '0 16px', background: '#000835', color: '#fff', fontSize: 13, fontWeight: 600, border: 'none', borderRadius: 7, cursor: 'pointer' },
  ghostBtn: { height: 34, padding: '0 13px', background: '#fff', color: '#374151', fontSize: 12, fontWeight: 500, border: '1px solid #D1D5DB', borderRadius: 7, cursor: 'pointer' },

  empty: { padding: '40px 20px', textAlign: 'center' },
  emptyTitle: { fontSize: 13, fontWeight: 600, color: '#374151', margin: '0 0 4px' },
  emptyDesc: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  loadingWrap: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '60px' },
  spinner: { width: 24, height: 24, border: '2.5px solid #E5E7EB', borderTopColor: '#000835', borderRadius: '50%', animation: 'spin 0.7s linear infinite' },
}
