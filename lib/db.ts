import { Pool } from 'pg'
import { DB_CONNECT_TIMEOUT_MS } from '@/lib/db-availability'

// Database connection pool. A request waits up to DB_CONNECT_TIMEOUT_MS for a
// free connection (see lib/db-availability.ts for why 10 s, and how routes
// answer 503 when none comes).
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: DB_CONNECT_TIMEOUT_MS,
})

export async function query<T = any>(text: string, params?: any[]): Promise<T[]> {
  const result = await pool.query(text, params)
  return result.rows as T[]
}

export async function queryOne<T = any>(text: string, params?: any[]): Promise<T | null> {
  const rows = await query<T>(text, params)
  return rows[0] || null
}

export { pool }
