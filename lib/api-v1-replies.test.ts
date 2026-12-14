/**
 * Every /api/v1 route replies in the @obilabs/core shapes through
 * lib/api-reply.ts: `{ data }`, lists `{ data, next_cursor }`, errors
 * `{ error: { code, message } }` (core errorReply).
 *
 * Statically: no route file builds a JSON reply itself (NextResponse.json).
 * By calling: every handler, called without a session and with an empty
 * body, answers with an error that parses with errorReply, or with `{ data }`.
 *
 * KEEPS_ITS_SHAPE is the MTP wire contract (paired MTP installs parse those
 * replies; fields are never renamed or removed). NOT_YET_ON_CORE_SHAPES only
 * shrinks: an entry with no route left under it fails.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { errorReply } from '@obilabs/core'

vi.mock('@/lib/db', () => {
  const run = async () => ({ rows: [], rowCount: 0 })
  const client = { query: vi.fn(run), release: vi.fn() }
  return {
    pool: { query: vi.fn(run), connect: vi.fn(async () => client) },
    query: async () => [],
    queryOne: async () => null,
  }
})
vi.mock('pg', () => ({ Pool: class { async query() { return { rows: [{ count: '0' }], rowCount: 1 } } } }))
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => null) }, handler: vi.fn() },
  getSessionIncludingRecovery: vi.fn(async () => null),
  getSignupStatus: vi.fn(async () => ({ state: 'closed' })),
}))
vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return {
    ...actual,
    validateApiRequest: vi.fn(async () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })),
    logApiKeyCall: vi.fn(),
  }
})
vi.mock('@/lib/first-run-token', async () => {
  const actual = await vi.importActual<typeof import('@/lib/first-run-token')>('@/lib/first-run-token')
  return { ...actual, ensureSetupToken: () => 'token' }
})
vi.mock('@/lib/storage', () => ({ downloadFile: vi.fn(async () => { throw new Error('no such object') }) }))

const ROOT = join(__dirname, '..')
const API = join(ROOT, 'app', 'api')
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** The MTP wire contract: never changes shape. */
const KEEPS_ITS_SHAPE = ['v1/mtp']
/** v1 routes from before the move that still answer in their old shape. Shrinks only. */
const NOT_YET_ON_CORE_SHAPES: string[] = []
/** Replies that are not JSON in the core shape, with the reason. */
const RAW_REPLY: Record<string, string> = {
  'v1/openapi': 'the OpenAPI document itself, read by API tools',
}

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) routeFiles(full, out)
    else if (name === 'route.ts') out.push(full)
  }
  return out
}

const routeOf = (file: string) => relative(API, file).split(sep).slice(0, -1).join('/')
const under = (route: string, prefixes: string[]) => prefixes.some(p => route === p || route.startsWith(p + '/'))

const v1 = routeFiles(join(API, 'v1'))
const onCoreShapes = v1.filter(f => !under(routeOf(f), [...KEEPS_ITS_SHAPE, ...NOT_YET_ON_CORE_SHAPES]))

function urlFor(route: string): string {
  return 'https://aegis.example/api/' + route
    .replace(/\[\.\.\.\w+\]/g, 'public/a.png')
    .replace(/\[(\w+)\]/g, '30000000-0000-4000-8000-000000000001')
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('/api/v1 reply shapes', () => {
  it('finds the routes on the core shapes', () => {
    expect(onCoreShapes.length).toBeGreaterThanOrEqual(25)
  })

  it('no route on the core shapes builds a JSON reply itself', () => {
    const bare = onCoreShapes
      .filter(f => !(routeOf(f) in RAW_REPLY))
      .filter(f => /NextResponse\.json\(|Response\.json\(/.test(readFileSync(f, 'utf8')))
      .map(routeOf)
    expect(bare, 'reply through lib/api-reply.ts').toEqual([])
  })

  it('every list still waiting has routes, and every raw reply exists', () => {
    expect(NOT_YET_ON_CORE_SHAPES.filter(p => !v1.some(f => under(routeOf(f), [p])))).toEqual([])
    expect(Object.keys(RAW_REPLY).filter(r => !v1.some(f => routeOf(f) === r))).toEqual([])
  })

  for (const file of onCoreShapes) {
    for (const method of METHODS) {
      it(`${routeOf(file)} ${method} answers in the core shape`, async () => {
        const mod = await import(/* @vite-ignore */ file)
        const handler = mod[method]
        if (typeof handler !== 'function') return
        const route = routeOf(file)
        const req = new NextRequest(urlFor(route), {
          method,
          headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.7' },
          body: method === 'GET' || method === 'DELETE' ? undefined : '{}',
        })
        const params = Promise.resolve({ id: '30000000-0000-4000-8000-000000000001', slug: 'a', key: ['public', 'a.png'], feature_key: 'ai_chat' })
        const res: Response = await handler(req, { params })
        if (route in RAW_REPLY && res.status < 400) return
        if (!(res.headers.get('content-type') ?? '').includes('application/json')) {
          // A binary file: only a successful reply may be one.
          expect(res.status).toBeLessThan(400)
          return
        }
        const body = await res.json()
        if (res.status >= 400) {
          expect(() => errorReply.parse(body), JSON.stringify(body)).not.toThrow()
        } else {
          expect(Object.keys(body), JSON.stringify(body)).toContain('data')
          if (Array.isArray(body.data)) expect(Object.keys(body).sort()).toEqual(['data', 'next_cursor'])
          else expect(Object.keys(body)).toEqual(['data'])
        }
      })
    }
  }
})
