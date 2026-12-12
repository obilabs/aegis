import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const queryOne = vi.fn()

vi.mock('@/lib/db', () => ({
  pool: { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) },
  queryOne: (...args: unknown[]) => queryOne(...args),
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }))
vi.mock('@/lib/org', () => ({ getOrgId: vi.fn() }))

import { validateApiRequest } from './api-auth'

function bearer(token: string) {
  return new NextRequest('http://aegis.test/api/v1/mtp/tickets', {
    headers: { authorization: `Bearer ${token}` },
  })
}

describe('validateApiRequest when the key lookup fails', () => {
  it('answers 503, not 401, when the database is unavailable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    queryOne.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'))
    const res = await validateApiRequest(bearer('aegis_abc_def'))
    expect(res).toBeInstanceOf(Response)
    expect((res as Response).status).toBe(503)
  })

  it('still answers 401 for an unknown key', async () => {
    queryOne.mockResolvedValueOnce(null)
    const res = await validateApiRequest(bearer('aegis_abc_def'))
    expect((res as Response).status).toBe(401)
  })
})
