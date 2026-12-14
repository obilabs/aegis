/**
 * The two guards of the recovery routes (lib/recovery.ts):
 *
 *   requireRecoverySession: the recovery account's own session, the only
 *     caller of its three powers. Read with getSessionIncludingRecovery,
 *     since auth.api.getSession answers null for it everywhere else. Core
 *     checks the session again in each power (live, completed with a second
 *     factor, account active).
 *   requireOwner: an active owner (core_account_holds_owner), who sets up,
 *     removes and replaces the recovery account. An admin is not enough.
 */
import { NextResponse } from 'next/server'
import { getSessionIncludingRecovery } from '@/lib/auth'
import { requireUser, type AccessContext } from '@/lib/access'
import { guardRefusal } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { isDatabaseUnavailable } from '@/lib/db-availability'
import { getOrgId } from '@/lib/org'

export interface RecoveryContext {
  accountId: string
  email: string
  orgId: string
  /** The recovery session (core auth_sessions.id) each power takes. */
  sessionId: string
}

const busy = () => guardRefusal(503, 'unavailable', 'The service is busy. Try again shortly.')

export async function requireRecoverySession(request: Request): Promise<RecoveryContext | NextResponse> {
  try {
    const session = await getSessionIncludingRecovery({ headers: request.headers })
    if (!session?.session?.id) return guardRefusal(401, 'unauthorized', 'Unauthorized')
    const r = await pool.query<{ ok: boolean }>(
      `SELECT core_account_holds_recovery($1::uuid) AND a.status = 'active' AS ok
         FROM accounts a WHERE a.id = $1`,
      [session.user.id],
    )
    if (r.rows[0]?.ok !== true) return guardRefusal(403, 'forbidden', 'Only the emergency account may do this.')
    return { accountId: session.user.id, email: session.user.email, orgId: await getOrgId(), sessionId: session.session.id }
  } catch (err) {
    if (isDatabaseUnavailable(err)) return busy()
    throw err
  }
}

export async function requireOwner(request: Request): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const r = await pool.query<{ owner: boolean }>(
    `SELECT core_account_holds_owner($1::uuid) AND status = 'active' AS owner FROM accounts WHERE id = $1`,
    [ctx.userId],
  )
  return r.rows[0]?.owner === true ? ctx : guardRefusal(403, 'forbidden', 'Only an owner may do this.')
}
