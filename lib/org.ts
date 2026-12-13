import { pool } from '@/lib/db'
import { auth } from '@/lib/auth'
import type { Session } from '@/lib/auth'

// Single-tenant: cache the one organization ID in memory
let cachedOrgId: string | null = null

/**
 * Get the organization ID for this single-tenant instance.
 * Queries once and caches in memory for the lifetime of the process.
 */
export async function getOrgId(): Promise<string> {
  if (cachedOrgId) return cachedOrgId

  // Single-tenant: there must be exactly ONE organization. ORDER BY created_at
  // makes this deterministic if a stray row ever appears — the original
  // setup org (oldest) always wins, so a rogue org can't poison identity
  // resolution for the whole instance (audit 2026-07-26).
  const result = await pool.query(
    'SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1'
  )

  if (result.rows.length === 0) {
    throw new Error('No organization found. Run the setup wizard first.')
  }

  cachedOrgId = result.rows[0].id as string
  return cachedOrgId!
}

/**
 * The account id for an email in this organization (deleted accounts never
 * match). The session already carries the account id (Better Auth's user
 * model is `accounts`); this is for callers that only have an email.
 */
export async function getUserId(email: string): Promise<string> {
  const orgId = await getOrgId()
  const result = await pool.query(
    `SELECT id FROM accounts
      WHERE organization_id = $1 AND lower(email) = lower($2) AND status <> 'deleted'
      LIMIT 1`,
    [orgId, email]
  )
  if (result.rows.length === 0) {
    throw new Error(`No account found for ${email}. Contact an administrator.`)
  }
  return result.rows[0].id as string
}

/**
 * Authenticate a request and resolve all identity context in one call.
 *
 * Returns the Better Auth session, the account id (session.user.id: Better
 * Auth's user model is the core `accounts` table) and the organization id,
 * or null if the request is not authenticated.
 */
export async function getAuthContext(request: Request): Promise<{
  session: Session
  userId: string
  orgId: string
} | null> {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) return null

  const orgId = await getOrgId()
  const userId = session.user.id

  return { session, userId, orgId }
}
