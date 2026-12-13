/**
 * GET /api/portal/contacts/[id] returns the roles of the contact's account.
 *
 * An account holds roles through account_roles (several are possible); the
 * reply's user_role names them. This stand-in database answers only a query
 * that reads the person from people, the account by person_id and its roles
 * through account_roles; any other shape gets no role back.
 */
import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const CONTACT = '30000000-0000-4000-8000-000000000001'

async function fakeQuery(sql: string, params: unknown[]) {
  const s = sql.replace(/\s+/g, ' ')
  if (/\b(FROM|JOIN) (contacts|users|user_roles)\b/.test(s)) throw new Error('relation does not exist')
  const readsRoles =
    /FROM people p/.test(s) &&
    /LEFT JOIN accounts u ON u\.person_id = c\.id/.test(s) &&
    /FROM account_roles ar JOIN roles r ON r\.id = ar\.role_id/.test(s)
  return {
    rows: params[0] === CONTACT ? [{
      id: CONTACT,
      organization_id: ORG,
      user_id: 'acct-1',
      user_role: readsRoles ? 'technician' : null,
    }] : [],
  }
}

vi.mock('@/lib/db', () => ({ pool: { query: (sql: string, params: unknown[]) => fakeQuery(sql, params) } }))
vi.mock('@/lib/access', () => ({ requireStaff: async () => null }))
vi.mock('@/lib/org', () => ({ getAuthContext: async () => ({ userId: 'acct-1', orgId: ORG }) }))
vi.mock('@/lib/permissions', () => ({ hasPermission: async () => true }))
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => null }))
vi.mock('@/lib/services', () => ({ releaseSeatsAtOffboarding: async () => [], releasedSeatsMessage: () => '' }))

const { GET } = await import('./route')

describe('contact detail', () => {
  it("returns the roles of the contact's account from account_roles", async () => {
    const res = await GET(new NextRequest(`http://localhost/api/portal/contacts/${CONTACT}`), {
      params: Promise.resolve({ id: CONTACT }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.user_role).toBe('technician')
  })

  it('404 for a contact that is not there', async () => {
    const res = await GET(new NextRequest('http://localhost/api/portal/contacts/x'), {
      params: Promise.resolve({ id: '30000000-0000-4000-8000-000000000009' }),
    })
    expect(res.status).toBe(404)
  })
})
