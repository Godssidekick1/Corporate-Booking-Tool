'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Pagination from '@/app/components/Pagination'

// ── Yet to book ──────────────────────────────────────────────────────────────
// Opened from the dashboard's "Yet to book" tile: the clients worth a nudge,
// and an Email button that opens the TMC user's own mail program (a mailto
// link) addressed to the client's admins, with a short message to edit. Sent
// from their own mailbox, so replies come back to them and their Sent folder
// is the record; the app sends nothing.
//   Never booked  no booking at all, the longest-waiting first
//   Gone quiet    booked before, nothing in the last 60 days
// ─────────────────────────────────────────────────────────────────────────────

type Tab = 'never' | 'quiet'

interface Item {
  clientId: string
  name: string
  onboardedAt: string
  travellers: number
  bookings: number
  lastBookingAt: string | null
  lastSignInAt: string | null
  admins: { name: string; email: string }[]
}

interface Data {
  counts: Record<Tab, number>
  quietDays: number
  items: Item[]
  total: number
  pageSize: number
}

const DAY = 24 * 60 * 60 * 1000
const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
function ago(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY)
  if (days < 1) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 60) return `${days} days ago`
  return `${Math.round(days / 30)} months ago`
}

function emailLink(item: Item, tab: Tab, sender: string): string {
  const signIn = `${window.location.origin}/login`
  const lines = tab === 'never'
    ? item.travellers === 0
      ? ['Hello,', '',
         'Your company account on our corporate booking tool is ready, but no travellers have been added yet. Adding them is the first step: after that, your team can book trips within your travel policy and approvals.', '',
         `You can sign in at ${signIn}. If you'd like help setting things up, just reply to this email.`]
      : ['Hello,', '',
         `Your company account on our corporate booking tool is ready, with ${item.travellers} ${item.travellers === 1 ? 'traveller' : 'travellers'} set up, but no trips have been booked through it yet.`, '',
         `You can sign in at ${signIn}. If anything is holding you back (policies, approvals or anything else), just reply to this email and we'll help.`]
    : ['Hello,', '',
       `We noticed your team hasn't booked through our corporate booking tool since ${item.lastBookingAt ? date(item.lastBookingAt) : 'a while'}. If plans have changed, or there's something we could do better, we'd like to hear.`, '',
       `You can sign in at ${signIn}.`]
  const body = [...lines, '', 'Regards,', sender].join('\n')
  const subject = tab === 'never' ? 'Getting started with your travel bookings' : 'Checking in on your travel bookings'
  return `mailto:${item.admins.map(a => a.email).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

export default function YetToBookPage() {
  const [tab, setTab] = useState<Tab>('never')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sender, setSender] = useState('')

  useEffect(() => {
    fetch('/api/me').then(r => r.json()).then(d => { if (d.ok) setSender(d.employee?.full_name ?? '') }).catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/tmc/stats/yet-to-book?tab=${tab}&page=${page}`)
      .then(r => r.json())
      .then(d => {
        if (cancelled) return
        if (!d.ok) { setError(d.error || 'Could not load the list.'); return }
        setError(''); setData(d)
      })
      .catch(() => { if (!cancelled) setError('Could not load the list.') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [tab, page])

  const choose = (t: Tab) => { if (t !== tab) { setLoading(true); setTab(t); setPage(1) } }
  const quietDays = data?.quietDays ?? 60

  return (
    <main className="page-frame">
      <Link href="/tmc/dashboard" style={s.back}>← Dashboard</Link>
      <h1 style={s.heading}>Yet to book</h1>
      <p style={s.sub}>
        Clients worth a nudge. <strong>Email</strong> opens your own mail program, addressed to the client&apos;s admins with a short
        message you can edit; nothing is sent until you send it.
      </p>

      <div style={s.tabs}>
        {([['never', 'Never booked'], ['quiet', 'Gone quiet']] as const).map(([t, label]) => (
          <button key={t} onClick={() => choose(t)} style={{ ...s.tab, ...(tab === t ? s.tabOn : {}) }}>
            {label}{data ? ` · ${data.counts[t]}` : ''}
          </button>
        ))}
      </div>
      <p style={s.hint}>
        {tab === 'never'
          ? 'No booking at all yet, the longest-waiting first.'
          : `Booked before, but nothing in the last ${quietDays} days, the longest-quiet first.`}
      </p>

      {error && <div style={s.error}>⚠ {error}</div>}

      <div style={s.card}>
        {loading && !data ? (
          <p style={s.muted}>Loading…</p>
        ) : !data || data.items.length === 0 ? (
          <p style={s.muted}>{tab === 'never' ? 'Every client has booked at least once.' : `Every client that has booked has done so in the last ${quietDays} days.`}</p>
        ) : (
          <div style={{ overflowX: 'auto', opacity: loading ? 0.5 : 1 }}>
            <table style={s.table}>
              <thead>
                <tr>
                  {['Client', 'Onboarded', 'Travellers', tab === 'never' ? 'Last sign-in' : 'Last booking', 'Admins', ''].map(h => (
                    <th key={h} style={s.th}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map(item => (
                  <tr key={item.clientId}>
                    <td style={s.td}>
                      <Link href={`/tmc/clients/${item.clientId}`} style={s.client}>{item.name}</Link>
                      {tab === 'quiet' && <div style={s.small}>{item.bookings} {item.bookings === 1 ? 'booking' : 'bookings'} in all</div>}
                    </td>
                    <td style={s.td}>{ago(item.onboardedAt)}<div style={s.small}>{date(item.onboardedAt)}</div></td>
                    <td style={s.td}>{item.travellers === 0 ? <span style={s.warn}>None added</span> : item.travellers}</td>
                    <td style={s.td}>
                      {tab === 'never'
                        ? item.lastSignInAt ? ago(item.lastSignInAt) : <span style={s.warn}>Nobody has signed in</span>
                        : item.lastBookingAt ? <>{ago(item.lastBookingAt)}<div style={s.small}>{date(item.lastBookingAt)}</div></> : '—'}
                    </td>
                    <td style={s.td}>
                      {item.admins.length === 0
                        ? <span style={s.warn}>No admin</span>
                        : item.admins.map(a => <div key={a.email}>{a.name}<div style={s.small}>{a.email}</div></div>)}
                    </td>
                    <td style={{ ...s.td, textAlign: 'right' }}>
                      {item.admins.length > 0
                        ? <a href={emailLink(item, tab, sender)} style={s.email}>Email</a>
                        : <Link href={`/tmc/clients/${item.clientId}`} style={s.small}>Add an admin</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pagination page={page} pageSize={data.pageSize} total={data.total} onPageChange={p => { setLoading(true); setPage(p) }} busy={loading} noun="clients" />}
      </div>
    </main>
  )
}

const s: Record<string, React.CSSProperties> = {
  back: { fontSize: 13, color: '#6B7280', textDecoration: 'none' },
  heading: { fontSize: 22, fontWeight: 700, color: '#0A0A14', margin: '8px 0 4px' },
  sub: { fontSize: 13, color: '#6B7280', margin: '0 0 16px', maxWidth: 720 },
  tabs: { display: 'flex', gap: 8 },
  tab: { padding: '7px 14px', borderRadius: 999, border: '1px solid #E5E7EB', background: '#fff', fontSize: 13, color: '#374151', cursor: 'pointer' },
  tabOn: { background: '#111827', border: '1px solid #111827', color: '#fff' },
  hint: { fontSize: 12, color: '#9CA3AF', margin: '8px 0 12px' },
  error: { background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', borderRadius: 8, padding: '10px 14px', fontSize: 13, marginBottom: 12 },
  card: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 12, padding: 20 },
  muted: { fontSize: 13, color: '#6B7280', margin: 0 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
  th: { textAlign: 'left', fontSize: 11, fontWeight: 600, color: '#6B7280', textTransform: 'uppercase', letterSpacing: '0.5px', padding: '0 12px 10px', borderBottom: '1px solid #E5E7EB' },
  td: { padding: '12px', borderBottom: '1px solid #F3F4F6', verticalAlign: 'top', color: '#374151' },
  client: { fontWeight: 600, color: '#111827', textDecoration: 'none' },
  small: { fontSize: 11, color: '#9CA3AF' },
  warn: { color: '#92400E', fontSize: 12 },
  email: { display: 'inline-block', padding: '6px 14px', borderRadius: 8, background: '#111827', color: '#fff', fontSize: 12, fontWeight: 600, textDecoration: 'none' },
}
