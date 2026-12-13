import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { badRequest, created, fail, listReply, readCoreBody, readListQuery, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { COMPANY_SELECT } from '@/lib/directory-sql'
import { accountManagerProblem, companyColumns, companyWriteRefusal, loadCompany } from '@/lib/company-api'
import { COMPANY_TYPES } from '@obilabs/core'

/**
 * GET /api/v1/companies: core companies.list, staff only (as before).
 * Filters: company_type, search (name or abbreviation), include_deleted=true.
 * Counts per company are GET /api/v1/people/counts, /api/v1/tickets/counts
 * and /api/v1/assets/counts with by=company.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const url = new URL(request.url)
  const where = ['c.organization_id = $1']
  const values: unknown[] = [ctx.orgId]
  if (url.searchParams.get('include_deleted') !== 'true') where.push('c.deleted_at IS NULL')
  const type = url.searchParams.get('company_type')
  if (type) {
    if (!(COMPANY_TYPES as readonly string[]).includes(type)) return fail(400, 'invalid_request', `company_type must be one of ${COMPANY_TYPES.join(', ')}.`)
    values.push(type); where.push(`c.company_type = $${values.length}`)
  }
  const search = url.searchParams.get('search')?.trim()
  if (search) {
    values.push(`%${search}%`)
    where.push(`(c.name ILIKE $${values.length} OR c.abbreviation ILIKE $${values.length})`)
  }
  try {
    const r = await pool.query(
      `${COMPANY_SELECT} WHERE ${where.join(' AND ')} ORDER BY lower(c.name), c.id
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing companies:', error)
    return serverError('Failed to list companies')
  }
}

/** POST /api/v1/companies: core companies.create, staff only (as before). */
export async function POST(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const body = await readCoreBody(request, 'companies.create')
  if (body instanceof NextResponse) return body
  if (!body.name.trim()) return badRequest('A company needs a name.')
  try {
    const problem = await accountManagerProblem(pool, ctx.orgId, body.account_manager_id)
    if (problem) return badRequest(problem)
    const cols = companyColumns(body as Record<string, unknown>)
    const names = ['organization_id', 'created_by', ...cols.map(([c]) => c)]
    const ins = await pool.query(
      `INSERT INTO companies (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      [ctx.orgId, ctx.userId, ...cols.map(([, v]) => v)],
    )
    const company = await loadCompany(pool, ins.rows[0].id, ctx.orgId)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'company.create', actionCategory: 'create',
      entityType: 'companies', entityId: ins.rows[0].id, entityName: body.name.trim(),
      newValues: body as Record<string, unknown>, actorIp: getClientIp(request.headers),
    })
    return created(company)
  } catch (error) {
    const refused = companyWriteRefusal(error)
    if (refused) return refused
    console.error('Error creating company:', error)
    return serverError('Failed to create company')
  }
}
