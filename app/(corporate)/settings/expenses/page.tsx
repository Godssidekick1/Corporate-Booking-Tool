'use client'

import { useEffect, useState } from 'react'
import { SkeletonTable } from '@/app/components/Skeleton'
import { CategoryIcon, rupees, type IconName } from '@/app/components/expenses/shared'

// ── /settings/expenses ───────────────────────────────────────────────────────
// The company admin's expense settings: which categories employees can pick,
// each one's GL code (it goes into the accounts CSV), and the company's own
// categories. What the travel desk controls is shown, read-only, above.
// ─────────────────────────────────────────────────────────────────────────────

interface Cat { code: string; name: string; icon: IconName; own: boolean; glCode: string | null; active: boolean }
interface Data {
  travelDesk: { enabled: boolean; receiptRequiredAbove: number; maxAgeDays: number; approvalMode: string } | null
  categories: Cat[]
}

const MODE: Record<string, string> = { every_claim: 'Every claim', flagged_only: 'Only claims with a flag', not_required: 'Not required' }

export default function ExpenseSettingsPage() {
  const [data, setData] = useState<Data | null>(null)
  const [cats, setCats] = useState<(Cat & { key: string })[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetch('/api/settings/expenses').then(async r => {
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'Could not load the expense settings.')
      setData(d)
      setCats(d.categories.map((c: Cat) => ({ ...c, key: c.code })))
    }).catch(e => setError(e.message))
  }, [])

  const edit = (key: string, patch: Partial<Cat>) => { setSaved(false); setCats(cs => cs.map(c => (c.key === key ? { ...c, ...patch } : c))) }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const r = await fetch('/api/settings/expenses', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ categories: cats.map(c => ({ code: c.code || undefined, name: c.own ? c.name : undefined, glCode: c.glCode, active: c.active })) }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'Could not save.')
      const fresh = await (await fetch('/api/settings/expenses')).json()
      setCats(fresh.categories.map((c: Cat) => ({ ...c, key: c.code })))
      setSaved(true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const td = data?.travelDesk
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 900 }}>
      <div>
        <h1 style={s.h1}>Expenses</h1>
        <p style={s.lead}>Categories your employees can pick, and the GL codes that go into the accounts export.</p>
      </div>

      {td && (
        <section aria-label="Set by your travel desk" style={s.desk}>
          <Fact label="Expenses" value={td.enabled ? 'On' : 'Off'} />
          <Fact label="Receipt needed above" value={rupees(td.receiptRequiredAbove)} />
          <Fact label="Oldest claimable" value={`${td.maxAgeDays} days`} />
          <Fact label="Claims approved by" value={MODE[td.approvalMode] ?? td.approvalMode} />
          <div style={{ gridColumn: '1 / -1', fontSize: 12.5, color: 'var(--color-secondary)' }}>
            Set by your travel desk, with limits per band in your policy. Ask them to change any of these.
          </div>
        </section>
      )}

      {error && <div role="alert" style={s.alert}>{error}</div>}

      {!data ? <SkeletonTable rows={6} cols={4} /> : (
        <section aria-label="Categories" style={s.table}>
          <div style={{ ...s.row, ...s.th }}><span /><span>Category</span><span>GL code</span><span>In use</span></div>
          {cats.map(c => (
            <div key={c.key} style={s.row}>
              <CategoryIcon icon={c.icon} />
              {c.own
                ? <input value={c.name} onChange={e => edit(c.key, { name: e.target.value })} maxLength={60} aria-label="Category name" style={s.input} />
                : <span style={{ fontWeight: 600, color: 'var(--color-ink)' }}>{c.name}</span>}
              <input value={c.glCode ?? ''} onChange={e => edit(c.key, { glCode: e.target.value || null })} maxLength={30} aria-label={`${c.name} GL code`}
                style={{ ...s.input, fontFamily: 'ui-monospace, monospace' }} />
              <input type="checkbox" checked={c.active} onChange={e => edit(c.key, { active: e.target.checked })} aria-label={`${c.name} in use`} style={{ width: 18, height: 18, accentColor: 'var(--color-rail)' }} />
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 18px', flexWrap: 'wrap' }}>
            <button type="button" style={s.ghostBtn} onClick={() => { setSaved(false); setCats(cs => [...cs, { key: `new-${cs.length}`, code: '', name: '', icon: 'dots', own: true, glCode: null, active: true }]) }}>
              + Add your own category
            </button>
            <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              {saved && <span style={{ fontSize: 13, color: 'var(--color-success-fg)' }}>Saved.</span>}
              <button type="button" style={{ ...s.primaryBtn, ...(busy ? { opacity: 0.45 } : {}) }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            </span>
          </div>
        </section>
      )}
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--color-secondary)' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, marginTop: 4, color: 'var(--color-ink)' }}>{value}</div>
    </div>
  )
}

const btn = { display: 'inline-flex', alignItems: 'center', height: 38, padding: '0 14px', borderRadius: 8, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer' } as const

const s = {
  h1: { margin: '0 0 4px', fontSize: 22, fontWeight: 700, letterSpacing: -0.4, color: 'var(--color-ink)' },
  lead: { margin: 0, fontSize: 13.5, color: 'var(--color-secondary)' },
  desk: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14, background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, padding: '16px 18px' },
  table: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, overflowX: 'auto' as const },
  row: { display: 'grid', gridTemplateColumns: '36px minmax(0,1.6fr) minmax(0,1fr) 60px', gap: 12, padding: '10px 18px', borderBottom: '1px solid #f3f4f6', alignItems: 'center', fontSize: 13.5, minWidth: 520 },
  th: { background: '#f9fafb', fontSize: 11, fontWeight: 700, letterSpacing: 0.5, textTransform: 'uppercase' as const, color: 'var(--color-secondary)' },
  input: { height: 36, padding: '0 10px', border: '1px solid var(--color-line-strong)', borderRadius: 8, font: 'inherit', fontSize: 13.5, background: '#fff', minWidth: 0 },
  primaryBtn: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  ghostBtn: { ...btn, border: '1px dashed var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)' },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
}
