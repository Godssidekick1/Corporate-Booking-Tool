import { db, asSystem } from '@/app/lib/db'
import * as audit from '@/app/lib/repositories/audit'

// ── Sealing the audit trail, on the server's own timer ───────────────────────
// Each complete day of the log is sealed (20261211000000_audit_checkpoints)
// soon after it ends: the database decides when a day is complete (15 minutes
// past midnight, India time, and no older transaction still open), so the
// timer only has to ask often enough. Every 15 minutes, and 60 s after start,
// which also catches up on days missed while the server was down. Several
// servers are safe: sealing takes a lock. Like the escalation sweep
// (approval-engine/escalationTimer.ts), nothing for a host to schedule.
// `npm run audit:seal` seals by hand; `npm run audit:verify` checks.
// ─────────────────────────────────────────────────────────────────────────────

export function startSealTimer(everyMinutes = 15): { stop: () => void } {
  const every = Math.max(1, everyMinutes) * 60_000
  let running = false
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = (ms: number) => {
    if (stopped) return
    timer = setTimeout(tick, ms)
    timer.unref?.()
  }

  async function tick() {
    if (running) return schedule(every)
    running = true
    try {
      const sealed = await asSystem(() => audit.sealDue(db))
      if (sealed) console.info('[audit] sealed', sealed, sealed === 1 ? 'day' : 'days')
    } catch (err) {
      console.error('[audit] sealing failed; trying again at the next tick', err)
    } finally {
      running = false
      schedule(every)
    }
  }

  schedule(60_000)
  return { stop: () => { stopped = true; if (timer) clearTimeout(timer) } }
}
