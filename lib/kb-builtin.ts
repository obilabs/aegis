/**
 * Built-in knowledge-base articles: what an install has, compared with what
 * this version of Aegis ships. Pure, so it is tested without a database.
 *
 * Two kinds ship:
 *  - the guide (lib/seed-articles.ts): the product's own documentation. It is
 *    loaded and updated automatically at startup, because it only describes
 *    Aegis and changes nothing anyone has to act on.
 *  - templates (policies, procedures, training): starting points for the
 *    organisation's own content. They are only ever added, never updated,
 *    and only when an admin asks, because a new policy is published and asks
 *    staff to acknowledge it.
 *
 * An admin who edits a built-in article's title, summary or text takes it
 * over: it stops being built in (is_system = false) and no later version
 * overwrites it.
 */

export type BuiltInKind = 'guide' | 'template'

export interface BuiltInEntry {
  slug: string
  kind: BuiltInKind
  /** The version this release ships; null for insert-only templates. */
  version: number | null
}

export interface BuiltInRow {
  slug: string
  is_system: boolean | null
  content_version: number | string | null
}

export interface BuiltInCounts {
  /** Articles this release ships. */
  total: number
  /** Present and at this release's version (or insert-only and present). */
  current: number
  /** Not on this install yet. */
  missing: number
  /** Built in, but older than this release's version. */
  outdated: number
  /** Edited here, so kept as the admin wrote it. */
  edited: number
}

export interface BuiltInSummary {
  guide: BuiltInCounts
  templates: BuiltInCounts
}

function emptyCounts(): BuiltInCounts {
  return { total: 0, current: 0, missing: 0, outdated: 0, edited: 0 }
}

export function summarizeBuiltIn(catalog: readonly BuiltInEntry[], rows: readonly BuiltInRow[]): BuiltInSummary {
  const bySlug = new Map(rows.map((r) => [r.slug, r]))
  const summary: BuiltInSummary = { guide: emptyCounts(), templates: emptyCounts() }
  for (const entry of catalog) {
    const counts = entry.kind === 'guide' ? summary.guide : summary.templates
    counts.total++
    const row = bySlug.get(entry.slug)
    if (!row) counts.missing++
    else if (row.is_system === false) counts.edited++
    else if (entry.version !== null && Number(row.content_version ?? 0) < entry.version) counts.outdated++
    else counts.current++
  }
  return summary
}

/** True when loading would change something on this install. */
export function hasPending(counts: BuiltInCounts): boolean {
  return counts.missing + counts.outdated > 0
}
