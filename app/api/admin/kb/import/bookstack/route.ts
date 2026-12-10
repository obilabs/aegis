/**
 * Import a BookStack knowledge base through its API.
 *
 * GET  -> recent import runs (with progress while one runs).
 * POST { url, token_id, token_secret, visibility, check_only? }
 *      check_only: checks the address and token and returns the counts.
 *      otherwise:  starts an import in the background and returns its run id.
 *
 * Only GET requests are sent to BookStack. The token is used for this run and
 * is not stored. Needs the settings capability, like other knowledge base imports.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { normalizeBaseUrl } from '@/lib/bookstack-import'
import {
  IMPORT_VISIBILITIES, ImportError, checkConnection, recentRuns, runImport, startRun,
  type ImportVisibility,
} from '@/lib/bookstack-import-db'

async function authorize(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!(await hasCapabilityOrAdmin(ctx.userId, 'settings'))) {
    return { error: NextResponse.json({ error: 'Requires settings capability' }, { status: 403 }) }
  }
  return { ctx }
}

export async function GET(request: NextRequest) {
  const { ctx, error } = await authorize(request)
  if (error) return error
  return NextResponse.json({ runs: await recentRuns(ctx.orgId) })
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
    return NextResponse.json({ error: 'The BookStack address, token ID and token secret are all needed.' }, { status: 400 })
  }
  if (!(IMPORT_VISIBILITIES as readonly string[]).includes(visibility)) {
    return NextResponse.json({ error: 'Unknown visibility' }, { status: 400 })
  }
  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(url)
    if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw new Error()
  } catch {
    return NextResponse.json({ error: 'That is not a web address.' }, { status: 400 })
  }
  const conn = { baseUrl, tokenId, tokenSecret }

  let check
  try {
    check = await checkConnection(conn)
  } catch (err) {
    const message = err instanceof ImportError ? err.message : `Could not reach BookStack: ${err instanceof Error ? err.message : 'unknown error'}`
    return NextResponse.json({ error: message }, { status: 400 })
  }
  if (body?.check_only) return NextResponse.json({ ok: true, ...check })

  const running = await pool.query(
    `SELECT 1 FROM kb_import_runs WHERE organization_id = $1 AND status = 'running' AND started_at > NOW() - INTERVAL '6 hours'`,
    [ctx.orgId],
  )
  if (running.rowCount) return NextResponse.json({ error: 'An import is already running.' }, { status: 409 })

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
  return NextResponse.json({ run_id: runId, ...check }, { status: 202 })
}
