'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import AirportDropdown from '@/app/components/AirportDropdown'
import TravellersPopover, { useDismiss } from './TravellersPopover'
import {
  displayDate, isoDay, queryProblem, travellersText, type SearchQuery,
} from '@/app/lib/book/searchQuery'
import css from './SearchBar.module.css'
import DateInput, { type DateInputHandle } from '@/app/components/date/DateInput'

// ── The results page's edit bar ──────────────────────────────────────────────
// The search, editable where it stands: trip type, from, swap, to, depart,
// return (× makes it one way), travellers and class, Search. Changes are a
// draft until Search, which hands back the whole new search; the page runs it.
// Who is travelling and the trip's purpose are not here: they change the
// policy, the trip and the passenger form, so they are changed on the search
// page (the heading row's "Change").
// ─────────────────────────────────────────────────────────────────────────────

const plusDays = (iso: string, n: number) => isoDay(n, new Date(`${iso}T00:00:00`))

// The airport box inside a field: no border of its own, the field's type size.
const airportInput: React.CSSProperties = {
  border: 'none', background: 'transparent', outline: 'none', padding: 0, width: '100%', height: '21px',
  fontSize: '15px', fontWeight: 600, color: 'var(--color-ink)', textOverflow: 'ellipsis', fontFamily: 'inherit',
}

// A date in the bar: our own calendar (app/components/date), two months, with
// the trip's other date and the route between them drawn in.
function DateField({ label, value, min, onChange, onClear, range, handleRef, onPicked }: {
  label: string
  value: string
  min: string
  onChange: (iso: string) => void
  onClear?: () => void
  range: { start: string; end: string | null; role: 'start' | 'end' }
  handleRef?: React.Ref<DateInputHandle>
  onPicked?: (iso: string) => void
}) {
  return (
    <DateInput value={value} min={min} onChange={onChange} label={label} months={2}
      range={range} rangeLabels={{ start: 'Depart', end: 'Return' }}
      onClear={onClear} clearLabel="Make it one way" handleRef={handleRef} onPicked={onPicked}
      renderTrigger={({ open, toggle }) => (
        <div className={`${css.field} ${onClear ? css.withClear : ''}`}>
          <span className={css.label}>{label}</span>
          <span className={css.value}>{displayDate(value)}</span>
          {/* The whole field opens the calendar. */}
          <button type="button" className={css.overlay} onClick={toggle} aria-haspopup="dialog" aria-expanded={open}
            aria-label={`${label}: ${displayDate(value)}. Change`} />
          {onClear && <button type="button" className={css.clear} onClick={onClear} aria-label={`Remove the ${label.toLowerCase()} date (one way)`} title="Make it one way">×</button>}
        </div>
      )} />
  )
}

export default function SearchEditBar({ query, busy, onSearch }: {
  query: SearchQuery
  busy: boolean
  onSearch: (next: SearchQuery) => void
}) {
  const [draft, setDraft] = useState<SearchQuery>(query)
  const [problem, setProblem] = useState('')
  const [paxOpen, setPaxOpen] = useState(false)
  const paxRef = useRef<HTMLDivElement>(null)
  const returnRef = useRef<DateInputHandle>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const closePax = useCallback(() => setPaxOpen(false), [])
  useDismiss(paxRef, paxOpen, closePax)
  const [tripOpen, setTripOpen] = useState(false)
  const tripRef = useRef<HTMLDivElement>(null)
  const closeTrip = useCallback(() => setTripOpen(false), [])
  useDismiss(tripRef, tripOpen, closeTrip)

  // A search run from elsewhere (arrival, Back) resets the draft to it.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(query); setProblem('') }, [query])

  // The bar's height, for whatever sticks below it (the results' filters).
  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const ro = new ResizeObserver(() => root.style.setProperty('--book-bar-h', `${el.offsetHeight}px`))
    ro.observe(el)
    return () => { ro.disconnect(); root.style.removeProperty('--book-bar-h') }
  }, [])

  const set = (patch: Partial<SearchQuery>) => { setDraft(d => ({ ...d, ...patch })); setProblem('') }
  const today = isoDay()

  function submit(e: React.FormEvent) {
    e.preventDefault()
    setPaxOpen(false)
    const wrong = queryProblem(draft, today)
    if (wrong) { setProblem(wrong); return }
    onSearch(draft)
  }

  return (
    <div ref={wrapRef} className={css.wrap}>
      <form className={css.bar} onSubmit={submit} aria-label="Change the search">
        {/* Trip type: a small menu in the bar's own style (a native select's
            list was cramped and looked like a different app). */}
        <div ref={tripRef} className={css.tripCell} style={{ position: 'relative', display: 'grid' }}>
          <button type="button" className={`${css.field} ${css.trip}`} aria-haspopup="menu" aria-expanded={tripOpen}
            onClick={() => setTripOpen(o => !o)}>
            <span className={css.label}>Journey</span>
            <span className={css.value}>{draft.returnDate ? 'Round trip' : 'One way'}</span>
          </button>
          {tripOpen && (
            <div className={`${css.pop} ${css.tripPop}`} role="menu" aria-label="Trip type">
              {([
                { key: 'oneway', label: 'One way', sub: 'A single flight' },
                { key: 'return', label: 'Round trip', sub: 'Out and back, two dates' },
              ] as const).map(o => {
                const on = (o.key === 'return') === !!draft.returnDate
                return (
                  <button key={o.key} type="button" role="menuitemradio" aria-checked={on}
                    className={`${css.tripOption} ${on ? css.tripOptionOn : ''}`}
                    onClick={() => {
                      if (!on) set({ returnDate: o.key === 'return' ? plusDays(draft.departDate, 2) : null })
                      setTripOpen(false)
                    }}>
                    <span className={css.tripRadio} aria-hidden="true" />
                    <span><b>{o.label}</b><small>{o.sub}</small></span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className={css.field}>
          <span className={css.label}>From</span>
          <AirportDropdown value={draft.origin} onChange={origin => set({ origin })} exclude={draft.destination}
            dropdownStyle={airportInput} display="short" />
        </div>
        <button type="button" className={css.swap} aria-label="Swap origin and destination" title="Swap"
          onClick={() => set({ origin: draft.destination, destination: draft.origin })}>⇄</button>
        <div className={css.field}>
          <span className={css.label}>To</span>
          <AirportDropdown value={draft.destination} onChange={destination => set({ destination })} exclude={draft.origin}
            dropdownStyle={airportInput} display="short" />
        </div>

        <DateField label="Depart" value={draft.departDate} min={today}
          range={{ start: draft.departDate, end: draft.returnDate, role: 'start' }}
          onChange={departDate => set({
            departDate,
            // A return before the new departure moves with it.
            returnDate: draft.returnDate && draft.returnDate < departDate ? departDate : draft.returnDate,
          })}
          // A round trip: the return's calendar opens next, as on booking sites.
          onPicked={() => { if (draft.returnDate) returnRef.current?.open() }} />
        {draft.returnDate ? (
          <DateField label="Return" value={draft.returnDate} min={draft.departDate} handleRef={returnRef}
            range={{ start: draft.departDate, end: draft.returnDate, role: 'end' }}
            onChange={returnDate => set({ returnDate })} onClear={() => set({ returnDate: null })} />
        ) : (
          <button type="button" className={css.field} onClick={() => set({ returnDate: plusDays(draft.departDate, 2) })}>
            <span className={css.label}>Return</span>
            <span className={`${css.value} ${css.valueMuted}`}>Add return</span>
          </button>
        )}

        <div ref={paxRef} className={`${css.paxCell}`} style={{ position: 'relative', display: 'grid' }}>
          <button type="button" className={css.field} aria-expanded={paxOpen} aria-haspopup="dialog" onClick={() => setPaxOpen(o => !o)}>
            <span className={css.label}>Travellers &amp; class</span>
            <span className={css.value}>{travellersText(draft)} · {draft.cabin}</span>
          </button>
          {paxOpen && (
            <TravellersPopover
              value={{ adult: draft.adult, child: draft.child, infant: draft.infant }}
              onChange={t => set(t)}
              cabin={draft.cabin} onCabin={cabin => set({ cabin })}
              onDone={closePax}
            />
          )}
        </div>

        <button type="submit" className={css.go} disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
      </form>
      {problem && <p className={css.problem} role="alert">{problem}</p>}
    </div>
  )
}
