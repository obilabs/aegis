import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAuditOnClient, getClientIp } from '@/lib/audit'
import { erasePerson, erasureRefusal } from '@/lib/person-erasure'
import { contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { fail, ok, refuse, serverError } from '@/lib/api-reply'

/**
 * Permanently delete (erase) up to 100 soft-deleted contacts.
 *
 * The batch is checked first: if any contact is not deleted or is on legal
 * hold, nothing is erased and the answer (409) lists them. Then each person
 * is erased in their own transaction, with this route's audit_logs row written
 * inside it (see the single-contact route), so a person is either erased and
 * recorded or untouched. A refusal or failure on one person stops the batch;
 * the reply says how many were erased before it.
 */

const bulkSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
})

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }
  const { session, userId, orgId } = ctx

  if (!(await isAdminRequest(request))) {
    return fail(403, 'forbidden', 'Forbidden')
  }

  let erasedCount = 0
  try {
    const body = await request.json()
    const parsed = bulkSchema.safeParse(body)
    if (!parsed.success) {
      return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
    }

    const found = await pool.query(
      `SELECT p.id, (p.deleted_at IS NOT NULL) AS is_deleted,
              COALESCE(d.legal_hold, false) AS legal_hold,
              ${contactTypeSql('p', 'co')} AS contact_type
         FROM people p
         LEFT JOIN companies co ON co.id = p.company_id
         LEFT JOIN aegis_person_details d ON d.person_id = p.id
        WHERE p.id = ANY($1) AND p.organization_id = $2 AND p.erased_at IS NULL`,
      [parsed.data.ids, orgId]
    )

    const blocked = found.rows.filter((c: any) => !c.is_deleted || c.legal_hold)
    if (blocked.length > 0) {
      return fail(409, 'conflict', 'Some contacts cannot be erased', { blocked: blocked.map((c: any) => ({
          id: c.id,
          reason: !c.is_deleted ? 'not deleted' : 'legal hold',
        })) })
    }

    const actorIp = getClientIp(request.headers)
    for (const contact of found.rows) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const erased = await erasePerson(client, contact.id, userId)
        await logAuditOnClient(client, {
          orgId, userId, action: 'person.erase', actionCategory: 'delete',
          entityType: 'contacts', entityId: contact.id,
          entityName: 'Deleted user',
          actorEmail: session.user.email ?? null,
          newValues: {
            contact_type: contact.contact_type,
            removed: erased.removed,
            core_audit_log_id: erased.audit_log_id,
            batch_size: found.rows.length,
          },
          actorIp,
        })
        await client.query('COMMIT')
        erasedCount++
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        const refused = erasureRefusal(err)
        if (refused) {
          return refuse(refused.status, refused.message, { id: contact.id, purged: erasedCount })
        }
        throw err
      } finally {
        client.release()
      }
    }

    return ok({ purged: erasedCount })
  } catch (error) {
    console.error('Error bulk erasing contacts:', error)
    return fail(500, 'internal_error', erasedCount === 0
          ? 'Failed to permanently delete contacts. Nothing was deleted — all of the contacts are unchanged.'
          : `Failed partway: ${erasedCount} contact(s) were erased; the rest are unchanged.`, { purged: erasedCount })
  }
}
