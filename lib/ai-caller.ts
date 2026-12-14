/**
 * Who is calling an AI assistant route, and what they may see.
 *
 * The AI chat routes take a session or an API key. A session behaves as it
 * always has: the account's own sessions, and every session for an
 * administrator (or staff, where the route says so).
 *
 * A key goes through checkScope like every other v1 route: it needs
 * `ai:write` (core has no AI read permission, so the reads require it too,
 * without the action headers), and a vendor key's writes need the action
 * headers. What a key sees comes from the key's own scopes, which for a
 * personal key are already cut to its owner's role (validateApiRequest):
 * only a key holding `admin:full` sees other people's sessions. An
 * organization key's userId is the admin who issued it; that admin's role
 * never widens what the key sees.
 */

import { NextRequest, NextResponse } from 'next/server'
import { hasPermission } from '@obilabs/core'
import { asCoreError, fail } from '@/lib/api-reply'
import { isAdminRequest, isStaffRequest } from '@/lib/access'
import { queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { validateApiRequest } from '@/lib/api-auth'
import { checkRateLimit, recordApiKeyUsage } from '@/lib/api-keys'
import { checkScope } from '@/lib/require-scope'

export interface AiCaller {
  userId: string
  orgId: string
  apiKeyId?: string
  /**
   * May the caller see and act on other people's chat sessions? `admin` for
   * the routes an administrator may use on any session, `staff` for the ones
   * technicians may too. A key needs `admin:full` for either.
   */
  seesOthers: (level: 'admin' | 'staff') => Promise<boolean>
}

export async function authenticateAiCaller(
  request: NextRequest,
  opts: { readOnly?: boolean } = {},
): Promise<AiCaller | NextResponse> {
  const session = await getAuthContext(request)
  if (session) {
    return {
      userId: session.userId,
      orgId: session.orgId,
      seesOthers: (level) => (level === 'admin' ? isAdminRequest(request) : isStaffRequest(request)),
    }
  }

  const key = await validateApiRequest(request)
  if (key instanceof NextResponse) return fail(401, 'unauthorized', 'Unauthorized')

  const scoped = await checkScope(request, key, 'ai:write', { readOnly: opts.readOnly })
  if (scoped instanceof NextResponse) return asCoreError(scoped)

  if (key.keyId) {
    const keyRow = await queryOne<{ rate_limit: number }>(
      'SELECT rate_limit_per_minute AS rate_limit FROM api_keys WHERE id = $1',
      [key.keyId],
    )
    if (!checkRateLimit(key.keyId, keyRow?.rate_limit ?? 0)) {
      return fail(429, 'rate_limited', 'Rate limit exceeded')
    }
    recordApiKeyUsage(key.keyId).catch(() => {})
  }

  const admin = hasPermission(key.permissions, 'admin:full')
  return {
    userId: key.userId,
    orgId: key.orgId,
    apiKeyId: key.keyId,
    seesOthers: async () => admin,
  }
}
