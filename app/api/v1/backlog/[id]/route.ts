import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'
import { getAuthContext } from '@/lib/org'
import { hasTriage } from '@/lib/permissions'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const { orgId } = ctx

    const itemResult = await pool.query(`
      SELECT
        b.*,
        su.name as submitted_by_name,
        au.name as dropped_by_name,
        t.name as team_name
      FROM team_backlog_items b
      LEFT JOIN accounts su ON b.submitted_by = su.id
      LEFT JOIN accounts au ON b.dropped_by = au.id
      LEFT JOIN teams t ON b.team_id = t.id
      WHERE b.id = $1 AND b.organization_id = $2
    `, [id, orgId])

    if (itemResult.rows.length === 0) {
      return fail(404, 'not_found', 'Item not found')
    }

    const commentsResult = await pool.query(`
      SELECT
        bc.id,
        bc.content,
        bc.created_at,
        u.name as user_name
      FROM backlog_comments bc
      LEFT JOIN accounts u ON bc.user_id = u.id
      WHERE bc.backlog_item_id = $1
      ORDER BY bc.created_at ASC
    `, [id])

    return ok({
      item: itemResult.rows[0],
      comments: commentsResult.rows,
    })
  } catch (error) {
    console.error('Error fetching backlog item:', error)
    return fail(500, 'internal_error', 'Failed to fetch item')
  }
}

/** The backlog item states; 'dropped' needs a reason. */
const BACKLOG_STATUSES = ['backlog', 'planning', 'converted', 'done', 'dropped']

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const { userId, orgId } = ctx

    // Authorization (audit 2026-07-23): editing a backlog item is a triage action.
    if (!(await hasTriage(userId))) {
      return fail(403, 'forbidden', 'Requires triage access')
    }

    const body = await request.json()

    const updates: string[] = []
    const values: any[] = []
    let paramIndex = 1

    if (body.title !== undefined) {
      updates.push(`title = $${paramIndex++}`)
      values.push(body.title.trim())
    }
    if (body.description !== undefined) {
      updates.push(`description = $${paramIndex++}`)
      values.push(body.description?.trim() || null)
    }
    if (body.category !== undefined) {
      updates.push(`category = $${paramIndex++}`)
      values.push(body.category?.trim() || null)
    }
    if (body.priority !== undefined) {
      updates.push(`priority = $${paramIndex++}`)
      values.push(body.priority)
    }
    if (body.review_by !== undefined) {
      updates.push(`review_by = $${paramIndex++}`)
      values.push(body.review_by)
    }
    if (body.team_id !== undefined) {
      updates.push(`team_id = $${paramIndex++}`)
      values.push(body.team_id || null)
    }

    // Status transitions
    if (body.status !== undefined) {
      if (!BACKLOG_STATUSES.includes(body.status)) {
        return fail(400, 'invalid_request', `status must be one of: ${BACKLOG_STATUSES.join(', ')}`)
      }
      updates.push(`status = $${paramIndex++}`)
      values.push(body.status)

      if (body.status === 'dropped') {
        // Dropping an item needs a reason (also a CHECK on the table).
        if (typeof body.drop_reason !== 'string' || !body.drop_reason.trim()) {
          return fail(400, 'invalid_request', 'A reason is required to drop an item')
        }
        updates.push(`drop_reason = $${paramIndex++}`)
        values.push(body.drop_reason.trim())
        updates.push(`drop_notes = $${paramIndex++}`)
        values.push(body.drop_notes || null)
        updates.push(`dropped_by = $${paramIndex++}`)
        values.push(userId)
        updates.push(`dropped_at = NOW()`)
      }

      if (body.status === 'converted' && body.converted_ticket_id) {
        updates.push(`converted_ticket_id = $${paramIndex++}`)
        values.push(body.converted_ticket_id)
      }
    }

    if (updates.length === 0) {
      return fail(400, 'invalid_request', 'No updates provided')
    }

    updates.push(`updated_at = NOW()`)
    values.push(id, orgId)

    const result = await pool.query(
      `UPDATE team_backlog_items SET ${updates.join(', ')}
       WHERE id = $${paramIndex++} AND organization_id = $${paramIndex}
       RETURNING *`,
      values
    )

    if (result.rows.length === 0) {
      return fail(404, 'not_found', 'Item not found')
    }

    return ok(result.rows[0])
  } catch (error) {
    console.error('Error updating backlog item:', error)
    return fail(500, 'internal_error', 'Failed to update item')
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const { orgId } = ctx

    // Authorization (audit 2026-07-23): deleting a backlog item is a triage action.
    if (!(await hasTriage(ctx.userId))) {
      return fail(403, 'forbidden', 'Requires triage access')
    }

    const result = await pool.query(
      `DELETE FROM team_backlog_items WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, orgId]
    )

    if (result.rows.length === 0) {
      return fail(404, 'not_found', 'Item not found')
    }

    return ok({})
  } catch (error) {
    console.error('Error deleting backlog item:', error)
    return fail(500, 'internal_error', 'Failed to delete item')
  }
}
