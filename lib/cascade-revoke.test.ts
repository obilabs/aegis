/**
 * commitCascade must stay ONE transaction (CLAUDE.md "Cascade revocation").
 *
 * Every write the cascade makes (parent audit row, parent revoke, child
 * revokes + audit rows, account suspensions + key_version bump + audit rows,
 * seat release, session kill, queue row) has to run on the transaction's
 * client between BEGIN and COMMIT, in that order. A write that moves to
 * `pool.query` (its own connection, outside the transaction) or after COMMIT
 * could land while the rest rolls back; nothing throws when that happens.
 * This test fails if any step leaves the transaction or the order changes.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'

const { poolQuery, connect, releaseSeats } = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  connect: vi.fn(),
  releaseSeats: vi.fn(),
}))

vi.mock('./db', () => ({ pool: { query: poolQuery, connect } }))
vi.mock('./services', () => ({ releaseSeatsAtOffboarding: releaseSeats }))

import { commitCascade, previewCascade } from './cascade-revoke'

type Call = { sql: string; params: unknown[] }
const ADMIN = '00000000-0000-4000-8000-0000000000a1'

function mockClient(opts: { failOn?: string } = {}) {
  const calls: Call[] = []
  const client = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      if (opts.failOn && sql.includes(opts.failOn)) throw new Error('boom')
      if (sql.includes('FROM cascade_revocation_queue') && sql.includes('FOR UPDATE')) {
        return {
          rowCount: 1,
          rows: [{
            id: 'q-1', pairing_key_id: 'pk-1', organization_id: 'org-1',
            actor_user_id: ADMIN, reason: 'offboarded', state: 'queued',
          }],
        }
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        const action = params[6]
        return { rowCount: 1, rows: [{ id: action === 'api_key.revoke_cascade' ? 'audit-parent' : `audit-${calls.length}` }] }
      }
      if (sql.includes('JOIN aegis_api_key_details d')) {
        return { rowCount: 2, rows: [{ id: 'child-1' }, { id: 'child-2' }] }
      }
      if (sql.includes('UPDATE accounts')) {
        return {
          rowCount: 1,
          rows: [{ id: 'msp-1', email: 'tech@msp.test', person_id: 'person-1' }],
        }
      }
      if (sql.includes("ended_reason = 'account_suspended'")) {
        return { rowCount: 1, rows: [{ n: 1 }] }
      }
      return { rowCount: 0, rows: [] }
    }),
    release: vi.fn(),
  }
  connect.mockResolvedValue(client)
  return { client, calls }
}

/** Index of the first call whose SQL contains `needle` (or that writes the audit action `needle`); -1 if none. */
const at = (calls: Call[], needle: string) => calls.findIndex(c =>
  c.sql.includes(needle) || (c.sql.includes('INSERT INTO audit_logs') && `'${c.params[6]}'` === needle))
const auditRows = (calls: Call[], action: string) =>
  calls.filter(c => c.sql.includes('INSERT INTO audit_logs') && c.params[6] === action)
const isWrite = (sql: string) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)

beforeEach(() => {
  vi.clearAllMocks()
  releaseSeats.mockResolvedValue([])
})

describe('commitCascade is one transaction', () => {
  it('runs every write on the client, between BEGIN and COMMIT, in the documented order', async () => {
    const { client, calls } = mockClient()

    const result = await commitCascade({ queueId: 'q-1' })

    // Nothing went around the transaction.
    expect(poolQuery).not.toHaveBeenCalled()
    expect(client.release).toHaveBeenCalledOnce()

    const begin = at(calls, 'BEGIN')
    const commit = calls.findIndex(c => c.sql === 'COMMIT')
    expect(begin).toBe(0)
    expect(commit).toBe(calls.length - 1)
    for (const [i, c] of calls.entries()) {
      if (isWrite(c.sql)) {
        expect(i, `write outside the transaction: ${c.sql.trim().slice(0, 60)}`).toBeGreaterThan(begin)
        expect(i).toBeLessThan(commit)
      }
    }

    // The documented order: log parent, revoke parent, revoke + log children,
    // suspend accounts + bump key_version + log them, count the sessions core ended, queue row.
    const steps = [
      at(calls, "'api_key.revoke_cascade'"),
      at(calls, 'UPDATE api_keys'),
      at(calls, 'JOIN aegis_api_key_details d'),
      at(calls, "'api_key.cascade_revoke'"),
      at(calls, 'UPDATE accounts'),
      at(calls, 'UPDATE aegis_account_details'),
      at(calls, "'account.suspend'"),
      at(calls, "ended_reason = 'account_suspended'"),
      at(calls, 'UPDATE cascade_revocation_queue'),
    ]
    for (const s of steps) expect(s).toBeGreaterThan(begin)
    expect([...steps].sort((a, b) => a - b)).toEqual(steps)

    // Seats are given back on the same client, before COMMIT.
    expect(releaseSeats).toHaveBeenCalledWith(client, expect.objectContaining({
      orgId: 'org-1', contactIds: ['person-1'],
    }))

    expect(result).toMatchObject({
      cascade_audit_id: 'audit-parent',
      child_keys_revoked: 2,
      users_disabled: 1,
      sessions_killed: 1,
    })
  })

  it('links every child audit row to the cascade, whose queue row names the parent event', async () => {
    const { calls } = mockClient()
    await commitCascade({ queueId: 'q-1' })
    const childRows = [...auditRows(calls, 'api_key.cascade_revoke'), ...auditRows(calls, 'account.suspend')]
    expect(childRows).toHaveLength(3)
    const links = calls.filter(c => c.sql.includes('INSERT INTO aegis_audit_cascades'))
    expect(links).toHaveLength(3)
    for (const child of childRows) {
      const i = calls.indexOf(child)
      // The link is written right after the row it links, on the same client.
      expect(calls[i + 1].sql).toContain('INSERT INTO aegis_audit_cascades')
      expect(calls[i + 1].params).toEqual([`audit-${i + 1}`, 'q-1'])
    }
    // Every audit row names the admin who started the cascade.
    for (const c of [...childRows, ...auditRows(calls, 'api_key.revoke_cascade')]) {
      expect(c.params[1]).toBe('account')
      expect(c.params[3]).toBe(ADMIN)
    }
    const queue = calls[at(calls, 'UPDATE cascade_revocation_queue')]
    expect(queue.params).toEqual(['q-1', 'audit-parent'])
  })

  it('suspends only msp_provisioned accounts, with an actor and reason', async () => {
    const { calls } = mockClient()
    await commitCascade({ queueId: 'q-1' })
    const suspend = calls[at(calls, 'UPDATE accounts')]
    expect(suspend.sql).toContain("status = 'suspended'")
    expect(suspend.sql).toContain('suspended_by = $2')
    expect(suspend.sql).toContain("suspended_reason = 'cascade: provisioning MSP firm offboarded'")
    expect(suspend.sql).toContain("d.user_origin = 'msp_provisioned'")
    expect(suspend.sql).not.toContain('customer_linked_to_msp')
    expect(suspend.params).toEqual(['pk-1', ADMIN])
  })

  it('rolls back and marks the queue row failed when a step throws', async () => {
    const { calls } = mockClient({ failOn: "ended_reason = 'account_suspended'" })
    await expect(commitCascade({ queueId: 'q-1' })).rejects.toThrow('boom')
    expect(calls.some(c => c.sql === 'COMMIT')).toBe(false)
    expect(calls[calls.length - 1].sql).toBe('ROLLBACK')
    // The failure marker is the one write allowed outside: the transaction is gone.
    expect(poolQuery).toHaveBeenCalledOnce()
    expect(poolQuery.mock.calls[0][0]).toContain("state = 'failed'")
  })
})

describe('previewCascade', () => {
  it('refuses a key that is not an mtp_pairing key of this organization', async () => {
    poolQuery.mockResolvedValueOnce({ rowCount: 0, rows: [] })
    await expect(previewCascade({ pairingKeyId: 'k', orgId: 'o' })).rejects.toThrow(/not found/)
    expect(poolQuery.mock.calls[0][0]).toContain("key_type = 'mtp_pairing'")
  })

  it('counts live sessions of the accounts it would suspend', async () => {
    poolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("key_type = 'mtp_pairing'")) return { rowCount: 1, rows: [{}] }
      if (sql.includes('aegis_api_key_details')) return { rowCount: 1, rows: [{ id: 'c' }] }
      if (sql.includes("'msp_provisioned'")) return { rowCount: 2, rows: [{ id: 'a' }, { id: 'b' }] }
      if (sql.includes("'customer_linked_to_msp'")) return { rowCount: 1, rows: [{ id: 'x' }] }
      if (sql.includes('FROM auth_sessions')) return { rowCount: 1, rows: [{ n: 3 }] }
      return { rowCount: 0, rows: [] }
    })
    await expect(previewCascade({ pairingKeyId: 'k', orgId: 'o' })).resolves.toEqual({
      child_keys: 1, msp_users: 2, active_sessions: 3, customer_linked_users: 1,
    })
  })
})
