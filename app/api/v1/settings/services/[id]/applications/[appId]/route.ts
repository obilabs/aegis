import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { isUuid, parseApplication, refusalMessage, setClause } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, refuse, serverError } from '@/lib/api-reply'

/**
 * One application of a service (admins).
 *
 *   PATCH   change any field (is_active: true to activate again)
 *   DELETE  deactivate; catalog items and requests that name it stay
 */

type Params = { params: Promise<{ id: string; appId: string }> }
const notFound = () => fail(404, 'not_found', 'Application not found')

export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, appId } = await params
    if (!isUuid(id) || !isUuid(appId)) return notFound()
    const parsed = parseApplication(await request.json().catch(() => null), false)
    if (!parsed.ok) return fail(400, 'invalid_request', parsed.error)
    const before = await pool.query(
      'SELECT * FROM applications WHERE id = $1 AND service_id = $2 AND organization_id = $3', [appId, id, admin.orgId])
    if (!before.rows[0]) return notFound()
    const set = setClause(parsed.value, 4)
    await pool.query(
      `UPDATE applications SET ${set.sql} WHERE id = $1 AND service_id = $2 AND organization_id = $3`,
      [appId, id, admin.orgId, ...set.values])
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'application.update', actionCategory: 'update',
      entityType: 'application', entityId: appId, entityName: parsed.value.name ?? before.rows[0].name,
      oldValues: Object.fromEntries(Object.keys(parsed.value).map(k => [k, before.rows[0][k]])),
      newValues: parsed.value, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    const r = refusalMessage(error, 'application')
    if (r) return refuse(r.status, r.error)
    console.error('Error updating application:', error)
    return serverError('Failed to update the application', error)
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, appId } = await params
    if (!isUuid(id) || !isUuid(appId)) return notFound()
    const res = await pool.query(
      `UPDATE applications SET is_active = false, updated_at = now()
        WHERE id = $1 AND service_id = $2 AND organization_id = $3 RETURNING name`, [appId, id, admin.orgId])
    if (!res.rows[0]) return notFound()
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'application.deactivate', actionCategory: 'update',
      entityType: 'application', entityId: appId, entityName: res.rows[0].name,
      newValues: { is_active: false }, actorIp: getClientIp(request.headers),
    })
    return ok({ success: true })
  } catch (error) {
    console.error('Error deactivating application:', error)
    return serverError('Failed to deactivate the application', error)
  }
}
