'use client'

import { useRef, useState } from 'react'
import Papa from 'papaparse'
import type { BandDraft } from './BandLadderEditor'

// ── The people to add with a new client ──────────────────────────────────────
// Two ways in, one list out: typed in one by one, or read from a CSV (user,
// 2026-12-08: the upload needed a real button, and a clear account of what the
// file should hold). The CSV side is a drop zone with a "Choose a CSV file"
// button, the columns spelled out, and a template to download that already
// uses this client's band codes. Rows from both land in the same list, checked
// against the band ladder as it is being edited (AddClientForm validates).
// ─────────────────────────────────────────────────────────────────────────────

export interface RosterRow {
  email: string
  full_name: string
  role: string
  band: string
  department: string
  cost_centre: string
  _source: 'manual' | 'csv'
  _valid: boolean
  _error?: string
}

export const VALID_ROLES = ['employee', 'finance', 'admin']
export const ROLE_LABELS: Record<string, string> = { employee: 'Employee', finance: 'Finance', admin: 'Corporate admin' }
export const MAX_EMPLOYEES = 250
const EMPTY_MANUAL = { full_name: '', email: '', role: 'employee', band: '' }
const SHOWN = 20

const COLUMNS: { name: string; required: boolean; note: string }[] = [
  { name: 'email', required: true, note: 'their work email' },
  { name: 'full_name', required: true, note: 'as on their ID' },
  { name: 'role', required: false, note: 'employee, finance or admin (empty means employee)' },
  { name: 'band', required: false, note: "one of this client's band codes (empty means the most junior)" },
  { name: 'department', required: false, note: '' },
  { name: 'cost_centre', required: false, note: '' },
]

interface Props {
  rows: RosterRow[] // validated, same order as the roster
  setRows: React.Dispatch<React.SetStateAction<RosterRow[]>>
  bands: BandDraft[]
  adminEmail: string
  disabled: boolean
}

export default function RosterInput({ rows, setRows, bands, adminEmail, disabled }: Props) {
  const [tab, setTab] = useState<'manual' | 'csv'>('manual')
  const [manual, setManual] = useState(EMPTY_MANUAL)
  const [manualError, setManualError] = useState('')
  const [file, setFile] = useState<{ name: string; rows: number } | null>(null)
  const [csvError, setCsvError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const bandCodes = bands.map(b => b.code.trim()).filter(Boolean)
  const valid = rows.filter(r => r._valid).length
  const invalid = rows.length - valid

  function addManual() {
    const email = manual.email.trim().toLowerCase()
    const full_name = manual.full_name.trim()
    if (!full_name || !email.includes('@')) { setManualError('Enter a name and a valid work email.'); return }
    if (!manual.band) { setManualError('Choose a band.'); return }
    if (email === adminEmail.trim().toLowerCase()) { setManualError('That is the corporate admin, who is added automatically.'); return }
    if (rows.some(r => r.email === email)) { setManualError('That email is already on the list.'); return }
    if (rows.length >= MAX_EMPLOYEES) { setManualError(`At most ${MAX_EMPLOYEES} people at once.`); return }
    setRows(prev => [...prev, { email, full_name, role: manual.role, band: manual.band, department: '', cost_centre: '', _source: 'manual', _valid: true }])
    setManual(m => ({ ...EMPTY_MANUAL, role: m.role, band: m.band }))
    setManualError('')
  }

  function readCsv(f: File) {
    setCsvError('')
    if (!/\.csv$/i.test(f.name) && f.type !== 'text/csv') {
      setCsvError(`${f.name} is not a CSV file. Save the spreadsheet as CSV (Comma delimited) and upload that.`)
      return
    }
    Papa.parse(f, {
      header: true,
      skipEmptyLines: true,
      transformHeader: h => h.trim().toLowerCase().replace(/\s+/g, '_'),
      complete: results => {
        const raw = results.data as Record<string, string>[]
        const headers = results.meta.fields ?? []
        if (!headers.includes('email')) {
          setCsvError('The file has no "email" column. The first row must name the columns: download the template to see how.')
          return
        }
        if (raw.length === 0) { setCsvError('The file has the column names but no people under them.'); return }
        const typedIn = rows.filter(r => r._source === 'manual').length
        if (raw.length + typedIn > MAX_EMPLOYEES) {
          setCsvError(`This file has ${raw.length} people${typedIn ? ` and ${typedIn} are already typed in` : ''}. At most ${MAX_EMPLOYEES} at once.`)
          return
        }
        const seen = new Set(rows.filter(r => r._source === 'manual').map(r => r.email))
        const parsed: RosterRow[] = raw.map(row => {
          const email = (row.email || '').trim().toLowerCase()
          const full_name = (row.full_name || row.name || '').trim()
          const role = (row.role || 'employee').trim().toLowerCase()
          // Kept as typed: checked against the ladder above, which may still
          // be changing.
          const band = (row.band || '').trim()
          let error: string | undefined
          if (!email || !email.includes('@')) error = 'Missing or invalid email'
          else if (!full_name) error = 'Missing full name'
          else if (!VALID_ROLES.includes(role)) error = `Role "${role}" is not employee, finance or admin`
          else if (email === adminEmail.trim().toLowerCase()) error = 'This is the corporate admin, who is added anyway'
          else if (seen.has(email)) error = 'Listed twice'
          seen.add(email)
          return {
            email, full_name, role, band, department: (row.department || '').trim(), cost_centre: (row.cost_centre || row.cost_center || '').trim(),
            _source: 'csv', _valid: !error, _error: error,
          }
        })
        // A new file replaces the last file's people, never the typed-in ones.
        setRows(prev => [...prev.filter(r => r._source === 'manual'), ...parsed])
        setFile({ name: f.name, rows: parsed.length })
      },
      error: err => setCsvError(`The file could not be read: ${err.message}`),
    })
  }

  function removeFile() {
    setRows(prev => prev.filter(r => r._source === 'manual'))
    setFile(null)
    setCsvError('')
    if (fileInput.current) fileInput.current.value = ''
  }

  // A template with this client's own band codes, so it uploads as it is.
  function downloadTemplate() {
    const junior = bandCodes[0] ?? 'L1'
    const next = bandCodes[1] ?? junior
    const lines = [
      COLUMNS.map(c => c.name).join(','),
      `priya.sharma@example.com,Priya Sharma,employee,${junior},Sales,CC-100`,
      `rahul.mehta@example.com,Rahul Mehta,finance,${next},Finance,`,
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'employees-template.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  // Rows to fix first; each keeps its place in the roster for removal.
  const ordered = rows.map((row, i) => ({ row, i })).sort((a, b) => Number(a.row._valid) - Number(b.row._valid))
  const shown = showAll ? ordered : ordered.slice(0, SHOWN)

  return (
    <div style={s.wrap}>
      <div role="tablist" aria-label="How to add employees" style={s.tabs}>
        {([['manual', 'Add one by one'], ['csv', 'Upload a CSV']] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            style={{ ...s.tab, ...(tab === key ? s.tabOn : {}) }}>
            {label}
            {key === 'csv' && file && <span style={s.tabCount}>{file.rows}</span>}
          </button>
        ))}
      </div>

      {tab === 'manual' && (
        <div role="tabpanel" style={s.panel}>
          {/* Enter adds the person rather than submitting the whole client. */}
          <div style={s.manualRow} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addManual() } }}>
            <label style={s.cell}>
              <span style={s.miniLabel}>Full name</span>
              <input value={manual.full_name} disabled={disabled} placeholder="Priya Sharma" style={s.input}
                onChange={e => setManual(m => ({ ...m, full_name: e.target.value }))} />
            </label>
            <label style={s.cell}>
              <span style={s.miniLabel}>Work email</span>
              <input type="email" value={manual.email} disabled={disabled} placeholder="priya@client.com" style={s.input}
                onChange={e => setManual(m => ({ ...m, email: e.target.value }))} />
            </label>
            <label style={s.cell}>
              <span style={s.miniLabel}>Role</span>
              <select value={manual.role} disabled={disabled} style={s.input} onChange={e => setManual(m => ({ ...m, role: e.target.value }))}>
                {VALID_ROLES.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </label>
            <label style={s.cell}>
              <span style={s.miniLabel}>Band</span>
              <select value={manual.band} disabled={disabled} style={s.input} onChange={e => setManual(m => ({ ...m, band: e.target.value }))}>
                <option value="">Choose…</option>
                {bands.filter(b => b.code.trim()).map(b => (
                  <option key={b.code} value={b.code.trim()}>{b.code.trim()}{b.label.trim() ? ` · ${b.label.trim()}` : ''}</option>
                ))}
              </select>
            </label>
            <button type="button" onClick={addManual} disabled={disabled} style={s.addBtn}>Add</button>
          </div>
          {manualError && <p role="alert" style={s.error}>{manualError}</p>}
        </div>
      )}

      {tab === 'csv' && (
        <div role="tabpanel" style={s.panel}>
          <input ref={fileInput} type="file" accept=".csv,text/csv" hidden
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) readCsv(f) }} />

          {file ? (
            <div style={s.fileCard}>
              <span aria-hidden="true" style={s.fileIcon}><DocIcon /></span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={s.fileName}>{file.name}</div>
                <div style={s.fileMeta}>
                  {file.rows} {file.rows === 1 ? 'person' : 'people'} read
                  {rows.some(r => r._source === 'csv' && !r._valid) && <> · <span style={{ color: '#B91C1C' }}>{rows.filter(r => r._source === 'csv' && !r._valid).length} to fix below</span></>}
                </div>
              </div>
              <button type="button" onClick={() => fileInput.current?.click()} disabled={disabled} style={s.smallBtn}>Replace</button>
              <button type="button" onClick={removeFile} disabled={disabled} style={{ ...s.smallBtn, color: '#B91C1C' }}>Remove</button>
            </div>
          ) : (
            <div
              onDragOver={e => { e.preventDefault(); setDragOver(true) }}
              onDragLeave={() => setDragOver(false)}
              onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f && !disabled) readCsv(f) }}
              style={{ ...s.drop, ...(dragOver ? s.dropOver : {}) }}
            >
              <span aria-hidden="true" style={s.dropIcon}><UploadIcon /></span>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#111827' }}>Drop a CSV file here</div>
              <div style={{ fontSize: 12, color: '#6B7280' }}>or</div>
              <button type="button" onClick={() => fileInput.current?.click()} disabled={disabled} style={s.chooseBtn}>Choose a CSV file</button>
              <div style={{ fontSize: 11.5, color: '#9CA3AF' }}>Up to {MAX_EMPLOYEES} people. From Excel: File › Save as › CSV (Comma delimited).</div>
            </div>
          )}
          {csvError && <p role="alert" style={s.error}>{csvError}</p>}

          <div style={s.columnsBox}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: '#111827' }}>What the file needs</span>
              <button type="button" onClick={downloadTemplate} style={s.linkBtn}>
                <DownloadIcon /> Download a template
              </button>
            </div>
            <p style={{ fontSize: 12, color: '#6B7280', margin: '2px 0 10px', lineHeight: 1.5 }}>
              First row: the column names below, in any order. One person per row after it.
            </p>
            <div style={s.columnList}>
              {COLUMNS.map(c => (
                <div key={c.name} style={s.columnRow}>
                  <code style={{ ...s.colChip, ...(c.required ? s.colChipReq : {}) }}>{c.name}</code>
                  <span style={{ fontSize: 12, color: '#6B7280' }}>
                    {c.required ? <b style={{ color: '#111827', fontWeight: 600 }}>Required</b> : 'Optional'}{c.note ? `: ${c.note}` : ''}
                  </span>
                </div>
              ))}
            </div>
            {bandCodes.length > 0 && (
              <p style={{ fontSize: 12, color: '#6B7280', margin: '10px 0 0' }}>
                This client&apos;s bands: {bandCodes.map(code => <code key={code} style={s.colChip}>{code}</code>)}
              </p>
            )}
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div style={s.listBox}>
          <div style={s.listHead}>
            <span style={{ fontWeight: 600, color: '#111827' }}>{rows.length} {rows.length === 1 ? 'person' : 'people'} to add</span>
            {valid > 0 && <span style={s.okChip}>{valid} ready</span>}
            {invalid > 0 && <span style={s.badChip}>{invalid} to fix or remove</span>}
          </div>
          <div style={s.tableWrap}>
            <table style={s.table}>
              <thead>
                <tr>{['Name', 'Email', 'Role', 'Band', '', ''].map((h, i) => <th key={i} style={s.th}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {shown.map(({ row, i }) => (
                  <tr key={i} style={{ background: row._valid ? 'transparent' : '#FEF2F2' }}>
                    <td style={s.td}>{row.full_name || '—'}</td>
                    <td style={s.td}>{row.email || '—'}</td>
                    <td style={s.td}>{ROLE_LABELS[row.role] ?? row.role}</td>
                    <td style={s.td}>{row.band || '—'}</td>
                    <td style={{ ...s.td, color: row._valid ? '#047857' : '#B91C1C', fontWeight: 500 }}>
                      {row._valid ? (row._source === 'csv' ? 'From the file' : 'Typed in') : row._error}
                    </td>
                    <td style={{ ...s.td, width: 32 }}>
                      <button type="button" onClick={() => setRows(prev => prev.filter((_, j) => j !== i))} disabled={disabled}
                        style={s.removeBtn} aria-label={`Remove ${row.email || 'this row'}`}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ordered.length > SHOWN && (
            <button type="button" onClick={() => setShowAll(v => !v)} style={{ ...s.linkBtn, margin: '8px 12px' }}>
              {showAll ? 'Show fewer' : `Show all ${ordered.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function UploadIcon() {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
}
function DownloadIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v12M7 11l5 5 5-5" /><path d="M5 20h14" /></svg>
}
function DocIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></svg>
}

const s: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 14 },
  tabs: { display: 'inline-flex', alignSelf: 'flex-start', padding: 3, background: '#F3F4F6', borderRadius: 9, gap: 2 },
  tab: { display: 'inline-flex', alignItems: 'center', gap: 6, height: 32, padding: '0 14px', border: 0, borderRadius: 7, background: 'transparent', color: '#4B5563', fontSize: 13, fontWeight: 500, cursor: 'pointer' },
  tabOn: { background: '#fff', color: '#111827', fontWeight: 600, boxShadow: '0 1px 2px rgba(0,0,0,0.08)' },
  tabCount: { fontSize: 11, fontWeight: 700, padding: '1px 7px', borderRadius: 999, background: '#000835', color: '#fff' },
  panel: { display: 'flex', flexDirection: 'column', gap: 10 },
  manualRow: { display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1.4fr) minmax(0,0.9fr) minmax(0,0.9fr) auto', gap: 10, alignItems: 'end' },
  cell: { display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 },
  miniLabel: { fontSize: 11.5, fontWeight: 500, color: '#4B5563' },
  input: { width: '100%', boxSizing: 'border-box', height: 38, padding: '0 10px', fontSize: 13, color: '#111827', background: '#fff', border: '1px solid #D1D5DB', borderRadius: 8, outline: 'none' },
  addBtn: { height: 38, padding: '0 18px', background: '#000835', color: '#fff', fontSize: 13, fontWeight: 600, border: 0, borderRadius: 8, cursor: 'pointer' },
  drop: { border: '1.5px dashed #C7CDD9', borderRadius: 12, background: '#FAFBFD', padding: '24px 16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, textAlign: 'center' },
  dropOver: { borderColor: '#000835', background: '#EEF1FB' },
  dropIcon: { width: 44, height: 44, borderRadius: 12, background: '#EEF1FB', color: '#000835', display: 'grid', placeItems: 'center', marginBottom: 4 },
  chooseBtn: { height: 36, padding: '0 16px', background: '#000835', color: '#fff', fontSize: 13, fontWeight: 600, border: 0, borderRadius: 8, cursor: 'pointer', margin: '2px 0 4px' },
  fileCard: { display: 'flex', alignItems: 'center', gap: 12, border: '1px solid #E5E7EB', borderRadius: 10, padding: '12px 14px', background: '#fff' },
  fileIcon: { width: 36, height: 36, borderRadius: 9, background: '#ECFDF5', color: '#047857', display: 'grid', placeItems: 'center', flex: 'none' },
  fileName: { fontSize: 13, fontWeight: 600, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  fileMeta: { fontSize: 12, color: '#6B7280' },
  smallBtn: { height: 30, padding: '0 12px', background: '#fff', color: '#374151', fontSize: 12.5, fontWeight: 500, border: '1px solid #D1D5DB', borderRadius: 7, cursor: 'pointer' },
  columnsBox: { border: '1px solid #E5E7EB', borderRadius: 10, padding: '12px 14px', background: '#fff' },
  columnList: { display: 'flex', flexDirection: 'column', gap: 6 },
  columnRow: { display: 'grid', gridTemplateColumns: '110px minmax(0,1fr)', gap: 10, alignItems: 'baseline' },
  colChip: { display: 'inline-block', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11.5, padding: '2px 7px', borderRadius: 5, background: '#F3F4F6', color: '#374151', marginRight: 4, justifySelf: 'start' },
  colChipReq: { background: '#EEF1FB', color: '#000835', fontWeight: 600 },
  linkBtn: { display: 'inline-flex', alignItems: 'center', gap: 5, background: 'none', border: 0, padding: 0, color: '#000835', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 },
  listBox: { border: '1px solid #E5E7EB', borderRadius: 10, background: '#fff', overflow: 'hidden' },
  listHead: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', fontSize: 13, borderBottom: '1px solid #F3F4F6', flexWrap: 'wrap' },
  okChip: { fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: '#ECFDF5', color: '#047857' },
  badChip: { fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: '#FEF2F2', color: '#B91C1C' },
  tableWrap: { maxHeight: 280, overflowY: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse' },
  th: { padding: '7px 12px', textAlign: 'left', fontSize: 10.5, fontWeight: 600, color: '#9CA3AF', textTransform: 'uppercase', letterSpacing: '0.4px', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', position: 'sticky', top: 0 },
  td: { padding: '8px 12px', fontSize: 12.5, color: '#374151', borderBottom: '1px solid #F3F4F6' },
  removeBtn: { background: 'none', border: 'none', color: '#9CA3AF', fontSize: 12, cursor: 'pointer', padding: '2px 6px' },
  error: { fontSize: 12.5, color: '#B91C1C', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '8px 12px', margin: 0 },
}
