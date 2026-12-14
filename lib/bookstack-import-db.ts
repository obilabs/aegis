/**
 * Importing a BookStack knowledge base: talks to BookStack's API (read-only:
 * only GET requests are ever sent) and writes categories, articles and images.
 * The pure parts live in lib/bookstack-import.ts.
 *
 * The API token is used for one run and never stored.
 */
import { pool } from './db'
import { logAudit } from './audit'
import { assertSafeFetchTarget } from './ssrf-guard'
import { uploadFile } from './storage'
import { toPlainText } from './article-render'
import {
  type BsBook, type BsChapter, type BsPageRef, type BsShelf,
  claimSlug, collectImageUrls, normalizeBaseUrl, pageContainerKey, planStructure,
  rewriteContent, shouldUpdate, slugify, tagsFrom,
} from './bookstack-import'

export const IMPORT_VISIBILITIES = ['internal', 'authenticated', 'public'] as const
export type ImportVisibility = (typeof IMPORT_VISIBILITIES)[number]

const SOURCE = 'bookstack'
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const PAGE_SIZE = 200

export interface BookStackConnection {
  baseUrl: string
  tokenId: string
  tokenSecret: string
}

export class ImportError extends Error {}

async function bsFetch(conn: BookStackConnection, url: string, opts: { auth?: boolean } = {}): Promise<Response> {
  await assertSafeFetchTarget(url, { allowPrivate: true })
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: opts.auth === false ? {} : { Authorization: `Token ${conn.tokenId}:${conn.tokenSecret}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
    // BookStack limits API calls per minute (180 by default); wait and retry.
    if (res.status === 429 && attempt < 5) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 30, 90)
      await new Promise((r) => setTimeout(r, wait * 1000))
      continue
    }
    return res
  }
}

async function apiGet<T>(conn: BookStackConnection, path: string): Promise<T> {
  const res = await bsFetch(conn, `${conn.baseUrl}/api/${path}`)
  if (res.status === 401 || res.status === 403) {
    throw new ImportError('BookStack refused the API token. Check the token ID and secret, and that its user may use the API.')
  }
  if (!res.ok) throw new ImportError(`BookStack answered ${res.status} for /api/${path.split('?')[0]}`)
  const type = res.headers.get('content-type') ?? ''
  if (!type.includes('json')) throw new ImportError(`BookStack did not answer with JSON for /api/${path.split('?')[0]}. Is the address right?`)
  return (await res.json()) as T
}

async function listAll<T>(conn: BookStackConnection, path: string): Promise<T[]> {
  const out: T[] = []
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await apiGet<{ data: T[]; total: number }>(conn, `${path}?count=${PAGE_SIZE}&offset=${offset}`)
    out.push(...page.data)
    if (page.data.length < PAGE_SIZE || out.length >= page.total) return out
  }
}

/** The BookStack version, from /api/system (v23.12+) or the page's stylesheet link. */
export async function bookStackVersion(conn: BookStackConnection): Promise<string | null> {
  try {
    const res = await bsFetch(conn, `${conn.baseUrl}/api/system`)
    if (res.ok) {
      const body = (await res.json()) as { version?: string }
      if (body.version) return body.version.replace(/^v/, '')
    }
  } catch { /* older versions have no /api/system */ }
  try {
    const res = await bsFetch(conn, `${conn.baseUrl}/login`, { auth: false })
    const m = (await res.text()).match(/styles\.css\?version=v?([\w.-]+)/)
    if (m) return m[1]
  } catch { /* unknown */ }
  return null
}

/** Checks the address and token, and that this BookStack has the pages API. */
export async function checkConnection(conn: BookStackConnection): Promise<{ version: string | null; pages: number; books: number; shelves: number }> {
  const version = await bookStackVersion(conn)
  const res = await bsFetch(conn, `${conn.baseUrl}/api/pages?count=1`)
  if (res.status === 404) {
    throw new ImportError(
      `This BookStack${version ? ` (v${version})` : ''} is too old: its API has no pages. Upgrade it to v22.11 or later with BookStack's own upgrade, then import.`,
    )
  }
  if (res.status === 401 || res.status === 403) {
    throw new ImportError('BookStack refused the API token. Check the token ID and secret, and that its user may use the API.')
  }
  if (!res.ok) throw new ImportError(`BookStack answered ${res.status}. Is the address right?`)
  const pages = ((await res.json()) as { total: number }).total
  const books = (await apiGet<{ total: number }>(conn, 'books?count=1')).total
  const shelves = (await apiGet<{ total: number }>(conn, 'shelves?count=1')).total
  return { version, pages, books, shelves }
}

interface PageDetail extends BsPageRef {
  name: string
  html: string
  markdown?: string
  editor?: string
  tags?: { name: string; value?: string }[]
  book_slug?: string
}

const IMAGE_TYPES: [string, (b: Buffer) => boolean][] = [
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => b.subarray(0, 4).toString('latin1') === 'GIF8'],
  ['image/webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
]

/** The image type from the file's first bytes; SVG and anything else is refused. */
export function sniffImageType(bytes: Buffer): string | null {
  for (const [type, test] of IMAGE_TYPES) if (bytes.length > 12 && test(bytes)) return type
  return null
}

type Counts = Record<'categories_created' | 'categories_kept' | 'articles_created' | 'articles_updated' | 'articles_unchanged' | 'articles_edited_here' | 'images' | 'problems', number>

export interface ImportOptions {
  orgId: string
  userId: string
  visibility: ImportVisibility
}

/** Starts a run row and returns its id; the import itself runs in runImport. */
export async function startRun(conn: BookStackConnection, opts: ImportOptions, version: string | null): Promise<string> {
  const r = await pool.query(
    `INSERT INTO kb_import_runs (organization_id, source, source_url, source_version, visibility, started_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [opts.orgId, SOURCE, conn.baseUrl, version, opts.visibility, opts.userId],
  )
  return r.rows[0].id
}

async function saveProgress(runId: string, counts: Counts, problems: string[]) {
  await pool.query(`UPDATE kb_import_runs SET counts = $2, problems = $3 WHERE id = $1`, [runId, counts, JSON.stringify(problems.slice(0, 200))])
}

/**
 * Imports everything. Never throws: the outcome is written to the run row.
 * Running it again for the same BookStack adds new items and updates pages
 * that changed there, unless the Aegis copy was edited since the import.
 */
export async function runImport(runId: string, connIn: BookStackConnection, opts: ImportOptions): Promise<void> {
  const conn = { ...connIn, baseUrl: normalizeBaseUrl(connIn.baseUrl) }
  const counts: Counts = {
    categories_created: 0, categories_kept: 0, articles_created: 0, articles_updated: 0,
    articles_unchanged: 0, articles_edited_here: 0, images: 0, problems: 0,
  }
  const problems: string[] = []
  const problem = (text: string) => { problems.push(text); counts.problems++ }

  try {
    // 1. Read the structure.
    const shelfRefs = await listAll<{ id: number }>(conn, 'shelves')
    const shelves: BsShelf[] = []
    for (const s of shelfRefs) {
      const d = await apiGet<{ id: number; name: string; description?: string; books?: { id: number }[] }>(conn, `shelves/${s.id}`)
      shelves.push({ id: d.id, name: d.name, description: d.description, books: (d.books ?? []).map((b) => b.id) })
    }
    const books = await listAll<BsBook>(conn, 'books')
    const chapters = await listAll<BsChapter>(conn, 'chapters')
    const pageRefs = (await listAll<BsPageRef & { name: string; book_slug?: string }>(conn, 'pages')).filter((p) => !p.draft)
    const plan = planStructure(shelves, books, chapters)
    for (const m of plan.multiShelfBooks) problem(`Book "${m.book}" is on several shelves (${m.shelves.join(', ')}); it was put under "${m.shelves[0]}" only.`)

    // 2. What earlier runs imported from this BookStack.
    const mapped = await pool.query(
      `SELECT i.source_type, i.source_id, i.target_id, i.source_updated_at, i.imported_at,
              a.slug AS article_slug, a.updated_at AS article_updated_at, a.deleted_at AS article_deleted_at,
              c.id AS category_exists, c.slug AS category_slug
         FROM kb_import_items i
         LEFT JOIN kb_articles a ON i.target_type = 'article' AND a.id = i.target_id
         LEFT JOIN kb_categories c ON i.target_type = 'category' AND c.id = i.target_id
        WHERE i.organization_id = $1 AND i.source = $2 AND i.source_url = $3`,
      [opts.orgId, SOURCE, conn.baseUrl],
    )
    const prior = new Map(mapped.rows.map((r) => [`${r.source_type}:${r.source_id}`, r]))

    const record = async (sourceType: string, sourceId: number, targetType: string, targetId: string, sourceUpdatedAt: string | null) => {
      await pool.query(
        `INSERT INTO kb_import_items (organization_id, source, source_url, source_type, source_id, target_type, target_id, source_updated_at, imported_at, run_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9)
         ON CONFLICT (organization_id, source, source_url, source_type, source_id)
         DO UPDATE SET target_id = EXCLUDED.target_id, source_updated_at = EXCLUDED.source_updated_at, imported_at = NOW(), run_id = EXCLUDED.run_id`,
        [opts.orgId, SOURCE, conn.baseUrl, sourceType, String(sourceId), targetType, targetId, sourceUpdatedAt, runId],
      )
    }

    // 3. Categories, parents first.
    const takenCategorySlugs = new Set<string>(
      (await pool.query(`SELECT slug FROM kb_categories WHERE organization_id = $1`, [opts.orgId])).rows.map((r) => r.slug),
    )
    const categoryByKey = new Map<string, { id: string; slug: string }>()
    let order = (await pool.query(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM kb_categories WHERE organization_id = $1`, [opts.orgId])).rows[0].m as number
    for (const node of plan.nodes) {
      const was = prior.get(node.key)
      if (was?.category_exists) {
        categoryByKey.set(node.key, { id: was.target_id, slug: was.category_slug })
        counts.categories_kept++
        continue
      }
      const parent = node.parentKey ? categoryByKey.get(node.parentKey) : undefined
      const slug = claimSlug(slugify(node.name), takenCategorySlugs)
      const r = await pool.query(
        `INSERT INTO kb_categories (organization_id, name, slug, description, sort_order, is_system, parent_id)
         VALUES ($1, $2, $3, $4, $5, false, $6) RETURNING id`,
        [opts.orgId, node.name.slice(0, 100), slug, node.description, ++order, parent?.id ?? null],
      )
      categoryByKey.set(node.key, { id: r.rows[0].id, slug })
      await record(node.sourceType, node.sourceId, 'category', r.rows[0].id, null)
      counts.categories_created++
    }
    await saveProgress(runId, counts, problems)

    // 4. Article slugs first, so links between pages can point at them.
    const takenArticleSlugs = new Set<string>(
      (await pool.query(`SELECT slug FROM kb_articles WHERE organization_id = $1`, [opts.orgId])).rows.map((r) => r.slug),
    )
    const bookSlugById = new Map(books.map((b) => [b.id, b.slug]))
    const articlePath = new Map<number, string>()
    const articleSlug = new Map<number, string>()
    for (const p of pageRefs) {
      const was = prior.get(`page:${p.id}`)
      const slug = was?.article_slug && !was.article_deleted_at ? was.article_slug : claimSlug(slugify((p as { name: string }).name), takenArticleSlugs)
      articleSlug.set(p.id, slug)
      const category = categoryByKey.get(pageContainerKey(p))
      articlePath.set(p.id, `/portal/kb/${category?.slug ?? 'general'}/${slug}`)
    }
    const pagesBySlug = new Map<string, string>()
    for (const p of pageRefs) {
      const bookSlug = p.book_slug ?? bookSlugById.get(p.book_id)
      if (bookSlug) pagesBySlug.set(`${bookSlug}/${p.slug}`, articlePath.get(p.id)!)
    }

    // 5. Images already brought over by an earlier run.
    const images = new Map<string, string>(
      (await pool.query(`SELECT id, source_url FROM kb_images WHERE organization_id = $1 AND source_url IS NOT NULL`, [opts.orgId]))
        .rows.map((r) => [r.source_url, `/api/v1/kb/images/${r.id}`]),
    )

    // 6. Pages.
    for (const ref of pageRefs) {
      try {
        const was = prior.get(`page:${ref.id}`)
        if (was && !was.article_deleted_at && was.article_updated_at) {
          const decision = shouldUpdate({
            sourceUpdatedAt: ref.updated_at ?? null,
            lastSourceUpdatedAt: was.source_updated_at,
            articleUpdatedAt: was.article_updated_at,
            importedAt: was.imported_at,
          })
          if (decision === 'unchanged') { counts.articles_unchanged++; continue }
          if (decision === 'edited-here') {
            counts.articles_edited_here++
            problem(`"${(ref as { name: string }).name}" changed in BookStack but was edited in Aegis since the import, so it was left as it is.`)
            continue
          }
        }

        const page = await apiGet<PageDetail>(conn, `pages/${ref.id}`)
        const useMarkdown = page.editor === 'markdown' && !!page.markdown?.trim()
        let content = useMarkdown ? page.markdown! : page.html ?? ''

        for (const url of collectImageUrls(content, conn.baseUrl)) {
          if (images.has(url)) continue
          const saved = await importImage(conn, url, opts)
          if (saved) { images.set(url, saved); counts.images++ } else problem(`Image not brought over (${url.split('/').pop()}) on "${page.name}".`)
        }
        const rewritten = rewriteContent(content, { baseUrl: conn.baseUrl, images, pagesBySlug, pagesById: articlePath })
        content = rewritten.content
        for (const link of rewritten.unresolvedLinks.slice(0, 3)) problem(`Link on "${page.name}" points at a BookStack page that was not imported: ${link}`)

        const format = useMarkdown ? 'markdown' : 'html'
        const category = categoryByKey.get(pageContainerKey(page))
        const tags = tagsFrom(page.tags)
        const plain = toPlainText(content, format)
        const summary = plain.slice(0, 200)

        let articleId: string
        if (was && !was.article_deleted_at && was.article_updated_at) {
          articleId = was.target_id
          await pool.query(
            `UPDATE kb_articles SET title = $2, content = $3, content_plain = $4, content_format = $5, tags = $6, summary = $7, updated_at = NOW()
              WHERE id = $1`,
            [articleId, page.name, content, plain, format, tags, summary],
          )
          counts.articles_updated++
        } else {
          const r = await pool.query(
            `INSERT INTO kb_articles (organization_id, title, slug, summary, content, content_plain, category_id,
                                      visibility, status, tags, author_id, published_at, content_format)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'published', $9, $10, NOW(), $11) RETURNING id`,
            [opts.orgId, page.name, articleSlug.get(ref.id), summary, content, plain, category?.id ?? null,
             opts.visibility, tags, opts.userId, format],
          )
          articleId = r.rows[0].id
          counts.articles_created++
        }
        await record('page', ref.id, 'article', articleId, page.updated_at ?? null)
        try {
          const { queueEmbeddingJob } = await import('./queue')
          await queueEmbeddingJob('kb_articles', articleId, opts.orgId)
        } catch { /* search still works on text; embeddings are added later */ }
      } catch (err) {
        problem(`Page ${ref.id} ("${(ref as { name: string }).name}") failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      if ((counts.articles_created + counts.articles_updated) % 20 === 0) await saveProgress(runId, counts, problems)
    }

    await pool.query(
      `UPDATE kb_import_runs SET status = 'done', counts = $2, problems = $3, finished_at = NOW() WHERE id = $1`,
      [runId, counts, JSON.stringify(problems.slice(0, 200))],
    )
    logAudit({
      orgId: opts.orgId, userId: opts.userId, action: 'kb_import.complete', actionCategory: 'create',
      entityType: 'kb_import_run', entityId: runId, entityName: conn.baseUrl, newValues: { ...counts },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await pool.query(
      `UPDATE kb_import_runs SET status = 'failed', error = $2, counts = $3, problems = $4, finished_at = NOW() WHERE id = $1`,
      [runId, message, counts, JSON.stringify(problems.slice(0, 200))],
    ).catch(() => {})
    logAudit({
      orgId: opts.orgId, userId: opts.userId, action: 'kb_import.complete', actionCategory: 'create',
      entityType: 'kb_import_run', entityId: runId, entityName: conn.baseUrl, success: false, errorMessage: message,
    })
  }
}

/** Downloads one image from the BookStack and stores it. Returns its Aegis URL, or null. */
async function importImage(conn: BookStackConnection, url: string, opts: ImportOptions): Promise<string | null> {
  try {
    if (new URL(url).origin !== new URL(conn.baseUrl).origin) return null
    const res = await bsFetch(conn, url)
    if (!res.ok) return null
    const declared = Number(res.headers.get('content-length') ?? 0)
    if (declared > MAX_IMAGE_BYTES) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > MAX_IMAGE_BYTES) return null
    const type = sniffImageType(bytes)
    if (!type) return null
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'image').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
    const r = await pool.query(
      `INSERT INTO kb_images (organization_id, storage_key, file_name, content_type, size_bytes, source_url, created_by)
       VALUES ($1, 'pending:' || gen_random_uuid(), $2, $3, $4, $5, $6) RETURNING id`,
      [opts.orgId, name, type, bytes.length, url, opts.userId],
    )
    const id = r.rows[0].id as string
    const key = `${opts.orgId}/kb-images/${id}-${name}`
    try {
      await uploadFile(key, bytes, type)
    } catch (err) {
      await pool.query(`DELETE FROM kb_images WHERE id = $1`, [id])
      throw err
    }
    await pool.query(`UPDATE kb_images SET storage_key = $2 WHERE id = $1`, [id, key])
    return `/api/v1/kb/images/${id}`
  } catch {
    return null
  }
}

export async function recentRuns(orgId: string, limit = 10) {
  const r = await pool.query(
    `SELECT r.id, r.source, r.source_url, r.source_version, r.visibility, r.status, r.counts, r.problems, r.error,
            r.started_at, r.finished_at, NULLIF(TRIM(u.name), '') AS started_by_name
       FROM kb_import_runs r LEFT JOIN accounts u ON u.id = r.started_by
      WHERE r.organization_id = $1 ORDER BY r.started_at DESC LIMIT $2`,
    [orgId, limit],
  )
  return r.rows
}
