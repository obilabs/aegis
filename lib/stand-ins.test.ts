import { beforeEach, describe, expect, it, vi } from 'vitest'

const { client, connect } = vi.hoisted(() => {
  const client = { query: vi.fn(), release: vi.fn() }
  return { client, connect: vi.fn(async () => client) }
})
vi.mock('@/lib/db', () => ({ pool: { connect, query: vi.fn() } }))

import { createStandIn, endStandIn, type NewStandIn } from './stand-ins'

const ORG = '00000000-0000-4000-8000-000000000001'
const ME = '11111111-1111-4111-8111-111111111111'
const DEE = '22222222-2222-4222-8222-222222222222'
const ID = '33333333-3333-4333-8333-333333333333'

const soon = (days: number) => new Date(Date.now() + days * 86400000).toISOString()
const mine = (over: Partial<NewStandIn> = {}): NewStandIn => ({
  orgId: ORG, delegatorId: ME, delegateId: DEE, delegationType: 'approvals', actions: null,
  startsAt: soon(0), endsAt: soon(7), notifyOnAction: true, reason: null, createdBy: ME, selfService: true, ...over,
})

function db(opts: { dee?: Record<string, unknown> | null; overlap?: boolean; endMatches?: boolean } = {}) {
  client.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM users u WHERE u.organization_id')) {
      const rows = [{ id: ME, status: 'active', disabled_at: null, name: 'Me' }]
      if (opts.dee !== null) rows.push({ id: DEE, status: 'active', disabled_at: null, name: 'Dee', ...opts.dee } as never)
      return { rows, rowCount: rows.length }
    }
    if (sql.includes('FROM delegation_transfers dt') && sql.includes('dt.starts_at < $4')) {
      return { rows: opts.overlap ? [{ '?column?': 1 }] : [], rowCount: opts.overlap ? 1 : 0 }
    }
    if (sql.includes('INSERT INTO delegation_transfers')) return { rows: [{ id: ID }], rowCount: 1 }
    if (sql.includes('UPDATE delegation_transfers')) {
      return opts.endMatches === false ? { rows: [], rowCount: 0 } : { rows: [{ id: ID, delegator_id: ME, delegate_id: DEE }], rowCount: 1 }
    }
    return { rows: [], rowCount: 1 }
  })
}
const sqls = () => client.query.mock.calls.map(c => String(c[0]))
const audits = () => client.query.mock.calls.filter(c => String(c[0]).includes('INSERT INTO audit_log'))

beforeEach(() => { client.query.mockReset(); client.release.mockReset() })

describe('choosing my own stand-in', () => {
  it('creates a transfer of approvals with me as the person away, and audits it in the same transaction', async () => {
    db()
    expect(await createStandIn(mine())).toEqual({ ok: true, row: { id: ID } })
    const insert = client.query.mock.calls.find(c => String(c[0]).includes('INSERT INTO delegation_transfers'))!
    expect((insert[1] as unknown[]).slice(1, 5)).toEqual([ME, DEE, 'approvals', null])
    expect(audits()).toHaveLength(1)
    expect(String(audits()[0][1])).toContain('stand_in_created')
    expect(sqls()).toContain('COMMIT')
  })
  it('refuses myself', async () => {
    db()
    expect(await createStandIn(mine({ delegateId: ME }))).toMatchObject({ ok: false, error: 'You cannot be your own stand-in' })
  })
  it('refuses a stand-in who is not an active user', async () => {
    db({ dee: { status: 'inactive' } })
    expect(await createStandIn(mine())).toMatchObject({ ok: false, error: 'The stand-in must be an active user' })
    db({ dee: { disabled_at: new Date() } })
    expect(await createStandIn(mine())).toMatchObject({ ok: false, error: 'The stand-in must be an active user' })
    db({ dee: null })
    expect(await createStandIn(mine())).toMatchObject({ ok: false, error: 'The stand-in must be an active user' })
    expect(sqls()).not.toContain('COMMIT')
  })
  it('refuses dates in the wrong order or already past', async () => {
    db()
    expect(await createStandIn(mine({ startsAt: soon(3), endsAt: soon(1) }))).toMatchObject({ ok: false, status: 400 })
    expect(await createStandIn(mine({ startsAt: soon(-3), endsAt: soon(-1) }))).toMatchObject({ ok: false, error: 'The end is already past' })
  })
  it('refuses a second stand-in for the same time', async () => {
    db({ overlap: true })
    expect(await createStandIn(mine())).toMatchObject({ ok: false, status: 409 })
    expect(audits()).toHaveLength(0)
  })
})

describe('ending a stand-in', () => {
  it('ends only my own (the person away is me) and audits it', async () => {
    db()
    expect(await endStandIn({ orgId: ORG, id: ID, actorId: ME, ownOnly: true })).toEqual({ ok: true })
    const update = client.query.mock.calls.find(c => String(c[0]).includes('UPDATE delegation_transfers'))!
    expect(String(update[0])).toContain('dt.delegator_id = $3')
    expect(update[1]).toEqual([ID, ORG, ME, true])
    expect(String(audits()[0][1])).toContain('stand_in_ended')
  })
  it('someone else\'s, or one already ended, is not found', async () => {
    db({ endMatches: false })
    expect(await endStandIn({ orgId: ORG, id: ID, actorId: ME, ownOnly: true })).toMatchObject({ ok: false, status: 404 })
    expect(audits()).toHaveLength(0)
  })
})
