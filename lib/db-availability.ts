/**
 * How long a request waits for a database connection, and how a "could not
 * get a connection" error is told apart from a real failure. No database
 * import, so route tests that mock `@/lib/db` still load it.
 */

/**
 * Wait for a free connection from the pool (lib/db.ts, and pg-boss in
 * lib/queue.ts). 2 s was too short: under a busy run every connection was
 * in use for a moment and requests failed with 500s. 10 s rides out a burst;
 * a database that is really down still fails within a request's lifetime.
 */
export const DB_CONNECT_TIMEOUT_MS = 10_000

/** Postgres refusing new connections: too many clients, starting or shutting down. */
const UNAVAILABLE_SQLSTATES = new Set(['53300', '57P01', '57P02', '57P03'])
const UNAVAILABLE_NODE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'])

/**
 * True when the error says no connection could be had (pool wait timed out,
 * database refusing or unreachable), not that the query itself was wrong.
 * Such a request is answered 503 so the caller tries again.
 */
export function isDatabaseUnavailable(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const { code, message } = err as { code?: unknown; message?: unknown }
  if (typeof code === 'string' && (UNAVAILABLE_SQLSTATES.has(code) || UNAVAILABLE_NODE_CODES.has(code))) return true
  return typeof message === 'string' &&
    /timeout exceeded when trying to connect|connection terminated due to connection timeout/i.test(message)
}
