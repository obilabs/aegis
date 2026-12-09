import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { kbVisibilityPredicate, resolveKbViewer } from '@/lib/kb-visibility'

/**
 * Helper to get the contact_id linked to a user, if any.
 */
async function getUserContactId(userId: string): Promise<string | null> {
  const result = await pool.query(
    'SELECT contact_id FROM users WHERE id = $1',
    [userId]
  )
  return result.rows[0]?.contact_id || null
}

export async function GET(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { session, userId, orgId } = ctx
  const contactId = await getUserContactId(userId)

  try {
    // Get categories with article counts. The count uses the one shared
    // visibility rule (lib/kb-visibility.ts), so a category shows only the
    // articles this viewer can open.
    const viewer = await resolveKbViewer(userId, contactId)
    const visibility = kbVisibilityPredicate(viewer, { alias: 'a', startIndex: 2 })
    const countFilter = `
          a.status = 'published'
          AND (a.expires_at IS NULL OR a.expires_at > NOW())
          AND a.is_deleted = false
          AND ${visibility.sql}`
    const categoriesResult = await pool.query(`
      SELECT
        c.id,
        c.name,
        c.slug,
        c.description,
        c.icon,
        COUNT(a.id) FILTER (WHERE ${countFilter}) as article_count
      FROM kb_categories c
      LEFT JOIN kb_articles a ON a.category_id = c.id AND a.organization_id = $1
      WHERE c.organization_id = $1
      GROUP BY c.id, c.name, c.slug, c.description, c.icon, c.display_order
      HAVING COUNT(a.id) FILTER (WHERE ${countFilter}) > 0
      ORDER BY c.display_order ASC
    `, [orgId, ...visibility.params])

    // Get featured/popular articles (using search function for visibility)
    const featuredResult = await pool.query(`
      SELECT * FROM search_kb_articles_for_user($1, NULL, $2, $3, NULL, 6)
    `, [orgId, userId, contactId])

    // Sort by view_count desc for "featured"
    const featuredArticles = featuredResult.rows.sort(
      (a: any, b: any) => (b.view_count || 0) - (a.view_count || 0)
    )

    // Get recently updated articles (using search function for visibility, sorted by date)
    const recentResult = await pool.query(`
      SELECT * FROM search_kb_articles_for_user($1, NULL, $2, $3, NULL, 10)
      ORDER BY updated_at DESC
    `, [orgId, userId, contactId])

    return NextResponse.json({
      categories: categoriesResult.rows,
      featuredArticles,
      recentArticles: recentResult.rows,
      // Whether this user may author/manage articles (settings capability or
      // admin) — drives the "New Article" / edit / delete controls in the UI.
      can_manage: await hasCapabilityOrAdmin(userId, 'settings'),
    })
  } catch (error) {
    console.error('Failed to fetch portal KB:', error)
    return NextResponse.json({ error: 'Failed to fetch knowledge base' }, { status: 500 })
  }
}
