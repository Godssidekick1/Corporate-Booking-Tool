import type { QueueFilter } from '@/app/lib/repositories/approvals'

// ── The approver's queue: what was asked for ─────────────────────────────────
// Reads the queue's search, filters and sort from the URL, and the two times
// they are measured against. Itineraries store each departure as the
// airport's own wall-clock time ("2026-11-23T06:10:00"), so "now" is written
// the same way, in India's time (the product is India-only today).
// Anything unrecognised is ignored rather than refused: a stale link still
// opens the queue.
// ─────────────────────────────────────────────────────────────────────────────

const IST_MS = 5.5 * 60 * 60 * 1000
const SOON_MS = 48 * 60 * 60 * 1000

export const localIst = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 19)

export function queueFilter(sp: URLSearchParams, nowMs = Date.now()): QueueFilter {
  const q = (sp.get('q') ?? '').trim().slice(0, 100)
  const verdict = sp.get('verdict')
  const kind = sp.get('kind')
  const when = sp.get('when')
  const sort = sp.get('sort')
  return {
    q: q || undefined,
    verdict: verdict === 'green' || verdict === 'amber' || verdict === 'red' ? verdict : undefined,
    kind: kind === 'booking' || kind === 'trip' ? kind : undefined,
    when: when === 'soon' || when === 'departed' || when === 'upcoming' ? when : undefined,
    sort: sort === 'departing' || sort === 'newest' ? sort : 'waiting',
    now: localIst(nowMs),
    soon: localIst(nowMs + SOON_MS),
  }
}
