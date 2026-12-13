import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, serverError } from '@/lib/api-reply'
import { loadPerson } from '@/lib/people-api'

/**
 * POST /api/v1/people/{id}/restore: core people.restore, a soft-deleted
 * person back in the directory; replies with the core person.
 * Administrators only (an administrator holds accounts:read, so account_id
 * is filled).
 */
export async function POST(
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

    const result = await pool.query(
      `UPDATE people
       SET deleted_at = NULL, deleted_by = NULL, deleted_reason = NULL,
           restored_at = NOW(), restored_by = $3
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NOT NULL AND erased_at IS NULL
       RETURNING id, first_name, last_name, email`,
      [id, orgId, userId]
    )

    if (result.rows.length === 0) {
      return fail(404, 'not_found', 'Contact not found or not deleted')
    }

    const contact = result.rows[0]
    logAudit({
      orgId, userId, action: 'person.restore', actionCategory: 'update',
      entityType: 'contacts', entityId: id,
      entityName: `${contact.first_name} ${contact.last_name}`,
      actorIp: getClientIp(request.headers),
    })

    const person = await loadPerson(pool, id, orgId, true)
    return ok(person)
  } catch (error: any) {
    if (error?.code === '23505') {
      return fail(409, 'conflict', 'A current contact already has this email address; change theirs first')
    }
    console.error('Error restoring contact:', error)
    return serverError('Failed to restore contact', error)
  }
}
