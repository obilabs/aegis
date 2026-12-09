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
 * - Categories are one level. `parent_id` exists in the table but no page
 *   shows nesting, so it is not offered here.
 */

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

export type DeleteRefusal = 'system' | 'has_children' | 'needs_choice' | 'bad_target'

/**
 * Why a delete cannot go ahead yet, or null when it can. A category with
 * articles needs an explicit choice: move them to another category, or delete
 * them with it. Nothing is decided for the person.
 */
export function deleteRefusal(
  cat: { id: string; is_system: boolean | null },
  articleCount: number,
  childCount: number,
  choice: ArticleChoice | null,
): DeleteRefusal | null {
  if (cat.is_system) return 'system'
  if (childCount > 0) return 'has_children'
  if (articleCount === 0) return null
  if (!choice) return 'needs_choice'
  if (choice.articles === 'move' && choice.move_to === cat.id) return 'bad_target'
  return null
}
