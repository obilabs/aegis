/**
 * What validateApiRequest grants: a session gets its account's role
 * permissions (checked by requireScope like a key's scopes), and a personal
 * key never carries more than its owner's role allows today.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const queryOne = vi.fn()
const getSession = vi.fn()

vi.mock('@/lib/db', () => ({
  pool: { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) },
  query: async (...args: unknown[]) => {
    const row = await queryOne(...args)
    return row ? [row] : []
  },
  queryOne: (...args: unknown[]) => queryOne(...args),
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: (...a: unknown[]) => getSession(...a) } } }))
vi.mock('@/lib/org', () => ({ getOrgId: vi.fn(async () => 'org-1') }))

import { validateApiRequest } from './api-auth'

const OWNER = '20000000-0000-4000-8000-000000000001'

/** The answers the database gives, by query. */
function database(opts: { keyScopes?: string[]; role: { permissions: string[]; ticket_access: string } }) {
  queryOne.mockImplementation(async (sql: string) => {
    if (/FROM api_keys WHERE key_hash/.test(sql)) {
      return {
        id: 'key-1', organization_id: 'org-1', created_by: OWNER, revoked_at: null, expires_at: null,
        scopes: opts.keyScopes ?? [], key_type: 'personal', account_id: OWNER,
      }
    }
    if (/SELECT status FROM accounts/.test(sql)) return { status: 'active' }
    if (/aegis_account_permissions/.test(sql)) return { permissions: opts.role }
    return null
  })
}

beforeEach(() => {
  queryOne.mockReset()
  getSession.mockReset()
})

describe('session permissions', () => {
  it("are the account's role permissions", async () => {
    getSession.mockResolvedValue({ user: { id: OWNER } })
    database({ role: { permissions: ['kb:read', 'ai:write'], ticket_access: 'own' } })
    const ctx = await validateApiRequest(new NextRequest('http://aegis.test/api/v1/tickets'))
    expect(ctx).not.toBeInstanceOf(Response)
    expect((ctx as { permissions: string[] }).permissions.sort()).toEqual(['ai:write', 'kb:read'])
  })
})

describe('personal key scopes', () => {
  const bearer = () =>
    new NextRequest('http://aegis.test/api/v1/tickets', { headers: { authorization: 'Bearer aegis_abc_def' } })

  it('keep admin:full while the owner is an administrator', async () => {
    database({ keyScopes: ['admin:full'], role: { permissions: ['admin:full'], ticket_access: 'all' } })
    const ctx = await validateApiRequest(bearer())
    expect((ctx as { permissions: string[] }).permissions).toEqual(['admin:full'])
  })

  it('lose admin:full as soon as the owner is no longer an administrator', async () => {
    database({ keyScopes: ['admin:full', 'tickets:read'], role: { permissions: ['tickets:read'], ticket_access: 'own' } })
    const ctx = await validateApiRequest(bearer())
    expect((ctx as { permissions: string[] }).permissions).toEqual(['tickets:read'])
  })
})
