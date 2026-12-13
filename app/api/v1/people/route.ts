import { hasPermission } from '@obilabs/core'
import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { actsAsAccount } from '@/lib/api-auth'
import { asCoreError, created, fail, listReply, readCoreBody, readListQuery, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { personSelect } from '@/lib/directory-sql'
import { loadPerson, personColumns, personWriteRefusal, seesAccounts } from '@/lib/people-api'
import { checkReportsTo } from '@/lib/people-directory'
import { requireScope } from '@/lib/require-scope'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/v1/people: core people.list. A session or key holding people:read.
 * Filters: person_type (staff | contact), company_id, department_id, search
 * (name or email), include_deleted=true (the trash; an administrator only,
 * for a caller acting as one person). Sorted by first then last name.
 */
export async function GET(request: NextRequest) {
  const scoped = await requireScope(request, 'people:read')
  if (scoped instanceof Response) return asCoreError(scoped)
  const ctx = scoped
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const url = new URL(request.url)
  const includeDeleted = url.searchParams.get('include_deleted') === 'true'
  if (includeDeleted && actsAsAccount(ctx) && !hasPermission(ctx.permissions, 'admin:full')) {
    return fail(403, 'insufficient_scope', 'Only an administrator can list deleted people.', { required_scope: 'admin:full' })
  }

  const where = ['p.organization_id = $1']
  const values: unknown[] = [ctx.orgId]
  if (!includeDeleted) where.push('p.deleted_at IS NULL')
  const type = url.searchParams.get('person_type')
  if (type) {
    if (type !== 'staff' && type !== 'contact') return fail(400, 'invalid_request', 'person_type must be staff or contact.')
    values.push(type); where.push(`p.person_type = $${values.length}`)
  }
  for (const key of ['company_id', 'department_id'] as const) {
    const v = url.searchParams.get(key)
    if (!v) continue
    if (!UUID.test(v)) return fail(400, 'invalid_request', `${key} must be an id.`)
    values.push(v); where.push(`p.${key} = $${values.length}`)
  }
  const search = url.searchParams.get('search')?.trim()
  if (search) {
    values.push(`%${search}%`)
    const n = values.length
    where.push(`(p.first_name ILIKE $${n} OR p.last_name ILIKE $${n} OR p.preferred_name ILIKE $${n} OR p.email ILIKE $${n})`)
  }

  try {
    const r = await pool.query(
      `${personSelect({ showAccount: seesAccounts(ctx.permissions) })}
        WHERE ${where.join(' AND ')}
        ORDER BY lower(COALESCE(p.first_name, '')), lower(COALESCE(p.last_name, '')), p.id
        LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing people:', error)
    return serverError('Failed to list people')
  }
}

/** POST /api/v1/people: core people.create. Needs people:write. */
export async function POST(request: NextRequest) {
  const ctx = await requirePermission(request, 'people:write')
  if (ctx instanceof NextResponse) return ctx
  const body = await readCoreBody(request, 'people.create')
  if (body instanceof NextResponse) return body

  const cols = personColumns(body as Record<string, unknown>)
  const client = await pool.connect()
  let person: Record<string, unknown> | null
  try {
    await client.query('BEGIN')
    if (body.reports_to_id) await checkReportsTo(client, null, ctx.orgId, body.reports_to_id)
    const names = ['organization_id', 'created_by', ...cols.map(([c]) => c)]
    const vals = [ctx.orgId, ctx.userId, ...cols.map(([, v]) => v)]
    const ins = await client.query(
      `INSERT INTO people (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
      vals,
    )
    person = await loadPerson(client, ins.rows[0].id, ctx.orgId, seesAccounts(ctx.perms.permissions))
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refused = personWriteRefusal(error)
    if (refused) return refused
    console.error('Error creating person:', error)
    return serverError('Failed to create person')
  } finally {
    client.release()
  }

  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'person.create', actionCategory: 'create',
    entityType: 'contacts', entityId: person!.id as string,
    entityName: [person!.first_name, person!.last_name].filter(Boolean).join(' ') || (person!.email as string | null) || undefined,
    newValues: body as Record<string, unknown>,
    actorIp: getClientIp(request.headers),
  })
  return created(person)
}
