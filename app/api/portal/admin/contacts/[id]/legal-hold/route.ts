import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const legalHoldSchema = z.object({
  legal_hold: z.boolean(),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { session, userId, orgId } = ctx
    const { id } = await params

    if (!(await isAdminRequest(request))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    const parsed = legalHoldSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const result = await pool.query(
      `WITH p AS (
         SELECT id, first_name, last_name FROM people
          WHERE id = $1 AND organization_id = $2 AND erased_at IS NULL
       ), saved AS (
         INSERT INTO aegis_person_details (person_id, legal_hold)
         SELECT id, $3 FROM p
         ON CONFLICT (person_id) DO UPDATE SET legal_hold = EXCLUDED.legal_hold, updated_at = NOW()
         RETURNING person_id, legal_hold
       )
       SELECT p.id, p.first_name, p.last_name, saved.legal_hold
         FROM p JOIN saved ON saved.person_id = p.id`,
      [id, orgId, parsed.data.legal_hold]
    )

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    const contact = result.rows[0]
    logAudit({
      orgId, userId,
      action: parsed.data.legal_hold ? 'person.legal_hold.enable' : 'person.legal_hold.disable',
      actionCategory: 'update',
      entityType: 'contacts', entityId: id,
      entityName: `${contact.first_name} ${contact.last_name}`,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({ contact })
  } catch (error) {
    console.error('Error updating legal hold:', error)
    return NextResponse.json({ error: 'Failed to update legal hold' }, { status: 500 })
  }
}
