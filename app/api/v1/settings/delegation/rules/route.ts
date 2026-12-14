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
        dr.id, dr.name, dr.description,
        dr.delegator_type, dr.delegator_id,
        u.name as delegator_name,
        dr.action, dr.target_scope,
        dr.target_group_id,
        dr.requires_justification,
        dr.max_cost,
        dr.is_active,
        dr.starts_at, dr.ends_at,
        dr.created_at
      FROM delegation_rules dr
      LEFT JOIN accounts u ON dr.delegator_id = u.id
      WHERE dr.organization_id = $1
      ORDER BY dr.name ASC
    `, [orgId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching delegation rules:', error)
    return serverError('Failed to fetch delegation rules', error)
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
    if (!body.delegator_type?.trim()) {
      return fail(400, 'invalid_request', 'Delegator type is required')
    }
    if (!body.action?.trim()) {
      return fail(400, 'invalid_request', 'Action is required')
    }
    if (!body.target_scope?.trim()) {
      return fail(400, 'invalid_request', 'Target scope is required')
    }

    const result = await pool.query(`
      INSERT INTO delegation_rules (
        organization_id, name, description,
        delegator_type, delegator_id,
        action, target_scope, target_group_id,
        requires_justification, max_cost,
        is_active, starts_at, ends_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [
      orgId,
      body.name.trim(),
      body.description?.trim() || null,
      body.delegator_type.trim(),
      body.delegator_id || null,
      body.action.trim(),
      body.target_scope.trim(),
      body.target_group_id || null,
      body.requires_justification ?? false,
      body.max_cost ?? null,
      body.is_active ?? true,
      body.starts_at || null,
      body.ends_at || null,
    ])

    return created(result.rows[0])
  } catch (error) {
    console.error('Error creating delegation rule:', error)
    return serverError('Failed to create delegation rule', error)
  }
}
