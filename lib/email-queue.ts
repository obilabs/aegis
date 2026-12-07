/**
 * Outgoing email queue.
 *
 * The queue is the shared one in @obilabs/email (also used by Helios): the
 * policy (priorities, attempt caps, backoff, dedupe, the sending limit, what
 * is permanent), the engine interface over pg-boss, and the send, retry and
 * cancel logic. This module supplies what is Aegis's own: the pg-boss
 * instance (lib/queue.ts), the pause switch and the sending limit from
 * email_settings, the recent sends from email_attempts, and one handler per
 * kind of email.
 *
 * A job is an intent, not a message. It holds the purpose, the recipient and
 * the ids and values the template needs (a ticket id, an action). The message
 * is built when it is sent, from the database as it is then, by the purpose's
 * handler below. So the job table never holds a rendered body, and a ticket
 * that was deleted or a reply that was removed while the email waited sends
 * nothing.
 *
 * The pg-boss job is the record: its state, attempts, last error and outcome
 * are what listEmailJobs() reports. The old `email_queue` table is no longer
 * written (migration 101 clears the bodies it held).
 *
 * Sign-in, verification and password-reset codes are NOT queued:
 * sendAuthCode() sends them at once. The code is made by better-auth before
 * we see it, so it cannot be minted at send time, and it expires in minutes,
 * so a retry with backoff would deliver a dead code. Storing it would only
 * leave a working secret in a table.
 */

import {
  createEmailQueue,
  dedupeKey,
  engineFrom,
  ensureEmailQueue,
  type DeliveryOutcome,
  type EmailOutcome,
  type EmailQueueEngine,
  type QueueItem,
} from '@obilabs/email'
import { getQueue } from './queue'
import { pool } from './db'
import { getOrgId, isEmailConfigured, sendViaConfiguredProvider } from './email-settings'

export const EMAIL_QUEUE_NAME = 'aegis-email'

/** How often the worker looks for due emails. */
const WORKER_INTERVAL_MS = 5_000

const APP_URL = () => process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

// ---------------------------------------------------------------------------
// Engine and gate
// ---------------------------------------------------------------------------

let engine: EmailQueueEngine | null = null
let starting: Promise<EmailQueueEngine> | null = null

async function getEngine(): Promise<EmailQueueEngine> {
  if (engine) return engine
  if (!starting) {
    starting = (async () => {
      const boss = await getQueue()
      await ensureEmailQueue(boss, EMAIL_QUEUE_NAME)
      engine = engineFrom(boss, EMAIL_QUEUE_NAME)
      return engine
    })()
    starting.catch(() => {
      starting = null
    })
  }
  return starting
}

/** Test hook: use a stand-in for pg-boss. Pass null to forget it. */
export function useEmailQueueEngineForTests(stand: EmailQueueEngine | null): void {
  engine = stand
  starting = null
}

/**
 * The pause switch and the sending limit (email_settings), and the sends in
 * the last minute (email_attempts). One organization per install, so any
 * paused row pauses and the lowest limit applies.
 */
async function readGate() {
  const r = await pool.query(
    `SELECT COALESCE(bool_or(s.queue_paused), false) AS paused,
            MIN(s.queue_rate_per_minute) AS rate,
            (SELECT COUNT(*) FROM email_attempts a
              WHERE a.attempted_at > NOW() - INTERVAL '1 minute')::int AS recent
       FROM email_settings s`,
  )
  const row = r.rows[0] ?? {}
  return { paused: row.paused === true, ratePerMinute: row.rate, sentInLastMinute: Number(row.recent ?? 0) }
}

const logger = {
  info: (message: string, meta?: Record<string, unknown>) => console.log(`[email-queue] ${message}`, meta ?? ''),
  warn: (message: string, meta?: Record<string, unknown>) => console.warn(`[email-queue] ${message}`, meta ?? ''),
  error: (message: string, meta?: Record<string, unknown>) => console.error(`[email-queue] ${message}`, meta ?? ''),
}

const queue = createEmailQueue({
  engine: getEngine,
  readGate,
  logger,
  productName: 'Aegis',
  settingsPath: 'Settings → Email',
})

/** Start the email worker. Call once when the app starts. */
export async function startEmailWorker(): Promise<void> {
  await queue.startWorker(WORKER_INTERVAL_MS)
}

/** One worker pass (tests and manual runs). */
export const processDueEmails = () => queue.processDueEmails()

/** The organization's email jobs, for an admin view: counts by status, and the ones not sent. */
export const listEmailJobs = (organizationId: string, limit?: number) => queue.listJobs(organizationId, limit)
export const retryQueuedEmail = queue.retryQueuedEmail
export const cancelQueuedEmail = queue.cancelQueuedEmail

// ---------------------------------------------------------------------------
// Templates (built at send time)
// ---------------------------------------------------------------------------

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function layout(opts: { color: [string, string]; title: string; body: string; maxWidth?: number }): string {
  const [from, to] = opts.color
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333; max-width: ${opts.maxWidth ?? 600}px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, ${from} 0%, ${to} 100%); padding: 20px; border-radius: 8px 8px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 20px;">${opts.title}</h1>
  </div>
  <div style="background: #f9fafb; padding: 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px;">
    ${opts.body}
  </div>
</body>
</html>`
}

function button(href: string, label: string, color: string): string {
  return `<a href="${escapeHtml(href)}" style="display: inline-block; background: ${color}; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; margin-top: 10px;">${escapeHtml(label)}</a>`
}

interface TicketRow {
  id: string
  ticket_number: string | number
  prefix: string | null
  subject: string
}

/** The ticket as it is now, or null when it is gone or deleted. */
async function loadTicket(ticketId: unknown): Promise<TicketRow | null> {
  if (typeof ticketId !== 'string') return null
  const r = await pool.query(
    `SELECT id, ticket_number, prefix, subject
       FROM tickets
      WHERE id = $1 AND COALESCE(is_deleted, false) = false`,
    [ticketId],
  )
  return (r.rows[0] as TicketRow | undefined) ?? null
}

const ticketRef = (t: TicketRow) => `${t.prefix || ''}${t.ticket_number}`

/** Send through the configured provider and turn the result into a queue outcome. */
async function deliver(
  item: QueueItem,
  message: { subject: string; html: string; headers?: Record<string, string> },
): Promise<DeliveryOutcome> {
  const result = await sendViaConfiguredProvider({
    organizationId: item.organizationId,
    to: item.toEmail,
    subject: message.subject,
    html: message.html,
    queueJobId: item.id,
    ...(message.headers && Object.keys(message.headers).length > 0 ? { headers: message.headers } : {}),
  })
  if (result.success) return { sent: true }
  return {
    sent: false,
    code: result.error?.code ?? 'send-failed',
    message: result.error?.message ?? 'The email could not be sent.',
  }
}

// ---------------------------------------------------------------------------
// Ticket notification
// ---------------------------------------------------------------------------

const TICKET_ACTIONS = {
  created: 'has been created',
  updated: 'has been updated',
  assigned: 'has been assigned to you',
  resolved: 'has been resolved',
  closed: 'has been closed',
} as const
type TicketAction = keyof typeof TICKET_ACTIONS

queue.registerEmailIntent('ticket_notification', async (item) => {
  const ticket = await loadTicket(item.inputs.ticketId)
  if (!ticket) return { cancelled: 'The ticket no longer exists.' }
  const action = (item.inputs.action as TicketAction) in TICKET_ACTIONS ? (item.inputs.action as TicketAction) : 'updated'
  const ref = ticketRef(ticket)
  const html = layout({
    color: ['#10b981', '#059669'],
    title: `Ticket ${TICKET_ACTIONS[action]}`,
    body: `<p style="margin-top: 0;">
      <strong>Ticket:</strong> ${escapeHtml(ref)}<br>
      <strong>Subject:</strong> ${escapeHtml(ticket.subject)}
    </p>
    ${button(`${APP_URL()}/portal/tickets/${ticket.id}`, 'View Ticket', '#10b981')}`,
  })
  return deliver(item, { subject: `[${ref}] ${ticket.subject}`, html })
})

/** Tell a contact that their ticket was created, updated, assigned, resolved or closed. */
export async function sendTicketNotification(params: {
  to: string
  ticketId: string
  action: TicketAction
}): Promise<EmailOutcome> {
  return enqueue({
    purpose: 'ticket_notification',
    to: params.to,
    inputs: { ticketId: params.ticketId, action: params.action },
    dedupeKey: dedupeKey('ticket_notification', params.ticketId, params.action, params.to),
    priority: params.action === 'assigned' ? 'high' : 'normal',
  })
}

// ---------------------------------------------------------------------------
// Ticket reply notification
// ---------------------------------------------------------------------------

queue.registerEmailIntent('ticket_reply', async (item) => {
  const { ticketId, replyId, sourceMailboxId, replierName } = item.inputs as Record<string, unknown>

  // D31 shadow mode: a source mailbox in shadow mode sends nothing outbound.
  if (typeof sourceMailboxId === 'string') {
    try {
      const shadow = await pool.query('SELECT shadow_mode FROM inbound_mailboxes WHERE id = $1', [sourceMailboxId])
      if (shadow.rows[0]?.shadow_mode === true) {
        return { cancelled: 'Not sent: the source mailbox is in shadow mode.' }
      }
    } catch (err) {
      // A failed check must not block all outbound mail.
      console.warn('[email-queue] Shadow-mode check failed; sending anyway:', err)
    }
  }

  const ticket = await loadTicket(ticketId)
  if (!ticket) return { cancelled: 'The ticket no longer exists.' }
  const reply = await pool.query(
    'SELECT content FROM ticket_replies WHERE id = $1 AND ticket_id = $2 AND COALESCE(is_internal, false) = false',
    [replyId, ticket.id],
  )
  if (!reply.rows[0]) return { cancelled: 'The reply no longer exists.' }

  const ref = ticketRef(ticket)
  const preview = String(reply.rows[0].content ?? '').trim().slice(0, 500)
  const html = layout({
    color: ['#3b82f6', '#2563eb'],
    title: `New Reply on ${escapeHtml(ref)}`,
    body: `<p style="margin-top: 0;"><strong>${escapeHtml(replierName || 'Support')}</strong> replied to your ticket:</p>
    <div style="background: white; padding: 15px; border-left: 4px solid #3b82f6; margin: 15px 0; white-space: pre-wrap;">${escapeHtml(preview)}</div>
    ${button(`${APP_URL()}/portal/tickets/${ticket.id}`, 'View Full Conversation', '#3b82f6')}`,
  })

  // Threading headers (D28b/D29), as built when the reply was saved.
  const h = item.inputs as { messageId?: string; inReplyTo?: string | null; references?: string | null; extra?: Record<string, string> }
  const headers: Record<string, string> = {
    ...(h.messageId ? { 'Message-ID': h.messageId } : {}),
    ...(h.inReplyTo ? { 'In-Reply-To': h.inReplyTo } : {}),
    ...(h.references ? { References: h.references } : {}),
    ...(h.extra ?? {}),
  }
  return deliver(item, { subject: `Re: [${ref}] ${ticket.subject}`, html, headers })
})

/**
 * Tell a contact about a reply on their ticket. The reply text is read when
 * the email is sent. `headers` are the threading headers the caller built
 * (lib/email/outbound-headers); `sourceMailboxId` is checked for shadow mode
 * at send time.
 */
export async function sendTicketReplyNotification(params: {
  to: string
  ticketId: string
  replyId: string
  replierName: string
  headers?: {
    messageId?: string
    inReplyTo?: string | null
    references?: string | null
    extra?: Record<string, string>
  }
  sourceMailboxId?: string
}): Promise<EmailOutcome> {
  return enqueue({
    purpose: 'ticket_reply',
    to: params.to,
    inputs: {
      ticketId: params.ticketId,
      replyId: params.replyId,
      replierName: params.replierName,
      ...(params.sourceMailboxId ? { sourceMailboxId: params.sourceMailboxId } : {}),
      ...(params.headers?.messageId ? { messageId: params.headers.messageId } : {}),
      ...(params.headers?.inReplyTo ? { inReplyTo: params.headers.inReplyTo } : {}),
      ...(params.headers?.references ? { references: params.headers.references } : {}),
      ...(params.headers?.extra ? { extra: params.headers.extra } : {}),
    },
    dedupeKey: dedupeKey('ticket_reply', params.replyId, params.to),
    priority: 'high',
  })
}

// ---------------------------------------------------------------------------
// SLA warning
// ---------------------------------------------------------------------------

queue.registerEmailIntent('sla_warning', async (item) => {
  const ticket = await loadTicket(item.inputs.ticketId)
  if (!ticket) return { cancelled: 'The ticket no longer exists.' }
  const slaType = item.inputs.slaType === 'response' ? 'response' : 'resolution'
  const ref = ticketRef(ticket)
  const html = layout({
    color: ['#ef4444', '#dc2626'],
    title: 'SLA Warning',
    body: `<p style="margin-top: 0; color: #ef4444; font-weight: bold;">
      ${slaType === 'response' ? 'First Response' : 'Resolution'} SLA at risk!
    </p>
    <p>
      <strong>Ticket:</strong> ${escapeHtml(ref)}<br>
      <strong>Subject:</strong> ${escapeHtml(ticket.subject)}<br>
      <strong>Time Remaining:</strong> ${escapeHtml(item.inputs.timeRemaining)}
    </p>
    ${button(`${APP_URL()}/portal/tickets/${ticket.id}`, 'View Ticket Now', '#ef4444')}`,
  })
  return deliver(item, { subject: `SLA Warning: [${ref}] ${ticket.subject}`, html })
})

/** Warn the assignee that a ticket's SLA is at risk or breached. */
export async function sendSLAWarningEmail(params: {
  to: string
  ticketId: string
  slaType: 'response' | 'resolution'
  timeRemaining: string
}): Promise<EmailOutcome> {
  return enqueue({
    purpose: 'sla_warning',
    to: params.to,
    inputs: { ticketId: params.ticketId, slaType: params.slaType, timeRemaining: params.timeRemaining },
    dedupeKey: dedupeKey('sla_warning', params.ticketId, params.slaType, params.to),
    priority: 'critical',
  })
}

// ---------------------------------------------------------------------------
// Enqueue
// ---------------------------------------------------------------------------

async function enqueue(request: Omit<Parameters<typeof queue.enqueueEmail>[0], 'organizationId'>): Promise<EmailOutcome> {
  const organizationId = await getOrgId()
  if (!organizationId) {
    console.error('[email-queue] No organization found; email not queued')
    return { state: 'failed', queueId: null, code: 'no-organization', message: 'No organization is set up.' }
  }
  return queue.enqueueEmail({ ...request, organizationId })
}

// ---------------------------------------------------------------------------
// Auth codes: sent at once, never queued
// ---------------------------------------------------------------------------

export type AuthCodeType = 'sign-in' | 'email-verification' | 'forget-password'

const AUTH_CODE_SUBJECTS: Record<string, string> = {
  'sign-in': 'Your Aegis Login Code',
  'email-verification': 'Verify Your Email — Aegis',
  'forget-password': 'Password Reset Code — Aegis',
}

/**
 * Send a sign-in, verification or password-reset code now. Nothing is
 * stored but the send log (recipient and subject, no body).
 *
 * A password-reset code that cannot be sent throws, so the person is told
 * at once instead of waiting for a code that will not come. Sign-in and
 * verification codes are a convenience (the person already proved control
 * with a password or session), so a failure there is logged, not thrown.
 */
export async function sendAuthCode(params: { to: string; code: string; type: AuthCodeType | string }): Promise<void> {
  const isReset = params.type === 'forget-password'
  if (isReset && !(await isEmailConfigured())) {
    throw new Error(
      'email-not-configured: Password reset is currently unavailable. ' +
        'Your administrator needs to configure email at Settings → Email.',
    )
  }
  const organizationId = await getOrgId()
  if (!organizationId) {
    if (isReset) throw new Error('Password reset is currently unavailable.')
    console.error('[email-queue] No organization found; code not sent')
    return
  }
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 0 auto; padding: 20px;">
      <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 20px; border-radius: 8px 8px 0 0; text-align: center;">
        <h1 style="color: white; margin: 0; font-size: 20px;">Aegis</h1>
      </div>
      <div style="background: #f9fafb; padding: 30px 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px; text-align: center;">
        <p style="margin: 0 0 10px; color: #374151;">Your verification code is:</p>
        <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #111827; padding: 15px; background: white; border-radius: 8px; border: 2px dashed #d1d5db; margin: 10px 0;">
          ${escapeHtml(params.code)}
        </div>
        <p style="margin: 15px 0 0; color: #6b7280; font-size: 13px;">
          This code expires in 5 minutes. Do not share it with anyone.
        </p>
      </div>
    </div>
  `
  const result = await sendViaConfiguredProvider({
    organizationId,
    to: params.to,
    subject: AUTH_CODE_SUBJECTS[params.type] || 'Your Aegis Code',
    html,
  })
  if (!result.success) {
    console.error('[email-queue] Code email not sent', { type: params.type, code: result.error?.code })
    if (isReset) throw new Error('The password reset code could not be sent. Please try again in a moment.')
  }
}
