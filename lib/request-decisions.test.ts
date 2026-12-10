import { beforeEach, describe, expect, it, vi } from 'vitest'

const { client, connect } = vi.hoisted(() => {
  const client = { query: vi.fn(), release: vi.fn() }
  return { client, connect: vi.fn(async () => client) }
})
vi.mock('@/lib/db', () => ({ pool: { connect, query: vi.fn() } }))

import { decideRequest } from './request-decisions'
import type { UserPermissions } from './permissions'

const ORG = '00000000-0000-4000-8000-000000000001'
const REQ = '44444444-4444-4444-8444-444444444444'
const OWNER = '22222222-2222-4222-8222-222222222222'
const ADMIN = '55555555-5555-4555-8555-555555555555'

const admin: UserPermissions = { capabilities: [], ticketAccess: 'all', adminAccess: true }
const endUser: UserPermissions = { capabilities: [], ticketAccess: 'own', adminAccess: false }

function database(row: Record<string, unknown> | null) {
  client.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM service_requests sr')) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 }
    return { rows: [], rowCount: 1 }
  })
}

const pendingOwned = {
  id: REQ, request_number: 3, status: 'pending_approval', item_name: 'Slack access',
  rr_handling: 'owner_approves', rr_application_name: 'Slack', rr_owner_user_id: OWNER,
  rr_owner_name: 'Olive', rr_owner_source: 'application',
}

function sqlCalls(): string[] {
  return client.query.mock.calls.map(c => String(c[0]))
}

beforeEach(() => {
  client.query.mockReset()
  client.release.mockReset()
})

describe('decideRequest', () => {
  it('lets the owner approve, records the decision and audits it in one transaction', async () => {
    database(pendingOwned)
    const r = await decideRequest({
      actor: { userId: OWNER, orgId: ORG, email: 'olive@x.example', perms: endUser },
      requestId: REQ, decision: 'approve',
    })
    expect(r).toEqual({ ok: true, decidedAs: 'owner' })
    const calls = sqlCalls()
    expect(calls[0]).toBe('BEGIN')
    expect(calls.some(s => s.includes("SET status = 'approved'"))).toBe(true)
    const approval = client.query.mock.calls.find(c => String(c[0]).includes('INSERT INTO request_approvals'))!
    expect(approval[1]).toEqual([REQ, OWNER, 'approved', null, 'owner'])
    const audit = client.query.mock.calls.find(c => String(c[0]).includes('INSERT INTO audit_log'))!
    expect(audit[1]).toContain('service_request_approved')
    expect(calls[calls.length - 1]).toBe('COMMIT')
  })

  it('refuses an administrator override without a reason', async () => {
    database(pendingOwned)
    const r = await decideRequest({
      actor: { userId: ADMIN, orgId: ORG, email: 'a@x.example', perms: admin },
      requestId: REQ, decision: 'approve',
    })
    expect(r).toMatchObject({ ok: false, status: 400 })
    expect(sqlCalls()).not.toContain('COMMIT')
    expect(sqlCalls().some(s => s.includes('UPDATE service_requests'))).toBe(false)
  })

  it('records an administrator override with its reason in the audit log', async () => {
    database(pendingOwned)
    const r = await decideRequest({
      actor: { userId: ADMIN, orgId: ORG, email: 'a@x.example', perms: admin },
      requestId: REQ, decision: 'approve', reason: '  Olive is on leave  ',
    })
    expect(r).toEqual({ ok: true, decidedAs: 'admin_override' })
    const approval = client.query.mock.calls.find(c => String(c[0]).includes('INSERT INTO request_approvals'))!
    expect(approval[1]).toEqual([REQ, ADMIN, 'approved', 'Olive is on leave', 'admin_override'])
    const audit = client.query.mock.calls.find(c => String(c[0]).includes('INSERT INTO audit_log'))!
    const params = audit[1] as unknown[]
    expect(params).toContain('service_request_approved_admin_override')
    expect(String(params.find(p => typeof p === 'string' && p.includes('decided_as')))).toContain('Olive is on leave')
  })

  it('refuses someone who is neither the owner nor an administrator', async () => {
    database(pendingOwned)
    const r = await decideRequest({
      actor: { userId: ADMIN, orgId: ORG, email: 'x@x.example', perms: { capabilities: ['triage'], ticketAccess: 'all', adminAccess: false } },
      requestId: REQ, decision: 'approve',
    })
    expect(r).toMatchObject({ ok: false, status: 403 })
  })

  it('needs a reason to reject, and refuses a request that is not pending', async () => {
    database(pendingOwned)
    expect(await decideRequest({
      actor: { userId: OWNER, orgId: ORG, email: 'o@x.example', perms: endUser }, requestId: REQ, decision: 'reject',
    })).toMatchObject({ ok: false, status: 400 })
    database({ ...pendingOwned, status: 'approved' })
    expect(await decideRequest({
      actor: { userId: OWNER, orgId: ORG, email: 'o@x.example', perms: endUser }, requestId: REQ, decision: 'approve',
    })).toMatchObject({ ok: false, status: 400, error: 'Request is not pending approval' })
  })
})
