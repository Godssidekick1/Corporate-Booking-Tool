'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Tabs, { useUrlTab } from '@/app/components/Tabs'
import SlideOver from '@/app/components/SlideOver'
import { SkeletonTable, SkeletonTiles } from '@/app/components/Skeleton'
import { CategoryIcon, Chip, CLAIM_STATUS, VERDICT_CHIP, dayLabel, rupees, type Category, type ClaimRow, type ExpenseRow } from '@/app/components/expenses/shared'

// ── /expenses ────────────────────────────────────────────────────────────────
// The employee's expenses: what they have added and not yet claimed, and their
// claims. Select expenses, then Create claim. Plain on purpose (user,
// 2026-11-27): tiles, two tabs, a table. GET /api/expenses.
// ─────────────────────────────────────────────────────────────────────────────

interface Overview {
  me: { name: string; canReview: boolean; canReimburse: boolean }
  rules: { receiptRequiredAbove: number; maxAgeDays: number; today: string }
  categories: Category[]
  trips: { id: string; name: string; status: string }[]
  drafts: ExpenseRow[]
  claims: ClaimRow[]
}

type Tab = 'items' | 'claims'

export default function ExpensesPage() {
  const router = useRouter()
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useUrlTab<Tab>('tab', 'items', ['items', 'claims'])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [claimOpen, setClaimOpen] = useState(false)

  const load = useCallback(() => {
    fetch('/api/expenses')
      .then(async r => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'Could not load your expenses.')
        setData(d)
        setPicked(new Set(d.drafts.map((i: ExpenseRow) => i.id)))
      })
      .catch(e => setError(e.message))
  }, [])
  useEffect(() => { load() }, [load])

  const catBy = useMemo(() => new Map((data?.categories ?? []).map(c => [c.code, c])), [data])
  const totals = useMemo(() => {
    if (!data) return null
    const month = data.rules.today.slice(0, 7)
    return {
      draft: data.drafts.reduce((a, i) => a + i.amount, 0),
      withFinance: data.claims.filter(c => c.status === 'submitted'),
      paidThisMonth: data.claims.filter(c => c.status === 'reimbursed' && (c.reimbursedAt ?? '').startsWith(month)),
    }
  }, [data])

  if (error) {
    return (
      <main className="page-frame medium">
        <h1 style={s.h1}>Expenses</h1>
        <div role="alert" style={s.alert}>{error}</div>
      </main>
    )
  }

  const selected = data?.drafts.filter(i => picked.has(i.id)) ?? []
  const selectedTotal = selected.reduce((a, i) => a + i.amount, 0)

  return (
    <main className="page-frame medium" style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div style={s.head}>
        <div>
          <h1 style={s.h1}>Expenses</h1>
          <p style={s.lead}>Add expenses as you spend. Claim them together when you are ready.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={{ ...s.ghostBtn, ...(selected.length === 0 ? s.off : {}) }} disabled={selected.length === 0} onClick={() => setClaimOpen(true)}>
            Create claim{selected.length ? ` (${selected.length})` : ''}
          </button>
          <Link href="/expenses/new" style={s.primaryBtn}>+ Add expense</Link>
        </div>
      </div>

      {!data || !totals ? <SkeletonTiles count={3} /> : (
        <div style={s.tiles}>
          <Tile label="Not submitted" value={rupees(totals.draft)} sub={`${data.drafts.length} expense${data.drafts.length === 1 ? '' : 's'}`} />
          <Tile label="With finance" value={rupees(totals.withFinance.reduce((a, c) => a + c.totalClaimed, 0))} sub={`${totals.withFinance.length} claim${totals.withFinance.length === 1 ? '' : 's'}`} />
          <Tile label="Paid back this month" value={rupees(totals.paidThisMonth.reduce((a, c) => a + (c.totalApproved ?? 0), 0))} sub={`${totals.paidThisMonth.length} claim${totals.paidThisMonth.length === 1 ? '' : 's'}`} />
        </div>
      )}

      <Tabs<Tab>
        tabs={[
          { id: 'items', label: 'Not submitted', count: data?.drafts.length },
          { id: 'claims', label: 'Claims', count: data?.claims.length },
        ]}
        active={tab}
        onChange={setTab}
      />

      {!data ? <SkeletonTable rows={4} cols={5} /> : tab === 'items' ? (
        data.drafts.length === 0 ? (
          <div style={s.empty}>
            <div style={{ fontWeight: 700, color: 'var(--color-ink)' }}>Nothing to claim yet</div>
            <div>Add an expense with its receipt; it stays here until you put it in a claim.</div>
            <Link href="/expenses/new" style={{ ...s.primaryBtn, marginTop: 8 }}>+ Add expense</Link>
          </div>
        ) : (
          <div style={s.table}>
            <div style={{ ...s.row, ...s.th }}>
              <input type="checkbox" aria-label="Select all" checked={selected.length === data.drafts.length}
                onChange={e => setPicked(e.target.checked ? new Set(data.drafts.map(i => i.id)) : new Set())} style={s.check} />
              <span>Expense</span><span>Date</span><span style={{ textAlign: 'right' }}>Amount</span><span>Checks</span>
            </div>
            {data.drafts.map(i => {
              const cat = catBy.get(i.categoryCode)
              const v = VERDICT_CHIP[i.verdict]
              return (
                <div key={i.id} style={s.row}>
                  <input type="checkbox" aria-label={`Include ${i.merchant ?? 'this expense'} in the claim`} checked={picked.has(i.id)} style={s.check}
                    onChange={e => setPicked(prev => { const n = new Set(prev); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n })} />
                  <button type="button" onClick={() => router.push(`/expenses/new?id=${i.id}`)} style={s.cellBtn}>
                    <CategoryIcon icon={cat?.icon ?? 'dots'} />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'block', fontWeight: 600, color: 'var(--color-ink)' }}>{i.merchant ?? 'No merchant'}</span>
                      <span style={{ display: 'block', fontSize: 12.5, color: 'var(--color-secondary)' }}>{cat?.name ?? i.categoryCode}</span>
                    </span>
                  </button>
                  <span>{dayLabel(i.expenseDate)}</span>
                  <span style={{ textAlign: 'right', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{rupees(i.amount)}</span>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {i.readFromReceipt && <Chip bg="var(--color-info-bg)" fg="var(--color-info-fg)">Read from receipt</Chip>}
                    {!i.receiptId && <Chip bg="#f3f4f6" fg="var(--color-secondary)">No receipt</Chip>}
                    <Chip bg={v.bg} fg={v.fg} title={i.policyFlags.map(f => f.message).join('\n') || undefined}>{v.label}</Chip>
                    {i.warnings.map(w => w.code === 'incomplete_receipt'
                      ? <Chip key={w.code} bg="var(--color-warn-bg)" fg="var(--color-warn-fg)" title={w.message}>Incomplete photo</Chip>
                      : <Chip key={w.code} bg="var(--color-danger-bg)" fg="var(--color-danger-fg)" title={w.message}>Possible duplicate</Chip>)}
                  </span>
                </div>
              )
            })}
            <div style={s.foot}>
              <span>{selected.length} selected · {rupees(selectedTotal)}</span>
              <button type="button" style={s.linkBtn} disabled={!selected.length} onClick={() => setClaimOpen(true)}>Create a claim from the selected</button>
            </div>
          </div>
        )
      ) : data.claims.length === 0 ? (
        <div style={s.empty}>No claims yet. Select expenses on the Not submitted tab and create one.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {data.claims.map(c => {
            const st = CLAIM_STATUS[c.status]
            const sub = c.status === 'reimbursed'
              ? `paid ${dayLabel(c.reimbursedAt)}${c.reimbursementRef ? ` · ref ${c.reimbursementRef}` : ''}`
              : c.status === 'partly_approved' ? `${c.rejectedLines} of ${c.lines} lines rejected` : `${c.lines} expense${c.lines === 1 ? '' : 's'}`
            return (
              <Link key={c.id} href={`/expenses/claims/${c.id}`} style={s.claimCard}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700, fontSize: 14.5, color: 'var(--color-ink)' }}>{c.title}</span>
                    <Chip bg={st.bg} fg={st.fg}>{st.label}</Chip>
                  </span>
                  <span style={{ display: 'block', fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 4 }}>
                    {c.claimNo} · submitted {dayLabel(c.submittedAt)} · {sub}
                  </span>
                </span>
                <span style={{ textAlign: 'right' }}>
                  <span style={{ display: 'block', fontWeight: 700, fontSize: 15, color: 'var(--color-ink)' }}>{rupees(c.totalApproved ?? c.totalClaimed)}</span>
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--color-secondary)' }}>
                    {c.totalApproved !== null && c.totalApproved !== c.totalClaimed ? `of ${rupees(c.totalClaimed)} claimed` : c.status === 'reimbursed' ? 'paid back' : 'claimed'}
                  </span>
                </span>
              </Link>
            )
          })}
        </div>
      )}

      {data && (
        <CreateClaim
          open={claimOpen}
          onClose={() => setClaimOpen(false)}
          items={selected}
          trips={data.trips}
          categories={catBy}
          onDone={id => { setClaimOpen(false); router.push(`/expenses/claims/${id}`) }}
        />
      )}
    </main>
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div style={s.tile}>
      <div style={s.tileLabel}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, marginTop: 6, color: 'var(--color-ink)' }}>{value}</div>
      <div style={{ fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 2 }}>{sub}</div>
    </div>
  )
}

function CreateClaim({ open, onClose, items, trips, categories, onDone }: {
  open: boolean
  onClose: () => void
  items: ExpenseRow[]
  trips: { id: string; name: string }[]
  categories: Map<string, Category>
  onDone: (claimId: string) => void
}) {
  const [title, setTitle] = useState('')
  const [purpose, setPurpose] = useState('')
  const [tripId, setTripId] = useState('')
  const [declared, setDeclared] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const total = items.reduce((a, i) => a + i.amount, 0)
  const flagged = items.filter(i => i.verdict !== 'green' || i.warnings.length)

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/expenses/claims', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemIds: items.map(i => i.id), title, purpose: purpose || null, tripId: tripId || null, declared }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'The claim could not be submitted.')
      onDone(d.claim.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SlideOver
      open={open}
      onClose={onClose}
      title="Create a claim"
      subtitle={`${items.length} expense${items.length === 1 ? '' : 's'} · ${rupees(total)}`}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" style={s.ghostBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={{ ...s.primaryBtnButton, ...(busy || !title.trim() || !declared || items.length === 0 ? s.off : {}) }} disabled={busy || !title.trim() || !declared || items.length === 0} onClick={submit}>
            {busy ? 'Submitting…' : `Submit ${rupees(total)}`}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <label style={s.field}>
          <span style={s.label}>Title</span>
          <input value={title} onChange={e => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Client visit, Bengaluru" style={s.input} />
        </label>
        <label style={s.field}>
          <span style={s.label}>Purpose (optional)</span>
          <textarea value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={500} rows={2} style={{ ...s.input, height: 'auto', padding: 10 }} />
        </label>
        <label style={s.field}>
          <span style={s.label}>Trip (optional)</span>
          <input list="claim-trips" value={trips.find(t => t.id === tripId)?.name ?? tripId}
            onChange={e => setTripId(trips.find(t => t.name === e.target.value)?.id ?? '')} placeholder="Type to find a trip" style={s.input} />
          <datalist id="claim-trips">{trips.map(t => <option key={t.id} value={t.name} />)}</datalist>
        </label>

        <div style={{ border: '1px solid var(--color-line)', borderRadius: 12, overflow: 'hidden' }}>
          {items.map(i => (
            <div key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: '1px solid #f3f4f6', fontSize: 13 }}>
              <CategoryIcon icon={categories.get(i.categoryCode)?.icon ?? 'dots'} size={28} />
              <span style={{ flex: 1, minWidth: 0 }}>{i.merchant ?? 'No merchant'} · {dayLabel(i.expenseDate)}</span>
              <span style={{ fontWeight: 600 }}>{rupees(i.amount)}</span>
            </div>
          ))}
        </div>

        {flagged.length > 0 && (
          <div role="status" style={s.warn}>
            {flagged.length} expense{flagged.length === 1 ? ' has' : 's have'} a flag. You can still submit: finance sees why and decides.
          </div>
        )}

        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13, color: 'var(--color-body)', lineHeight: 1.45 }}>
          <input type="checkbox" checked={declared} onChange={e => setDeclared(e.target.checked)} style={{ marginTop: 3, accentColor: 'var(--color-rail)' }} />
          <span>I confirm these expenses were for work, the receipts are genuine and complete, and I have not claimed them anywhere else.</span>
        </label>
        {error && <div role="alert" style={s.alert}>{error}</div>}
      </div>
    </SlideOver>
  )
}

const btn = { display: 'inline-flex', alignItems: 'center', height: 40, padding: '0 16px', borderRadius: 8, fontSize: 13.5, fontWeight: 600, textDecoration: 'none', cursor: 'pointer', font: 'inherit' } as const
const GRID = '36px minmax(0,1.6fr) minmax(0,0.9fr) minmax(0,0.8fr) minmax(0,1.7fr)'

const s = {
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' as const },
  h1: { margin: '0 0 4px', fontSize: 22, fontWeight: 700, letterSpacing: -0.4, color: 'var(--color-ink)' },
  lead: { margin: 0, fontSize: 13.5, color: 'var(--color-secondary)' },
  primaryBtn: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  primaryBtnButton: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  ghostBtn: { ...btn, border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)' },
  linkBtn: { background: 'none', border: 0, padding: 0, font: 'inherit', fontWeight: 600, color: 'var(--color-rail)', cursor: 'pointer' },
  tiles: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 },
  tile: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, padding: '16px 18px' },
  tileLabel: { fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase' as const, color: 'var(--color-secondary)' },
  table: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, overflowX: 'auto' as const },
  row: { display: 'grid', gridTemplateColumns: GRID, gap: 12, padding: '12px 18px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', fontSize: 13.5, minWidth: 640 },
  th: { background: '#f9fafb', fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' as const, color: 'var(--color-secondary)', padding: '10px 18px' },
  check: { width: 16, height: 16, accentColor: 'var(--color-rail)' },
  cellBtn: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, background: 'none', border: 0, padding: 0, font: 'inherit', textAlign: 'left' as const, cursor: 'pointer' },
  foot: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', fontSize: 13, color: 'var(--color-body)', flexWrap: 'wrap' as const, gap: 8 },
  empty: { background: '#fff', border: '1px dashed var(--color-line-strong)', borderRadius: 12, padding: 28, display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 4, textAlign: 'center' as const, fontSize: 13.5, color: 'var(--color-secondary)' },
  claimCard: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, padding: '16px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' as const, textDecoration: 'none' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: 6 },
  label: { fontSize: 12, fontWeight: 600, color: 'var(--color-body)' },
  input: { height: 40, padding: '0 12px', border: '1px solid var(--color-line-strong)', borderRadius: 8, font: 'inherit', fontSize: 14, background: '#fff' },
  warn: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-warn-bg)', color: 'var(--color-warn-fg)', fontSize: 13 },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
  off: { opacity: 0.45, cursor: 'not-allowed' },
}
