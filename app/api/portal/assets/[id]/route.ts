import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId, getAuthContext } from '@/lib/org'
import { getUserPermissions } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { updateAssetSchema, UPDATABLE_ASSET_COLUMNS, isRetiredAssetStatus, ownershipProblem } from '@/lib/asset-schema'
import { releaseDeviceSeatsOfAssets, releasedDeviceSeatsMessage, type DeviceSeat } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()
    const { id } = await params

    const result = await pool.query(`
      SELECT
        a.id,
        a.name,
        a.asset_tag,
        COALESCE(at.name, a.type_id::text) as type,
        a.type_id,
        a.hostname,
        a.make,
        a.model,
        a.serial_number,
        a.status,
        a.primary_ip,
        a.primary_mac AS mac_address,
        a.os,
        a.purchase_date,
        a.warranty_expire,
        a.install_date,
        a.notes,
        a.contact_id,
        -- NULL when nobody is assigned (CONCAT alone gives ' ').
        NULLIF(TRIM(CONCAT(c.first_name, ' ', c.last_name)), '') as contact_name,
        (c.deleted_at IS NOT NULL) as contact_is_deleted,
        c.email as contact_email,
        c.work_phone as contact_phone,
        a.company_id,
        co.name as company_name,
        a.ownership,
        a.owned_by_company_id,
        oc.name as owned_by_company_name,
        a.ownership_ends_on,
        a.location_id,
        COALESCE(l.name, a.physical_location) as location_name,
        l.address_line1 as location_address,
        a.created_at,
        a.updated_at
      FROM assets a
      LEFT JOIN asset_types at ON a.type_id = at.id
      LEFT JOIN people c ON a.contact_id = c.id
      LEFT JOIN companies co ON a.company_id = co.id
      LEFT JOIN companies oc ON a.owned_by_company_id = oc.id
      LEFT JOIN locations l ON a.location_id = l.id
      WHERE a.id = $1
        AND a.organization_id = $2
        AND a.is_deleted = false
    `, [id, orgId])

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
    }

    // Get related tickets
    const tickets = await pool.query(`
      SELECT t.id, t.ticket_number, t.prefix, t.subject, ts.name as status, ts.color as status_color, t.created_at
      FROM tickets t
      LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
      WHERE t.asset_id = $1 AND t.organization_id = $2
      ORDER BY t.created_at DESC
      LIMIT 10
    `, [id, orgId])

    return NextResponse.json({
      ...result.rows[0],
      tickets: tickets.rows,
    })
  } catch (error) {
    console.error('Error fetching asset:', error)
    return NextResponse.json({ error: 'Failed to fetch asset' }, { status: 500 })
  }
}

/** Staff only, as for creating assets: end users with "own" access cannot change inventory. */
async function staffContext(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const perms = await getUserPermissions(ctx.userId)
  if (!perms.adminAccess && perms.ticketAccess === 'own') {
    return NextResponse.json({ error: 'Only staff can change assets' }, { status: 403 })
  }
  return ctx
}

/**
 * PATCH /api/portal/assets/[id]: change the fields sent. Referenced type,
 * company, contact and owning company must belong to this organization, and
 * the ownership fields must agree once merged with what is stored.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await staffContext(request)
    if (ctx instanceof NextResponse) return ctx
    const { id } = await params

    const parsed = updateAssetSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }
    const data = parsed.data as Record<string, unknown>

    const existing = await pool.query(
      'SELECT * FROM assets WHERE id = $1 AND organization_id = $2 AND is_deleted = false',
      [id, ctx.orgId],
    )
    if (existing.rows.length === 0) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

    // Back to owned: the owning company and end date go with it unless sent.
    if (data.ownership === 'owned') {
      if (!('owned_by_company_id' in data)) data.owned_by_company_id = null
      if (!('ownership_ends_on' in data)) data.ownership_ends_on = null
    }
    const ownership = ownershipProblem({ ...existing.rows[0], ...data } as Parameters<typeof ownershipProblem>[0])
    if (ownership) return NextResponse.json({ error: ownership }, { status: 400 })

    const refs: Array<[string, unknown, string]> = [
      ['asset_types', data.type_id, 'Asset type'],
      ['companies', data.company_id, 'Company'],
      ['people', data.contact_id, 'Contact'],
      ['companies', data.owned_by_company_id, 'Owning company'],
    ]
    for (const [table, refId, label] of refs) {
      if (!refId) continue
      const found = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND organization_id = $2`, [refId, ctx.orgId])
      if (found.rows.length === 0) return NextResponse.json({ error: `${label} not found` }, { status: 400 })
    }

    const sets: string[] = []
    const values: unknown[] = []
    for (const col of UPDATABLE_ASSET_COLUMNS) {
      if (!(col in data)) continue
      let v = data[col]
      if (col === 'notes') v = typeof v === 'string' && v.trim() ? v.trim() : null
      if ((col === 'type_id' || col === 'company_id' || col === 'contact_id' ||
           col === 'owned_by_company_id' || col === 'ownership_ends_on') && !v) v = null
      values.push(v)
      sets.push(`${col} = $${values.length}`)
    }
    if (sets.length === 0) return NextResponse.json({ error: 'No fields to update' }, { status: 400 })

    values.push(id, ctx.orgId)
    // Retiring the asset gives back its device licenses in the same
    // transaction (releaseDeviceSeatsOfAssets, migration 113).
    const client = await pool.connect()
    let result
    let released: DeviceSeat[] = []
    try {
      await client.query('BEGIN')
      result = await client.query(
        `UPDATE assets SET ${sets.join(', ')}, updated_at = NOW()
          WHERE id = $${values.length - 1} AND organization_id = $${values.length} AND is_deleted = false
          RETURNING id, name, asset_tag, status, updated_at`,
        values,
      )
      if (result.rows[0] && isRetiredAssetStatus(result.rows[0].status)) {
        released = await releaseDeviceSeatsOfAssets(client, {
          orgId: ctx.orgId, assetIds: [id], actor: { userId: ctx.userId, ip: getClientIp(request.headers) },
        })
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    if (!result.rows[0]) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

    const before = existing.rows[0]
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'asset.update', actionCategory: 'update',
      entityType: 'assets', entityId: id, entityName: result.rows[0].name,
      oldValues: Object.fromEntries(Object.keys(data).map(k => [k, before[k]])),
      newValues: data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({
      ...result.rows[0],
      released_device_licenses: released,
      released_message: releasedDeviceSeatsMessage(released),
    })
  } catch (error) {
    console.error('Error updating asset:', error)
    return NextResponse.json({ error: 'Failed to update asset' }, { status: 500 })
  }
}

/**
 * Soft delete: the row stays (tickets and history keep pointing at it) and
 * drops out of every list.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await staffContext(request)
    if (ctx instanceof NextResponse) return ctx
    const { id } = await params

    // Deleting the asset gives back its device licenses in the same
    // transaction (releaseDeviceSeatsOfAssets, migration 113).
    const client = await pool.connect()
    let result
    let released: DeviceSeat[] = []
    try {
      await client.query('BEGIN')
      result = await client.query(
        `UPDATE assets SET is_deleted = true, deleted_at = NOW(), deleted_by_user_id = $3, updated_at = NOW()
          WHERE id = $1 AND organization_id = $2 AND is_deleted = false
          RETURNING id, name`,
        [id, ctx.orgId, ctx.userId],
      )
      if (result.rows[0]) {
        released = await releaseDeviceSeatsOfAssets(client, {
          orgId: ctx.orgId, assetIds: [id], actor: { userId: ctx.userId, ip: getClientIp(request.headers) },
        })
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    if (result.rows.length === 0) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'asset.delete', actionCategory: 'delete',
      entityType: 'assets', entityId: id, entityName: result.rows[0].name,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({
      success: true,
      released_device_licenses: released,
      released_message: releasedDeviceSeatsMessage(released),
    })
  } catch (error) {
    console.error('Error deleting asset:', error)
    return NextResponse.json({ error: 'Failed to delete asset' }, { status: 500 })
  }
}
