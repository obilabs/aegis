/**
 * Daily clean-up of sign-in history (core 0.7.0): ended and expired sessions
 * older than SESSION_HISTORY_DAYS (core_purge_ended_sessions) and throttle
 * counts quiet for longer than their window (core_purge_sign_in_throttles).
 * A live session is never touched.
 */
import { pool } from '@/lib/db'
import { getQueue, QUEUES } from '@/lib/queue'

/** How long an ended session stays in the device history. */
export const SESSION_HISTORY_DAYS = 90

export async function runSignInPurge(): Promise<{ sessions: number; throttles: number }> {
  const s = await pool.query<{ n: number }>(
    `SELECT core_purge_ended_sessions(make_interval(days => $1)) AS n`,
    [SESSION_HISTORY_DAYS],
  )
  const t = await pool.query<{ n: number }>('SELECT core_purge_sign_in_throttles() AS n')
  return { sessions: s.rows[0]?.n ?? 0, throttles: t.rows[0]?.n ?? 0 }
}

/** Register the purge with pg-boss: daily at 2:30 AM UTC. */
export async function registerSignInPurgeJob(): Promise<void> {
  const queue = await getQueue()
  await queue.createQueue(QUEUES.SIGN_IN_PURGE)
  await queue.schedule(QUEUES.SIGN_IN_PURGE, '30 2 * * *', {}, { retryLimit: 3, retryDelay: 300 })
  await queue.work(QUEUES.SIGN_IN_PURGE, { batchSize: 1 }, async () => {
    const r = await runSignInPurge()
    if (r.sessions || r.throttles) {
      console.log(`[sign-in] purged ${r.sessions} old session(s) and ${r.throttles} throttle count(s)`)
    }
  })
}
