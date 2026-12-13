/**
 * The reply shapes of every /api/v1 route (@obilabs/core):
 *
 *   success  { data }                     ok(), created()
 *   list     { data: [...], next_cursor }  listReply(), after readListQuery()
 *   error    { error: { code, message, details? } }   fail() and the shorthands
 *
 * A route under app/api/v1 replies only through these (lib/api-v1-replies.test.ts
 * fails on a bare NextResponse.json). Core endpoints read their body with
 * readCoreBody(), which runs parseCoreBody from @obilabs/core. Binary files and
 * the OpenAPI document are the only replies that are not JSON in this shape.
 *
 * The browser side is lib/api-client.ts.
 */
import { NextResponse } from 'next/server'
import { CoreShapeError, parseCoreBody, type CoreBody, type CORE_ENDPOINTS } from '@obilabs/core'
import { isDatabaseUnavailable } from '@/lib/db-availability'

type Init = { status?: number; headers?: Record<string, string> }

/** `{ data }`, 200 unless told otherwise. */
export function ok<T>(data: T, init: Init = {}): NextResponse {
  return NextResponse.json({ data }, { status: init.status ?? 200, headers: init.headers })
}

/** `{ data }` with 201 Created. */
export function created<T>(data: T, init: Init = {}): NextResponse {
  return ok(data, { ...init, status: 201 })
}

/** 204, no body. */
export function noContent(): NextResponse {
  return new NextResponse(null, { status: 204 })
}

/**
 * Every error reply: `{ error: { code, message, details? } }`. `code` is a
 * stable snake_case word a client may branch on; `message` is for people.
 */
export function fail(status: number, code: string, message: string, details?: unknown, init: Init = {}): NextResponse {
  if (!/^[a-z][a-z0-9_]*$/.test(code)) throw new Error(`error code must be snake_case: ${code}`)
  const error = details === undefined ? { code, message } : { code, message, details }
  return NextResponse.json({ error }, { status, headers: init.headers })
}

/**
 * A refusal whose status is decided at run time (a shared lib returns
 * `{ status, message }`): the code is the usual one for that status.
 */
export function refuse(status: number, message: string, details?: unknown): NextResponse {
  return fail(status, CODE_BY_STATUS[status] ?? (status >= 500 ? 'internal_error' : 'invalid_request'), message, details)
}

export const badRequest = (message: string, details?: unknown) => fail(400, 'invalid_request', message, details)
export const unauthorized = (message = 'Sign in to continue.') => fail(401, 'unauthorized', message)
export const forbidden = (message = 'You do not have access to this.') => fail(403, 'forbidden', message)
export const notFound = (message = 'Not found.') => fail(404, 'not_found', message)
export const conflict = (message: string, details?: unknown) => fail(409, 'conflict', message, details)
export const tooManyRequests = (message = 'Too many requests. Try again shortly.', init: Init = {}) =>
  fail(429, 'rate_limited', message, undefined, init)
export const unavailable = (message: string) => fail(503, 'unavailable', message)

/** The reply when no database connection could be had: 503, try again shortly. */
export const databaseUnavailable = () =>
  fail(503, 'unavailable', 'The service is busy. Try again shortly.', undefined, { headers: { 'Retry-After': '5' } })

/**
 * A 500 for an unexpected failure. Pass the caught error as `cause`: when it
 * only says no database connection could be had (lib/db-availability.ts),
 * the reply is the 503 above instead, so the caller retries.
 */
export function serverError(message = 'Something went wrong.', cause?: unknown): NextResponse {
  if (cause !== undefined && isDatabaseUnavailable(cause)) return databaseUnavailable()
  return fail(500, 'internal_error', message)
}

// ---------------------------------------------------------------------------
// Lists: `limit` and `cursor` (core listQuery), `next_cursor` in the reply.
// ---------------------------------------------------------------------------

export const DEFAULT_LIMIT = 100
export const MAX_LIMIT = 500

export interface ListQuery {
  limit: number
  /** Rows to skip: the decoded cursor. */
  offset: number
}

/** The cursor is opaque to clients: a base64url offset. */
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`).toString('base64url')
}

export function decodeCursor(cursor: string): number | null {
  const m = /^o:(\d+)$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'))
  return m ? Number(m[1]) : null
}

/**
 * Reads `limit` (1..500, default 100 or the route's own) and `cursor` from
 * the query string. A bad value is a 400 in the error shape.
 */
export function readListQuery(request: Request, defaultLimit = DEFAULT_LIMIT): ListQuery | NextResponse {
  const params = new URL(request.url).searchParams
  const rawLimit = params.get('limit')
  let limit = defaultLimit
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > MAX_LIMIT) {
      return badRequest(`limit must be a whole number from 1 to ${MAX_LIMIT}.`)
    }
    limit = Number(rawLimit)
  }
  const rawCursor = params.get('cursor')
  let offset = 0
  if (rawCursor) {
    const decoded = decodeCursor(rawCursor)
    if (decoded === null) return badRequest('cursor is not one this server issued.')
    offset = decoded
  }
  return { limit, offset }
}

/**
 * The list reply for rows read with `LIMIT q.limit + 1 OFFSET q.offset`: the
 * extra row only says there is another page and is not returned.
 */
export function listReply<T>(rows: T[], q: ListQuery): NextResponse {
  const more = rows.length > q.limit
  return NextResponse.json({
    data: more ? rows.slice(0, q.limit) : rows,
    next_cursor: more ? encodeCursor(q.offset + q.limit) : null,
  })
}

/** One page of a list already in memory. */
export function pageOf<T>(all: T[], q: ListQuery): NextResponse {
  return listReply(all.slice(q.offset, q.offset + q.limit + 1), q)
}

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

/** The JSON body, or a 400 when it is missing or not JSON. */
export async function readJson<T = Record<string, unknown>>(request: Request): Promise<T | NextResponse> {
  try {
    return (await request.json()) as T
  } catch {
    return badRequest('The request body must be JSON.')
  }
}

type EndpointsWithBody = {
  [K in keyof typeof CORE_ENDPOINTS]: (typeof CORE_ENDPOINTS)[K] extends { body: unknown } ? K : never
}[keyof typeof CORE_ENDPOINTS]

/**
 * A core endpoint's body, strict-parsed with parseCoreBody. An unknown key, a
 * camelCase field or a wrong type is a 400 listing every problem in `details`.
 */
export async function readCoreBody<K extends EndpointsWithBody>(
  request: Request,
  endpoint: K,
): Promise<CoreBody<K> | NextResponse> {
  const raw = await readJson<unknown>(request)
  if (raw instanceof NextResponse) return raw
  try {
    return parseCoreBody(endpoint, raw)
  } catch (err) {
    if (err instanceof CoreShapeError) {
      return badRequest(
        'The request body does not match this endpoint.',
        err.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
      )
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// Shared guards (lib/access.ts, lib/require-admin.ts, lib/first-run-guard.ts)
// ---------------------------------------------------------------------------

/**
 * The refusal a shared guard returns. Under /api/v1 it is the error shape;
 * routes not yet moved to /api/v1 (portal, settings) still get the old
 * `{ error: '<message>' }` their pages read. The old branch goes when the
 * last of them moves (lib/api-route-location.test.ts lists them).
 */
export function guardRefusal(request: Request, status: number, code: string, message: string): NextResponse {
  let path = ''
  try {
    path = new URL(request.url).pathname
  } catch {
    // No usable URL: answer in the current shape.
    return fail(status, code, message)
  }
  if (!path.startsWith('/api/') || path.startsWith('/api/v1/')) return fail(status, code, message)
  return NextResponse.json({ error: message }, { status })
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'invalid_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found',
  409: 'conflict', 412: 'precondition_failed', 429: 'rate_limited', 503: 'unavailable',
}

/**
 * A refusal from `validateApiRequest` / `requireScope` in the error shape.
 * Those two also serve the MTP endpoints, whose replies keep their own shape
 * (wire contract), so a v1 handler on core shapes converts here: the old
 * `error` word becomes the code, the remaining fields the details.
 */
export async function asCoreError(res: Response): Promise<NextResponse> {
  let body: Record<string, unknown> = {}
  try {
    body = (await res.clone().json()) as Record<string, unknown>
  } catch {
    // No JSON body: the status alone.
  }
  const raw = typeof body.error === 'string' ? body.error : ''
  const isCode = /^[a-z][a-z0-9_-]*$/.test(raw)
  const code = isCode ? raw.replace(/-/g, '_') : (CODE_BY_STATUS[res.status] ?? 'error')
  const message = typeof body.message === 'string' ? body.message : (!isCode && raw) || 'Request refused.'
  const { error: _e, message: _m, ...rest } = body
  const retry = res.headers.get('retry-after')
  return fail(res.status, code, message, Object.keys(rest).length ? rest : undefined, retry ? { headers: { 'Retry-After': retry } } : {})
}

/**
 * A refusal a library returned as `{ status, error }` (lib/request-decisions.ts,
 * lib/services.ts) in the error shape, its code taken from the status.
 */
export function refusalOf(r: { status: number; error: string }): NextResponse {
  return fail(r.status, CODE_BY_STATUS[r.status] ?? (r.status >= 500 ? 'internal_error' : 'error'), r.error)
}
