import { describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { queryOne } = vi.hoisted(() => ({ queryOne: vi.fn() }))

vi.mock('@/lib/db', () => ({ queryOne, pool: { query: vi.fn() } }))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }))
vi.mock('@/lib/org', () => ({ getOrgId: vi.fn() }))

import { validateApiRequest } from './api-auth'

function bearer(key: string) {
  return new NextRequest('http://aegis.test/api/v1/mtp/tickets', {
    headers: { authorization: `Bearer ${key}` },
  })
}

describe('validateApiRequest status codes', () => {
  it('an unknown key is 401', async () => {
    queryOne.mockResolvedValueOnce(null)
    const res = await validateApiRequest(bearer('aegis_unknownkey'))
    expect(res).toBeInstanceOf(NextResponse)
    expect((res as NextResponse).status).toBe(401)
  })

  it('a fault while checking is 503, not 401, so callers retry instead of treating the key as bad', async () => {
    queryOne.mockRejectedValueOnce(new Error('connection refused'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await validateApiRequest(bearer('aegis_somekey'))
    expect((res as NextResponse).status).toBe(503)
    expect((res as NextResponse).headers.get('Retry-After')).toBe('30')
  })

  it('no credential at all is 401', async () => {
    const res = await validateApiRequest(new NextRequest('http://aegis.test/api/v1/mtp/tickets'))
    expect((res as NextResponse).status).toBe(401)
  })
})
