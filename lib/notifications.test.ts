import { beforeEach, describe, expect, it, vi } from 'vitest'

const { poolQuery, queueEmail, configured } = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  queueEmail: vi.fn(),
  configured: { value: false },
}))
vi.mock('@/lib/db', () => ({ pool: { query: poolQuery } }))
vi.mock('@/lib/email-settings', () => ({ isEmailConfigured: async () => configured.value }))
vi.mock('@/lib/email-queue', () => ({ queueEmail }))

import { addNotifications, emailNotifications, escapeHtml, uniqueRecipients, type NewNotification } from './notifications'

const ORG = '00000000-0000-4000-8000-000000000001'
const U1 = '11111111-1111-4111-8111-111111111111'
const notice: NewNotification = {
  orgId: ORG, userId: U1, type: 'approval_needed', title: 'Approval needed: REQ-1 Slack',
  message: 'Ada <ada@x> asked for Slack.', link: '/portal/requests/r-1', entityType: 'service_request', entityId: 'r-1',
}

beforeEach(() => {
  poolQuery.mockReset()
  queueEmail.mockReset()
  configured.value = false
})

describe('notifications', () => {
  it('each recipient once, empty ids dropped', () => {
    expect(uniqueRecipients([U1, null, U1, '', undefined])).toEqual([U1])
  })

  it('writes one row per notification in the caller\'s transaction', async () => {
    const db = { query: vi.fn(async () => ({ rows: [] })) }
    await addNotifications(db, [notice, { ...notice, userId: 'u-2' }])
    expect(db.query).toHaveBeenCalledTimes(2)
    expect((db.query.mock.calls[0] as unknown[])[1]).toEqual([ORG, U1, 'approval_needed', notice.title, notice.message, notice.link, 'service_request', 'r-1'])
  })

  it('sends no email when email is not configured, and never throws', async () => {
    await expect(emailNotifications([notice])).resolves.toBeUndefined()
    expect(queueEmail).not.toHaveBeenCalled()
  })

  it('emails active users through the queue when email is configured, escaped', async () => {
    configured.value = true
    poolQuery.mockResolvedValue({ rows: [{ id: U1, email: 'ada@example.com' }] })
    await emailNotifications([notice])
    expect(queueEmail).toHaveBeenCalledTimes(1)
    const job = queueEmail.mock.calls[0][0]
    expect(job.to).toBe('ada@example.com')
    expect(job.html).toContain('Ada &lt;ada@x&gt;')
    expect(job.html).not.toContain('<ada@x>')
  })

  it('a queue failure is logged, not thrown', async () => {
    configured.value = true
    poolQuery.mockRejectedValue(new Error('db down'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(emailNotifications([notice])).resolves.toBeUndefined()
    err.mockRestore()
  })

  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  })
})
