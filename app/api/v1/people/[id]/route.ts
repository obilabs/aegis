import { NextRequest, NextResponse } from 'next/server'
import { parseCoreBody, CoreShapeError } from '@obilabs/core'
import { requirePermission } from '@/lib/access'
import { asCoreError, badRequest, fail, forbidden, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { loadPerson, personColumns, personWriteRefusal, seesAccounts } from '@/lib/people-api'
import { checkReportsTo } from '@/lib/people-directory'
import { softDeletePerson } from '@/lib/person-delete'
import { alertRecoveryActivity, personIsEmergencyAccount } from '@/lib/recovery'
import { RELEASED_SEATS_HEADER, releasedSeatsHeader } from '@/lib/released-seats'
import { requireScope } from '@/lib/require-scope'
import type { HeldSeat } from '@/lib/services'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/v1/people/{id}: core people.get (deleted people too). Needs people:read. */
export async function GET(request: NextRequest, { params }: Params) {
  const scoped = await requireScope(request, 'people:read')
  if (scoped instanceof Response) return asCoreError(scoped)
  const { id } = await params
  if (!UUID.test(id)) return notFound('Person not found')
  try {
    const person = await loadPerson(pool, id, scoped.orgId, seesAccounts(scoped.permissions))
    return person ? ok(person) : notFound('Person not found')
  } catch (error) {
    console.error('Error reading person:', error)
    return serverError('Failed to read person')
  }
}

/**
 * PATCH /api/v1/people/{id}: core people.update. Needs people:write. A person
 * who becomes staff leaves their company; a manager is checked
 * (aegis_check_reports_to) in the same transaction as the write.
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'people:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Person not found')
  const body = await readCoreBody(request, 'people.update')
  if (body instanceof NextResponse) return body
  const cols = personColumns(body as Record<string, unknown>)
  if (cols.length === 0) return badRequest('No fields to update')

  const client = await pool.connect()
  let person: Record<string, unknown> | null
  try {
    await client.query('BEGIN')
    const current = await client.query(
      `SELECT person_type, company_id FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [id, ctx.orgId],
    )
    if (current.rows.length === 0) {
      await client.query('ROLLBACK')
      return notFound('Person not found')
    }
    // Only an owner edits the emergency account's person.
    if (await personIsEmergencyAccount(client, id)) {
      const owner = await client.query(
        `SELECT 1 FROM accounts WHERE id = $1 AND status = 'active' AND core_account_holds_owner(id)`, [ctx.userId])
      if (owner.rows.length === 0) {
        await client.query('ROLLBACK')
        return forbidden('Only an owner can change the emergency account.')
      }
    }
    const staff = (body.person_type ?? current.rows[0].person_type) === 'staff'
    if (staff && body.company_id) {
      await client.query('ROLLBACK')
      return badRequest('Only a contact links to a company')
    }
    // Staff belong to the organization, not a company.
    if (staff && body.company_id === undefined && current.rows[0].company_id) cols.push(['company_id', null])
    if (body.reports_to_id !== undefined) await checkReportsTo(client, id, ctx.orgId, body.reports_to_id)
    const sets = cols.map(([c], i) => `${c} = $${i + 3}`)
    await client.query(
      `UPDATE people SET ${sets.join(', ')} WHERE id = $1 AND organization_id = $2`,
      [id, ctx.orgId, ...cols.map(([, v]) => v)],
    )
    person = await loadPerson(client, id, ctx.orgId, seesAccounts(ctx.perms.permissions))
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refused = personWriteRefusal(error)
    if (refused) return refused
    console.error('Error updating person:', error)
    return serverError('Failed to update person')
  } finally {
    client.release()
  }

  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'person.update', actionCategory: 'update',
    entityType: 'contacts', entityId: id,
    entityName: [person!.first_name, person!.last_name].filter(Boolean).join(' ') || undefined,
    newValues: body as Record<string, unknown>,
    actorIp: getClientIp(request.headers),
  })
  return ok(person)
}

/**
 * DELETE /api/v1/people/{id}: core people.delete, a soft delete
 * (lib/person-delete.ts): the person's account is suspended and the seats
 * they held go back, in one transaction. Needs people:delete. The reply is
 * the person; the seats given back are in the X-Aegis-Released-Seats header.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'people:delete')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Person not found')

  let reason: string | null = null
  const text = await request.text()
  if (text.trim()) {
    try {
      reason = parseCoreBody('people.delete', JSON.parse(text)).deleted_reason?.trim() || null
    } catch (err) {
      if (err instanceof CoreShapeError || err instanceof SyntaxError) return badRequest('The request body does not match this endpoint.')
      throw err
    }
  }

  const actorIp = getClientIp(request.headers)
  const client = await pool.connect()
  let released: HeldSeat[]
  let suspendedAccountId: string | null
  let recoveryRow = false
  let person: Record<string, unknown> | null
  try {
    await client.query('BEGIN')
    const result = await softDeletePerson(client, { personId: id, orgId: ctx.orgId, actorId: ctx.userId, reason, actorIp })
    if (result.kind !== 'deleted') {
      await client.query('ROLLBACK')
      return result.kind === 'not_found'
        ? notFound('Person not found')
        : fail(result.status, result.status === 409 ? 'conflict' : 'forbidden', result.error)
    }
    released = result.released
    suspendedAccountId = result.suspendedAccountId
    recoveryRow = result.recoveryRow
    person = await loadPerson(client, id, ctx.orgId, seesAccounts(ctx.perms.permissions))
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('Error deleting person:', error)
    return serverError('Failed to delete person')
  } finally {
    client.release()
  }

  if (recoveryRow) await alertRecoveryActivity(pool)
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'person.delete', actionCategory: 'delete',
    entityType: 'contacts', entityId: id,
    newValues: released.length || suspendedAccountId
      ? { seats_released: released.map(s => s.license_id), account_suspended: suspendedAccountId }
      : undefined,
    actorIp,
  })
  return ok(person, { headers: { [RELEASED_SEATS_HEADER]: releasedSeatsHeader(released) } })
}
