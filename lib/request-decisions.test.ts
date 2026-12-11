import { beforeEach, describe, expect, it, vi } from 'vitest'

const { client, connect, poolQuery } = vi.hoisted(() => {
  const client = { query: vi.fn(), release: vi.fn() }
  return { client, connect: vi.fn(async () => client), poolQuery: vi.fn() }
})
vi.mock('@/lib/db', () => ({ pool: { connect, query: poolQuery } }))
// Email is not configured in these tests: emailNotifications sends nothing.
vi.mock('@/lib/email-settings', () => ({ isEmailConfigured: async () => false }))

import { cancelRequest, decideRequest, submitRequest } from './request-decisions'
import type { UserPermissions } from './permissions'

const ORG = '00000000-0000-4000-8000-000000000001'
const REQ = '44444444-4444-4444-8444-444444444444'
const REQUESTER = '11111111-1111-4111-8111-111111111111'
const MANAGER = '22222222-2222-4222-8222-222222222222'
const OWNER = '33333333-3333-4333-8333-333333333333'
const IT = '55555555-5555-4555-8555-555555555555'
const STAND_IN = '66666666-6666-4666-8666-666666666666'
const OTHER = '77777777-7777-4777-8777-777777777777'

const admin: UserPermissions = { capabilities: [], ticketAccess: 'all', adminAccess: true }
const helpdesk: UserPermissions = { capabilities: ['triage'], ticketAccess: 'all', adminAccess: false }
const endUser: UserPermissions = { capabilities: [], ticketAccess: 'own', adminAccess: false }
const actor = (userId: string, perms: UserPermissions) => ({ userId, orgId: ORG, email: 'x@x.example', perms })

/** A request for an application of a manager_then_owner service. */
const request = {
  id: REQ, request_number: 3, status: 'pending_approval', item_name: 'Slack access',
  requester_id: 'c-1', requester_name: 'Ada Asker', requester_user_id: REQUESTER,
  manager_contact_id: 'c-2', manager_user_id: MANAGER, manager_name: 'Mia Manager',
  rr_handling: 'it_fulfils', rr_service_chain: 'manager_then_owner', rr_org_settings: {},
  rr_application_name: 'Slack', rr_service_id: 'svc-1', rr_service_name: 'Slack',
  rr_owner_user_id: OWNER, rr_owner_name: 'Olive Owner', rr_owner_source: 'service',
}
const managerStep = { id: 'step-1', step_order: 1, approver_kind: 'manager', approver_id: MANAGER, approver_name: 'Mia Manager', route_reason: 'manager' }

function database(opts: {
  row?: Record<string, unknown> | null
  waiting?: Record<string, unknown> | null
  standIn?: string | null
  steps?: Record<string, unknown>[]
  /** Steps approved before this call: { step_order, decided_by }. */
  approved?: { step_order: number; decided_by: string }[]
  /** Someone else decided the waiting step first: the guarded UPDATE matches nothing. */
  stepTaken?: boolean
  /** IT people: { id, contact_id }. */
  it?: { id: string; contact_id: string | null }[]
} = {}) {
  const row = opts.row === undefined ? request : opts.row
  const waiting = opts.waiting === undefined ? managerStep : opts.waiting
  const approved = [...(opts.approved ?? [])]
  const handler = async (sql: string, params?: unknown[]) => {
    if (sql.includes('INSERT INTO service_requests')) return { rows: [{ id: REQ }], rowCount: 1 }
    if (sql.includes('FROM service_requests sr')) return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 }
    if (sql.includes('UPDATE request_approvals') && sql.includes('decided_as = $4')) {
      if (opts.stepTaken) return { rows: [], rowCount: 0 }
      if (params?.[1] === 'approved') approved.push({ step_order: (waiting?.step_order as number) ?? 1, decided_by: params[4] as string })
      return { rows: [], rowCount: 1 }
    }
    if (sql.includes("decision = 'approved'") && sql.includes('FROM request_approvals')) return { rows: approved, rowCount: approved.length }
    if (sql.includes('FROM request_approvals ra') && sql.includes('decision IS NULL')) {
      return { rows: waiting ? [waiting] : [], rowCount: waiting ? 1 : 0 }
    }
    if (sql.includes('FROM request_approvals ra')) return { rows: opts.steps ?? (waiting ? [{ ...waiting, decision: null }] : []), rowCount: 1 }
    if (sql.includes('FROM delegation_transfers dt')) {
      const s = opts.standIn
      if (!s) return { rows: [], rowCount: 0 }
      // standsInFor asks about one delegate ($3); activeStandIn lists the delegate.
      if (params && params.length === 3) return { rows: params[2] === s ? [{ '?column?': 1 }] : [], rowCount: 1 }
      return { rows: [{ user_id: s, contact_id: 'c-dee', name: 'Dee Standin' }], rowCount: 1 }
    }
    if (sql.includes('JOIN user_roles r')) {
      const it = opts.it ?? [{ id: IT, contact_id: 'c-it' }, { id: REQUESTER, contact_id: 'c-1' }]
      return { rows: it, rowCount: it.length }
    }
    return { rows: [], rowCount: 1 }
  }
  client.query.mockImplementation(handler)
  poolQuery.mockImplementation(handler)
}

const calls = () => client.query.mock.calls.map(c => ({ sql: String(c[0]), params: (c[1] ?? []) as unknown[] }))
const find = (frag: string) => calls().filter(c => c.sql.includes(frag))
const notices = () => find('INSERT INTO notifications').map(c => ({ user: c.params[1], type: c.params[2], message: c.params[4] }))
const auditValues = () => find('INSERT INTO audit_log').map(c => c.params.map(String).join(' '))

beforeEach(() => {
  client.query.mockReset()
  client.release.mockReset()
  poolQuery.mockReset()
})

describe('submitRequest', () => {
  it('starts the first step with the manager and tells only the manager', async () => {
    database()
    const r = await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(r).toMatchObject({ ok: true, status: 'pending_approval' })
    const step = find('INSERT INTO request_approvals')[0]
    expect(step.params).toEqual([REQ, 1, 'manager', MANAGER, 'manager'])
    // The chain is recorded on the request when it is submitted.
    expect(find('SET approval_chain = $2')[0].params).toEqual([REQ, 'manager_then_owner'])
    expect(notices()).toEqual([expect.objectContaining({ user: MANAGER, type: 'approval_needed' })])
    expect(calls().at(-1)!.sql).toBe('COMMIT')
  })

  it('tells the stand-in instead when the manager is away', async () => {
    database({ standIn: STAND_IN })
    await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(find('INSERT INTO request_approvals')[0].params).toEqual([REQ, 1, 'manager', MANAGER, 'manager'])
    expect(notices()).toEqual([expect.objectContaining({ user: STAND_IN, message: expect.stringContaining('stand-in for Mia Manager') })])
  })

  it('no manager on record: an IT step, every IT person but the requester is told', async () => {
    database({ row: { ...request, manager_contact_id: null, manager_user_id: null } })
    await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(find('INSERT INTO request_approvals')[0].params).toEqual([REQ, 1, 'it', null, 'no_manager'])
    expect(notices().map(n => n.user)).toEqual([IT])
  })

  it('an IT step does not tell the requester, under any of their accounts', async () => {
    database({
      row: { ...request, manager_contact_id: null, manager_user_id: null },
      it: [{ id: IT, contact_id: 'c-it' }, { id: 'u-ada-admin', contact_id: 'c-1' }],
    })
    await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(notices().map(n => n.user)).toEqual([IT])
  })

  it('a catalog item set to no approval records chain none', async () => {
    database({ row: { ...request, rr_item_chain: 'none' } })
    const r = await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(r).toMatchObject({ ok: true, status: 'approved' })
    expect(find('SET approval_chain = $2')[0].params).toEqual([REQ, 'none'])
  })

  it('with no approval the request is approved at once and nobody is asked', async () => {
    database({ row: { ...request, rr_service_chain: 'none' } })
    const r = await submitRequest({ actor: actor(REQUESTER, endUser), requesterContactId: 'c-1', catalogItemId: 'ci-1', formResponses: {}, justification: null })
    expect(r).toMatchObject({ ok: true, status: 'approved' })
    expect(find('INSERT INTO request_approvals')).toHaveLength(0)
    expect(find("SET status = 'approved'")).toHaveLength(1)
    expect(notices()).toHaveLength(0)
  })
})

describe('decideRequest', () => {
  it('the manager approves; the owner step starts and only the owner is told', async () => {
    database()
    const r = await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'approve' })
    expect(r).toEqual({ ok: true, decidedAs: 'manager', outcome: 'waiting' })
    const update = find('UPDATE request_approvals')[0]
    expect(update.params).toEqual(['step-1', 'approved', null, 'manager', MANAGER, null])
    expect(find('INSERT INTO request_approvals')[0].params).toEqual([REQ, 2, 'owner', OWNER, 'service_owner'])
    expect(find("SET status = 'approved'")).toHaveLength(0)
    expect(notices()).toEqual([expect.objectContaining({ user: OWNER, type: 'approval_needed' })])
    expect(calls().at(-1)!.sql).toBe('COMMIT')
  })

  it('a stand-in approves: recorded with delegated_from and audited as stand-in', async () => {
    database({ standIn: STAND_IN })
    const r = await decideRequest({ actor: actor(STAND_IN, endUser), requestId: REQ, decision: 'approve' })
    expect(r).toMatchObject({ ok: true, decidedAs: 'stand_in' })
    expect(find('UPDATE request_approvals')[0].params).toEqual(['step-1', 'approved', null, 'stand_in', STAND_IN, MANAGER])
    expect(auditValues()[0]).toContain('service_request_approved_stand_in')
    expect(auditValues()[0]).toContain('approved as stand-in for Mia Manager')
  })

  it('the last step approved: the request is approved and the requester told', async () => {
    database({ approved: [{ step_order: 1, decided_by: MANAGER }], waiting: { ...managerStep, id: 'step-2', step_order: 2, approver_kind: 'owner', approver_id: OWNER, approver_name: 'Olive Owner', route_reason: 'service_owner' } })
    const r = await decideRequest({ actor: actor(OWNER, endUser), requestId: REQ, decision: 'approve' })
    expect(r).toEqual({ ok: true, decidedAs: 'owner', outcome: 'approved' })
    expect(find("SET status = 'approved'")).toHaveLength(1)
    expect(notices()).toEqual([expect.objectContaining({ user: REQUESTER, type: 'request_approved' })])
  })

  it('IT in the manager\'s place needs a reason', async () => {
    database()
    const r = await decideRequest({ actor: actor(IT, helpdesk), requestId: REQ, decision: 'approve' })
    expect(r).toMatchObject({ ok: false, status: 400 })
    expect(calls().map(c => c.sql)).not.toContain('COMMIT')
    expect(find('UPDATE request_approvals')).toHaveLength(0)
  })

  it('IT in the manager\'s place with a reason: recorded and audited as IT in place of', async () => {
    database()
    const r = await decideRequest({ actor: actor(IT, helpdesk), requestId: REQ, decision: 'approve', reason: ' Mia is on leave ' })
    expect(r).toMatchObject({ ok: true, decidedAs: 'it_override', outcome: 'waiting' })
    expect(find('UPDATE request_approvals')[0].params).toEqual(['step-1', 'approved', 'Mia is on leave', 'it_override', IT, null])
    expect(auditValues()[0]).toContain('service_request_approved_it_override')
    expect(auditValues()[0]).toContain('approved by IT in place of Mia Manager')
  })

  it('refuses someone who is not the approver, a stand-in or IT', async () => {
    database()
    expect(await decideRequest({ actor: actor(OTHER, endUser), requestId: REQ, decision: 'approve' }))
      .toMatchObject({ ok: false, status: 403 })
  })

  it('refuses the requester, even when they are IT', async () => {
    database({ waiting: { ...managerStep, approver_kind: 'it', approver_id: null, approver_name: null, route_reason: 'no_manager' } })
    expect(await decideRequest({ actor: actor(REQUESTER, admin), requestId: REQ, decision: 'approve' }))
      .toMatchObject({ ok: false, status: 403, error: 'You cannot approve or reject your own request' })
  })

  it('a rejection needs a reason, ends the chain and tells the requester', async () => {
    database()
    expect(await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'reject' }))
      .toMatchObject({ ok: false, status: 400 })
    database()
    client.query.mockClear()
    expect(await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'reject', reason: 'Not needed' }))
      .toMatchObject({ ok: true, outcome: 'rejected' })
    expect(find('INSERT INTO request_approvals')).toHaveLength(0)
    expect(notices()).toEqual([expect.objectContaining({ user: REQUESTER, type: 'request_rejected' })])
  })

  it('follows the chain recorded at submission, not the service setting now', async () => {
    // Submitted as manager_then_owner; the service has since been set to no approval.
    database({ row: { ...request, sr_approval_chain: 'manager_then_owner', rr_service_chain: 'none', rr_item_chain: 'none' } })
    const r = await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'approve' })
    expect(r).toEqual({ ok: true, decidedAs: 'manager', outcome: 'waiting' })
    expect(find('INSERT INTO request_approvals')[0].params).toEqual([REQ, 2, 'owner', OWNER, 'service_owner'])
  })

  it('IT who decided the manager step and owns the service is not asked again', async () => {
    database({ row: { ...request, sr_approval_chain: 'manager_then_owner', rr_owner_user_id: IT, rr_owner_name: 'Ivy', rr_owner_contact_id: 'c-it' } })
    const r = await decideRequest({ actor: actor(IT, helpdesk), requestId: REQ, decision: 'approve', reason: 'Mia is away' })
    expect(r).toEqual({ ok: true, decidedAs: 'it_override', outcome: 'approved' })
    expect(find('INSERT INTO request_approvals')).toHaveLength(0)
  })

  it('refuses another account of the requester\'s contact, even an administrator account', async () => {
    database({
      row: { ...request, actor_contact_id: 'c-1' },
      waiting: { ...managerStep, approver_kind: 'it', approver_id: null, approver_name: null, route_reason: 'no_manager' },
    })
    expect(await decideRequest({ actor: actor('99999999-9999-4999-8999-999999999999', admin), requestId: REQ, decision: 'approve' }))
      .toMatchObject({ ok: false, status: 403, error: 'You cannot approve or reject your own request' })
    expect(calls().map(c => c.sql)).not.toContain('COMMIT')
  })

  it('a step someone else decided first is not decided twice', async () => {
    database({ stepTaken: true })
    expect(await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'approve' }))
      .toMatchObject({ ok: false, status: 409 })
    expect(find('INSERT INTO request_approvals')).toHaveLength(0)
    expect(calls().map(c => c.sql)).not.toContain('COMMIT')
  })

  it('refuses a request that is not pending', async () => {
    database({ row: { ...request, status: 'approved' } })
    expect(await decideRequest({ actor: actor(MANAGER, endUser), requestId: REQ, decision: 'approve' }))
      .toMatchObject({ ok: false, status: 400, error: 'Request is not pending approval' })
  })
})

describe('cancelRequest', () => {
  it('the requester cancels with a reason: the waiting step is closed and it is audited', async () => {
    database()
    const r = await cancelRequest({ actor: actor(REQUESTER, endUser), requestId: REQ, reason: 'No longer needed' })
    expect(r).toEqual({ ok: true })
    expect(find("SET status = 'cancelled'")[0].params).toEqual([REQ, ORG, REQUESTER, 'No longer needed'])
    expect(find("SET decision = 'cancelled'")).toHaveLength(1)
    expect(auditValues()[0]).toContain('service_request_cancelled')
    // The requester cancelled it themselves: nobody to tell.
    expect(notices()).toHaveLength(0)
  })

  it('needs a reason', async () => {
    database()
    expect(await cancelRequest({ actor: actor(REQUESTER, endUser), requestId: REQ, reason: '  ' }))
      .toMatchObject({ ok: false, status: 400 })
  })

  it('IT cancels; the requester is told', async () => {
    database()
    expect(await cancelRequest({ actor: actor(IT, helpdesk), requestId: REQ, reason: 'Duplicate' })).toEqual({ ok: true })
    expect(notices()).toEqual([expect.objectContaining({ user: REQUESTER, type: 'request_cancelled' })])
  })

  it('refuses anyone else (staff told why; an end user reads not found)', async () => {
    database()
    expect(await cancelRequest({ actor: actor(OTHER, endUser), requestId: REQ, reason: 'x' }))
      .toMatchObject({ ok: false, status: 404 })
    database()
    expect(await cancelRequest({ actor: actor(OTHER, { capabilities: ['reports'], ticketAccess: 'team', adminAccess: false }), requestId: REQ, reason: 'x' }))
      .toMatchObject({ ok: false, status: 403 })
    expect(find("SET status = 'cancelled'")).toHaveLength(0)
  })
})
