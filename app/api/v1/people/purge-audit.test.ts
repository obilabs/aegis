/**
 * Contact purge routes erase through aegis_erase_person, and the audit row is
 * part of the erasure, not a notification.
 *
 * What a vitest can establish is the part that lives in these routes: the
 * erasure and the audit INSERT run on the SAME client between BEGIN and
 * COMMIT; a failed or zero-rowCount audit write rolls back; a refusal from the
 * database comes back as 409/403 with a plain message; the audit row carries
 * no personal data; the bulk route uses one transaction per person. That the
 * function itself removes the right rows is the SQL's job (database/init.sql,
 * lib/person-erasure.test.ts).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }))

vi.mock('@/lib/db', () => ({ pool: { query, connect } }))
vi.mock('@/lib/org', () => ({ getAuthContext: vi.fn() }))
vi.mock('@/lib/access', () => ({ isAdminRequest: vi.fn() }))

import { getAuthContext } from '@/lib/org'
import { isAdminRequest } from '@/lib/access'
import { DELETE as purgeOne } from './[id]/purge/route'
import { POST as purgeBulk } from './bulk/purge/route'

const CTX = {
  session: { user: { email: 'admin@aegis.example', name: 'Pat Admin' } },
  userId: '11111111-1111-4111-8111-111111111111',
  orgId: 'org-1',
}

const CONTACT = {
  id: '22222222-2222-4222-8222-222222222222',
  person_kind: 'employee',
  deleted_at: '2026-12-01T00:00:00Z',
  legal_hold: false,
}

type Call = { sql: string; params: unknown[] }

const refusal = (code: string, message: string, constraint?: string) =>
  Object.assign(new Error(message), { code, constraint })

/** A pool client that records every statement. */
function mockClient(opts: {
  failAudit?: boolean | number
  auditRowCount?: number
  eraseError?: Error | ((n: number) => Error | null)
} = {}) {
  const calls: Call[] = []
  let audits = 0
  let erases = 0
  const client = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      if (sql.includes('aegis_erase_person')) {
        erases += 1
        const e = typeof opts.eraseError === 'function' ? opts.eraseError(erases) : opts.eraseError
        if (e) throw e
        return { rows: [{ result: { removed: { team_members: 1 }, audit_log_id: 'core-audit-1' } }], rowCount: 1 }
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        audits += 1
        if (opts.failAudit === true || opts.failAudit === audits) {
          throw Object.assign(new Error('audit write failed'), { code: '23502' })
        }
        return { rows: [], rowCount: opts.auditRowCount ?? 1 }
      }
      return { rows: [], rowCount: 0 }
    }),
    release: vi.fn(),
  }
  return { client, calls }
}

const sqlOf = (calls: Call[]) => calls.map(c => c.sql.trim().split('\n')[0].trim())
const auditCalls = (calls: Call[]) => calls.filter(c => c.sql.includes('INSERT INTO audit_logs'))
const payloadOf = (c: Call) => JSON.parse(c.params.find(p => typeof p === 'string' && p.startsWith('{')) as string)

const oneReq = () =>
  new Request('https://aegis.example/api/v1/people/x/purge', {
    method: 'DELETE',
    headers: { 'x-real-ip': '203.0.113.7' },
  }) as any
const params = { params: Promise.resolve({ id: CONTACT.id }) }

const bulkReq = (ids: string[]) =>
  new Request('https://aegis.example/api/v1/people/bulk/purge', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7' },
    body: JSON.stringify({ ids }),
  }) as any

beforeEach(() => {
  query.mockReset()
  connect.mockReset()
  vi.mocked(getAuthContext).mockReset()
  vi.mocked(getAuthContext).mockResolvedValue(CTX as any)
  vi.mocked(isAdminRequest).mockReset()
  vi.mocked(isAdminRequest).mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('DELETE /api/v1/people/[id]/purge', () => {
  beforeEach(() => {
    query.mockResolvedValue({ rows: [CONTACT], rowCount: 1 })
  })

  it('erases through aegis_erase_person and writes the audit row in the same transaction', async () => {
    const { client, calls } = mockClient()
    connect.mockResolvedValue(client)

    const res = await purgeOne(oneReq(), params)
    expect(res.status).toBe(204)

    const order = sqlOf(calls)
    const erase = order.findIndex(s => s.includes('aegis_erase_person'))
    const audit = order.findIndex(s => s.includes('INSERT INTO audit_logs'))
    expect(order[0]).toBe('BEGIN')
    expect(erase).toBeGreaterThan(0)
    expect(audit).toBeGreaterThan(erase)
    expect(order.indexOf('COMMIT')).toBeGreaterThan(audit)
    expect(order).not.toContain('ROLLBACK')

    // The person and the actor (an account id) go to the function.
    expect(calls[erase].params).toEqual([CONTACT.id, CTX.userId])
    // Nothing is deleted by the route itself.
    expect(order.some(s => /^DELETE FROM/.test(s))).toBe(false)

    const poolAudits = query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO audit_logs'))
    expect(poolAudits).toHaveLength(0)
  })

  it('records what was removed, and no name or email', async () => {
    const { client, calls } = mockClient()
    connect.mockResolvedValue(client)

    await purgeOne(oneReq(), params)

    const audit = auditCalls(calls)[0]
    expect(audit.params).toContain('person.erase')
    expect(audit.params).toContain(CTX.userId)
    expect(audit.params).toContain(CONTACT.id)
    expect(audit.params).toContain('Deleted user')
    const payload = payloadOf(audit)
    expect(payload).toEqual({
      person_kind: 'employee',
      removed: { team_members: 1 },
      core_audit_log_id: 'core-audit-1',
    })
    for (const col of ['chain_seq', 'hash_version', 'previous_hash', 'record_hash']) {
      expect(audit.sql).not.toContain(col)
    }
  })

  it('rolls back and answers 500 when the audit write fails', async () => {
    const { client, calls } = mockClient({ failAudit: true })
    connect.mockResolvedValue(client)

    const res = await purgeOne(oneReq(), params)
    expect(res.status).toBe(500)
    expect((await res.json()).error.message).toMatch(/Nothing was deleted/i)
    expect(sqlOf(calls)).toContain('ROLLBACK')
    expect(sqlOf(calls)).not.toContain('COMMIT')
    expect(client.release).toHaveBeenCalled()
  })

  it('treats a zero-rowCount audit INSERT as a failure', async () => {
    const { client, calls } = mockClient({ auditRowCount: 0 })
    connect.mockResolvedValue(client)

    const res = await purgeOne(oneReq(), params)
    expect(res.status).toBe(500)
    expect(sqlOf(calls)).not.toContain('COMMIT')
  })

  it.each([
    ['legal hold', refusal('23514', 'aegis_erase_person: person x is on legal hold', 'aegis_person_legal_hold'), 409],
    ['not deleted first', refusal('23514', 'erase_person: delete the person before erasing them'), 409],
    ['not an owner or admin', refusal('42501', 'erase_person: only an active owner or admin erases a person'), 403],
    ['self', refusal('42501', 'erase_person: nobody erases themselves'), 403],
  ])('a refusal (%s) is a %s with a plain message, rolled back, no audit row', async (_n, err, status) => {
    const { client, calls } = mockClient({ eraseError: err })
    connect.mockResolvedValue(client)

    const res = await purgeOne(oneReq(), params)
    expect(res.status).toBe(status)
    const body = await res.json()
    expect(body.error.message).not.toMatch(/erase_person:/)
    expect(sqlOf(calls)).toContain('ROLLBACK')
    expect(auditCalls(calls)).toHaveLength(0)
  })

  it('404 for a person not in this organization, without opening a transaction', async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 })
    const res = await purgeOne(oneReq(), params)
    expect(res.status).toBe(404)
    expect(connect).not.toHaveBeenCalled()
  })
})

describe('POST /api/v1/people/bulk/purge', () => {
  const ids = [
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
  ]
  const rows = ids.map(id => ({ ...CONTACT, id }))

  beforeEach(() => {
    query.mockResolvedValue({ rows, rowCount: rows.length })
  })

  it('erases each person in their own transaction, with their own audit row', async () => {
    const clients = [mockClient(), mockClient()]
    connect.mockResolvedValueOnce(clients[0].client).mockResolvedValueOnce(clients[1].client)

    const res = await purgeBulk(bulkReq(ids))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { purged: 2 } })

    clients.forEach(({ calls }, i) => {
      const order = sqlOf(calls)
      expect(order[0]).toBe('BEGIN')
      expect(order.at(-1)).toBe('COMMIT')
      expect(calls.find(c => c.sql.includes('aegis_erase_person'))!.params).toEqual([ids[i], CTX.userId])
      const audits = auditCalls(calls)
      expect(audits).toHaveLength(1)
      expect(audits[0].params).toContain(ids[i])
    })
  })

  it('stops at a failure: earlier people stay erased, the failed one is rolled back', async () => {
    const first = mockClient()
    const second = mockClient({ failAudit: true })
    connect.mockResolvedValueOnce(first.client).mockResolvedValueOnce(second.client)

    const res = await purgeBulk(bulkReq(ids))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.error.details.purged).toBe(1)
    expect(sqlOf(first.calls)).toContain('COMMIT')
    expect(sqlOf(second.calls)).toContain('ROLLBACK')
    expect(sqlOf(second.calls)).not.toContain('COMMIT')
  })

  it('a refusal from the database on one person is a 409/403 naming them', async () => {
    const first = mockClient({ eraseError: refusal('42501', 'erase_person: nobody erases themselves') })
    connect.mockResolvedValueOnce(first.client)

    const res = await purgeBulk(bulkReq(ids))
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatchObject({ message: 'You cannot erase yourself.', details: { id: ids[0], purged: 0 } })
  })

  it('refuses the batch (409) when any contact is not deleted or on legal hold, before any erasure', async () => {
    query.mockResolvedValue({
      rows: [rows[0], { ...rows[1], legal_hold: true }],
      rowCount: 2,
    })

    const res = await purgeBulk(bulkReq(ids))
    const body = await res.json()
    expect(res.status).toBe(409)
    expect(body.error.details.blocked).toEqual([{ id: ids[1], reason: 'legal hold' }])
    expect(connect).not.toHaveBeenCalled()
  })
})
