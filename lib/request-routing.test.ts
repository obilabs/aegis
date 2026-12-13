import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { UserPermissions } from './permissions'
import {
  APPROVAL_CHAINS,
  DEFAULT_APPROVAL_CHAIN,
  OWN_REQUEST_ERROR,
  REQUEST_HANDLING,
  ROUTE_REASONS,
  ROUTING_JOIN,
  STAND_IN_ACTIVE,
  STEP_KIND_LABELS,
  chainSteps,
  decideStep,
  decisionSummary,
  effectiveChain,
  ITEM_CHAIN_SQL,
  fulfilmentAssignee,
  mayCancel,
  nextStep,
  orgApprovalChain,
  ownerRoleOff,
  resolveStep,
  routeReasonText,
  routingFromRow,
  samePerson,
  type StepFacts,
} from './request-routing'

const REQUESTER = '11111111-1111-4111-8111-111111111111'
const MANAGER = '22222222-2222-4222-8222-222222222222'
const OWNER = '33333333-3333-4333-8333-333333333333'
const IT_PERSON = '44444444-4444-4444-8444-444444444444'
const STAND_IN = '55555555-5555-4555-8555-555555555555'
const OTHER = '66666666-6666-4666-8666-666666666666'
/** A second user account of the requester's contact. */
const REQUESTER_2 = '77777777-7777-4777-8777-777777777777'
// Contacts
const C_REQ = 'c0000000-0000-4000-8000-000000000001'
const C_MGR = 'c0000000-0000-4000-8000-000000000002'
const C_OWN = 'c0000000-0000-4000-8000-000000000003'
const C_IT = 'c0000000-0000-4000-8000-000000000004'
const C_SI = 'c0000000-0000-4000-8000-000000000005'
const C_OTHER = 'c0000000-0000-4000-8000-000000000006'
const requester = { userId: REQUESTER, contactId: C_REQ }
const u = (userId: string, contactId: string | null, perms: UserPermissions, standsIn?: boolean) => ({ userId, contactId, perms, standsIn })

const endUser: UserPermissions = { permissions: [], ticketAccess: 'own', adminAccess: false }
const reporter: UserPermissions = { permissions: ['reports:read'], ticketAccess: 'team', adminAccess: false }
const helpdesk: UserPermissions = { permissions: ['tickets:write'], ticketAccess: 'all', adminAccess: false }
const admin: UserPermissions = { permissions: ['admin:full'], ticketAccess: 'all', adminAccess: true }

function facts(over: Partial<{
  manager: Partial<StepFacts['manager']>
  owner: Partial<StepFacts['owner']>
  requesterUserId: string | null
  requesterContactId: string | null
}> = {}): StepFacts {
  return {
    requesterUserId: over.requesterUserId === undefined ? REQUESTER : over.requesterUserId,
    requesterContactId: over.requesterContactId === undefined ? C_REQ : over.requesterContactId,
    manager: { state: 'ok', userId: MANAGER, name: 'Mia Manager', contactId: C_MGR, ...over.manager },
    owner: { userId: OWNER, name: 'Olive Owner', source: 'service', roleOff: false, contactId: C_OWN, ...over.owner },
  }
}
const did = (stepOrder: number, ...decidedBy: (string | null)[]) => ({ stepOrder, decidedBy })

const schema = readFileSync(join(__dirname, '..', 'database', 'init.sql'), 'utf8')

describe('the stored values match the schema (database/init.sql)', () => {
  /** The values a named CHECK constraint allows. */
  const allowedBy = (constraint: string) => {
    const line = schema.split('\n').find(l => l.includes(`CONSTRAINT ${constraint} CHECK`))
    expect(line, constraint).toBeDefined()
    return [...new Set([...line!.matchAll(/\('([a-z_]+)'::character varying\)/g)].map(x => x[1]))].sort()
  }
  it('request handling (who fulfils)', () => {
    expect(allowedBy('services_request_handling_check')).toEqual([...REQUEST_HANDLING].sort())
  })
  it('approval chains, on the service, the catalog item and the request', () => {
    for (const c of ['services_approval_chain_check', 'catalog_items_approval_chain_check', 'service_requests_approval_chain_check']) {
      expect(allowedBy(c), c).toEqual([...APPROVAL_CHAINS].sort())
    }
  })
  it('step kinds', () => {
    expect(allowedBy('request_approvals_approver_kind_check')).toEqual(Object.keys(STEP_KIND_LABELS).sort())
  })
  it('every stored route reason has its own sentence on the request page', () => {
    const fallback = routeReasonText('not-a-reason', null)
    for (const r of ROUTE_REASONS) expect(routeReasonText(r, null), r).not.toBe(fallback)
  })
})

describe('who approves: the service, else the organization default', () => {
  it('defaults to the service owner, as before migration 115', () => {
    expect(DEFAULT_APPROVAL_CHAIN).toBe('service_owner')
    expect(orgApprovalChain(null)).toBe('service_owner')
    expect(orgApprovalChain({})).toBe('service_owner')
    expect(orgApprovalChain({ request_approval_chain: 'nonsense' })).toBe('service_owner')
    expect(orgApprovalChain({ request_approval_chain: 'manager' })).toBe('manager')
  })
  it('a service setting wins; NULL uses the organization default', () => {
    expect(effectiveChain('it', { request_approval_chain: 'manager' })).toBe('it')
    expect(effectiveChain(null, { request_approval_chain: 'manager' })).toBe('manager')
    expect(effectiveChain(null, {})).toBe('service_owner')
  })
  it('a catalog item\'s own chain wins over its service and the organization; NULL uses them', () => {
    expect(effectiveChain('it', { request_approval_chain: 'manager' }, 'none')).toBe('none')
    expect(effectiveChain('it', {}, 'manager')).toBe('manager')
    expect(effectiveChain('it', {}, null)).toBe('it')
    // No application, so no service: the organization default.
    expect(effectiveChain(null, { request_approval_chain: 'manager' }, null)).toBe('manager')
  })
  it('ITEM_CHAIN_SQL follows the same order and lists the same values', () => {
    const i = ITEM_CHAIN_SQL.indexOf('ci.approval_chain'), s = ITEM_CHAIN_SQL.indexOf('ic_svc.approval_chain'), o = ITEM_CHAIN_SQL.indexOf('request_approval_chain')
    expect(i).toBeGreaterThan(-1)
    expect(i).toBeLessThan(s)
    expect(s).toBeLessThan(o)
    for (const c of APPROVAL_CHAINS) expect(ITEM_CHAIN_SQL).toContain(`'${c}'`)
  })
  it('each chain has its steps in order', () => {
    expect(chainSteps('none')).toEqual([])
    expect(chainSteps('manager')).toEqual(['manager'])
    expect(chainSteps('service_owner')).toEqual(['owner'])
    expect(chainSteps('manager_then_owner')).toEqual(['manager', 'owner'])
    expect(chainSteps('it')).toEqual(['it'])
  })
  it('routingFromRow reads the chain and where it comes from', () => {
    const r = routingFromRow({ rr_service_chain: null, rr_org_settings: { request_approval_chain: 'manager_then_owner' } })
    expect(r.chain).toBe('manager_then_owner')
    expect(r.chainSource).toBe('organization')
    expect(r.handling).toBe('it_fulfils')
    expect(routingFromRow({ rr_service_chain: 'none' }).chainSource).toBe('service')
    expect(routingFromRow({ rr_service_chain: 'it', rr_item_chain: 'none' })).toMatchObject({ chain: 'none', chainSource: 'catalog_item' })
  })
})

describe('resolving a step', () => {
  it('the manager approves a manager step', () => {
    expect(resolveStep('manager', facts())).toEqual({ kind: 'manager', approverUserId: MANAGER, approverName: 'Mia Manager', reason: 'manager' })
  })
  it('no manager on record: IT, and the reason says so', () => {
    const r = resolveStep('manager', facts({ manager: { state: 'none', userId: null, name: null } }))
    expect(r).toMatchObject({ kind: 'it', approverUserId: null, reason: 'no_manager' })
    expect(routeReasonText(r.reason, null)).toBe('No manager on record, so IT approves.')
  })
  it('a manager without an active account: IT, never skipped', () => {
    expect(resolveStep('manager', facts({ manager: { state: 'left', userId: null } }))).toMatchObject({ kind: 'it', reason: 'manager_left' })
  })
  it('the owner approves an owner step, naming where the owner came from', () => {
    expect(resolveStep('owner', facts())).toMatchObject({ kind: 'owner', approverUserId: OWNER, reason: 'service_owner' })
    expect(resolveStep('owner', facts({ owner: { source: 'catalog_item' } }))).toMatchObject({ reason: 'catalog_item_owner' })
  })
  it('no owner: IT; the owner role turned off: IT, with that reason', () => {
    expect(resolveStep('owner', facts({ owner: { userId: null } }))).toMatchObject({ kind: 'it', reason: 'no_owner' })
    const off = resolveStep('owner', facts({ owner: { userId: null, roleOff: true } }))
    expect(off).toMatchObject({ kind: 'it', reason: 'owner_role_off' })
    expect(routeReasonText(off.reason, null)).toContain('turned off in Settings > People roles')
  })
  it('the requester is their contact: an approver who is another account of it is the requester', () => {
    expect(samePerson({ userId: REQUESTER_2, contactId: C_REQ }, requester)).toBe(true)
    expect(samePerson({ userId: OTHER, contactId: C_OTHER }, requester)).toBe(false)
    expect(samePerson({ userId: null, contactId: null }, { userId: null, contactId: null })).toBe(false)
    expect(resolveStep('owner', facts({ owner: { userId: REQUESTER_2, contactId: C_REQ } }))).toMatchObject({ kind: 'it', reason: 'self' })
    expect(resolveStep('manager', facts({ manager: { userId: REQUESTER_2, contactId: C_REQ } }))).toMatchObject({ kind: 'it', reason: 'self' })
    // A manager record pointing at the requester's own contact, with no account: still self, not "left".
    expect(resolveStep('manager', facts({ manager: { state: 'left', userId: null, contactId: C_REQ } }))).toMatchObject({ kind: 'it', reason: 'self' })
  })
  it('no self-approval: a step whose approver is the requester goes to IT', () => {
    expect(resolveStep('owner', facts({ owner: { userId: REQUESTER } }))).toMatchObject({ kind: 'it', reason: 'self' })
    expect(resolveStep('manager', facts({ manager: { userId: REQUESTER } }))).toMatchObject({ kind: 'it', reason: 'self' })
  })
  it('an IT chain goes to IT', () => {
    expect(resolveStep('it', facts())).toMatchObject({ kind: 'it', reason: 'it_setting' })
  })
  it('ownerRoleOff reads Settings > People roles', () => {
    expect(ownerRoleOff({})).toBe(false)
    expect(ownerRoleOff({ people_roles_tracked: ['service_owner'] })).toBe(false)
    expect(ownerRoleOff({ people_roles_tracked: ['sme'] })).toBe(true)
  })
})

describe('the steps of a chain', () => {
  it('none: no step, the request is approved at once', () => {
    expect(nextStep('none', null, facts())).toBeNull()
  })
  it('manager_then_owner: the owner is asked only after the manager approves', () => {
    const first = nextStep('manager_then_owner', null, facts())
    expect(first).toMatchObject({ kind: 'manager', approverUserId: MANAGER, stepOrder: 1 })
    const second = nextStep('manager_then_owner', did(1, MANAGER), facts())
    expect(second).toMatchObject({ kind: 'owner', approverUserId: OWNER, stepOrder: 2 })
    expect(nextStep('manager_then_owner', did(2, MANAGER, OWNER), facts())).toBeNull()
  })
  it('manager and owner the same person: they approve once', () => {
    const same = facts({ owner: { userId: MANAGER, name: 'Mia Manager', contactId: C_MGR } })
    const first = nextStep('manager_then_owner', null, same)
    expect(first).toMatchObject({ kind: 'manager', approverUserId: MANAGER, reason: 'manager_is_owner' })
    expect(nextStep('manager_then_owner', did(1, MANAGER), same)).toBeNull()
  })
  it('who decided counts, not whose step it was: a stand-in or IT approving for the manager does not approve the owner step for them', () => {
    const same = facts({ owner: { userId: MANAGER, contactId: C_MGR } })
    expect(nextStep('manager_then_owner', did(1, STAND_IN), same)).toMatchObject({ kind: 'owner', approverUserId: MANAGER, stepOrder: 2 })
    expect(nextStep('manager_then_owner', did(1, IT_PERSON), same)).toMatchObject({ kind: 'owner', approverUserId: MANAGER, stepOrder: 2 })
  })
  it('the same human is not asked twice: IT or a stand-in who decided the manager step and is the owner', () => {
    expect(nextStep('manager_then_owner', did(1, IT_PERSON), facts({ owner: { userId: IT_PERSON, contactId: C_IT } }))).toBeNull()
    expect(nextStep('manager_then_owner', did(1, STAND_IN), facts({ owner: { userId: STAND_IN, contactId: C_SI } }))).toBeNull()
  })
  it('no manager and no owner: two IT steps, each with its reason (never merged silently)', () => {
    const neither = facts({ manager: { state: 'none', userId: null, contactId: null }, owner: { userId: null, contactId: null } })
    expect(nextStep('manager_then_owner', null, neither)).toMatchObject({ kind: 'it', reason: 'no_manager', stepOrder: 1 })
    expect(nextStep('manager_then_owner', did(1, IT_PERSON), neither))
      .toMatchObject({ kind: 'it', reason: 'no_owner', stepOrder: 2 })
  })
  it('the owner requesting their own service: the owner step goes to IT', () => {
    expect(nextStep('service_owner', null, facts({ requesterUserId: OWNER, requesterContactId: C_OWN }))).toMatchObject({ kind: 'it', reason: 'self' })
  })
})

describe('deciding a step', () => {
  const managerStep = { kind: 'manager' as const, approverUserId: MANAGER, approverName: 'Mia Manager' }
  const itStep = { kind: 'it' as const, approverUserId: null, approverName: null }

  it('the approver decides their step', () => {
    expect(decideStep(managerStep, u(MANAGER, C_MGR, endUser), requester)).toEqual({ allowed: true, as: 'manager' })
    expect(decideStep({ ...managerStep, kind: 'owner', approverUserId: OWNER }, u(OWNER, C_OWN, endUser), requester))
      .toEqual({ allowed: true, as: 'owner' })
  })
  it('a stand-in decides in the approver\'s place', () => {
    expect(decideStep(managerStep, u(STAND_IN, C_SI, endUser, true), requester)).toEqual({ allowed: true, as: 'stand_in' })
  })
  it('anyone else may not, staff without triage included', () => {
    for (const perms of [endUser, reporter]) {
      const d = decideStep(managerStep, u(OTHER, C_OTHER, perms), requester)
      expect(d.allowed).toBe(false)
      if (!d.allowed) expect(d.error).toContain('Mia Manager')
    }
  })
  it('IT (admin or triage) may decide in the approver\'s place, as an override', () => {
    expect(decideStep(managerStep, u(IT_PERSON, C_IT, helpdesk), requester)).toEqual({ allowed: true, as: 'it_override' })
    expect(decideStep(managerStep, u(IT_PERSON, C_IT, admin), requester)).toEqual({ allowed: true, as: 'it_override' })
  })
  it('an IT step is decided by IT', () => {
    expect(decideStep(itStep, u(IT_PERSON, C_IT, helpdesk), requester)).toEqual({ allowed: true, as: 'it' })
    expect(decideStep(itStep, u(MANAGER, C_MGR, endUser), requester).allowed).toBe(false)
  })
  it('nobody decides their own request: not the requester, not IT on their own, not as a stand-in', () => {
    const itAsker = { userId: IT_PERSON, contactId: C_IT }
    expect(decideStep(itStep, u(IT_PERSON, C_IT, admin), itAsker)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    expect(decideStep(managerStep, u(IT_PERSON, C_IT, helpdesk), itAsker)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    expect(decideStep(managerStep, u(STAND_IN, C_SI, endUser, true), { userId: STAND_IN, contactId: C_SI })).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    // Another IT person or an admin decides it.
    expect(decideStep(itStep, u(OTHER, C_OTHER, admin), itAsker)).toEqual({ allowed: true, as: 'it' })
  })
  it('any account of the requester\'s contact is the requester, even an admin account that is not the first', () => {
    expect(decideStep(itStep, u(REQUESTER_2, C_REQ, admin), requester)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    expect(decideStep(managerStep, u(REQUESTER_2, C_REQ, helpdesk), requester)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
  })
  it('the audit wording names the stand-in and the override', () => {
    expect(decisionSummary('approve', 'stand_in', 'Mia Manager')).toBe('approved as stand-in for Mia Manager')
    expect(decisionSummary('approve', 'it_override', 'Olive Owner')).toBe('approved by IT in place of Olive Owner')
    expect(decisionSummary('reject', 'manager', 'Mia Manager')).toBe('rejected by the manager')
  })
})

describe('cancelling', () => {
  const base = {
    requesterUserId: REQUESTER, requesterContactId: C_REQ, managerUserId: MANAGER, ownerUserId: OWNER,
    approverUserIds: [STAND_IN, null],
  }
  it('the requester (any account of their contact), their manager, an approver past or present, the owner and IT may', () => {
    expect(mayCancel({ ...base, userId: REQUESTER, contactId: C_REQ, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: REQUESTER_2, contactId: C_REQ, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: MANAGER, contactId: C_MGR, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: OWNER, contactId: C_OWN, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: STAND_IN, contactId: C_SI, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: IT_PERSON, contactId: C_IT, perms: helpdesk })).toBe(true)
    expect(mayCancel({ ...base, userId: IT_PERSON, contactId: C_IT, perms: admin })).toBe(true)
  })
  it('nobody else may, staff without triage included', () => {
    expect(mayCancel({ ...base, userId: OTHER, contactId: C_OTHER, perms: endUser })).toBe(false)
    expect(mayCancel({ ...base, userId: OTHER, contactId: C_OTHER, perms: reporter })).toBe(false)
  })
})

describe('who fulfils', () => {
  it('IT by default; the owner when the service says so and there is one', () => {
    const r = routingFromRow({ rr_owner_user_id: OWNER })
    expect(fulfilmentAssignee(r)).toBeNull()
    expect(fulfilmentAssignee({ ...r, handling: 'owner_fulfils' })).toBe(OWNER)
    expect(fulfilmentAssignee({ ...r, handling: 'owner_fulfils', ownerUserId: null })).toBeNull()
  })
})

describe('stand-ins come from Settings > Delegation', () => {
  it('only an active transfer of approvals, between its start and end', () => {
    expect(STAND_IN_ACTIVE).toContain('dt.is_active = true')
    expect(STAND_IN_ACTIVE).toContain('dt.starts_at <= now() AND dt.ends_at > now()')
    expect(STAND_IN_ACTIVE).toContain("dt.delegation_type IN ('approvals', 'all')")
    expect(STAND_IN_ACTIVE).toContain("'approve_for' = ANY(dt.actions)")
  })
})

describe('people roles turned off in Settings > People roles', () => {
  // The owner subqueries, split at UNION ALL: the catalog item owner first, then the service owner.
  const [catalogBranch, serviceBranch] = ROUTING_JOIN.split('UNION ALL')

  it('reads the setting from the organization, in the join every reader uses', () => {
    expect(ROUTING_JOIN).toContain('LEFT JOIN aegis_organization_details rr_org ON rr_org.organization_id = ci.organization_id')
  })
  it('finds the owner on the core tables: a current person with an active account', () => {
    expect(ROUTING_JOIN).toContain('JOIN people c ON c.id = o.contact_id AND c.deleted_at IS NULL')
    expect(ROUTING_JOIN).toContain("JOIN accounts u ON u.person_id = c.id")
    expect(ROUTING_JOIN).toContain("u.status = 'active'")
    expect(ITEM_CHAIN_SQL).toContain('LEFT JOIN aegis_organization_details ic_org ON ic_org.organization_id = ic_o.id')
  })
  it('ignores a catalog item owner while that role is off', () => {
    expect(catalogBranch).toContain("il.role = 'catalog_item_owner'")
    expect(catalogBranch).toContain("rr_org.settings -> 'people_roles_tracked') @> to_jsonb(('catalog_item_owner')::text)")
    expect(catalogBranch).not.toContain("to_jsonb(('service_owner')::text)")
  })
  it('ignores a service owner while that role is off, so IT approves the owner step', () => {
    expect(serviceBranch).toContain("il.role = 'service_owner'")
    expect(serviceBranch).toContain("rr_org.settings -> 'people_roles_tracked') @> to_jsonb(('service_owner')::text)")
  })
  it('keeps every role on when the setting was never saved', () => {
    expect(ROUTING_JOIN).toContain("jsonb_typeof(rr_org.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array'")
  })
})
