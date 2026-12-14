import { NextRequest, NextResponse } from 'next/server'
import { pool, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { kbVisibilityForAccount } from '@/lib/kb-visibility'
import { logAudit, getClientIp } from '@/lib/audit'
import { scoreAssessment, ParsedAssessment } from '@/lib/assessment-parser'
import { ok, fail } from '@/lib/api-reply'

/**
 * POST /api/v1/kb/[slug]/complete-training
 * Submit answers for a training assessment, score them, and record the completion.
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
    const body = await request.json()
    const { answers, time_spent_seconds } = body

    if (!answers || typeof answers !== 'object') {
      return fail(400, 'invalid_request', 'answers required')
    }

    // Find the article, only if this person may read it: an article they
    // cannot see is not found, and its answers are never scored or returned.
    const vis = await kbVisibilityForAccount(userId, { alias: 'a', startIndex: 3 })
    const article = await queryOne<{
      id: string
      title: string
      article_type: string
      assessment_hash: string | null
      assessment: ParsedAssessment | null
      passing_score: number
    }>(
      `SELECT a.id, a.title, a.article_type, a.assessment, a.assessment_hash, a.passing_score
       FROM kb_articles a
       WHERE a.organization_id = $1 AND a.slug = $2 AND a.status = 'published' AND a.deleted_at IS NULL
         AND ${vis.sql}`,
      [orgId, slug, ...vis.params]
    )

    if (!article) {
      return fail(404, 'not_found', 'Article not found')
    }

    if (article.article_type !== 'training') {
      return fail(400, 'invalid_request', 'Article is not a training article')
    }

    if (!article.assessment || !article.assessment.questions?.length) {
      return fail(400, 'invalid_request', 'Article has no assessment')
    }

    // Score the answers
    const assessment = {
      ...article.assessment,
      passing_score: article.passing_score || article.assessment.passing_score || 80,
    }
    const result = scoreAssessment(assessment, answers)

    // Get next attempt number
    const lastAttempt = await queryOne<{ max_attempt: number }>(
      `SELECT COALESCE(MAX(attempt_number), 0) as max_attempt
       FROM training_completions
       WHERE user_id = $1 AND article_id = $2`,
      [userId, article.id]
    )
    const attemptNumber = (lastAttempt?.max_attempt || 0) + 1

    // Record completion
    await pool.query(
      `INSERT INTO training_completions
        (organization_id, user_id, article_id, attempt_number, answers, total_questions,
         correct_answers, score, passed, passing_score, time_spent_seconds, assessment_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        orgId,
        userId,
        article.id,
        attemptNumber,
        JSON.stringify(answers),
        result.total,
        result.correct,
        result.score,
        result.passed,
        assessment.passing_score,
        time_spent_seconds || 0,
        // Which version of the quiz this attempt answered. Reports count only
        // attempts on the current version, so without it no attempt ever counts.
        article.assessment_hash,
      ]
    )

    logAudit({
      orgId, userId, action: 'training.complete', actionCategory: 'create',
      entityType: 'kb_articles', entityId: article.id, entityName: article.title,
      newValues: { attempt: attemptNumber, score: result.score, passed: result.passed, correct: result.correct, total: result.total },
      actorIp: getClientIp(request.headers),
    })

    return ok({
      score: result.score,
      passed: result.passed,
      correct: result.correct,
      total: result.total,
      attempt_number: attemptNumber,
      results: result.results,
    })
  } catch (error) {
    console.error('Training completion failed:', error)
    return fail(500, 'internal_error', 'Failed to complete training')
  }
}
