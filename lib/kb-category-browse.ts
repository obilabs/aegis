/**
 * Browsing the knowledge base by category: the home page shows top-level
 * categories, a category page shows its sub-categories and its own articles.
 *
 * Counts come from the articles the viewer can open, added up through the tree,
 * so a top-level category with nothing of its own but a populated sub-category
 * still shows. A category with no visible article anywhere below it is hidden.
 *
 * The SQL caller decides what "visible" means (portal viewer rule or public
 * rule); everything after the query is the pure code below.
 */
import { buildTree, type CategoryNode, type TreeRow } from './kb-categories'

export interface BrowseRow extends CategoryNode {
  slug: string
  description: string | null
  icon: string | null
  /** Visible articles filed directly in this category. */
  direct_count: number
}

export type BrowseNode = TreeRow<BrowseRow> & {
  /** Visible articles in this category and every category below it. */
  total_count: number
}

export interface CategoryCard {
  id: string
  name: string
  slug: string
  description: string | null
  icon: string | null
  article_count: number
}

export interface CategoryCrumb {
  name: string
  slug: string
}

/** Tree order with subtree totals. Counts arrive from SQL as strings. */
export function browseTree(rows: BrowseRow[]): BrowseNode[] {
  const tree = buildTree(rows.map((r) => ({ ...r, direct_count: Number(r.direct_count) || 0 })))
  const byId = new Map(tree.map((n) => [n.id, n]))
  const totals = new Map<string, number>()
  // Deepest first, so each child's total is ready before its parent's.
  for (const n of [...tree].sort((a, b) => b.depth - a.depth)) {
    const own = (totals.get(n.id) ?? 0) + n.direct_count
    totals.set(n.id, own)
    const parent = n.parent_id ? byId.get(n.parent_id) : undefined
    if (parent) totals.set(parent.id, (totals.get(parent.id) ?? 0) + own)
  }
  return tree.map((n) => ({ ...n, total_count: totals.get(n.id) ?? 0 }))
}

function card(n: BrowseNode): CategoryCard {
  return { id: n.id, name: n.name, slug: n.slug, description: n.description, icon: n.icon, article_count: n.total_count }
}

/** Top-level categories that hold at least one visible article, in order. */
export function topLevelCards(nodes: BrowseNode[]): CategoryCard[] {
  return nodes.filter((n) => n.depth === 1 && n.total_count > 0).map(card)
}

/** Direct sub-categories of `id` that hold at least one visible article. */
export function childCards(nodes: BrowseNode[], id: string): CategoryCard[] {
  return nodes.filter((n) => n.parent_id === id && n.total_count > 0).map(card)
}

/** The categories above `id`, top level first (not including `id`). */
export function ancestorCrumbs(nodes: BrowseNode[], id: string): CategoryCrumb[] {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out: CategoryCrumb[] = []
  let cur = byId.get(id)
  const seen = new Set<string>()
  while (cur?.parent_id && byId.has(cur.parent_id) && !seen.has(cur.parent_id)) {
    seen.add(cur.parent_id)
    cur = byId.get(cur.parent_id)!
    out.unshift({ name: cur.name, slug: cur.slug })
  }
  return out
}

/**
 * Drops every category whose own row or any category above it fails `keep`,
 * so a public sub-category under a hidden parent is not shown on its own.
 */
export function withinVisibleBranches<T extends CategoryNode>(rows: T[], keep: (row: T) => boolean): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const ok = (r: T, guard = 0): boolean => {
    if (!keep(r)) return false
    if (!r.parent_id || guard > 50) return true
    const parent = byId.get(r.parent_id)
    return parent ? ok(parent, guard + 1) : true
  }
  return rows.filter((r) => ok(r))
}

/**
 * One query for every category with its directly-filed visible article count.
 * `articleFilter` is SQL over alias `a` whose params start at $2 ($1 is the org).
 */
export function browseRowsSql(articleFilter: string, extraColumns = ''): string {
  return `
    SELECT c.id, c.name, c.slug, c.description, c.icon, c.parent_id, c.sort_order${extraColumns},
           COUNT(a.id) FILTER (WHERE ${articleFilter}) AS direct_count
      FROM kb_categories c
      LEFT JOIN kb_articles a ON a.category_id = c.id AND a.organization_id = $1
     WHERE c.organization_id = $1
     GROUP BY c.id`
}
