/**
 * GET /api/portal/contacts/[id] returns the role of the contact's user account.
 *
 * users.role_id points at user_roles (the roles every other route reads). The
 * route used to join a separate `roles` table on that key, so user_role always
 * came back empty. This stand-in database only has the tables a fresh install
 * has: a query naming `roles` fails the way Postgres would.
 */
import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const CONTACT = '30000000-0000-4000-8000-000000000001'
const ROLE = '10000000-0000-4000-8000-000000000002'

const userRoles = new Map([[ROLE, { name: 'Technician', organization_id: ORG }]])

async function fakeQuery(sql: string) {
  const s = sql.replace(/\s+/g, ' ')
  if (/\b(JOIN|FROM) roles\b/.test(s)) throw new Error('relation "roles" does not exist')
  const joinsUserRoles = /LEFT JOIN user_roles ur ON ur\.id = u\.role_id/.test(s)
  const role = userRoles.get(ROLE)
  return {
    rows: [{
      id: CONTACT,
      organization_id: ORG,
      user_id: 'user-1',
      user_role: joinsUserRoles && role?.organization_id === ORG ? role.name : null,
    }],
  }
}

vi.mock('@/lib/db', () => ({ pool: { query: (sql: string) => fakeQuery(sql) } }))
vi.mock('@/lib/access', () => ({ requireStaff: async () => null }))
vi.mock('@/lib/org', () => ({ getAuthContext: async () => ({ userId: 'user-1', orgId: ORG }) }))
vi.mock('@/lib/permissions', () => ({ hasCapabilityOrAdmin: async () => true }))
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => null }))
vi.mock('@/lib/services', () => ({ releaseSeatsAtOffboarding: async () => [], releasedSeatsMessage: () => '' }))

const { GET } = await import('./route')

describe('contact detail', () => {
  it("returns the role of the contact's user account from user_roles", async () => {
    const res = await GET(new NextRequest(`http://localhost/api/portal/contacts/${CONTACT}`), {
      params: Promise.resolve({ id: CONTACT }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.user_role).toBe('Technician')
  })
})
