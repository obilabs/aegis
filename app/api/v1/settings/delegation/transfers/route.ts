import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { createStandIn } from '@/lib/stand-ins'
import { getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, pageOf, readListQuery, refuse, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { orgId } = ctx
    const { searchParams } = new URL(request.url)
    const activeOnly = searchParams.get('active') === 'true'

    let queryText = `
      SELECT
        dt.id,
        dt.delegator_id,
        u1.name as delegator_name,
        u1.email as delegator_email,
        dt.delegate_id,
        u2.name as delegate_name,
        u2.email as delegate_email,
        dt.delegation_type,
        dt.actions,
        dt.starts_at, dt.ends_at,
        dt.notify_on_action,
        dt.reason,
        dt.is_active,
        dt.created_at
      FROM delegation_transfers dt
      JOIN accounts u1 ON dt.delegator_id = u1.id
      JOIN accounts u2 ON dt.delegate_id = u2.id
      WHERE dt.organization_id = $1
    `

    if (activeOnly) {
      queryText += ` AND dt.is_active = true AND dt.starts_at <= NOW() AND dt.ends_at >= NOW()`
    }

    queryText += ` ORDER BY dt.starts_at DESC`

    const result = await pool.query(queryText, [orgId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching delegation transfers:', error)
    return serverError('Failed to fetch delegation transfers', error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const orgId = admin.orgId
    const userId = admin.userId
    const body = await request.json()

    if (!body.delegator_id) {
      return fail(400, 'invalid_request', 'Delegator is required')
    }
    if (!body.delegate_id) {
      return fail(400, 'invalid_request', 'Delegate is required')
    }
    if (!body.delegation_type?.trim()) {
      return fail(400, 'invalid_request', 'Delegation type is required')
    }
    if (!body.starts_at) {
      return fail(400, 'invalid_request', 'Start date is required')
    }
    if (!body.ends_at) {
      return fail(400, 'invalid_request', 'End date is required')
    }
    // Same checks and audit as My Account's own stand-in (lib/stand-ins.ts).
    const result = await createStandIn({
      orgId,
      delegatorId: body.delegator_id,
      delegateId: body.delegate_id,
      delegationType: body.delegation_type.trim(),
      actions: body.actions || null,
      startsAt: body.starts_at,
      endsAt: body.ends_at,
      notifyOnAction: body.notify_on_action ?? true,
      reason: body.reason?.trim() || null,
      createdBy: userId,
      selfService: false,
      actorIp: getClientIp(request.headers),
    })
    if (!result.ok) return refuse(result.status, result.error)

    return created(result.row)
  } catch (error) {
    console.error('Error creating delegation transfer:', error)
    return serverError('Failed to create delegation transfer', error)
  }
}
