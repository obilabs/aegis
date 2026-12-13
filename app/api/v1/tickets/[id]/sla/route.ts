import { auth } from '@/lib/auth'
import { requireTicketAccess } from '@/lib/access'
import { getSlaData, computeSlaActiveSeconds, getSlaRemaining, getSlaHistory } from '@/lib/sla'
import { queryOne } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'

/**
 * GET /api/v1/tickets/[id]/sla
 *
 * Returns full SLA details for a ticket:
 * - Active/paused seconds, target times, breach status
 * - Full timeline of status changes with SLA impact
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const guard = await requireTicketAccess(request, id)
    if (guard instanceof NextResponse) return guard

    // Verify ticket exists and user has access
    const ticket = await queryOne<{ id: string }>(
      `SELECT id FROM tickets WHERE id = $1`,
      [id]
    )
    if (!ticket) {
      return fail(404, 'not_found', 'Ticket not found')
    }

    const slaData = await getSlaData(id)
    if (!slaData) {
      return fail(404, 'not_found', 'SLA data not available')
    }

    const activeSeconds = await computeSlaActiveSeconds(id)
    const responseRemaining = await getSlaRemaining(id, 'response')
    const resolutionRemaining = await getSlaRemaining(id, 'resolution')
    const history = await getSlaHistory(id)

    return ok({
      sla: {
        isPaused: slaData.isPaused,
        pausedAt: slaData.pausedAt,
        totalPausedSeconds: slaData.totalPausedSeconds,
        activeSeconds,
        breached: slaData.breached,
        createdAt: slaData.createdAt,
        response: {
          targetMinutes: slaData.targetResponseMinutes,
          dueAt: slaData.firstResponseDueAt,
          fulfilledAt: slaData.firstResponseAt,
          remainingSeconds: responseRemaining,
        },
        resolution: {
          targetMinutes: slaData.targetResolutionMinutes,
          dueAt: slaData.resolutionDueAt,
          fulfilledAt: slaData.resolvedAt,
          remainingSeconds: resolutionRemaining,
        },
      },
      history: history.map((h) => ({
        id: h.id,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        changedBy: h.changedBy,
        reason: h.reason,
        pausedSecondsAtChange: h.pausedSecondsAtChange,
        wasPaused: h.wasPaused,
        createdAt: h.createdAt,
      })),
    })
  } catch (error) {
    console.error('Error fetching SLA data:', error)
    return fail(500, 'internal_error', 'Failed to fetch SLA data')
  }
}
