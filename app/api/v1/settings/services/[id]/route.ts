import { allows, requirePermission } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { getService, isOrgCompany, isUuid, parseService, refusalMessage, setClause } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, refuse, serverError } from '@/lib/api-reply'

/**
 * One service (migration 111).
 *
 *   GET     staff    the service, its applications and licenses (seats used)
 *   PATCH   admins   change any field
 *   DELETE  admins   deactivate (the service, its applications and licenses stay)
 */

type Params = { params: Promise<{ id: string }> }
const notFound = () => fail(404, 'not_found', 'Service not found')

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'settings:read')
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id } = await params
    const service = await getService(ctx.orgId, id)
    return service ? ok({ service, canEdit: allows(ctx.perms, { level: 'admin' }) }) : notFound()
  } catch (error) {
    console.error('Error loading service:', error)
    return serverError('Failed to load the service', error)
  }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id } = await params
    if (!isUuid(id)) return notFound()
    const parsed = parseService(await request.json().catch(() => null), false)
    if (!parsed.ok) return fail(400, 'invalid_request', parsed.error)
    if (parsed.value.vendor_id && !(await isOrgCompany(admin.orgId, parsed.value.vendor_id))) {
      return fail(400, 'invalid_request', 'Vendor not found')
    }
    const before = await pool.query('SELECT * FROM services WHERE id = $1 AND organization_id = $2', [id, admin.orgId])
    if (!before.rows[0]) return notFound()
    const set = setClause(parsed.value, 3)
    await pool.query(`UPDATE services SET ${set.sql} WHERE id = $1 AND organization_id = $2`, [id, admin.orgId, ...set.values])
    const old = Object.fromEntries(Object.keys(parsed.value).map(k => [k, before.rows[0][k]]))
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'service.update', actionCategory: 'update',
      entityType: 'service', entityId: id, entityName: parsed.value.name ?? before.rows[0].name,
      oldValues: old, newValues: parsed.value, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'service')
    if (r) return refuse(r.status, r.error)
    console.error('Error updating service:', error)
    return serverError('Failed to update the service', error)
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id } = await params
    if (!isUuid(id)) return notFound()
    const res = await pool.query(
      `UPDATE services SET is_active = false, updated_at = now()
        WHERE id = $1 AND organization_id = $2 RETURNING name`, [id, admin.orgId])
    if (!res.rows[0]) return notFound()
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'service.deactivate', actionCategory: 'update',
      entityType: 'service', entityId: id, entityName: res.rows[0].name,
      newValues: { is_active: false }, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    console.error('Error deactivating service:', error)
    return serverError('Failed to deactivate the service', error)
  }
}
