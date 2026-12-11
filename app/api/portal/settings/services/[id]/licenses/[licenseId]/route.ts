import { allows, requireStaff } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { HOLDERS_KIND_LOCKED, getLicense, isUuid, licenseHasHolders, parseLicense, refusalMessage, setClause } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * One license of a service.
 *
 *   GET     staff    the license and seats used (holders: the license's People)
 *   PATCH   admins   change any field; who holds it (assigned_to) only while
 *                    nobody holds a seat
 *   DELETE  admins   deactivate; the people holding a seat keep their links
 */

type Params = { params: Promise<{ id: string; licenseId: string }> }
const notFound = () => NextResponse.json({ error: 'License not found' }, { status: 404 })

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id, licenseId } = await params
    const license = await getLicense(ctx.orgId, id, licenseId)
    return license ? NextResponse.json({ license, canEdit: allows(ctx.perms, { level: 'admin' }) }) : notFound()
  } catch (error) {
    console.error('Error loading license:', error)
    return NextResponse.json({ error: 'Failed to load the license' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    if (!isUuid(id) || !isUuid(licenseId)) return notFound()
    const parsed = parseLicense(await request.json().catch(() => null), false)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const before = await pool.query(
      'SELECT * FROM service_licenses WHERE id = $1 AND service_id = $2 AND organization_id = $3', [licenseId, id, admin.orgId])
    if (!before.rows[0]) return notFound()
    if (parsed.value.assigned_to !== undefined && parsed.value.assigned_to !== before.rows[0].assigned_to
        && await licenseHasHolders(admin.orgId, licenseId)) {
      return NextResponse.json({ error: HOLDERS_KIND_LOCKED }, { status: 409 })
    }
    const set = setClause(parsed.value, 4)
    await pool.query(
      `UPDATE service_licenses SET ${set.sql} WHERE id = $1 AND service_id = $2 AND organization_id = $3`,
      [licenseId, id, admin.orgId, ...set.values])
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'license_updated', actionCategory: 'update',
      entityType: 'license', entityId: licenseId, entityName: parsed.value.name ?? before.rows[0].name,
      oldValues: Object.fromEntries(Object.keys(parsed.value).map(k => [k, before.rows[0][k]])),
      newValues: parsed.value, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'license')
    if (r) return NextResponse.json({ error: r.error }, { status: r.status })
    console.error('Error updating license:', error)
    return NextResponse.json({ error: 'Failed to update the license' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    if (!isUuid(id) || !isUuid(licenseId)) return notFound()
    const res = await pool.query(
      `UPDATE service_licenses SET is_active = false, updated_at = now()
        WHERE id = $1 AND service_id = $2 AND organization_id = $3 RETURNING name`, [licenseId, id, admin.orgId])
    if (!res.rows[0]) return notFound()
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'license_deactivated', actionCategory: 'update',
      entityType: 'license', entityId: licenseId, entityName: res.rows[0].name,
      newValues: { is_active: false }, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deactivating license:', error)
    return NextResponse.json({ error: 'Failed to deactivate the license' }, { status: 500 })
  }
}
