import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { placeColumnsSql } from '@/lib/location-places'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    // A location on the screens is a site; its city, region and country are
    // the places above it in the tree.
    const result = await pool.query(`
      SELECT l.id, l.name, l.address_line1 AS address, ${placeColumnsSql('l')},
             l.postal_code AS zip, COALESCE(ld.is_primary, false) AS is_primary
      FROM locations l
      LEFT JOIN aegis_location_details ld ON ld.location_id = l.id
      WHERE l.organization_id = $1 AND l.type = 'site' AND l.is_active
      ORDER BY COALESCE(ld.is_primary, false) DESC, l.name ASC
    `, [orgId])

    return NextResponse.json({ items: result.rows })
  } catch (error) {
    console.error('Error fetching locations:', error)
    return NextResponse.json({ error: 'Failed to fetch locations' }, { status: 500 })
  }
}
