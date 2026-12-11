'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import DateInput from '@/app/components/date/DateInput'
import Pagination from '@/app/components/Pagination'
import SearchableSelect from '@/app/components/SearchableSelect'
import { useLookup } from '@/app/hooks/useLookup'

// ── The audit trail screen ───────────────────────────────────────────────────
// One screen for both readers (user, 2026-12-11): a TMC admin at /tmc/audit
// and a platform admin at /platform/audit. GET /api/audit returns only what
// the caller may read (the database's own read policy), so the two pages
// differ only in the platform's TMC filter and the words on top.
//
// Newest first, 100 to a numbered page, over the list as it stood when it was
// opened (the server's asOf), so page 2 stays page 2 while new entries arrive;
// those are counted and offered as "refresh". A person filter finds entries a
// person made, entries about them, or either. A row opens to show what
// changed, the facts recorded, who and from where, and "everything from this
// click".
// ─────────────────────────────────────────────────────────────────────────────

interface Category { key: string; label: string }
interface Entry {
  id: string
  created_at: string
  action: string
  category: string
  severity: 'info' | 'notice' | 'alert'
  visibility: string
  entity_type: string
  entity_id: string
  user_id: string | null
  actor_role: string | null
  subject_employee_id: string | null
  request_id: string | null
  ip: string | null
  user_agent: string | null
  sentence: string
  actor: string
  subject: string | null
  label: string
  changes: { field: string; from: string; to: string }[]
  facts: { key: string; value: string }[]
  client_name: string | null
  tmc_name: string | null
}
interface Page {
  key: string
  entries: Entry[]
  page: number
  pageSize: number
  total: number
  newer: number
  counts: Record<string, number> | null
  categories: Category[]
  tmcs: { id: string; name: string }[] | null
  range: { from: string; to: string }
  note: string | null
}

const ROLE: Record<string, string> = {
  tmc_admin: 'TMC admin', tc: 'Travel counsellor', admin: 'Company admin', finance: 'Finance', employee: 'Employee',
  platform: 'Platform admin', system: 'System',
}
const VISIBILITY: Record<string, string> = {
  client: 'Company, TMC and platform', tmc: 'TMC and platform only', platform: 'Platform only',
}

const timeFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
})
const fullFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium',
})

export default function AuditTrail({ mode, title, intro }: { mode: 'tmc' | 'platform'; title: string; intro: string }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [categories, setCategories] = useState<string[]>([])
  const [severity, setSeverity] = useState('')
  const [tmc, setTmc] = useState('')
  const [personId, setPersonId] = useState('')
  const [role, setRole] = useState<'either' | 'actor' | 'subject'>('either')
  const [request, setRequest] = useState<string | null>(null)
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')

  // The search is sent a moment after typing stops, not on every key.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchText.trim()), 400)
    return () => clearTimeout(t)
  }, [searchText])

  const query = useMemo(() => {
    const p = new URLSearchParams()
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (categories.length) p.set('category', categories.join(','))
    if (severity) p.set('severity', severity)
    if (tmc) p.set('tmc', tmc)
    if (personId) { p.set('person', personId); if (role !== 'either') p.set('role', role) }
    if (request) p.set('request', request)
    if (search) p.set('q', search)
    return p.toString()
  }, [from, to, categories, severity, tmc, personId, role, request, search])

  // Which page, for which filters, and the refresh count. A change of filters
  // starts again at page 1 on a fresh snapshot (no effect needed: a page
  // number kept for other filters simply does not apply).
  const [nav, setNav] = useState({ query: '', page: 1, refresh: 0 })
  const pageNo = nav.query === query ? nav.page : 1
  const refresh = nav.query === query ? nav.refresh : 0
  // The snapshot the server gave for these filters: later pages send it back.
  const snapshot = useRef<{ key: string; asOf: string } | null>(null)
  const fetchKey = `${query}|${pageNo}|${refresh}`

  const [page, setPage] = useState<Page | null>(null)
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const snapKey = `${query}|${refresh}`
    const asOf = snapshot.current?.key === snapKey ? snapshot.current.asOf : null
    const url = `/api/audit?${query}${query ? '&' : ''}page=${pageNo}${asOf ? `&asof=${asOf}` : ''}`
    fetch(url)
      .then(r => r.json())
      .then(d => {
        if (!alive) return
        if (!d.ok) { setFailure({ key: fetchKey, message: d.error || 'Could not load the audit trail.' }); return }
        if (d.asOf && snapshot.current?.key !== snapKey) snapshot.current = { key: snapKey, asOf: d.asOf }
        setPage({ key: fetchKey, entries: d.entries, page: d.page, pageSize: d.pageSize, total: d.total, newer: d.newer,
          counts: d.counts, categories: d.categories, tmcs: d.tmcs, range: d.range, note: d.note })
        setOpen(null)
      })
      .catch(() => { if (alive) setFailure({ key: fetchKey, message: 'Could not load the audit trail.' }) })
    return () => { alive = false }
  }, [query, pageNo, refresh, fetchKey])

  const loading = page?.key !== fetchKey && failure?.key !== fetchKey
  const error = failure?.key === fetchKey ? failure.message : null

  const people = useLookup('/api/audit/people', personId)
  const choosePerson = (id: string) => { setPersonId(id); if (!id) setRole('either') }

  function toggleCategory(key: string) {
    setCategories(prev => prev.includes(key) ? prev.filter(c => c !== key) : [...prev, key])
  }

  const range = page?.range ?? { from, to }
  const total = page?.counts ? Object.values(page.counts).reduce((a, b) => a + b, 0) : null

  return (
    <div>
      <header style={s.header}>
        <div>
          <h1 style={s.title}>{title}</h1>
          <p style={s.intro}>{intro}</p>
        </div>
        <a style={s.export} href={`/api/audit/export?${query}`} download>Export CSV</a>
      </header>

      <section style={s.filters} aria-label="Audit filters">
        <label style={s.field}>
          <span style={s.fieldLabel}>From</span>
          <DateInput style={s.input} value={from || range.from} max={to || range.to} label="From" months={2}
            range={{ start: from || range.from, end: to || range.to, role: 'start' }} onChange={setFrom} />
        </label>
        <label style={s.field}>
          <span style={s.fieldLabel}>To</span>
          <DateInput style={s.input} value={to || range.to} min={from || range.from} label="To" months={2}
            range={{ start: from || range.from, end: to || range.to, role: 'end' }} onChange={setTo} />
        </label>
        <label style={{ ...s.field, flex: '1 1 260px' }}>
          <span style={s.fieldLabel}>Search</span>
          <input style={s.input} value={searchText} onChange={e => setSearchText(e.target.value)}
            placeholder="PNR, claim number, email or id" aria-label="Search the audit trail" />
        </label>
        <label style={s.field}>
          <span style={s.fieldLabel}>Severity</span>
          <select style={s.input} value={severity} onChange={e => setSeverity(e.target.value)}>
            <option value="">All</option>
            <option value="alert">Alerts</option>
            <option value="notice">Notices</option>
            <option value="info">Information</option>
          </select>
        </label>
        {mode === 'platform' && (
          <label style={s.field}>
            <span style={s.fieldLabel}>TMC</span>
            <select style={s.input} value={tmc} onChange={e => setTmc(e.target.value)}>
              <option value="">All TMCs</option>
              {(page?.tmcs ?? []).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
        )}
        <div style={{ ...s.field, flex: '1 1 240px', minWidth: 220 }}>
          <span style={s.fieldLabel}>Person</span>
          <SearchableSelect
            value={personId} onChange={choosePerson}
            options={people.options} onSearch={people.onSearch} loading={people.loading}
            selectedLabel={people.selectedLabel}
            placeholder="Anyone" emptyMessage="No one matches" allowClear clearLabel="Anyone"
          />
        </div>
        {personId && (
          <label style={s.field}>
            <span style={s.fieldLabel}>Their part</span>
            <select style={s.input} value={role} onChange={e => setRole(e.target.value as typeof role)}>
              <option value="either">Did it, or about them</option>
              <option value="actor">Did it</option>
              <option value="subject">About them</option>
            </select>
          </label>
        )}
      </section>

      <div style={s.chips} role="group" aria-label="Categories">
        <button type="button" style={categories.length === 0 ? { ...s.chip, ...s.chipOn } : s.chip}
          aria-pressed={categories.length === 0} onClick={() => setCategories([])}>
          All{total !== null ? <span style={s.chipCount}>{total}</span> : null}
        </button>
        {(page?.categories ?? []).map(c => {
          const n = page?.counts?.[c.key] ?? 0
          const on = categories.includes(c.key)
          if (!n && !on) return null
          return (
            <button key={c.key} type="button" style={on ? { ...s.chip, ...s.chipOn } : s.chip} aria-pressed={on}
              onClick={() => toggleCategory(c.key)}>
              {c.label}<span style={s.chipCount}>{n}</span>
            </button>
          )
        })}
      </div>

      {request && (
        <div style={s.pins}>
          <button type="button" style={s.pin} onClick={() => setRequest(null)}>Only one click ({request.slice(0, 8)}…) ×</button>
        </div>
      )}
      {page?.key === fetchKey && page.note && <p style={s.note}>{page.note}</p>}
      {page && page.newer > 0 && (
        <button type="button" style={s.newer} onClick={() => setNav({ query, page: 1, refresh: refresh + 1 })}>
          {page.newer} new {page.newer === 1 ? 'entry' : 'entries'} since you opened this · refresh
        </button>
      )}

      {error ? (
        <p style={s.error}>{error}</p>
      ) : loading && !page ? (
        <p style={s.muted}>Loading the audit trail…</p>
      ) : page && page.entries.length === 0 && !loading ? (
        <div style={s.empty}>Nothing recorded for these filters.</div>
      ) : page ? (
        <div style={{ ...s.list, opacity: loading ? 0.55 : 1 }} aria-busy={loading}>
          {page.entries.map(e => {
            const isOpen = open === e.id
            return (
              <div key={e.id} style={s.row}>
                <button type="button" style={s.rowHead} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : e.id)}>
                  <span style={{ ...s.dot, background: e.severity === 'alert' ? '#DC2626' : e.severity === 'notice' ? '#D97706' : '#9CA3AF' }}
                    title={e.severity} />
                  <span style={s.when}>{timeFmt.format(new Date(e.created_at))}</span>
                  <span style={s.sentence}>{e.sentence}</span>
                  <span style={s.where}>
                    {mode === 'platform' && e.tmc_name ? `${e.tmc_name}${e.client_name ? ' · ' : ''}` : ''}{e.client_name ?? ''}
                  </span>
                  <span style={s.cat}>{page.categories.find(c => c.key === e.category)?.label ?? e.category}</span>
                </button>
                {isOpen && (
                  <div style={s.detail}>
                    <dl style={s.dl}>
                      <dt style={s.dt}>When</dt><dd style={s.dd}>{fullFmt.format(new Date(e.created_at))}</dd>
                      <dt style={s.dt}>What</dt><dd style={s.dd}>{e.label} <code style={s.code}>{e.action}</code></dd>
                      <dt style={s.dt}>Who</dt>
                      <dd style={s.dd}>
                        {e.actor}{e.actor_role ? ` (${ROLE[e.actor_role] ?? e.actor_role})` : ''}
                        {e.user_id && <button type="button" style={s.link} onClick={() => { setPersonId(e.user_id!); setRole('actor') }}>only this person</button>}
                      </dd>
                      {e.subject && e.subject_employee_id && (
                        <>
                          <dt style={s.dt}>About</dt>
                          <dd style={s.dd}>{e.subject}
                            <button type="button" style={s.link} onClick={() => { setPersonId(e.subject_employee_id!); setRole('subject') }}>only this person</button>
                          </dd>
                        </>
                      )}
                      <dt style={s.dt}>Record</dt><dd style={s.dd}>{e.entity_type.replace(/_/g, ' ')} <code style={s.code}>{e.entity_id}</code></dd>
                      {e.request_id && (
                        <>
                          <dt style={s.dt}>Request</dt>
                          <dd style={s.dd}><code style={s.code}>{e.request_id}</code>
                            <button type="button" style={s.link} onClick={() => setRequest(e.request_id)}>everything from this click</button>
                          </dd>
                        </>
                      )}
                      {(e.ip || e.user_agent) && (
                        <>
                          <dt style={s.dt}>From</dt><dd style={s.dd}>{e.ip ?? '—'}{e.user_agent ? ` · ${e.user_agent}` : ''}</dd>
                        </>
                      )}
                      <dt style={s.dt}>Readable by</dt><dd style={s.dd}>{VISIBILITY[e.visibility] ?? e.visibility}</dd>
                    </dl>
                    {e.changes.length > 0 && (
                      <table style={s.table}>
                        <thead><tr><th style={s.th}>Field</th><th style={s.th}>Before</th><th style={s.th}>After</th></tr></thead>
                        <tbody>
                          {e.changes.map(c => (
                            <tr key={c.field}><td style={s.td}>{c.field}</td><td style={s.td}>{c.from}</td><td style={s.td}>{c.to}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {e.facts.length > 0 && (
                      <dl style={s.dl}>
                        {e.facts.map(f => (
                          <div key={f.key} style={{ display: 'contents' }}>
                            <dt style={s.dt}>{f.key}</dt><dd style={s.dd}>{f.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : null}
      {page && (
        <Pagination page={page.page} pageSize={page.pageSize} total={page.total} busy={loading} noun="entries"
          onPageChange={n => { setNav({ query, page: n, refresh }); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 18 },
  title: { fontSize: 20, fontWeight: 600, color: '#0A0A14', margin: '0 0 4px', letterSpacing: '-0.3px' },
  intro: { fontSize: 13, color: '#6B7280', margin: 0, maxWidth: 720, lineHeight: 1.55 },
  export: {
    flexShrink: 0, height: 36, display: 'inline-flex', alignItems: 'center', padding: '0 14px', borderRadius: 8,
    background: '#000835', color: '#fff', fontSize: 13, fontWeight: 600, textDecoration: 'none',
  },
  filters: {
    display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', background: '#fff',
    borderWidth: 1, borderStyle: 'solid', borderColor: '#E5E7EB', borderRadius: 10, padding: '12px 14px', marginBottom: 12,
  },
  field: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 150, flex: '0 1 180px' },
  fieldLabel: { fontSize: 11, fontWeight: 600, color: '#6B7280', textTransform: 'uppercase', letterSpacing: '0.4px' },
  input: {
    height: 36, padding: '0 10px', fontSize: 13, borderWidth: 1, borderStyle: 'solid', borderColor: '#D1D5DB',
    borderRadius: 8, background: '#fff', color: '#111827', width: '100%', boxSizing: 'border-box',
  },
  chips: { display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: {
    display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 12px', borderRadius: 999,
    borderWidth: 1, borderStyle: 'solid', borderColor: '#D1D5DB', background: '#fff', color: '#374151',
    fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
  },
  chipOn: { background: '#000835', borderColor: '#000835', color: '#fff' },
  chipCount: { fontSize: 11, fontWeight: 600, opacity: 0.75 },
  pins: { display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' },
  pin: {
    height: 28, padding: '0 12px', borderRadius: 999, borderWidth: 1, borderStyle: 'solid', borderColor: '#C7D2FE',
    background: '#EEF2FF', color: '#3730A3', fontSize: 12, fontWeight: 600, cursor: 'pointer',
  },
  note: { fontSize: 12.5, color: '#92400E', background: '#FFFBEB', padding: '8px 12px', borderRadius: 8, margin: '0 0 12px' },
  error: { fontSize: 13, color: '#991B1B', background: '#FEF2F2', padding: '10px 12px', borderRadius: 8 },
  muted: { fontSize: 13, color: '#6B7280' },
  empty: {
    fontSize: 13, color: '#6B7280', background: '#fff', borderWidth: 1, borderStyle: 'dashed', borderColor: '#D1D5DB',
    borderRadius: 10, padding: '28px 16px', textAlign: 'center',
  },
  list: {
    background: '#fff', borderWidth: 1, borderStyle: 'solid', borderColor: '#E5E7EB', borderRadius: 10, overflow: 'hidden',
    transition: 'opacity 0.15s',
  },
  row: { borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: '#F3F4F6' },
  rowHead: {
    display: 'grid', gridTemplateColumns: '10px 104px 1fr auto auto', alignItems: 'center', gap: 12, width: '100%',
    padding: '11px 14px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', font: 'inherit',
  },
  dot: { width: 8, height: 8, borderRadius: '50%' },
  when: { fontSize: 12, color: '#6B7280', fontVariantNumeric: 'tabular-nums' },
  sentence: { fontSize: 13.5, color: '#111827' },
  where: { fontSize: 12, color: '#6B7280', whiteSpace: 'nowrap' },
  cat: {
    fontSize: 11, fontWeight: 600, color: '#374151', background: '#F3F4F6', borderRadius: 999, padding: '2px 8px',
    whiteSpace: 'nowrap',
  },
  detail: { padding: '4px 14px 16px 50px', background: '#FAFAFB' },
  dl: { display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 12px', margin: '8px 0', fontSize: 12.5 },
  dt: { color: '#6B7280', fontWeight: 600 },
  dd: { margin: 0, color: '#111827', wordBreak: 'break-word' },
  code: { fontSize: 11.5, background: '#F3F4F6', padding: '1px 5px', borderRadius: 4, marginLeft: 4 },
  link: {
    marginLeft: 10, background: 'none', border: 'none', padding: 0, color: '#3730A3', fontSize: 12, fontWeight: 600,
    cursor: 'pointer', textDecoration: 'underline',
  },
  table: { borderCollapse: 'collapse', fontSize: 12.5, margin: '10px 0', minWidth: 420 },
  th: { textAlign: 'left', color: '#6B7280', fontWeight: 600, padding: '6px 12px 6px 0', borderBottom: '1px solid #E5E7EB' },
  td: { padding: '6px 12px 6px 0', color: '#111827', borderBottom: '1px solid #F3F4F6', verticalAlign: 'top' },
  newer: {
    display: 'block', width: '100%', textAlign: 'left', margin: '0 0 10px', padding: '8px 12px', borderRadius: 8,
    borderWidth: 1, borderStyle: 'solid', borderColor: '#BFDBFE', background: '#EFF6FF', color: '#1E40AF',
    fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
  },
}
