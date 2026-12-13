import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT at.*,
        (SELECT COUNT(*) FROM asset_subtypes ast WHERE ast.asset_type_id = at.id AND ast.is_active = true) as subtype_count
      FROM asset_types at
      WHERE at.organization_id = $1
      ORDER BY at.name
    `, [orgId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching asset types:', error)
    return serverError('Failed to fetch asset types', error)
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
      INSERT INTO asset_types (organization_id, name, description, icon, color)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [
      orgId,
      body.name.trim(),
      body.description?.trim() || null,
      body.icon?.trim() || null,
      body.color?.trim() || null,
    ])

    return created(result.rows[0])
  } catch (error: any) {
    if (error?.code === '23505') {
      return fail(409, 'conflict', 'An asset type with this name already exists')
    }
    console.error('Error creating asset type:', error)
    return serverError('Failed to create asset type', error)
  }
}
