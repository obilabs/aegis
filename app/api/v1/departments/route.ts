import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireStaff } from '@/lib/access'
import { badRequest, created, listReply, readCoreBody, readListQuery, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { DEPARTMENT_SELECT } from '@/lib/directory-sql'
import { departmentRefsProblem, departmentWriteRefusal, loadDepartment } from '@/lib/department-api'

/**
 * GET /api/v1/departments: core departments.list, the active departments.
 * Staff only, as before. The page builds the tree from parent_id; headcounts
 * are GET /api/v1/people/counts?by=department.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const r = await pool.query(
      `${DEPARTMENT_SELECT} WHERE d.organization_id = $1 AND d.is_active = true
        ORDER BY lower(d.name), d.id LIMIT $2 OFFSET $3`,
      [ctx.orgId, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing departments:', error)
    return serverError('Failed to list departments')
  }
}

/** POST /api/v1/departments: core departments.create. Needs departments:write, like PATCH. */
export async function POST(request: NextRequest) {
  const ctx = await requirePermission(request, 'departments:write')
  if (ctx instanceof NextResponse) return ctx
  const body = await readCoreBody(request, 'departments.create')
  if (body instanceof NextResponse) return body
  if (!body.name.trim()) return badRequest('A department needs a name.')
  try {
    const problem = await departmentRefsProblem(pool, ctx.orgId, null, body)
    if (problem) return badRequest(problem)
    const ins = await pool.query(
      `INSERT INTO departments (organization_id, parent_id, name, code, description, head_id, cost_center_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [ctx.orgId, body.parent_id ?? null, body.name.trim(), body.code?.trim() || null, body.description?.trim() || null,
        body.head_id ?? null, body.cost_center_id ?? null, body.is_active ?? true],
    )
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'department.create', actionCategory: 'create',
      entityType: 'departments', entityId: ins.rows[0].id, entityName: body.name.trim(),
      newValues: body as Record<string, unknown>, actorIp: getClientIp(request.headers),
    })
    return created(await loadDepartment(pool, ins.rows[0].id, ctx.orgId))
  } catch (error) {
    const refused = departmentWriteRefusal(error)
    if (refused) return refused
    console.error('Error creating department:', error)
    return serverError('Failed to create department')
  }
}
