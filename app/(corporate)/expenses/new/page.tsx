'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import DateInput from '@/app/components/date/DateInput'
import { useConfirm } from '@/app/components/confirm/ConfirmProvider'
import { SkeletonForm } from '@/app/components/Skeleton'
import { CategoryIcon, PAYMENT_LABEL, rupees, type AlcoholView, type Category, type ExpenseRow } from '@/app/components/expenses/shared'
import ReceiptPreview from '@/app/components/expenses/ReceiptPreview'
import { suggestCategory } from '@/app/lib/expenses/categories'
import { fillable, type ReceiptLine, type ReceiptReading } from '@/app/lib/expenses/receiptParser'
import { ALCOHOL_RULE_TEXT, alcoholExcluded, exclusion, exclusionText, findAlcohol, type AlcoholRule } from '@/app/lib/expenses/alcohol'
import type { QualityReport } from '@/app/lib/expenses/receiptQuality'

// ── /expenses/new (and ?id= to edit) ─────────────────────────────────────────
// Add an expense. On a computer the receipt is UPLOADED (JPG, PNG or PDF),
// not photographed (user, 2026-11-27), so the four photo guidelines are shown
// before the upload, and measured after it (app/lib/expenses/receiptQuality).
// The receipt is read on this computer (app/lib/expenses/readReceipt): only
// fields the reader is sure of are filled, each marked, and the employee
// checks them. The file is uploaded at the same time; the server re-reads its
// bytes and re-checks everything on save.
//
// Alcohol (app/lib/expenses/alcohol.ts): when the employee's band policy
// doesn't pay it back for this category, the lines found are shown with the
// reason; those it is sure of come out of the amount (with their VAT and
// share of service charge), those it isn't sure of are asked about. Saying a
// line isn't alcohol keeps it in, with a note for finance, who decide.
// ─────────────────────────────────────────────────────────────────────────────

interface Overview {
  rules: { receiptRequiredAbove: number; maxAgeDays: number; today: string; alcohol: AlcoholRule }
  categories: Category[]
  trips: { id: string; name: string }[]
  costCentres: { id: string; code: string; name: string }[]
  drafts: ExpenseRow[]
}

type FieldKey = 'merchant' | 'date' | 'amount' | 'gstin' | 'invoiceNo' | 'taxable' | 'cgst' | 'sgst' | 'igst' | 'category' | 'currency'

// The form fields each read field fills: cleared when that reading's receipt
// is replaced or removed.
const READ_INTO: Record<FieldKey, (keyof Form)[]> = {
  merchant: ['merchant'], date: ['date'], amount: ['amount'], gstin: ['gstin'], invoiceNo: ['invoiceNo'], taxable: ['taxable'],
  cgst: ['cgst'], sgst: ['sgst'], igst: ['igst'], category: ['categoryCode'], currency: ['originalCurrency', 'originalAmount'],
}

interface Form {
  categoryCode: string
  merchant: string
  date: string
  amount: string
  paymentMode: string
  description: string
  tripId: string
  costCentreId: string
  billable: boolean
  gstin: string
  invoiceNo: string
  taxable: string
  cgst: string
  sgst: string
  igst: string
  noReceiptReason: string
  originalCurrency: string
  originalAmount: string
}

const EMPTY: Form = {
  categoryCode: '', merchant: '', date: '', amount: '', paymentMode: 'personal_card', description: '', tripId: '', costCentreId: '',
  billable: false, gstin: '', invoiceNo: '', taxable: '', cgst: '', sgst: '', igst: '', noReceiptReason: '', originalCurrency: '', originalAmount: '',
}

const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n))
const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')))

// The employee's answer for one alcohol line: null not answered yet.
type Answer = { alcohol: boolean | null; note: string }

interface ReceiptState {
  previewUrl: string | null
  contentType: string
  receiptId: string | null
  uploading: boolean
  reading: boolean
  step: string
  quality: QualityReport | null
  result: ReceiptReading | null
  error: string | null
  // The bill's lines as read, for the alcohol check here and on the server.
  bill: { lines: ReceiptLine[]; source: 'pdf' | 'ocr' } | null
}

export default function AddExpensePage() {
  const router = useRouter()
  const confirm = useConfirm()
  const [data, setData] = useState<Overview | null>(null)
  const [editing, setEditing] = useState<ExpenseRow | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [form, setForm] = useState<Form>(EMPTY)
  const [readKeys, setReadKeys] = useState<Set<FieldKey>>(new Set())
  const [suggested, setSuggested] = useState<string | null>(null)
  const [receipt, setReceipt] = useState<ReceiptState | null>(null)
  const [noReceipt, setNoReceipt] = useState(false)
  const [showGst, setShowGst] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [answers, setAnswers] = useState<Record<number, Answer>>({})
  // The bill's total as read (paise), when sure of it: the amount follows it,
  // less the alcohol, until the employee types their own.
  const [readTotal, setReadTotal] = useState<number | null>(null)
  // Reading a receipt takes seconds, and the employee may pick a category or
  // type meanwhile: the reading is applied against the form as it is THEN.
  const formRef = useRef(form)
  useEffect(() => { formRef.current = form }, [form])

  // ── Alcohol on the bill ────────────────────────────────────────────────────
  const bill = receipt?.bill ?? null
  const finding = useMemo(() => (bill ? findAlcohol(bill.lines, bill.source) : null), [bill])
  const alcoholRuleNow: AlcoholRule = data?.rules.alcohol ?? 'allowed'
  const alcoholApplies = alcoholExcluded(alcoholRuleNow, form.categoryCode)
  // From this reading; or, editing without reading again, as the server found them.
  const stored = !finding && editing?.alcohol && receipt?.receiptId === editing.receiptId ? editing.alcohol : null
  const alcoholLines: AlcoholLineView[] = finding
    ? finding.lines.map(l => ({ line: l.line, name: l.name, amount: l.amount / 100, tier: l.tier, why: l.why, unnamed: !!l.unnamed }))
    : stored?.lines ?? []
  const isOut = (l: { line: number; tier: string }) => answers[l.line]?.alcohol === true || (l.tier === 'certain' && answers[l.line]?.alcohol !== false)
  const taken = finding ? exclusion(finding, new Set(finding.lines.filter(isOut).map(l => l.line))) : null
  const leftOut = alcoholApplies && taken ? taken.excluded : 0
  // The amount follows the bill's total less the alcohol, until the employee
  // types over it.
  const amountFollows = readKeys.has('amount') && readTotal !== null
  useEffect(() => {
    if (!amountFollows || readTotal === null) return
    const next = String((readTotal - leftOut) / 100)
    setForm(f => (f.amount === next ? f : { ...f, amount: next }))
  }, [amountFollows, readTotal, leftOut])

  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const id = query.get('id')
    // Opened from a trip's Expenses card: that trip is chosen already.
    const fromTrip = query.get('trip')
    fetch('/api/expenses')
      .then(async r => {
        const d = await r.json()
        if (!r.ok) throw new Error(d.error ?? 'Could not load expenses.')
        setData(d)
        if (!id && fromTrip && (d.trips as { id: string }[]).some(t => t.id === fromTrip)) setForm(f => ({ ...f, tripId: fromTrip }))
        const item = id ? (d.drafts as ExpenseRow[]).find(i => i.id === id) ?? null : null
        if (id && !item) throw new Error('That expense was not found, or it is already in a claim.')
        if (item) {
          setEditing(item)
          setForm({
            categoryCode: item.categoryCode, merchant: item.merchant ?? '', date: item.expenseDate, amount: str(item.amount),
            paymentMode: item.paymentMode, description: item.description ?? '', tripId: item.tripId ?? '', costCentreId: item.costCentreId ?? '',
            billable: item.billable, gstin: item.vendorGstin ?? '', invoiceNo: item.invoiceNo ?? '', taxable: str(item.taxableValue),
            cgst: str(item.cgst), sgst: str(item.sgst), igst: str(item.igst), noReceiptReason: item.noReceiptReason ?? '',
            originalCurrency: item.originalCurrency ?? '', originalAmount: str(item.originalAmount),
          })
          setShowGst(!!(item.vendorGstin || item.taxableValue))
          if (item.receiptId) {
            setReceipt({ previewUrl: `/api/expenses/receipts/${item.receiptId}`, contentType: '', receiptId: item.receiptId, uploading: false, reading: false, step: '', quality: null, result: null, error: null, bill: null })
            if (item.alcohol) setAnswers(Object.fromEntries(item.alcohol.lines.filter(l => l.answer).map(l => [l.line, { alcohol: l.answer === 'alcohol', note: l.note ?? '' }])))
          } else setNoReceipt(true)
        }
      })
      .catch(e => setLoadError(e.message))
  }, [])

  // Typing over a field the reader filled: it is the employee's value now.
  const set = <K extends keyof Form>(key: K, value: Form[K], field?: FieldKey) => {
    setForm(f => ({ ...f, [key]: value }))
    if (field) setReadKeys(k => { const n = new Set(k); n.delete(field); return n })
  }

  // Values the last reading filled came from a receipt that is no longer there:
  // left in place, a parking slip would keep a food bill's merchant and amount.
  // Anything the employee typed over is theirs (set() drops its key) and stays.
  function clearReading() {
    const cleared = Object.fromEntries([...readKeys].flatMap(k => READ_INTO[k]).map(key => [key, EMPTY[key]]))
    setForm(f => ({ ...f, ...cleared }))
    formRef.current = { ...formRef.current, ...cleared }
    setReadKeys(new Set())
    setSuggested(null)
    setAnswers({})
    setReadTotal(null)
  }

  async function onFile(file: File) {
    if (!data) return
    setError(null)
    setNoReceipt(false)
    clearReading()
    if (receipt?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(receipt.previewUrl)
    const previewUrl = URL.createObjectURL(file)
    setReceipt({ previewUrl, contentType: file.type, receiptId: null, uploading: true, reading: true, step: 'Reading the receipt', quality: null, result: null, error: null, bill: null })

    const { readReceipt, ReceiptFileProblem } = await import('@/app/lib/expenses/readReceipt')
    let quality: QualityReport | null = null
    try {
      const read = await readReceipt(file, { today: data.rules.today, maxAgeDays: data.rules.maxAgeDays }, step => setReceipt(r => (r ? { ...r, step } : r)))
      quality = read.quality
      applyReading(read.reading, read.lines.map(l => l.text).join('\n'))
      setReceipt(r => (r ? { ...r, reading: false, quality: read.quality, result: read.reading, bill: { lines: read.lines, source: read.source } } : r))
    } catch (e) {
      const msg = e instanceof ReceiptFileProblem ? e.message : "The receipt couldn't be read here. Type the details yourself; the file is still attached."
      setReceipt(r => (r ? { ...r, reading: false, error: msg } : r))
      if (e instanceof ReceiptFileProblem) return
    }

    const body = new FormData()
    body.append('file', file)
    if (quality) body.append('quality', JSON.stringify(quality))
    try {
      const r = await fetch('/api/expenses/receipts', { method: 'POST', body })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'The receipt could not be uploaded.')
      setReceipt(rc => (rc ? { ...rc, uploading: false, receiptId: d.receipt.id } : rc))
    } catch (e) {
      setReceipt(rc => (rc ? { ...rc, uploading: false, error: (e as Error).message } : rc))
    }
  }

  function applyReading(r: ReceiptReading, text: string) {
    const filled = new Set<FieldKey>()
    const next: Partial<Form> = {}
    const put = (field: FieldKey, key: keyof Form, value: string) => { (next as Record<string, string>)[key] = value; filled.add(field) }
    if (fillable(r.merchant)) put('merchant', 'merchant', r.merchant.value)
    if (fillable(r.date)) put('date', 'date', r.date.value)
    if (fillable(r.total) && (!r.currency || r.currency.value === 'INR')) {
      put('amount', 'amount', String(r.total.value / 100))
      setReadTotal(r.total.value)
    }
    if (r.currency && r.currency.value !== 'INR') {
      next.originalCurrency = r.currency.value
      if (r.total) next.originalAmount = String(r.total.value / 100)
      filled.add('currency')
    }
    if (fillable(r.gstin)) put('gstin', 'gstin', r.gstin.value)
    if (fillable(r.invoiceNo)) put('invoiceNo', 'invoiceNo', r.invoiceNo.value)
    if (fillable(r.taxable)) put('taxable', 'taxable', String(r.taxable.value / 100))
    if (fillable(r.cgst)) put('cgst', 'cgst', String(r.cgst.value / 100))
    if (fillable(r.sgst)) put('sgst', 'sgst', String(r.sgst.value / 100))
    if (fillable(r.igst)) put('igst', 'igst', String(r.igst.value / 100))
    // A category the employee already picked is theirs: the suggestion is
    // applied, and claimed as applied, only when the category is still empty.
    // A merchant the reader was unsure of is a guess, so it is not named as the
    // reason ("suggested from World Ifch Park").
    const merchant = fillable(r.merchant) ? r.merchant.value : null
    const guess = suggestCategory(merchant, text)
    if (guess && !formRef.current.categoryCode && data?.categories.some(c => c.code === guess.code)) {
      next.categoryCode = guess.code
      filled.add('category')
      setSuggested(merchant ?? 'the receipt')
    }
    setForm(f => ({ ...f, ...next }))
    setReadKeys(filled)
    if (filled.has('gstin') || filled.has('taxable')) setShowGst(true)
  }

  function removeReceipt() {
    if (receipt?.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(receipt.previewUrl)
    setReceipt(null)
    clearReading()
  }

  async function save(addAnother: boolean) {
    if (!data) return
    setSaving(true)
    setError(null)
    const body = {
      receiptId: receipt?.receiptId ?? null, categoryCode: form.categoryCode, merchant: form.merchant || null, expenseDate: form.date,
      amount: num(form.amount), paymentMode: form.paymentMode, description: form.description || null, tripId: form.tripId || null,
      costCentreId: form.costCentreId || null, billable: form.billable, vendorGstin: form.gstin || null, invoiceNo: form.invoiceNo || null,
      taxableValue: num(form.taxable), cgst: num(form.cgst), sgst: num(form.sgst), igst: num(form.igst),
      noReceiptReason: !receipt ? form.noReceiptReason || null : null,
      originalCurrency: form.originalCurrency || null, originalAmount: form.originalCurrency ? num(form.originalAmount) : null,
      billTime: null, stateOnBill: receipt?.result?.stateOnBill ?? null,
      read: receipt?.result ? readSnapshot(receipt.result, receipt.quality, receipt.bill) : null,
      alcoholAnswers: alcoholLines
        .filter(l => answers[l.line] && answers[l.line].alcohol !== null)
        .map(l => ({ line: l.line, alcohol: answers[l.line].alcohol, note: answers[l.line].alcohol ? null : answers[l.line].note.trim() })),
    }
    try {
      const r = await fetch(editing ? `/api/expenses/${editing.id}` : '/api/expenses', {
        method: editing ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error ?? 'The expense could not be saved.')
      if (addAnother) {
        setForm({ ...EMPTY, paymentMode: form.paymentMode, tripId: form.tripId })
        setReceipt(null)
        setReadKeys(new Set())
        setEditing(null)
        setNoReceipt(false)
        setAnswers({})
        setReadTotal(null)
        window.scrollTo({ top: 0 })
      } else router.push('/expenses')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!editing) return
    const ok = await confirm({
      title: 'Delete this expense?', tone: 'danger', confirmLabel: 'Delete',
      message: 'The expense and its receipt are removed. This cannot be undone.',
      details: [{ label: 'Merchant', value: editing.merchant ?? '—' }, { label: 'Amount', value: rupees(editing.amount) }],
    })
    if (!ok) return
    const r = await fetch(`/api/expenses/${editing.id}`, { method: 'DELETE' })
    if (r.ok) router.push('/expenses')
    else setError((await r.json()).error ?? 'The expense could not be deleted.')
  }

  if (loadError) {
    return (
      <main className="page-frame medium">
        <Link href="/expenses" style={s.back}>← Expenses</Link>
        <div role="alert" style={{ ...s.alert, marginTop: 12 }}>{loadError}</div>
      </main>
    )
  }
  if (!data) return <main className="page-frame medium"><SkeletonForm fields={6} columns={2} /></main>

  const amount = num(form.amount) ?? 0
  const needsReceipt = !receipt && amount > data.rules.receiptRequiredAbove
  const busy = !!receipt && (receipt.uploading || receipt.reading)
  // Every line it isn't sure of answered; every "not alcohol" explained.
  const alcoholAnswered = !alcoholApplies || alcoholLines.every(l => {
    const a = answers[l.line]
    if (l.tier === 'likely' && (a?.alcohol ?? null) === null) return false
    return a?.alcohol !== false || !!a.note.trim()
  })
  const canSave = !saving && !busy && !!form.categoryCode && !!form.date && amount > 0 && (!receipt || !!receipt.receiptId) && (!needsReceipt || !!form.noReceiptReason.trim()) && alcoholAnswered
  const mark = (k: FieldKey) => (readKeys.has(k) ? <span title="Read from the receipt: check it" style={s.readMark}>read</span> : null)
  const readStyle = (k: FieldKey) => (readKeys.has(k) ? s.inputRead : s.input)

  return (
    <main className="page-frame" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <Link href="/expenses" style={s.back}>← Expenses</Link>
        <h1 style={s.h1}>{editing ? 'Edit expense' : 'Add an expense'}</h1>
      </div>

      <div style={s.columns}>
        {/* ── Receipt ───────────────────────────────────────────────── */}
        <section aria-label="Receipt" style={s.receiptPanel}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>Receipt</span>
            {receipt && (
              <span style={{ display: 'flex', gap: 6 }}>
                <button type="button" style={s.darkBtn} onClick={() => fileInput.current?.click()}>Upload a different file</button>
                <button type="button" style={{ ...s.darkBtn, background: 'transparent' }} onClick={removeReceipt}>Remove</button>
              </span>
            )}
          </div>
          <input ref={fileInput} type="file" accept="application/pdf,image/jpeg,image/png" hidden
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }} />

          {!receipt && !noReceipt && (
            <>
              <div
                onDragOver={e => { e.preventDefault(); setDragOver(true) }}
                onDragLeave={() => setDragOver(false)}
                onDrop={e => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files?.[0]; if (f) onFile(f) }}
                style={{ ...s.drop, ...(dragOver ? { border: '2px dashed #fff',background: 'rgba(255,255,255,0.08)' } : {}) }}
              >
                <span aria-hidden="true" style={s.dropIcon}>
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
                </span>
                <div style={{ fontSize: 16, fontWeight: 700 }}>Drop the receipt here</div>
                <button type="button" style={s.lightBtn} onClick={() => fileInput.current?.click()}>Choose a file</button>
                <div style={{ fontSize: 11.5, color: '#9AA6D6' }}>JPG, PNG or PDF · up to 5 MB · one receipt per file</div>
              </div>
              <Guidelines />
              <button type="button" style={s.underline} onClick={() => setNoReceipt(true)}>No receipt? Add it with a reason</button>
            </>
          )}

          {!receipt && noReceipt && (
            <div style={s.noReceiptBox}>
              <div style={{ fontWeight: 700 }}>No receipt</div>
              <div style={{ fontSize: 12.5, color: '#C7CCE8' }}>
                Fine for small amounts. Above {rupees(data.rules.receiptRequiredAbove)} a reason is needed, and finance sees it.
              </div>
              <button type="button" style={s.lightBtn} onClick={() => { setNoReceipt(false); fileInput.current?.click() }}>Upload a receipt instead</button>
            </div>
          )}

          {receipt && (
            <>
              <div style={s.previewBox}>
                {receipt.previewUrl && <ReceiptPreview key={receipt.previewUrl} src={receipt.previewUrl}type={receipt.contentType || undefined} maxHeight={460} />}
              </div>
              {(receipt.reading || receipt.uploading) && <div role="status" style={s.readNote}>{receipt.reading ? `${receipt.step}…` : 'Uploading…'}</div>}
              {receipt.error && <div role="alert" style={s.badNote}>{receipt.error}</div>}
              {receipt.quality && <QualityChecks q={receipt.quality} found={receipt.result} />}
              {receipt.result && !receipt.reading && (
                <div style={s.readNote}>
                  <b style={{ color: '#fff' }}>{readKeys.size ? `${readKeys.size} field${readKeys.size === 1 ? '' : 's'} filled from the receipt, marked "read".` : 'Nothing could be read with confidence.'}</b>{' '}
                  Check each one. Anything the reader was unsure of is left blank for you.
                  {receipt.result.warnings.map(w => <div key={w.code} style={{ marginTop: 6, color: '#FFD8A8' }}>{w.message}</div>)}
                </div>
              )}
            </>
          )}
        </section>

        {/* ── Details ───────────────────────────────────────────────── */}
        <section aria-label="Details" style={s.detailsPanel}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <span style={s.sectionLabel}>Category</span>
              {readKeys.has('category') && suggested && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--color-info-fg)' }}>suggested from {suggested === 'the receipt' ? suggested : `“${suggested}”`}</span>}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} role="radiogroup" aria-label="Category">
              {data.categories.map(c => {
                const on = form.categoryCode === c.code
                return (
                  <button key={c.code} type="button" role="radio" aria-checked={on} title={c.hint}
                    onClick={() => set('categoryCode', c.code, 'category')}
                    style={{ ...s.catChip, ...(on ? s.catChipOn : {}) }}>
                    <CategoryIcon icon={c.icon} size={22} style={{ background: 'transparent', color: 'inherit' }} />{c.name}
                  </button>
                )
              })}
            </div>
          </div>

          <div style={s.grid2}>
            <label style={s.field}>
              <span style={s.label}>Merchant {mark('merchant')}</span>
              <input value={form.merchant} onChange={e => set('merchant', e.target.value, 'merchant')} maxLength={120} style={readStyle('merchant')} />
            </label>
            <div style={s.field}>
              <span style={s.label}>Date on the bill {mark('date')}</span>
              <DateInput value={form.date} onChange={v => set('date', v, 'date')} max={data.rules.today} label="Date on the bill" year="always" />
            </div>
            <label style={s.field}>
              <span style={s.label}>Amount paid {mark('amount')}</span>
              <span style={{ ...readStyle('amount'), display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: 'var(--color-secondary)', fontWeight: 600 }}>₹</span>
                <input inputMode="decimal" value={form.amount} onChange={e => set('amount', e.target.value.replace(/[^\d.,]/g, ''), 'amount')}
                  aria-label="Amount in rupees" style={{ border: 0, outline: 0, background: 'transparent', font: 'inherit', fontSize: 16, fontWeight: 700, width: '100%' }} />
              </span>
            </label>
            <label style={s.field}>
              <span style={s.label}>Paid by</span>
              <select value={form.paymentMode} onChange={e => set('paymentMode', e.target.value)} style={s.input}>
                {Object.entries(PAYMENT_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
          </div>

          {alcoholLines.length > 0 && (alcoholApplies || alcoholRuleNow !== 'allowed') && (
            <AlcoholPanel
              lines={alcoholLines} answers={answers} applies={alcoholApplies} rule={alcoholRuleNow}
              summary={taken ? (alcoholApplies && taken.excluded > 0 ? exclusionText(taken) : null) : stored?.summary ?? null}
              claimable={amountFollows && readTotal !== null ? (readTotal - leftOut) / 100 : null}
              amountTyped={!amountFollows && readTotal !== null && leftOut > 0 ? (readTotal - leftOut) / 100 : null}
              onAnswer={(line, a) => setAnswers(prev => ({ ...prev, [line]: a }))}
            />
          )}

          {form.originalCurrency && (
            <div style={s.grid2}>
              <label style={s.field}>
                <span style={s.label}>Bill currency</span>
                <input value={form.originalCurrency} onChange={e => set('originalCurrency', e.target.value.toUpperCase().slice(0, 3))} style={s.input} />
              </label>
              <label style={s.field}>
                <span style={s.label}>Amount on the bill ({form.originalCurrency})</span>
                <input inputMode="decimal" value={form.originalAmount} onChange={e => set('originalAmount', e.target.value)} style={s.input} />
              </label>
              <div style={{ gridColumn: '1 / -1', fontSize: 12.5, color: 'var(--color-secondary)' }}>
                Enter in “Amount paid” the rupees actually charged to you (from your card or bank statement).
              </div>
            </div>
          )}

          <label style={s.field}>
            <span style={s.label}>What was it for?</span>
            <input value={form.description} onChange={e => set('description', e.target.value)} maxLength={500} placeholder="e.g. Dinner with the Acme team after the review" style={s.input} />
          </label>

          {!receipt && (needsReceipt || noReceipt) && (
            <label style={s.field}>
              <span style={s.label}>Why is there no receipt?{needsReceipt ? '' : ' (optional)'}</span>
              <input value={form.noReceiptReason} onChange={e => set('noReceiptReason', e.target.value)} maxLength={300} placeholder="e.g. Auto-rickshaw, no bill given" style={s.input} />
              {needsReceipt && <span style={{ fontSize: 12, color: 'var(--color-warn-fg)' }}>A receipt is needed above {rupees(data.rules.receiptRequiredAbove)}. Without one this expense is out of policy; finance decides.</span>}
            </label>
          )}

          <div style={s.gstBox}>
            <button type="button" onClick={() => setShowGst(v => !v)} aria-expanded={showGst} style={s.gstToggle}>
              <span style={{ fontWeight: 700 }}>GST on the invoice</span>
              <span style={{ color: 'var(--color-secondary)', fontSize: 12.5 }}>{showGst ? 'Hide' : 'Add (optional)'}</span>
            </button>
            {showGst && (
              <div style={s.grid3}>
                <label style={{ ...s.field, gridColumn: 'span 2' }}>
                  <span style={s.label}>Vendor GSTIN {mark('gstin')}</span>
                  <input value={form.gstin} onChange={e => set('gstin', e.target.value.toUpperCase().replace(/\s/g, '').slice(0, 15), 'gstin')} style={{ ...readStyle('gstin'), fontFamily: 'ui-monospace, monospace' }} />
                </label>
                <label style={s.field}>
                  <span style={s.label}>Invoice no. {mark('invoiceNo')}</span>
                  <input value={form.invoiceNo} onChange={e => set('invoiceNo', e.target.value, 'invoiceNo')} maxLength={40} style={readStyle('invoiceNo')} />
                </label>
                {(['taxable', 'cgst', 'sgst', 'igst'] as const).map(k => (
                  <label key={k} style={s.field}>
                    <span style={s.label}>{k === 'taxable' ? 'Taxable value' : k.toUpperCase()} {mark(k)}</span>
                    <input inputMode="decimal" value={form[k]} onChange={e => set(k, e.target.value, k)} style={readStyle(k)} />
                  </label>
                ))}
              </div>
            )}
          </div>

          <div style={s.grid2}>
            <label style={s.field}>
              <span style={s.label}>Trip (optional)</span>
              <input list="expense-trips" value={data.trips.find(t => t.id === form.tripId)?.name ?? ''}
                onChange={e => set('tripId', data.trips.find(t => t.name === e.target.value)?.id ?? '')} placeholder="Type to find a trip" style={s.input} />
              <datalist id="expense-trips">{data.trips.map(t => <option key={t.id} value={t.name} />)}</datalist>
            </label>
            <label style={s.field}>
              <span style={s.label}>Cost centre (optional)</span>
              <select value={form.costCentreId} onChange={e => set('costCentreId', e.target.value)} style={s.input}>
                <option value="">—</option>
                {data.costCentres.map(c => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </label>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: 'var(--color-body)' }}>
            <input type="checkbox" checked={form.billable} onChange={e => set('billable', e.target.checked)} style={{ accentColor: 'var(--color-rail)' }} />
            Billable to a client
          </label>

          {error && <div role="alert" style={s.alert}>{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <span>{editing && <button type="button" style={s.dangerBtn} onClick={remove}>Delete</button>}</span>
            <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {!editing && <button type="button" style={{ ...s.ghostBtn, ...(canSave ? {} : s.off) }} disabled={!canSave} onClick={() => save(true)}>Save and add another</button>}
              <button type="button" style={{ ...s.primaryBtn, ...(canSave ? {} : s.off) }} disabled={!canSave} onClick={() => save(false)}>{saving ? 'Saving…' : 'Save expense'}</button>
            </span>
          </div>
        </section>
      </div>
    </main>
  )
}

// The four guidelines, before a scan or photo is uploaded (user, 2026-11-27).
function Guidelines() {
  return (
    <div style={s.guide}>
      <div style={{ fontSize: 12.5, fontWeight: 700 }}>Before you upload a scan or a photo</div>
      <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: '#DCE1F5', lineHeight: 1.4 }}>
        <li><b style={{ color: '#fff' }}>All four edges in view</b>, with a little space round the paper</li>
        <li><b style={{ color: '#fff' }}>Top to bottom</b>: the shop’s name, the items and the total</li>
        <li><b style={{ color: '#fff' }}>Sharp and well lit</b>: no blur, glare or shadow on the text</li>
        <li><b style={{ color: '#fff' }}>Flat and upright</b>: no folds or fingers over the figures</li>
      </ol>
      <div style={{ fontSize: 12, color: '#A9B4DA', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 9 }}>
        Got the bill as a PDF from the vendor or an app (Uber, Swiggy, an airline)? Upload that PDF: it reads exactly.
      </div>
    </div>
  )
}

// The guidelines, measured on what was uploaded.
function QualityChecks({ q, found }: { q: QualityReport; found: ReceiptReading | null }) {
  const checks: [boolean | null, string][] = [
    [q.cutOff === null ? null : q.cutOff.length === 0, q.cutOff?.length ? `Runs off at the ${q.cutOff.join(' and ')}` : 'All four edges found'],
    [q.sharp, q.sharp ? 'Sharp enough to read' : 'Blurred'],
    [!q.tooDark && !q.glare, q.tooDark ? 'Too dark' : q.glare ? 'Glare on the text' : 'Well lit'],
    [found ? !!found.total : null, found?.total ? 'Total found' : 'Total not found'],
  ]
  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
        {checks.filter(([ok]) => ok !== null).map(([ok, label]) => (
          <span key={label} style={{ ...s.check, ...(ok ? {} : s.checkBad) }}>{ok ? '✓' : '!'} {label}</span>
        ))}
      </div>
      {q.problems.length > 0 && (
        <div style={s.badNote}>
          {q.problems.map(p => <div key={p}>{p}</div>)}
          <div style={{ marginTop: 6 }}>You can still save it; finance will see the receipt is incomplete. Uploading a clearer copy is better.</div>
        </div>
      )}
    </>
  )
}

// What is kept of the reading: the values and how sure the reader was, and
// the bill's lines (each with OCR's confidence), which the server reads again
// for alcohol. The lines are the bill's own text; the image is stored anyway.
function readSnapshot(r: ReceiptReading, quality: QualityReport | null, bill: ReceiptState['bill']) {
  const f = (x: { value: unknown; confidence: number } | null) => (x ? { value: x.value, confidence: Math.round(x.confidence * 100) / 100 } : null)
  return {
    kind: r.kind, merchant: f(r.merchant), date: f(r.date), total: f(r.total), currency: f(r.currency), gstin: f(r.gstin),
    invoiceNo: f(r.invoiceNo), taxable: f(r.taxable), cgst: f(r.cgst), sgst: f(r.sgst), igst: f(r.igst),
    warnings: r.warnings.map(w => w.code), checks: r.checks.map(c => ({ code: c.code, ok: c.ok })),
    quality: quality ? { cutOff: quality.cutOff, sharp: quality.sharp, tooDark: quality.tooDark, glare: quality.glare, lowResolution: quality.lowResolution } : null,
    source: bill?.source ?? null,
    lines: bill ? bill.lines.slice(0, 150).map(l => ({ text: l.text.slice(0, 120), ...(l.confidence === undefined ? {} : { confidence: Math.round(l.confidence) }) })) : null,
  }
}

type AlcoholLineView = Pick<AlcoholView['lines'][number], 'line' | 'name' | 'amount' | 'tier' | 'why' | 'unnamed'>

// The alcohol found on the bill: what came out and why, and the question for
// each line it isn't sure of. "This isn't alcohol" keeps a line in, with a
// note for finance.
function AlcoholPanel({ lines, answers, applies, rule, summary, claimable, amountTyped, onAnswer }: {
  lines: AlcoholLineView[]
  answers: Record<number, Answer>
  applies: boolean
  rule: AlcoholRule
  summary: string | null
  claimable: number | null
  amountTyped: number | null
  onAnswer: (line: number, a: Answer) => void
}) {
  if (!applies) {
    const total = lines.reduce((t, l) => t + l.amount, 0)
    return (
      <div style={s.alcoholBox}>
        <div style={{ fontWeight: 700 }}>Alcohol on this bill: {rupees(total)}</div>
        <div style={{ fontSize: 12.5, color: 'var(--color-secondary)' }}>
          {ALCOHOL_RULE_TEXT[rule]} {rule === 'entertainment_only' ? 'It stays in, as this is client entertainment.' : ''}
        </div>
      </div>
    )
  }
  return (
    <section aria-label="Alcohol on this bill" style={s.alcoholBox}>
      <div>
        <div style={{ fontWeight: 700 }}>Alcohol on this bill</div>
        <div style={{ fontSize: 12.5, color: 'var(--color-secondary)' }}>
          {ALCOHOL_RULE_TEXT[rule]} It comes out of what you claim, with its tax and its share of the service charge.
        </div>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {lines.map(l => {
          const a = answers[l.line] ?? { alcohol: null, note: '' }
          const out = a.alcohol === true || (l.tier === 'certain' && a.alcohol !== false)
          const asking = l.tier === 'likely' && a.alcohol === null
          return (
            <li key={l.line} style={{ ...s.alcoholLine, ...(out ? s.alcoholOut : a.alcohol === false ? s.alcoholKept : {}) }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontWeight: 600, textDecoration: out ? 'line-through' : 'none' }}>{l.name}</span>
                <span style={{ fontWeight: 700, textDecoration: out ? 'line-through' : 'none', whiteSpace: 'nowrap' }}>{rupees(l.amount)}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--color-secondary)' }}>
                {out ? 'Left out: ' : asking ? 'Looks like alcohol: ' : a.alcohol === false ? 'Kept in; your approver decides. Found because ' : 'Because '}
                {l.why.join('; ')}.
              </div>
              {asking && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Is it alcohol?</span>
                  <button type="button" style={s.smallBtn} onClick={() => onAnswer(l.line, { alcohol: true, note: '' })}>Yes, leave it out</button>
                  <button type="button" style={s.smallBtn} onClick={() => onAnswer(l.line, { alcohol: false, note: '' })}>No</button>
                </div>
              )}
              {!asking && a.alcohol !== false && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" style={s.linkBtn} onClick={() => onAnswer(l.line, { alcohol: false, note: '' })}>This isn’t alcohol</button>
                  {l.tier === 'likely' && <button type="button" style={s.linkBtn} onClick={() => onAnswer(l.line, { alcohol: null, note: '' })}>Change answer</button>}
                </div>
              )}
              {a.alcohol === false && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ ...s.field, gap: 4 }}>
                    <span style={s.label}>What was it? Your approver reads this.</span>
                    <input value={a.note} maxLength={300} onChange={e => onAnswer(l.line, { alcohol: false, note: e.target.value })}
                      placeholder="e.g. Fresh lime soda, the bill abbreviates it" style={s.input} />
                  </label>
                  <button type="button" style={{ ...s.linkBtn, alignSelf: 'flex-start' }} onClick={() => onAnswer(l.line, { alcohol: null, note: '' })}>
                    {l.tier === 'certain' ? 'Leave it out after all' : 'Change answer'}
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {summary && <div style={{ fontSize: 13, fontWeight: 600 }}>{summary}</div>}
      {claimable !== null && <div style={{ fontSize: 13 }}>Amount to claim: <b>{rupees(claimable)}</b>, filled in above.</div>}
      {amountTyped !== null && <div style={{ fontSize: 12.5, color: 'var(--color-warn-fg)' }}>You typed your own amount. Without the alcohol, this bill comes to {rupees(amountTyped)}.</div>}
    </section>
  )
}

const btn = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: 42, padding: '0 18px', borderRadius: 8, font: 'inherit', fontSize: 14, fontWeight: 600, cursor: 'pointer' } as const

const s = {
  back: { fontSize: 13, color: 'var(--color-secondary)', textDecoration: 'none' },
  h1: { margin: '6px 0 0', fontSize: 22, fontWeight: 700, letterSpacing: -0.4, color: 'var(--color-ink)' },
  columns: { display: 'flex', flexWrap: 'wrap' as const, gap: 18, alignItems: 'flex-start' },
  receiptPanel: { flex: '1 1 340px', minWidth: 0, background: '#0B1440', color: '#fff', borderRadius: 16, padding: 16, display: 'flex', flexDirection: 'column' as const, gap: 12 },
  detailsPanel: { flex: '1.4 1 440px', minWidth: 0, background: '#fff', border: '1px solid var(--color-line)', borderRadius: 16, padding: '20px 22px', display: 'flex', flexDirection: 'column' as const, gap: 18 },
  drop: { border: '2px dashed rgba(160,180,255,0.45)', background: 'rgba(255,255,255,0.04)', borderRadius: 14, padding: '28px 20px 22px', display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: 10, textAlign: 'center' as const },
  dropIcon: { width: 52, height: 52, borderRadius: 16, background: 'rgba(61,107,255,0.25)', display: 'grid', placeItems: 'center' },
  guide: { borderRadius: 12, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.12)', padding: '14px 16px', display: 'flex', flexDirection: 'column' as const, gap: 10 },
  noReceiptBox: { borderRadius: 12, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.12)', padding: 16, display: 'flex', flexDirection: 'column' as const, gap: 10, alignItems: 'flex-start' },
  previewBox: { background: 'radial-gradient(circle at 50% 40%, #1A2563 0%, #0B1440 70%)', borderRadius: 12, padding: 14, display: 'flex', justifyContent: 'center' },
  readNote: { padding: '10px 12px', borderRadius: 10, background: 'rgba(61,107,255,0.16)', fontSize: 12.5, color: '#DCE4FF', lineHeight: 1.45 },
  badNote: { padding: '10px 12px', borderRadius: 10, background: 'rgba(255,107,107,0.16)', fontSize: 12.5, color: '#FFD0D0', lineHeight: 1.45 },
  check: { display: 'flex', alignItems: 'center', gap: 7, minHeight: 32, padding: '0 10px', borderRadius: 9, background: 'rgba(124,240,194,0.12)', color: '#9FF5D2', fontSize: 12, fontWeight: 600 },
  checkBad: { background: 'rgba(255,196,107,0.14)', color: '#FFD8A8' },
  lightBtn: { ...btn, height: 40, border: 0, background: '#fff', color: '#000835', fontWeight: 700 },
  darkBtn: { height: 32, padding: '0 12px', border: '1px solid rgba(255,255,255,0.22)', borderRadius: 8, background: 'rgba(255,255,255,0.06)', color: '#fff', font: 'inherit', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  underline: { alignSelf: 'center', background: 'none', border: 0, padding: 0, font: 'inherit', fontSize: 12.5, color: '#A9BDFF', textDecoration: 'underline', cursor: 'pointer' },
  sectionLabel: { fontSize: 12, fontWeight: 700, color: 'var(--color-body)', letterSpacing: 0.3, textTransform: 'uppercase' as const },
  catChip: { display: 'inline-flex', alignItems: 'center', gap: 4, height: 34, padding: '0 12px 0 6px', borderRadius: 999, font: 'inherit', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-body)' },
  catChipOn: { border: '1px solid var(--color-rail)',background: 'var(--color-rail)', color: '#fff' },
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 },
  grid3: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12, marginTop: 14 },
  field: { display: 'flex', flexDirection: 'column' as const, gap: 6, minWidth: 0 },
  label: { fontSize: 12, fontWeight: 600, color: 'var(--color-body)', display: 'flex', alignItems: 'center', gap: 6 },
  input: { height: 42, padding: '0 12px', border: '1px solid var(--color-line-strong)', borderRadius: 8, font: 'inherit', fontSize: 14, background: '#fff', minWidth: 0 },
  inputRead: { height: 42, padding: '0 12px', border: '1px solid #C9D4FF', borderRadius: 8, font: 'inherit', fontSize: 14, background: '#F5F7FF', minWidth: 0 },
  readMark: { fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999, background: 'var(--color-info-bg)', color: 'var(--color-info-fg)', textTransform: 'uppercase' as const, letterSpacing: 0.4 },
  gstBox: { border: '1px solid var(--color-line)', borderRadius: 12, padding: '12px 14px', background: '#fbfcff' },
  gstToggle: { width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'none', border: 0, padding: 0, font: 'inherit', fontSize: 13.5, cursor: 'pointer', color: 'var(--color-ink)' },
  primaryBtn: { ...btn, border: 0, background: 'var(--color-rail)', color: '#fff' },
  ghostBtn: { ...btn, border: '1px solid var(--color-line-strong)', background: '#fff', color: 'var(--color-ink)' },
  dangerBtn: { ...btn, border: '1px solid var(--color-danger-line)', background: '#fff', color: 'var(--color-danger-fg)' },
  alert: { padding: '10px 12px', borderRadius: 10, background: 'var(--color-danger-bg)', color: 'var(--color-danger-fg)', fontSize: 13 },
  off: { opacity: 0.45, cursor: 'not-allowed' },
  alcoholBox: { border: '1px solid var(--color-line)', borderRadius: 12, padding: '12px 14px', background: '#fffaf3', display: 'flex', flexDirection: 'column' as const, gap: 10 },
  alcoholLine: { border: '1px solid var(--color-line)', borderRadius: 10, padding: '10px 12px', background: '#fff', display: 'flex', flexDirection: 'column' as const, gap: 6 },
  alcoholOut: { background: '#fdf2f2', borderColor: 'var(--color-danger-line)' },
  alcoholKept: { background: '#f5f7ff', borderColor: '#C9D4FF' },
  smallBtn: { height: 30, padding: '0 12px', border: '1px solid var(--color-line-strong)', borderRadius: 7, background: '#fff', font: 'inherit', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  linkBtn: { background: 'none', border: 0, padding: 0, font: 'inherit', fontSize: 12.5, color: 'var(--color-rail)', textDecoration: 'underline', cursor: 'pointer' },
}
