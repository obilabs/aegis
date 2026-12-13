import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId, getAuthContext } from '@/lib/org'
import { getUserPermissions } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { createAssetSchema, ownershipProblem } from '@/lib/asset-schema'

/**
 * POST /api/portal/assets: create an asset.
 *
 * Staff only (a role with admin access or team/all ticket access); end users
 * with "own" access cannot add inventory. Referenced type, company, contact
 * and owning company must belong to this organization; a leased, rented or
 * vendor-owned asset names the company that owns it.
 */
export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const perms = await getUserPermissions(ctx.userId)
    if (!perms.adminAccess && perms.ticketAccess === 'own') {
      return NextResponse.json({ error: 'Only staff can add assets' }, { status: 403 })
    }

    const parsed = createAssetSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }
    const data = parsed.data
    const ownership = ownershipProblem(data)
    if (ownership) return NextResponse.json({ error: ownership }, { status: 400 })

    const refs: Array<[string, string | null | undefined, string]> = [
      ['asset_types', data.type_id, 'Asset type'],
      ['companies', data.company_id, 'Company'],
      ['people', data.contact_id, 'Contact'],
      ['companies', data.owned_by_company_id, 'Owning company'],
    ]
    for (const [table, id, label] of refs) {
      if (!id) continue
      const found = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND organization_id = $2`, [id, ctx.orgId])
      if (found.rows.length === 0) {
        return NextResponse.json({ error: `${label} not found` }, { status: 400 })
      }
    }

    const result = await pool.query(
      `INSERT INTO assets (
         organization_id, name, asset_tag, type_id, make, model, serial_number,
         hostname, status, company_id, contact_id, warranty_expire, notes,
         ownership, owned_by_company_id, ownership_ends_on
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING id, name, asset_tag, status, created_at`,
      [
        ctx.orgId, data.name, data.asset_tag, data.type_id || null, data.make, data.model,
        data.serial_number, data.hostname, data.status, data.company_id || null,
        data.contact_id || null, data.warranty_expire || null, data.notes?.trim() || null,
        data.ownership, data.owned_by_company_id || null, data.ownership_ends_on || null,
      ],
    )
    const asset = result.rows[0]

    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'asset.create', actionCategory: 'create',
      entityType: 'assets', entityId: asset.id, entityName: asset.name,
      newValues: data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(asset, { status: 201 })
  } catch (error) {
    console.error('Error creating asset:', error)
    return NextResponse.json({ error: 'Failed to create asset' }, { status: 500 })
  }
}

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
        a.id,
        a.name,
        a.asset_tag,
        COALESCE(at.name, a.type_id::text) as type,
        a.make,
        a.model,
        a.serial_number,
        a.status,
        CONCAT(c.first_name, ' ', c.last_name) as assigned_to,
        (c.deleted_at IS NOT NULL) as contact_is_deleted,
        COALESCE(l.name, a.physical_location) as location,
        a.primary_ip,
        a.os,
        a.warranty_expire,
        a.updated_at
      FROM assets a
      LEFT JOIN asset_types at ON a.type_id = at.id
      LEFT JOIN people c ON a.contact_id = c.id
      LEFT JOIN locations l ON a.location_id = l.id
      WHERE a.organization_id = $1
        AND a.is_deleted = false
      ORDER BY a.updated_at DESC
    `, [orgId])

    return NextResponse.json({ assets: result.rows })
  } catch (error) {
    console.error('Error fetching assets:', error)
    return NextResponse.json({ error: 'Failed to fetch assets' }, { status: 500 })
  }
}
