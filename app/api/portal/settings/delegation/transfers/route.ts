import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { createStandIn } from '@/lib/stand-ins'
import { getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { orgId } = ctx
    const { searchParams } = new URL(request.url)
    const activeOnly = searchParams.get('active') === 'true'

    let queryText = `
      SELECT
        dt.id,
        dt.delegator_id,
        CONCAT(u1.first_name, ' ', u1.last_name) as delegator_name,
        u1.email as delegator_email,
        dt.delegate_id,
        CONCAT(u2.first_name, ' ', u2.last_name) as delegate_name,
        u2.email as delegate_email,
        dt.delegation_type,
        dt.actions,
        dt.starts_at, dt.ends_at,
        dt.notify_on_action,
        dt.reason,
        dt.is_active,
        dt.created_at
      FROM delegation_transfers dt
      JOIN users u1 ON dt.delegator_id = u1.id
      JOIN users u2 ON dt.delegate_id = u2.id
      WHERE dt.organization_id = $1
    `

    if (activeOnly) {
      queryText += ` AND dt.is_active = true AND dt.starts_at <= NOW() AND dt.ends_at >= NOW()`
    }

    queryText += ` ORDER BY dt.starts_at DESC`

    const result = await pool.query(queryText, [orgId])

    return NextResponse.json({ transfers: result.rows })
  } catch (error) {
    console.error('Error fetching delegation transfers:', error)
    return NextResponse.json({ error: 'Failed to fetch delegation transfers' }, { status: 500 })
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
      return NextResponse.json({ error: 'Delegator is required' }, { status: 400 })
    }
    if (!body.delegate_id) {
      return NextResponse.json({ error: 'Delegate is required' }, { status: 400 })
    }
    if (!body.delegation_type?.trim()) {
      return NextResponse.json({ error: 'Delegation type is required' }, { status: 400 })
    }
    if (!body.starts_at) {
      return NextResponse.json({ error: 'Start date is required' }, { status: 400 })
    }
    if (!body.ends_at) {
      return NextResponse.json({ error: 'End date is required' }, { status: 400 })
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
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    return NextResponse.json(result.row, { status: 201 })
  } catch (error) {
    console.error('Error creating delegation transfer:', error)
    return NextResponse.json({ error: 'Failed to create delegation transfer' }, { status: 500 })
  }
}
