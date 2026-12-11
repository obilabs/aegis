import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { UserPermissions } from './permissions'
import {
  REQUEST_HANDLING,
  ROUTING_JOIN,
  approverOf,
  decide,
  fulfilmentAssignee,
  routingFromRow,
  type Routing,
} from './request-routing'

const OWNER = '22222222-2222-4222-8222-222222222222'
const OTHER = '33333333-3333-4333-8333-333333333333'

const endUser: UserPermissions = { capabilities: [], ticketAccess: 'own', adminAccess: false }
const manager: UserPermissions = { capabilities: ['reports'], ticketAccess: 'team', adminAccess: false }
const helpdesk: UserPermissions = { capabilities: ['triage'], ticketAccess: 'all', adminAccess: false }
const admin: UserPermissions = { capabilities: [], ticketAccess: 'all', adminAccess: true }

function routing(handling: Routing['handling'], owner: string | null = OWNER): Routing {
  return { handling, applicationId: null, applicationName: 'Slack', serviceId: null, serviceName: 'Slack', ownerUserId: owner, ownerName: owner ? 'Olive Owner' : null, ownerSource: owner ? 'service' : null }
}

describe('request handling', () => {
  it('matches the CHECK on services in migration 111', () => {
    const sql = readFileSync(join(__dirname, '..', 'database', 'migrations', '111_services_model.sql'), 'utf8')
    const check = sql.match(/CHECK \(request_handling IN \(([^)]*)\)\)/)
    expect(check).not.toBeNull()
    expect([...check![1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort()).toEqual([...REQUEST_HANDLING].sort())
  })

  it('defaults to owner_approves when the row has no application or service', () => {
    expect(routingFromRow({ rr_handling: null }).handling).toBe('owner_approves')
  })
})

describe('owner_approves (default)', () => {
  const r = routing('owner_approves')
  it('the owner approves', () => {
    expect(approverOf(r)).toEqual({ kind: 'owner', userId: OWNER, name: 'Olive Owner' })
    expect(decide(r, { userId: OWNER, perms: endUser })).toEqual({ allowed: true, as: 'owner' })
  })
  it('the fulfilment ticket goes to the IT queue', () => {
    expect(fulfilmentAssignee(r)).toBeNull()
  })
  it('an administrator may decide in the owner\'s place, as an override', () => {
    expect(decide(r, { userId: OTHER, perms: admin })).toEqual({ allowed: true, as: 'admin_override' })
  })
  it('triage, managers and others may not', () => {
    for (const perms of [helpdesk, manager, endUser]) {
      expect(decide(r, { userId: OTHER, perms }).allowed).toBe(false)
    }
  })
  it('with no owner, IT decides', () => {
    const none = routing('owner_approves', null)
    expect(approverOf(none)).toEqual({ kind: 'it' })
    expect(decide(none, { userId: OTHER, perms: helpdesk })).toEqual({ allowed: true, as: 'it' })
    expect(decide(none, { userId: OTHER, perms: admin })).toEqual({ allowed: true, as: 'it' })
    expect(decide(none, { userId: OTHER, perms: manager }).allowed).toBe(false)
  })
})

describe('it_only', () => {
  const r = routing('it_only')
  it('IT approves and fulfils; the owner is not involved', () => {
    expect(approverOf(r)).toEqual({ kind: 'it' })
    expect(fulfilmentAssignee(r)).toBeNull()
    expect(decide(r, { userId: OWNER, perms: endUser }).allowed).toBe(false)
    expect(decide(r, { userId: OTHER, perms: helpdesk })).toEqual({ allowed: true, as: 'it' })
    expect(decide(r, { userId: OTHER, perms: admin })).toEqual({ allowed: true, as: 'it' })
  })
})

describe('owner_handles', () => {
  const r = routing('owner_handles')
  it('the owner approves and the ticket is assigned to them', () => {
    expect(decide(r, { userId: OWNER, perms: endUser })).toEqual({ allowed: true, as: 'owner' })
    expect(fulfilmentAssignee(r)).toBe(OWNER)
  })
  it('with no owner, IT approves and the ticket stays in the IT queue', () => {
    const none = routing('owner_handles', null)
    expect(approverOf(none)).toEqual({ kind: 'it' })
    expect(fulfilmentAssignee(none)).toBeNull()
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

  it('ignores a service owner while that role is off, so IT approves', () => {
    expect(serviceBranch).toContain("il.role = 'service_owner'")
    expect(serviceBranch).toContain("rr_org.settings -> 'people_roles_tracked') @> to_jsonb(('service_owner')::text)")
    // No owner found is the existing path: IT decides, the ticket goes to the IT queue.
    const none = routingFromRow({ rr_handling: 'owner_approves', rr_owner_user_id: null })
    expect(approverOf(none)).toEqual({ kind: 'it' })
    expect(fulfilmentAssignee({ ...none, handling: 'owner_handles' })).toBeNull()
  })

  it('keeps every role on when the setting was never saved', () => {
    expect(ROUTING_JOIN).toContain("jsonb_typeof(rr_org.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array'")
  })
})
