import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireStaff } from '@/lib/access'
import { badRequest, conflict, noContent, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { departmentRefsProblem, departmentWriteRefusal, loadDepartment } from '@/lib/department-api'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/v1/departments/{id}: core departments.get. Staff only. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Department not found')
  try {
    const d = await loadDepartment(pool, id, ctx.orgId)
    return d ? ok(d) : notFound('Department not found')
  } catch (error) {
    console.error('Error reading department:', error)
    return serverError('Failed to read department')
  }
}

const TEXT = new Set(['name', 'code', 'description'])

/** PATCH /api/v1/departments/{id}: core departments.update. Needs departments:write, as before. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'departments:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Department not found')
  const body = await readCoreBody(request, 'departments.update')
  if (body instanceof NextResponse) return body
  const cols = Object.entries(body as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k, TEXT.has(k) && typeof v === 'string' ? v.trim() || null : v] as [string, unknown])
  if (cols.length === 0) return badRequest('No fields to update')
  if (body.name !== undefined && !body.name.trim()) return badRequest('A department needs a name.')
  try {
    const problem = await departmentRefsProblem(pool, ctx.orgId, id, body)
    if (problem) return badRequest(problem)
    const r = await pool.query(
      `UPDATE departments SET ${cols.map(([c], i) => `${c} = $${i + 3}`).join(', ')}, updated_at = now()
        WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, ctx.orgId, ...cols.map(([, v]) => v)],
    )
    if (r.rows.length === 0) return notFound('Department not found')
    const d = await loadDepartment(pool, id, ctx.orgId)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'department.update', actionCategory: 'update',
      entityType: 'departments', entityId: id, entityName: d?.name as string,
      newValues: body as Record<string, unknown>, actorIp: getClientIp(request.headers),
    })
    return ok(d)
  } catch (error) {
    const refused = departmentWriteRefusal(error)
    if (refused) return refused
    console.error('Error updating department:', error)
    return serverError('Failed to update department')
  }
}

/**
 * DELETE /api/v1/departments/{id}: core departments.delete. Needs
 * departments:delete, as before. A department is made inactive, never
 * removed; one with active sub-departments is refused.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'departments:delete')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Department not found')
  try {
    const children = await pool.query(
      'SELECT 1 FROM departments WHERE parent_id = $1 AND organization_id = $2 AND is_active = true LIMIT 1', [id, ctx.orgId])
    if (children.rows.length > 0) {
      return conflict('Cannot delete a department that has sub-departments. Remove or reassign them first.')
    }
    const r = await pool.query(
      `UPDATE departments SET is_active = false, updated_at = now() WHERE id = $1 AND organization_id = $2 RETURNING name`,
      [id, ctx.orgId])
    if (r.rows.length === 0) return notFound('Department not found')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'department.delete', actionCategory: 'delete',
      entityType: 'departments', entityId: id, entityName: r.rows[0].name, actorIp: getClientIp(request.headers),
    })
    return noContent()
  } catch (error) {
    console.error('Error deleting department:', error)
    return serverError('Failed to delete department')
  }
}
