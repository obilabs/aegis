/**
 * Browser side of the /api/v1 reply shapes (lib/api-reply.ts):
 *
 *   const features = await api<Feature[]>('/api/v1/features')
 *   await api('/api/v1/features/ai_chat', { method: 'PATCH', json: { is_enabled: true } })
 *
 * `api` returns `data`; a non-2xx reply throws ApiError carrying the error
 * shape's `code`, `message` and `details`. `apiPage` returns one page of a
 * list with its `next_cursor`; `apiAll` follows `next_cursor` to the end.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export interface ApiInit extends Omit<RequestInit, 'body'> {
  /** Sent as the JSON body. */
  json?: unknown
  body?: BodyInit | null
}

/** The message of an error reply, whatever it holds, or `fallback`. */
export function errorMessage(body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error
  if (typeof error === 'string' && error) return error
  const message = (error as { message?: unknown } | undefined)?.message
  return typeof message === 'string' && message ? message : fallback
}

/** The message to show for anything `api` threw. */
export function messageOf(err: unknown, fallback = 'Something went wrong.'): string {
  return err instanceof Error && err.message ? err.message : fallback
}

async function send(path: string, init: ApiInit = {}): Promise<unknown> {
  const { json, headers, ...rest } = init
  const res = await fetch(path, {
    ...rest,
    headers: json === undefined ? headers : { 'Content-Type': 'application/json', ...(headers as Record<string, string>) },
    body: json === undefined ? rest.body : JSON.stringify(json),
  })
  if (res.status === 204) return undefined
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON: reported below as a failed request.
  }
  if (!res.ok) {
    const error = (body as { error?: { code?: unknown; details?: unknown } } | null)?.error
    const code = typeof error === 'object' && error && typeof error.code === 'string' ? error.code : 'http_' + res.status
    throw new ApiError(res.status, code, errorMessage(body, `Request failed (${res.status}).`), error && typeof error === 'object' ? error.details : undefined)
  }
  if (body === null || typeof body !== 'object' || !('data' in body)) {
    throw new ApiError(res.status, 'bad_reply', 'The server sent a reply this page cannot read.')
  }
  return body
}

/** `data` of a `{ data }` reply. */
export async function api<T = unknown>(path: string, init?: ApiInit): Promise<T> {
  const body = await send(path, init)
  return (body as { data: T } | undefined)?.data as T
}

/** One page of a list reply. */
export async function apiPage<T = unknown>(path: string, init?: ApiInit): Promise<{ data: T[]; next_cursor: string | null }> {
  const body = (await send(path, init)) as { data: T[]; next_cursor?: string | null }
  return { data: body.data, next_cursor: body.next_cursor ?? null }
}

/** Every row of a list, following `next_cursor`. */
export async function apiAll<T = unknown>(path: string, init?: ApiInit): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | null = null
  do {
    const url: string = cursor ? `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : path
    const page: { data: T[]; next_cursor: string | null } = await apiPage<T>(url, init)
    rows.push(...page.data)
    cursor = page.next_cursor
  } while (cursor)
  return rows
}
