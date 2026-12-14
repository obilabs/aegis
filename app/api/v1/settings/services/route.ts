import { requirePermission } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { isOrgCompany, listServices, parseService, refusalMessage } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, pageOf, readListQuery, refuse, serverError } from '@/lib/api-reply'

/**
 * Services (migration 111): what the organization uses, with its applications
 * and licenses.
 *
 *   GET   staff    every service, with applications, licenses and seats used
 *   POST  admins   { name, description?, kind?, vendor_id?, request_handling?, approval_chain?, login_url?, notes? }
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const ctx = await requirePermission(request, 'settings:read')
  if (ctx instanceof NextResponse) return ctx
  try {
    return pageOf(await listServices(ctx.orgId), q)
  } catch (error) {
    console.error('Error listing services:', error)
    return serverError('Failed to load services', error)
  }
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const parsed = parseService(await request.json().catch(() => null), true)
    if (!parsed.ok) return fail(400, 'invalid_request', parsed.error)
    const f = parsed.value
    if (f.vendor_id && !(await isOrgCompany(admin.orgId, f.vendor_id))) {
      return fail(400, 'invalid_request', 'Vendor not found')
    }
    const res = await pool.query(
      `INSERT INTO services (organization_id, name, description, kind, vendor_id, request_handling, approval_chain, login_url, notes, is_active)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, 'it_fulfils'), $7, $8, $9, COALESCE($10, true))
       RETURNING id, name`,
      [admin.orgId, f.name, f.description ?? null, f.kind ?? null, f.vendor_id ?? null,
       f.request_handling ?? null, f.approval_chain ?? null, f.login_url ?? null, f.notes ?? null, f.is_active ?? null],
    )
    const row = res.rows[0]
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'service.create', actionCategory: 'create',
      entityType: 'service', entityId: row.id, entityName: row.name, newValues: f,
      actorIp: getClientIp(request.headers),
    })
    return created({ id: row.id })
  } catch (error) {
    const r = refusalMessage(error, 'service')
    if (r) return refuse(r.status, r.error)
    console.error('Error creating service:', error)
    return serverError('Failed to create the service', error)
  }
}
