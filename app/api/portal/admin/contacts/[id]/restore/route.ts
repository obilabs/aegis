import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'

export async function POST(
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

    const result = await pool.query(
      `UPDATE people
       SET deleted_at = NULL, deleted_by = NULL, deleted_reason = NULL,
           restored_at = NOW(), restored_by = $3
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NOT NULL AND erased_at IS NULL
       RETURNING id, first_name, last_name, email`,
      [id, orgId, userId]
    )

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Contact not found or not deleted' }, { status: 404 })
    }

    const contact = result.rows[0]
    logAudit({
      orgId, userId, action: 'person.restore', actionCategory: 'update',
      entityType: 'contacts', entityId: id,
      entityName: `${contact.first_name} ${contact.last_name}`,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({ contact })
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A current contact already has this email address; change theirs first' }, { status: 409 })
    }
    console.error('Error restoring contact:', error)
    return NextResponse.json({ error: 'Failed to restore contact' }, { status: 500 })
  }
}
