import { pool } from '@/lib/db'
import { requireCapability } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { updateTicketStatusSchema } from '@/lib/ticket-status-schema'
import { NextRequest, NextResponse } from 'next/server'

type Ctx = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f-]{36}$/i

/**
 * Edit a status, make it the default, or turn it on or off.
 * The default status is what new tickets get, so it cannot be turned off,
 * and making one the default turns the flag off on every other status.
 */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const parsed = updateTicketStatusSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }
  const d = parsed.data
  if (Object.keys(d).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const before = (await client.query(
      'SELECT * FROM ticket_statuses WHERE id = $1 AND organization_id = $2 FOR UPDATE', [id, ctx.orgId])).rows[0]
    if (!before) {
      await client.query('ROLLBACK')
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }
    const enabledAfter = d.is_enabled ?? before.is_enabled
    if ((d.is_default || before.is_default) && !enabledAfter) {
      await client.query('ROLLBACK')
      return NextResponse.json({ error: 'The default status cannot be turned off. Make another status the default first.' }, { status: 409 })
    }
    if (d.is_default) {
      await client.query('UPDATE ticket_statuses SET is_default = false WHERE organization_id = $1 AND id <> $2', [ctx.orgId, id])
    }
    const sets: string[] = []
    const values: unknown[] = [id, ctx.orgId]
    for (const [k, v] of Object.entries(d)) {
      values.push(v)
      sets.push(`${k} = $${values.length}`)
      if (k === 'base_status') {
        values.push(v, v === 'closed')
        sets.push(`mapped_state = $${values.length - 1}`, `is_closed = $${values.length}`)
      }
    }
    const after = (await client.query(
      `UPDATE ticket_statuses SET ${sets.join(', ')}, updated_at = NOW()
       WHERE id = $1 AND organization_id = $2 RETURNING id, name`, values)).rows[0]
    await client.query('COMMIT')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'ticket_status_updated', actionCategory: 'update',
      entityType: 'ticket_statuses', entityId: id, entityName: after.name,
      oldValues: Object.fromEntries(Object.keys(d).map(k => [k, before[k]])), newValues: d,
      actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ status: after })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if ((error as { code?: string }).code === '23505') {
      return NextResponse.json({ error: 'A status with that name already exists' }, { status: 409 })
    }
    console.error('Error updating ticket status:', error)
    return NextResponse.json({ error: 'Failed to update ticket status' }, { status: 500 })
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
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const row = (await pool.query(
    `SELECT s.name, s.is_system, s.is_default,
       (SELECT COUNT(*)::int FROM tickets t WHERE t.status_id = s.id)
       + (SELECT COUNT(*)::int FROM ticket_status_history h WHERE h.from_status_id = s.id OR h.to_status_id = s.id) AS uses
     FROM ticket_statuses s WHERE s.id = $1 AND s.organization_id = $2`, [id, ctx.orgId])).rows[0]
  if (!row) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (row.is_system) return NextResponse.json({ error: 'Built-in statuses cannot be deleted; turn it off instead.' }, { status: 409 })
  if (row.is_default) return NextResponse.json({ error: 'The default status cannot be deleted.' }, { status: 409 })
  if (row.uses > 0) {
    return NextResponse.json({ error: 'Tickets have used this status, so it is kept for their history. Turn it off instead.' }, { status: 409 })
  }
  await pool.query(
    'DELETE FROM ticket_status_transitions WHERE from_status_id = $1 OR to_status_id = $1', [id])
  await pool.query('DELETE FROM ticket_statuses WHERE id = $1 AND organization_id = $2', [id, ctx.orgId])
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'ticket_status_deleted', actionCategory: 'delete',
    entityType: 'ticket_statuses', entityId: id, entityName: row.name, actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ ok: true })
}
