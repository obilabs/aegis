import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { auth } from '@/lib/auth'
import { pool, queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

/**
 * GET /api/v1/banners
 * Returns which banners the current user should see.
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()

  try {
    // Get user's dismissed banners
    const user = await queryOne<{ dismissed_banners: string[] }>(
      `SELECT pr.dismissed_banners
         FROM accounts ac
         JOIN aegis_account_preferences pr ON pr.account_id = ac.id
        WHERE ac.organization_id = $1 AND lower(ac.email) = lower($2) AND ac.status <> 'deleted'`,
      [orgId, session.user.email]
    )
    const dismissed = user?.dismissed_banners || []

    const banners: { id: string; type: string; title: string; description: string; link?: string; linkText?: string }[] = []

    // Welcome policy review banner
    if (!dismissed.includes('welcome_policy_review')) {
      // Only show if policies exist
      const policyCount = await queryOne<{ count: string }>(
        `SELECT COUNT(*) as count FROM kb_articles
         WHERE organization_id = $1
           AND requires_acknowledgment = true
           AND status = 'published'
           AND is_deleted = false`,
        [orgId]
      )
      if (parseInt(policyCount?.count || '0', 10) > 0) {
        banners.push({
          id: 'welcome_policy_review',
          type: 'info',
          title: 'Welcome! Review your organization\'s policies',
          description: 'Take a few minutes to read and acknowledge the important policies that apply to your role.',
          link: '/portal/kb/policies-procedures',
          linkText: 'View Policies',
        })
      }
    }

    return pageOf(banners, q)
  } catch (error) {
    console.error('Banners fetch failed:', error)
    return pageOf([], q)
  }
}

/**
 * POST /api/v1/banners
 * Dismiss a banner by ID.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePermission(request, 'settings:write')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()

  try {
    const { banner_id } = await request.json()
    if (!banner_id || typeof banner_id !== 'string') {
      return fail(400, 'invalid_request', 'banner_id required')
    }

    await pool.query(
      `INSERT INTO aegis_account_preferences AS pr (account_id, dismissed_banners)
       SELECT ac.id, ARRAY[$1::text]
         FROM accounts ac
        WHERE ac.organization_id = $2
          AND lower(ac.email) = lower($3)
          AND ac.status <> 'deleted'
       ON CONFLICT (account_id) DO UPDATE
          SET dismissed_banners = array_append(pr.dismissed_banners, $1::text),
              updated_at = NOW()
        WHERE NOT ($1::text = ANY(pr.dismissed_banners))`,
      [banner_id, orgId, session.user.email]
    )

    return ok({ success: true })
  } catch (error) {
    console.error('Banner dismiss failed:', error)
    return serverError('Failed to dismiss banner', error)
  }
}
