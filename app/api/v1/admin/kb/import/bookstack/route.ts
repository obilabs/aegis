/**
 * Import a BookStack knowledge base through its API.
 *
 * GET  -> recent import runs (with progress while one runs).
 * POST { url, token_id, token_secret, visibility, check_only? }
 *      check_only: checks the address and token and returns the counts.
 *      otherwise:  starts an import in the background and returns its run id.
 *
 * Only GET requests are sent to BookStack. The token is used for this run and
 * is not stored. Needs the kb:write permission, like other knowledge base imports.
 */
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { normalizeBaseUrl } from '@/lib/bookstack-import'
import {
  IMPORT_VISIBILITIES, ImportError, checkConnection, recentRuns, runImport, startRun,
  type ImportVisibility,
} from '@/lib/bookstack-import-db'

async function authorize(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return { error: fail(401, 'unauthorized', 'Unauthorized') }
  if (!(await hasPermission(ctx.userId, 'kb:write'))) {
    return { error: fail(403, 'forbidden', 'Requires the kb:write permission') }
  }
  return { ctx }
}

export async function GET(request: NextRequest) {
  const { ctx, error } = await authorize(request)
  if (error) return error
  return ok({ runs: await recentRuns(ctx.orgId) })
}

export async function POST(request: NextRequest) {
  const { ctx, error } = await authorize(request)
  if (error) return error

  const body = await request.json().catch(() => null)
  const url = typeof body?.url === 'string' ? body.url : ''
  const tokenId = typeof body?.token_id === 'string' ? body.token_id.trim() : ''
  const tokenSecret = typeof body?.token_secret === 'string' ? body.token_secret.trim() : ''
  const visibility = (body?.visibility ?? 'internal') as ImportVisibility
  if (!url || !tokenId || !tokenSecret) {
    return fail(400, 'invalid_request', 'The BookStack address, token ID and token secret are all needed.')
  }
  if (!(IMPORT_VISIBILITIES as readonly string[]).includes(visibility)) {
    return fail(400, 'invalid_request', 'Unknown visibility')
  }
  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(url)
    if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw new Error()
  } catch {
    return fail(400, 'invalid_request', 'That is not a web address.')
  }
  const conn = { baseUrl, tokenId, tokenSecret }

  let check
  try {
    check = await checkConnection(conn)
  } catch (err) {
    const message = err instanceof ImportError ? err.message : `Could not reach BookStack: ${err instanceof Error ? err.message : 'unknown error'}`
    return fail(400, 'invalid_request', message)
  }
  if (body?.check_only) return ok({ checked: true, ...check })

  const running = await pool.query(
    `SELECT 1 FROM kb_import_runs WHERE organization_id = $1 AND status = 'running' AND started_at > NOW() - INTERVAL '6 hours'`,
    [ctx.orgId],
  )
  if (running.rowCount) return fail(409, 'conflict', 'An import is already running.')

  const opts = { orgId: ctx.orgId, userId: ctx.userId, visibility }
  const runId = await startRun(conn, opts, check.version)
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'kb_import.start', actionCategory: 'create',
    entityType: 'kb_import_run', entityId: runId, entityName: baseUrl,
    newValues: { source: 'bookstack', version: check.version, visibility, pages: check.pages },
    actorIp: getClientIp(request.headers),
  })
  // Runs after the response; progress is read back from the run row.
  void runImport(runId, conn, opts)
  return ok({ run_id: runId, ...check }, { status: 202 })
}
