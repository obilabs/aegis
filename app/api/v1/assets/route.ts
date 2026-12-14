import { NextRequest, NextResponse } from 'next/server'
import { requireStaff, isStaffIdentity } from '@/lib/access'
import { validateApiRequest } from '@/lib/api-auth'
import {
  asCoreError, badRequest, created, fail, forbidden, listReply, readJson, readListQuery, serverError, unauthorized,
} from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { getUserPermissions } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { checkScope } from '@/lib/require-scope'
import { createAssetSchema, ownershipProblem } from '@/lib/asset-schema'

/**
 * GET /api/v1/assets: the asset list, for the portal and for integrations.
 *
 * A browser session gets the portal's check: staff only (admin, or team/all
 * ticket access), as the assets pages. An API key needs `assets:read`
 * (`checkScope`, unchanged for every key type); a personal key is also
 * capped by its owner, who must pass the same staff check. Filters:
 * `status`, `type` (asset type name). List reply with `limit` and `cursor`.
 */
export async function GET(request: NextRequest) {
  const ctx = await validateApiRequest(request)
  if (ctx instanceof Response) return asCoreError(ctx)
  let orgId: string
  const isSession = ctx.authMethod === 'session'
  if (isSession) {
    const staff = await requireStaff(request)
    if (staff instanceof NextResponse) return staff
    orgId = staff.orgId
  } else {
    const checked = await checkScope(request, ctx, 'assets:read')
    if (checked instanceof Response) return asCoreError(checked)
    if (ctx.keyType === 'personal' && !(await isStaffIdentity(ctx.userId))) {
      return forbidden("This key's owner cannot read assets.")
    }
    orgId = checked.orgId
  }

  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const url = new URL(request.url)
  const status = url.searchParams.get('status')
  const type = url.searchParams.get('type')

  try {
    const conditions = ['a.organization_id = $1', 'a.deleted_at IS NULL']
    const values: unknown[] = [orgId]
    if (status) { values.push(status); conditions.push(`a.status = $${values.length}`) }
    if (type) { values.push(type); conditions.push(`at.name ILIKE $${values.length}`) }
    values.push(q.limit + 1, q.offset)

    const result = await pool.query(`
      SELECT
        a.id, a.name, a.asset_tag,
        COALESCE(at.name, a.type_id::text) as type,
        a.make, a.model, a.serial_number, a.status,
        CONCAT(c.first_name, ' ', c.last_name) as assigned_to,
        c.email as assigned_email,
        (c.deleted_at IS NOT NULL) as contact_is_deleted,
        COALESCE(l.name, a.physical_location) as location,
        a.primary_ip, a.os, a.warranty_expire, a.created_at, a.updated_at
      FROM assets a
      LEFT JOIN asset_types at ON a.type_id = at.id
      LEFT JOIN people c ON a.contact_id = c.id
      LEFT JOIN locations l ON a.location_id = l.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY a.updated_at DESC, a.id
      LIMIT $${values.length - 1} OFFSET $${values.length}
    `, values)

    // A key gets the fields it always had; whether the assigned person has
    // left is shown to the portal's staff only.
    const rows = isSession
      ? result.rows
      : result.rows.map(({ contact_is_deleted: _gone, ...row }) => row)
    return listReply(rows, q)
  } catch (error) {
    console.error('Error fetching assets:', error)
    return serverError('Failed to fetch assets')
  }
}

/**
 * POST /api/v1/assets: create an asset. Browser session, staff only (a role
 * with admin access or team/all ticket access); end users with "own" access
 * cannot add inventory. Referenced type, company, contact and owning company
 * must belong to this organization; a leased, rented or vendor-owned asset
 * names the company that owns it.
 */
export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) return unauthorized()

    const perms = await getUserPermissions(ctx.userId)
    if (!perms.adminAccess && perms.ticketAccess === 'own') {
      return forbidden('Only staff can add assets')
    }

    const raw = await readJson<unknown>(request)
    if (raw instanceof NextResponse) return raw
    const parsed = createAssetSchema.safeParse(raw)
    if (!parsed.success) return badRequest('Validation failed', parsed.error.flatten())
    const data = parsed.data
    const ownership = ownershipProblem(data)
    if (ownership) return badRequest(ownership)

    const refs: Array<[string, string | null | undefined, string]> = [
      ['asset_types', data.type_id, 'Asset type'],
      ['companies', data.company_id, 'Company'],
      ['people', data.contact_id, 'Contact'],
      ['companies', data.owned_by_company_id, 'Owning company'],
    ]
    for (const [table, id, label] of refs) {
      if (!id) continue
      const found = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND organization_id = $2`, [id, ctx.orgId])
      if (found.rows.length === 0) return badRequest(`${label} not found`)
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

    return created(asset)
  } catch (error) {
    console.error('Error creating asset:', error)
    return fail(500, 'internal_error', 'Failed to create asset')
  }
}
