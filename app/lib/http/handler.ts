import type { NextRequest } from 'next/server'
import { Unauthenticated } from '@/app/lib/auth/session'
import { randomUUID } from 'node:crypto'
import { runAsRequest, asSystem, setRequestFacts, requestFacts } from '@/app/lib/db'
import { recordDenied, recordStandalone } from '@/app/lib/audit/record'
import { clientIp } from '@/app/lib/auth/request'

// ── route() ──────────────────────────────────────────────────────────────────
// NOTE THE FILENAME. This lives in app/, where Next treats any file called
// route.ts as a route handler; named route.ts it registered /lib/http as an
// endpoint and failed the build's type check. Never name a helper here
// route.ts, page.tsx or layout.tsx.
//
// Every API handler is wrapped in this:
//
//   export const GET = route(async (req, { params }: Ctx) => { … })
//
// 1. CROSS-SITE WRITES ARE REFUSED. The session is a cookie, so any site the
//    user visits could otherwise POST here with it attached. SameSite=Lax
//    already stops most of that. This is the second lock: an unsafe method
//    from another site is answered 403 before the handler runs. Decided from
//    the Fetch Metadata header browsers send (Sec-Fetch-Site), falling back to
//    Origin. A request with neither is not from a browser (curl, a server)
//    and carries no ambient cookie to abuse.
//
// 2. requireUser() throws Unauthenticated when there is no session. That
//    becomes the 401 every route used to write out by hand.
//
// 3. Anything else unexpected becomes a JSON 500 rather than Next's empty 500
//    body, which every client here would fail to parse. Repositories THROW on
//    database failure (see app/lib/db/errors.ts). The throw is logged with the
//    method and path, and answered with a generic message. PostgreSQL's own
//    text is not sent to the browser; it can name tables, columns and
//    constraint internals. The errors a route SHOULD handle, constraint
//    violations that are the user's mistake, it catches itself with
//    isConstraint() before this.
//
// 4. EACH REQUEST STARTS SEEING NO TENANT'S ROWS (row-level security,
//    app/lib/db/context.ts). Signing in narrows it to the caller's tenant.
//    A route that serves people before anyone is known -- sign-in, password
//    links, the public ticket link, the provisioning hook -- is declared
//    route(handler, { scope: 'system' }), and is reviewed as such.
//
// 5. EVERY REQUEST GETS AN ID, and its address and browser are noted, for the
//    audit trail (app/lib/audit/record.ts): the entries one click writes share
//    the id. Who is acting is added when they are known (currentUser()).
// ─────────────────────────────────────────────────────────────────────────────

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function isCrossSite(req: NextRequest): boolean {
  if (!UNSAFE.has(req.method)) return false
  const site = req.headers.get('sec-fetch-site')
  if (site) return site !== 'same-origin' && site !== 'none'
  const origin = req.headers.get('origin')
  if (!origin) return false
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  try {
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

export interface RouteOptions {
  // 'system': the handler sees every tenant. Only for routes that must work
  // before anyone is signed in.
  scope?: 'request' | 'system'
}

// Filters are recorded by name and value; anything that looks like a secret
// or a contact detail is left out by recordStandalone's scrub.
async function recordExport(req: NextRequest, res: Response): Promise<void> {
  const { actorId } = requestFacts()
  const rows = Number(res.headers.get('x-row-count'))
  await recordStandalone('data.exported', {
    entityType: 'export', entityId: actorId ?? '00000000-0000-0000-0000-000000000000',
    metadata: {
      route: req.nextUrl.pathname,
      filters: Object.fromEntries([...req.nextUrl.searchParams].slice(0, 20).map(([k, v]) => [k, v.slice(0, 100)])),
      rows: Number.isFinite(rows) && res.headers.has('x-row-count') ? rows : null,
      file: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? null,
    },
  })
}

export function route<Ctx = unknown>(
  handler: (req: NextRequest, ctx: Ctx) => Promise<Response>,
  options: RouteOptions = {}
): (req: NextRequest, ctx: Ctx) => Promise<Response> {
  const scoped = options.scope === 'system' ? asSystem : runAsRequest
  return async function wrapped(req: NextRequest, ctx: Ctx): Promise<Response> {
    if (isCrossSite(req)) {
      return Response.json({ error: 'Cross-site request refused' }, { status: 403 })
    }
    try {
      return await scoped(async () => {
        setRequestFacts({ requestId: randomUUID(), ip: clientIp(req), userAgent: req.headers.get('user-agent')?.slice(0, 400) ?? null })
        const res = await handler(req, ctx)
        // A refused request, recorded here once for every route (aggregated:
        // app/lib/audit/record.ts). Only for someone signed in.
        if (res.status === 403) await recordDenied(`${req.method} ${req.nextUrl.pathname}`, 'forbidden')
        // Every file of data that leaves the system, from any route: who, which
        // export, with which filters, how many rows (DPDP: who saw what).
        if (res.ok && /text\/csv/i.test(res.headers.get('content-type') ?? '')) await recordExport(req, res)
        return res
      })
    } catch (err) {
      if (err instanceof Unauthenticated) {
        return Response.json({ error: 'Not authenticated' }, { status: 401 })
      }
      console.error(`[route] ${req.method} ${req.nextUrl.pathname} failed`, err)
      return Response.json(
        { error: 'Something went wrong on our side. Please try again.' },
        { status: 500 }
      )
    }
  }
}
