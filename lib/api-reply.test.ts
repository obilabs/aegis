/**
 * lib/api-reply.ts answers in the @obilabs/core shapes: errors parse with
 * core's errorReply, lists carry next_cursor and honour limit.
 */
import { describe, expect, it } from 'vitest'
import { NextResponse } from 'next/server'
import { errorReply } from '@obilabs/core'
import { z } from 'zod'
import {
  badRequest, conflict, decodeCursor, encodeCursor, fail, forbidden, guardRefusal, listReply, notFound, ok, pageOf,
  readCoreBody, readListQuery, serverError, tooManyRequests, unauthorized, unavailable, type ListQuery,
} from './api-reply'

// The core list and item shapes, for any row.
const anyList = z.strictObject({ data: z.array(z.unknown()), next_cursor: z.string().nullable() })
const anyItem = z.strictObject({ data: z.unknown() })

function q(url: string): ListQuery {
  const r = readListQuery(new Request(url))
  if (r instanceof NextResponse) throw new Error('expected a list query')
  return r
}

describe('error replies', () => {
  it('every helper answers in core errorReply', async () => {
    const replies = [
      fail(418, 'teapot', 'Short and stout', { spout: true }),
      badRequest('Bad'), unauthorized(), forbidden(), notFound(), conflict('Taken'),
      tooManyRequests(), serverError(), unavailable('Down'),
    ]
    for (const res of replies) {
      expect(res.status).toBeGreaterThanOrEqual(400)
      const body = JSON.parse(JSON.stringify(await res.json()))
      expect(() => errorReply.parse(body)).not.toThrow()
    }
  })

  it('refuses a code that is not snake_case', () => {
    expect(() => fail(400, 'Bad-Code', 'x')).toThrow()
  })

  it('a guard refusal is the error shape under /api/v1', async () => {
    const res = guardRefusal(new Request('https://aegis.example/api/v1/features/x'), 403, 'forbidden', 'Admin access required')
    expect(res.status).toBe(403)
    expect(errorReply.parse(await res.json()).error).toEqual({ code: 'forbidden', message: 'Admin access required' })
  })

  it('a guard refusal keeps the old shape on a route not yet moved', async () => {
    const res = guardRefusal(new Request('https://aegis.example/api/portal/tickets'), 401, 'unauthorized', 'Unauthorized')
    expect(await res.json()).toEqual({ error: 'Unauthorized' })
  })
})

describe('success replies', () => {
  it('ok and created wrap the value in data', async () => {
    expect(anyItem.parse(await ok({ a: 1 }).json())).toEqual({ data: { a: 1 } })
    const res = ok([1], { status: 201 })
    expect(res.status).toBe(201)
  })
})

describe('lists', () => {
  const rows = Array.from({ length: 7 }, (_, i) => i)

  it('defaults to 100 rows, or the route default', () => {
    expect(q('https://x/api/v1/a')).toEqual({ limit: 100, offset: 0 })
    expect(readListQuery(new Request('https://x/api/v1/a'), 20)).toEqual({ limit: 20, offset: 0 })
  })

  it('honours limit and pages with next_cursor to the end', async () => {
    const seen: number[] = []
    let url = 'https://x/api/v1/a?limit=3'
    for (let i = 0; i < 5; i++) {
      const body = anyList.parse(await pageOf(rows, q(url)).json())
      expect(body.data.length).toBeLessThanOrEqual(3)
      seen.push(...(body.data as number[]))
      if (!body.next_cursor) break
      url = `https://x/api/v1/a?limit=3&cursor=${body.next_cursor}`
    }
    expect(seen).toEqual(rows)
  })

  it('the last page has next_cursor null', async () => {
    const body = await listReply([1, 2], { limit: 2, offset: 0 }).json()
    expect(body).toEqual({ data: [1, 2], next_cursor: null })
    const more = await listReply([1, 2, 3], { limit: 2, offset: 4 }).json()
    expect(more.data).toEqual([1, 2])
    expect(decodeCursor(more.next_cursor)).toBe(6)
  })

  it('refuses a bad limit or cursor in the error shape', async () => {
    for (const url of ['https://x/a?limit=0', 'https://x/a?limit=501', 'https://x/a?limit=ten', 'https://x/a?cursor=nope']) {
      const res = readListQuery(new Request(url))
      expect(res).toBeInstanceOf(NextResponse)
      expect((res as NextResponse).status).toBe(400)
      const body = JSON.parse(JSON.stringify(await (res as NextResponse).json()))
      expect(() => errorReply.parse(body)).not.toThrow()
    }
    expect(decodeCursor(encodeCursor(42))).toBe(42)
  })
})

describe('core bodies', () => {
  const post = (body: string) => new Request('https://x/api/v1/features/a', { method: 'PATCH', body })

  it('reads a body that matches the core schema', async () => {
    expect(await readCoreBody(post('{"is_enabled":true}'), 'features.update')).toEqual({ is_enabled: true })
  })

  it('refuses an unknown or camelCase key, and a body that is not JSON', async () => {
    for (const sent of ['{"isEnabled":true}', '{"is_enabled":true,"x":1}', '{"is_enabled":"yes"}', 'not json']) {
      const res = await readCoreBody(post(sent), 'features.update')
      expect(res).toBeInstanceOf(NextResponse)
      expect((res as NextResponse).status).toBe(400)
      const body = JSON.parse(JSON.stringify(await (res as NextResponse).json()))
      expect(() => errorReply.parse(body)).not.toThrow()
    }
  })
})
