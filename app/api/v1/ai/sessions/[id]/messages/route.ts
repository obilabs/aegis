import { NextRequest, NextResponse } from 'next/server'
import { authenticateAiCaller } from '@/lib/ai-caller'
import { fail, ok } from '@/lib/api-reply'
import { query, queryOne } from '@/lib/db'

/**
 * GET /api/v1/ai/sessions/[id]/messages
 * Return all messages for a specific chat session.
 * Auth: session owner, or admin/technician.
 * Supports dual-auth: session cookie or API key.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: sessionId } = await params

    // Session, or an API key holding ai:write (lib/ai-caller.ts).
    const caller = await authenticateAiCaller(request, { readOnly: true })
    if (caller instanceof NextResponse) return caller
    const { userId, orgId } = caller

    // Fetch the chat session
    const chatSession = await queryOne<{
      id: string
      user_id: string | null
      organization_id: string
      title: string | null
      status: string
      resolution_status: string | null
      created_ticket_id: string | null
    }>(
      `SELECT id, user_id, organization_id, title, status, resolution_status, created_ticket_id
       FROM ai_chat_sessions
       WHERE id = $1 AND organization_id = $2`,
      [sessionId, orgId]
    )

    if (!chatSession) {
      return fail(404, 'not_found', 'Session not found')
    }

    // Check access: session owner or admin/technician
    const isOwner = chatSession.user_id === userId

    if (!isOwner) {
      const isAdminOrTech = await caller.seesOthers('staff')

      if (!isAdminOrTech) {
        return fail(403, 'forbidden', 'Access denied')
      }
    }

    // Fetch messages ordered by creation time
    const messages = await query<{
      id: string
      role: string
      content: string
      tokens_used: number | null
      model_used: string | null
      created_at: string
      metadata: Record<string, unknown> | null
      kb_gap: boolean | null
    }>(
      `SELECT id, role, content, tokens_used, model_used, created_at, metadata, kb_gap
       FROM ai_chat_messages
       WHERE session_id = $1
       ORDER BY created_at ASC`,
      [sessionId]
    )

    return ok({
        session: {
          id: chatSession.id,
          title: chatSession.title,
          status: chatSession.status,
          resolution_status: chatSession.resolution_status,
          created_ticket_id: chatSession.created_ticket_id,
        },
        messages: messages.map(m => ({
          id: m.id,
          role: m.role,
          content: m.content,
          tokens_used: m.tokens_used,
          model_used: m.model_used,
          created_at: m.created_at,
          sources: (m.metadata as any)?.sources || [],
          kb_gap: m.kb_gap || false,
        })),
      })
  } catch (error) {
    console.error('[AI Sessions] Messages error:', error)
    return fail(500, 'internal_error', 'Failed to fetch messages')
  }
}
