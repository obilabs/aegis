import { allows, requireStaff } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { getService, isOrgCompany, isUuid, parseService, refusalMessage, setClause } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * One service (migration 111).
 *
 *   GET     staff    the service, its applications and licenses (seats used)
 *   PATCH   admins   change any field
 *   DELETE  admins   deactivate (the service, its applications and licenses stay)
 */

type Params = { params: Promise<{ id: string }> }
const notFound = () => NextResponse.json({ error: 'Service not found' }, { status: 404 })

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id } = await params
    const service = await getService(ctx.orgId, id)
    return service ? NextResponse.json({ service, canEdit: allows(ctx.perms, { level: 'admin' }) }) : notFound()
  } catch (error) {
    console.error('Error loading service:', error)
    return NextResponse.json({ error: 'Failed to load the service' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id } = await params
    if (!isUuid(id)) return notFound()
    const parsed = parseService(await request.json().catch(() => null), false)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    if (parsed.value.vendor_id && !(await isOrgCompany(admin.orgId, parsed.value.vendor_id))) {
      return NextResponse.json({ error: 'Vendor not found' }, { status: 400 })
    }
    const before = await pool.query('SELECT * FROM services WHERE id = $1 AND organization_id = $2', [id, admin.orgId])
    if (!before.rows[0]) return notFound()
    const set = setClause(parsed.value, 3)
    await pool.query(`UPDATE services SET ${set.sql} WHERE id = $1 AND organization_id = $2`, [id, admin.orgId, ...set.values])
    const old = Object.fromEntries(Object.keys(parsed.value).map(k => [k, before.rows[0][k]]))
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'service_updated', actionCategory: 'update',
      entityType: 'service', entityId: id, entityName: parsed.value.name ?? before.rows[0].name,
      oldValues: old, newValues: parsed.value, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'service')
    if (r) return NextResponse.json({ error: r.error }, { status: r.status })
    console.error('Error updating service:', error)
    return NextResponse.json({ error: 'Failed to update the service' }, { status: 500 })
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
      orgId: admin.orgId, userId: admin.userId, action: 'service_deactivated', actionCategory: 'update',
      entityType: 'service', entityId: id, entityName: res.rows[0].name,
      newValues: { is_active: false }, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deactivating service:', error)
    return NextResponse.json({ error: 'Failed to deactivate the service' }, { status: 500 })
  }
}
