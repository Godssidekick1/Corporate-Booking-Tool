'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import AddClientForm from './AddClientForm'
import { canAccess } from '@/app/lib/permissions/canAccess'
import Pagination from '@/app/components/Pagination'

interface Employee {
  full_name: string
  email: string
  role: string
  tmc_id: string
}

export default function TmcDashboardPage() {
  const [employee, setEmployee] = useState<Employee | null>(null)
  const [permissions, setPermissions] = useState<string[]>([])
  const [showInviteForm, setShowInviteForm] = useState(false)
  const [formSuccess, setFormSuccess] = useState('')

  useEffect(() => {
    fetch('/api/me').then(r => r.json()).then(meData => {
      if (meData.ok) {
        setEmployee(meData.employee)
        setPermissions(meData.permissions ?? [])
      }
    })
  }, [])

  // manage_clients, the permission the create endpoint checks. This read
  // manage_users, so a counsellor with only that saw the form and got a 403.
  const canCreateClient = canAccess(employee?.role, permissions, 'manage_clients')

  const firstName = employee?.full_name?.split(' ')[0] ?? '…'

  return (
    <>
      {/* Main */}
      <div className="page-frame" style={s.mainInner}>
        <div style={s.topBar}>
          <div>
            <h1 style={s.heading}>Welcome, {firstName}</h1>
            <p style={s.sub}>Manage your corporate clients from here.</p>
          </div>
          {canCreateClient && (
            <button onClick={() => { setShowInviteForm(true); setFormSuccess('') }} style={s.primaryBtn}>
              + Add client
            </button>
          )}
        </div>

        {formSuccess && <div style={s.successBanner}>✓ {formSuccess}</div>}

        {showInviteForm && canCreateClient && (
          <AddClientForm
            onCreated={message => { setFormSuccess(message); setShowInviteForm(false) }}
            onCancel={() => setShowInviteForm(false)}
          />
        )}

        {/* The client list itself lives in the nav and on /tmc/clients. What
            belongs here is how the portfolio is performing, which a list of
            names never answered. */}
        <DashboardStats />
      </div>
    </>
  )
}

// ── DashboardStats ───────────────────────────────────────────────────────────
// Booking activity across the portfolio. Loads independently of the rest of the
// dashboard so a slow aggregate never holds up the create-client form.
// ─────────────────────────────────────────────────────────────────────────────

interface ClientStat {
  clientId: string
  name: string
  employees: number
  bookings: number
  recentBookings: number
  spend: number
  lastBookingAt: string | null
}

interface Totals {
  clients: number
  activeClients: number
  employees: number
  bookings: number
  recentBookings: number
  spend: number
  maxBookings: number
  minBookings: number
  avgBookings: number
  // Across every client, not just the page shown.
  dormant?: number
  busiest?: { name: string; bookings: number } | null
  quietest?: { name: string; bookings: number } | null
}

function DashboardStats() {
  const [totals, setTotals] = useState<Totals | null>(null)
  const [clients, setClients] = useState<ClientStat[]>([])
  const [trend, setTrend] = useState<{ weekStart: string; bookings: number }[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // The client table is paged on the server, busiest first.
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)

  useEffect(() => {
    let cancelled = false

    fetch(`/api/tmc/stats?page=${page}`)
      .then(r => r.json())
      .then(d => {
        if (cancelled) return
        if (!d.ok) { setError(d.error || 'Could not load statistics.'); return }
        setTotals(d.totals); setClients(d.clients); setTrend(d.trend)
        setPageSize(d.pageSize ?? 10)
      })
      .catch(() => { if (!cancelled) setError('Could not load statistics.') })
      .finally(() => { if (!cancelled) setLoading(false) })

    return () => { cancelled = true }
  }, [page])

  if (loading) {
    return (
      <div style={st.loadingWrap}>
        <div style={st.spinner} />
        <p style={st.muted}>Crunching booking activity…</p>
      </div>
    )
  }

  if (error) return <div style={st.errorBanner}>⚠ {error}</div>
  if (!totals) return null

  const peak = Math.max(1, ...trend.map(t => t.bookings))
  // From the server's totals: this page holds only ten clients.
  const busiest = totals.busiest ?? null
  const quietest = totals.quietest ?? null
  const dormant = totals.dormant ?? 0

  return (
    <>
      <div style={st.tiles}>
        <Tile label="Clients" value={totals.clients} sub={`${totals.activeClients} have booked`} />
        <Tile label="Travellers" value={totals.employees} sub="across all clients" />
        <Tile label="Bookings" value={totals.bookings} sub={`${totals.recentBookings} in the last 30 days`} />
        <Tile
          label="Booking spend"
          value={`₹${Math.round(totals.spend).toLocaleString('en-IN')}`}
          sub="all time"
        />
      </div>

      <div style={st.tiles}>
        <Tile label="Busiest client" value={totals.maxBookings} sub={busiest?.name ?? '—'} />
        <Tile
          label="Average per active client"
          value={totals.avgBookings}
          sub="clients with no bookings excluded"
        />
        <Tile
          label="Quietest active client"
          value={quietest?.bookings ?? 0}
          sub={quietest?.name ?? '—'}
        />
        <Tile
          label="Yet to book"
          value={dormant}
          sub={dormant > 0 ? 'worth a nudge: see who →' : 'everyone has booked · see who has gone quiet →'}
          warn={dormant > 0}
          href="/tmc/dashboard/yet-to-book"
        />
      </div>

      <div style={st.section}>
        <h2 style={st.sectionTitle}>Bookings over the last 8 weeks</h2>
        {/* Deliberately a plain bar row rather than a chart library — it is one
            series of eight numbers, and a dependency would outweigh it. */}
        <div style={st.chart}>
          {trend.map(week => (
            <div key={week.weekStart} style={st.barCol} title={`${week.bookings} bookings`}>
              <div style={st.barTrack}>
                <div style={{ ...st.bar, height: `${(week.bookings / peak) * 100}%` }} />
              </div>
              <span style={st.barValue}>{week.bookings}</span>
              <span style={st.barLabel}>
                {new Date(week.weekStart).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div style={st.section}>
        <h2 style={st.sectionTitle}>By client</h2>
        {clients.length === 0 ? (
          <p style={st.muted}>No clients yet.</p>
        ) : (
          <div style={st.tableWrap}>
            <table style={st.table}>
              <thead>
                <tr>
                  {['Client', 'Travellers', 'Bookings', 'Last 30d', 'Spend', 'Last booking'].map(h => (
                    <th key={h} style={st.th}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {clients.map(c => (
                  <tr
                    key={c.clientId}
                    onClick={() => { window.location.href = `/tmc/clients/${c.clientId}` }}
                    style={st.tr}
                  >
                    <td style={{ ...st.td, fontWeight: 500, color: '#111827' }}>{c.name}</td>
                    <td style={st.td}>{c.employees}</td>
                    <td style={st.td}>
                      <div style={st.barCell}>
                        <span style={st.barCellValue}>{c.bookings}</span>
                        <div style={st.miniTrack}>
                          <div style={{
                            ...st.miniBar,
                            width: `${totals.maxBookings ? (c.bookings / totals.maxBookings) * 100 : 0}%`,
                          }} />
                        </div>
                      </div>
                    </td>
                    <td style={st.td}>{c.recentBookings}</td>
                    <td style={st.td}>₹{Math.round(c.spend).toLocaleString('en-IN')}</td>
                    <td style={{ ...st.td, color: '#9CA3AF', fontSize: 12 }}>
                      {c.lastBookingAt
                        ? new Date(c.lastBookingAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
                        : 'Never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination page={page} pageSize={pageSize} total={totals.clients} onPageChange={setPage} noun="clients" />
      </div>
    </>
  )
}

function Tile({ label, value, sub, warn, href }: {
  label: string
  value: string | number
  sub?: string
  warn?: boolean
  href?: string
}) {
  const body = (
    <div style={{ ...st.tile, border: `1px solid ${warn ? '#FDE68A' : '#E5E7EB'}`, ...(href ? { cursor: 'pointer', height: '100%' } : {}) }}>
      <span style={st.tileLabel}>{label}</span>
      <span style={{ ...st.tileValue, color: warn ? '#92400E' : '#0A0A14' }}>{value}</span>
      {sub && <span style={st.tileSub}>{sub}</span>}
    </div>
  )
  return href ? <Link href={href} style={{ textDecoration: 'none' }}>{body}</Link> : body
}

const st: Record<string, React.CSSProperties> = {
  tiles: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 14 },
  tile: { background: '#fff', border: '1px solid', borderRadius: 10, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 3 },
  tileLabel: { fontSize: 11, fontWeight: 600, color: '#6B7280', textTransform: 'uppercase', letterSpacing: '0.5px' },
  tileValue: { fontSize: 24, fontWeight: 700, letterSpacing: '-0.5px' },
  tileSub: { fontSize: 11, color: '#9CA3AF' },

  section: { background: '#fff', border: '1px solid #E5E7EB', borderRadius: 12, padding: 20, marginTop: 16 },
  sectionTitle: { fontSize: 14, fontWeight: 600, color: '#111827', margin: '0 0 16px' },

  chart: { display: 'flex', gap: 10, alignItems: 'flex-end', height: 150 },
  barCol: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, height: '100%' },
  barTrack: { flex: 1, width: '100%', display: 'flex', alignItems: 'flex-end', background: '#F9FAFB', borderRadius: 5, overflow: 'hidden' },
  bar: { width: '100%', background: '#000835', borderRadius: '5px 5px 0 0', minHeight: 2, transition: 'height 0.25s' },
  barValue: { fontSize: 11, fontWeight: 700, color: '#374151' },
  barLabel: { fontSize: 10, color: '#9CA3AF', whiteSpace: 'nowrap' },

  tableWrap: { overflowX: 'auto' },
  table: { borderCollapse: 'collapse', width: '100%' },
  th: { padding: '9px 12px', textAlign: 'left', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', fontSize: 11, fontWeight: 600, color: '#374151', whiteSpace: 'nowrap' },
  tr: { borderBottom: '1px solid #F3F4F6', cursor: 'pointer' },
  td: { padding: '9px 12px', fontSize: 13, color: '#374151' },
  barCell: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 110 },
  barCellValue: { fontSize: 13, fontWeight: 600, color: '#111827', minWidth: 26 },
  miniTrack: { flex: 1, height: 6, background: '#F3F4F6', borderRadius: 3, overflow: 'hidden' },
  miniBar: { height: '100%', background: '#000835', borderRadius: 3 },

  loadingWrap: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: 60 },
  spinner: { width: 24, height: 24, border: '2.5px solid #E5E7EB', borderTopColor: '#000835', borderRadius: '50%', animation: 'spin 0.7s linear infinite' },
  muted: { fontSize: 12, color: '#9CA3AF', margin: 0 },
  errorBanner: { background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#DC2626' },
}

// ── Styles ────────────────────────────────────────────────────────────────────

const s: Record<string, React.CSSProperties> = {
  // Padding and width: the shared .page-frame (globals.css).
  mainInner: {},
  topBar: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px' },
  heading: { fontSize: '22px', fontWeight: 700, color: '#0A0A14', margin: '0 0 4px', letterSpacing: '-0.3px' },
  sub: { fontSize: '14px', color: '#6B7280', margin: 0 },
  primaryBtn: { height: '38px', padding: '0 16px', backgroundColor: '#000835', color: '#fff', fontSize: '13px', fontWeight: 600, border: 'none', borderRadius: '8px', cursor: 'pointer' },
  successBanner: { backgroundColor: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '8px', padding: '12px 16px', fontSize: '13px', color: '#065F46', marginBottom: '20px' },
  section: { backgroundColor: '#fff', border: '1px solid #E5E7EB', borderRadius: '10px', overflow: 'hidden' },
  sectionHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid #F3F4F6' },
  sectionTitle: { fontSize: '14px', fontWeight: 600, color: '#111827', margin: 0 },
  sectionCount: { fontSize: '12px', color: '#9CA3AF' },
  table: { width: '100%', borderCollapse: 'collapse' as const },
  th: { padding: '10px 20px', textAlign: 'left' as const, fontSize: '11px', fontWeight: 600, color: '#9CA3AF', textTransform: 'uppercase' as const, letterSpacing: '0.5px', backgroundColor: '#F9FAFB', borderBottom: '1px solid #F3F4F6' },
  td: { padding: '14px 20px', fontSize: '13px', color: '#374151', borderBottom: '1px solid #F9FAFB' },
  clientName: { fontWeight: 500, color: '#111827' },
  badge: { display: 'inline-block', padding: '2px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 500 },
  emptyState: { padding: '48px 20px', textAlign: 'center' as const },
  emptyTitle: { fontSize: '14px', fontWeight: 600, color: '#374151', margin: '0 0 6px' },
  emptyDesc: { fontSize: '13px', color: '#9CA3AF', margin: 0 },
}