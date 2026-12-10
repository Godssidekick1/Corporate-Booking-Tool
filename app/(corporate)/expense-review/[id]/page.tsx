'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'
import { SkeletonRecord } from '@/app/components/Skeleton'
import { Chip, CLAIM_STATUS, PAYMENT_LABEL, VERDICT_CHIP, dayLabel, rupees, type ExpenseRow } from '@/app/components/expenses/shared'
import ReceiptPreview from '@/app/components/expenses/ReceiptPreview'
import TripPanel, { type TripSummaryView } from '@/app/components/expenses/TripPanel'

// ── /expense-review/[id] ─────────────────────────────────────────────────────
// One claim for its reviewer. The bill is ALWAYS on screen beside what was
// submitted (user, 2026-11-27), field by field, differences marked. Under it,
// every check on the selected line with its reason: policy, duplicates, the
// file's own history, figures that don't add up. Signals, not a verdict:
// nothing is rejected automatically. Each line is approved or rejected (a
// rejection needs a reason the employee reads), or approved for less (the
// alcohol left out, say: the reason is shown to the employee too). An appeal
// about alcohol ("this isn't alcohol") is accepted or turned down here, by
// whoever the Expense claims chain names (finance, usually).
// ─────────────────────────────────────────────────────────────────────────────

interface Snapshot {
  merchant?: { value: string } | null
  date?: { value: string } | null
  total?: { value: number } | null
  gstin?: { value: string } | null
  invoiceNo?: { value: string } | null
  quality?: { cutOff: string[] | null; sharp: boolean; tooDark: boolean; glare: boolean } | null
  kind?: string
}

interface Line extends ExpenseRow {
  read: Snapshot | null
  checks: { code: string; ok: boolean; message: string }[]
  risk: { level: 'ok' | 'warn' | 'bad'; signals: { code: string; level: 'ok' | 'info' | 'warn' | 'bad'; message: string }[] } | null
  alcoholCut: number
}

interface Detail {
  claim: {
    id: string; claimNo: string; title: string; purpose: string | null; status: keyof typeof CLAIM_STATUS
    employeeName: string; employeeEmail: string | null; department: string | null; band: string | null
    totalClaimed: number; totalApproved: number | null; submittedAt: string; declaredAt: string
  }
  canDecide: boolean
  steps: { tier: number; status: string; approverName: string | null; note: string | null; at: string | null; isMe: boolean }[]
  lines: Line[]
  // The trip the claim is for: its dates and flights, to judge each bill by
  // where the traveller was. Null when the claim has no trip.
  trip: TripSummaryView | null
}

// less: approve a lower amount (amount, in rupees as typed). appeal: the
// answer to the employee's "this isn't alcohol".
type Decision = { approve: boolean | null; reason: string; less: boolean; amount: string; appeal: 'accepted' | 'declined' | null }

const appealed = (l: Line) => !!l.alcohol?.applies && l.alcohol.lines.some(x => x.answer === 'not_alcohol')
const alcoholNames = (l: Line) => (l.alcohol?.lines ?? []).map(x => x.name).join(', ')
const lessAmount = (d: Decision) => (d.approve === true && d.less ? Number(d.amount.replace(/,/g, '')) : null)
const approvedOf = (l: Line, d: Decision) => (d.approve === true ? (lessAmount(d) ?? l.amount) : 0)

const QUICK = [
  'Receipt needed for this expense',
  'Upload the whole receipt: the total is not in the picture',
  'Already claimed earlier',
  'Over the limit without a reason',
]

export default function ReviewClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const router = useRouter()
  const confirm = useConfirm()
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState(0)
  const [dec, setDec] = useState<Record<string, Decision>>({})
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    fetch(`/api/expense-review/claims/${id}`)
      .then(async r => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'Could not load the claim.')
        setData(d)
        // Start from what is stored: earlier steps' decisions, or approve.
        // An appealed line starts undecided: the appeal is answered first.
        setDec(Object.fromEntries((d.lines as Line[]).map(l => [l.id, {
          approve: l.lineStatus === 'rejected' ? false : l.lineStatus === 'approved' ? true : l.risk?.level === 'bad' || appealed(l) ? null : true,
          reason: l.rejectReason ?? '', less: l.approvedAmount !== null, amount: l.approvedAmount === null ? '' : String(l.approvedAmount),
          appeal: l.alcohol?.appeal ?? null,
        }])))
        // Open on the line most worth a look.
        const worst = (d.lines as Line[]).findIndex(l => l.risk?.level === 'bad')
        setSel(worst >= 0 ? worst : Math.max(0, (d.lines as Line[]).findIndex(l => l.risk?.level === 'warn' || l.verdict !== 'green')))
      })
      .catch(e => setError(e.message))
  }, [id])
  useEffect(() => { load() }, [load])

  if (error && !data) {
    return <main className="page-frame"><Link href="/expense-review" style={s.back}>← Expense review</Link><div role="alert" style={{ ...s.alert, marginTop: 12 }}>{error}</div></main>
  }
  if (!data) return <main className="page-frame"><SkeletonRecord /></main>

  const c = data.claim
  const line = data.lines[sel]
  const undecided = data.lines.filter(l => dec[l.id]?.approve === null)
  const missingReason = data.lines.filter(l => (dec[l.id]?.approve === false || (dec[l.id]?.approve === true && dec[l.id].less)) && !dec[l.id].reason.trim())
  const badAmount = data.lines.filter(l => { const x = lessAmount(dec[l.id]); return x !== null && !(x > 0 && x < l.amount) })
  const openAppeal = data.lines.filter(l => appealed(l) && !dec[l.id]?.appeal)
  const approved = data.lines.filter(l => dec[l.id]?.approve === true)
  const approvedTotal = data.lines.reduce((a, l) => a + (dec[l.id] ? approvedOf(l, dec[l.id]) : 0), 0)
  const flags = data.lines.filter(l => l.verdict !== 'green' || (l.risk && l.risk.level !== 'ok')).length
  const ready = data.canDecide && undecided.length === 0 && missingReason.length === 0 && badAmount.length === 0 && openAppeal.length === 0

  const setLine = (lineId: string, patch: Partial<Decision>) => setDec(d => ({ ...d, [lineId]: { ...d[lineId], ...patch } }))

  async function submit(rejectAll: boolean) {
    const lines = data!.lines.map(l => rejectAll
      ? { itemId: l.id, approve: false, reason: dec[l.id]?.reason.trim() || note.trim() || 'Claim rejected' }
      : {
          itemId: l.id, approve: dec[l.id].approve === true, reason: dec[l.id].reason.trim() || null,
          approvedAmount: lessAmount(dec[l.id]), appeal: appealed(l) ? dec[l.id].appeal : null,
        })
    if (rejectAll) for (const l of lines) if (appealed(data!.lines.find(x => x.id === l.itemId)!)) Object.assign(l, { appeal: 'declined' })
    if (rejectAll) {
      const ok = await confirm({
        title: 'Reject the whole claim?', tone: 'danger', confirmLabel: 'Reject claim',
        message: 'Every line is rejected. The employee sees your note, and can fix the expenses and claim again.',
        details: [{ label: 'Claim', value: c.claimNo }, { label: 'Employee', value: c.employeeName }, { label: 'Amount', value: rupees(c.totalClaimed) }],
      })
      if (!ok) return
      if (!note.trim() && data!.lines.some(l => !dec[l.id]?.reason.trim())) { setError('Write a note saying why the claim is rejected.'); return }
    }
    setBusy(true)
    setError(null)
    try {
      const r = await fetch(`/api/expense-review/claims/${id}/decide`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lines, note: note || null }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'The decision could not be saved.')
      router.push('/expense-review')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const st = CLAIM_STATUS[c.status]
  return (
    <main className="page-frame" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Link href="/expense-review" style={s.back}>← Expense review</Link>

      <section aria-label="Claim" style={s.band}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{c.title}</div>
          <div style={{ fontSize: 12.5, color: '#C7CCE8' }}>
            {c.employeeName}{c.department ? ` · ${c.department}` : ''}{c.band ? ` · ${c.band}` : ''} · {c.claimNo} · submitted {dayLabel(c.submittedAt)}
          </div>
          {c.purpose && <div style={{ fontSize: 12.5, color: '#DCE1F5', marginTop: 4 }}>{c.purpose}</div>}
        </div>
        <div style={s.bandStat}><div style={s.bandLabel}>CLAIMED</div><div style={s.bandValue}>{rupees(c.totalClaimed)}</div></div>
        <div style={s.bandStat}><div style={s.bandLabel}>TO LOOK AT</div><div style={{ ...s.bandValue, color: flags ? '#FFC46B' : '#fff' }}>{flags}</div></div>
        <div style={s.bandStat}><div style={s.bandLabel}>STATUS</div><div style={{ marginTop: 6 }}><Chip bg={st.bg} fg={st.fg}>{st.label}</Chip></div></div>
      </section>

      {data.trip && <TripPanel trip={data.trip} />}

      <div style={s.columns}>
        {/* ── Lines ─────────────────────────────────────────────────── */}
        <section aria-label="Lines" style={{ flex: '1.1 1 400px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {data.lines.map((l, i) => {
            const d = dec[l.id] ?? { approve: null, reason: '' }
            const v = VERDICT_CHIP[l.verdict]
            const risk = l.risk?.level ?? 'ok'
            return (
              <div key={l.id} style={{ ...s.lineCard, borderColor: i === sel ? 'var(--color-rail)' : 'var(--color-line)', opacity: d.approve === false ? 0.8 : 1 }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                  <button type="button" onClick={() => setSel(i)} style={s.lineBtn} aria-pressed={i === sel}>
                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                      <span style={{ fontWeight: 700, color: 'var(--color-ink)' }}>{l.merchant ?? 'No merchant'}</span>
                      <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--color-ink)' }}>{rupees(l.amount)}</span>
                    </span>
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--color-secondary)', marginTop: 2 }}>
                      {dayLabel(l.expenseDate)} · {PAYMENT_LABEL[l.paymentMode] ?? l.paymentMode}{l.receiptId ? '' : ' · no receipt'}
                    </span>
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                      <Chip bg={v.bg} fg={v.fg}>{v.label}</Chip>
                      {risk === 'bad' && <Chip bg="var(--color-danger-bg)" fg="var(--color-danger-fg)">Likely duplicate or altered</Chip>}
                      {risk === 'warn' && <Chip bg="var(--color-warn-bg)" fg="var(--color-warn-fg)">Look closer</Chip>}
                    </span>
                  </button>
                  {data.canDecide && (
                    <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
                      <button type="button" aria-label="Approve this line" aria-pressed={d.approve === true} onClick={() => setLine(l.id, { approve: true })} style={tick(d.approve === true, 'ok')}>✓</button>
                      <button type="button" aria-label="Reject this line" aria-pressed={d.approve === false} onClick={() => { setLine(l.id, { approve: false }); setSel(i) }} style={tick(d.approve === false, 'no')}>✕</button>
                    </span>
                  )}
                </div>
                {data.canDecide && d.approve === false && (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <input value={d.reason} onChange={e => setLine(l.id, { reason: e.target.value })} maxLength={500} aria-label="Reason for rejecting (the employee sees it)"
                      placeholder="Why? The employee sees this" style={s.input} />
                    <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {QUICK.map(q => <button key={q} type="button" onClick={() => setLine(l.id, { reason: q })} style={s.quick}>{q}</button>)}
                    </span>
                  </div>
                )}
                {data.canDecide && d.approve !== false && (
                  <LessAndAppeal line={l} d={d} set={patch => setLine(l.id, patch)} />
                )}
                {!data.canDecide && l.lineStatus === 'rejected' && l.rejectReason && <div style={s.reason}>Rejected: “{l.rejectReason}”</div>}
                {!data.canDecide && l.approvedAmount !== null && (
                  <div style={{ ...s.reason, background: 'var(--color-warn-bg)', color: 'var(--color-warn-fg)' }}>
                    Approved {rupees(l.approvedAmount)} of {rupees(l.amount)}{l.rejectReason ? `: “${l.rejectReason}”` : ''}
                  </div>
                )}
              </div>
            )
          })}
        </section>

        {/* ── The bill, beside what was submitted ───────────────────── */}
        {line && (
          <section aria-label="Receipt" style={s.viewer}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>{line.merchant ?? 'Expense'} · receipt</span>
              {line.receiptId && <a href={`/api/expenses/receipts/${line.receiptId}`} target="_blank" rel="noreferrer" style={s.darkLink}>Open full size</a>}
            </div>
            <QualityBadge line={line} />
            <div style={s.billBox}>
              {line.receiptId
                ? <ReceiptPreview key={line.receiptId} src={`/api/expenses/receipts/${line.receiptId}`} maxHeight={380} />
                : <div style={{ padding: 30, textAlign: 'center', color: '#C7CCE8', fontSize: 13 }}>
                    No receipt.{line.noReceiptReason ? <> Reason given: “{line.noReceiptReason}”</> : ' No reason given.'}
                  </div>}
            </div>
            <Compare line={line} />
            {line.description && <div style={{ fontSize: 12, color: '#C7CCE8' }}>For: {line.description}</div>}
          </section>
        )}
      </div>

      {line?.alcohol && <AlcoholFound line={line} />}
      {line && <Signals line={line} />}

      {data.canDecide ? (
        <section aria-label="Decision" style={s.decision}>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} placeholder={`Note to ${c.employeeName.split(' ')[0]} (optional)`} aria-label="Note to the employee" style={{ ...s.input, flex: '1 1 300px' }} />
          <span style={{ fontSize: 13, color: 'var(--color-body)' }}>
            {approved.length} approved · {data.lines.length - approved.length - undecided.length} rejected{undecided.length ? ` · ${undecided.length} to decide` : ''} · {rupees(approvedTotal)}
          </span>
          <button type="button" style={{ ...s.dangerBtn, ...(busy ? s.off : {}) }} disabled={busy} onClick={() => submit(true)}>Reject claim</button>
          <button type="button" style={{ ...s.primaryBtn, ...(ready && !busy ? {} : s.off) }} disabled={!ready || busy} onClick={() => submit(false)}>
            {approved.length === 0 ? 'Reject all lines' : approved.length < data.lines.length ? `Approve ${approved.length} line${approved.length === 1 ? '' : 's'} · ${rupees(approvedTotal)}` : `Approve claim · ${rupees(approvedTotal)}`}
          </button>
          {(undecided.length > 0 || missingReason.length > 0 || badAmount.length > 0 || openAppeal.length > 0) && (
            <div style={{ flexBasis: '100%', fontSize: 12.5, color: 'var(--color-warn-fg)' }}>
              {undecided.length > 0 ? `Decide ${undecided.length} more line${undecided.length === 1 ? '' : 's'} (flagged lines start undecided). ` : ''}
              {openAppeal.length > 0 ? 'Accept or turn down each appeal about alcohol. ' : ''}
              {missingReason.length > 0 ? 'Give a reason for each line rejected or approved for less. ' : ''}
              {badAmount.length > 0 ? 'An amount approved for less should be more than ₹0 and less than claimed.' : ''}
            </div>
          )}
          {error && <div role="alert" style={{ ...s.alert, flexBasis: '100%' }}>{error}</div>}
        </section>
      ) : (
        <Steps steps={data.steps} />
      )}
    </main>
  )
}

// Approving for less, and the employee's appeal about alcohol.
function LessAndAppeal({ line, d, set }: { line: Line; d: Decision; set: (patch: Partial<Decision>) => void }) {
  const cut = line.alcoholCut
  const withoutAlcohol = Math.round((line.amount - cut) * 100) / 100
  const leaveOut = () => set({
    approve: true, less: true, amount: String(withoutAlcohol),
    reason: d.reason.trim() || `Alcohol isn't reimbursed: ${alcoholNames(line)}.`,
  })
  const appealLines = line.alcohol?.lines.filter(x => x.answer === 'not_alcohol') ?? []
  return (
    <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {appealed(line) && (
        <div style={s.appeal}>
          <div style={{ fontWeight: 700 }}>Appeal: “{appealLines.map(x => x.name).join(', ')}” {appealLines.length === 1 ? "isn't" : "aren't"} alcohol</div>
          {appealLines.filter(x => x.note).map(x => <div key={x.line} style={{ fontSize: 12.5 }}>{x.name}: “{x.note}”</div>)}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" aria-pressed={d.appeal === 'accepted'} style={pick(d.appeal === 'accepted')}
              onClick={() => set({ appeal: 'accepted', approve: true, less: false, amount: '', reason: '' })}>
              Accept: approve {rupees(line.amount)}
            </button>
            <button type="button" aria-pressed={d.appeal === 'declined'} style={pick(d.appeal === 'declined')}
              onClick={() => { set({ appeal: 'declined' }); if (cut > 0 && withoutAlcohol > 0) leaveOut() }}>
              Turn down{cut > 0 && withoutAlcohol > 0 ? `: approve ${rupees(withoutAlcohol)}` : ''}
            </button>
          </div>
        </div>
      )}
      {!appealed(line) && cut > 0 && withoutAlcohol > 0 && !d.less && (
        <button type="button" style={{ ...s.quick, alignSelf: 'flex-start' }} onClick={leaveOut}>
          Leave out the alcohol: approve {rupees(withoutAlcohol)}
        </button>
      )}
      {d.approve === true && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5 }}>
          <input type="checkbox" checked={d.less} onChange={e => set({ less: e.target.checked, amount: e.target.checked ? d.amount || String(withoutAlcohol < line.amount && withoutAlcohol > 0 ? withoutAlcohol : line.amount) : '' })} />
          Approve a lower amount
        </label>
      )}
      {d.approve === true && d.less && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input inputMode="decimal" value={d.amount} onChange={e => set({ amount: e.target.value.replace(/[^\d.,]/g, '') })} aria-label="Amount approved, in rupees" style={{ ...s.input, width: 120 }} />
          <input value={d.reason} onChange={e => set({ reason: e.target.value })} maxLength={500} aria-label="Why less (the employee sees it)" placeholder="Why less? The employee sees this" style={{ ...s.input, flex: '1 1 200px' }} />
        </div>
      )}
    </div>
  )
}

// What the reader found on the bill, why, and what the employee answered.
function AlcoholFound({ line }: { line: Line }) {
  const a = line.alcohol!
  return (
    <section aria-label="Alcohol on this bill" style={s.signals}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Alcohol on {line.merchant ?? 'this bill'}</span>
        <Chip bg={a.applies ? 'var(--color-warn-bg)' : '#f3f4f6'} fg={a.applies ? 'var(--color-warn-fg)' : 'var(--color-secondary)'}>
          {a.applies ? 'Not reimbursed for this employee' : 'Reimbursed for this employee'}
        </Chip>
      </div>
      {a.lines.map(x => (
        <div key={x.line} style={{ fontSize: 13, lineHeight: 1.45 }}>
          <b>{x.name}</b> {rupees(x.amount)} · {x.tier === 'certain' ? 'certain' : 'likely'}
          {x.answer === 'alcohol' && ' · employee confirmed'}
          {x.answer === 'not_alcohol' && <> · <b>employee says not alcohol</b>{x.note ? `: “${x.note}”` : ''}</>}
          <div style={{ fontSize: 12, color: 'var(--color-secondary)' }}>{x.why.join('; ')}.</div>
        </div>
      ))}
      {a.summary && <div style={{ fontSize: 13 }}>{a.summary} The employee claimed {rupees(line.amount)}{a.allowed !== null ? `; without the alcohol the bill comes to ${rupees(a.allowed)}` : ''}.</div>}
      {a.disputed > 0 && <div style={{ fontSize: 13 }}>Under appeal: {rupees(a.disputed)} more, if the appeal is turned down.</div>}
      <div style={{ fontSize: 12, color: 'var(--color-secondary)', borderTop: '1px solid var(--color-line)', paddingTop: 8 }}>
        Read from the bill on the employee’s computer and checked again on the server. Compare with the receipt above.
      </div>
    </section>
  )
}

const pick = (on: boolean) => ({
  height: 32, padding: '0 12px', borderRadius: 8, font: 'inherit', fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
  border: `1.5px solid ${on ? 'var(--color-rail)' : 'var(--color-line-strong)'}`, background: on ? 'var(--color-rail)' : '#fff', color: on ? '#fff' : 'var(--color-ink)',
})

function QualityBadge({ line }: { line: Line }) {
  const q = line.read?.quality
  if (!line.receiptId) return null
  if (!q) return <div style={{ ...s.badge, background: 'rgba(255,255,255,0.08)', color: '#C7CCE8' }}>Not read on upload (typed by the employee)</div>
  const problems = [q.cutOff?.length ? `runs off at the ${q.cutOff.join(' and ')}` : null, !q.sharp ? 'blurred' : null, q.tooDark ? 'too dark' : null, q.glare ? 'glare' : null].filter(Boolean)
  return problems.length
    ? <div style={{ ...s.badge, background: 'rgba(255,107,107,0.16)', color: '#FFB3B3' }}>Incomplete or unclear photo: {problems.join(', ')}.</div>
    : <div style={{ ...s.badge, background: 'rgba(124,240,194,0.12)', color: '#9FF5D2' }}>Whole receipt in the picture: four edges, sharp, well lit.</div>
}

// What was read from the bill beside what was submitted, differences marked.
function Compare({ line }: { line: Line }) {
  const r = line.read
  const rows: [string, string | null, string | null][] = [
    ['Merchant', r?.merchant?.value ?? null, line.merchant],
    ['Date', r?.date?.value ? dayLabel(r.date.value) : null, dayLabel(line.expenseDate)],
    ['Amount', r?.total ? rupees(r.total.value / 100) : null, rupees(line.amount)],
    ['GSTIN', r?.gstin?.value ?? null, line.vendorGstin],
    ['Invoice no.', r?.invoiceNo?.value ?? null, line.invoiceNo],
  ]
  const same = (a: string | null, b: string | null) => !a || !b || a.toLowerCase().replace(/[^a-z0-9]/g, '') === b.toLowerCase().replace(/[^a-z0-9]/g, '')
  return (
    <div role="table" aria-label="On the bill and submitted" style={s.compare}>
      <div role="row" style={{ ...s.cmpRow, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.8, color: '#9AA6D6', borderTop: 0 }}>
        <span role="columnheader">FIELD</span><span role="columnheader">ON THE BILL</span><span role="columnheader">SUBMITTED</span>
      </div>
      {rows.filter(([, a, b]) => a || b).map(([field, a, b]) => {
        const differs = !same(a, b)
        return (
          <div key={field} role="row" style={{ ...s.cmpRow, background: differs ? 'rgba(255,107,107,0.14)' : 'transparent' }}>
            <span role="cell" style={{ color: '#9AA6D6' }}>{field}</span>
            <span role="cell">{a ?? <span style={{ color: '#7B86B8' }}>not read</span>}</span>
            <span role="cell">{b ?? '—'}{differs && <b style={{ color: '#FFB3B3' }}> ≠</b>}</span>
          </div>
        )
      })}
    </div>
  )
}

// Every check on the line, with its reason. Information only never raises a flag.
function Signals({ line }: { line: Line }) {
  const icon = { ok: ['✓', 'var(--color-success-bg)', 'var(--color-success-fg)'], info: ['i', '#f3f4f6', 'var(--color-secondary)'], warn: ['!', 'var(--color-warn-bg)', 'var(--color-warn-fg)'], bad: ['✕', 'var(--color-danger-bg)', 'var(--color-danger-fg)'] } as const
  const items: { level: keyof typeof icon; message: string }[] = [
    ...line.policyFlags.map(f => ({ level: (f.verdict === 'red' ? 'bad' : 'warn') as keyof typeof icon, message: f.message })),
    ...(line.risk?.signals ?? []).map(s => ({ level: s.level, message: s.message })),
    ...line.checks.filter(c => c.ok).map(c => ({ level: 'ok' as const, message: c.message })),
  ]
  const level = line.risk?.level ?? 'ok'
  return (
    <section aria-label="Checks on this receipt" style={s.signals}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14, fontWeight: 700 }}>Checks on {line.merchant ?? 'this receipt'}</span>
        <Chip bg={icon[level][1]} fg={icon[level][2]}>{level === 'bad' ? 'Likely duplicate or altered' : level === 'warn' ? 'Look closer' : 'Nothing unusual'}</Chip>
      </div>
      {items.length === 0 && <div style={{ fontSize: 13, color: 'var(--color-secondary)' }}>No checks recorded.</div>}
      {items.map((it, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '22px minmax(0,1fr)', gap: 8, fontSize: 13, lineHeight: 1.45 }}>
          <span aria-hidden="true" style={{ width: 20, height: 20, borderRadius: 999, display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 800, background: icon[it.level][1], color: icon[it.level][2] }}>{icon[it.level][0]}</span>
          <span style={{ color: 'var(--color-body)' }}>{it.message}</span>
        </div>
      ))}
      <div style={{ fontSize: 12, color: 'var(--color-secondary)', borderTop: '1px solid var(--color-line)', paddingTop: 8 }}>
        Signals, not a verdict: nothing is rejected automatically. No check can prove a receipt is genuine, so ask for the original when in doubt.
      </div>
    </section>
  )
}

function Steps({ steps }: { steps: Detail['steps'] }) {
  if (!steps.length) return null
  return (
    <section aria-label="Approval steps" style={s.signals}>
      <span style={{ fontSize: 14, fontWeight: 700 }}>Decisions</span>
      {steps.map((st, i) => (
        <div key={i} style={{ fontSize: 13, color: 'var(--color-body)' }}>
          Step {st.tier}: {st.approverName ?? 'Approver'}{st.isMe ? ' (you)' : ''} · {st.status}{st.at ? ` · ${dayLabel(st.at)}` : ''}{st.note ? ` · “${st.note}”` : ''}
        </div>
      ))}
    </section>
  )
}

const tick = (on: boolean, kind: 'ok' | 'no') => ({
  width: 38, height: 38, borderRadius: 10, font: 'inherit', fontSize: 15, fontWeight: 800, cursor: 'pointer',
  border: `1.5px solid ${on ? (kind === 'ok' ? '#16A34A' : '#DC2626') : 'var(--color-line-strong)'}`,
  background: on ? (kind === 'ok' ? '#16A34A' : '#DC2626') : '#fff', color: on ? '#fff' : 'var(--color-secondary)',
})

const btn = { display: 'inline-flex', alignItems: 'center', height: 42, padding: '0 16px', borderRadius: 8, font: 'inherit', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' } as const

const s = {
  back: { fontSize: 13, color: 'var(--color-secondary)', textDecoration: 'none' },
  band: { background: '#000835', color: '#fff', borderRadius: 16, padding: '16px 20px', display: 'grid', gridTemplateColumns: 'minmax(0,2fr) repeat(3, minmax(0,1fr))', gap: 0, alignItems: 'center' },
  bandStat: { padding: '0 16px', borderLeft: '1px dashed rgba(255,255,255,0.28)' },
  bandLabel: { fontSize: 10.5, fontWeight: 700, letterSpacing: 1.2, color: '#9AA6D6' },
  bandValue: { fontSize: 22, fontWeight: 800, fontVariantNumeric: 'tabular-nums' as const },
  columns: { display: 'flex', flexWrap: 'wrap' as const, gap: 16, alignItems: 'flex-start' },
  lineCard: { background: '#fff', border: '1.5px solid var(--color-line)', borderRadius: 12, padding: '12px 14px' },
  lineBtn: { flex: 1, minWidth: 0, textAlign: 'left' as const, background: 'none', border: 0, padding: 0, font: 'inherit', cursor: 'pointer', fontSize: 14 },
  quick: { height: 28, padding: '0 10px', border: '1px solid var(--color-line-strong)', borderRadius: 999, background: '#fff', font: 'inherit', fontSize: 12, cursor: 'pointer' },
  reason: { marginTop: 8, padding: '6px 10px', borderRadius: 8, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 12.5 },
  viewer: { flex: '1 1 380px', minWidth: 0, position: 'sticky' as const, top: 16, background: '#0B1440', color: '#fff', borderRadius: 16, padding: 14, display: 'flex', flexDirection: 'column' as const, gap: 10 },
  darkLink: { height: 30, padding: '0 10px', display: 'inline-flex', alignItems: 'center', border: '1px solid rgba(255,255,255,0.22)', borderRadius: 8, color: '#fff', fontSize: 12, fontWeight: 600, textDecoration: 'none' },
  badge: { fontSize: 12, fontWeight: 600, padding: '8px 10px', borderRadius: 10 },
  billBox: { background: 'radial-gradient(circle at 50% 30%, #1A2563 0%, #0B1440 75%)', borderRadius: 12, padding: 12, display: 'flex', justifyContent: 'center' },
  compare: { borderRadius: 12, background: 'rgba(255,255,255,0.05)', overflow: 'hidden', fontSize: 12.5 },
  cmpRow: { display: 'grid', gridTemplateColumns: '0.8fr 1fr 1fr', gap: 8, padding: '7px 10px', borderTop: '1px solid rgba(255,255,255,0.08)' },
  signals: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 14, padding: '14px 16px', display: 'flex', flexDirection: 'column' as const, gap: 10 },
  decision: { position: 'sticky' as const, bottom: 0, background: '#fff', border: '1px solid var(--color-line)', borderRadius: 14, padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' as const, boxShadow: '0 -8px 24px -18px rgba(0,8,53,0.35)' },
  input: { height: 40, padding: '0 12px', border: '1px solid var(--color-line-strong)', borderRadius: 8, font: 'inherit', fontSize: 13.5, background: '#fff', minWidth: 0 },
  primaryBtn: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  dangerBtn: { ...btn, border: '1px solid var(--color-danger-line)', background: '#fff', color: 'var(--color-danger-fg)' },
  off: { opacity: 0.45, cursor: 'not-allowed' },
  appeal: { padding: '10px 12px', borderRadius: 10, background: '#f5f7ff', border: '1px solid #C9D4FF', fontSize: 13, display: 'flex', flexDirection: 'column' as const, gap: 6 },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
}
