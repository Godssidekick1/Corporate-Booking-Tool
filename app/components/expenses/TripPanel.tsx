'use client'

import { Chip, dayLabel, rupees } from './shared'

// ── The trip a claim is for ──────────────────────────────────────────────────
// Shown on the employee's claim and on the approver's review (one claim, one
// trip: user, 2026-12-08). The trip's dates, every flight booked for it through
// the tool, and the whole cost. Flights are paid by the company until the
// credit-limit ledger exists, so they are shown, never paid back. A cancelled
// or rejected flight is listed, struck through, and not counted.
// ─────────────────────────────────────────────────────────────────────────────

export interface TripSummaryView {
  id: string
  name: string
  startDate: string | null
  endDate: string | null
  flights: { id: string; pnr: string | null; status: string; route: string; departs: string | null; fare: number; counted: boolean }[]
  flightsTotal: number
  expensesTotal: number
  total: number
}

const STATUS: Record<string, string> = {
  ticketed: 'Ticketed', held: 'Held', pending_approval: 'Awaiting approval', approved: 'Approved',
  cancelled: 'Cancelled', rejected: 'Rejected',
}

export default function TripPanel({ trip, href }: { trip: TripSummaryView; href?: string }) {
  const dates = trip.startDate ? (trip.endDate && trip.endDate !== trip.startDate ? `${dayLabel(trip.startDate)} to ${dayLabel(trip.endDate)}` : dayLabel(trip.startDate)) : null
  return (
    <section aria-label={`Trip: ${trip.name}`} style={s.card}>
      <div style={s.head}>
        <div style={{ minWidth: 0 }}>
          <div style={s.kicker}>TRIP</div>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-ink)' }}>
            {href ? <a href={href} style={{ color: 'inherit' }}>{trip.name}</a> : trip.name}
          </div>
          {dates && <div style={{ fontSize: 12.5, color: 'var(--color-secondary)' }}>{dates}</div>}
        </div>
        <div style={s.totals}>
          <Figure label="Flights" value={trip.flightsTotal} note="paid by the company" />
          <Figure label="Expenses" value={trip.expensesTotal} note="on this trip" />
          <Figure label="Trip cost" value={trip.total} strong />
        </div>
      </div>

      {trip.flights.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--color-secondary)' }}>No flights booked for this trip.</p>
      ) : (
        <ul style={s.list}>
          {trip.flights.map(f => (
            <li key={f.id} style={{ ...s.flight, opacity: f.counted ? 1 : 0.6 }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: 600, color: 'var(--color-ink)', textDecoration: f.counted ? 'none' : 'line-through' }}>{f.route}</span>
                <span style={{ display: 'block', fontSize: 12, color: 'var(--color-secondary)' }}>
                  {f.departs ? `${dayLabel(f.departs)} ${f.departs.slice(11, 16)}` : 'Date not known'}{f.pnr ? ` · PNR ${f.pnr}` : ''}
                </span>
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Chip bg={f.counted ? '#f3f4f6' : 'var(--color-danger-bg)'} fg={f.counted ? 'var(--color-secondary)' : 'var(--color-danger-fg)'}>{STATUS[f.status] ?? f.status}</Chip>
                <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', textDecoration: f.counted ? 'none' : 'line-through' }}>{rupees(f.fare)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p style={s.note}>Flights are booked through the tool and paid by the company: they are here for the whole picture, not paid back.</p>
    </section>
  )
}

function Figure({ label, value, note, strong }: { label: string; value: number; note?: string; strong?: boolean }) {
  return (
    <div style={{ textAlign: 'right' }}>
      <div style={s.kicker}>{label.toUpperCase()}</div>
      <div style={{ fontSize: strong ? 18 : 15, fontWeight: strong ? 800 : 700, color: 'var(--color-ink)', fontVariantNumeric: 'tabular-nums' }}>{rupees(value)}</div>
      {note && <div style={{ fontSize: 11, color: 'var(--color-secondary)' }}>{note}</div>}
    </div>
  )
}

const s = {
  card: { background: '#fff', border: '1px solid var(--color-line)', borderRadius: 14, padding: '14px 16px', display: 'flex', flexDirection: 'column' as const, gap: 12 },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' as const },
  kicker: { fontSize: 10.5, fontWeight: 700, letterSpacing: 0.8, color: 'var(--color-secondary)' },
  totals: { display: 'flex', gap: 22, flexWrap: 'wrap' as const },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' as const },
  flight: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '9px 0', borderTop: '1px solid #f3f4f6', fontSize: 13 },
  note: { margin: 0, fontSize: 12, color: 'var(--color-secondary)' },
}
