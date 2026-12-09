/**
 * Knowledge base categories: the rules, with no database attached, so they
 * can be unit-tested. Routes: app/api/portal/kb/categories.
 *
 * - A category's address (slug) is made once, from its name, and never
 *   changes on rename, so links and bookmarks keep working. The seeded
 *   system category is found by its slug, which is another reason it must
 *   not move.
 * - Deleting a category with articles in it needs a choice: move them to
 *   another category, or delete them too. The seeded system category cannot
 *   be deleted at all.
 * - Categories nest up to MAX_DEPTH levels (D-098). The database enforces
 *   it too (migration 101: depth, loops, same organization), so these
 *   helpers are for clear messages and the UI, not the only guard.
 * - Deleting a category with sub-categories needs a choice too: move them up
 *   a level, or under another category. Children are never deleted with
 *   their parent.
 */

export const MAX_DEPTH = 3

export const CATEGORY_NAME_MAX = 100

export function slugifyCategory(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, CATEGORY_NAME_MAX)
}

/** A slug not already in `taken`, adding -2, -3 … when needed. */
export function uniqueSlug(base: string, taken: Set<string>): string {
  const root = base || 'category'
  if (!taken.has(root)) return root
  for (let n = 2; n < 1000; n++) {
    const candidate = `${root.slice(0, CATEGORY_NAME_MAX - String(n).length - 1)}-${n}`
    if (!taken.has(candidate)) return candidate
  }
  return `${root.slice(0, 80)}-${Date.now()}`
}

export type ArticleChoice = { articles: 'move'; move_to: string } | { articles: 'delete' }
export type ChildChoice = { children: 'move_up' } | { children: 'move'; children_to: string }

export type DeleteRefusal =
  | 'system'
  | 'needs_child_choice'
  | 'needs_choice'
  | 'bad_target'
  | 'bad_child_target'

/**
 * Why a delete cannot go ahead yet, or null when it can. A category with
 * articles or sub-categories needs an explicit choice for each. Nothing is
 * decided for the person.
 */
export function deleteRefusal(
  cat: { id: string; is_system: boolean | null },
  articleCount: number,
  childCount: number,
  choice: ArticleChoice | null,
  childChoice: ChildChoice | null = null,
): DeleteRefusal | null {
  if (cat.is_system) return 'system'
  if (childCount > 0) {
    if (!childChoice) return 'needs_child_choice'
    if (childChoice.children === 'move' && childChoice.children_to === cat.id) return 'bad_child_target'
  }
  if (articleCount === 0) return null
  if (!choice) return 'needs_choice'
  if (choice.articles === 'move' && choice.move_to === cat.id) return 'bad_target'
  return null
}

export interface CategoryNode {
  id: string
  name: string
  parent_id: string | null
  sort_order: number
}

export type TreeRow<T extends CategoryNode> = T & {
  depth: number
  /** Names from the top level down to this category. */
  path: string[]
  /** Levels below this one, 0 for a leaf. */
  height: number
}

/**
 * Flat rows in tree order (each parent, then its children, by sort_order
 * then name), with depth, path and height. A row whose parent is missing is
 * shown at the top level rather than dropped.
 */
export function buildTree<T extends CategoryNode>(rows: T[]): TreeRow<T>[] {
  const ids = new Set(rows.map((r) => r.id))
  const byParent = new Map<string | null, T[]>()
  for (const r of rows) {
    const key = r.parent_id && ids.has(r.parent_id) ? r.parent_id : null
    const list = byParent.get(key) ?? []
    list.push(r)
    byParent.set(key, list)
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
  }
  const out: TreeRow<T>[] = []
  const seen = new Set<string>()
  const heightOf = (id: string, guard = 0): number => {
    const kids = byParent.get(id) ?? []
    if (kids.length === 0 || guard > 50) return 0
    return 1 + Math.max(...kids.map((k) => heightOf(k.id, guard + 1)))
  }
  const walk = (parent: string | null, depth: number, path: string[]) => {
    for (const r of byParent.get(parent) ?? []) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      const p = [...path, r.name]
      out.push({ ...r, depth, path: p, height: heightOf(r.id) })
      walk(r.id, depth + 1, p)
    }
  }
  walk(null, 1, [])
  return out
}

/** Every category under `id` (not including it). */
export function descendantIds(rows: CategoryNode[], id: string): Set<string> {
  const out = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const cur = stack.pop()!
    for (const r of rows) {
      if (r.parent_id === cur && !out.has(r.id)) {
        out.add(r.id)
        stack.push(r.id)
      }
    }
  }
  return out
}

/**
 * Where `moving` (with its own sub-categories) may be placed: not under
 * itself or anything below it, and not so deep that the tree passes
 * MAX_DEPTH. `null` (top level) is always allowed.
 */
export function allowedParents<T extends CategoryNode>(tree: TreeRow<T>[], moving: TreeRow<T> | null): TreeRow<T>[] {
  const below = moving ? descendantIds(tree, moving.id) : new Set<string>()
  const ownHeight = moving ? moving.height : 0
  return tree.filter(
    (t) => (!moving || (t.id !== moving.id && !below.has(t.id))) && t.depth + 1 + ownHeight <= MAX_DEPTH,
  )
}

/** The database reports a broken tree rule as a check violation. */
export function treeErrorMessage(err: unknown): string | null {
  const e = err as { code?: string; message?: string }
  if (e?.code !== '23514' || !e.message?.startsWith('kb_categories:')) return null
  return e.message.replace(/^kb_categories:\s*/, '').replace(/^./, (c) => c.toUpperCase()) + '.'
}

/**
 * A published article must be filed in a category (D-098). Drafts are private
 * and may be saved without one, so a writer can file it at the end.
 */
export function publishNeedsCategory(status: string | null | undefined, categoryId: string | null | undefined): boolean {
  return status === 'published' && !categoryId
}

export const PUBLISH_NEEDS_CATEGORY_MESSAGE =
  'Choose a category before publishing. A draft can be saved without one.'
