import { NextRequest, NextResponse } from 'next/server'
import { createRecord } from '@/lib/operations-records-api'
import { requireStaff } from '@/lib/access'
import { auth } from '@/lib/auth'
import { query } from '@/lib/db'
import { getOrgId } from '@/lib/org'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()

  try {
    const rows = await query(
      `SELECT
        n.id, n.name, n.description, n.network, n.gateway, n.subnet_mask,
        n.dhcp_enabled, n.dhcp_start, n.dhcp_end, n.dhcp_server,
        n.dns_servers, n.vlan_id, n.vlan_name, n.notes,
        n.is_active, n.company_id, n.location_id,
        n.created_at, n.updated_at,
        co.name AS company_name,
        l.name AS location_name
      FROM networks n
      LEFT JOIN companies co ON n.company_id = co.id
      LEFT JOIN locations l ON n.location_id = l.id
      WHERE n.organization_id = $1 AND n.is_active = true
      ORDER BY n.name`,
      [orgId]
    )

    return NextResponse.json({ networks: rows })
  } catch (error) {
    console.error('Failed to fetch networks:', error)
    return NextResponse.json({ error: 'Failed to fetch networks' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  return createRecord(request, 'networks')
}
