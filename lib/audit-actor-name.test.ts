/**
 * Audit rows written inside a transaction (logAuditOnClient: request submit,
 * decide and cancel, among others) name the person, as logAudit() does.
 * Without a name the Activity Log showed "System" for things people did.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() } }))

const { logAuditOnClient } = await import('@/lib/audit')

describe('logAuditOnClient actor name', () => {
  it('falls back to the account name, then the email, when no name is passed', async () => {
    const calls: { sql: string; params: unknown[] }[] = []
    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params })
        return { rowCount: 1 }
      },
    }
    await logAuditOnClient(client, {
      orgId: '00000000-0000-4000-8000-000000000001',
      userId: '00000000-0000-4000-8000-000000000002',
      actorEmail: 'sam@example.test',
      action: 'request.approve',
      actionCategory: 'update',
      entityType: 'service_request',
    })
    const { sql, params } = calls[0]
    expect(sql).toMatch(
      /COALESCE\(\$3::text, \(SELECT ac\.name FROM accounts ac WHERE lower\(ac\.email\) = lower\(\$4::text\) ORDER BY \(ac\.status = 'deleted'\) LIMIT 1\), \$4::text\)/,
    )
    expect(params[2]).toBeNull()
    expect(params[3]).toBe('sam@example.test')
  })
})
