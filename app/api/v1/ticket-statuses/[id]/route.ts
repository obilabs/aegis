import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { updateTicketStatusSchema } from '@/lib/ticket-status-schema'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'

type Ctx = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f-]{36}$/i

/**
 * Edit a status, make it the default, or turn it on or off.
 * The default status is what new tickets get, so it cannot be turned off,
 * and making one the default turns the flag off on every other status.
 */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const ctx = await requirePermission(request, 'settings:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return fail(404, 'not_found', 'Not found')
  const parsed = updateTicketStatusSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
  }
  const d = parsed.data
  if (Object.keys(d).length === 0) return fail(400, 'invalid_request', 'Nothing to change')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const before = (await client.query(
      'SELECT * FROM ticket_statuses WHERE id = $1 AND organization_id = $2 FOR UPDATE', [id, ctx.orgId])).rows[0]
    if (!before) {
      await client.query('ROLLBACK')
      return fail(404, 'not_found', 'Not found')
    }
    const enabledAfter = d.is_enabled ?? before.is_enabled
    if ((d.is_default || before.is_default) && !enabledAfter) {
      await client.query('ROLLBACK')
      return fail(409, 'conflict', 'The default status cannot be turned off. Make another status the default first.')
    }
    if (d.is_default) {
      await client.query('UPDATE ticket_statuses SET is_default = false WHERE organization_id = $1 AND id <> $2', [ctx.orgId, id])
    }
    const sets: string[] = []
    const values: unknown[] = [id, ctx.orgId]
    for (const [k, v] of Object.entries(d)) {
      values.push(v)
      sets.push(`${k} = $${values.length}`)
    }
    // mapped_state and is_closed follow base_status by trigger (migration 104).
    const after = (await client.query(
      `UPDATE ticket_statuses SET ${sets.join(', ')}, updated_at = NOW()
       WHERE id = $1 AND organization_id = $2 RETURNING id, name`, values)).rows[0]
    await client.query('COMMIT')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'ticket_status.update', actionCategory: 'update',
      entityType: 'ticket_statuses', entityId: id, entityName: after.name,
      oldValues: Object.fromEntries(Object.keys(d).map(k => [k, before[k]])), newValues: d,
      actorIp: getClientIp(request.headers),
    })
    return ok({ status: after })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if ((error as { code?: string }).code === '23505') {
      return fail(409, 'conflict', 'A status with that name already exists')
    }
    console.error('Error updating ticket status:', error)
    return fail(500, 'internal_error', 'Failed to update ticket status')
  } finally {
    client.release()
  }
}

/**
 * Delete a status nothing has ever used. Built-in statuses, the default, and
 * any status a ticket has had are kept (history must still read correctly);
 * those can be turned off instead.
 */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  const ctx = await requirePermission(request, 'settings:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return fail(404, 'not_found', 'Not found')
  const row = (await pool.query(
    `SELECT s.name, s.is_system, s.is_default,
       (SELECT COUNT(*)::int FROM tickets t WHERE t.status_id = s.id)
       + (SELECT COUNT(*)::int FROM ticket_status_history h WHERE h.from_status_id = s.id OR h.to_status_id = s.id) AS uses
     FROM ticket_statuses s WHERE s.id = $1 AND s.organization_id = $2`, [id, ctx.orgId])).rows[0]
  if (!row) return fail(404, 'not_found', 'Not found')
  if (row.is_system) return fail(409, 'conflict', 'Built-in statuses cannot be deleted; turn it off instead.')
  if (row.is_default) return fail(409, 'conflict', 'The default status cannot be deleted.')
  if (row.uses > 0) {
    return fail(409, 'conflict', 'Tickets have used this status, so it is kept for their history. Turn it off instead.')
  }
  await pool.query(
    'DELETE FROM ticket_status_transitions WHERE from_status_id = $1 OR to_status_id = $1', [id])
  await pool.query('DELETE FROM ticket_statuses WHERE id = $1 AND organization_id = $2', [id, ctx.orgId])
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'ticket_status.delete', actionCategory: 'delete',
    entityType: 'ticket_statuses', entityId: id, entityName: row.name, actorIp: getClientIp(request.headers),
  })
  return ok({})
}
