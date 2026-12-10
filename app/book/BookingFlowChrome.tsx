'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { flowStorage, type OnBehalf } from '@/app/lib/book/flowStorage'
import CorporateShell from '@/app/components/CorporateShell'

// ── Booking flow chrome ──────────────────────────────────────────────────────
// A step indicator and two permanent exits, wrapped around every page of the
// flight booking flow.
//
// WHY THIS EXISTS. There was no app/book/layout.tsx and the root layout renders
// a bare <body>{children}</body>, so every page in the booking flow rendered
// with ZERO navigation — no nav bar, no breadcrumb, no dashboard link. The
// search page in particular had not a single <Link> on it. Once a traveller
// entered the flow, the only ways out were the browser back button (hijacked on
// two of the pages) and typing a URL.
//
// That is what made the error states dead ends. Most of them were not missing
// an escape hatch of their own so much as sitting inside a shell that offered
// none, so each page had to grow its own — and three of them grew links reading
// "Search again" that pointed at /book, which is the TRIPS LIST, not a search
// form. Putting the exits in one place fixes every page at once and removes the
// chance of a fourth wrong link.
//
// The step indicator is not decoration: it tells someone who has been bounced
// by an error which step they are on, which is the question they ask first.
// ─────────────────────────────────────────────────────────────────────────────

const STEPS = [
  { key: 'flights', label: 'Search',     match: (p: string) => p.startsWith('/book/flights') },
  { key: 'price',   label: 'Fare',       match: (p: string) => p.startsWith('/book/price') },
  { key: 'details', label: 'Passengers', match: (p: string) => p.startsWith('/book/details') },
  { key: 'confirm', label: 'Confirm',    match: (p: string) => p.startsWith('/book/confirm') },
  { key: 'ticket',  label: 'Ticket',     match: (p: string) => p.startsWith('/book/ticket') },
] as const

export default function BookingFlowChrome({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? ''
  const [searchHref, setSearchHref] = useState('/book/flights')
  // Booking for someone else: whom, on every step (flowStorage.onBehalf). The
  // one thing that must never be in doubt while booking for another person.
  const [onBehalf, setOnBehalf] = useState<OnBehalf | null>(null)
  // The trip this booking goes into, by name (user, 2026-12-09): said on every
  // step after the search, and changeable until the booking is made. Null
  // while not known; '' for just this booking.
  const [tripName, setTripName] = useState<string | null>(null)

  const activeIndex = STEPS.findIndex(step => step.match(pathname))

  // The sticky header's height, published as --book-chrome-h so what sticks
  // beneath it (the results page's edit bar) sits just under it, whatever
  // height the header wraps to and whether the booking-for bar shows.
  const stickyRef = useRef<HTMLDivElement>(null)
  const inFlow = activeIndex !== -1
  useEffect(() => {
    const el = stickyRef.current
    if (!inFlow || !el || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const ro = new ResizeObserver(() => root.style.setProperty('--book-chrome-h', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => { ro.disconnect(); root.style.removeProperty('--book-chrome-h') }
  }, [inFlow])

  // Keep the trip the traveller started in. Without this, leaving the flow to
  // search again drops the tripId and the next booking attaches to nothing —
  // they would have to go back to the trip and start from "+ Add flight".
  //
  // Read in an effect rather than during render: sessionStorage does not exist
  // on the server, and reading it in the render body is what makes a page
  // hydrate with different markup than it was sent.
  useEffect(() => {
    const tripId = flowStorage.getTripId()
    const forSomeone = flowStorage.onBehalf()
    // Synchronising state to an external store the server cannot see, which is
    // the case this rule carves out — same disable and same reason as
    // usePagedList's page clamp.
    // Only one's own trip travels in the address (the search page reads it as
    // one's own); a colleague's is kept in storage across the new search.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSearchHref(tripId && !forSomeone ? `/book/flights?tripId=${encodeURIComponent(tripId)}` : '/book/flights')
    setOnBehalf(forSomeone)
    if (!tripId) { setTripName(''); return }
    let live = true
    fetch(`/api/trips/${encodeURIComponent(tripId)}`).then(r => r.json())
      .then(d => { if (live) setTripName(d.ok ? (d.trip?.name || 'Untitled trip') : null) })
      .catch(() => { if (live) setTripName(null) })
    return () => { live = false }
  }, [pathname])
  // Before the passengers step the booking doesn't exist yet, so the trip can
  // still change (on the search); after it, the booking is in the trip.
  const tripChangeable = pathname.startsWith('/book/flights/results') || pathname.startsWith('/book/price')
  const onSearch = pathname === '/book/flights'

  // Whose flow this is, once per visit: a booking-for choice made by another
  // account in this tab is dropped (flowStorage.claim) before the banner can
  // show it -- whichever page of the flow the tab is opened on.
  useEffect(() => {
    let live = true
    fetch('/api/me').then(r => r.json()).then(d => {
      if (!live || !d.employee?.id) return
      flowStorage.claim(d.employee.id)
      setOnBehalf(flowStorage.onBehalf())
    }).catch(() => {})
    return () => { live = false }
  }, [])

  // The trips list at /book is not a step in this flow — it is where trips are
  // created. Wrapping it in a booking stepper would claim the traveller is
  // mid-booking when they have not started one. It is the sidebar's "Book
  // travel" page, so it sits in the same frame as the rest of the company's
  // pages (rail and all); it used to have neither the rail nor a way back.
  if (activeIndex === -1) return <CorporateShell>{children}</CorporateShell>

  return (
    <div style={s.shell}>
      {/* Header and the booking-for bar stick together, whatever height the header wraps to. */}
      <div ref={stickyRef} style={s.sticky}>
      <header style={s.bar}>
        <nav style={s.steps} aria-label="Booking progress">
          {STEPS.map((step, i) => (
            <div key={step.key} style={s.step}>
              <span
                style={{
                  ...s.stepDot,
                  ...(i < activeIndex ? s.stepDotDone : {}),
                  ...(i === activeIndex ? s.stepDotActive : {}),
                }}
              />
              <span
                style={{
                  ...s.stepLabel,
                  ...(i === activeIndex ? s.stepLabelActive : {}),
                }}
                aria-current={i === activeIndex ? 'step' : undefined}
              >
                {step.label}
              </span>
              {i < STEPS.length - 1 && <span style={s.stepRule} />}
            </div>
          ))}
        </nav>

        <div style={s.exits}>
          {/* Deliberately /book/flights, not /book. Three pages in this flow
              linked to /book under the label "Search again" — /book is the
              trips list, so every one of them landed a traveller who wanted to
              search on a page with no search box.

              clearFlow() on the way out: this is the one click that means "I am
              abandoning this booking", so it is where the stale priced fare and
              the trip binding get dropped. The tripId is read BEFORE clearing
              and carried in the href, so the traveller stays inside the trip
              they were booking for — it is the binding to a HALF-FINISHED
              booking that leaks, not the trip itself. */}
          <Link href={searchHref} onClick={() => {
            const colleagueTrip = onBehalf ? flowStorage.getTripId() : null
            flowStorage.clearFlow()
            if (onBehalf && colleagueTrip) flowStorage.setTripId(colleagueTrip, onBehalf.travellerId)
          }} style={s.exitLink}>
            Start a new search
          </Link>
          <Link href={onBehalf?.home ?? '/dashboard'} style={s.exitLinkMuted}>
            {onBehalf?.home === '/tmc/book' ? 'Travel desk' : onBehalf ? 'My trips' : 'Dashboard'}
          </Link>
        </div>
      </header>

      {onBehalf && (
        <div style={s.forBar} role="status">
          <span>
            Booking for <strong>{onBehalf.name}</strong>
            {' · '}{onBehalf.clientName}{onBehalf.bandCode ? ` · ${onBehalf.bandCode}` : ''}
          </span>
          <span style={s.forNote}>
            {onBehalf.policy === 'guidance'
              ? 'Their policy is guidance here: no approval, but an out-of-policy fare needs a reason.'
              : 'Their policy and approval chain apply, as if they booked themselves.'}
          </span>
          {/* Changing the traveller means starting over: every price so far was for them. */}
          <Link href={onBehalf.home} onClick={() => flowStorage.clearFlow()} style={s.forChange}>Change</Link>
        </div>
      )}
      {!onSearch && tripName !== null && (
        <div style={s.tripBar} role="status">
          <span>{tripName ? <>Trip: <strong>{tripName}</strong></> : <>Just this booking, <strong>not part of a trip</strong></>}</span>
          {tripChangeable && <Link href={searchHref} style={s.tripChange}>{tripName ? 'Change trip' : 'Add it to a trip'}</Link>}
        </div>
      )}
      </div>

      {children}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  shell: { minHeight: '100vh' },
  bar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    flexWrap: 'wrap', gap: '12px 20px',
    padding: '12px 24px', background: '#fff', borderBottom: '1px solid #E5E7EB',
  },
  sticky: { position: 'sticky', top: 0, zIndex: 20 },
  steps: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' },
  step: { display: 'flex', alignItems: 'center', gap: '6px' },
  stepDot: {
    width: '7px', height: '7px', borderRadius: '50%',
    background: '#D1D5DB', flexShrink: 0,
  },
  stepDotDone: { background: '#22C55E' },
  stepDotActive: { background: '#000835' },
  stepLabel: { fontSize: '12px', color: '#9CA3AF', whiteSpace: 'nowrap' },
  stepLabelActive: { color: '#000835', fontWeight: 600 },
  stepRule: { width: '18px', height: '1px', background: '#E5E7EB', margin: '0 6px' },
  exits: { display: 'flex', alignItems: 'center', gap: '16px' },
  exitLink: { fontSize: '12.5px', fontWeight: 600, color: '#000835', textDecoration: 'none' },
  exitLinkMuted: { fontSize: '12.5px', color: '#6B7280', textDecoration: 'none' },
  forBar: {
    display: 'flex', alignItems: 'center', gap: '6px 14px', flexWrap: 'wrap',
    padding: '9px 24px', background: '#EEF2FF', borderBottom: '1px solid #C7D2FE',
    fontSize: '13px', color: '#1E1B4B',
  },
  forNote: { fontSize: '12px', color: '#4338CA' },
  forChange: { marginLeft: 'auto', fontSize: '12.5px', fontWeight: 600, color: '#3730A3' },
  tripBar: {
    display: 'flex', alignItems: 'center', gap: '6px 14px', flexWrap: 'wrap',
    padding: '7px 24px', background: '#F9FAFB', borderBottom: '1px solid #E5E7EB', fontSize: '12.5px', color: '#374151',
  },
  tripChange: { marginLeft: 'auto', fontSize: '12.5px', fontWeight: 600, color: '#000835' },
}
