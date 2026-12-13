import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { percent, personStatus } from '@/lib/training-report'

/**
 * GET /api/portal/reports/training/[id]
 *
 * One training quiz, person by person (kb-quiz D40 drill-down): everyone who
 * owes it (kb_article_owes) plus anyone else who took it, with their best score
 * on the current version, attempts, dates and time spent.
 *
 * RBAC: requires the reports:read permission, like the overview.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await hasPermission(ctx.userId, 'reports:read'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Training not found' }, { status: 404 })

  try {
    const art = await pool.query(
      `SELECT a.id, a.title, a.slug, a.passing_score, a.assessment_hash, a.updated_at,
              a.required_for_audience_kind, c.slug AS category_slug
         FROM kb_articles a
         LEFT JOIN kb_categories c ON c.id = a.category_id
        WHERE a.id = $1 AND a.organization_id = $2 AND a.article_type = 'training'
          AND a.assessment IS NOT NULL AND a.is_deleted = false`,
      [id, ctx.orgId],
    )
    const article = art.rows[0]
    if (!article) return NextResponse.json({ error: 'Training not found' }, { status: 404 })

    const people = await pool.query(
      `WITH involved AS (
         SELECT u.id FROM accounts u WHERE kb_article_owes($1, u.id)
         UNION
         SELECT DISTINCT tc.user_id FROM training_completions tc WHERE tc.article_id = $1
       ),
       cur AS (
         -- Best attempt on the current version: highest score, then the earliest to reach it.
         SELECT DISTINCT ON (tc.user_id)
                tc.user_id, tc.score, tc.passed, tc.completed_at, tc.time_spent_seconds
           FROM training_completions tc
          WHERE tc.article_id = $1 AND tc.assessment_hash = $2
          ORDER BY tc.user_id, tc.score DESC, tc.completed_at ASC
       ),
       agg AS (
         SELECT tc.user_id,
                COUNT(*)::int AS attempts,
                COUNT(*) FILTER (WHERE tc.assessment_hash = $2)::int AS attempts_current,
                BOOL_OR(tc.passed) AS passed_any,
                MIN(tc.completed_at) AS first_attempt_at,
                MAX(tc.completed_at) AS last_attempt_at,
                SUM(tc.time_spent_seconds) FILTER (WHERE tc.assessment_hash = $2)::int AS time_total_current
           FROM training_completions tc
          WHERE tc.article_id = $1
          GROUP BY tc.user_id
       )
       SELECT u.id AS user_id,
              NULLIF(u.name, '') AS name,
              u.email,
              u.status IN ('suspended', 'locked', 'deleted') AS disabled,
              kb_article_owes($1, u.id) AS owes,
              cur.score AS best_score_current,
              COALESCE(cur.passed, false) AS passed_current,
              cur.completed_at AS best_attempt_at,
              cur.time_spent_seconds AS best_attempt_seconds,
              COALESCE(agg.attempts, 0) AS attempts,
              COALESCE(agg.attempts_current, 0) AS attempts_current,
              COALESCE(agg.passed_any, false) AS passed_any,
              agg.first_attempt_at,
              agg.last_attempt_at,
              agg.time_total_current
         FROM involved i
         JOIN accounts u ON u.id = i.id
         LEFT JOIN people p ON p.id = u.person_id
         LEFT JOIN cur ON cur.user_id = u.id
         LEFT JOIN agg ON agg.user_id = u.id
        ORDER BY kb_article_owes($1, u.id) DESC, p.last_name NULLS LAST, p.first_name NULLS LAST, u.email`,
      [id, article.assessment_hash],
    )

    const rows = people.rows.map((r: any) => {
      const best = r.best_score_current !== null ? parseFloat(r.best_score_current) : null
      return {
        user_id: r.user_id,
        name: r.name,
        email: r.email,
        disabled: r.disabled,
        owes: r.owes,
        status: personStatus({ best_score_current: best, passed_current: r.passed_current, passed_any: r.passed_any }),
        best_score: best,
        best_attempt_at: r.best_attempt_at,
        best_attempt_seconds: r.best_attempt_seconds,
        attempts: r.attempts,
        attempts_current: r.attempts_current,
        first_attempt_at: r.first_attempt_at,
        last_attempt_at: r.last_attempt_at,
        time_total_current: r.time_total_current,
      }
    })

    const owed = rows.filter(r => r.owes)
    const completed = owed.filter(r => r.best_score !== null).length
    const passed = owed.filter(r => r.status === 'passed').length
    const scored = rows.filter(r => r.best_score !== null)
    const avg = scored.length ? Math.round((scored.reduce((s, r) => s + (r.best_score as number), 0) / scored.length) * 10) / 10 : null

    return NextResponse.json({
      article: {
        id: article.id,
        title: article.title,
        slug: article.slug,
        category_slug: article.category_slug,
        passing_score: parseFloat(article.passing_score) || 80,
        updated_at: article.updated_at,
        audience: article.required_for_audience_kind,
      },
      summary: {
        assigned: owed.length,
        completed,
        passed,
        still_owe: owed.length - passed,
        completion_rate: percent(completed, owed.length),
        pass_rate: percent(passed, owed.length),
        avg_score: avg,
      },
      people: rows,
    })
  } catch (error) {
    console.error('Training drill-down failed:', error)
    return NextResponse.json({ error: 'Failed to load this training' }, { status: 500 })
  }
}
