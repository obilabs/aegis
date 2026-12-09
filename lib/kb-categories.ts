/**
 * Knowledge base categories: the rules, with no database attached, so they
 * can be unit-tested. Routes: app/api/portal/kb/categories.
 *
 * - A category's address (slug) is made once, from its name, and never
 *   changes on rename, so links and bookmarks keep working. The seeded
 *   system category is found by its slug, which is another reason it must
 *   not move.
 * - A category with articles in it cannot be deleted; move the articles
 *   first. The seeded system category cannot be deleted at all.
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

export type DeleteRefusal = 'system' | 'not_empty'

export function deleteRefusal(cat: { is_system: boolean | null }, articleCount: number): DeleteRefusal | null {
  if (cat.is_system) return 'system'
  if (articleCount > 0) return 'not_empty'
  return null
}
