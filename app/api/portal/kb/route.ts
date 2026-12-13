import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { topLevelCards } from '@/lib/kb-category-browse'
import { portalCategoryTree } from '@/lib/kb-category-browse-db'

/**
 * Helper to get the contact_id linked to a user, if any.
 */
async function getUserContactId(userId: string): Promise<string | null> {
  const result = await pool.query(
    'SELECT person_id AS contact_id FROM accounts WHERE id = $1',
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
    // Top-level categories only. Each count is the articles this viewer can
    // open (lib/kb-visibility.ts) in the category and everything below it.
    const categories = topLevelCards(await portalCategoryTree(orgId, userId, contactId))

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
      categories,
      featuredArticles,
      recentArticles: recentResult.rows,
      // Whether this user may author/manage articles (the kb:write permission or
      // admin) — drives the "New Article" / edit / delete controls in the UI.
      can_manage: await hasPermission(userId, 'kb:write'),
    })
  } catch (error) {
    console.error('Failed to fetch portal KB:', error)
    return NextResponse.json({ error: 'Failed to fetch knowledge base' }, { status: 500 })
  }
}
