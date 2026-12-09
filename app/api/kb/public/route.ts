/**
 * Public Knowledge Base API
 *
 * Returns only public articles (visibility = 'public')
 * No authentication required — scoped to single-tenant org
 */

import { NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { topLevelCards } from '@/lib/kb-category-browse'
import { publicCategoryTree } from '@/lib/kb-category-browse-db'

export async function GET() {
  try {
    let orgId: string
    try {
      orgId = await getOrgId()
    } catch {
      return NextResponse.json({ categories: [], featuredArticles: [] })
    }

    // Get public categories with article counts
    // Top-level public categories; each count includes its sub-categories.
    const categories = topLevelCards(await publicCategoryTree(orgId))

    const featuredResult = await pool.query(`
      SELECT
        a.id,
        a.title,
        a.slug,
        a.summary,
        c.name as category_name,
        a.view_count,
        CASE
          WHEN (a.helpful_count + a.not_helpful_count) > 0
          THEN ROUND(a.helpful_count::DECIMAL * 100 / (a.helpful_count + a.not_helpful_count), 1)
          ELSE NULL
        END as helpful_ratio,
        a.published_at
      FROM kb_articles a
      LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE a.organization_id = $1
        AND a.status = 'published'
        AND a.visibility = 'public'
        AND a.is_deleted = false
        AND (a.expires_at IS NULL OR a.expires_at > NOW())
      ORDER BY
        a.view_count DESC,
        a.helpful_count DESC,
        a.published_at DESC NULLS LAST
      LIMIT 6
    `, [orgId])

    return NextResponse.json({
      categories,
      featuredArticles: featuredResult.rows,
    })
  } catch (error) {
    console.error('Failed to fetch public KB:', error)
    return NextResponse.json(
      { error: 'Failed to fetch knowledge base' },
      { status: 500 }
    )
  }
}
