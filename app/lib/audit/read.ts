import { db } from '@/app/lib/db'
import * as audit from '@/app/lib/repositories/audit'
import { describe, type Described } from './describe'
import type { AuditViewer } from './view'
import type { ParsedQuery } from './query'

// ── One page of the audit trail, ready for the screen or a CSV ───────────────
// Search terms are resolved to the records and people they name, the rows are
// read under the caller's own scope (the database decides what they may see),
// and each row gets its sentence from today's names.
// ─────────────────────────────────────────────────────────────────────────────

export interface AuditView extends Omit<audit.AuditRow, 'cursor_at'>, Described {
  client_name: string | null
  tmc_name: string | null
}

// The filter as the database sees it: the TMC filter is the platform's alone
// (a TMC reads its own trail), and a search becomes the records and people it
// names. The list and the category counts use the same one.
export async function filterFor(viewer: AuditViewer, q: ParsedQuery): Promise<audit.AuditFilter> {
  const filter: audit.AuditFilter = { ...q.filter }
  if (viewer.kind === 'tmc') filter.tmcId = null
  if (q.search) filter.search = await audit.resolveSearch(db, q.search)
  return filter
}

// After q.cursor when there is one (the export's batches), else at q.page.
export async function readPage(
  viewer: AuditViewer, q: ParsedQuery, limit: number, resolved?: audit.AuditFilter,
): Promise<{ entries: AuditView[]; nextCursor: string | null }> {
  const filter = resolved ?? await filterFor(viewer, q)
  const at = q.cursor ? { cursor: q.cursor } : { offset: (q.page - 1) * limit }

  const rows = await audit.browse(db, filter, at, limit + 1, viewer.kind === 'tmc' ? viewer.tmcId : null)
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  const nextCursor = rows.length > limit && last ? `${last.cursor_at}|${last.seq}` : null

  const names = await audit.namesFor(db, {
    people: page.flatMap(r => [r.user_id, r.subject_employee_id]).filter((x): x is string => !!x),
    clients: page.map(r => r.client_id).filter((x): x is string => !!x),
    tmcs: page.map(r => r.tmc_id).filter((x): x is string => !!x),
  }, viewer.kind === 'platform')

  const entries = page.map(row => {
    const r: Omit<audit.AuditRow, 'cursor_at'> & { cursor_at?: string } = { ...row }
    delete r.cursor_at
    return {
    ...r,
    ...describe(r, names),
    client_name: r.client_id ? names.clients[r.client_id] ?? null : null,
    tmc_name: r.tmc_id ? names.tmcs[r.tmc_id] ?? null : null,
    }
  })
  return { entries, nextCursor }
}
