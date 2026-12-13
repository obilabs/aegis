import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { hasTriage } from '@/lib/permissions'
import { NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'

/**
 * POST /api/v1/queue/refresh
 *
 * Triggers a full re-score of all open tickets. Requires triage access (lib/roles.ts canTriage).
 */
export async function POST(request: Request) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE email = $1 LIMIT 1`,
      [session.user.email]
    )
    if (!itsmUser) {
      return fail(404, 'not_found', 'User not found')
    }

    const canTriage = await hasTriage(itsmUser.id)
    if (!canTriage) {
      return fail(403, 'forbidden', 'Requires triage access')
    }

    // Enqueue a sweep job
    const { getQueue } = await import('@/lib/queue')
    const queue = await getQueue()
    await queue.send('ticket.triage.sweep', { manual: true, triggeredBy: itsmUser.id })

    return ok({ message: 'Queue refresh triggered' })
  } catch (error) {
    console.error('Error refreshing queue:', error)
    return fail(500, 'internal_error', 'Failed to refresh queue')
  }
}
