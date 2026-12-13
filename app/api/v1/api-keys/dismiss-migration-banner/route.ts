/**
 * POST /api/v1/api-keys/dismiss-migration-banner
 *
 * Admin acknowledges the org-wide "verify your migrated scopes"
 * banner. Stamps `aegis_organization_details.migration_banner_dismissed_at` so the
 * banner stops rendering for everyone in the org. Per-key `migrated_at`
 * flags are untouched — admins still verify scopes per key via the
 * PATCH route with `acknowledge_migration: true`.
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { fail, ok, serverError } from '@/lib/api-reply'

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }
    const { session, orgId } = ctx
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const row = await queryOne<{ migration_banner_dismissed_at: string }>(
      `INSERT INTO aegis_organization_details (organization_id, migration_banner_dismissed_at)
       VALUES ($1, NOW())
       ON CONFLICT (organization_id) DO UPDATE
          SET migration_banner_dismissed_at = NOW()
       RETURNING migration_banner_dismissed_at`,
      [orgId],
    )

    return ok({
      dismissedAt: row?.migration_banner_dismissed_at ?? null,
    })
  } catch (error) {
    console.error('Failed to dismiss migration banner:', error)
    return serverError('Failed to dismiss banner', error)
  }
}
