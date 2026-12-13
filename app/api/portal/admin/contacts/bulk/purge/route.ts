import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAuditOnClient, getClientIp } from '@/lib/audit'
import { erasePerson, erasureRefusal } from '@/lib/person-erasure'
import { contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

/**
 * Permanently delete (erase) up to 100 soft-deleted contacts.
 *
 * The batch is checked first: if any contact is not deleted or is on legal
 * hold, nothing is erased and the answer (409) lists them. Then each person
 * is erased in their own transaction, with this route's audit_log row written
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
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { session, userId, orgId } = ctx

  if (!(await isAdminRequest(request))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  let erasedCount = 0
  try {
    const body = await request.json()
    const parsed = bulkSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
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
      return NextResponse.json({
        error: 'Some contacts cannot be erased',
        blocked: blocked.map((c: any) => ({
          id: c.id,
          reason: !c.is_deleted ? 'not deleted' : 'legal hold',
        })),
      }, { status: 409 })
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
          actorName: session.user.name ?? session.user.email ?? null,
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
          return NextResponse.json(
            { error: refused.message, id: contact.id, purged: erasedCount },
            { status: refused.status },
          )
        }
        throw err
      } finally {
        client.release()
      }
    }

    return NextResponse.json({ purged: erasedCount })
  } catch (error) {
    console.error('Error bulk erasing contacts:', error)
    return NextResponse.json(
      {
        error: erasedCount === 0
          ? 'Failed to permanently delete contacts. Nothing was deleted — all of the contacts are unchanged.'
          : `Failed partway: ${erasedCount} contact(s) were erased; the rest are unchanged.`,
        purged: erasedCount,
      },
      { status: 500 }
    )
  }
}
