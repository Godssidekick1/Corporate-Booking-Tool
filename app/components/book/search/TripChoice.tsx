'use client'

import { useEffect, useState } from 'react'
import type { TripChoice as Choice } from '@/app/components/TripPicker'

// ── Which trip a booking goes into ───────────────────────────────────────────
// The first question on the flight search (user, 2026-12-09): is this booking
// on its own, part of a trip already planned, or the start of a new trip? The
// same choice for one's own booking and for a colleague's (travellerId and
// travellerName given: their trips, never mixed with the booker's). Coming
// from a trip's "+ Add flight", that trip is already chosen and can be
// changed here.
//
// A new trip is only named here; it is created when the search starts
// (resolveTrip), so abandoning the choice leaves no empty trip behind. Only
// trips still being planned (open or active) take another booking.
// ─────────────────────────────────────────────────────────────────────────────

interface TripRow { id: string; name: string | null; status: string; travel_date: string | null }

export default function TripChoice({ value, onChange, travellerId, travellerName }: {
  value: Choice
  onChange: (choice: Choice) => void
  // Booking for a colleague: whose trips. Omitted: the signed-in person's own.
  travellerId?: string
  travellerName?: string
}) {
  const [trips, setTrips] = useState<TripRow[] | null>(null)
  const [more, setMore] = useState(false)
  const whose = travellerName ? `${travellerName.split(' ')[0] || travellerName}'s` : 'your'

  useEffect(() => {
    let live = true
    const q = travellerId ? `&travellerId=${encodeURIComponent(travellerId)}` : ''
    fetch(`/api/trips?page=1${q}`).then(r => r.json())
      .then(d => {
        if (!live) return
        setTrips(d.ok ? (d.trips as TripRow[]).filter(t => t.status === 'open' || t.status === 'active') : [])
        setMore(d.ok && d.totalPages > 1)
      })
      .catch(() => { if (live) setTrips([]) })
    return () => { live = false }
  }, [travellerId])

  // A trip chosen elsewhere (+ Add flight) that is not in the first page of
  // open trips still shows by name.
  const chosen = value.kind === 'existing' ? trips?.find(t => t.id === value.id) : undefined
  const options: { kind: Choice['kind']; label: string }[] = [
    { kind: 'none', label: 'Just this booking' },
    { kind: 'existing', label: 'Add to a trip' },
    { kind: 'new', label: 'Start a new trip' },
  ]

  return (
    <div style={s.wrap} role="group" aria-label="Which trip is this for?">
      <div style={s.head}>
        <span style={s.label}>Which trip is this for?</span>
        {travellerName && <span style={s.whose}>{travellerName}&apos;s trips</span>}
      </div>
      <div style={s.segment}>
        {options.map(o => (
          <button key={o.kind} type="button" aria-pressed={value.kind === o.kind}
            onClick={() => {
              if (o.kind === value.kind) return
              if (o.kind === 'none') onChange({ kind: 'none' })
              else if (o.kind === 'new') onChange({ kind: 'new', name: '' })
              else onChange(trips && trips.length ? { kind: 'existing', id: trips[0].id } : { kind: 'existing', id: '' })
            }}
            style={{ ...s.segBtn, ...(value.kind === o.kind ? s.segOn : {}) }}>
            {o.label}
          </button>
        ))}
      </div>

      {value.kind === 'existing' && (
        trips === null ? <span style={s.note}>Loading {whose} trips…</span>
        : trips.length === 0 && !value.id ? (
          <span style={s.note}>
            {travellerName ? `${whose[0].toUpperCase()}${whose.slice(1)}` : 'You have'} no trips being planned.{' '}
            <button type="button" style={s.link} onClick={() => onChange({ kind: 'new', name: '' })}>Start a new trip</button>
          </span>
        ) : (
          <select value={value.id} onChange={e => onChange({ kind: 'existing', id: e.target.value })} aria-label="Trip" style={s.input}>
            {!chosen && value.id && <option value={value.id}>The trip you started from</option>}
            {!value.id && <option value="">Choose a trip…</option>}
            {trips.map(t => (
              <option key={t.id} value={t.id}>
                {t.name || 'Untitled trip'}{t.travel_date ? ` · ${new Date(t.travel_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}
              </option>
            ))}
          </select>
        )
      )}
      {value.kind === 'existing' && more && <span style={s.note}>{whose[0].toUpperCase() + whose.slice(1)} most recent trips. Older ones are on the trips page.</span>}

      {value.kind === 'new' && (
        <input autoFocus value={value.name} onChange={e => onChange({ kind: 'new', name: e.target.value })} maxLength={120}
          placeholder="Name the trip, e.g. Mumbai client visit" aria-label="New trip name" style={s.input} />
      )}
      <span style={s.note}>
        {value.kind === 'none' && 'A booking on its own, in My trips under its own name.'}
        {value.kind === 'existing' && value.id && 'The flight joins this trip: its dates, approvals and claims stay together.'}
        {value.kind === 'new' && `The trip is created when you search, in ${whose} My trips.`}
      </span>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px', marginBottom: 12, background: '#F9FAFB', border: '1px solid #E5E7EB', borderRadius: 10 },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
  label: { fontSize: 12.5, fontWeight: 700, color: '#111827' },
  whose: { fontSize: 12, fontWeight: 600, color: '#4338CA' },
  segment: { display: 'inline-flex', flexWrap: 'wrap', alignSelf: 'flex-start', border: '1px solid #D1D5DB', borderRadius: 8, overflow: 'hidden', background: '#fff' },
  segBtn: { height: 34, padding: '0 14px', fontSize: 13, fontWeight: 500, color: '#374151', background: '#fff', border: 0, borderRight: '1px solid #E5E7EB', cursor: 'pointer' },
  segOn: { background: '#000835', color: '#fff', fontWeight: 600 },
  input: { height: 38, padding: '0 10px', fontSize: 13.5, color: '#111827', background: '#fff', border: '1px solid #D1D5DB', borderRadius: 8, maxWidth: 420, width: '100%' },
  note: { fontSize: 12, color: '#6B7280', lineHeight: 1.5 },
  link: { background: 'none', border: 0, padding: 0, color: '#000835', fontWeight: 600, textDecoration: 'underline', cursor: 'pointer', font: 'inherit' },
}
