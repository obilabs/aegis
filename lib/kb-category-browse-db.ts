/**
 * Loads the category tree with article counts for one viewer. The portal uses
 * the shared visibility rule; the public site counts public articles only and
 * hides any category that is not public or sits under one that is not.
 */
import { pool } from './db'
import { kbVisibilityPredicate, resolveKbViewer } from './kb-visibility'
import { browseRowsSql, browseTree, withinVisibleBranches, type BrowseNode, type BrowseRow } from './kb-category-browse'

const LIVE = `a.status = 'published'
          AND (a.expires_at IS NULL OR a.expires_at > NOW())
          AND a.is_deleted = false`

export async function portalCategoryTree(orgId: string, userId: string, contactId: string | null): Promise<BrowseNode[]> {
  const viewer = await resolveKbViewer(userId, contactId)
  const visibility = kbVisibilityPredicate(viewer, { alias: 'a', startIndex: 2 })
  const result = await pool.query(browseRowsSql(`${LIVE} AND ${visibility.sql}`), [orgId, ...visibility.params])
  return browseTree(result.rows)
}

export async function publicCategoryTree(orgId: string): Promise<BrowseNode[]> {
  const result = await pool.query(browseRowsSql(`${LIVE} AND a.visibility = 'public'`, ', c.is_public'), [orgId])
  const rows = result.rows as (BrowseRow & { is_public: boolean | null })[]
  return browseTree(withinVisibleBranches(rows, (r) => r.is_public !== false))
}
