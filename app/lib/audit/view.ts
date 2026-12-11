import { db } from '@/app/lib/db'
import { currentUser } from '@/app/lib/auth/session'
import { requireTmcPermission } from '@/app/lib/permissions/requireTmcPermission'

// ── Who may read the audit trail, and what they asked for ────────────────────
// Two readers (user, 2026-12-11):
//   platform  a platform admin: everything, every TMC and company
//   tmc       a holder of view_audit: their TMC and its clients. TMC admins
//             only for now (view_audit is adminOnly in permissionKeys.ts), any
//             number of them; when counsellor roles arrive it can be granted.
// What each sees is enforced by the database's read policy (app_audit_read);
// this decides only whether the screen opens at all, and which extras apply
// (the TMC filter for the platform, network details for the TMC's own staff).
// ─────────────────────────────────────────────────────────────────────────────

export type AuditViewer = { kind: 'platform' } | { kind: 'tmc'; tmcId: string }

export async function auditViewer(): Promise<AuditViewer | null> {
  const me = await currentUser()
  if (!me) return null
  if (me.isPlatformAdmin) return { kind: 'platform' }
  const check = await requireTmcPermission(db, me.id, 'view_audit')
  return check.authorized && check.tmcId ? { kind: 'tmc', tmcId: check.tmcId } : null
}

