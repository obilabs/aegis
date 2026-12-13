import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, listReply, readListQuery } from '@/lib/api-reply'
import { query, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'

interface SupportConversation {
  id: string
  user_id: string
  title: string
  created_at: Date
  updated_at: Date
  last_message?: string
  message_count?: number
}

interface SupportMessage {
  id: string
  conversation_id: string
  role: 'user' | 'model'
  content: string
  created_at: Date
}

// GET /api/support/conversations - List user's conversations
export async function GET(request: NextRequest) {
  const ctx = await getAuthContext(request)

  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId } = ctx
  const q = readListQuery(request, 50)
  if (q instanceof NextResponse) return q

  try {
    // Get conversations with last message preview
    const conversations = await query<SupportConversation & { last_message: string; message_count: string }>(
      `SELECT
        c.id,
        c.user_id,
        c.title,
        c.created_at,
        c.updated_at,
        (SELECT content FROM support_messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
        (SELECT COUNT(*) FROM support_messages WHERE conversation_id = c.id) as message_count
       FROM support_conversations c
       WHERE c.user_id = $1
       ORDER BY c.updated_at DESC, c.id
       LIMIT $2 OFFSET $3`,
      [userId, q.limit + 1, q.offset]
    )

    return listReply(conversations.map(conv => ({
        id: conv.id,
        title: conv.title,
        preview: conv.last_message?.slice(0, 100) || '',
        message_count: parseInt(conv.message_count || '0', 10),
        created_at: conv.created_at,
        updated_at: conv.updated_at,
      })), q)
  } catch (error) {
    console.error('List conversations error:', error)
    return fail(500, 'internal_error', 'Failed to fetch conversations')
  }
}

// DELETE /api/support/conversations - Delete a conversation
export async function DELETE(request: NextRequest) {
  const ctx = await getAuthContext(request)

  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId } = ctx

  try {
    const { searchParams } = new URL(request.url)
    const conversationId = searchParams.get('id')

    if (!conversationId) {
      return fail(400, 'invalid_request', 'Conversation ID is required')
    }

    // Verify ownership
    const conversation = await queryOne<SupportConversation>(
      `SELECT id FROM support_conversations WHERE id = $1 AND user_id = $2`,
      [conversationId, userId]
    )

    if (!conversation) {
      return fail(404, 'not_found', 'Conversation not found')
    }

    // Delete messages first (foreign key constraint)
    await query(
      `DELETE FROM support_messages WHERE conversation_id = $1`,
      [conversationId]
    )

    // Delete conversation
    await query(
      `DELETE FROM support_conversations WHERE id = $1`,
      [conversationId]
    )

    return ok({ message: 'Conversation deleted' })
  } catch (error) {
    console.error('Delete conversation error:', error)
    return fail(500, 'internal_error', 'Failed to delete conversation')
  }
}
