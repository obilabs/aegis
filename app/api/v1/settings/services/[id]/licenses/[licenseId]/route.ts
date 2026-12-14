import { allows, requirePermission } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import {
  HOLDERS_KIND_LOCKED, getLicense, isUuid, licenseHasHolders, parseLicense, refusalMessage, setClause, syncFilledChanges, syncFilledMessage,
} from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, refuse, serverError } from '@/lib/api-reply'

/**
 * One license of a service.
 *
 *   GET     staff    the license and seats used (holders: the license's People)
 *   PATCH   admins   change any field; who holds it (assigned_to) only while
 *                    nobody holds a seat. On a license a sync created, the
 *                    fields it fills (SYNC_FILLED_LICENSE_FIELDS) are read-only
 *   DELETE  admins   deactivate (not a synced license: the sync decides);
 *                    the people holding a seat keep their links
 */

type Params = { params: Promise<{ id: string; licenseId: string }> }
const notFound = () => fail(404, 'not_found', 'License not found')

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'settings:read')
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id, licenseId } = await params
    const license = await getLicense(ctx.orgId, id, licenseId)
    return license ? ok({ license, canEdit: allows(ctx.perms, { level: 'admin' }) }) : notFound()
  } catch (error) {
    console.error('Error loading license:', error)
    return serverError('Failed to load the license', error)
  }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    if (!isUuid(id) || !isUuid(licenseId)) return notFound()
    const parsed = parseLicense(await request.json().catch(() => null), false)
    if (!parsed.ok) return fail(400, 'invalid_request', parsed.error)
    const before = await pool.query(
      'SELECT * FROM licenses WHERE id = $1 AND service_id = $2 AND organization_id = $3', [licenseId, id, admin.orgId])
    if (!before.rows[0]) return notFound()
    if (syncFilledChanges(before.rows[0], parsed.value).length > 0) {
      return fail(409, 'conflict', syncFilledMessage(before.rows[0].source))
    }
    if (parsed.value.assigned_to !== undefined && parsed.value.assigned_to !== before.rows[0].assigned_to
        && await licenseHasHolders(admin.orgId, licenseId)) {
      return fail(409, 'conflict', HOLDERS_KIND_LOCKED)
    }
    const set = setClause(parsed.value, 4)
    await pool.query(
      `UPDATE licenses SET ${set.sql} WHERE id = $1 AND service_id = $2 AND organization_id = $3`,
      [licenseId, id, admin.orgId, ...set.values])
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'license.update', actionCategory: 'update',
      entityType: 'license', entityId: licenseId, entityName: parsed.value.name ?? before.rows[0].name,
      oldValues: Object.fromEntries(Object.keys(parsed.value).map(k => [k, before.rows[0][k]])),
      newValues: parsed.value, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'license')
    if (r) return refuse(r.status, r.error)
    console.error('Error updating license:', error)
    return serverError('Failed to update the license', error)
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    if (!isUuid(id) || !isUuid(licenseId)) return notFound()
    const found = await pool.query(
      'SELECT source FROM licenses WHERE id = $1 AND service_id = $2 AND organization_id = $3', [licenseId, id, admin.orgId])
    if (!found.rows[0]) return notFound()
    if (syncFilledChanges(found.rows[0], { is_active: false }).length > 0) {
      return fail(409, 'conflict', syncFilledMessage(found.rows[0].source))
    }
    const res = await pool.query(
      `UPDATE licenses SET is_active = false, updated_at = now()
        WHERE id = $1 AND service_id = $2 AND organization_id = $3 RETURNING name`, [licenseId, id, admin.orgId])
    if (!res.rows[0]) return notFound()
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'license.deactivate', actionCategory: 'update',
      entityType: 'license', entityId: licenseId, entityName: res.rows[0].name,
      newValues: { is_active: false }, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'license')
    if (r) return refuse(r.status, r.error)
    console.error('Error deactivating license:', error)
    return serverError('Failed to deactivate the license', error)
  }
}
