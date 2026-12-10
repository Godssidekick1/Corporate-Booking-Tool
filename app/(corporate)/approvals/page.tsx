'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Pagination from '@/app/components/Pagination'
import { formatTime, formatDayLabel } from '@/app/lib/book/types'
import { FlightRow, type TripCardTrip, type TripCardFlight } from '@/app/components/trips/TripCard'
import { money } from '@/app/lib/trips/status'
import { VERDICT_META } from '@/app/lib/policy/verdictLabels'
import FlightDetails from '@/app/components/book/FlightDetails'
import type { ChoiceContext, CheaperOption } from '@/app/lib/policy/lowestLogicalFare'
import { bulkRefusal } from '@/app/lib/approval-engine/bulkDecision'
import { localIst } from '@/app/lib/approval-engine/queueFilter'

// ── /approvals ────────────────────────────────────────────────────────────
// A manager/finance/admin's approval queue: bookings currently waiting on
// THEIR decision (pending), plus a 30-day history of what they've already
// decided. Approve/reject calls PATCH /api/approvals/[approvalId], which
// re-verifies server-side that the caller is really the assigned approver —
// this page's own auth is just for showing the right person's queue, not
// the real enforcement.
//
// Finding and clearing many (user, 2026-12-09: a manager had 216 waiting and
// could not find the one person): search by name, email, PNR, city or trip;
// sort by waiting time or departure; filter chips with counts; and a checkbox
// per request to approve the routine ones, or reject several with one note,
// at once (POST /api/approvals/bulk; what bulk won't do:
// app/lib/approval-engine/bulkDecision.ts). All of it is done on the server,
// across every page.
// ─────────────────────────────────────────────────────────────────────────────

interface ApprovalItem {
  approvalId: string
  // A booking's air approval, or a trip's sign-off (the whole trip, once it
  // is ready: its flights were each approved, if they needed it, when booked).
  kind: 'booking' | 'trip'
  bookingId: string | null
  tripId: string | null
  trip: (TripCardTrip & {
    bookings: { id: string; status: string; pnr: string | null; totalCost: number | null; itinerary: TripCardFlight['itinerary'] }[]
  }) | null
  tier: number
  status: string
  reason: string | null
  decisionNote: string | null
  verdict: string | null
  createdAt: string
  actionedAt: string | null
  escalatedFromName?: string | null
  // The first departure (local time) and whether it has gone.
  departs?: string | null
  departed?: boolean
  booking: {
    bookingType: string
    totalCost: number
    itinerary: {
      origin?: { code: string; city: string; dateTime: string }
      destination?: { code: string; city: string; dateTime: string }
      airline?: { code: string; name: string }
    } | null
    policyVerdict: string | null
    status: string
    // Booked on the traveller's behalf (travel desk or a colleague).
    bookedByName?: string | null
    forGuest?: boolean
    // What the fare was chosen from, when the search was kept.
    choice?: ChoiceContext
    // The price approval was asked at, when a refresh has moved it since.
    requestedTotal?: number
  } | null
  traveler: {
    fullName: string
    email: string
    department: string | null
  } | null
}


// The refresh route's answer (app/api/approvals/[approvalId]/refresh-fare).
interface RefreshAnswer {
  ok: boolean
  error?: string
  outcome?: 'continue' | 'fare_gone' | 'flight_gone'
  change?: 'up' | 'down' | 'same'
  previousTotal?: number
  newTotal?: number
  message?: string
}

// Ready-written notes for the common cases (user, 2026-11-17). Clicking one
// fills the note box; the approver can change it before deciding.
const READY_NOTES: { label: string; text: string }[] = [
  { label: 'Fare rose out of policy', text: 'The fare has gone up and is now outside the travel policy. Please search again and choose a fare within policy, or ask again with a reason.' },
  { label: 'No longer sold', text: 'This fare is no longer sold. Please search again and choose another flight.' },
  { label: 'Choose a cheaper fare', text: 'Please choose a cheaper fare on the same day.' },
  { label: 'Approved at current fare', text: 'Approved at the current fare.' },
]

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  approved: { label: 'Approved', color: '#166534', bg: '#F0FDF4' },
  rejected: { label: 'Rejected', color: '#991B1B', bg: '#FEF2F2' },
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

// A pending approval sitting this long risks running into the stale-key
// recovery path on Book (or just leaving a traveler stuck) — flagged as
// urgent so it doesn't get buried under newer, less time-critical requests.
const URGENT_HOURS = 10

function hoursPending(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 3_600_000
}

export default function ApprovalsPage() {
  const router = useRouter()
  const [pending, setPending] = useState<ApprovalItem[]>([])
  const [history, setHistory] = useState<ApprovalItem[]>([])
  const [tab, setTab] = useState<'pending' | 'history'>('pending')
  // Each tab pages on its own; totals and the urgent count come from the
  // server, since a page holds only ten.
  const [pendingPage, setPendingPage] = useState(1)
  const [historyPage, setHistoryPage] = useState(1)
  const [pendingTotal, setPendingTotal] = useState(0)
  const [historyTotal, setHistoryTotal] = useState(0)
  const [urgentTotal, setUrgentTotal] = useState(0)
  const [pageSize, setPageSize] = useState(10)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actingOn, setActingOn] = useState<string | null>(null)
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({})
  // The last refresh's answer per card.
  const [refreshed, setRefreshed] = useState<Record<string, RefreshAnswer>>({})
  // Which cards show the flight in full.
  const [detailsOpen, setDetailsOpen] = useState<Record<string, boolean>>({})
  // Search, filters and sort, sent to the server; the search waits for a
  // pause in typing.
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<QueueFilterKey>('all')
  const [sort, setSort] = useState<QueueSort>('waiting')
  const [facets, setFacets] = useState<Facets | null>(null)
  // Selected for a bulk decision, by approval id.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkNote, setBulkNote] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkResult, setBulkResult] = useState<string | null>(null)
  useEffect(() => {
    // A new search starts from the first page, with nothing selected.
    const t = setTimeout(() => { setQuery(search.trim()); setPendingPage(1); setSelected(new Set()) }, 350)
    return () => clearTimeout(t)
  }, [search])
  // So does a new filter or sort.
  function changeFilter(f: QueueFilterKey) { setFilter(f); setPendingPage(1); setSelected(new Set()) }
  function changeSort(v: QueueSort) { setSort(v); setPendingPage(1); setSelected(new Set()) }

  // "Suggest this" on a cheaper option, per card: the text it added to the
  // note. The card says so beside the note box until the text is sent or
  // edited away (user, 2026-12-09: a silent fill went unnoticed).
  const [suggested, setSuggested] = useState<Record<string, string>>({})
  function suggestFare(approvalId: string, text: string) {
    addReadyNote(approvalId, text)
    setSuggested(prev => ({ ...prev, [approvalId]: text }))
    // Bring the note box into view, ready to edit, once it holds the text.
    requestAnimationFrame(() => {
      const box = document.getElementById(`approval-note-${approvalId}`) as HTMLTextAreaElement | null
      if (!box) return
      box.scrollIntoView({ behavior: 'smooth', block: 'center' })
      box.focus({ preventScroll: true })
    })
  }

  // A ready note fills the box, or is added to what is already there; the
  // text stays editable before Approve or Reject.
  function addReadyNote(approvalId: string, text: string) {
    setNoteDraft(prev => {
      const current = (prev[approvalId] ?? '').trim()
      if (current.includes(text)) return prev
      return { ...prev, [approvalId]: current ? `${current} ${text}` : text }
    })
  }

  // Once the approver has decided on at least one item this visit, this
  // page's pending list is no longer a safe place to land on via browser
  // back — it may show an item as still-pending when it's actually been
  // decided (approved/rejected), or an approve button that would now hit
  // the 409 "already actioned" guard server-side. Rather than let back
  // reopen that stale state, redirect forward to /dashboard instead.
  const hasDecidedRef = useRef(false)

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads the page numbers and filters it depends on
  }, [pendingPage, historyPage, query, filter, sort])

  useEffect(() => {
    function handlePopState() {
      if (hasDecidedRef.current) {
        router.replace('/dashboard')
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [router])

  // Only the latest load's answer is shown: a slower, older one (a quiet
  // reload still in flight when the filter changes) is dropped.
  const loadSeq = useRef(0)

  // A quiet load (after a fare refresh or a decision) keeps the list on
  // screen and the scroll where it is; the cards update in place. Only a new
  // page, search, filter or sort shows the spinner.
  async function load(opts: { quiet?: boolean } = {}) {
    const seq = ++loadSeq.current
    if (!opts.quiet) setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ sort })
      if (query) params.set('q', query)
      const f = FILTERS.find(x => x.key === filter)
      if (f?.param) params.set(f.param[0], f.param[1])
      const res = await fetch(`/api/approvals?pendingPage=${pendingPage}&historyPage=${historyPage}&${params}`)
      const data = await res.json()
      if (seq !== loadSeq.current) return
      if (!data.ok) {
        setError(data.error || 'Could not load approvals.')
        return
      }
      setPending(data.pending)
      setHistory(data.history)
      setPendingTotal(data.pendingTotal ?? data.pending.length)
      setHistoryTotal(data.historyTotal ?? data.history.length)
      setUrgentTotal(data.urgentCount ?? 0)
      setPageSize(data.pageSize ?? 10)
      setFacets(data.facets ?? null)
    } catch {
      if (seq === loadSeq.current) setError('Something went wrong loading approvals.')
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }

  async function handleRefreshFare(approvalId: string) {
    setRefreshingId(approvalId)
    setError('')
    try {
      const res = await fetch(`/api/approvals/${approvalId}/refresh-fare`, { method: 'POST' })
      const data = await res.json() as RefreshAnswer
      if (!data.ok) {
        setError(data.error || 'Could not refresh the fare for this booking.')
        return
      }
      // What this check found, said on the card. A refresh never takes the
      // booking away: the approver decides on the new price (user, 2026-11-18).
      setRefreshed(prev => ({ ...prev, [approvalId]: data }))
      // The refreshed price/verdict is now saved server-side — reload the
      // queue, quietly, so this card shows the new numbers rather than
      // patching fields in locally and risking drift from what's stored.
      await load({ quiet: true })
    } catch {
      setError('Something went wrong refreshing the fare. Please try again.')
    } finally {
      setRefreshingId(null)
    }
  }

  async function handleDecision(approvalId: string, decision: 'approve' | 'reject') {
    setActingOn(approvalId)
    setError('')
    try {
      const res = await fetch(`/api/approvals/${approvalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: noteDraft[approvalId]?.trim() || undefined }),
      })
      const data = await res.json()
      if (!data.ok) {
        setError(data.error || 'Could not record your decision.')
        return
      }
      hasDecidedRef.current = true

      // Reload rather than patch state locally — a decision can create a
      // NEW pending row for the next tier (a different approver, so it
      // won't show here), or flip the booking to approved/misconfigured;
      // simplest to just re-fetch the queue fresh, quietly: the approver
      // stays where they were in the list.
      setSuggested(prev => { const n = { ...prev }; delete n[approvalId]; return n })
      await load({ quiet: true })
    } catch {
      setError('Something went wrong recording your decision. Please try again.')
    } finally {
      setActingOn(null)
    }
  }

  // Several at once: each is decided as one click would, and the answer says
  // what happened to each (some may have been decided elsewhere meanwhile).
  async function handleBulk(decision: 'approve' | 'reject', ids: string[]) {
    if (ids.length === 0) return
    setBulkBusy(true)
    setError('')
    setBulkResult(null)
    try {
      const res = await fetch('/api/approvals/bulk', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalIds: ids, decision, note: bulkNote.trim() || undefined }),
      })
      const data = await res.json()
      if (!data.ok) { setError(data.error || 'Could not record your decisions.'); return }
      hasDecidedRef.current = true
      const verb = decision === 'approve' ? 'Approved' : 'Rejected'
      const skipped = (data.results as { ok: boolean; error?: string }[]).filter(r => !r.ok)
      setBulkResult(`${verb} ${data.done} of ${ids.length}.${skipped.length ? ` Not decided: ${skipped.length} (${[...new Set(skipped.map(r => r.error))].join(' ')})` : ''}`)
      setSelected(new Set())
      setBulkNote('')
      await load({ quiet: true })
    } catch {
      setError('Something went wrong recording your decisions. Please try again.')
    } finally {
      setBulkBusy(false)
    }
  }

  const list = tab === 'pending' ? pending : history
  const urgentCount = urgentTotal
  const now = localIst(Date.now())
  const chosen = pending.filter(i => selected.has(i.approvalId))
  const approvable = chosen.filter(i => !bulkRefusal('approve', { verdict: i.verdict, departs: i.departs ?? null }, now))
  const allOnPage = pending.length > 0 && pending.every(i => selected.has(i.approvalId))

  return (
    <div className="page-frame medium" style={s.page}>
      <div style={s.header}>
        <div style={s.headerRow}>
          <div>
            <h1 style={s.heading}>Approvals</h1>
            <p style={s.sub}>Bookings waiting on your sign-off, and what you’ve decided in the last 30 days.</p>
          </div>
          <button
            type="button"
            onClick={() => router.replace('/dashboard')}
            style={s.backBtn}
          >
            ← Back to dashboard
          </button>
        </div>
        {urgentCount > 0 && (
          <div style={s.urgentBanner}>
            <span style={s.urgentBannerIcon}>⏱</span>
            {urgentCount === 1
              ? '1 request has been waiting more than 10 hours.'
              : `${urgentCount} requests have been waiting more than 10 hours.`}
          </div>
        )}
      </div>

      <div style={s.tabs}>
        <button type="button" onClick={() => setTab('pending')} style={{ ...s.tab, ...(tab === 'pending' ? s.tabActive : {}) }}>
          Pending {pendingTotal > 0 && <span style={s.tabBadge}>{pendingTotal}</span>}
        </button>
        <button type="button" onClick={() => setTab('history')} style={{ ...s.tab, ...(tab === 'history' ? s.tabActive : {}) }}>
          History
        </button>
      </div>

      {tab === 'pending' && (
        <div style={s.toolbar}>
          <div style={s.searchRow}>
            <input
              type="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search by name, email, PNR, city or trip" aria-label="Search approvals" style={s.search}
            />
            <select value={sort} onChange={e => changeSort(e.target.value as QueueSort)} aria-label="Sort" style={s.sortSelect}>
              <option value="waiting">Waiting longest first</option>
              <option value="newest">Newest requests first</option>
              <option value="departing">Departing soonest first</option>
            </select>
          </div>
          <div style={s.chips} role="group" aria-label="Filter">
            {FILTERS.map(f => {
              const n = facets ? facets[f.count] : null
              if (f.key !== 'all' && n === 0 && filter !== f.key) return null
              return (
                <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => changeFilter(f.key)}
                  style={{ ...s.chip, ...(filter === f.key ? s.chipOn : {}), ...(f.key === 'departed' && filter !== f.key ? s.chipMuted : {}) }}>
                  {f.label}{n !== null ? <span style={s.chipCount}>{n}</span> : null}
                </button>
              )
            })}
          </div>
          {pending.length > 0 && (
            <label style={s.selectAll}>
              <input type="checkbox" checked={allOnPage}
                onChange={e => setSelected(prev => { const n = new Set(prev); for (const i of pending) { if (e.target.checked) n.add(i.approvalId); else n.delete(i.approvalId) } return n })} />
              Select all on this page
            </label>
          )}
        </div>
      )}

      {bulkResult && <div style={s.bulkResult}>{bulkResult}</div>}
      {error && <div style={s.errorBanner}><span style={s.bannerIcon}>⚠</span> {error}</div>}

      {loading ? (
        <div style={s.loadingRow}><div style={s.spinner} /></div>
      ) : list.length === 0 ? (
        <div style={s.emptyState}>
          {tab === 'pending'
            ? (query || filter !== 'all' ? 'Nothing waiting matches this search or filter.' : 'Nothing waiting on you right now.')
            : 'No decisions in the last 30 days.'}
        </div>
      ) : (
        <div style={s.list}>
          {list.map(item => {
            const verdictMeta = item.verdict ? VERDICT_META[item.verdict] : null
            const statusMeta = item.status !== 'pending' ? STATUS_META[item.status] : null
            const itinerary = item.booking?.itinerary
            const isUrgent = tab === 'pending' && hoursPending(item.createdAt) >= URGENT_HOURS

            return (
              <div key={item.approvalId} style={{ ...s.card, ...(isUrgent && !item.departed ? s.cardUrgent : {}), ...(selected.has(item.approvalId) ? s.cardSelected : {}) }}>
                <div style={s.cardTop}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', minWidth: 0 }}>
                  {tab === 'pending' && (
                    <input type="checkbox" checked={selected.has(item.approvalId)} style={s.cardCheck}
                      aria-label={`Select ${item.traveler?.fullName ?? 'this request'}`}
                      onChange={e => setSelected(prev => { const n = new Set(prev); if (e.target.checked) n.add(item.approvalId); else n.delete(item.approvalId); return n })} />
                  )}
                  <div>
                    {item.kind === 'trip' && <div style={s.kindLabel}>Trip sign-off</div>}
                    {item.booking?.forGuest && <div style={s.kindLabel}>Guest booking</div>}
                    <div style={s.travelerName}>{item.traveler?.fullName ?? 'Unknown traveler'}</div>
                    <div style={s.travelerSub}>
                      {item.traveler?.department ?? '—'} · Tier {item.tier}
                      {item.booking?.bookedByName ? ` · Requested by ${item.booking.bookedByName}` : ''}
                      {item.escalatedFromName ? ` · Passed on from ${item.escalatedFromName}` : ''}
                      {' · '}{tab === 'pending' ? timeAgo(item.createdAt) : `decided ${item.actionedAt ? timeAgo(item.actionedAt) : ''}`}
                    </div>
                  </div>
                  </div>
                  <div style={s.badges}>
                    {tab === 'pending' && item.departed && (
                      <span style={{ ...s.badge, color: '#4B5563', background: '#F3F4F6' }}>Flight has left</span>
                    )}
                    {isUrgent && !item.departed && (
                      <span style={s.urgentBadge}>⏱ Urgent</span>
                    )}
                    {verdictMeta && (
                      <span style={{ ...s.badge, color: verdictMeta.color, background: verdictMeta.bg }}>{verdictMeta.label}</span>
                    )}
                    {statusMeta && (
                      <span style={{ ...s.badge, color: statusMeta.color, background: statusMeta.bg }}>{statusMeta.label}</span>
                    )}
                  </div>
                </div>

                {item.kind === 'trip' && item.trip && <TripSignOffSummary trip={item.trip} />}

                {item.kind === 'booking' && (
                  <div style={s.body}>
                    <div style={s.bodyMain}>
                      {itinerary?.origin && itinerary?.destination && (
                        <div style={s.routeRow}>
                          <div>
                            <div style={s.routeCodes}>
                              <span style={s.routeCode}>{itinerary.origin.code}</span>
                              <span style={s.routeArrow}>→</span>
                              <span style={s.routeCode}>{itinerary.destination.code}</span>
                            </div>
                            <div style={s.routeCities}>{itinerary.origin.city} to {itinerary.destination.city}</div>
                          </div>
                          <div style={s.routeMeta}>
                            <div style={s.routeWhen}>{formatDayLabel(itinerary.origin.dateTime)} · {formatTime(itinerary.origin.dateTime)}</div>
                            {itinerary.airline && <div>{itinerary.airline.name}</div>}
                          </div>
                        </div>
                      )}
                      {/* The flight as the traveller saw it: times, terminals,
                          stops and layovers, flight numbers, baggage. */}
                      {itinerary?.origin && (
                        <button
                          type="button"
                          onClick={() => setDetailsOpen(prev => ({ ...prev, [item.approvalId]: !prev[item.approvalId] }))}
                          style={s.detailsToggle}
                          aria-expanded={!!detailsOpen[item.approvalId]}
                        >
                          {detailsOpen[item.approvalId] ? 'Hide flight details ▴' : 'Flight details: times, terminals, stops, baggage ▾'}
                        </button>
                      )}
                      {detailsOpen[item.approvalId] && <FlightDetails itinerary={itinerary} />}
                      {item.reason && (
                        <div style={s.reasonBox}>
                          <div style={s.boxLabel}>Why it needs approval</div>
                          {item.reason}
                        </div>
                      )}
                      {item.booking?.choice && (
                        <CheaperOptions
                          choice={item.booking.choice}
                          onSuggest={tab === 'pending' ? text => suggestFare(item.approvalId, text) : undefined}
                        />
                      )}
                    </div>

                    <div style={s.pricePanel}>
                      <div style={s.boxLabel}>What the company pays</div>
                      <div style={s.priceValue}>₹{item.booking?.totalCost?.toLocaleString('en-IN') ?? '—'}</div>
                      {item.booking?.requestedTotal != null && (
                        <PriceMove requested={item.booking.requestedTotal} now={item.booking.totalCost} />
                      )}
                      {item.booking?.choice && <ChoiceLines choice={item.booking.choice} />}
                      {refreshed[item.approvalId] && <RefreshLine answer={refreshed[item.approvalId]} />}
                      {tab === 'pending' && (
                        <button
                          type="button"
                          onClick={() => handleRefreshFare(item.approvalId)}
                          disabled={refreshingId === item.approvalId || actingOn === item.approvalId}
                          style={{ ...s.refreshFareBtn, opacity: refreshingId === item.approvalId ? 0.6 : 1 }}
                          title="Get today's price and policy check for this fare before deciding"
                        >
                          {refreshingId === item.approvalId ? 'Checking today’s price…' : '↻ Refresh fare'}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {item.kind === 'trip' && item.reason && (
                  <div style={s.reasonBox}>{item.reason}</div>
                )}

                {item.decisionNote && (
                  <div style={s.noteBox}>Your note: “{item.decisionNote}”</div>
                )}

                {tab === 'pending' && (
                  <div style={s.decide}>
                    <div style={s.readyNotes} aria-label="Ready-written notes">
                      <span style={s.readyLabel}>Quick notes</span>
                      {READY_NOTES.map(n => (
                        <button key={n.label} type="button" onClick={() => addReadyNote(item.approvalId, n.text)} style={s.readyChip} title={n.text}>
                          {n.label}
                        </button>
                      ))}
                    </div>
                    {suggested[item.approvalId] && (noteDraft[item.approvalId] ?? '').includes(suggested[item.approvalId]) && (
                      <div style={s.suggestNotice} role="status">
                        <span aria-hidden="true">✓</span>
                        <span>
                          Cheaper fare suggested in your note to {item.traveler?.fullName ?? 'the traveller'}.
                          {' '}Approve or reject to send it: they read it with your decision.
                        </span>
                      </div>
                    )}
                    <textarea
                      id={`approval-note-${item.approvalId}`}
                      placeholder="Note to the traveller (optional). Pick a quick note above, or write your own."
                      value={noteDraft[item.approvalId] ?? ''}
                      onChange={e => setNoteDraft(prev => ({ ...prev, [item.approvalId]: e.target.value }))}
                      style={s.noteInput}
                      rows={2}
                      maxLength={1000}
                    />
                    <div style={s.actionRow}>
                      <button
                        type="button"
                        onClick={() => handleDecision(item.approvalId, 'reject')}
                        disabled={actingOn === item.approvalId}
                        style={{ ...s.rejectBtn, opacity: actingOn === item.approvalId ? 0.6 : 1 }}
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecision(item.approvalId, 'approve')}
                        disabled={actingOn === item.approvalId}
                        style={{ ...s.approveBtn, opacity: actingOn === item.approvalId ? 0.6 : 1 }}
                      >
                        {actingOn === item.approvalId ? 'Saving…' : 'Approve'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {tab === 'pending' && chosen.length > 0 && (
        <div style={s.bulkBar} role="region" aria-label="Decide the selected requests">
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            {chosen.length} selected
            {approvable.length < chosen.length && (
              <span style={{ fontWeight: 400, color: '#6B7280' }}>
                {' '}· {chosen.length - approvable.length} can&apos;t be approved together (out of policy, or the flight has left)
              </span>
            )}
          </div>
          <input value={bulkNote} onChange={e => setBulkNote(e.target.value)} maxLength={1000}
            placeholder="Note to the travellers (needed to reject)" aria-label="Note to the travellers" style={s.bulkNote} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" disabled={bulkBusy || !bulkNote.trim()} onClick={() => handleBulk('reject', chosen.map(i => i.approvalId))}
              title={bulkNote.trim() ? undefined : 'Write a note first: each traveller reads it'}
              style={{ ...s.rejectBtn, opacity: bulkBusy || !bulkNote.trim() ? 0.5 : 1 }}>
              Reject {chosen.length}
            </button>
            <button type="button" disabled={bulkBusy || approvable.length === 0} onClick={() => handleBulk('approve', approvable.map(i => i.approvalId))}
              style={{ ...s.approveBtn, opacity: bulkBusy || approvable.length === 0 ? 0.5 : 1 }}>
              {bulkBusy ? 'Saving…' : `Approve ${approvable.length}`}
            </button>
          </div>
        </div>
      )}

      {tab === 'pending'
        ? <Pagination page={pendingPage} pageSize={pageSize} total={pendingTotal} onPageChange={setPendingPage} busy={loading} noun="approvals" />
        : <Pagination page={historyPage} pageSize={pageSize} total={historyTotal} onPageChange={setHistoryPage} busy={loading} noun="decisions" />}
    </div>
  )
}

// The filter chips: what each asks the server for, and which count it shows.
type Facets = { all: number; green: number; amber: number; red: number; booking: number; trip: number; soon: number; departed: number }
type QueueSort = 'waiting' | 'newest' | 'departing'
type QueueFilterKey = 'all' | 'red' | 'amber' | 'green' | 'soon' | 'departed' | 'trip'
const FILTERS: { key: QueueFilterKey; label: string; count: keyof Facets; param?: [string, string] }[] = [
  { key: 'all', label: 'All', count: 'all' },
  { key: 'red', label: 'Out of policy', count: 'red', param: ['verdict', 'red'] },
  { key: 'amber', label: 'Needs approval', count: 'amber', param: ['verdict', 'amber'] },
  { key: 'green', label: 'Within policy', count: 'green', param: ['verdict', 'green'] },
  { key: 'soon', label: 'Leaving within 48 h', count: 'soon', param: ['when', 'soon'] },
  { key: 'trip', label: 'Trip sign-offs', count: 'trip', param: ['kind', 'trip'] },
  { key: 'departed', label: 'Flight has left', count: 'departed', param: ['when', 'departed'] },
]

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`
const hhmm = (iso: string) => /T(\d{2}:\d{2})/.exec(iso)?.[1] ?? ''

// What the fare was chosen from (bookings.choice_context): its name and
// refundability, then the two comparisons that answer "was there a cheaper
// sensible option?". Search prices at the time of booking, sell-side.
function ChoiceLines({ choice }: { choice: ChoiceContext }) {
  const fareBits = [choice.chosen.name, choice.chosen.refundable == null ? null : choice.chosen.refundable ? 'Refundable' : 'Non-refundable']
    .filter(Boolean)
  // Saved before the list existed: the two comparisons only.
  const legacy = choice.cheaper === undefined
  const count = choice.cheaperCount ?? choice.cheaper?.length ?? 0
  const most = choice.cheaper?.reduce((m, o) => Math.max(m, o.saving), 0) ?? 0
  return (
    <div style={s.choice}>
      {fareBits.length > 0 && <div style={s.choiceFare}>{fareBits.join(' · ')}</div>}
      {legacy ? (
        <>
          <div style={choice.cheaperOnFlight ? s.choiceWarn : s.choiceOk}>
            {choice.cheaperOnFlight
              ? `A cheaper fare on this flight: ${inr(choice.cheaperOnFlight.total)} (${inr(choice.chosen.total - choice.cheaperOnFlight.total)} less)`
              : 'The cheapest fare on this flight'}
          </div>
          <div style={choice.cheapestFlight ? s.choiceWarn : s.choiceOk}>
            {choice.cheapestFlight
              ? `Cheapest that day: ${choice.cheapestFlight.label} at ${hhmm(choice.cheapestFlight.departure)}, ${inr(choice.cheapestFlight.total)}`
              : `The cheapest of ${choice.flightsShown} flight${choice.flightsShown === 1 ? '' : 's'} that day`}
          </div>
        </>
      ) : (
        <div style={count ? s.choiceWarn : s.choiceOk}>
          {count
            ? `Not the cheapest: ${count} cheaper option${count === 1 ? '' : 's'}, up to ${inr(most)} less`
            : `Chose the cheapest of ${choice.flightsShown} flight${choice.flightsShown === 1 ? '' : 's'} that day`}
        </div>
      )}
      <div style={s.choiceFoot}>Search prices when booked</div>
    </div>
  )
}

// The cheaper options the traveller passed over (bookings.choice_context),
// for the approver to weigh: approve anyway, or reject with a nudge. "Suggest
// this" writes that nudge into the note, where it stays editable.
function CheaperOptions({ choice, onSuggest }: { choice: ChoiceContext; onSuggest?: (text: string) => void }) {
  const options = choice.cheaper ?? []
  if (options.length === 0) return null
  const more = (choice.cheaperCount ?? options.length) - options.length
  const suggestion = (o: CheaperOption) => o.sameFlight
    ? `Please choose the ${o.fare ?? 'cheaper'} fare on the same flight (${inr(o.total)}), ${inr(o.saving)} less than the fare you chose.`
    : `Please book ${o.label} at ${hhmm(o.departure)}${o.fare ? ` (${o.fare})` : ''} for ${inr(o.total)} instead, ${inr(o.saving)} less than the fare you chose.`
  return (
    <div style={s.cheaperBox}>
      <div style={s.boxLabel}>Cheaper options the traveller didn’t choose</div>
      <ul style={s.cheaperList}>
        {options.map((o, i) => (
          <li key={i} style={s.cheaperRow}>
            <div style={s.cheaperWho}>
              <span style={s.cheaperLabel}>{o.label}</span>
              {o.sameFlight && <span style={s.sameFlightTag}>Same flight</span>}
              {o.fare && <span style={s.cheaperFare}>{o.fare}</span>}
            </div>
            <div style={s.cheaperWhen}>
              {hhmm(o.departure)}{o.arrival ? `–${hhmm(o.arrival)}` : ''}
              {typeof o.stops === 'number' ? ` · ${o.stops === 0 ? 'Non-stop' : `${o.stops} stop${o.stops > 1 ? 's' : ''}`}` : ''}
              {o.duration ? ` · ${o.duration}` : ''}
              {o.refundable === false ? ' · Non-refundable' : o.refundable ? ' · Refundable' : ''}
            </div>
            <div style={s.cheaperPrice}>
              {o.policy && <span style={{ ...s.policyDot, background: VERDICT_META[o.policy].color }} title={VERDICT_META[o.policy].label} />}
              <span style={s.cheaperTotal}>{inr(o.total)}</span>
              <span style={s.cheaperSaving}>{inr(o.saving)} less</span>
            </div>
            {onSuggest && (
              <button type="button" onClick={() => onSuggest(suggestion(o))} style={s.suggestBtn} title={suggestion(o)}>
                Suggest this
              </button>
            )}
          </li>
        ))}
      </ul>
      {more > 0 && <div style={s.choiceFoot}>and {more} more, dearer than these</div>}
    </div>
  )
}

// How far the price has moved since approval was asked for, kept on the
// booking (requested_total), so it stays after a reload: the approver weighs
// the rise and decides (user, 2026-11-18).
function PriceMove({ requested, now }: { requested: number; now: number }) {
  const diff = now - requested
  const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`
  const pct = requested > 0 ? Math.round((Math.abs(diff) / requested) * 1000) / 10 : null
  return (
    <div style={s.move}>
      <span style={s.moveFrom}>Requested at {inr(requested)}</span>
      <span style={{ ...s.refreshLine, ...(diff > 0 ? s.refreshUp : s.refreshOk) }}>
        {diff > 0 ? 'Up' : 'Down'} {inr(Math.abs(diff))}{pct != null ? ` (${diff > 0 ? '+' : '−'}${pct}%)` : ''}
      </span>
    </div>
  )
}

// What the last "Refresh fare" found, in one line under the price. How much
// it moved is PriceMove's; this says the check happened, or the fare is gone.
function RefreshLine({ answer }: { answer: RefreshAnswer }) {
  const gone = answer.outcome === 'fare_gone' || answer.outcome === 'flight_gone'
  const text = gone
    ? (answer.outcome === 'flight_gone' ? 'No longer offered on that day.' : 'This fare is no longer sold.')
    : answer.change === 'same' ? 'Checked just now: unchanged.' : 'Checked just now: price updated.'
  return <div style={{ ...s.refreshLine, ...(gone ? s.refreshGone : s.refreshChecked) }} title={answer.message}>{text}</div>
}

// A trip sign-off's body: what the trip is for, what it spent against its
// budget, and its flights, read-only -- each was approved, if it needed to be,
// when it was booked; this decision is about the trip as a whole.
function TripSignOffSummary({ trip }: { trip: NonNullable<ApprovalItem['trip']> }) {
  const currency = trip.currency ?? 'INR'
  const total = trip.total_cost ?? 0
  const facts = [
    trip.name || 'Untitled trip',
    trip.travel_type ? (trip.travel_type === 'domestic' ? 'Domestic' : 'International') : null,
    trip.cost_centre_code ? `Cost centre ${trip.cost_centre_code}` : null,
    trip.billable ? 'Billable' : null,
    trip.project ? `Project: ${trip.project}` : null,
  ].filter(Boolean)
  return (
    <div style={s.tripBox}>
      <div style={s.tripFacts}>{facts.map((f, i) => <span key={i} style={i === 0 ? s.tripName : undefined}>{f}</span>)}</div>
      <ul style={s.tripFlights}>
        {trip.bookings.map(b => (
          <FlightRow key={b.id} flight={{ id: b.id, status: b.status, pnr: b.pnr, total_cost: b.totalCost, itinerary: b.itinerary }} />
        ))}
      </ul>
      <div style={s.costRow}>
        <span style={s.costLabel}>Trip total</span>
        <span style={s.costValue}>
          {money(total, currency)}
          {trip.budget_amount != null && (
            <span style={{ ...s.budgetNote, ...(total > trip.budget_amount ? s.overBudget : {}) }}>
              {' '}of {money(trip.budget_amount, currency)} budget
            </span>
          )}
        </span>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  kindLabel: { fontSize: 10.5, fontWeight: 700, color: '#4338CA', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 },
  tripBox: { display: 'flex', flexDirection: 'column', gap: 8, margin: '10px 0' },
  tripFacts: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 12.5, color: '#4B5563' },
  tripName: { fontWeight: 700, color: '#111827' },
  tripFlights: { listStyle: 'none', margin: 0, padding: 0, borderTop: '1px solid #F3F4F6' },
  budgetNote: { fontSize: 12, fontWeight: 500, color: '#6B7280' },
  overBudget: { color: '#B91C1C', fontWeight: 600 },
  // Padding and width: the shared .page-frame (globals.css).
  page: { fontFamily: "'Inter', -apple-system, sans-serif" },

  header: { marginBottom: '20px' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' as const },
  heading: { fontSize: '22px', fontWeight: 700, color: '#0A0A14', margin: '0 0 6px', letterSpacing: '-0.4px' },
  sub: { fontSize: '13px', color: '#6B7280', margin: 0, lineHeight: 1.5 },
  backBtn: {
    flexShrink: 0, height: '40px', padding: '0 16px', background: '#000835', color: '#fff', border: 'none',
    borderRadius: '10px', fontSize: '13px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  },
  urgentBanner: {
    display: 'flex', alignItems: 'center', gap: '8px', background: '#FEF2F2', border: '1px solid #FECACA',
    borderRadius: '10px', padding: '10px 14px', fontSize: '12.5px', fontWeight: 600, color: '#991B1B', marginTop: '14px',
  },
  urgentBannerIcon: { fontSize: '13px' },
  urgentBadge: {
    fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '6px', whiteSpace: 'nowrap' as const,
    color: '#991B1B', background: '#FEF2F2', border: '1px solid #FECACA',
  },

  tabs: { display: 'flex', gap: '8px', marginBottom: '20px' },
  tab: {
    fontSize: '13px', fontWeight: 600, color: '#6B7280', background: '#fff', border: '1px solid #E5E7EB',
    borderRadius: '8px', padding: '8px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px',
  },
  tabActive: { color: '#000835', border: '1px solid #000835', background: '#EEF2FF' },
  tabBadge: {
    fontSize: '10px', fontWeight: 700, color: '#fff', background: '#000835',
    borderRadius: '999px', padding: '1px 7px', minWidth: '16px', textAlign: 'center' as const,
  },

  errorBanner: {
    display: 'flex', alignItems: 'center', gap: '8px', background: '#FEF2F2', border: '1px solid #FECACA',
    borderRadius: '10px', padding: '11px 14px', fontSize: '13px', color: '#DC2626', marginBottom: '16px',
  },
  bannerIcon: { fontSize: '14px' },

  loadingRow: { display: 'flex', justifyContent: 'center', padding: '80px 0' },
  spinner: { width: '24px', height: '24px', border: '2.5px solid #E5E7EB', borderTopColor: '#000835', borderRadius: '50%', animation: 'spin 0.7s linear infinite' },

  emptyState: { padding: '60px 20px', textAlign: 'center' as const, fontSize: '13px', color: '#9CA3AF' },

  list: { display: 'flex', flexDirection: 'column' as const, gap: '14px' },
  card: { background: '#fff', borderWidth: 1, borderStyle: 'solid', borderColor: '#E5E7EB', borderRadius: '14px', padding: '18px' },
  cardSelected: { borderColor: '#000835', boxShadow: '0 0 0 1px #000835' },
  cardCheck: { width: 17, height: 17, marginTop: 2, accentColor: '#000835', flex: 'none' },
  toolbar: { display: 'flex', flexDirection: 'column' as const, gap: 10, marginBottom: 16 },
  searchRow: { display: 'flex', gap: 8, flexWrap: 'wrap' as const },
  search: { flex: '1 1 280px', height: 40, padding: '0 12px', fontSize: 13.5, border: '1px solid #D1D5DB', borderRadius: 8, outline: 'none', background: '#fff' },
  sortSelect: { height: 40, padding: '0 10px', fontSize: 13, border: '1px solid #D1D5DB', borderRadius: 8, background: '#fff', cursor: 'pointer' },
  chips: { display: 'flex', gap: 6, flexWrap: 'wrap' as const },
  chip: { display: 'inline-flex', alignItems: 'center', gap: 6, height: 30, padding: '0 12px', borderRadius: 999, borderWidth: 1, borderStyle: 'solid', borderColor: '#D1D5DB', background: '#fff', color: '#374151', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' },
  chipOn: { background: '#000835', borderColor: '#000835', color: '#fff' },
  chipMuted: { color: '#6B7280', borderStyle: 'dashed' },
  chipCount: { fontSize: 11, fontWeight: 700, opacity: 0.75 },
  selectAll: { display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: '#374151', alignSelf: 'flex-start' as const, cursor: 'pointer' },
  bulkResult: { padding: '10px 12px', borderRadius: 10, background: '#F0FDF4', border: '1px solid #BBF7D0', color: '#166534', fontSize: 13, marginBottom: 14 },
  bulkBar: { position: 'sticky' as const, bottom: 12, zIndex: 5, marginTop: 14, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' as const, padding: '12px 14px', background: '#fff', border: '1px solid #000835', borderRadius: 12, boxShadow: '0 10px 30px -12px rgba(0,8,53,0.35)' },
  bulkNote: { flex: '1 1 240px', height: 38, padding: '0 10px', fontSize: 13, border: '1px solid #D1D5DB', borderRadius: 8, outline: 'none' },
  cardUrgent: { borderColor: '#FECACA', boxShadow: '0 0 0 1px #FECACA' },
  cardTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px', gap: '10px' },
  travelerName: { fontSize: '14.5px', fontWeight: 700, color: '#111827' },
  travelerSub: { fontSize: '11.5px', color: '#9CA3AF', marginTop: '2px' },
  badges: { display: 'flex', gap: '6px', flexShrink: 0, flexWrap: 'wrap' as const, justifyContent: 'flex-end' as const },
  badge: { fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '6px', whiteSpace: 'nowrap' as const },

  body: { display: 'flex', flexWrap: 'wrap', gap: '14px', marginBottom: '12px' },
  bodyMain: { flex: '1 1 380px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '10px' },
  routeRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px',
    background: '#F9FAFB', border: '1px solid #F3F4F6', borderRadius: '12px', padding: '12px 14px',
  },
  routeCodes: { display: 'flex', alignItems: 'center', gap: '8px' },
  routeCode: { fontSize: '17px', fontWeight: 700, color: '#111827', letterSpacing: '0.3px' },
  routeArrow: { color: '#9CA3AF', fontSize: '13px' },
  routeCities: { fontSize: '11.5px', color: '#6B7280', marginTop: '2px' },
  routeMeta: { fontSize: '11.5px', color: '#6B7280', textAlign: 'right' as const },
  routeWhen: { fontSize: '12.5px', fontWeight: 600, color: '#111827', marginBottom: '2px' },
  boxLabel: { fontSize: '10.5px', fontWeight: 700, color: '#6B7280', textTransform: 'uppercase' as const, letterSpacing: '0.5px', marginBottom: '4px' },

  pricePanel: {
    flex: '0 1 240px', minWidth: '200px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px',
    border: '1px solid #E5E7EB', borderRadius: '12px', padding: '12px 14px',
  },
  priceValue: { fontSize: '22px', fontWeight: 700, color: '#0A0A14', letterSpacing: '-0.3px', fontVariantNumeric: 'tabular-nums' as const },
  detailsToggle: {
    alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, cursor: 'pointer',
    fontSize: '12.5px', fontWeight: 600, color: '#3730A3',
  },
  choice: { display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11.5px', lineHeight: 1.45, width: '100%' },
  choiceFare: { fontSize: '12px', fontWeight: 600, color: '#374151', marginBottom: '2px' },
  choiceOk: { color: '#166534' },
  choiceWarn: { color: '#92400E' },
  choiceFoot: { fontSize: '10.5px', color: '#9CA3AF' },
  cheaperBox: { border: '1px solid #E5E7EB', borderRadius: '10px', padding: '10px 12px' },
  cheaperList: { listStyle: 'none', margin: '2px 0 0', padding: 0, display: 'flex', flexDirection: 'column' },
  cheaperRow: {
    display: 'grid', gridTemplateColumns: 'minmax(120px, 1.1fr) minmax(140px, 1.6fr) auto auto', alignItems: 'center',
    gap: '6px 12px', padding: '7px 0', borderTop: '1px solid #F3F4F6', fontSize: '12.5px',
  },
  cheaperWho: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px', minWidth: 0 },
  cheaperLabel: { fontWeight: 700, color: '#111827' },
  sameFlightTag: { fontSize: '10px', fontWeight: 700, color: '#3730A3', background: '#EEF2FF', borderRadius: '4px', padding: '1px 5px' },
  cheaperFare: { fontSize: '11.5px', color: '#6B7280' },
  cheaperWhen: { fontSize: '12px', color: '#4B5563', fontVariantNumeric: 'tabular-nums' },
  cheaperPrice: { display: 'flex', alignItems: 'center', gap: '6px', justifySelf: 'end', whiteSpace: 'nowrap' },
  policyDot: { width: '8px', height: '8px', borderRadius: '50%', flexShrink: 0 },
  cheaperTotal: { fontWeight: 700, color: '#111827', fontVariantNumeric: 'tabular-nums' },
  cheaperSaving: { fontSize: '11.5px', fontWeight: 600, color: '#166534' },
  suggestBtn: {
    fontSize: '11.5px', fontWeight: 600, color: '#3730A3', background: '#fff', border: '1px solid #C7D2FE',
    borderRadius: '7px', padding: '4px 9px', cursor: 'pointer', whiteSpace: 'nowrap',
  },
  refreshLine: { fontSize: '11.5px', fontWeight: 600, borderRadius: '6px', padding: '3px 8px' },
  refreshOk: { color: '#166534', background: '#F0FDF4' },
  refreshUp: { color: '#92400E', background: '#FEF3C7' },
  refreshGone: { color: '#991B1B', background: '#FEF2F2' },
  refreshChecked: { color: '#374151', background: '#F3F4F6' },
  move: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '3px' },
  moveFrom: { fontSize: '11.5px', color: '#6B7280' },
  costRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' },
  costLabel: { fontSize: '11.5px', color: '#9CA3AF' },
  costValue: { fontSize: '15px', fontWeight: 700, color: '#0A0A14' },
  refreshFareBtn: {
    marginTop: '2px', fontSize: '12px', fontWeight: 600, color: '#000835', background: '#fff',
    border: '1px solid #C7D2FE', borderRadius: '8px', padding: '6px 12px', cursor: 'pointer', whiteSpace: 'nowrap' as const,
  },

  reasonBox: { fontSize: '12.5px', color: '#374151', lineHeight: 1.5, background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: '10px', padding: '10px 12px' },
  noteBox: { fontSize: '12px', color: '#6B7280', fontStyle: 'italic' as const, marginBottom: '10px' },

  decide: { borderTop: '1px solid #F3F4F6', paddingTop: '12px', marginTop: '4px' },
  readyNotes: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', marginBottom: '8px' },
  readyLabel: { fontSize: '11px', fontWeight: 600, color: '#6B7280', marginRight: '2px' },
  readyChip: {
    fontSize: '11.5px', fontWeight: 600, color: '#3730A3', background: '#EEF2FF', border: '1px solid #E0E7FF',
    borderRadius: '999px', padding: '4px 10px', cursor: 'pointer',
  },

  suggestNotice: {
    display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12.5px', lineHeight: 1.45, color: '#1E3A8A',
    background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: '8px', padding: '8px 10px', marginBottom: '8px',
  },
  noteInput: {
    width: '100%', fontSize: '12.5px', color: '#111827', background: '#F9FAFB', border: '1px solid #E5E7EB',
    borderRadius: '8px', padding: '8px 10px', outline: 'none', resize: 'vertical' as const, marginBottom: '10px', fontFamily: 'inherit',
    boxSizing: 'border-box' as const,
  },

  actionRow: { display: 'flex', gap: '10px' },
  rejectBtn: {
    flex: 1, height: '38px', background: '#fff', color: '#DC2626', border: '1px solid #FECACA',
    borderRadius: '8px', fontSize: '13px', fontWeight: 600, cursor: 'pointer',
  },
  approveBtn: {
    flex: 1, height: '38px', background: '#000835', color: '#fff', border: 'none',
    borderRadius: '8px', fontSize: '13px', fontWeight: 700, cursor: 'pointer',
  },
} 