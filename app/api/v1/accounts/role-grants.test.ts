/**
 * Principle 1: admin is bootstrapped once, then only granted by an admin.
 *
 * Exercises the real route handlers (POST /api/v1/accounts/invitations,
 * POST /api/v1/accounts/{id}/roles, DELETE /api/v1/accounts/{id}/roles/{role_id},
 * POST /api/v1/accounts/{id}/suspend) against an in-memory stand-in for the
 * database. Changing someone's role is a grant of the new role then a removal
 * of the old one, as the Users page does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const TECH_ROLE = '10000000-0000-4000-8000-000000000002'
const USER_MGR_ROLE = '10000000-0000-4000-8000-000000000003'
const OWNER_ROLE = '10000000-0000-4000-8000-000000000004'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const MANAGER = '20000000-0000-4000-8000-000000000002' // accounts:write, not admin
const TECH = '20000000-0000-4000-8000-000000000003'
const ADMIN2 = '20000000-0000-4000-8000-000000000004'
const OWNER = '20000000-0000-4000-8000-000000000005'
const OWNER2 = '20000000-0000-4000-8000-000000000006'
const OTHER = '20000000-0000-4000-8000-000000000009'

type Role = { admin: boolean; caps: string[]; owner?: boolean }
type Account = { email: string; roles: Set<string>; status: string }

const db = {
  roles: new Map<string, Role>(),
  accounts: new Map<string, Account>(),
  created: [] as unknown[][],
}
const audit: Array<{ action: string }> = []
let actor = ADMIN

function account(email: string, roles: string[], status = 'active'): Account {
  return { email, roles: new Set(roles), status }
}

function reset() {
  db.roles = new Map([
    [ADMIN_ROLE, { admin: true, caps: ['accounts:write'] }],
    [TECH_ROLE, { admin: false, caps: [] }],
    [USER_MGR_ROLE, { admin: false, caps: ['accounts:write'] }],
    [OWNER_ROLE, { admin: true, caps: [], owner: true }],
  ])
  db.accounts = new Map([
    [ADMIN, account('admin@example.com', [ADMIN_ROLE])],
    [MANAGER, account('mgr@example.com', [USER_MGR_ROLE])],
    [TECH, account('tech@example.com', [TECH_ROLE])],
  ])
  db.created = []
  audit.length = 0
}

const rolesOf = (id: string) => [...(db.accounts.get(id)?.roles ?? [])].map(r => db.roles.get(r)!).filter(Boolean)
const isAdminAcc = (id: string) => rolesOf(id).some(r => r.admin)
const isOwnerAcc = (id: string) => rolesOf(id).some(r => r.owner)
const can = (id: string, perm: string) => rolesOf(id).some(r => r.admin || r.caps.includes(perm))

let pendingCreates: unknown[][] = []
let pendingRoles: Array<[string, string[]]> = []

/**
 * In-memory stand-in for the database, including core's grant rules on
 * account_roles: only an active owner/admin grants a role, never to
 * themselves (the database raises, as core does).
 */
async function fakeQuery(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s === 'BEGIN') { pendingCreates = []; pendingRoles = []; return { rows: [] } }
  if (s === 'COMMIT') {
    db.created.push(...pendingCreates)
    for (const [id, roles] of pendingRoles) { const a = db.accounts.get(id); if (a) a.roles = new Set(roles) }
    return { rows: [] }
  }
  if (s === 'ROLLBACK') { pendingCreates = []; pendingRoles = []; return { rows: [] } }
  if (/^SELECT ac.status FROM accounts ac WHERE ac.id = \$1 AND ac.organization_id = \$2 AND ac.status <> 'deleted'/.test(s)) {
    const a = db.accounts.get(params[0] as string)
    return { rows: a && a.status !== 'deleted' ? [{ status: a.status }] : [] }
  }
  if (/^SELECT role_id FROM account_roles WHERE account_id = \$1$/.test(s)) {
    return { rows: [...(db.accounts.get(params[0] as string)?.roles ?? [])].map(role_id => ({ role_id })) }
  }
  if (/FROM roles r WHERE r.id = \$1 AND r.organization_id = \$2/.test(s)) {
    const r = db.roles.get(params[0] as string)
    return { rows: r ? [{ is_admin: r.admin }] : [] }
  }
  if (/AS is_admin(, ac.status)? FROM accounts ac WHERE ac.id = \$1/.test(s)) {
    const a = db.accounts.get(params[0] as string)
    return { rows: a ? [{ is_admin: isAdminAcc(params[0] as string), status: a.status }] : [] }
  }
  if (/^SELECT core_account_is_admin\(ac.id, ac.organization_id\) AS ok/.test(s)) {
    return { rows: [{ ok: isAdminAcc(params[0] as string) }] }
  }
  if (/COUNT\(\*\)::int AS n/.test(s)) {
    const n = [...db.accounts.entries()].filter(([id, a]) => a.status === 'active' && isAdminAcc(id)).length
    return { rows: [{ n }] }
  }
  // lib/account-guard.ts facts.
  if (/AS actor_is_owner/.test(s)) {
    const [actorId, target] = params as [string, string]
    const otherActiveOwner = [...db.accounts.entries()].some(([id, a]) => id !== target && isOwnerAcc(id) && a.status === 'active')
    return {
      rows: [{
        actor_is_owner: isOwnerAcc(actorId),
        actor_is_admin: isAdminAcc(actorId),
        target_holds_owner: isOwnerAcc(target),
        target_is_admin: isAdminAcc(target),
        last_owner: !otherActiveOwner,
      }],
    }
  }
  // lib/role-store.ts setAccountRoles: removing the owner role needs an owner.
  if (/^SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id WHERE ar.account_id = \$1 AND r.is_built_in AND r.name = 'owner'/.test(s)) {
    const [acc, roles, grantedBy] = params as [string, string[], string]
    const removes = isOwnerAcc(acc) && !roles.includes(OWNER_ROLE) && !isOwnerAcc(grantedBy)
    return { rows: removes ? [{ '?column?': 1 }] : [], rowCount: removes ? 1 : 0 }
  }
  if (/^INSERT INTO account_roles/.test(s)) {
    const [acc, roles, grantedBy] = params as [string, string[], string]
    const held = db.accounts.get(acc)?.roles ?? new Set()
    const added = roles.filter(r => !held.has(r))
    if (added.length > 0) {
      if (grantedBy === acc) throw Object.assign(new Error('self grant'), { code: '23514', constraint: 'account_roles_not_self_granted' })
      // Core raises insufficient_privilege (42501), as account_roles_check_grant does.
      if (!isAdminAcc(grantedBy)) throw Object.assign(new Error('only an active owner or admin grants roles'), { code: '42501' })
    }
    pendingRoles.push([acc, roles])
    return { rowCount: added.length, rows: [] }
  }
  if (/^DELETE FROM account_roles/.test(s)) {
    pendingRoles.push([params[0] as string, params[1] as string[]])
    return { rows: [] }
  }
  if (/^UPDATE accounts SET status = 'suspended'/.test(s)) {
    db.accounts.get(params[0] as string)!.status = 'suspended'
    return { rows: [] }
  }
  if (/^UPDATE accounts SET status = 'active'/.test(s)) {
    db.accounts.get(params[0] as string)!.status = 'active'
    return { rows: [] }
  }
  if (/^SELECT email FROM accounts WHERE id = \$1/.test(s)) {
    return { rows: [{ email: db.accounts.get(params[0] as string)?.email }] }
  }
  if (/^SELECT ar.account_id, ar.role_id/.test(s)) {
    return { rows: [{ account_id: params[0], role_id: params[1], role_name: 'r', granted_by: actor, granted_at: new Date() }] }
  }
  if (/^SELECT ac.id, ac.person_id/.test(s)) {
    const a = db.accounts.get(params[0] as string)
    return { rows: [{ id: params[0], person_id: 'person-1', email: a?.email ?? 'new@example.com', status: a?.status ?? 'invited' }] }
  }
  if (/SELECT id FROM accounts WHERE lower\(email\)/.test(s)) return { rows: [] }
  if (/^SELECT person_id FROM accounts WHERE id = \$1/.test(s)) return { rows: [{ person_id: 'person-1' }] }
  if (/INSERT INTO people/.test(s)) return { rows: [{ id: 'person-1' }] }
  if (/INSERT INTO accounts/.test(s)) {
    pendingCreates.push(params)
    return { rows: [{ id: 'new-account' }] }
  }
  return { rows: [] }
}

vi.mock('@/lib/db', () => ({
  pool: {
    query: (sql: string, params?: unknown[]) => fakeQuery(sql, params),
    connect: async () => ({ query: (sql: string, params?: unknown[]) => fakeQuery(sql, params), release: () => {} }),
  },
  query: vi.fn(),
  queryOne: vi.fn(),
}))
vi.mock('@/lib/access', () => ({
  requirePermission: async (_req: Request, permission: string) =>
    can(actor, permission)
      ? { userId: actor, orgId: ORG, email: db.accounts.get(actor)?.email }
      : NextResponse.json({ error: { code: 'forbidden', message: 'no' } }, { status: 403 }),
}))
vi.mock('@/lib/permissions', () => ({
  isAdmin: async (id: string) => isAdminAcc(id),
  hasPermission: async (id: string, permission: string) => can(id, permission),
}))
vi.mock('@/lib/audit', () => ({
  logAudit: (e: { action: string }) => audit.push(e),
  getClientIp: () => null,
}))
vi.mock('@/lib/services', () => ({ releaseSeatsAtOffboarding: async () => [] }))
vi.mock('@/lib/setup-tokens', () => ({
  mintToken: async () => ({ url: 'http://x/set-password', expiresAt: new Date().toISOString() }),
  publicBaseUrl: () => 'http://x',
}))

const { POST: invite } = await import('./invitations/route')
const { POST: grantRoute } = await import('./[id]/roles/route')
const { DELETE: revokeRoute } = await import('./[id]/roles/[role_id]/route')
const { POST: suspendRoute } = await import('./[id]/suspend/route')
const accountItem = await import('./[id]/route')

const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })

const grant = (id: string, role_id: string) =>
  grantRoute(json(`http://localhost/api/v1/accounts/${id}/roles`, 'POST', { role_id }), { params: Promise.resolve({ id }) })
const revoke = (id: string, role_id: string) =>
  revokeRoute(json(`http://localhost/api/v1/accounts/${id}/roles/${role_id}`, 'DELETE'), { params: Promise.resolve({ id, role_id }) })
const suspend = (id: string) =>
  suspendRoute(json(`http://localhost/api/v1/accounts/${id}/suspend`, 'POST', { suspended_reason: 'Left' }), { params: Promise.resolve({ id }) })
const create = (body: Record<string, unknown>) =>
  invite(json('http://localhost/api/v1/accounts/invitations', 'POST', { email: 'new@example.com', first_name: 'New', last_name: 'User', ...body }))

/** Change someone's role the way the Users page does: grant the new one, then remove the old one. */
async function changeRole(id: string, from: string, to: string): Promise<number> {
  const g = await grant(id, to)
  if (g.status !== 201) return g.status
  return (await revoke(id, from)).status
}
const roles = (id: string) => [...db.accounts.get(id)!.roles]

beforeEach(() => {
  reset()
  actor = ADMIN
})

describe('account creation never carries an admin role', () => {
  it('rejects an admin role_id from an accounts:write (non-admin) caller', async () => {
    actor = MANAGER
    expect((await create({ role_id: ADMIN_ROLE })).status).toBe(403)
    expect(db.created).toHaveLength(0)
  })

  it('rejects an admin role_id even from an admin (grant is a separate step)', async () => {
    expect((await create({ role_id: ADMIN_ROLE })).status).toBe(403)
    expect(db.created).toHaveLength(0)
  })

  it('rejects an unknown role_id', async () => {
    expect((await create({ role_id: '10000000-0000-4000-8000-0000000000ff' })).status).toBe(400)
  })

  it('an admin invites with a non-admin role and gets a one-time link', async () => {
    const res = await create({ role_id: TECH_ROLE })
    expect(res.status).toBe(201)
    expect(db.created).toHaveLength(1)
    const { data } = await res.json()
    expect(data.set_password_url).toBe('http://x/set-password')
  })

  it('accounts:write invites without a role; a role needs an owner or admin', async () => {
    actor = MANAGER
    expect((await create({})).status).toBe(201)
    expect(db.created).toHaveLength(1)
    expect((await create({ role_id: TECH_ROLE })).status).toBe(403)
    expect(db.created).toHaveLength(1)
  })

  it('a caller without accounts:write cannot invite', async () => {
    actor = TECH
    expect((await create({})).status).toBe(403)
    expect(db.created).toHaveLength(0)
  })
})

describe('admin role is only granted by an admin', () => {
  it('accounts:write alone cannot grant an admin role to someone else', async () => {
    actor = MANAGER
    expect((await grant(TECH, ADMIN_ROLE)).status).toBe(403)
    expect(roles(TECH)).toEqual([TECH_ROLE])
  })

  it('accounts:write alone cannot grant themselves an admin role', async () => {
    actor = MANAGER
    expect((await grant(MANAGER, ADMIN_ROLE)).status).toBe(403)
    expect(roles(MANAGER)).toEqual([USER_MGR_ROLE])
  })

  it('accounts:write alone cannot demote or suspend an admin', async () => {
    db.accounts.set(ADMIN2, account('a2@example.com', [ADMIN_ROLE]))
    actor = MANAGER
    expect(await changeRole(ADMIN2, ADMIN_ROLE, TECH_ROLE)).toBe(403)
    expect((await revoke(ADMIN2, ADMIN_ROLE)).status).toBe(403)
    expect((await suspend(ADMIN2)).status).toBe(403)
    expect(roles(ADMIN2)).toEqual([ADMIN_ROLE])
    expect(db.accounts.get(ADMIN2)!.status).toBe('active')
  })

  it('an admin can grant an admin role, and it is audited', async () => {
    expect(await changeRole(TECH, TECH_ROLE, ADMIN_ROLE)).toBe(204)
    expect(roles(TECH)).toEqual([ADMIN_ROLE])
    expect(audit.map(a => a.action)).toContain('account.admin_role.grant')
  })

  it('nobody changes their own role, not even an admin', async () => {
    db.accounts.set(ADMIN2, account('a2@example.com', [ADMIN_ROLE]))
    expect((await grant(ADMIN, TECH_ROLE)).status).toBe(403)
    expect((await revoke(ADMIN, ADMIN_ROLE)).status).toBe(403)
    expect(roles(ADMIN)).toEqual([ADMIN_ROLE])
  })

  it('only an owner or admin grants or removes any role (core); accounts:write alone does not', async () => {
    db.accounts.set(OTHER, account('o@example.com', []))
    actor = MANAGER
    expect((await grant(OTHER, TECH_ROLE)).status).toBe(403)
    expect(roles(OTHER)).toEqual([])
    expect((await revoke(TECH, TECH_ROLE)).status).toBe(403)
    expect(roles(TECH)).toEqual([TECH_ROLE])
    actor = ADMIN
    expect((await grant(OTHER, TECH_ROLE)).status).toBe(201)
    expect(roles(OTHER)).toEqual([TECH_ROLE])
    expect((await revoke(OTHER, TECH_ROLE)).status).toBe(204)
    expect(roles(OTHER)).toEqual([])
  })

  it('removing a role the account does not hold is a 404', async () => {
    expect((await revoke(TECH, ADMIN_ROLE)).status).toBe(404)
  })

  it('accounts:write can still suspend a non-admin', async () => {
    actor = MANAGER
    expect((await suspend(TECH)).status).toBe(200)
    expect(db.accounts.get(TECH)!.status).toBe('suspended')
  })

  it('the last active admin cannot be removed, by suspension or by taking the role', async () => {
    db.accounts.set(ADMIN2, account('a2@example.com', [ADMIN_ROLE], 'suspended'))
    actor = ADMIN2 // a suspended admin is not counted; ADMIN is the last active admin
    expect((await suspend(ADMIN)).status).toBe(409)
    expect((await revoke(ADMIN, ADMIN_ROLE)).status).toBe(409)
    expect(db.accounts.get(ADMIN)!.status).toBe('active')
    expect(roles(ADMIN)).toEqual([ADMIN_ROLE])
  })
})

describe("an owner's access is changed only by an owner", () => {
  beforeEach(() => {
    db.accounts.set(OWNER, account('owner@example.com', [OWNER_ROLE]))
    db.accounts.set(OWNER2, account('owner2@example.com', [OWNER_ROLE]))
  })

  it('an admin cannot change, demote or suspend an owner', async () => {
    expect((await grant(OWNER, TECH_ROLE)).status).toBe(403)
    expect((await grant(OWNER, ADMIN_ROLE)).status).toBe(403)
    expect((await revoke(OWNER, OWNER_ROLE)).status).toBe(403)
    expect((await suspend(OWNER)).status).toBe(403)
    expect(roles(OWNER)).toEqual([OWNER_ROLE])
    expect(db.accounts.get(OWNER)!.status).toBe('active')
  })

  it('another owner can', async () => {
    actor = OWNER2
    expect(await changeRole(OWNER, OWNER_ROLE, ADMIN_ROLE)).toBe(204)
    expect(roles(OWNER)).toEqual([ADMIN_ROLE])
  })
})

describe("an account's person is fixed", () => {
  it('no endpoint changes an account (core has no accounts.update)', () => {
    expect(Object.keys(accountItem)).not.toContain('PATCH')
    expect(Object.keys(accountItem)).not.toContain('PUT')
  })
})
