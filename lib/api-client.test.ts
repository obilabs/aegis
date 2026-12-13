/**
 * lib/api-client.ts reads `data` and the error shape, so a page calling a
 * moved route changes one line.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, apiAll, apiPage, ApiError, errorMessage } from './api-client'

function reply(status: number, body: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('api', () => {
  it('returns data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { data: { a: 1 } })))
    expect(await api('/api/v1/x')).toEqual({ a: 1 })
  })

  it('sends json as the body with the content type', async () => {
    const fetchMock = vi.fn(async () => reply(200, { data: null }))
    vi.stubGlobal('fetch', fetchMock)
    await api('/api/v1/x', { method: 'PATCH', json: { is_enabled: true } })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.body).toBe('{"is_enabled":true}')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  it('throws ApiError with the code, message and details of an error reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(409, { error: { code: 'conflict', message: 'Taken', details: { k: 1 } } })))
    const err = await api('/api/v1/x').catch(e => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 409, code: 'conflict', message: 'Taken', details: { k: 1 } })
  })

  it('reads an old string error too (routes not yet moved)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(403, { error: 'Admin access required' })))
    await expect(api('/api/portal/x')).rejects.toMatchObject({ status: 403, code: 'http_403', message: 'Admin access required' })
  })

  it('refuses a 200 without data instead of returning undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { features: [] })))
    await expect(api('/api/v1/x')).rejects.toMatchObject({ code: 'bad_reply' })
  })

  it('a 204 is undefined', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(204, undefined)))
    expect(await api('/api/v1/x', { method: 'DELETE' })).toBeUndefined()
  })
})

describe('lists', () => {
  it('apiPage returns one page and its cursor', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply(200, { data: [1, 2], next_cursor: 'c' })))
    expect(await apiPage('/api/v1/x')).toEqual({ data: [1, 2], next_cursor: 'c' })
  })

  it('apiAll follows next_cursor to the end', async () => {
    const pages: Record<string, unknown> = {
      '/api/v1/x?limit=2': { data: [1, 2], next_cursor: 'p2' },
      '/api/v1/x?limit=2&cursor=p2': { data: [3, 4], next_cursor: 'p3' },
      '/api/v1/x?limit=2&cursor=p3': { data: [5], next_cursor: null },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => reply(200, pages[url])))
    expect(await apiAll('/api/v1/x?limit=2')).toEqual([1, 2, 3, 4, 5])
  })
})

describe('errorMessage', () => {
  it('reads either error shape, else the fallback', () => {
    expect(errorMessage({ error: { code: 'x', message: 'New' } }, 'f')).toBe('New')
    expect(errorMessage({ error: 'Old' }, 'f')).toBe('Old')
    expect(errorMessage({}, 'f')).toBe('f')
    expect(errorMessage(null, 'f')).toBe('f')
  })
})
