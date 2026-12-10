import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'
import { OWNER_MOVED } from '@/lib/item-links'
import { REQUEST_HANDLING, isRequestHandling } from '@/lib/request-routing'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT
        a.id, a.name, a.description, a.icon_url, a.access_levels,
        a.requires_approval, a.approval_levels, a.provisioning_notes,
        a.cost_per_license, a.license_type, a.is_active, a.request_handling,
        o.contact_id as owner_contact_id,
        o.name as owner_name,
        o.former as owner_is_former,
        a.vendor_id,
        c.name as vendor_name,
        a.created_at, a.updated_at
      FROM applications a
      -- The owner is an application_owner link to a contact (migration 109).
      LEFT JOIN LATERAL (
        SELECT oc.id as contact_id,
               NULLIF(btrim(concat_ws(' ', oc.first_name, oc.last_name)), '') as name,
               COALESCE(oc.is_deleted, false) as former
          FROM item_links il
          JOIN contacts oc ON oc.id = il.b_id
         WHERE il.organization_id = a.organization_id AND il.a_type = 'application'
           AND il.a_id = a.id AND il.b_type = 'contact' AND il.role = 'application_owner'
         LIMIT 1
      ) o ON true
      LEFT JOIN companies c ON a.vendor_id = c.id
      WHERE a.organization_id = $1
      ORDER BY a.name ASC
    `, [orgId])

    return NextResponse.json({ applications: result.rows })
  } catch (error) {
    console.error('Error fetching applications:', error)
    return NextResponse.json({ error: 'Failed to fetch applications' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const orgId = admin.orgId
    const body = await request.json()

    const { name, description, icon_url, access_levels, requires_approval,
            approval_levels, provisioning_notes, cost_per_license, license_type, vendor_id } = body
    const requestHandling = body.request_handling ?? 'owner_approves'
    if (!isRequestHandling(requestHandling)) {
      return NextResponse.json({ error: `request_handling must be one of: ${REQUEST_HANDLING.join(', ')}` }, { status: 400 })
    }

    if (!name?.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    }
    if (body.owner_id !== undefined) return NextResponse.json({ error: OWNER_MOVED }, { status: 400 })

    const result = await pool.query(
      `INSERT INTO applications (organization_id, name, description, icon_url,
        access_levels, requires_approval, approval_levels, provisioning_notes,
        cost_per_license, license_type, vendor_id, request_handling)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [orgId, name.trim(), description || null, icon_url || null,
       JSON.stringify(access_levels || ['Standard']), requires_approval ?? true,
       approval_levels || 1, provisioning_notes || null,
       cost_per_license || null, license_type || null, vendor_id || null, requestHandling]
    )

    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error: any) {
    if (error?.constraint === 'applications_organization_id_name_key') {
      return NextResponse.json({ error: 'An application with this name already exists' }, { status: 409 })
    }
    console.error('Error creating application:', error)
    return NextResponse.json({ error: 'Failed to create application' }, { status: 500 })
  }
}
