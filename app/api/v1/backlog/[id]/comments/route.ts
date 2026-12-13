import { toSafeHtml } from '@/lib/article-render'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { fail, created } from '@/lib/api-reply'
import { getAuthContext } from '@/lib/org'

export async function POST(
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
    const { session, userId, orgId } = ctx
    const body = await request.json()

    if (!body.content?.trim()) {
      return fail(400, 'invalid_request', 'Content is required')
    }

    // Verify the backlog item belongs to the org
    const itemCheck = await pool.query(
      `SELECT id FROM team_backlog_items WHERE id = $1 AND organization_id = $2`,
      [id, orgId]
    )
    if (itemCheck.rows.length === 0) {
      return fail(404, 'not_found', 'Item not found')
    }

    const result = await pool.query(`
      INSERT INTO backlog_comments (backlog_item_id, user_id, content)
      VALUES ($1, $2, $3)
      RETURNING id, content, created_at
    `, [id, userId, toSafeHtml(body.content.trim())])

    const comment = result.rows[0]
    comment.user_name = session.user.name || session.user.email

    return created(comment)
  } catch (error) {
    console.error('Error creating comment:', error)
    return fail(500, 'internal_error', 'Failed to create comment')
  }
}
