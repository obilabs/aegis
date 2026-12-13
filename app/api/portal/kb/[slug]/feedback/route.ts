import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { countDelta, voteRefusal, type Vote } from '@/lib/kb-votes'
import { kbVisibilityPredicate, resolveKbViewer } from '@/lib/kb-visibility'

/**
 * GET  /api/portal/kb/[slug]/feedback — the signed-in person's vote on an article.
 * POST /api/portal/kb/[slug]/feedback — cast or change it ({ is_helpful }).
 *
 * One vote per person per article (kb_article_feedback.user_id, migration 105).
 * The author's own vote is refused.
 */

const bodySchema = z.object({ is_helpful: z.boolean() }).strict()

/** The article, if it is published and this person may read it. */
async function findArticle(orgId: string, userId: string, slug: string) {
  const contact = await pool.query<{ contact_id: string | null }>(
    `SELECT person_id AS contact_id FROM accounts WHERE id = $1`, [userId],
  )
  const viewer = await resolveKbViewer(userId, contact.rows[0]?.contact_id ?? null)
  const vis = kbVisibilityPredicate(viewer, { alias: 'a', startIndex: 3 })
  const r = await pool.query<{ id: string; author_id: string | null }>(
    `SELECT a.id, a.author_id FROM kb_articles a
      WHERE a.organization_id = $1 AND a.slug = $2 AND a.status = 'published'
        AND a.is_deleted = false AND ${vis.sql}`,
    [orgId, slug, ...vis.params],
  )
  return r.rows[0] ?? null
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { slug } = await params
  const article = await findArticle(ctx.orgId, ctx.userId, slug)
  if (!article) return NextResponse.json({ error: 'Article not found' }, { status: 404 })

  const mine = await pool.query<{ is_helpful: boolean }>(
    `SELECT is_helpful FROM kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
    [article.id, ctx.userId],
  )
  return NextResponse.json({
    vote: mine.rows[0]?.is_helpful ?? null,
    refusal: voteRefusal(article.author_id, ctx.userId),
  })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid vote' }, { status: 400 })
  const next = parsed.data.is_helpful

  const { slug } = await params
  const article = await findArticle(ctx.orgId, ctx.userId, slug)
  if (!article) return NextResponse.json({ error: 'Article not found' }, { status: 404 })
  const refusal = voteRefusal(article.author_id, ctx.userId)
  if (refusal) return NextResponse.json({ error: refusal }, { status: 403 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Lock the article row so two quick clicks cannot both read "no vote yet".
    await client.query(`SELECT 1 FROM kb_articles WHERE id = $1 FOR UPDATE`, [article.id])
    const prev = await client.query<{ is_helpful: boolean }>(
      `SELECT is_helpful FROM kb_article_feedback WHERE article_id = $1 AND user_id = $2`,
      [article.id, ctx.userId],
    )
    const previous: Vote = prev.rows[0]?.is_helpful ?? null
    if (previous === null) {
      await client.query(
        `INSERT INTO kb_article_feedback (article_id, session_id, user_id, is_helpful, source)
         VALUES ($1, $2, $3, $4, 'portal')`,
        [article.id, `user:${ctx.userId}`, ctx.userId, next],
      )
    } else if (previous !== next) {
      await client.query(
        `UPDATE kb_article_feedback SET is_helpful = $3, updated_at = now()
          WHERE article_id = $1 AND user_id = $2`,
        [article.id, ctx.userId, next],
      )
    }
    const d = countDelta(previous, next)
    if (d.helpful || d.notHelpful) {
      await client.query(
        `UPDATE kb_articles
            SET helpful_count = GREATEST(0, helpful_count + $2),
                not_helpful_count = GREATEST(0, not_helpful_count + $3)
          WHERE id = $1`,
        [article.id, d.helpful, d.notHelpful],
      )
    }
    const counts = await client.query<{ helpful_count: number; not_helpful_count: number }>(
      `SELECT helpful_count, not_helpful_count FROM kb_articles WHERE id = $1`,
      [article.id],
    )
    await client.query('COMMIT')
    return NextResponse.json({ vote: next, ...counts.rows[0] })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('KB vote failed:', error)
    return NextResponse.json({ error: 'Could not save your vote' }, { status: 500 })
  } finally {
    client.release()
  }
}
