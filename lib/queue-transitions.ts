/**
 * Queue transition helpers.
 *
 * This module is the stable call site for anything that needs to know a
 * ticket's recent escalation history. There are no ticket queues and no
 * queue transitions in Aegis today (no table holds them), so
 * getEscalationContext() answers null without touching the database. The
 * MTP endpoints call it unconditionally: `escalation_context` is nullable in
 * the wire format, and null is what the MTP-side parser expects. When queues
 * are built, this function reads them; nothing else changes.
 */

/**
 * Populated when a ticket was recently escalated INTO the
 * queue where it currently sits. Powers the "🆕 Escalated
 * from Helpdesk Heroes" indicator in receiving MSPs' queue
 * views.
 *
 * Spec: `msp-poller-extension-sla-triage` requirement "List
 * endpoint returns escalation context per recently-escalated
 * ticket." Design D5 in the same spec covers the 7-day
 * window + current-queue-match rules.
 */
export interface EscalationContext {
  from_queue_id: string
  from_queue_name: string
  reason: string | null
  escalated_at: string
  escalated_by_display: string
}

/**
 * The ticket's most recent escalation into its current queue, within the last
 * 7 days, or null. Always null today: there are no queues to escalate between.
 */
export async function getEscalationContext(
  _ticketId: string,
): Promise<EscalationContext | null> {
  return null
}
