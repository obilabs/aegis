import { auth } from '@/lib/auth'
import { requirePermission } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT
        aw.id, aw.name, aw.description, aw.workflow_type,
        aw.escalation_enabled, aw.escalation_after_hours,
        aw.is_active, aw.created_at, aw.updated_at,
        u.name as escalation_to_name,
        (SELECT COUNT(*) FROM approval_workflow_steps WHERE workflow_id = aw.id) as step_count
      FROM approval_workflows aw
      LEFT JOIN accounts u ON aw.escalation_to = u.id
      WHERE aw.organization_id = $1
      ORDER BY aw.name ASC
    `, [orgId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching approval workflows:', error)
    return serverError('Failed to fetch approval workflows', error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const orgId = admin.orgId
    const body = await request.json()

    if (!body.name?.trim()) {
      return fail(400, 'invalid_request', 'Name is required')
    }

    const result = await pool.query(`
      INSERT INTO approval_workflows (
        organization_id, name, description, workflow_type,
        escalation_enabled, escalation_after_hours, escalation_to, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [
      orgId,
      body.name.trim(),
      body.description?.trim() || null,
      body.workflow_type || 'sequential',
      body.escalation_enabled ?? false,
      body.escalation_after_hours ?? 48,
      body.escalation_to || null,
      body.is_active ?? true,
    ])

    return created(result.rows[0])
  } catch (error) {
    console.error('Error creating approval workflow:', error)
    return serverError('Failed to create approval workflow', error)
  }
}
