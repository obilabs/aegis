import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// A personal API key's scopes are @obilabs/core permission names. A name
// from before the move (`users:read`) is refused at the door; its core name (vocabulary-allow)
// (`people:read`) is accepted and stored as sent.

const inserted: unknown[][] = []

vi.mock('@/lib/db', () => ({
  // The admin:full check reads the pool only for a key asking for admin:full.
  pool: { query: async () => { throw new Error('not expected: no admin:full asked for') } },
  queryOne: async (_sql: string, params: unknown[]) => {
    inserted.push(params)
    return { id: 'key-1', scopes: params[4] }
  },
}))
vi.mock('@/lib/org', () => ({
  getAuthContext: async () => ({ userId: 'user-1', orgId: 'org-1' }),
}))
vi.mock('@/lib/api-key-scopes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-key-scopes')>()),
  personalKeysForUser: async () => ({ count: 0 }),
  userMaxScopes: async () => ['people:read', 'kb:read', 'ai:write'],
}))

const { POST } = await import('./route')

function create(scopes: string[]) {
  return POST(new NextRequest('http://localhost/api/v1/me/api-keys', {
    method: 'POST',
    body: JSON.stringify({ name: 'script', scopes }),
  }))
}

beforeEach(() => { inserted.length = 0 })

describe('POST /api/v1/me/api-keys scope names', () => {
  it('refuses a scope name that is not a core permission', async () => {
    const res = await create(['users:read']) // vocabulary-allow: the retired name, quoted to refuse it
    expect(res.status).toBe(400)
    expect(inserted).toHaveLength(0)
  })

  it('accepts the core name and stores it', async () => {
    const res = await create(['people:read'])
    expect(res.status).toBe(201)
    expect((await res.json()).data.granted).toEqual(['people:read'])
    expect(inserted[0][4]).toEqual(['people:read'])
  })
})
