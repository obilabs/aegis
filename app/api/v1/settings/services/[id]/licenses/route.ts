import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { isUuid, parseLicense, refusalMessage } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, refuse, serverError } from '@/lib/api-reply'

/**
 * POST /api/v1/settings/services/[id]/licenses (admins): add a license.
 * { name, cost?, currency_code?, billing_period?, seat_limit?, seat_count?, seat_unit?, assigned_to?, renews_on?, notes? }
 * A cost left empty stays empty ("Cost not entered"), never zero. Seats: a
 * number (fixed), seat_limit 'unlimited', or neither (not entered); see
 * parseLicense. assigned_to is people (default) or devices; seat_unit is what
 * one seat counts (default seat). A person's license is source 'manual' (the
 * column default); only a sync adds licenses of its own source.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id } = await params
    if (!isUuid(id)) return fail(404, 'not_found', 'Service not found')
    const svc = await pool.query('SELECT name FROM services WHERE id = $1 AND organization_id = $2', [id, admin.orgId])
    if (!svc.rows[0]) return fail(404, 'not_found', 'Service not found')
    const parsed = parseLicense(await request.json().catch(() => null), true)
    if (!parsed.ok) return fail(400, 'invalid_request', parsed.error)
    const f = parsed.value
    const res = await pool.query(
      `INSERT INTO licenses (organization_id, service_id, name, cost, currency_code, billing_period,
                             seat_limit, seat_count, seat_unit, assigned_to, renews_on, notes, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($13, 'seat'), COALESCE($9, 'people'), $10, $11, COALESCE($12, true))
       RETURNING id, name`,
      [admin.orgId, id, f.name, f.cost ?? null, f.currency_code ?? null, f.billing_period ?? null,
       f.seat_limit ?? 'not_entered', f.seat_count ?? null, f.assigned_to ?? null,
       f.renews_on ?? null, f.notes ?? null, f.is_active ?? null, f.seat_unit ?? null],
    )
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'license.create', actionCategory: 'create',
      entityType: 'license', entityId: res.rows[0].id, entityName: `${svc.rows[0].name}: ${res.rows[0].name}`,
      newValues: { ...f, service_id: id }, actorIp: getClientIp(request.headers),
    })
    return created({ id: res.rows[0].id })
  } catch (error) {
    const r = refusalMessage(error, 'license')
    if (r) return refuse(r.status, r.error)
    console.error('Error creating license:', error)
    return serverError('Failed to add the license', error)
  }
}
