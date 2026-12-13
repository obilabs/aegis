/**
 * /api/admin/kb/reseed — built-in knowledge-base articles.
 *
 * GET  → how this install compares with what this release ships
 *        (lib/kb-builtin.ts): guide and templates, each with total, current,
 *        missing, outdated and edited counts.
 * POST → loads them. Body `{ "what": "guide" | "templates" | "all" }`,
 *        default "all" (the original behaviour of this endpoint).
 *        - guide: adds new guide articles and updates the ones nobody has
 *          edited. Also runs by itself at startup (instrumentation.ts).
 *        - templates: adds policies, procedures and training this install
 *          does not have; never changes one it has.
 *        An article an admin has edited is never overwritten: editing a
 *        built-in article's title, summary or text takes it over.
 *
 * Auth: admin-only. Every load is audited with the counts before and after.
 */

import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { builtInStatus, loadBuiltInGuide, loadBuiltInTemplates } from '@/lib/kb-builtin-db'
import { logAudit, getClientIp } from '@/lib/audit'

async function adminContext(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return { error: fail(401, 'unauthorized', 'Unauthorized') }
  if (!(await isAdminRequest(request))) {
    return { error: fail(403, 'forbidden', 'Admin only') }
  }
  return { ctx }
}

export async function GET(request: NextRequest) {
  const { ctx, error } = await adminContext(request)
  if (error) return error
  return ok({ status: await builtInStatus(ctx.orgId) })
}

export async function POST(request: NextRequest) {
  const { ctx, error } = await adminContext(request)
  if (error) return error
  const { orgId, userId } = ctx

  let what = 'all'
  try {
    const body = await request.json()
    if (body && typeof body.what === 'string') what = body.what
  } catch {
    // No body: keep the default.
  }
  if (!['guide', 'templates', 'all'].includes(what)) {
    return fail(400, 'invalid_request', 'what must be guide, templates or all')
  }

  const before = await builtInStatus(orgId)
  const results: Record<string, string> = {}

  if (what === 'guide' || what === 'all') {
    try {
      await loadBuiltInGuide(orgId)
      results.guide = 'ok'
    } catch (err) {
      results.guide = err instanceof Error ? err.message : 'failed'
    }
  }
  if (what === 'templates' || what === 'all') {
    Object.assign(results, await loadBuiltInTemplates(orgId))
  }

  const after = await builtInStatus(orgId)

  logAudit({
    orgId,
    userId,
    action: 'kb_article.reseed',
    actionCategory: 'settings',
    entityType: 'kb',
    entityName: 'built_in_articles',
    oldValues: { guide: before.guide, templates: before.templates },
    newValues: { what, results, guide: after.guide, templates: after.templates },
    actorIp: getClientIp(request.headers),
  })

  if (!Object.values(results).every((r) => r === 'ok')) {
    return fail(500, 'reseed_failed', 'Some built-in articles did not load.', { results, before, after })
  }
  return ok({ results, before, after })
}
