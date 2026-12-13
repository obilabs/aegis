import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { percent, summarize } from '@/lib/training-report'

/**
 * GET /api/portal/reports/training
 *
 * Spec: openspec/changes/kb-quiz/proposal.md (D40, D41)
 *
 * Per-quiz aggregate: assigned vs passed (current version), pass rate, attempts,
 * average score on the current version. Denominator comes from policy-audience's
 * `kb_article_audience_count(article_id)` (D39 cross-spec contract).
 *
 * "Currently passed" requires `tc.assessment_hash = ka.assessment_hash` — passes
 * against an older version of the quiz don't count (D38). Reports filter via
 * `v_training_best_attempt` so we don't recompute best-attempt logic per query.
 *
 * RBAC: requires the reports:read permission.
 */
export async function GET(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { userId, orgId } = ctx

  if (!(await hasPermission(userId, 'reports:read'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await pool.query(`
      SELECT
        a.id,
        a.title,
        a.slug,
        a.tags,
        a.assessment_hash,
        a.passing_score,
        a.updated_at,
        c.name AS category_name,
        c.slug AS category_slug,

        -- Audience size (denominator) — single source of truth via policy-audience helper
        kb_article_audience_count(a.id) AS total_assigned,

        -- Each person's best attempt on the CURRENT version (D38), one row per person.
        cur.passed_count,
        cur.completed_count,
        cur.score_sum,
        cur.score_count,

        -- Distinct users who passed an OLDER version and not the current one (need to retake)
        (SELECT COUNT(DISTINCT tc.user_id)::int
           FROM training_completions tc
          WHERE tc.article_id = a.id
            AND tc.passed = true
            AND tc.assessment_hash IS DISTINCT FROM a.assessment_hash
            AND NOT EXISTS (SELECT 1 FROM training_completions t2
                             WHERE t2.article_id = a.id AND t2.user_id = tc.user_id
                               AND t2.passed AND t2.assessment_hash = a.assessment_hash)) AS stale_pass_count,

        -- Total attempts (any version, any result)
        (SELECT COUNT(*)::int
           FROM training_completions tc
          WHERE tc.article_id = a.id) AS attempts_total

      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) FILTER (WHERE b.passed AND b.owes)::int AS passed_count,
          COUNT(*) FILTER (WHERE b.owes)::int AS completed_count,
          COALESCE(SUM(b.best), 0)::float AS score_sum,
          COUNT(*)::int AS score_count
        FROM (
          SELECT tc.user_id, MAX(tc.score) AS best, BOOL_OR(tc.passed) AS passed,
                 kb_article_owes(a.id, tc.user_id) AS owes
            FROM training_completions tc
           WHERE tc.article_id = a.id AND tc.assessment_hash = a.assessment_hash
           GROUP BY tc.user_id
        ) b
      ) cur ON true
      WHERE a.organization_id = $1
        AND a.article_type = 'training'
        AND a.assessment IS NOT NULL
        AND a.status = 'published'
        AND a.is_deleted = false
      ORDER BY a.title
    `, [orgId])

    const articles = result.rows.map((r: any) => {
      const total = r.total_assigned || 0
      const passed = r.passed_count || 0
      const completed = r.completed_count || 0
      return {
        id: r.id,
        title: r.title,
        slug: r.slug,
        tags: r.tags || [],
        category_name: r.category_name,
        category_slug: r.category_slug,
        passing_score: parseFloat(r.passing_score) || 80,
        updated_at: r.updated_at,
        total_assigned: total,
        completed_count: completed,
        passed_count: passed,
        pending_count: Math.max(0, total - passed),
        stale_pass_count: r.stale_pass_count || 0,
        attempts_total: r.attempts_total || 0,
        avg_score: r.score_count > 0 ? Math.round((r.score_sum / r.score_count) * 10) / 10 : null,
        completion_rate: percent(completed, total),
        pass_rate: percent(passed, total),
        _totals: { assigned: total, completed, passed, score_sum: r.score_sum || 0, score_count: r.score_count || 0 },
      }
    })

    const summary = {
      total_articles: articles.length,
      ...summarize(articles.map(a => a._totals)),
    }

    return NextResponse.json({
      articles: articles.map(({ _totals, ...rest }) => rest),
      summary,
    })
  } catch (error) {
    console.error('Training report fetch error:', error)
    return NextResponse.json({ error: 'Failed to fetch training report' }, { status: 500 })
  }
}
