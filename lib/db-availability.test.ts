/**
 * A request that cannot get a database connection is answered 503 in the
 * error shape (try again), not an unexplained 500, and the pools wait long
 * enough for a connection to ride out a busy moment.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { errorReply } from '@obilabs/core'
import { DB_CONNECT_TIMEOUT_MS, isDatabaseUnavailable } from './db-availability'
import { serverError } from './api-reply'

const ROOT = join(__dirname, '..')

/** What pg-pool throws when no connection frees up in connectionTimeoutMillis. */
const poolTimeout = () => new Error('timeout exceeded when trying to connect')

const state = { fail: null as null | (() => Error) }

vi.mock('@/lib/org', () => ({
  getOrgId: vi.fn(async () => '00000000-0000-4000-8000-000000000001'),
  getAuthContext: vi.fn(async () => {
    if (state.fail) throw state.fail()
    return null
  }),
}))
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => { if (state.fail) throw state.fail(); return null }) } },
}))
vi.mock('@/lib/db', () => ({
  pool: { query: vi.fn() },
  query: vi.fn(),
  queryOne: vi.fn(),
}))

beforeEach(() => {
  state.fail = null
})

describe('isDatabaseUnavailable', () => {
  it('knows a pool wait timeout and a database refusing connections', () => {
    expect(isDatabaseUnavailable(poolTimeout())).toBe(true)
    expect(isDatabaseUnavailable(new Error('Connection terminated due to connection timeout'))).toBe(true)
    expect(isDatabaseUnavailable(Object.assign(new Error('sorry, too many clients already'), { code: '53300' }))).toBe(true)
    expect(isDatabaseUnavailable(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))).toBe(true)
  })

  it('does not take a query error for an outage', () => {
    expect(isDatabaseUnavailable(Object.assign(new Error('syntax error'), { code: '42601' }))).toBe(false)
    expect(isDatabaseUnavailable(Object.assign(new Error('duplicate key'), { code: '23505' }))).toBe(false)
    expect(isDatabaseUnavailable(new Error('boom'))).toBe(false)
    expect(isDatabaseUnavailable(undefined)).toBe(false)
  })
})

describe('the wait for a connection', () => {
  it('is 10 s, used by the app pool and by pg-boss', () => {
    expect(DB_CONNECT_TIMEOUT_MS).toBe(10_000)
    expect(readFileSync(join(ROOT, 'lib/db.ts'), 'utf8')).toMatch(/connectionTimeoutMillis: DB_CONNECT_TIMEOUT_MS/)
    expect(readFileSync(join(ROOT, 'lib/queue.ts'), 'utf8')).toMatch(/connectionTimeoutMillis: DB_CONNECT_TIMEOUT_MS/)
  })
})

describe('replies', () => {
  it('serverError with a pool timeout as the cause is a 503 in the error shape', async () => {
    const res = serverError('Failed to load', poolTimeout())
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('5')
    expect(errorReply.parse(await res.json()).error.code).toBe('unavailable')
  })

  it('serverError with any other cause stays a 500', async () => {
    const res = serverError('Failed to load', new Error('boom'))
    expect(res.status).toBe(500)
    expect(errorReply.parse(await res.json()).error).toEqual({ code: 'internal_error', message: 'Failed to load' })
  })

  it('the session guards answer 503 when the session lookup cannot get a connection', async () => {
    const { requireUser, requireStaff } = await import('./access')
    const { requireAdmin } = await import('./require-admin')
    state.fail = poolTimeout
    for (const guard of [requireUser, requireStaff, requireAdmin]) {
      const res = await guard(new NextRequest('https://aegis.example/api/v1/notes'))
      expect(res).toBeInstanceOf(NextResponse)
      expect((res as NextResponse).status).toBe(503)
      expect(errorReply.parse(await (res as NextResponse).json()).error.code).toBe('unavailable')
    }
  })

  it('the guards still refuse a signed-out caller with 401', async () => {
    const { requireUser } = await import('./access')
    const res = (await requireUser(new NextRequest('https://aegis.example/api/v1/notes'))) as NextResponse
    expect(res.status).toBe(401)
  })

  it('a moved route answers 503, not 500, when its query cannot get a connection', async () => {
    const { pool } = await import('@/lib/db')
    vi.mocked(pool.query).mockRejectedValueOnce(poolTimeout())
    const access = await import('./access')
    vi.spyOn(access, 'requireStaff').mockResolvedValueOnce({
      userId: 'u', orgId: 'o', email: 'a@x.test', roleNames: [], perms: {} as never,
    })
    const { GET } = await import('@/app/api/v1/job-titles/counts/route')
    const res = await GET(new NextRequest('https://aegis.example/api/v1/job-titles/counts?by=entitlements'))
    expect(res.status).toBe(503)
    expect(errorReply.parse(await res.json()).error.code).toBe('unavailable')
  })

  it('the healthcheck answers 503 until the database answers, then 200', async () => {
    const { pool } = await import('@/lib/db')
    const { GET } = await import('@/app/api/v1/health/route')
    vi.mocked(pool.query).mockRejectedValueOnce(poolTimeout())
    const down = await GET()
    expect(down.status).toBe(503)
    expect(errorReply.parse(await down.json()).error.code).toBe('unavailable')
    vi.mocked(pool.query).mockResolvedValueOnce({ rows: [{ '?column?': 1 }] } as never)
    expect((await GET()).status).toBe(200)
  })
})
