import { auth } from '@/lib/auth'
import { requirePermission } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const orgId = await getOrgId()

    // Verify the asset type belongs to this organization
    const typeResult = await pool.query(
      `SELECT id FROM asset_types WHERE id = $1 AND organization_id = $2`,
      [id, orgId]
    )

    if (typeResult.rows.length === 0) {
      return fail(404, 'not_found', 'Asset type not found')
    }

    const result = await pool.query(
      `SELECT * FROM asset_subtypes WHERE asset_type_id = $1 AND organization_id = $2 ORDER BY sort_order, name`,
      [id, orgId]
    )

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching asset subtypes:', error)
    return serverError('Failed to fetch asset subtypes', error)
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const { id } = await params
    const orgId = admin.orgId

    // Verify the asset type belongs to this organization
    const typeResult = await pool.query(
      `SELECT id FROM asset_types WHERE id = $1 AND organization_id = $2`,
      [id, orgId]
    )

    if (typeResult.rows.length === 0) {
      return fail(404, 'not_found', 'Asset type not found')
    }

    const body = await request.json()

    if (!body.name?.trim()) {
      return fail(400, 'invalid_request', 'Name is required')
    }

    // Auto-generate slug from name if not provided
    const slug = body.slug?.trim() || body.name.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')

    const result = await pool.query(`
      INSERT INTO asset_subtypes (asset_type_id, organization_id, name, slug, description, icon)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [
      id,
      orgId,
      body.name.trim(),
      slug,
      body.description?.trim() || null,
      body.icon?.trim() || null,
    ])

    return created(result.rows[0])
  } catch (error: any) {
    if (error?.code === '23505') {
      return fail(409, 'conflict', 'An asset subtype with this name or slug already exists')
    }
    console.error('Error creating asset subtype:', error)
    return serverError('Failed to create asset subtype', error)
  }
}
