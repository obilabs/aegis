/**
 * Create, update and remove for domains, certificates and networks. The field
 * definitions live in lib/operations-records.ts; this is the server half.
 *
 * "Remove" sets is_active = false: the row stays, so certificates and DNS
 * records that point at a domain keep their history, and the list APIs hide it.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { query } from '@/lib/db'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { OPERATIONS_RECORDS, recordSchema, toColumns, type RecordKind } from '@/lib/operations-records'

const UUID = /^[0-9a-f-]{36}$/i

async function guard(request: NextRequest, kind: RecordKind) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const type = OPERATIONS_RECORDS[kind] as { capability?: 'settings' }
  if (type.capability && !(await hasCapabilityOrAdmin(ctx.userId, type.capability))) {
    return NextResponse.json({ error: `Requires ${type.capability} capability` }, { status: 403 })
  }
  return ctx
}

/** Postgres refusing a value (bad CIDR, out-of-range date) is the caller's mistake, not a server error. */
function dbError(error: unknown, noun: string) {
  const code = (error as { code?: string })?.code
  if (code === '22P02' || code === '22007' || code === '22008') {
    return NextResponse.json({ error: `One of the values is not valid for a ${noun}` }, { status: 400 })
  }
  console.error(`Failed to save ${noun}:`, error)
  return NextResponse.json({ error: `Failed to save ${noun}` }, { status: 500 })
}

export async function createRecord(request: NextRequest, kind: RecordKind) {
  const ctx = await guard(request, kind)
  if (ctx instanceof NextResponse) return ctx
  const { table, noun } = OPERATIONS_RECORDS[kind]
  const parsed = recordSchema(kind, 'create').safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }
  const cols = toColumns(kind, parsed.data)
  try {
    const rows = await query<{ id: string; name: string; created_at: string }>(
      `INSERT INTO ${table} (organization_id, ${cols.map(c => c[0]).join(', ')})
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})
       RETURNING id, name, created_at`,
      [ctx.orgId, ...cols.map(c => c[1])],
    )
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: `${noun}_created`, actionCategory: 'create',
      entityType: table, entityId: rows[0].id, entityName: rows[0].name,
      newValues: parsed.data, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ [noun]: rows[0] }, { status: 201 })
  } catch (error) {
    return dbError(error, noun)
  }
}

export async function updateRecord(request: NextRequest, kind: RecordKind, id: string) {
  const ctx = await guard(request, kind)
  if (ctx instanceof NextResponse) return ctx
  const { table, noun } = OPERATIONS_RECORDS[kind]
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = recordSchema(kind, 'update').safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }
  const cols = toColumns(kind, parsed.data)
  if (cols.length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  const before = await query<Record<string, unknown>>(
    `SELECT * FROM ${table} WHERE id = $1 AND organization_id = $2 AND is_active = true`, [id, ctx.orgId])
  if (!before[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const rows = await query<{ id: string; name: string }>(
      `UPDATE ${table} SET ${cols.map((c, i) => `${c[0]} = $${i + 3}`).join(', ')}, updated_at = NOW()
       WHERE id = $1 AND organization_id = $2 RETURNING id, name`,
      [id, ctx.orgId, ...cols.map(c => c[1])],
    )
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: `${noun}_updated`, actionCategory: 'update',
      entityType: table, entityId: id, entityName: rows[0].name,
      oldValues: Object.fromEntries(cols.map(c => [c[0], before[0][c[0]]])),
      newValues: Object.fromEntries(cols),
      actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ [noun]: rows[0] })
  } catch (error) {
    return dbError(error, noun)
  }
}

export async function removeRecord(request: NextRequest, kind: RecordKind, id: string) {
  const ctx = await guard(request, kind)
  if (ctx instanceof NextResponse) return ctx
  const { table, noun } = OPERATIONS_RECORDS[kind]
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const rows = await query<{ name: string }>(
    `UPDATE ${table} SET is_active = false, updated_at = NOW()
     WHERE id = $1 AND organization_id = $2 AND is_active = true RETURNING name`,
    [id, ctx.orgId],
  )
  if (!rows[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: `${noun}_removed`, actionCategory: 'delete',
    entityType: table, entityId: id, entityName: rows[0].name, actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ ok: true })
}
