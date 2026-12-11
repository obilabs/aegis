import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { alreadyHoldsMessage, seatsHeldOnService, type HeldSeat } from '@/lib/services'
import { ITEM_CHAIN_SQL } from '@/lib/request-routing'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()
    const { slug } = await params

    const result = await pool.query(`
      SELECT
        ci.id, ci.name, ci.slug, ci.short_description, ci.description,
        ci.icon, ci.image_url, (${ITEM_CHAIN_SQL} <> 'none') AS requires_approval,
        ci.estimated_fulfillment_days, ci.has_cost, ci.cost_amount,
        ci.currency_code, ci.request_form, ci.fulfillment_instructions,
        ci.auto_category, ci.auto_subcategory, ci.application_id,
        sc.name as category_name,
        app.name as application_name, svc.id as service_id, svc.name as service_name
      FROM catalog_items ci
      LEFT JOIN service_categories sc ON ci.category_id = sc.id
      LEFT JOIN applications app ON app.id = ci.application_id AND app.organization_id = ci.organization_id
      LEFT JOIN services svc ON svc.id = app.service_id
      WHERE ci.organization_id = $1
        AND ci.slug = $2
        AND ci.is_active = true
    `, [orgId, slug])

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Catalog item not found' }, { status: 404 })
    }

    // Before submitting, the requester sees the seats they already hold on
    // the application's service (a warning, not a block).
    const item = result.rows[0]
    let held: HeldSeat[] = []
    let requesterName: string | null = null
    if (item.service_id) {
      const me = await pool.query(
        `SELECT c.id, COALESCE(NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email) AS name
           FROM users u JOIN contacts c ON c.id = u.contact_id
          WHERE u.organization_id = $1 AND lower(u.email) = lower($2) LIMIT 1`,
        [orgId, session.user.email],
      )
      if (me.rows[0]) {
        requesterName = me.rows[0].name
        held = await seatsHeldOnService(orgId, me.rows[0].id, item.service_id)
      }
    }

    return NextResponse.json({
      ...item,
      held_seats: held,
      already_holds_message: alreadyHoldsMessage(requesterName, held),
    })
  } catch (error) {
    console.error('Error fetching catalog item:', error)
    return NextResponse.json({ error: 'Failed to fetch catalog item' }, { status: 500 })
  }
}
