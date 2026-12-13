import { toSafeHtml } from '@/lib/article-render'
import { actsAsAccount } from '@/lib/api-auth'
import { badRequest, created, forbidden, listReply, readJson, readListQuery, serverError } from '@/lib/api-reply'
import { apiAuditActor, getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { getUserPermissions } from '@/lib/permissions'
import { readTicketFilters, ticketCaller, ticketWhere } from '@/lib/ticket-list'
import { NextRequest, NextResponse } from 'next/server'

const PRIORITIES = ['low', 'medium', 'high', 'urgent', 'critical']

/**
 * Tickets the caller may see, newest first (lib/ticket-list.ts says who and
 * which). Filters: status (name), base_status, priority, category, search,
 * updated_since; paged with limit and cursor.
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request, 50)
  if (q instanceof NextResponse) return q
  const ctx = await ticketCaller(request, 'tickets:read')
  if (ctx instanceof NextResponse) return ctx

  try {
    const { where, values, next } = await ticketWhere(ctx, readTicketFilters(new URL(request.url)))
    const result = await pool.query(`
      SELECT t.id, t.ticket_number, t.prefix, t.subject, t.description,
        t.priority, t.source, t.created_at, t.updated_at, t.resolved_at,
        ts.name as status, ts.base_status, ts.color as status_color,
        tc.name as category,
        u.name as assigned_to_name, u.email as assigned_to_email,
        -- The name the person goes by; the page adds "(Deleted)" itself.
        CASE WHEN c.id IS NULL THEN NULL
             WHEN c.erased_at IS NOT NULL THEN 'Deleted user'
             ELSE concat_ws(' ', COALESCE(NULLIF(btrim(c.preferred_name), ''), c.first_name), c.last_name) END as contact_name,
        CASE WHEN c.erased_at IS NULL THEN c.email END as contact_email,
        (c.deleted_at IS NOT NULL) as contact_is_deleted,
        COALESCE(t.is_scheduled, false) as is_scheduled,
        t.scheduled_for, t.scheduling_active_from, t.action_date_type, t.lead_time_days
      FROM tickets t
      LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
      LEFT JOIN ticket_categories tc ON t.category_id = tc.id
      LEFT JOIN people c ON t.contact_id = c.id
      LEFT JOIN accounts u ON t.assigned_to = u.id
      WHERE ${where}
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $${next} OFFSET $${next + 1}
    `, [...values, q.limit + 1, q.offset])
    return listReply(result.rows, q)
  } catch (error) {
    console.error('Error listing tickets:', error)
    return serverError('Failed to list tickets')
  }
}

export async function POST(request: NextRequest) {
  const ctx = await ticketCaller(request, 'tickets:write')
  if (ctx instanceof NextResponse) return ctx
  const body = await readJson<Record<string, any>>(request)
  if (body instanceof NextResponse) return body
  const { orgId, userId } = ctx
  const asAccount = actsAsAccount(ctx)

  try {
    const {
      subject, description, priority, category, contact_email,
      type,                    // 'incident' | 'problem' | 'change' | 'service_request'
      risk_level,              // Change Request: low/medium/high
      implementation_plan,     // Change Request
      rollback_plan,           // Change Request
      scheduled_start,         // Change Request
      scheduled_end,           // Change Request
      change_type,             // Change Request: 'standard' | 'normal' | 'emergency'
      change_areas,            // Change Request: string[] (Infrastructure, Application, etc.)
      related_ticket_ids,      // Problem: linked incident IDs
      impact,                  // Problem: impact description
      action_date_type,        // Scheduling: 'complete_by' | 'scheduled_for'
      scheduled_for,           // Scheduling: future date when work should happen
      lead_time_days,          // Scheduling: days before scheduled_for to surface (1-30)
    } = body

    if (!subject || !description) return badRequest('Subject and description are required')
    if (priority && !PRIORITIES.includes(priority)) {
      return badRequest(`priority must be one of: ${PRIORITIES.join(', ')}`)
    }

    const typeName = type || 'incident'

    // Change Requests and Problems are staff only for a caller acting as one
    // person. Uses the application role (ticket_access / admin:full).
    if (asAccount && (typeName === 'change' || typeName === 'problem')) {
      const perms = await getUserPermissions(userId)
      if (!perms.adminAccess && perms.ticketAccess === 'own') {
        return forbidden('Only technicians and administrators can create this ticket type')
      }
    }

    const typeMap: Record<string, string> = {
      incident: 'Incident',
      problem: 'Problem',
      change: 'Change Request',
      service_request: 'Service Request',
    }
    const typeResult = await pool.query(
      'SELECT id, requires_approval, default_priority FROM ticket_types WHERE organization_id = $1 AND name = $2 LIMIT 1',
      [orgId, typeMap[typeName] || 'Incident']
    )
    const ticketType = typeResult.rows[0]
    const typeId = ticketType?.id || null

    let categoryId = null
    if (typeName === 'change' && change_type) {
      // Map change_type to seeded ticket category (Standard Change, Normal Change, Emergency Change)
      const changeTypeMap: Record<string, string> = {
        standard: 'Standard Change',
        normal: 'Normal Change',
        emergency: 'Emergency Change',
      }
      const changeCategoryName = changeTypeMap[change_type]
      if (changeCategoryName) {
        const catResult = await pool.query(
          'SELECT id FROM ticket_categories WHERE organization_id = $1 AND LOWER(name) = LOWER($2)',
          [orgId, changeCategoryName]
        )
        categoryId = catResult.rows[0]?.id || null
      }
    }
    if (!categoryId && category) {
      const catResult = await pool.query(
        'SELECT id FROM ticket_categories WHERE organization_id = $1 AND LOWER(name) = LOWER($2)',
        [orgId, category]
      )
      categoryId = catResult.rows[0]?.id || null
    }

    // Build custom_fields for type-specific data
    const customFields: Record<string, unknown> = {}
    let requiresApproval = !!ticketType?.requires_approval
    if (typeName === 'change') {
      if (change_type) customFields.change_type = change_type
      if (change_areas?.length) customFields.change_areas = change_areas
      customFields.risk_level = risk_level || (change_type === 'emergency' ? 'high' : change_type === 'normal' ? 'medium' : 'low')
      if (implementation_plan) customFields.implementation_plan = implementation_plan
      if (rollback_plan) customFields.rollback_plan = rollback_plan
      if (scheduled_start) customFields.scheduled_start = scheduled_start
      if (scheduled_end) customFields.scheduled_end = scheduled_end
      // Standard = no approval, Normal/Emergency = requires approval
      if (ticketType && change_type === 'standard') requiresApproval = false
      else if (ticketType && (change_type === 'normal' || change_type === 'emergency')) requiresApproval = true
    }
    if (typeName === 'problem') {
      if (related_ticket_ids?.length) customFields.related_ticket_ids = related_ticket_ids
      if (impact) customFields.impact = impact
    }

    // If the type requires approval → "Pending Approval", otherwise the default ("New")
    let statusId = null
    if (requiresApproval) {
      const approvalStatus = await pool.query(
        `SELECT id FROM ticket_statuses WHERE organization_id = $1 AND name = 'Pending Approval' LIMIT 1`,
        [orgId]
      )
      statusId = approvalStatus.rows[0]?.id || null
    }
    if (!statusId) {
      const defaultStatus = await pool.query(
        'SELECT id FROM ticket_statuses WHERE organization_id = $1 AND is_default = true LIMIT 1',
        [orgId]
      )
      statusId = defaultStatus.rows[0]?.id || null
    }

    // The contact: the email given, or the caller's own when acting as a person.
    let contactId = null
    let lookupEmail: string | null = contact_email || null
    if (!lookupEmail && asAccount) {
      const me = await pool.query('SELECT email FROM accounts WHERE id = $1', [userId])
      lookupEmail = me.rows[0]?.email ?? null
    }
    if (lookupEmail) {
      const contactResult = await pool.query(
        'SELECT id FROM people WHERE organization_id = $1 AND email = $2 ORDER BY deleted_at NULLS FIRST LIMIT 1',
        [orgId, lookupEmail]
      )
      contactId = contactResult.rows[0]?.id || null
    }

    const resolvedPriority = priority || ticketType?.default_priority || 'medium'
    // Values of the request_category enum ('change_request', not 'change').
    const requestCategory = typeName === 'change' ? 'change_request' : typeName === 'problem' ? 'problem' : typeName === 'service_request' ? 'service_request' : 'incident'

    const resolvedActionDateType = action_date_type || 'complete_by'
    let resolvedScheduledFor = null
    let resolvedLeadTimeDays = 3
    if (resolvedActionDateType === 'scheduled_for') {
      if (!scheduled_for) return badRequest('scheduled_for is required when action_date_type is scheduled_for')
      const scheduledDate = new Date(scheduled_for)
      if (isNaN(scheduledDate.getTime()) || scheduledDate <= new Date()) {
        return badRequest('scheduled_for must be a valid future date')
      }
      resolvedScheduledFor = scheduledDate.toISOString()
      if (lead_time_days !== undefined) {
        resolvedLeadTimeDays = parseInt(lead_time_days, 10)
        if (isNaN(resolvedLeadTimeDays) || resolvedLeadTimeDays < 1 || resolvedLeadTimeDays > 30) {
          return badRequest('lead_time_days must be between 1 and 30')
        }
      }
    }

    // A session raises a ticket from the portal; a key says where from.
    const source = ctx.authMethod === 'session' ? 'portal' : (typeof body.source === 'string' && body.source) || 'api'

    const result = await pool.query(`
      INSERT INTO tickets (
        organization_id, subject, description, priority, type_id,
        status_id, category_id, contact_id, created_by, source,
        request_category, custom_fields,
        action_date_type, scheduled_for, lead_time_days
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING id, ticket_number, prefix, created_at
    `, [
      orgId,
      subject,
      // Rich text: sanitized on write (and again at render via <SafeHtml>).
      toSafeHtml(description),
      resolvedPriority,
      typeId,
      statusId,
      categoryId,
      contactId,
      userId,
      source,
      requestCategory,
      Object.keys(customFields).length > 0 ? JSON.stringify(customFields) : '{}',
      resolvedActionDateType,
      resolvedScheduledFor,
      resolvedLeadTimeDays,
    ])
    const ticket = result.rows[0]
    const reference = `${ticket.prefix}-${ticket.ticket_number}`

    // Problem → Incident links
    if (typeName === 'problem' && related_ticket_ids?.length) {
      try {
        for (const relatedId of related_ticket_ids) {
          await pool.query(
            `INSERT INTO ticket_relations (organization_id, source_ticket_id, target_ticket_id, relation_type, created_by)
             VALUES ($1, $2, $3, 'caused_by', $4)
             ON CONFLICT ON CONSTRAINT ticket_relations_unique DO NOTHING`,
            [orgId, ticket.id, relatedId, userId]
          )
        }
      } catch {
        // Relation creation failure shouldn't block ticket creation
      }
    }

    try {
      const { queueEmbeddingJob } = await import('@/lib/queue')
      await queueEmbeddingJob('tickets', ticket.id, orgId)
    } catch {
      // Embedding queue failure shouldn't block ticket creation
    }
    try {
      const { queueTriageJob } = await import('@/lib/triage-worker')
      await queueTriageJob(ticket.id, orgId, 'ticket_created')
    } catch {
      // Triage queue failure shouldn't block ticket creation
    }

    logAudit({
      orgId,
      actor: apiAuditActor(ctx, request.headers),
      action: 'ticket.create', actionCategory: 'create',
      entityType: 'ticket', entityId: ticket.id,
      entityName: `${reference} ${subject}`,
      newValues: { subject, priority: resolvedPriority, type: typeName, category, source },
      actorIp: getClientIp(request.headers),
    })

    try {
      if (contact_email) {
        const { sendTicketNotification } = await import('@/lib/email-queue')
        await sendTicketNotification({
          to: contact_email,
          ticketNumber: reference,
          ticketSubject: subject,
          action: 'created',
          ticketId: ticket.id,
        })
      }
    } catch {
      // Email failure should not block ticket creation
    }

    return created({
      id: ticket.id,
      ticket_number: ticket.ticket_number,
      prefix: ticket.prefix,
      reference,
      created_at: ticket.created_at,
    })
  } catch (error) {
    console.error('Error creating ticket:', error)
    return serverError('Failed to create ticket')
  }
}
