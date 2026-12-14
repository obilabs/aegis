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
    const { searchParams } = new URL(request.url)
    const platform = searchParams.get('platform')

    let queryText = `SELECT * FROM operating_systems WHERE organization_id = $1`
    const values: any[] = [orgId]

    if (platform) {
      queryText += ` AND platform = $2`
      values.push(platform)
    }

    queryText += ` ORDER BY sort_order, name`

    const result = await pool.query(queryText, values)

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching operating systems:', error)
    return serverError('Failed to fetch operating systems', error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const orgId = admin.orgId
    const body = await request.json()

    if (!body.platform?.trim()) {
      return fail(400, 'invalid_request', 'Platform is required')
    }
    if (!body.name?.trim()) {
      return fail(400, 'invalid_request', 'Name is required')
    }

    const result = await pool.query(`
      INSERT INTO operating_systems (organization_id, platform, name, version, build)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [
      orgId,
      body.platform.trim(),
      body.name.trim(),
      body.version?.trim() || null,
      body.build?.trim() || null,
    ])

    return created(result.rows[0])
  } catch (error: any) {
    if (error?.code === '23505') {
      return fail(409, 'conflict', 'An operating system with this name already exists')
    }
    console.error('Error creating operating system:', error)
    return serverError('Failed to create operating system', error)
  }
}
