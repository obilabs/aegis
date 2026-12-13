import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { createTicketStatusSchema } from '@/lib/ticket-status-schema'

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT
        id, name, description, color, icon,
        base_status, sla_paused, is_default, is_system, is_enabled,
        sort_order, display_order
      FROM ticket_statuses
      WHERE organization_id = $1
      ORDER BY sort_order ASC, display_order ASC, name ASC
    `, [orgId])

    return NextResponse.json({ statuses: result.rows })
  } catch (error) {
    console.error('Error fetching ticket statuses:', error)
    return NextResponse.json({ error: 'Failed to fetch ticket statuses' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const ctx = await requirePermission(request, 'settings:write')
  if (ctx instanceof NextResponse) return ctx
  const parsed = createTicketStatusSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }
  const d = parsed.data
  try {
    // mapped_state and is_closed are derived from base_status by a trigger
    // (migration 104); base_status is the one source.
    const result = await pool.query(
      `INSERT INTO ticket_statuses
         (organization_id, name, description, color, icon, base_status, sla_paused,
          is_default, is_system, is_enabled, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false, false, true,
         COALESCE((SELECT MAX(sort_order) FROM ticket_statuses WHERE organization_id = $1), 0) + 10)
       RETURNING id, name`,
      [ctx.orgId, d.name, d.description ?? null, d.color, d.icon, d.base_status,
       d.sla_paused ?? d.base_status === 'pending'],
    )
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'ticket_status.create', actionCategory: 'create',
      entityType: 'ticket_statuses', entityId: result.rows[0].id, entityName: d.name,
      newValues: d, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ status: result.rows[0] }, { status: 201 })
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'A status with that name already exists' }, { status: 409 })
    }
    console.error('Error creating ticket status:', error)
    return NextResponse.json({ error: 'Failed to create ticket status' }, { status: 500 })
  }
}
