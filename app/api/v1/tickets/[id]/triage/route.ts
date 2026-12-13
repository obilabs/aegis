import { auth } from '@/lib/auth'
import { requireTicketAccess } from '@/lib/access'
import { queryOne } from '@/lib/db'
import { hasTriage } from '@/lib/permissions'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok } from '@/lib/api-reply'

/**
 * GET /api/v1/tickets/[id]/triage
 *
 * Returns the current queue score for a ticket. Available to any authenticated user.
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
    const guard = await requireTicketAccess(request, id, { staffOnly: true })
    if (guard instanceof NextResponse) return guard

    const currentScore = await queryOne<{
      action_state: string
      confidence: string
      base_score: number
      reasoning: string
      scored_at: Date
      last_scored_by: string
      priority_weight: number
      sla_urgency: number
      action_boost: number
      wait_time_factor: number
      customer_impact: number
    }>(
      `SELECT action_state, confidence, base_score, reasoning, scored_at, last_scored_by,
              priority_weight, sla_urgency, action_boost, wait_time_factor, customer_impact
       FROM ticket_queue_scores WHERE ticket_id = $1`,
      [id]
    )

    if (!currentScore) {
      return ok({ score: null })
    }

    return ok({
      score: {
        actionState: currentScore.action_state,
        confidence: parseFloat(currentScore.confidence),
        baseScore: currentScore.base_score,
        reasoning: currentScore.reasoning,
        scoredAt: currentScore.scored_at,
        scoredBy: currentScore.last_scored_by,
        factors: {
          priorityWeight: currentScore.priority_weight,
          slaUrgency: currentScore.sla_urgency,
          actionBoost: currentScore.action_boost,
          waitTimeFactor: currentScore.wait_time_factor,
          customerImpact: currentScore.customer_impact,
        },
      },
    })
  } catch (error) {
    console.error('Error fetching triage score:', error)
    return fail(500, 'internal_error', 'Failed to fetch triage score')
  }
}

/**
 * POST /api/v1/tickets/[id]/triage
 *
 * Manually trigger triage scoring for a ticket. Requires triage access (lib/roles.ts canTriage).
 * Returns the current queue score immediately (job runs async).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const guard = await requireTicketAccess(request, id, { staffOnly: true })
    if (guard instanceof NextResponse) return guard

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

    // Get ticket org
    const ticket = await queryOne<{ organization_id: string }>(
      `SELECT organization_id FROM tickets WHERE id = $1`,
      [id]
    )
    if (!ticket) {
      return fail(404, 'not_found', 'Ticket not found')
    }

    // Enqueue triage job
    const { queueTriageJob } = await import('@/lib/triage-worker')
    await queueTriageJob(id, ticket.organization_id, 'manual')

    // Return current score if exists
    const currentScore = await queryOne<{
      action_state: string
      confidence: string
      base_score: number
      reasoning: string
      scored_at: Date
      last_scored_by: string
    }>(
      `SELECT action_state, confidence, base_score, reasoning, scored_at, last_scored_by
       FROM ticket_queue_scores WHERE ticket_id = $1`,
      [id]
    )

    return ok({ message: 'Triage job queued',
      currentScore: currentScore
        ? {
            actionState: currentScore.action_state,
            confidence: parseFloat(currentScore.confidence),
            baseScore: currentScore.base_score,
            reasoning: currentScore.reasoning,
            scoredAt: currentScore.scored_at,
            scoredBy: currentScore.last_scored_by,
          }
        : null,
    })
  } catch (error) {
    console.error('Error triggering triage:', error)
    return fail(500, 'internal_error', 'Failed to trigger triage')
  }
}
