import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'
import { query, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'

interface SupportMessage {
  id: string
  conversation_id: string
  role: 'user' | 'model'
  content: string
  created_at: Date
}

interface SupportConversation {
  id: string
  user_id: string
  title: string
}

// GET /api/support/conversations/[id]/messages - Get messages for a conversation
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext(request)

  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId } = ctx
  const { id: conversationId } = await params

  try {
    // Verify conversation belongs to user
    const conversation = await queryOne<SupportConversation>(
      `SELECT id, title FROM support_conversations WHERE id = $1 AND user_id = $2`,
      [conversationId, userId]
    )

    if (!conversation) {
      return fail(404, 'not_found', 'Conversation not found')
    }

    // Get all messages
    const messages = await query<SupportMessage>(
      `SELECT id, conversation_id, role, content, created_at
       FROM support_messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC`,
      [conversationId]
    )

    return ok({
        conversation: {
          id: conversation.id,
          title: conversation.title,
        },
        messages: messages.map(msg => ({
          id: msg.id,
          role: msg.role,
          content: msg.content,
          created_at: msg.created_at,
        })),
      })
  } catch (error) {
    console.error('Get messages error:', error)
    return fail(500, 'internal_error', 'Failed to fetch messages')
  }
}
