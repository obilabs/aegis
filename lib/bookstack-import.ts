/**
 * Importing a BookStack knowledge base: the pure parts (structure, slugs,
 * tags, and rewriting links and images in page content). The network and
 * database side is lib/bookstack-import-db.ts.
 *
 * Structure (D-098 allows three category levels):
 *   shelf   -> top-level category
 *   book    -> category under its shelf, or top-level when on no shelf
 *   chapter -> category under its book
 *   page    -> article in its chapter, or in its book when it has none
 * A book on several shelves goes under the first shelf by name; the others
 * are reported, not duplicated.
 *
 * Compatibility: the pages API arrived after BookStack v0.30 (v0.30.7 has
 * books, chapters and shelves only). Versions this importer was run against
 * are listed in TESTED_BOOKSTACK_VERSIONS; older installs upgrade BookStack
 * first, with BookStack's own upgrade.
 */

/** BookStack versions the importer has been run against, oldest first. */
export const TESTED_BOOKSTACK_VERSIONS = ['22.11.1', '24.12.1', '26.12.0'] as const

export interface BsShelf { id: number; name: string; description?: string | null; books: number[] }
export interface BsBook { id: number; name: string; slug: string; description?: string | null }
export interface BsChapter { id: number; book_id: number; name: string; slug: string; description?: string | null; priority?: number }
export interface BsPageRef { id: number; book_id: number; chapter_id: number; slug: string; draft?: boolean; updated_at?: string; priority?: number }

export interface CategoryNodePlan {
  key: string
  name: string
  description: string | null
  parentKey: string | null
  sourceType: 'shelf' | 'book' | 'chapter'
  sourceId: number
}

export interface StructurePlan {
  nodes: CategoryNodePlan[]
  /** Books found on more than one shelf: placed under the first, listed here. */
  multiShelfBooks: { book: string; shelves: string[] }[]
}

export const shelfKey = (id: number) => `shelf:${id}`
export const bookKey = (id: number) => `book:${id}`
export const chapterKey = (id: number) => `chapter:${id}`

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name)

/** Orders nodes so a parent always comes before its children. */
export function planStructure(shelves: BsShelf[], books: BsBook[], chapters: BsChapter[]): StructurePlan {
  const nodes: CategoryNodePlan[] = []
  const multiShelfBooks: StructurePlan['multiShelfBooks'] = []
  const sortedShelves = [...shelves].sort(byName)
  const bookById = new Map(books.map((b) => [b.id, b]))

  const shelvesOfBook = new Map<number, BsShelf[]>()
  for (const s of sortedShelves) {
    for (const bid of s.books) {
      if (!bookById.has(bid)) continue
      const list = shelvesOfBook.get(bid) ?? []
      list.push(s)
      shelvesOfBook.set(bid, list)
    }
  }

  for (const s of sortedShelves) {
    nodes.push({ key: shelfKey(s.id), name: s.name, description: s.description || null, parentKey: null, sourceType: 'shelf', sourceId: s.id })
  }
  for (const b of [...books].sort(byName)) {
    const on = shelvesOfBook.get(b.id) ?? []
    if (on.length > 1) multiShelfBooks.push({ book: b.name, shelves: on.map((s) => s.name) })
    nodes.push({
      key: bookKey(b.id), name: b.name, description: b.description || null,
      parentKey: on.length ? shelfKey(on[0].id) : null, sourceType: 'book', sourceId: b.id,
    })
  }
  const sortedChapters = [...chapters].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || byName(a, b))
  for (const c of sortedChapters) {
    if (!bookById.has(c.book_id)) continue
    nodes.push({ key: chapterKey(c.id), name: c.name, description: c.description || null, parentKey: bookKey(c.book_id), sourceType: 'chapter', sourceId: c.id })
  }
  return { nodes, multiShelfBooks }
}

/** The category a page goes into. */
export function pageContainerKey(page: Pick<BsPageRef, 'book_id' | 'chapter_id'>): string {
  return page.chapter_id && page.chapter_id > 0 ? chapterKey(page.chapter_id) : bookKey(page.book_id)
}

/** BookStack tags become Aegis tags: "name", or "name: value". */
export function tagsFrom(tags: { name: string; value?: string | null }[] | undefined): string[] {
  const out: string[] = []
  for (const t of tags ?? []) {
    const name = (t.name ?? '').trim()
    if (!name) continue
    const value = (t.value ?? '').trim()
    const tag = (value ? `${name}: ${value}` : name).slice(0, 100)
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

export function slugify(text: string): string {
  const s = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return s || 'article'
}

/** A slug not in `taken`; adds it to `taken`. */
export function claimSlug(base: string, taken: Set<string>): string {
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  taken.add(slug)
  return slug
}

/** The BookStack address with no trailing slash, e.g. https://docs.example.com/wiki */
export function normalizeBaseUrl(url: string): string {
  const u = new URL(url.trim())
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Image addresses in the content that live on this BookStack (absolute, or
 * root-relative /uploads/images/...). Images on other sites are left alone.
 */
export function collectImageUrls(content: string, baseUrl: string): string[] {
  const base = normalizeBaseUrl(baseUrl)
  const basePath = new URL(base).pathname.replace(/\/+$/, '')
  const found = new Set<string>()
  const abs = new RegExp(`${escapeRe(base)}/uploads/images/[^\\s"'<>()]+`, 'g')
  for (const m of content.match(abs) ?? []) found.add(m)
  const rel = new RegExp(`(?<=["'(])${escapeRe(basePath)}/uploads/images/[^\\s"'<>()]+`, 'g')
  for (const m of content.match(rel) ?? []) found.add(new URL(base).origin + m)
  return [...found].map(decodeEntities)
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&')
}

export interface RewriteContext {
  baseUrl: string
  /** Absolute BookStack image URL -> Aegis image URL. */
  images: Map<string, string>
  /** "bookSlug/pageSlug" -> Aegis article path. */
  pagesBySlug: Map<string, string>
  /** BookStack page id -> Aegis article path. */
  pagesById: Map<number, string>
}

/**
 * Points images and links between pages at their Aegis copies. Works on HTML
 * and Markdown alike, because it only replaces addresses.
 */
export function rewriteContent(content: string, ctx: RewriteContext): { content: string; unresolvedLinks: string[] } {
  const base = normalizeBaseUrl(ctx.baseUrl)
  const origin = new URL(base).origin
  const basePath = new URL(base).pathname.replace(/\/+$/, '')
  let out = content

  for (const [from, to] of ctx.images) {
    const variants = new Set([from, from.replace(/&/g, '&amp;')])
    if (from.startsWith(origin)) variants.add(from.slice(origin.length))
    for (const v of variants) out = out.split(v).join(to)
  }

  const unresolved: string[] = []
  const prefix = `(?:${escapeRe(base)}|(?<=["'(])${escapeRe(basePath)})`
  const pageLink = new RegExp(`${prefix}/books/([^/\\s"'<>()#?]+)/page/([^/\\s"'<>()#?]+)`, 'g')
  out = out.replace(pageLink, (match, book: string, page: string) => {
    const to = ctx.pagesBySlug.get(`${book}/${page}`)
    if (!to) unresolved.push(match)
    return to ?? match
  })
  const idLink = new RegExp(`${prefix}/link/(\\d+)`, 'g')
  out = out.replace(idLink, (match, id: string) => {
    const to = ctx.pagesById.get(Number(id))
    if (!to) unresolved.push(match)
    return to ?? match
  })
  return { content: out, unresolvedLinks: unresolved }
}

/**
 * A page is updated on a later import only when it changed in BookStack since
 * it was imported AND nobody edited the Aegis copy since then.
 */
export function shouldUpdate(opts: {
  sourceUpdatedAt: string | Date | null
  lastSourceUpdatedAt: string | Date | null
  articleUpdatedAt: string | Date
  importedAt: string | Date
}): 'update' | 'unchanged' | 'edited-here' {
  const t = (v: string | Date | null) => (v === null ? 0 : new Date(v).getTime())
  if (t(opts.sourceUpdatedAt) <= t(opts.lastSourceUpdatedAt)) return 'unchanged'
  // One second of slack: the import itself writes updated_at and imported_at.
  if (t(opts.articleUpdatedAt) > t(opts.importedAt) + 1000) return 'edited-here'
  return 'update'
}
