import { auth } from '@/lib/auth'
import { toNextJsHandler } from 'better-auth/next-js'
import { logAuthEvent, getClientIp } from '@/lib/audit'
import { getUserId } from '@/lib/org'
import { CLIENT_ADDRESS_HEADER, clientAddress } from '@/lib/sign-in'

/**
 * Better Auth catch-all route.
 *
 * Auth-foundations Phase 1 (D8) consolidated credential-lifecycle audit
 * into Better Auth's `hooks.after` middleware in `lib/auth.ts` — except
 * for sign-out. By the time hooks.after runs Better Auth has already
 * cleared the session row, and `hooks.before` doesn't expose the runtime
 * user-session via `ctx.context.session` (that field is the framework's
 * session config, not the request session).
 *
 * The reliable path for sign-out is here: capture session info from the
 * request cookie BEFORE delegating to Better Auth, then emit the audit
 * row only if the response is 200. Rejected sign-outs (CSRF / bad
 * Content-Type) come back non-200 and skip the emit.
 *
 * 2026-04-26: removed the sign-in and sign-in failure emitters (those are now
 * in hooks.after); kept sign-out here for the reasons above.
 */

const handler = toNextJsHandler(auth)

/**
 * The request with the caller's address set from the trusted proxy hop
 * (lib/sign-in.ts clientAddress), replacing anything the caller sent in that
 * header. The throttle and Better Auth's rate limit read only this.
 */
function withClientAddress(request: Request): Request {
  const headers = new Headers(request.headers)
  headers.delete(CLIENT_ADDRESS_HEADER)
  const address = clientAddress(request.headers)
  if (address) headers.set(CLIENT_ADDRESS_HEADER, address)
  return new Request(request, { headers })
}

/**
 * Better Auth's admin plugin is not installed: roles are given in Settings >
 * Users by an owner or admin, and blocking is the account status. Its paths
 * (/api/auth/admin/*) are refused outright rather than looking missing, so
 * an old client gets a clear answer.
 */
function refuseRetiredAdminApi(pathname: string): Response | null {
  if (!/^\/api\/auth\/admin(\/|$)/.test(pathname)) return null
  return Response.json(
    { error: 'Roles are given in Settings > Users by an owner or admin.' },
    { status: 403 },
  )
}

export async function GET(request: Request) {
  return refuseRetiredAdminApi(new URL(request.url).pathname) ?? handler.GET(withClientAddress(request))
}

export async function POST(request: Request) {
  const url = new URL(request.url)
  const path = url.pathname
  const retired = refuseRetiredAdminApi(path)
  if (retired) return retired

  // Capture session info BEFORE Better Auth deletes it (sign-out only).
  let signOutSession: { userId: string; email: string } | null = null
  if (path.endsWith('/sign-out')) {
    try {
      const session = await auth.api.getSession({ headers: new Headers(request.headers) })
      if (session) {
        const resolvedUserId = await getUserId(session.user.email).catch(() => session.user.id)
        signOutSession = { userId: resolvedUserId, email: session.user.email }
      }
    } catch {
      // No valid session — nothing to audit. (Letting Better Auth handle
      // the response; it'll likely 401.)
    }
  }

  const response = await handler.POST(withClientAddress(request))

  // Sign-out: audit only on a successful response.
  if (path.endsWith('/sign-out') && signOutSession && response.status === 200) {
    const headers = new Headers(request.headers)
    logAuthEvent({
      userId: signOutSession.userId,
      email: signOutSession.email,
      action: 'auth.sign_out',
      actorIp: getClientIp(headers),
      success: true,
      userAgent: headers.get('user-agent'),
    })
  }

  return response
}
