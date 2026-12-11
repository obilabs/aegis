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
  chainSteps,
  decideStep,
  decisionSummary,
  effectiveChain,
  fulfilmentAssignee,
  mayCancel,
  nextStep,
  orgApprovalChain,
  ownerRoleOff,
  resolveStep,
  routeReasonText,
  routingFromRow,
  type StepFacts,
} from './request-routing'

const REQUESTER = '11111111-1111-4111-8111-111111111111'
const MANAGER = '22222222-2222-4222-8222-222222222222'
const OWNER = '33333333-3333-4333-8333-333333333333'
const IT_PERSON = '44444444-4444-4444-8444-444444444444'
const STAND_IN = '55555555-5555-4555-8555-555555555555'
const OTHER = '66666666-6666-4666-8666-666666666666'

const endUser: UserPermissions = { capabilities: [], ticketAccess: 'own', adminAccess: false }
const reporter: UserPermissions = { capabilities: ['reports'], ticketAccess: 'team', adminAccess: false }
const helpdesk: UserPermissions = { capabilities: ['triage'], ticketAccess: 'all', adminAccess: false }
const admin: UserPermissions = { capabilities: [], ticketAccess: 'all', adminAccess: true }

function facts(over: Partial<{ manager: Partial<StepFacts['manager']>; owner: Partial<StepFacts['owner']>; requesterUserId: string | null }> = {}): StepFacts {
  return {
    requesterUserId: over.requesterUserId === undefined ? REQUESTER : over.requesterUserId,
    manager: { state: 'ok', userId: MANAGER, name: 'Mia Manager', ...over.manager },
    owner: { userId: OWNER, name: 'Olive Owner', source: 'service', roleOff: false, ...over.owner },
  }
}

const migration = readFileSync(join(__dirname, '..', 'database', 'migrations', '115_approval_chain.sql'), 'utf8')

describe('the stored values match migration 115', () => {
  const listIn = (re: RegExp) => {
    const m = migration.match(re)
    expect(m).not.toBeNull()
    return [...m![1].matchAll(/'([a-z_]+)'/g)].map(x => x[1]).sort()
  }
  it('request handling (who fulfils)', () => {
    expect(listIn(/CHECK \(request_handling IN \(([^)]*)\)\)/)).toEqual([...REQUEST_HANDLING].sort())
  })
  it('approval chains', () => {
    expect(listIn(/CHECK \(approval_chain IS NULL OR approval_chain IN \(([^)]*)\)\)/)).toEqual([...APPROVAL_CHAINS].sort())
  })
  it('the migration resolves waiting requests with the same reasons as the code', () => {
    const written = new Set([...migration.matchAll(/(?:THEN|ELSE) '([a-z_]+)'/g)].map(m => m[1]))
    for (const r of ROUTE_REASONS) expect(written.has(r), r).toBe(true)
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
  it('each chain has its steps in order', () => {
    expect(chainSteps('none')).toEqual([])
    expect(chainSteps('manager')).toEqual(['manager'])
    expect(chainSteps('service_owner')).toEqual(['owner'])
    expect(chainSteps('manager_then_owner')).toEqual(['manager', 'owner'])
    expect(chainSteps('it')).toEqual(['it'])
  })
  it('routingFromRow reads the chain and whether it is the default', () => {
    const r = routingFromRow({ rr_service_chain: null, rr_org_settings: { request_approval_chain: 'manager_then_owner' } })
    expect(r.chain).toBe('manager_then_owner')
    expect(r.chainIsDefault).toBe(true)
    expect(r.handling).toBe('it_fulfils')
    expect(routingFromRow({ rr_service_chain: 'none' }).chainIsDefault).toBe(false)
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
    const second = nextStep('manager_then_owner', { stepOrder: 1, approverUserId: MANAGER, decidedAs: 'manager' }, facts())
    expect(second).toMatchObject({ kind: 'owner', approverUserId: OWNER, stepOrder: 2 })
    expect(nextStep('manager_then_owner', { stepOrder: 2, approverUserId: OWNER, decidedAs: 'owner' }, facts())).toBeNull()
  })
  it('manager and owner the same person: they approve once', () => {
    const same = facts({ owner: { userId: MANAGER, name: 'Mia Manager' } })
    const first = nextStep('manager_then_owner', null, same)
    expect(first).toMatchObject({ kind: 'manager', approverUserId: MANAGER, reason: 'manager_is_owner' })
    expect(nextStep('manager_then_owner', { stepOrder: 1, approverUserId: MANAGER, decidedAs: 'manager' }, same)).toBeNull()
    // Their stand-in approving counts as them.
    expect(nextStep('manager_then_owner', { stepOrder: 1, approverUserId: MANAGER, decidedAs: 'stand_in' }, same)).toBeNull()
  })
  it('IT deciding in the manager\'s place does not count as the manager approving the owner step', () => {
    const same = facts({ owner: { userId: MANAGER } })
    expect(nextStep('manager_then_owner', { stepOrder: 1, approverUserId: MANAGER, decidedAs: 'it_override' }, same))
      .toMatchObject({ kind: 'owner', approverUserId: MANAGER, stepOrder: 2 })
  })
  it('no manager and no owner: two IT steps, each with its reason (never merged silently)', () => {
    const neither = facts({ manager: { state: 'none', userId: null }, owner: { userId: null } })
    expect(nextStep('manager_then_owner', null, neither)).toMatchObject({ kind: 'it', reason: 'no_manager', stepOrder: 1 })
    expect(nextStep('manager_then_owner', { stepOrder: 1, approverUserId: null, decidedAs: 'it' }, neither))
      .toMatchObject({ kind: 'it', reason: 'no_owner', stepOrder: 2 })
  })
  it('the owner requesting their own service: the owner step goes to IT', () => {
    expect(nextStep('service_owner', null, facts({ requesterUserId: OWNER }))).toMatchObject({ kind: 'it', reason: 'self' })
  })
})

describe('deciding a step', () => {
  const managerStep = { kind: 'manager' as const, approverUserId: MANAGER, approverName: 'Mia Manager' }
  const itStep = { kind: 'it' as const, approverUserId: null, approverName: null }

  it('the approver decides their step', () => {
    expect(decideStep(managerStep, { userId: MANAGER, perms: endUser }, REQUESTER)).toEqual({ allowed: true, as: 'manager' })
    expect(decideStep({ ...managerStep, kind: 'owner', approverUserId: OWNER }, { userId: OWNER, perms: endUser }, REQUESTER))
      .toEqual({ allowed: true, as: 'owner' })
  })
  it('a stand-in decides in the approver\'s place', () => {
    expect(decideStep(managerStep, { userId: STAND_IN, perms: endUser, standsIn: true }, REQUESTER)).toEqual({ allowed: true, as: 'stand_in' })
  })
  it('anyone else may not, staff without triage included', () => {
    for (const perms of [endUser, reporter]) {
      const d = decideStep(managerStep, { userId: OTHER, perms }, REQUESTER)
      expect(d.allowed).toBe(false)
      if (!d.allowed) expect(d.error).toContain('Mia Manager')
    }
  })
  it('IT (admin or triage) may decide in the approver\'s place, as an override', () => {
    expect(decideStep(managerStep, { userId: IT_PERSON, perms: helpdesk }, REQUESTER)).toEqual({ allowed: true, as: 'it_override' })
    expect(decideStep(managerStep, { userId: IT_PERSON, perms: admin }, REQUESTER)).toEqual({ allowed: true, as: 'it_override' })
  })
  it('an IT step is decided by IT', () => {
    expect(decideStep(itStep, { userId: IT_PERSON, perms: helpdesk }, REQUESTER)).toEqual({ allowed: true, as: 'it' })
    expect(decideStep(itStep, { userId: MANAGER, perms: endUser }, REQUESTER).allowed).toBe(false)
  })
  it('nobody decides their own request: not the requester, not IT on their own, not as a stand-in', () => {
    expect(decideStep(itStep, { userId: IT_PERSON, perms: admin }, IT_PERSON)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    expect(decideStep(managerStep, { userId: IT_PERSON, perms: helpdesk }, IT_PERSON)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    expect(decideStep(managerStep, { userId: STAND_IN, perms: endUser, standsIn: true }, STAND_IN)).toEqual({ allowed: false, error: OWN_REQUEST_ERROR })
    // Another IT person or an admin decides it.
    expect(decideStep(itStep, { userId: OTHER, perms: admin }, IT_PERSON)).toEqual({ allowed: true, as: 'it' })
  })
  it('the audit wording names the stand-in and the override', () => {
    expect(decisionSummary('approve', 'stand_in', 'Mia Manager')).toBe('approved as stand-in for Mia Manager')
    expect(decisionSummary('approve', 'it_override', 'Olive Owner')).toBe('approved by IT in place of Olive Owner')
    expect(decisionSummary('reject', 'manager', 'Mia Manager')).toBe('rejected by the manager')
  })
})

describe('cancelling', () => {
  const base = { requesterUserId: REQUESTER, managerUserId: MANAGER, ownerUserId: OWNER, approverUserIds: [STAND_IN, null] }
  it('the requester, their manager, an approver past or present, the owner and IT may', () => {
    expect(mayCancel({ ...base, userId: REQUESTER, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: MANAGER, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: OWNER, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: STAND_IN, perms: endUser })).toBe(true)
    expect(mayCancel({ ...base, userId: IT_PERSON, perms: helpdesk })).toBe(true)
    expect(mayCancel({ ...base, userId: IT_PERSON, perms: admin })).toBe(true)
  })
  it('nobody else may, staff without triage included', () => {
    expect(mayCancel({ ...base, userId: OTHER, perms: endUser })).toBe(false)
    expect(mayCancel({ ...base, userId: OTHER, perms: reporter })).toBe(false)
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
    expect(ROUTING_JOIN).toContain('LEFT JOIN organizations rr_org ON rr_org.id = ci.organization_id')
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
