import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { setLegalHold } from '@/lib/person-erasure'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { fail, ok, serverError } from '@/lib/api-reply'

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
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { session, userId, orgId } = ctx
    const { id } = await params

    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Forbidden')
    }

    const body = await request.json()
    const parsed = legalHoldSchema.safeParse(body)
    if (!parsed.success) {
      return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
    }

    const result = { rows: await setLegalHold(pool, id, orgId, parsed.data.legal_hold) }

    if (result.rows.length === 0) {
      return fail(404, 'not_found', 'Contact not found')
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

    return ok({ contact })
  } catch (error) {
    console.error('Error updating legal hold:', error)
    return serverError('Failed to update legal hold', error)
  }
}
