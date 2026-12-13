/**
 * Principle 1 — admin is bootstrapped once, then only granted by an admin.
 *
 * Exercises the real route handlers (POST /api/portal/users and
 * PATCH /api/portal/users/[id]) against an in-memory stand-in for the DB.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN_ROLE = '10000000-0000-4000-8000-000000000001'
const TECH_ROLE = '10000000-0000-4000-8000-000000000002'
const USER_MGR_ROLE = '10000000-0000-4000-8000-000000000003'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const ADMIN2 = '20000000-0000-4000-8000-000000000004'
const MANAGER = '20000000-0000-4000-8000-000000000002' // accounts:write, not admin
const TECH = '20000000-0000-4000-8000-000000000003'
const OWNER_ROLE = '10000000-0000-4000-8000-000000000004'
const OWNER = '20000000-0000-4000-8000-000000000005'
const OWNER2 = '20000000-0000-4000-8000-000000000006'

type Role = { admin: boolean; caps: string[]; owner?: boolean }
type User = { email: string; role_id: string | null; status: string; contact_id: string | null }

const db = {
  roles: new Map<string, Role>(),
  users: new Map<string, User>(),
  createdUsers: [] as unknown[][],
}
const audit: Array<{ action: string }> = []
let actor = ADMIN

function reset() {
  db.roles = new Map([
    [ADMIN_ROLE, { admin: true, caps: ['accounts:write'] }],
    [TECH_ROLE, { admin: false, caps: [] }],
    [USER_MGR_ROLE, { admin: false, caps: ['accounts:write'] }],
    [OWNER_ROLE, { admin: true, caps: [], owner: true }],
  ])
  db.users = new Map([
    [ADMIN, { email: 'admin@example.com', role_id: ADMIN_ROLE, status: 'active', contact_id: null }],
    [MANAGER, { email: 'mgr@example.com', role_id: USER_MGR_ROLE, status: 'active', contact_id: null }],
    [TECH, { email: 'tech@example.com', role_id: TECH_ROLE, status: 'active', contact_id: null }],
  ])
  db.createdUsers = []
  audit.length = 0
}

function roleOf(userId: string): Role | undefined {
  const u = db.users.get(userId)
  return u?.role_id ? db.roles.get(u.role_id) : undefined
}

let pendingCreates: unknown[][] = []
let pendingRoles: Array<[string, string | null]> = []

/**
 * In-memory stand-in for the database, including core's grant rules on
 * account_roles: only an active owner/admin grants a role, never to
 * themselves (the database raises, as core does).
 */
async function fakeQuery(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ').trim()
  if (s === 'BEGIN') { pendingCreates = []; pendingRoles = []; return { rows: [] } }
  if (s === 'COMMIT') {
    db.createdUsers.push(...pendingCreates)
    for (const [id, role] of pendingRoles) { const u = db.users.get(id); if (u) u.role_id = role }
    return { rows: [] }
  }
  if (s === 'ROLLBACK') { pendingCreates = []; pendingRoles = []; return { rows: [] } }
  if (/FROM roles r WHERE r.id = \$1 AND r.organization_id = \$2/.test(s)) {
    const r = db.roles.get(params[0] as string)
    return { rows: r ? [{ is_admin: r.admin }] : [] }
  }
  if (/AS is_admin(, ac.status)? FROM accounts ac WHERE ac.id = \$1/.test(s)) {
    const u = db.users.get(params[0] as string)
    return { rows: u ? [{ is_admin: roleOf(params[0] as string)?.admin ?? false, status: u.status }] : [] }
  }
  if (/^SELECT core_account_is_admin\(ac.id, ac.organization_id\) AS ok/.test(s)) {
    return { rows: [{ ok: roleOf(params[0] as string)?.admin ?? false }] }
  }
  if (/COUNT\(\*\)::int AS n/.test(s)) {
    const n = [...db.users.entries()].filter(([id, u]) => u.status === 'active' && roleOf(id)?.admin).length
    return { rows: [{ n }] }
  }
  if (/^SELECT ac.status, \(SELECT ar.role_id/.test(s)) {
    const u = db.users.get(params[0] as string)
    return { rows: u ? [{ role_id: u.role_id, status: u.status }] : [] }
  }
  // lib/account-guard.ts facts.
  if (/AS actor_is_owner/.test(s)) {
    const [actorId, target] = params as [string, string]
    const isOwner = (id: string) => roleOf(id)?.owner === true
    const active = (id: string) => db.users.get(id)?.status === 'active'
    const otherActiveOwner = [...db.users.keys()].some(id => id !== target && isOwner(id) && active(id))
    return {
      rows: [{
        // Like the core_account_is_admin stand-in above, the actor's status is
        // not modelled (a suspended account has no session).
        actor_is_owner: isOwner(actorId),
        actor_is_admin: roleOf(actorId)?.admin ?? false,
        target_holds_owner: isOwner(target),
        target_is_admin: roleOf(target)?.admin ?? false,
        last_owner: !otherActiveOwner,
      }],
    }
  }
  // lib/role-store.ts setAccountRoles: removing the owner role needs an owner.
  if (/^SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id WHERE ar.account_id = \$1 AND r.is_built_in AND r.name = 'owner'/.test(s)) {
    const [account, roles, grantedBy] = params as [string, string[], string]
    const removes = roleOf(account)?.owner === true && !roles.includes(OWNER_ROLE) && roleOf(grantedBy)?.owner !== true
    return { rows: removes ? [{ '?column?': 1 }] : [], rowCount: removes ? 1 : 0 }
  }
  if (/^UPDATE accounts SET status = 'suspended'/.test(s)) {
    db.users.get(params[0] as string)!.status = 'suspended'
    return { rows: [] }
  }
  if (/^UPDATE accounts SET status = 'active'/.test(s)) {
    db.users.get(params[0] as string)!.status = 'active'
    return { rows: [] }
  }
  if (/^INSERT INTO account_roles/.test(s)) {
    const [account, roles, grantedBy] = params as [string, string[], string]
    if (roles.length === 0) return { rowCount: 0, rows: [] }
    if (grantedBy === account) throw Object.assign(new Error('self grant'), { code: '23514', constraint: 'account_roles_not_self_granted' })
    if (!roleOf(grantedBy)?.admin) {
      // Core raises insufficient_privilege (42501), as account_roles_check_grant does.
      throw Object.assign(new Error('only an active owner or admin grants roles'), { code: '42501' })
    }
    pendingRoles.push([account, roles[0]])
    return { rowCount: 1, rows: [] }
  }
  if (/^DELETE FROM account_roles/.test(s)) {
    const [account, roles] = params as [string, string[]]
    if (roles.length === 0) pendingRoles.push([account, null])
    return { rows: [] }
  }
  if (/^SELECT ac.id, ac.email, p.first_name/.test(s)) {
    const id = params[0] as string
    const u = db.users.get(id)
    return { rows: u ? [{ id, ...u }] : [] }
  }
  if (/SELECT id FROM accounts WHERE lower\(email\)/.test(s)) return { rows: [] }
  if (/^SELECT person_id FROM accounts WHERE id = \$1/.test(s)) return { rows: [{ person_id: 'contact-1' }] }
  if (/INSERT INTO people/.test(s)) return { rows: [{ id: 'contact-1' }] }
  if (/INSERT INTO accounts/.test(s)) {
    pendingCreates.push(params)
    return { rows: [{ id: 'new-user', email: params[2], contact_id: params[1], status: 'invited' }] }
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
vi.mock('@/lib/org', () => ({
  getOrgId: async () => ORG,
  getAuthContext: async () => ({ userId: actor, orgId: ORG, session: { user: { email: db.users.get(actor)?.email } } }),
}))
vi.mock('@/lib/permissions', () => ({
  isAdmin: async (id: string) => roleOf(id)?.admin === true,
  hasPermission: async (id: string, permission: string) => {
    const r = roleOf(id)
    return !!r && (r.admin || r.caps.includes(permission))
  },
}))
vi.mock('@/lib/audit', () => ({
  logAudit: (e: { action: string }) => audit.push(e),
  getClientIp: () => null,
}))
vi.mock('@/lib/services', () => ({
  releaseSeatsAtOffboarding: async () => [],
  releasedSeatsMessage: () => null,
}))
vi.mock('@/lib/setup-tokens', () => ({
  mintToken: async () => ({ url: 'http://x/set-password', expiresAt: new Date().toISOString() }),
  publicBaseUrl: () => 'http://x',
}))

const { PATCH } = await import('./[id]/route')
const { POST } = await import('./route')

function patch(target: string, body: Record<string, unknown>) {
  const req = new NextRequest(`http://localhost/api/portal/users/${target}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
  return PATCH(req, { params: Promise.resolve({ id: target }) })
}

function create(body: Record<string, unknown>) {
  const req = new NextRequest('http://localhost/api/portal/users', {
    method: 'POST',
    body: JSON.stringify({ email: 'new@example.com', first_name: 'New', last_name: 'User', ...body }),
    headers: { 'content-type': 'application/json' },
  })
  return POST(req)
}

beforeEach(() => {
  reset()
  actor = ADMIN
})

describe('account creation never carries an admin role', () => {
  it('rejects an admin role_id from a accounts:write (non-admin) caller', async () => {
    actor = MANAGER
    const res = await create({ role_id: ADMIN_ROLE })
    expect(res.status).toBe(403)
    expect(db.createdUsers).toHaveLength(0)
  })

  it('rejects an admin role_id even from an admin (grant is a separate step)', async () => {
    const res = await create({ role_id: ADMIN_ROLE })
    expect(res.status).toBe(403)
    expect(db.createdUsers).toHaveLength(0)
  })

  it('rejects an unknown role_id', async () => {
    const res = await create({ role_id: '10000000-0000-4000-8000-0000000000ff' })
    expect(res.status).toBe(400)
  })

  it('an admin creates accounts with a non-admin role', async () => {
    const res = await create({ role_id: TECH_ROLE })
    expect(res.status).toBe(201)
    expect(db.createdUsers).toHaveLength(1)
  })

  it('accounts:write creates an account without a role; a role needs an owner or admin', async () => {
    actor = MANAGER
    expect((await create({})).status).toBe(201)
    expect(db.createdUsers).toHaveLength(1)
    const res = await create({ role_id: TECH_ROLE })
    expect(res.status).toBe(403)
    expect(db.createdUsers).toHaveLength(1)
  })
})

describe('admin role is only granted by an admin', () => {
  it('accounts:write alone cannot grant an admin role to someone else', async () => {
    actor = MANAGER
    const res = await patch(TECH, { role_id: ADMIN_ROLE })
    expect(res.status).toBe(403)
    expect(db.users.get(TECH)!.role_id).toBe(TECH_ROLE)
  })

  it('accounts:write alone cannot grant themselves an admin role', async () => {
    actor = MANAGER
    const res = await patch(MANAGER, { role_id: ADMIN_ROLE })
    expect(res.status).toBe(403)
    expect(db.users.get(MANAGER)!.role_id).toBe(USER_MGR_ROLE)
  })

  it('accounts:write alone cannot demote or suspend an admin', async () => {
    db.users.set(ADMIN2, { email: 'a2@example.com', role_id: ADMIN_ROLE, status: 'active', contact_id: null })
    actor = MANAGER
    expect((await patch(ADMIN2, { role_id: TECH_ROLE })).status).toBe(403)
    expect((await patch(ADMIN2, { status: 'suspended' })).status).toBe(403)
    expect(db.users.get(ADMIN2)!.role_id).toBe(ADMIN_ROLE)
    expect(db.users.get(ADMIN2)!.status).toBe('active')
  })

  it('an admin can grant an admin role, and it is audited', async () => {
    const res = await patch(TECH, { role_id: ADMIN_ROLE })
    expect(res.status).toBe(200)
    expect(db.users.get(TECH)!.role_id).toBe(ADMIN_ROLE)
    expect(audit.map((a) => a.action)).toContain('account.admin_role.grant')
  })

  it('nobody changes their own role — not even an admin', async () => {
    db.users.set(ADMIN2, { email: 'a2@example.com', role_id: ADMIN_ROLE, status: 'active', contact_id: null })
    const res = await patch(ADMIN, { role_id: TECH_ROLE })
    expect(res.status).toBe(403)
    expect(db.users.get(ADMIN)!.role_id).toBe(ADMIN_ROLE)
  })

  it('only an owner or admin grants any role (core); accounts:write alone does not', async () => {
    const other = '20000000-0000-4000-8000-000000000009'
    db.users.set(other, { email: 'o@example.com', role_id: null, status: 'active', contact_id: null })
    actor = MANAGER
    expect((await patch(other, { role_id: TECH_ROLE })).status).toBe(403)
    expect(db.users.get(other)!.role_id).toBeNull()
    actor = ADMIN
    expect((await patch(other, { role_id: TECH_ROLE })).status).toBe(200)
    expect(db.users.get(other)!.role_id).toBe(TECH_ROLE)
  })

  it('accounts:write can still suspend a non-admin', async () => {
    actor = MANAGER
    expect((await patch(TECH, { status: 'suspended' })).status).toBe(200)
    expect(db.users.get(TECH)!.status).toBe('suspended')
  })

  it('the last active admin cannot be removed', async () => {
    db.users.set(ADMIN2, { email: 'a2@example.com', role_id: ADMIN_ROLE, status: 'suspended', contact_id: null })
    actor = ADMIN2 // suspended admin row is not counted; ADMIN is the last active admin
    const res = await patch(ADMIN, { status: 'inactive' })
    expect(res.status).toBe(409)
  })
})

describe("an owner's access is changed only by an owner", () => {
  beforeEach(() => {
    db.users.set(OWNER, { email: 'owner@example.com', role_id: OWNER_ROLE, status: 'active', contact_id: null })
    db.users.set(OWNER2, { email: 'owner2@example.com', role_id: OWNER_ROLE, status: 'active', contact_id: null })
  })

  it('an admin cannot change, demote or suspend an owner', async () => {
    expect((await patch(OWNER, { role_id: TECH_ROLE })).status).toBe(403)
    expect((await patch(OWNER, { role_id: ADMIN_ROLE })).status).toBe(403)
    expect((await patch(OWNER, { status: 'suspended' })).status).toBe(403)
    expect(db.users.get(OWNER)!.role_id).toBe(OWNER_ROLE)
    expect(db.users.get(OWNER)!.status).toBe('active')
  })

  it('another owner can', async () => {
    actor = OWNER2
    expect((await patch(OWNER, { role_id: ADMIN_ROLE })).status).toBe(200)
    expect(db.users.get(OWNER)!.role_id).toBe(ADMIN_ROLE)
  })

  it('an admin cannot take the owner role away through the role store either', async () => {
    // A role change by an admin that would drop OWNER's owner role is refused
    // before any grant is written.
    expect((await patch(OWNER, { role_id: TECH_ROLE })).status).toBe(403)
    expect(db.users.get(OWNER)!.role_id).toBe(OWNER_ROLE)
  })
})

describe("an account's person is fixed", () => {
  it('refuses contact_id on PATCH, even from an admin, and changes nothing', async () => {
    const res = await patch(TECH, { contact_id: '30000000-0000-4000-8000-000000000001' })
    expect(res.status).toBe(400)
    const self = await patch(ADMIN, { contact_id: '30000000-0000-4000-8000-000000000001' })
    expect(self.status).toBe(400)
  })
})
