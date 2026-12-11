import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { isUuid, parseApplication, refusalMessage } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * POST /api/portal/settings/services/[id]/applications (admins): add an
 * application to the service. { name, description?, access_levels?,
 * requires_approval?, approval_levels?, provisioning_notes?, icon_url? }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id } = await params
    if (!isUuid(id)) return NextResponse.json({ error: 'Service not found' }, { status: 404 })
    const svc = await pool.query('SELECT name FROM services WHERE id = $1 AND organization_id = $2', [id, admin.orgId])
    if (!svc.rows[0]) return NextResponse.json({ error: 'Service not found' }, { status: 404 })
    const parsed = parseApplication(await request.json().catch(() => null), true)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const f = parsed.value
    const res = await pool.query(
      `INSERT INTO applications (organization_id, service_id, name, description, icon_url, access_levels,
                                 requires_approval, approval_levels, provisioning_notes, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, true), COALESCE($8, 1), $9, COALESCE($10, true))
       RETURNING id, name`,
      [admin.orgId, id, f.name, f.description ?? null, f.icon_url ?? null,
       JSON.stringify(f.access_levels ?? ['Standard']), f.requires_approval ?? null, f.approval_levels ?? null,
       f.provisioning_notes ?? null, f.is_active ?? null],
    )
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'application_created', actionCategory: 'create',
      entityType: 'application', entityId: res.rows[0].id, entityName: res.rows[0].name,
      newValues: { ...f, service_id: id, service_name: svc.rows[0].name }, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ id: res.rows[0].id }, { status: 201 })
  } catch (error) {
    const r = refusalMessage(error, 'application')
    if (r) return NextResponse.json({ error: r.error }, { status: r.status })
    console.error('Error creating application:', error)
    return NextResponse.json({ error: 'Failed to add the application' }, { status: 500 })
  }
}
