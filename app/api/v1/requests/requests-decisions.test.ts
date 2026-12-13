/**
 * The service request routes under /api/v1/requests decide nothing
 * themselves: submit, approve, reject and cancel go through
 * lib/request-decisions.ts (which holds the routing rules of
 * lib/request-routing.ts: no self-approval, stand-ins, IT override with a
 * reason, the chain fixed at submit), and seats through giveSeat. The routes
 * pass the caller and the reason as they are and answer the library's
 * refusal unchanged, in the error shape.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { errorReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000001'
const REQ = '50000000-0000-4000-8000-000000000001'
const ITEM = '60000000-0000-4000-8000-000000000001'
const state = { it: false }

vi.mock('@/lib/access', async () => {
  const actual = await vi.importActual<typeof import('@/lib/access')>('@/lib/access')
  return {
    ...actual,
    requireUser: vi.fn(async () => ({ userId: USER, orgId: ORG, email: 'a@x.test', perms: {}, roleNames: [] })),
  }
})
vi.mock('@/lib/request-routing', async () => {
  const actual = await vi.importActual<typeof import('@/lib/request-routing')>('@/lib/request-routing')
  return { ...actual, isIt: vi.fn(() => state.it) }
})
vi.mock('@/lib/request-decisions', () => ({
  submitRequest: vi.fn(),
  decideRequest: vi.fn(),
  cancelRequest: vi.fn(),
  notifySeatGiven: vi.fn(),
  approvalView: vi.fn(),
  waitingRequests: vi.fn(async () => []),
}))
vi.mock('@/lib/services', async () => {
  const actual = await vi.importActual<typeof import('@/lib/services')>('@/lib/services')
  return { ...actual, giveSeat: vi.fn() }
})
vi.mock('@/lib/fulfillment', () => ({ createFulfillmentTicket: vi.fn() }))
vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (sql: string) => {
      if (/FROM catalog_items/.test(sql)) return { rows: [{ id: ITEM }] }
      if (/person_id AS contact_id/.test(sql)) return { rows: [{ contact_id: 'p1' }] }
      return { rows: [] }
    }),
  },
}))

import { cancelRequest, decideRequest, submitRequest } from '@/lib/request-decisions'
import { giveSeat } from '@/lib/services'

const approve = await import('./[id]/approve/route')
const reject = await import('./[id]/reject/route')
const one = await import('./[id]/route')
const seat = await import('./[id]/seat/route')
const list = await import('./route')

const params = { params: Promise.resolve({ id: REQ }) }
const post = (path: string, body: unknown, method = 'POST') => new NextRequest(`https://aegis.example/api/v1/requests${path}`, {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  state.it = false
})

describe('decisions go through lib/request-decisions.ts', () => {
  it('approve passes the caller and the reason, and answers a refusal unchanged', async () => {
    vi.mocked(decideRequest).mockResolvedValueOnce({ ok: false, status: 403, error: 'You cannot approve your own request' } as never)
    const res = await approve.POST(post(`/${REQ}/approve`, { reason: 'covering' }), params)
    expect(res.status).toBe(403)
    const body = errorReply.parse(await res.json())
    expect(body.error).toEqual({ code: 'forbidden', message: 'You cannot approve your own request' })
    expect(vi.mocked(decideRequest).mock.calls[0][0]).toMatchObject({
      actor: { userId: USER, orgId: ORG }, requestId: REQ, decision: 'approve', reason: 'covering',
    })
  })

  it('approve answers how it was decided', async () => {
    vi.mocked(decideRequest).mockResolvedValueOnce({ ok: true, decidedAs: 'it_override', outcome: 'waiting' } as never)
    const res = await approve.POST(post(`/${REQ}/approve`, { reason: 'away' }), params)
    expect(await res.json()).toEqual({ data: { decided_as: 'it_override', outcome: 'waiting' } })
  })

  it('reject goes through decideRequest with the reason', async () => {
    vi.mocked(decideRequest).mockResolvedValueOnce({ ok: false, status: 400, error: 'A reason is required' } as never)
    const res = await reject.POST(post(`/${REQ}/reject`, {}), params)
    expect(res.status).toBe(400)
    expect(vi.mocked(decideRequest).mock.calls[0][0]).toMatchObject({ decision: 'reject', requestId: REQ })
  })

  it('cancel goes through cancelRequest; any other action is refused', async () => {
    vi.mocked(cancelRequest).mockResolvedValueOnce({ ok: false, status: 403, error: 'You cannot cancel this request' } as never)
    const refused = await one.PATCH(post(`/${REQ}`, { action: 'cancel', reason: 'x' }, 'PATCH'), params)
    expect(refused.status).toBe(403)
    expect(vi.mocked(cancelRequest).mock.calls[0][0]).toMatchObject({ requestId: REQ, reason: 'x' })
    const other = await one.PATCH(post(`/${REQ}`, { action: 'approve' }, 'PATCH'), params)
    expect(other.status).toBe(400)
    expect(decideRequest).not.toHaveBeenCalled()
  })

  it('submit goes through submitRequest as the caller\'s own person', async () => {
    vi.mocked(submitRequest).mockResolvedValueOnce({ ok: true, id: REQ, requestNumber: 7, status: 'pending_approval' } as never)
    const res = await list.POST(post('', { catalog_item_id: ITEM, justification: 'need it' }))
    expect(res.status).toBe(201)
    expect((await res.json()).data).toEqual({ id: REQ, request_number: 7, status: 'pending_approval' })
    expect(vi.mocked(submitRequest).mock.calls[0][0]).toMatchObject({
      requesterContactId: 'p1', catalogItemId: ITEM, justification: 'need it',
    })
  })

  it('a seat is given by IT only, through giveSeat; no free seat asks to confirm', async () => {
    const refused = await seat.POST(post(`/${REQ}/seat`, { license_id: 'l' }), params)
    expect(refused.status).toBe(403)
    expect(giveSeat).not.toHaveBeenCalled()
    state.it = true
    vi.mocked(giveSeat).mockResolvedValueOnce({ ok: false, status: 409, error: 'No seat is free', needsConfirm: true } as never)
    const full = await seat.POST(post(`/${REQ}/seat`, { license_id: 'l' }), params)
    expect(full.status).toBe(409)
    expect((await full.json()).error.code).toBe('needs_confirm')
  })
})

describe('no request route writes a decision itself', () => {
  const dir = __dirname
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = join(d, n)
      if (statSync(f).isDirectory()) walk(f)
      else if (n === 'route.ts') files.push(f)
    }
  }
  walk(dir)

  it('finds the routes', () => {
    expect(files.length).toBeGreaterThanOrEqual(6)
  })

  it('none writes request_approvals or a request status directly', () => {
    const offenders = files.filter(f => {
      const src = readFileSync(f, 'utf8')
      return /request_approvals/i.test(src.replace(/^\s*(\*|\/\/).*$/gm, ''))
        || /UPDATE\s+service_requests\s+SET[^`]*\bstatus\s*=/i.test(src)
        || /INSERT\s+INTO\s+service_requests/i.test(src)
    }).map(f => relative(dir, f).split(sep).join('/'))
    expect(offenders).toEqual([])
  })
})
