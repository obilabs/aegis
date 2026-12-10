import { auth } from '@/lib/auth'
import { requireTicketAccess } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId, getUserId } from '@/lib/org'
import { getClientIp } from '@/lib/audit'
import { addLink, removeLinks } from '@/lib/item-links'
import { fetchTicketAssets, fetchTicketDocuments, fetchTicketKbArticles, DEFAULT_TICKET_LINK_TYPE } from '@/lib/ticket-links'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET /api/portal/tickets/[id]/links
 * Fetch all linked entities for a ticket, grouped by type.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: ticketId } = await params
    const guard = await requireTicketAccess(request, ticketId)
    if (guard instanceof NextResponse) return guard
    const orgId = await getOrgId()

    // Verify ticket exists and belongs to this org
    const ticketCheck = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND organization_id = $2',
      [ticketId, orgId]
    )
    if (ticketCheck.rows.length === 0) {
      return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })
    }

    // Fetch all linked entities in parallel
    const [assetsResult, relationsResult, kbResult, documentsResult] = await Promise.all([
      // Linked assets
      fetchTicketAssets(orgId, ticketId),

      // Linked tickets (via ticket_relations — both directions)
      pool.query(`
        SELECT
          tr.id as link_id,
          tr.relation_type,
          tr.created_at as linked_at,
          'outgoing' as direction,
          t.id,
          t.ticket_number,
          t.prefix,
          t.subject,
          t.priority,
          ts.name as status,
          ts.color as status_color,
          tt.name as type_name
        FROM ticket_relations tr
        JOIN tickets t ON tr.target_ticket_id = t.id
        LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
        LEFT JOIN ticket_types tt ON t.type_id = tt.id
        WHERE tr.source_ticket_id = $1 AND tr.organization_id = $2

        UNION ALL

        SELECT
          tr.id as link_id,
          tr.relation_type,
          tr.created_at as linked_at,
          'incoming' as direction,
          t.id,
          t.ticket_number,
          t.prefix,
          t.subject,
          t.priority,
          ts.name as status,
          ts.color as status_color,
          tt.name as type_name
        FROM ticket_relations tr
        JOIN tickets t ON tr.source_ticket_id = t.id
        LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
        LEFT JOIN ticket_types tt ON t.type_id = tt.id
        WHERE tr.target_ticket_id = $1 AND tr.organization_id = $2

        ORDER BY linked_at DESC
      `, [ticketId, orgId]),

      // Linked KB articles
      fetchTicketKbArticles(orgId, ticketId),

      // Linked documents
      fetchTicketDocuments(orgId, ticketId),
    ])

    return NextResponse.json({
      assets: assetsResult,
      tickets: relationsResult.rows,
      kb_articles: kbResult,
      documents: documentsResult,
    })
  } catch (error) {
    console.error('Error fetching ticket links:', error)
    return NextResponse.json({ error: 'Failed to fetch ticket links' }, { status: 500 })
  }
}

/**
 * POST /api/portal/tickets/[id]/links
 * Add a link between a ticket and another entity.
 * Body: { targetType: 'asset'|'ticket'|'kb_article'|'document', targetId: string, linkType?: string }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: ticketId } = await params
    const guard = await requireTicketAccess(request, ticketId)
    if (guard instanceof NextResponse) return guard
    const orgId = await getOrgId()
    const userId = await getUserId(session.user.email)
    const actor = { userId, ip: getClientIp(request.headers) }
    const ticket = { type: 'ticket' as const, id: ticketId }
    const body = await request.json()

    const { targetType, targetId, linkType } = body

    if (!targetType || !targetId) {
      return NextResponse.json(
        { error: 'targetType and targetId are required' },
        { status: 400 }
      )
    }

    // Verify ticket exists and belongs to this org
    const ticketCheck = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND organization_id = $2',
      [ticketId, orgId]
    )
    if (ticketCheck.rows.length === 0) {
      return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })
    }

    switch (targetType) {
      case 'asset': {
        // Verify asset exists in this org
        const assetCheck = await pool.query(
          'SELECT id FROM assets WHERE id = $1 AND organization_id = $2',
          [targetId, orgId]
        )
        if (assetCheck.rows.length === 0) {
          return NextResponse.json({ error: 'Asset not found' }, { status: 404 })
        }
        await addLink({ orgId, from: ticket, to: { type: 'asset', id: targetId }, actor, onePerPair: true })
        break
      }

      case 'ticket': {
        // Verify target ticket exists in this org
        const targetCheck = await pool.query(
          'SELECT id FROM tickets WHERE id = $1 AND organization_id = $2',
          [targetId, orgId]
        )
        if (targetCheck.rows.length === 0) {
          return NextResponse.json({ error: 'Target ticket not found' }, { status: 404 })
        }
        if (targetId === ticketId) {
          return NextResponse.json({ error: 'Cannot link a ticket to itself' }, { status: 400 })
        }
        const relationType = linkType || 'related'
        await pool.query(
          `INSERT INTO ticket_relations (organization_id, source_ticket_id, target_ticket_id, relation_type, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ON CONSTRAINT ticket_relations_unique DO NOTHING`,
          [orgId, ticketId, targetId, relationType, userId]
        )
        break
      }

      case 'kb_article': {
        // Verify KB article exists in this org
        const kbCheck = await pool.query(
          'SELECT id FROM kb_articles WHERE id = $1 AND organization_id = $2',
          [targetId, orgId]
        )
        if (kbCheck.rows.length === 0) {
          return NextResponse.json({ error: 'KB article not found' }, { status: 404 })
        }
        await addLink({
          orgId, from: ticket, to: { type: 'kb_article', id: targetId },
          role: linkType || DEFAULT_TICKET_LINK_TYPE, actor, onePerPair: true,
        })
        break
      }

      case 'document': {
        // Verify document exists in this org
        const docCheck = await pool.query(
          'SELECT id FROM documents WHERE id = $1 AND organization_id = $2',
          [targetId, orgId]
        )
        if (docCheck.rows.length === 0) {
          return NextResponse.json({ error: 'Document not found' }, { status: 404 })
        }
        await addLink({
          orgId, from: ticket, to: { type: 'document', id: targetId },
          role: linkType || DEFAULT_TICKET_LINK_TYPE, actor, onePerPair: true,
        })
        break
      }

      default:
        return NextResponse.json(
          { error: `Invalid targetType: ${targetType}. Must be one of: asset, ticket, kb_article, document` },
          { status: 400 }
        )
    }

    return NextResponse.json({ success: true }, { status: 201 })
  } catch (error) {
    console.error('Error adding ticket link:', error)
    return NextResponse.json({ error: 'Failed to add link' }, { status: 500 })
  }
}

/**
 * DELETE /api/portal/tickets/[id]/links
 * Remove a link between a ticket and another entity.
 * Body: { targetType: 'asset'|'ticket'|'kb_article'|'document', targetId: string }
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id: ticketId } = await params
    const guard = await requireTicketAccess(request, ticketId, { staffOnly: true })
    if (guard instanceof NextResponse) return guard
    const orgId = await getOrgId()
    // The actor is for the audit row only; a session without an application
    // user (which getUserId rejects) is recorded without one, as before.
    const userId = await getUserId(session.user.email).catch(() => null)
    const actor = { userId, ip: getClientIp(request.headers) }
    const ticket = { type: 'ticket' as const, id: ticketId }
    const body = await request.json()

    const { targetType, targetId } = body

    if (!targetType || !targetId) {
      return NextResponse.json(
        { error: 'targetType and targetId are required' },
        { status: 400 }
      )
    }

    switch (targetType) {
      case 'asset':
        await removeLinks({ orgId, from: ticket, to: { type: 'asset', id: targetId }, actor })
        break

      case 'ticket':
        // Delete in both directions (source→target and target→source)
        await pool.query(
          `DELETE FROM ticket_relations
           WHERE organization_id = $1
             AND ((source_ticket_id = $2 AND target_ticket_id = $3)
               OR (source_ticket_id = $3 AND target_ticket_id = $2))`,
          [orgId, ticketId, targetId]
        )
        break

      case 'kb_article':
        await removeLinks({ orgId, from: ticket, to: { type: 'kb_article', id: targetId }, actor })
        break

      case 'document':
        await removeLinks({ orgId, from: ticket, to: { type: 'document', id: targetId }, actor })
        break

      default:
        return NextResponse.json(
          { error: `Invalid targetType: ${targetType}. Must be one of: asset, ticket, kb_article, document` },
          { status: 400 }
        )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error removing ticket link:', error)
    return NextResponse.json({ error: 'Failed to remove link' }, { status: 500 })
  }
}
