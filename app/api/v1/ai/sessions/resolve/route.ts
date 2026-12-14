import { NextRequest, NextResponse } from 'next/server'
import { authenticateAiCaller } from '@/lib/ai-caller'
import { fail, ok } from '@/lib/api-reply'
import { query, queryOne } from '@/lib/db'
import { z } from 'zod'

const ResolveRequestSchema = z.object({
  session_id: z.string().uuid(),
})

/**
 * POST /api/v1/ai/sessions/resolve
 * Mark a chat session as resolved by the user.
 * Supports dual-auth: session cookie or API key.
 */
export async function POST(request: NextRequest) {
  try {
    // Session, or an API key holding ai:write (lib/ai-caller.ts).
    const caller = await authenticateAiCaller(request)
    if (caller instanceof NextResponse) return caller
    const { userId, orgId } = caller

    const body = await request.json()
    const parseResult = ResolveRequestSchema.safeParse(body)

    if (!parseResult.success) {
      return fail(400, 'invalid_request', 'Invalid request')
    }

    const { session_id } = parseResult.data

    // Verify session ownership
    const chatSession = await queryOne<{ id: string; user_id: string | null }>(
      `SELECT id, user_id FROM ai_chat_sessions
       WHERE id = $1 AND organization_id = $2`,
      [session_id, orgId]
    )

    if (!chatSession) {
      return fail(404, 'not_found', 'Session not found')
    }

    // Check access: session owner or admin
    const isOwner = chatSession.user_id === userId

    if (!isOwner) {
      const isAdmin = await caller.seesOthers('admin')

      if (!isAdmin) {
        return fail(403, 'forbidden', 'Access denied')
      }
    }

    // Update session status
    await query(
      `UPDATE ai_chat_sessions
       SET resolution_status = 'resolved',
           resolved_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [session_id]
    )

    return ok({ session_id, resolution_status: 'resolved' })
  } catch (error) {
    console.error('[AI Sessions] Resolve error:', error)
    return fail(500, 'internal_error', 'Failed to resolve session')
  }
}
