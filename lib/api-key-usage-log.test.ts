import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
let insertFailures = 0

vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (sql: string) => {
      calls.push(sql)
      if (sql.includes('INSERT INTO api_key_usage_logs') && insertFailures > 0) {
        insertFailures--
        throw Object.assign(
          new Error('no partition of relation "api_key_usage_logs" found for row'),
          { code: '23514' },
        )
      }
      return { rows: [], rowCount: 1 }
    }),
  },
  queryOne: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ auth: {} }))
vi.mock('@/lib/org', () => ({ getOrgId: vi.fn() }))

import { logApiKeyCall } from './api-auth'

const CALL = {
  apiKeyId: 'k1',
  organizationId: 'o1',
  userId: 'u1',
  method: 'GET',
  path: '/api/v1/mtp/tickets',
  requiredScope: null,
  scopeGranted: true,
  requestIp: null,
  userAgent: null,
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('logApiKeyCall', () => {
  beforeEach(() => {
    calls.length = 0
    insertFailures = 0
  })

  it('writes one row when the month partition exists', async () => {
    logApiKeyCall(CALL)
    await settle()
    expect(calls.filter((c) => c.includes('INSERT'))).toHaveLength(1)
    expect(calls.some((c) => c.includes('_ensure_api_key_usage_partition'))).toBe(false)
  })

  it('creates the month partition and retries when it is missing', async () => {
    insertFailures = 1
    logApiKeyCall(CALL)
    await settle()
    await settle()
    expect(calls.some((c) => c.includes('_ensure_api_key_usage_partition'))).toBe(true)
    expect(calls.filter((c) => c.includes('INSERT'))).toHaveLength(2)
  })

  it('gives up after one retry and does not throw', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    insertFailures = 5
    logApiKeyCall(CALL)
    await settle()
    await settle()
    expect(calls.filter((c) => c.includes('INSERT'))).toHaveLength(2)
    expect(err).toHaveBeenCalled()
    err.mockRestore()
  })
})
