import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { fail, ok, serverError } from '@/lib/api-reply'

const bulkSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
})

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { session, userId, orgId } = ctx

    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Forbidden')
    }

    const body = await request.json()
    const parsed = bulkSchema.safeParse(body)
    if (!parsed.success) {
      return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
    }

    const result = await pool.query(
      `UPDATE people
       SET deleted_at = NULL, deleted_by = NULL, deleted_reason = NULL,
           restored_at = NOW(), restored_by = $3
       WHERE id = ANY($1) AND organization_id = $2 AND deleted_at IS NOT NULL AND erased_at IS NULL
       RETURNING id, first_name, last_name`,
      [parsed.data.ids, orgId, userId]
    )

    for (const contact of result.rows) {
      logAudit({
        orgId, userId, action: 'person.restore', actionCategory: 'update',
        entityType: 'contacts', entityId: contact.id,
        entityName: `${contact.first_name} ${contact.last_name}`,
        actorIp: getClientIp(request.headers),
      })
    }

    return ok({ restored: result.rows.length })
  } catch (error: any) {
    if (error?.code === '23505') {
      return fail(409, 'conflict', 'A current contact already has this email address; change theirs first')
    }
    console.error('Error bulk restoring contacts:', error)
    return serverError('Failed to restore contacts', error)
  }
}
