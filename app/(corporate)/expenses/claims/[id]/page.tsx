'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'
import { SkeletonRecord } from '@/app/components/Skeleton'
import { Chip, CLAIM_STATUS, PAYMENT_LABEL, dayLabel, rupees, type ClaimRow, type ExpenseRow } from '@/app/components/expenses/shared'
import TripPanel, { type TripSummaryView } from '@/app/components/expenses/TripPanel'

// ── /expenses/claims/[id] ────────────────────────────────────────────────────
// One of the employee's claims: where it stands (submitted, decided, paid
// back), each line with its outcome and, for a rejected line, finance's reason.
// While nobody has decided, the claim can be withdrawn: its expenses go back
// to Not submitted to be fixed and claimed again.
// ─────────────────────────────────────────────────────────────────────────────

interface Detail {
  claim: ClaimRow & { purpose: string | null; reimbursementMode: string | null }
  lines: ExpenseRow[]
  // The trip the claim is for, with its flights and whole cost; null when none.
  trip: TripSummaryView | null
}

const LINE: Record<ExpenseRow['lineStatus'], { label: string; bg: string; fg: string }> = {
  draft: { label: 'Not submitted', bg: '#f3f4f6', fg: 'var(--color-secondary)' },
  pending: { label: 'Waiting', bg: 'var(--color-info-bg)', fg: 'var(--color-info-fg)' },
  approved: { label: 'Approved', bg: 'var(--color-success-bg)', fg: 'var(--color-success-fg)' },
  rejected: { label: 'Rejected', bg: 'var(--color-danger-bg)', fg: 'var(--color-danger-fg)' },
}

const MODE: Record<string, string> = { bank_transfer: 'bank transfer', payroll: 'payroll', cash: 'cash', other: 'other' }

export default function ClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const router = useRouter()
  const confirm = useConfirm()
  const [data, setData] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    fetch(`/api/expenses/claims/${id}`)
      .then(async r => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'Could not load the claim.')
        setData(d)
      })
      .catch(e => setError(e.message))
  }, [id])
  useEffect(() => { load() }, [load])

  async function withdraw() {
    if (!data) return
    const ok = await confirm({
      title: 'Withdraw this claim?',
      message: 'Its expenses go back to Not submitted, so you can fix them and claim again. Finance stops seeing it.',
      details: [{ label: 'Claim', value: data.claim.claimNo }, { label: 'Amount', value: rupees(data.claim.totalClaimed) }],
      confirmLabel: 'Withdraw', tone: 'danger',
    })
    if (!ok) return
    const r = await fetch(`/api/expenses/claims/${id}/withdraw`, { method: 'POST' })
    if (r.ok) router.push('/expenses')
    else setError((await r.json()).error ?? 'The claim could not be withdrawn.')
  }

  if (error && !data) {
    return (
      <main className="page-frame medium">
        <Link href="/expenses?tab=claims" style={s.back}>← Claims</Link>
        <div role="alert" style={{ ...s.alert, marginTop: 12 }}>{error}</div>
      </main>
    )
  }
  if (!data) return <main className="page-frame medium"><SkeletonRecord /></main>

  const c = data.claim
  const st = CLAIM_STATUS[c.status]
  const steps: { label: string; when: string | null; done: boolean }[] = [
    { label: 'Submitted', when: c.submittedAt, done: true },
    { label: c.status === 'rejected' ? 'Rejected' : c.status === 'partly_approved' ? 'Partly approved' : 'Approved', when: c.decidedAt, done: !!c.decidedAt },
    { label: 'Paid back', when: c.reimbursedAt, done: c.status === 'reimbursed' },
  ]

  return (
    <main className="page-frame medium" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <Link href="/expenses?tab=claims" style={s.back}>← Claims</Link>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap', marginTop: 6 }}>
          <div>
            <h1 style={s.h1}>{c.title}</h1>
            <div style={{ fontSize: 13, color: 'var(--color-secondary)', marginTop: 4 }}>{c.claimNo}{c.purpose ? ` · ${c.purpose}` : ''}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <Chip bg={st.bg} fg={st.fg}>{st.label}</Chip>
            <div style={{ fontSize: 22, fontWeight: 700, marginTop: 6, color: 'var(--color-ink)' }}>{rupees(c.totalApproved ?? c.totalClaimed)}</div>
            {c.totalApproved !== null && c.totalApproved !== c.totalClaimed && (
              <div style={{ fontSize: 12.5, color: 'var(--color-secondary)' }}>approved of {rupees(c.totalClaimed)} claimed</div>
            )}
          </div>
        </div>
      </div>

      {c.status !== 'withdrawn' && (
        <ol aria-label="Progress" style={s.steps}>
          {steps.map((step, i) => (
            <li key={step.label} style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 140 }}>
              <span aria-hidden="true" style={{ ...s.dot, ...(step.done ? s.dotDone : {}) }}>{step.done ? '✓' : i + 1}</span>
              <span>
                <span style={{ display: 'block', fontWeight: 600, fontSize: 13.5, color: step.done ? 'var(--color-ink)' : 'var(--color-secondary)' }}>{step.label}</span>
                <span style={{ display: 'block', fontSize: 12, color: 'var(--color-secondary)' }}>{step.when ? dayLabel(step.when) : 'Not yet'}</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      {c.status === 'reimbursed' && (
        <div style={s.paid}>
          Paid back on {dayLabel(c.reimbursedAt)}{c.reimbursementMode ? ` by ${MODE[c.reimbursementMode] ?? c.reimbursementMode}` : ''}
          {c.reimbursementRef ? ` · reference ${c.reimbursementRef}` : ''}.
        </div>
      )}

      {data.trip && <TripPanel trip={data.trip} href={`/trips/${data.trip.id}`} />}

      <div style={s.table}>
        {data.lines.map(l => {
          const ls = LINE[l.lineStatus]
          return (
            <div key={l.id} style={s.line}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 600, color: 'var(--color-ink)' }}>{l.merchant ?? 'No merchant'}</span>
                  <Chip bg={ls.bg} fg={ls.fg}>{ls.label}</Chip>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 2 }}>
                  {dayLabel(l.expenseDate)} · {PAYMENT_LABEL[l.paymentMode] ?? l.paymentMode}
                  {l.receiptId ? <> · <a href={`/api/expenses/receipts/${l.receiptId}`} target="_blank" rel="noreferrer" style={{ color: 'var(--color-rail)' }}>receipt</a></> : ' · no receipt'}
                </div>
                {l.alcohol?.summary && <div style={{ fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 4 }}>Alcohol: {l.alcohol.summary}</div>}
                {l.alcohol?.lines.some(x => x.answer === 'not_alcohol') && (
                  <div style={{ fontSize: 12.5, color: 'var(--color-secondary)', marginTop: 4 }}>
                    Your appeal ({l.alcohol.lines.filter(x => x.answer === 'not_alcohol').map(x => x.name).join(', ')} isn’t alcohol):{' '}
                    {l.alcohol.appeal === 'accepted' ? 'accepted.' : l.alcohol.appeal === 'declined' ? 'turned down.' : 'waiting for a decision.'}
                  </div>
                )}
                {l.rejectReason && <div style={s.reason}>Finance: “{l.rejectReason}”</div>}
              </div>
              <span style={{ textAlign: 'right' }}>
                <span style={{ display: 'block', fontWeight: 600, fontVariantNumeric: 'tabular-nums', textDecoration: l.lineStatus === 'rejected' || l.approvedAmount !== null ? 'line-through' : 'none' }}>{rupees(l.amount)}</span>
                {l.approvedAmount !== null && <span style={{ display: 'block', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{rupees(l.approvedAmount)}</span>}
              </span>
            </div>
          )
        })}
      </div>

      {error && <div role="alert" style={s.alert}>{error}</div>}
      {c.status === 'submitted' && data.lines.every(l => l.lineStatus === 'pending') && (
        <div><button type="button" style={s.ghostBtn} onClick={withdraw}>Withdraw claim</button></div>
      )}
      {(c.status === 'rejected' || c.status === 'partly_approved') && (
        <div style={{ fontSize: 13, color: 'var(--color-secondary)' }}>
          A rejected expense can be added again with what finance asked for, and claimed in a new claim.
        </div>
      )}
    </main>
  )
}

const s = {
  back: { fontSize: 13, color: 'var(--color-secondary)', textDecoration: 'none' },
  h1: { margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: -0.4, color: 'var(--color-ink)' },
  steps: { listStyle: 'none', margin: 0, padding: '14px 16px', display: 'flex', gap: 12, flexWrap: 'wrap' as const, background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12 },
  dot: { width: 26, height: 26, borderRadius: 999, display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700, background: '#f3f4f6', color: 'var(--color-secondary)', flex: 'none' },
  dotDone: { background: 'var(--color-rail)', color: '#fff' },
  paid: { padding: '12px 14px', borderRadius: 10, background: 'var(--color-success-bg)', color: 'var(--color-success-fg)', fontSize: 13.5 },
  table: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 12, overflow: 'hidden' },
  line: { display: 'flex', gap: 12, alignItems: 'flex-start', padding: '14px 18px', borderBottom: '1px solid #f3f4f6', fontSize: 13.5 },
  reason: { marginTop: 6, padding: '6px 10px', borderRadius: 8, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 12.5 },
  ghostBtn: { display: 'inline-flex', alignItems: 'center', height: 40, padding: '0 16px', borderRadius: 8, border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)', font: 'inherit', fontSize: 13.5, fontWeight: 600, cursor: 'pointer' },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
}
