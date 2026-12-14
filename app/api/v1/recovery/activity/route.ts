import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { badRequest, ok, readJson, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { getClientIp, logAudit } from '@/lib/audit'
import { acknowledgeRecoveryActivity, describeRecoveryAction, unacknowledgedRecoveryActivity } from '@/lib/recovery'

const ackBody = z.strictObject({ up_to: z.string().uuid() })

/**
 * GET /api/v1/recovery/activity: the emergency account's sign-ins and
 * actions that no administrator has acknowledged, newest first, for the
 * banner every owner and admin sees; `emailed` says whether the alert email
 * was queued. Administrators. An Aegis endpoint.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireAdmin(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const rows = await unacknowledgedRecoveryActivity(pool, ctx.orgId)
    return ok(rows.map(r => ({ ...r, summary: describeRecoveryAction(r.action, r.target_name) })))
  } catch (error) {
    return serverError('Failed to read the emergency account activity', error)
  }
}

/**
 * POST /api/v1/recovery/activity: an administrator acknowledges the rows up
 * to and including { up_to } (the newest they were shown). Audited.
 */
export async function POST(request: NextRequest) {
  const ctx = await requireAdmin(request)
  if (ctx instanceof NextResponse) return ctx
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = ackBody.safeParse(raw)
  if (!parsed.success) return badRequest('Name the newest row you saw (up_to).')
  try {
    const n = await acknowledgeRecoveryActivity(pool, ctx.orgId, ctx.userId, parsed.data.up_to)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'recovery_alert.acknowledge', actionCategory: 'update',
      entityType: 'audit_logs', entityId: parsed.data.up_to, newValues: { acknowledged: n },
      actorIp: getClientIp(request.headers),
    })
    return ok({ acknowledged: n })
  } catch (error) {
    return serverError('Failed to acknowledge the emergency account activity', error)
  }
}
