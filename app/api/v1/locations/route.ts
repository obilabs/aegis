import { NextRequest, NextResponse } from 'next/server'
import { LOCATION_TYPES } from '@obilabs/core'
import { requireStaff } from '@/lib/access'
import { badRequest, listReply, readListQuery, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { LOCATION_SELECT } from '@/lib/location-api'

/**
 * GET /api/v1/locations: core locations.list, the active locations. Staff
 * only, as before. `?type=site` (or country, region, city) narrows the list;
 * the pickers ask for sites. The organization's primary site comes first.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const type = new URL(request.url).searchParams.get('type')
  if (type !== null && !(LOCATION_TYPES as readonly string[]).includes(type)) {
    return badRequest(`type must be one of ${LOCATION_TYPES.join(', ')}.`)
  }
  try {
    const r = await pool.query(
      `${LOCATION_SELECT}
        LEFT JOIN aegis_location_details ld ON ld.location_id = l.id
       WHERE l.organization_id = $1 AND l.is_active AND ($2::text IS NULL OR l.type = $2)
       ORDER BY COALESCE(ld.is_primary, false) DESC, l.name ASC, l.id
       LIMIT $3 OFFSET $4`,
      [ctx.orgId, type, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error fetching locations:', error)
    return serverError('Failed to fetch locations')
  }
}
