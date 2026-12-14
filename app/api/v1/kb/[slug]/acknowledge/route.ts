import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { kbVisibilityForAccount } from '@/lib/kb-visibility'
import { ok, fail } from '@/lib/api-reply'

/**
 * POST /api/v1/kb/[slug]/acknowledge
 * Records that the current user has read and understood a policy article.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { slug } = await params
  const { userId, orgId } = ctx

  try {
    // Find the article (only if this person may read it) and verify it
    // requires acknowledgment
    const vis = await kbVisibilityForAccount(userId, { alias: 'a', startIndex: 3 })
    const article = await pool.query(
      `SELECT a.id, a.content_version, a.requires_acknowledgment
       FROM kb_articles a
       WHERE a.organization_id = $1 AND a.slug = $2 AND a.deleted_at IS NULL
         AND ${vis.sql}`,
      [orgId, slug, ...vis.params]
    )

    if (article.rows.length === 0) {
      return fail(404, 'not_found', 'Article not found')
    }

    const { id: articleId, content_version, requires_acknowledgment } = article.rows[0]

    if (!requires_acknowledgment) {
      return fail(400, 'invalid_request', 'This article does not require acknowledgment')
    }

    // Check if already acknowledged for this version
    const existing = await pool.query(
      `SELECT id FROM kb_article_acknowledgments
       WHERE article_id = $1 AND user_id = $2 AND article_version = $3`,
      [articleId, userId, content_version]
    )

    if (existing.rows.length > 0) {
      return ok({ acknowledged: true, already: true })
    }

    // Get IP and user agent for audit
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const userAgent = request.headers.get('user-agent') || ''

    // Insert acknowledgment
    await pool.query(
      `INSERT INTO kb_article_acknowledgments
       (article_id, user_id, ip_address, user_agent, article_version)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [articleId, userId, ip, userAgent, content_version]
    )

    return ok({ acknowledged: true, already: false })
  } catch (error) {
    console.error('Acknowledgment failed:', error)
    return fail(500, 'internal_error', 'Failed to record acknowledgment')
  }
}
