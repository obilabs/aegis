import { pool } from '@/lib/db'
import { CONTENT_VERSION, SYSTEM_ARTICLE_SLUGS, seedSystemArticles } from '@/lib/seed-articles'
import { POLICY_SLUGS, seedPolicyArticles } from '@/lib/seed-policies'
import { PROCEDURE_SLUGS, seedProcedureArticles } from '@/lib/seed-procedures'
import { TRAINING_SLUGS, seedTrainingArticles } from '@/lib/seed-training'
import { summarizeBuiltIn, type BuiltInEntry, type BuiltInRow, type BuiltInSummary } from '@/lib/kb-builtin'

/** Everything this release ships, in one list. */
export function builtInCatalog(): BuiltInEntry[] {
  return [
    ...SYSTEM_ARTICLE_SLUGS.map((slug) => ({ slug, kind: 'guide' as const, version: CONTENT_VERSION })),
    ...[...POLICY_SLUGS, ...PROCEDURE_SLUGS, ...TRAINING_SLUGS].map((slug) => ({
      slug,
      kind: 'template' as const,
      version: null,
    })),
  ]
}

export async function builtInStatus(orgId: string): Promise<BuiltInSummary> {
  const catalog = builtInCatalog()
  const { rows } = await pool.query<BuiltInRow>(
    `SELECT slug, is_system, content_version
       FROM kb_articles
      WHERE organization_id = $1 AND slug = ANY($2::text[])`,
    [orgId, catalog.map((e) => e.slug)],
  )
  return summarizeBuiltIn(catalog, rows)
}

/** Loads new guide articles and updates the guide articles nobody has edited. */
export async function loadBuiltInGuide(orgId: string): Promise<void> {
  await seedSystemArticles(orgId)
}

/** Adds templates this install does not have. Never changes one it has. */
export async function loadBuiltInTemplates(orgId: string): Promise<Record<string, string>> {
  const results: Record<string, string> = {}
  const steps: [string, (id: string) => Promise<void>][] = [
    ['policies', seedPolicyArticles],
    ['procedures', seedProcedureArticles],
    ['training', seedTrainingArticles],
  ]
  for (const [name, run] of steps) {
    try {
      await run(orgId)
      results[name] = 'ok'
    } catch (err) {
      results[name] = err instanceof Error ? err.message : 'failed'
    }
  }
  return results
}

/**
 * Startup: bring the guide up to this release on the one organization, if
 * setup has created it. Returns the counts before and after, or null when
 * there is no organization yet.
 */
export async function upgradeBuiltInGuideAtStartup(): Promise<
  { orgId: string; before: BuiltInSummary; after: BuiltInSummary } | null
> {
  const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
  const orgId = org.rows[0]?.id
  if (!orgId) return null
  const before = await builtInStatus(orgId)
  if (before.guide.missing + before.guide.outdated > 0) await loadBuiltInGuide(orgId)
  const after = await builtInStatus(orgId)
  return { orgId, before, after }
}
