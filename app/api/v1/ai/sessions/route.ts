import { NextRequest, NextResponse } from 'next/server'
import { authenticateAiCaller } from '@/lib/ai-caller'
import { fail, listReply, readListQuery } from '@/lib/api-reply'
import { query } from '@/lib/db'

/**
 * GET /api/v1/ai/sessions
 * List recent chat sessions for the current user.
 * Admin users can see all sessions; regular users see only their own.
 * Supports dual-auth: session cookie or API key.
 */
export async function GET(request: NextRequest) {
  try {
    // Session, or an API key holding ai:write (lib/ai-caller.ts).
    const caller = await authenticateAiCaller(request, { readOnly: true })
    if (caller instanceof NextResponse) return caller
    const { userId, orgId } = caller

    // Check if user is admin
    const isAdmin = await caller.seesOthers('admin')

    const q = readListQuery(request, 20)
    if (q instanceof NextResponse) return q

    // Build query: admins see all sessions, regular users see only their own
    let sessionsQuery: string
    let params: (string | number)[]

    if (isAdmin) {
      sessionsQuery = `
        SELECT
          s.id,
          s.title,
          s.status,
          s.resolution_status,
          s.created_ticket_id,
          s.created_at,
          s.updated_at,
          (SELECT COUNT(*) FROM ai_chat_messages m WHERE m.session_id = s.id) AS message_count
        FROM ai_chat_sessions s
        WHERE s.organization_id = $1
        ORDER BY s.updated_at DESC, s.id
        LIMIT $2 OFFSET $3
      `
      params = [orgId, q.limit + 1, q.offset]
    } else {
      sessionsQuery = `
        SELECT
          s.id,
          s.title,
          s.status,
          s.resolution_status,
          s.created_ticket_id,
          s.created_at,
          s.updated_at,
          (SELECT COUNT(*) FROM ai_chat_messages m WHERE m.session_id = s.id) AS message_count
        FROM ai_chat_sessions s
        WHERE s.organization_id = $1 AND s.user_id = $2
        ORDER BY s.updated_at DESC, s.id
        LIMIT $3 OFFSET $4
      `
      params = [orgId, userId, q.limit + 1, q.offset]
    }

    const sessions = await query<{
      id: string
      title: string | null
      status: string
      resolution_status: string | null
      created_ticket_id: string | null
      created_at: string
      updated_at: string
      message_count: string
    }>(sessionsQuery, params)

    return listReply(sessions.map(s => ({
        id: s.id,
        title: s.title || null,
        status: s.status,
        resolution_status: s.resolution_status,
        created_ticket_id: s.created_ticket_id,
        created_at: s.created_at,
        updated_at: s.updated_at,
        message_count: parseInt(s.message_count, 10),
      })), q)
  } catch (error) {
    console.error('[AI Sessions] List error:', error)
    return fail(500, 'internal_error', 'Failed to fetch sessions')
  }
}
