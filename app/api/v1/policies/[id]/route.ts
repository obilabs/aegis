import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { queryOne, query } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { kbVisibilityForAccount } from '@/lib/kb-visibility'
import { ok, created, fail } from '@/lib/api-reply'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId, orgId } = ctx
  const { id } = await params

  try {
    // A policy this person cannot read is not found.
    const vis = await kbVisibilityForAccount(userId, { alias: 'ka', startIndex: 3 })
    const policy = await queryOne(
      `SELECT
        ka.id,
        ka.title AS name,
        ka.summary AS description,
        ka.content,
        ka.article_type AS policy_type,
        kc.name AS category,
        ka.content_version::text AS version,
        ka.status,
        ka.published_at AS effective_date,
        ka.updated_at AS review_date,
        ka.requires_acknowledgment,
        ka.acknowledgment_required_by,
        ka.tags
      FROM kb_articles ka
      LEFT JOIN kb_categories kc ON ka.category_id = kc.id
      WHERE ka.id = $1
        AND ka.organization_id = $2
        AND ka.article_type = 'policy'
        AND ka.deleted_at IS NULL
        AND ${vis.sql}`,
      [id, orgId, ...vis.params]
    )

    if (!policy) {
      return fail(404, 'not_found', 'Policy not found')
    }

    // Check if current user has acknowledged
    const ack = await queryOne(
      `SELECT id, acknowledged_at
       FROM kb_article_acknowledgments
       WHERE article_id = $1 AND user_id = $2`,
      [id, userId]
    )

    return ok({
      policy: {
        ...policy,
        userAcknowledged: !!ack,
        userAcknowledgedAt: ack?.acknowledged_at || null,
      },
    })
  } catch (error) {
    console.error('Failed to fetch policy:', error)
    return fail(500, 'internal_error', 'Failed to fetch policy')
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId, orgId } = ctx
  const { id } = await params

  try {
    // Verify the policy exists, belongs to the org and this person may read it
    const vis = await kbVisibilityForAccount(userId, { alias: 'ka', startIndex: 3 })
    const policy = await queryOne(
      `SELECT ka.id, ka.content_version, ka.requires_acknowledgment
       FROM kb_articles ka
       WHERE ka.id = $1 AND ka.organization_id = $2 AND ka.article_type = 'policy' AND ka.deleted_at IS NULL
         AND ${vis.sql}`,
      [id, orgId, ...vis.params]
    )

    if (!policy) {
      return fail(404, 'not_found', 'Policy not found')
    }

    if (!policy.requires_acknowledgment) {
      return fail(400, 'invalid_request', 'Policy does not require acknowledgment')
    }

    // Check if already acknowledged for current version
    const existing = await queryOne(
      `SELECT id FROM kb_article_acknowledgments
       WHERE article_id = $1 AND user_id = $2 AND article_version = $3`,
      [id, userId, policy.content_version]
    )

    if (existing) {
      return ok({ message: 'Already acknowledged' })
    }

    // Record acknowledgment
    const ip = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || ''
    const ua = request.headers.get('user-agent') || ''

    await query(
      `INSERT INTO kb_article_acknowledgments (article_id, user_id, ip_address, user_agent, article_version)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, userId, ip, ua, policy.content_version]
    )

    return created({ message: 'Acknowledged successfully' })
  } catch (error) {
    console.error('Failed to acknowledge policy:', error)
    return fail(500, 'internal_error', 'Failed to acknowledge policy')
  }
}
