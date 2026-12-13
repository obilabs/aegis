import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAuditOnClient, getClientIp } from '@/lib/audit'
import { erasePerson, erasureRefusal } from '@/lib/person-erasure'
import { contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Permanently delete (erase) one soft-deleted contact.
 *
 * aegis_erase_person() does the work (lib/person-erasure.ts): it removes the
 * rows that mean nothing without the person, blanks the person and closes
 * their account, and core records person.erase in audit_logs. This route's
 * own audit_log row is written in the same transaction, so an erasure that
 * cannot be recorded does not happen and the caller gets a 500.
 *
 * The audit row carries no name or email: after an erasure those must not
 * survive anywhere, the trail included.
 *
 * Refusals (legal hold, not deleted first, caller not an owner or admin,
 * erasing yourself, the last owner) come back as 409 / 403 with a plain
 * message and change nothing.
 */
export async function DELETE(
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

    const found = await pool.query(
      `SELECT p.id, ${contactTypeSql('p', 'co')} AS contact_type
         FROM people p
         LEFT JOIN companies co ON co.id = p.company_id
        WHERE p.id = $1 AND p.organization_id = $2 AND p.erased_at IS NULL`,
      [id, orgId]
    )
    if (found.rows.length === 0) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }
    const contact = found.rows[0]

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const erased = await erasePerson(client, id, userId)

      await logAuditOnClient(client, {
        orgId, userId, action: 'person.erase', actionCategory: 'delete',
        entityType: 'contacts', entityId: id,
        entityName: 'Deleted user',
        actorName: session.user.name ?? session.user.email ?? null,
        actorEmail: session.user.email ?? null,
        newValues: {
          contact_type: contact.contact_type,
          removed: erased.removed,
          core_audit_log_id: erased.audit_log_id,
        },
        actorIp: getClientIp(request.headers),
      })

      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      const refused = erasureRefusal(err)
      if (refused) return NextResponse.json({ error: refused.message }, { status: refused.status })
      throw err
    } finally {
      client.release()
    }

    return new NextResponse(null, { status: 204 })
  } catch (error) {
    console.error('Error erasing contact:', error)
    // The transaction rolled back as a unit: nothing was erased.
    return NextResponse.json(
      { error: 'Failed to permanently delete contact. Nothing was deleted — the contact is unchanged.' },
      { status: 500 }
    )
  }
}
