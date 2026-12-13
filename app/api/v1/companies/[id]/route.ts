import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { badRequest, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { accountManagerProblem, companyColumns, companyWriteRefusal, loadCompany } from '@/lib/company-api'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/v1/companies/{id}: core companies.get (a deleted company too). Staff only. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Company not found')
  try {
    const company = await loadCompany(pool, id, ctx.orgId)
    return company ? ok(company) : notFound('Company not found')
  } catch (error) {
    console.error('Error reading company:', error)
    return serverError('Failed to read company')
  }
}

/** PATCH /api/v1/companies/{id}: core companies.update. Staff only. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Company not found')
  const body = await readCoreBody(request, 'companies.update')
  if (body instanceof NextResponse) return body
  const cols = companyColumns(body as Record<string, unknown>)
  if (cols.length === 0) return badRequest('No fields to update')
  if (body.name !== undefined && !body.name.trim()) return badRequest('A company needs a name.')
  try {
    const problem = await accountManagerProblem(pool, ctx.orgId, body.account_manager_id)
    if (problem) return badRequest(problem)
    const r = await pool.query(
      `UPDATE companies SET ${cols.map(([c], i) => `${c} = $${i + 3}`).join(', ')}
        WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, ctx.orgId, ...cols.map(([, v]) => v)],
    )
    if (r.rows.length === 0) return notFound('Company not found')
    const company = await loadCompany(pool, id, ctx.orgId)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'company.update', actionCategory: 'update',
      entityType: 'companies', entityId: id, entityName: company?.name as string,
      newValues: body as Record<string, unknown>, actorIp: getClientIp(request.headers),
    })
    return ok(company)
  } catch (error) {
    const refused = companyWriteRefusal(error)
    if (refused) return refused
    console.error('Error updating company:', error)
    return serverError('Failed to update company')
  }
}

/** DELETE /api/v1/companies/{id}: core companies.delete, a soft delete. Staff only, as before. */
export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Company not found')
  try {
    const r = await pool.query(
      `UPDATE companies SET deleted_at = COALESCE(deleted_at, now()), deleted_by = COALESCE(deleted_by, $3)
        WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, ctx.orgId, ctx.userId],
    )
    if (r.rows.length === 0) return notFound('Company not found')
    const company = await loadCompany(pool, id, ctx.orgId)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'company.delete', actionCategory: 'delete',
      entityType: 'companies', entityId: id, entityName: company?.name as string,
      actorIp: getClientIp(request.headers),
    })
    return ok(company)
  } catch (error) {
    console.error('Error deleting company:', error)
    return serverError('Failed to delete company')
  }
}
