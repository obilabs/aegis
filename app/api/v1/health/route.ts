import { databaseUnavailable, ok } from '@/lib/api-reply'
import { pool } from '@/lib/db'

// Container healthcheck. Ready means the app can reach its database: right
// after a start the pool's first connection can still be pending, and every
// page would fail until it lands. Until then this answers 503, so the compose
// healthcheck (and anything waiting on it) waits for a really ready app.
export async function GET() {
  try {
    await pool.query('SELECT 1')
  } catch {
    return databaseUnavailable()
  }
  return ok({ status: 'ok', timestamp: new Date().toISOString() })
}
