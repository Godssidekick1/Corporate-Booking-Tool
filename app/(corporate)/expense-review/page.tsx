'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Tabs, { useUrlTab } from '@/app/components/Tabs'
import SlideOver from '@/app/components/SlideOver'
import DateInput from '@/app/components/date/DateInput'
import { SkeletonTable } from '@/app/components/Skeleton'
import { Chip, CLAIM_STATUS, VERDICT_CHIP, dayLabel, rupees, type ClaimRow } from '@/app/components/expenses/shared'

// ── /expense-review ──────────────────────────────────────────────────────────
// Finance's side of expenses (only finance and the Expense claims chain's
// approvers see it): claims to approve, approved claims to pay back, and the
// history. Paying back happens outside the app; here finance records it, with
// the date, how, and the bank or payroll reference. GET /api/expense-review.
// ─────────────────────────────────────────────────────────────────────────────

type Tab = 'approve' | 'reimburse' | 'history'

interface Row extends Omit<ClaimRow, 'lines' | 'rejectedLines'> {
  employeeName: string
  employeeEmail: string | null
  department: string | null
  lines: number | null
  flaggedLines: number | null
}

interface List { today: string; canReimburse: boolean; counts: { approve: number; reimburse: number }; claims: Row[] }

export default function ExpenseReviewPage() {
  const [tab, setTab] = useUrlTab<Tab>('tab', 'approve', ['approve', 'reimburse', 'history'])
  // The list remembers which tab it belongs to: while another tab's list is
  // loading, the old one is not shown as if it were the new one.
  const [loaded, setLoaded] = useState<(List & { tab: Tab }) | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [payOpen, setPayOpen] = useState(false)

  const load = useCallback((t: Tab) => {
    fetch(`/api/expense-review?tab=${t}`)
      .then(async r => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'Could not load Expense review.')
        setLoaded({ ...d, tab: t })
        setPicked(new Set())
      })
      .catch(e => setError(e.message))
  }, [])
  useEffect(() => { load(tab) }, [load, tab])
  const data = loaded?.tab === tab ? loaded : null

  const tabs = [
    { id: 'approve' as const, label: 'To approve', count: data?.counts.approve },
    ...(data?.canReimburse !== false ? [{ id: 'reimburse' as const, label: 'To reimburse', count: data?.counts.reimburse }] : []),
    { id: 'history' as const, label: 'History' },
  ]
  const selected = data?.claims.filter(c => picked.has(c.id)) ?? []

  return (
    <main className="page-frame medium" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h1 style={s.h1}>Expense review</h1>
        <p style={s.lead}>Approve claims line by line, then record when they are paid back.</p>
      </div>
      <Tabs<Tab> tabs={tabs} active={tab} onChange={setTab} />
      {error && <div role="alert" style={s.alert}>{error}</div>}

      {!data ? <SkeletonTable rows={4} cols={5} /> : data.claims.length === 0 ? (
        <div style={s.empty}>
          {tab === 'approve' ? 'Nothing waiting on you.' : tab === 'reimburse' ? 'No approved claims waiting to be paid back.' : 'No decided claims yet.'}
        </div>
      ) : (
        <div style={s.table}>
          <div style={{ ...s.row, ...s.th }}>
            {tab === 'reimburse'
              ? <input type="checkbox" aria-label="Select all" checked={selected.length === data.claims.length}
                  onChange={e => setPicked(e.target.checked ? new Set(data.claims.map(c => c.id)) : new Set())} style={s.check} />
              : <span />}
            <span>Claim</span><span>Employee</span><span>{tab === 'approve' ? 'Waiting since' : tab === 'reimburse' ? 'Approved' : 'Decided'}</span>
            <span style={{ textAlign: 'right' }}>{tab === 'approve' ? 'Claimed' : 'Approved'}</span>
          </div>
          {data.claims.map(c => {
            const st = CLAIM_STATUS[c.status]
            const v = c.verdict ? VERDICT_CHIP[c.verdict] : null
            return (
              <div key={c.id} style={s.row}>
                {tab === 'reimburse'
                  ? <input type="checkbox" aria-label={`Select ${c.claimNo}`} checked={picked.has(c.id)} style={s.check}
                      onChange={e => setPicked(p => { const n = new Set(p); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n })} />
                  : <span />}
                <Link href={`/expense-review/${c.id}`} style={{ minWidth: 0, textDecoration: 'none' }}>
                  <span style={{ display: 'block', fontWeight: 600, color: 'var(--color-ink)' }}>{c.title}</span>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 2 }}>
                    {c.claimNo}
                    {tab === 'history' && <Chip bg={st.bg} fg={st.fg}>{st.label}</Chip>}
                    {tab === 'approve' && v && <Chip bg={v.bg} fg={v.fg}>{v.label}</Chip>}
                    {tab === 'approve' && (c.flaggedLines ?? 0) > 0 && <Chip bg="var(--color-warn-bg)" fg="var(--color-warn-fg)">{c.flaggedLines} to look at</Chip>}
                  </span>
                </Link>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', color: 'var(--color-ink)' }}>{c.employeeName}</span>
                  <span style={{ display: 'block', fontSize: 12.5, color: 'var(--color-secondary)' }}>{c.department ?? ''}</span>
                </span>
                <span>{dayLabel(tab === 'approve' ? c.submittedAt : c.decidedAt ?? c.submittedAt)}</span>
                <span style={{ textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rupees(tab === 'approve' ? c.totalClaimed : c.totalApproved)}</span>
              </div>
            )
          })}
          {tab === 'reimburse' && (
            <div style={s.foot}>
              <span>{selected.length} selected · {rupees(selected.reduce((a, c) => a + (c.totalApproved ?? 0), 0))}</span>
              <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a href="/api/expense-review/export?type=payroll" style={s.ghostBtn}>Download for payroll (CSV)</a>
                <a href="/api/expense-review/export?type=accounting" style={s.ghostBtn}>Download for accounts (CSV)</a>
                <button type="button" style={{ ...s.primaryBtn, ...(selected.length ? {} : s.off) }} disabled={!selected.length} onClick={() => setPayOpen(true)}>Mark paid back</button>
              </span>
            </div>
          )}
        </div>
      )}

      {data && <MarkPaid today={data.today} open={payOpen} onClose={() => setPayOpen(false)} claims={selected} onDone={() => { setPayOpen(false); load(tab) }} />}
    </main>
  )
}

function MarkPaid({ today, open, onClose, claims, onDone }: { today: string; open: boolean; onClose: () => void; claims: Row[]; onDone: () => void }) {
  const [date, setDate] = useState(today)
  const [mode, setMode] = useState('bank_transfer')
  const [ref, setRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const total = claims.reduce((a, c) => a + (c.totalApproved ?? 0), 0)

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/expense-review/reimburse', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ claimIds: claims.map(c => c.id), date, mode, ref: ref || null }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'Could not record the payment.')
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SlideOver open={open} onClose={onClose} title="Mark paid back" subtitle={`${claims.length} claim${claims.length === 1 ? '' : 's'} · ${rupees(total)}`}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" style={s.ghostBtnButton} onClick={onClose}>Cancel</button>
          <button type="button" style={{ ...s.primaryBtn, ...(busy ? s.off : {}) }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Mark paid back'}</button>
        </div>
      }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-secondary)', lineHeight: 1.5 }}>
          Pay the employees from your bank or payroll as usual, then record it here. Nothing is paid from this app.
        </p>
        <div style={s.field}>
          <span style={s.label}>Paid on</span>
          <DateInput value={date} onChange={setDate} max={today} label="Paid on" year="always" />
        </div>
        <label style={s.field}>
          <span style={s.label}>How</span>
          <select value={mode} onChange={e => setMode(e.target.value)} style={s.input}>
            <option value="bank_transfer">Bank transfer</option><option value="payroll">With payroll</option>
            <option value="cash">Cash</option><option value="other">Other</option>
          </select>
        </label>
        <label style={s.field}>
          <span style={s.label}>Reference (UTR or payroll batch, optional)</span>
          <input value={ref} onChange={e => setRef(e.target.value)} maxLength={60} style={s.input} />
        </label>
        <div style={{ border: '1px solid var(--color-line)', borderRadius: 12 }}>
          {claims.map(c => (
            <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 12px', borderBottom: '1px solid #f3f4f6', fontSize: 13 }}>
              <span>{c.employeeName} · {c.claimNo}</span><span style={{ fontWeight: 600 }}>{rupees(c.totalApproved)}</span>
            </div>
          ))}
        </div>
        {error && <div role="alert" style={s.alert}>{error}</div>}
      </div>
    </SlideOver>
  )
}

const btn = { display: 'inline-flex', alignItems: 'center', height: 38, padding: '0 14px', borderRadius: 8, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer', textDecoration: 'none' } as const
const GRID = '28px minmax(0,1.6fr) minmax(0,1.2fr) minmax(0,0.8fr) minmax(0,0.8fr)'

const s = {
  h1: { margin: '0 0 4px', fontSize: 22, fontWeight: 700, letterSpacing: -0.4, color: 'var(--color-ink)' },
  lead: { margin: 0, fontSize: 13.5, color: 'var(--color-secondary)' },
  table: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, overflowX: 'auto' as const },
  row: { display: 'grid', gridTemplateColumns: GRID, gap: 12, padding: '12px 18px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', fontSize: 13.5, minWidth: 640 },
  th: { background: '#f9fafb', fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' as const, color: 'var(--color-secondary)', padding: '10px 18px' },
  check: { width: 16, height: 16, accentColor: 'var(--color-rail)' },
  foot: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', fontSize: 13, color: 'var(--color-body)', flexWrap: 'wrap' as const, gap: 10 },
  empty: { background: '#fff', border: '1px dashed var(--color-line-strong)', borderRadius: 12, padding: 28, textAlign: 'center' as const, fontSize: 13.5, color: 'var(--color-secondary)' },
  primaryBtn: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  ghostBtn: { ...btn, border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)' },
  ghostBtnButton: { ...btn, border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)' },
  off: { opacity: 0.45, cursor: 'not-allowed' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: 6 },
  label: { fontSize: 12, fontWeight: 600, color: 'var(--color-body)' },
  input: { height: 40, padding: '0 12px', border: '1px solid var(--color-line-strong)', borderRadius: 8, font: 'inherit', fontSize: 14, background: '#fff' },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
}
