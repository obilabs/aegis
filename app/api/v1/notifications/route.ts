import { requireUser } from '@/lib/access'
import { listNotifications, markRead } from '@/lib/notifications'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, serverError } from '@/lib/api-reply'

/**
 * The signed-in user's in-app notifications (lib/notifications.ts).
 *
 *   GET   { notifications: [latest 20], unread }
 *   POST  { ids: [...] } or { all: true }  mark read; returns { marked, unread }
 *
 * Only the user's own rows are read or changed.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    return ok(await listNotifications(ctx.orgId, ctx.userId))
  } catch (error) {
    console.error('Error loading notifications:', error)
    return serverError('Failed to load notifications', error)
  }
}

export async function POST(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const body = await request.json().catch(() => null)
    let ids: string[] | 'all'
    if (body?.all === true) {
      ids = 'all'
    } else if (Array.isArray(body?.ids) && body.ids.length > 0 && body.ids.every((i: unknown) => typeof i === 'string' && UUID_RE.test(i))) {
      ids = body.ids
    } else {
      return fail(400, 'invalid_request', 'Send { ids: [...] } or { all: true }')
    }
    const marked = await markRead(ctx.orgId, ctx.userId, ids)
    const { unread } = await listNotifications(ctx.orgId, ctx.userId, 1)
    return ok({ marked, unread })
  } catch (error) {
    console.error('Error marking notifications read:', error)
    return serverError('Failed to mark notifications read', error)
  }
}
