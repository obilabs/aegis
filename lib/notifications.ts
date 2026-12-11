/**
 * In-app notifications (the notifications table), with an email copy when
 * email is configured.
 *
 * Service requests use them so the approval chain tells only the person whose
 * step it is, and tells the requester what happened (approved, rejected,
 * cancelled, seat given). Rows are written in the caller's transaction, so a
 * notification exists exactly when the change it reports does; the emails go
 * out after the commit, through the email queue, and never fail the request:
 * with email not configured they are simply not sent.
 *
 * The bell in the portal header (components/NotificationBell.tsx) lists them;
 * /api/portal/notifications reads them and marks them read.
 */

import { pool } from '@/lib/db'

export const NOTIFICATION_TYPES = [
  'approval_needed', 'request_approved', 'request_rejected', 'request_cancelled', 'seat_given',
] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export interface NewNotification {
  orgId: string
  userId: string
  type: NotificationType
  title: string
  message: string
  /** A portal path, e.g. /portal/requests/<id>. */
  link: string
  entityType?: string
  entityId?: string
}

interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>
}

/** Several recipients of one notice, each once. */
export function uniqueRecipients(userIds: readonly (string | null | undefined)[]): string[] {
  return [...new Set(userIds.filter((u): u is string => typeof u === 'string' && u.length > 0))]
}

/** Write the in-app notifications (in the caller's transaction). Returns what was written. */
export async function addNotifications(db: Queryable, list: readonly NewNotification[]): Promise<NewNotification[]> {
  for (const n of list) {
    await db.query(
      `INSERT INTO notifications (organization_id, user_id, type, title, message, link, entity_type, entity_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [n.orgId, n.userId, n.type, n.title.slice(0, 255), n.message, n.link.slice(0, 500),
       n.entityType ?? null, n.entityId ?? null],
    )
  }
  return [...list]
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * Email each notification to its user, when email is configured. Call after
 * the commit. Errors are logged, never thrown.
 */
export async function emailNotifications(list: readonly NewNotification[]): Promise<void> {
  if (list.length === 0) return
  try {
    const { isEmailConfigured } = await import('@/lib/email-settings')
    if (!(await isEmailConfigured(list[0].orgId))) return
    const { queueEmail } = await import('@/lib/email-queue')
    const users = await pool.query(
      `SELECT id, email FROM users WHERE id = ANY($1::uuid[]) AND status = 'active' AND disabled_at IS NULL`,
      [uniqueRecipients(list.map(n => n.userId))],
    )
    const emailOf = new Map<string, string>(users.rows.map(r => [r.id, r.email]))
    const base = process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || ''
    for (const n of list) {
      const to = emailOf.get(n.userId)
      if (!to) continue
      const href = `${base}${n.link}`
      await queueEmail({
        to,
        subject: n.title,
        text: `${n.message}\n\n${href}`,
        html: `<p>${escapeHtml(n.message)}</p><p><a href="${escapeHtml(href)}">Open in Aegis</a></p>`,
        type: 'system',
        relatedId: n.entityId,
        priority: 'normal',
      })
    }
  } catch (err) {
    console.error('[notifications] email not queued:', err)
  }
}

export interface NotificationRow {
  id: string
  type: string
  title: string | null
  message: string | null
  link: string | null
  is_read: boolean
  created_at: string
}

/** The user's latest notifications and how many are unread. */
export async function listNotifications(orgId: string, userId: string, limit = 20) {
  const [items, unread] = await Promise.all([
    pool.query(
      `SELECT id, type, title, message, link, is_read, created_at
         FROM notifications
        WHERE organization_id = $1 AND user_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [orgId, userId, limit]),
    pool.query(
      `SELECT count(*)::int AS n FROM notifications
        WHERE organization_id = $1 AND user_id = $2 AND is_read = false`,
      [orgId, userId]),
  ])
  return { notifications: items.rows as NotificationRow[], unread: unread.rows[0]?.n ?? 0 }
}

/** Mark the user's notifications read: the given ids, or all of them. Returns how many changed. */
export async function markRead(orgId: string, userId: string, ids: string[] | 'all'): Promise<number> {
  const res = ids === 'all'
    ? await pool.query(
      `UPDATE notifications SET is_read = true, read_at = now()
        WHERE organization_id = $1 AND user_id = $2 AND is_read = false`, [orgId, userId])
    : await pool.query(
      `UPDATE notifications SET is_read = true, read_at = now()
        WHERE organization_id = $1 AND user_id = $2 AND is_read = false AND id = ANY($3::uuid[])`,
      [orgId, userId, ids])
  return res.rowCount ?? 0
}
