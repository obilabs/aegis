/**
 * Outgoing email (lib/email-queue.ts) on the shared @obilabs/email queue.
 *
 *  - A queued email holds the intent (ids and values), never a subject, a
 *    body or a code; the message is built from the database when it is sent.
 *  - Urgent email goes first: pg-boss fetches the highest priority number
 *    first, so critical must be the largest.
 *  - A ticket or reply that is gone by send time sends nothing.
 *  - A reply from a mailbox in shadow mode sends nothing.
 *  - Sign-in and reset codes are sent at once and never queued.
 *
 * pg-boss is the package's in-memory stand-in; the database and the provider
 * are mocks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PRIORITY_CONFIG, createMemoryEngine, type MemoryEngine } from '@obilabs/email'

const { query, send, isEmailConfigured } = vi.hoisted(() => ({
  query: vi.fn(),
  send: vi.fn(),
  isEmailConfigured: vi.fn(),
}))

vi.mock('@/lib/db', () => ({ pool: { query } }))
vi.mock('@/lib/queue', () => ({ getQueue: vi.fn(async () => { throw new Error('pg-boss is not used in tests') }) }))
vi.mock('@/lib/email-settings', () => ({
  getOrgId: vi.fn(async () => ORG),
  isEmailConfigured,
  sendViaConfiguredProvider: send,
}))

const ORG = '11111111-1111-4111-8111-111111111111'
const TICKET = '22222222-2222-4222-8222-222222222222'
const REPLY = '33333333-3333-4333-8333-333333333333'
const MAILBOX = '44444444-4444-4444-8444-444444444444'

const mail = await import('./email-queue')

let engine: MemoryEngine
let db: {
  paused: boolean
  ticket: Record<string, unknown> | null
  reply: Record<string, unknown> | null
  shadow: boolean
}

beforeEach(() => {
  engine = createMemoryEngine()
  mail.useEmailQueueEngineForTests(engine)
  db = {
    paused: false,
    ticket: { id: TICKET, ticket_number: 1042, prefix: 'HD-', subject: 'Printer <offline>' },
    reply: { content: 'We replaced the toner. <b>Try again</b>.' },
    shadow: false,
  }
  query.mockReset()
  query.mockImplementation(async (sql: string) => {
    const s = sql.replace(/\s+/g, ' ')
    if (s.includes('bool_or(s.queue_paused)')) return { rows: [{ paused: db.paused, rate: 30, recent: 0 }] }
    if (s.includes('FROM tickets')) return { rows: db.ticket ? [db.ticket] : [] }
    if (s.includes('FROM ticket_replies')) return { rows: db.reply ? [db.reply] : [] }
    if (s.includes('FROM inbound_mailboxes')) return { rows: [{ shadow_mode: db.shadow }] }
    return { rows: [] }
  })
  send.mockReset()
  send.mockResolvedValue({ success: true })
  isEmailConfigured.mockReset()
  isEmailConfigured.mockResolvedValue(true)
})

const onlyJob = () => {
  expect(engine.jobs.size).toBe(1)
  return [...engine.jobs.values()][0]
}

describe('intent, not message', () => {
  it('a queued ticket notification holds ids, not a subject or body', async () => {
    db.paused = true
    const outcome = await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'assigned' })
    expect(outcome).toMatchObject({ state: 'queued', reason: 'paused' })

    const job = onlyJob()
    expect(job.data).toEqual({
      organizationId: ORG,
      purpose: 'ticket_notification',
      to: 'ava@example.com',
      subjectUserId: null,
      inputs: { ticketId: TICKET, action: 'assigned' },
      requestedBy: null,
    })
    expect(JSON.stringify(job)).not.toMatch(/Printer|<|html|"subject"/i)
    expect(send).not.toHaveBeenCalled()
  })

  it('builds the message when it is sent, from the ticket as it is then, escaped', async () => {
    db.paused = true
    await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'created' })
    db.ticket = { ...db.ticket, subject: 'Printer offline (renamed)' }
    db.paused = false
    expect(await mail.processDueEmails()).toBe(1)

    const sent = send.mock.calls[0][0]
    expect(sent).toMatchObject({ organizationId: ORG, to: 'ava@example.com', subject: '[HD-1042] Printer offline (renamed)' })
    expect(sent.html).toContain('Printer offline (renamed)')
    expect(sent.queueJobId).toBe(onlyJob().id)
    expect(onlyJob().state).toBe('completed')
  })

  it('escapes ticket and reply text in the message', async () => {
    await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'updated' })
    expect(send.mock.calls[0][0].html).toContain('Printer &lt;offline&gt;')
    expect(send.mock.calls[0][0].html).not.toContain('Printer <offline>')

    await mail.sendTicketReplyNotification({ to: 'ava@example.com', ticketId: TICKET, replyId: REPLY, replierName: 'Sam <IT>' })
    const { html } = send.mock.calls[1][0]
    expect(html).toContain('&lt;b&gt;Try again&lt;/b&gt;')
    expect(html).toContain('Sam &lt;IT&gt;')
    expect(html).not.toContain('<b>Try again</b>')
  })

  it('a reply notification carries the threading headers but not the reply text', async () => {
    db.paused = true
    await mail.sendTicketReplyNotification({
      to: 'ava@example.com',
      ticketId: TICKET,
      replyId: REPLY,
      replierName: 'Sam',
      headers: { messageId: '<m1@example.com>', inReplyTo: '<m0@example.com>', references: '<m0@example.com>', extra: { 'X-Loop': 'help@example.com' } },
    })
    expect(JSON.stringify(onlyJob().data)).not.toContain('toner')

    db.paused = false
    await mail.processDueEmails()
    expect(send.mock.calls[0][0]).toMatchObject({
      subject: 'Re: [HD-1042] Printer <offline>',
      headers: {
        'Message-ID': '<m1@example.com>',
        'In-Reply-To': '<m0@example.com>',
        References: '<m0@example.com>',
        'X-Loop': 'help@example.com',
      },
    })
  })
})

describe('priority', () => {
  it('critical is the largest number, because pg-boss fetches the highest first', async () => {
    db.paused = true
    await mail.sendTicketNotification({ to: 'a@example.com', ticketId: TICKET, action: 'created' })
    await mail.sendSLAWarningEmail({ to: 'b@example.com', ticketId: TICKET, slaType: 'resolution', timeRemaining: 'Breached' })
    const byPurpose = Object.fromEntries([...engine.jobs.values()].map((j) => [j.data.purpose, j.priority]))
    expect(byPurpose.sla_warning).toBe(PRIORITY_CONFIG.critical.priority)
    expect(byPurpose.ticket_notification).toBe(PRIORITY_CONFIG.normal.priority)
    expect(byPurpose.sla_warning).toBeGreaterThan(byPurpose.ticket_notification)

    db.paused = false
    send.mockClear()
    const fetch = vi.spyOn(engine, 'fetch')
    await mail.processDueEmails()
    expect(fetch).toHaveBeenCalled()
    expect(send.mock.calls[0][0].to).toBe('b@example.com')
  })
})

describe('when the intent no longer applies', () => {
  it('a deleted ticket sends nothing and is not retried', async () => {
    db.ticket = null
    const outcome = await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'updated' })
    expect(outcome).toMatchObject({ state: 'failed', code: 'no-longer-applies' })
    expect(send).not.toHaveBeenCalled()
    expect(onlyJob().state).toBe('cancelled')
  })

  it('a removed reply sends nothing', async () => {
    db.reply = null
    const outcome = await mail.sendTicketReplyNotification({ to: 'ava@example.com', ticketId: TICKET, replyId: REPLY, replierName: 'Sam' })
    expect(outcome).toMatchObject({ state: 'failed', code: 'no-longer-applies' })
    expect(send).not.toHaveBeenCalled()
  })

  it('a reply from a mailbox in shadow mode sends nothing', async () => {
    db.shadow = true
    const outcome = await mail.sendTicketReplyNotification({
      to: 'ava@example.com', ticketId: TICKET, replyId: REPLY, replierName: 'Sam', sourceMailboxId: MAILBOX,
    })
    expect(outcome).toMatchObject({ state: 'failed', code: 'no-longer-applies' })
    expect(send).not.toHaveBeenCalled()
  })
})

describe('retries and dedupe', () => {
  it('a failed send is tried again by the queue', async () => {
    send.mockResolvedValueOnce({ success: false, error: { code: 'smtp-error', message: 'Connection refused' } })
    const outcome = await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'resolved' })
    expect(outcome).toMatchObject({ state: 'queued', reason: 'retrying', lastError: 'Connection refused' })
  })

  it('email not set up is not retried on its own', async () => {
    send.mockResolvedValueOnce({ success: false, error: { code: 'email-not-configured', message: 'Not configured' } })
    const outcome = await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'resolved' })
    expect(outcome).toMatchObject({ state: 'failed', code: 'email-not-configured' })
    expect(onlyJob().state).toBe('cancelled')
  })

  it('the same notification for the same ticket and person is queued once', async () => {
    db.paused = true
    await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'updated' })
    const again = await mail.sendTicketNotification({ to: 'ava@example.com', ticketId: TICKET, action: 'updated' })
    expect(again).toMatchObject({ state: 'duplicate', existingStatus: 'pending' })
    expect(engine.jobs.size).toBe(1)
  })
})

describe('auth codes', () => {
  it('are sent at once and never queued', async () => {
    await mail.sendAuthCode({ to: 'ava@example.com', code: '482913', type: 'forget-password' })
    expect(engine.jobs.size).toBe(0)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'ava@example.com', subject: 'Password Reset Code — Aegis' })
    expect(send.mock.calls[0][0].html).toContain('482913')
  })

  it('a reset code that cannot be sent throws, so the person is told now', async () => {
    send.mockResolvedValueOnce({ success: false, error: { code: 'smtp-error', message: 'Connection refused' } })
    await expect(mail.sendAuthCode({ to: 'ava@example.com', code: '1', type: 'forget-password' })).rejects.toThrow()
  })

  it('a reset is refused when email is not set up', async () => {
    isEmailConfigured.mockResolvedValueOnce(false)
    await expect(mail.sendAuthCode({ to: 'ava@example.com', code: '1', type: 'forget-password' })).rejects.toThrow(/email-not-configured/)
    expect(send).not.toHaveBeenCalled()
  })

  it('a sign-in code that cannot be sent is logged, not thrown', async () => {
    send.mockResolvedValueOnce({ success: false, error: { code: 'smtp-error', message: 'Connection refused' } })
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(mail.sendAuthCode({ to: 'ava@example.com', code: '1', type: 'sign-in' })).resolves.toBeUndefined()
    error.mockRestore()
  })
})
