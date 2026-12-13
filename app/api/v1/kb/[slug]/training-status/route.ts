import { NextRequest, NextResponse } from 'next/server'
import { queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { kbVisibilityForAccount } from '@/lib/kb-visibility'
import { ok, fail } from '@/lib/api-reply'

/**
 * GET /api/v1/kb/[slug]/training-status
 * Returns the current user's best attempt and attempt count for a training article.
 */
export async function GET(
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
    // Find the article, only if this person may read it.
    const vis = await kbVisibilityForAccount(userId, { alias: 'a', startIndex: 3 })
    const article = await queryOne<{
      id: string
      article_type: string
      assessment: unknown
      passing_score: number
    }>(
      `SELECT a.id, a.article_type, a.assessment, a.passing_score
       FROM kb_articles a
       WHERE a.organization_id = $1 AND a.slug = $2 AND a.is_deleted = false
         AND ${vis.sql}`,
      [orgId, slug, ...vis.params]
    )

    if (!article) {
      return fail(404, 'not_found', 'Article not found')
    }

    if (article.article_type !== 'training') {
      return ok({
        is_training: false,
        has_assessment: false,
      })
    }

    const hasAssessment = article.assessment && typeof article.assessment === 'object'

    // Get best attempt
    const best = await queryOne<{
      score: string
      passed: boolean
      attempt_number: number
      completed_at: string
    }>(
      `SELECT score, passed, attempt_number, completed_at
       FROM training_completions
       WHERE user_id = $1 AND article_id = $2
       ORDER BY score DESC, completed_at DESC
       LIMIT 1`,
      [userId, article.id]
    )

    // Get total attempts
    const count = await queryOne<{ total: string }>(
      `SELECT COUNT(*) as total
       FROM training_completions
       WHERE user_id = $1 AND article_id = $2`,
      [userId, article.id]
    )

    return ok({
      is_training: true,
      has_assessment: !!hasAssessment,
      passing_score: article.passing_score,
      attempts: parseInt(count?.total || '0', 10),
      best_score: best ? parseFloat(best.score) : null,
      best_passed: best?.passed || false,
      best_attempt: best?.attempt_number || null,
      last_completed_at: best?.completed_at || null,
    })
  } catch (error) {
    console.error('Training status failed:', error)
    return fail(500, 'internal_error', 'Failed to load training status')
  }
}
