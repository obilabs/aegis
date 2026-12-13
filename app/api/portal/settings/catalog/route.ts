import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireAdmin } from '@/lib/require-admin'
import { ITEM_CHAIN_SQL, REQUIRES_APPROVAL_MOVED, isApprovalChain } from '@/lib/request-routing'
import { NextRequest, NextResponse } from 'next/server'
import { CATALOG_OWNER_MOVED, isOrgApplication } from '@/lib/item-links'
import { roleTrackedSql } from '@/lib/people-role-settings'

/**
 * GET all catalog items for admin management (including inactive).
 * POST to create a new catalog item.
 */
export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT
        ci.id, ci.name, ci.slug, ci.short_description, ci.description,
        ci.icon, ci.display_order, ci.is_active, ci.approval_chain,
        ${ITEM_CHAIN_SQL} AS effective_approval_chain,
        ci.request_form, ci.estimated_fulfillment_days, ci.fulfillment_instructions,
        ci.auto_category, ci.auto_subcategory, ci.application_id, ci.category_id,
        ci.created_at,
        sc.name as category_name,
        app.name as application_name,
        o.name as owner_name,
        o.former as owner_is_former
      FROM catalog_items ci
      LEFT JOIN service_categories sc ON ci.category_id = sc.id
      LEFT JOIN applications app ON app.id = ci.application_id AND app.organization_id = ci.organization_id
      -- The item's own owner is a catalog_item_owner link to a contact (migration 110),
      -- shown only while the role is tracked (Settings > People roles).
      LEFT JOIN LATERAL (
        SELECT NULLIF(btrim(concat_ws(' ', oc.first_name, oc.last_name)), '') as name,
               (oc.deleted_at IS NOT NULL) as former
          FROM item_links il
          JOIN people oc ON oc.id = il.b_id
          LEFT JOIN aegis_organization_details org ON org.organization_id = il.organization_id
         WHERE il.organization_id = ci.organization_id AND il.a_type = 'catalog_item'
           AND il.a_id = ci.id AND il.b_type = 'contact' AND il.role = 'catalog_item_owner'
           AND ${roleTrackedSql('org.settings', 'il.role')}
         LIMIT 1
      ) o ON true
      WHERE ci.organization_id = $1
      ORDER BY ci.display_order ASC, ci.name ASC
    `, [orgId])

    // Also get categories for the form dropdown
    const categories = await pool.query(
      `SELECT id, name FROM service_categories WHERE organization_id = $1 ORDER BY display_order ASC, name ASC`,
      [orgId]
    )

    return NextResponse.json({
      items: result.rows,
      categories: categories.rows,
    })
  } catch (error) {
    console.error('Error fetching catalog items:', error)
    return NextResponse.json({ error: 'Failed to fetch catalog items' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    if (admin instanceof NextResponse) return admin

    const orgId = admin.orgId
    const body = await request.json()

    const {
      name, slug, short_description, description, icon,
      category_id, request_form,
      estimated_fulfillment_days, fulfillment_instructions,
      auto_category, auto_subcategory, application_id,
      display_order,
    } = body
    const approvalChain = body.approval_chain ?? null
    if (approvalChain !== null && !isApprovalChain(approvalChain)) {
      return NextResponse.json({ error: 'Unknown approval setting' }, { status: 400 })
    }
    if (body.requires_approval !== undefined) return NextResponse.json({ error: REQUIRES_APPROVAL_MOVED }, { status: 400 })

    if (!name?.trim()) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    }
    if (body.owner_id !== undefined) return NextResponse.json({ error: CATALOG_OWNER_MOVED }, { status: 400 })
    if (application_id && !(await isOrgApplication(orgId, application_id))) {
      return NextResponse.json({ error: 'Application not found' }, { status: 400 })
    }

    // Generate slug if not provided
    const itemSlug = slug?.trim() || name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')

    // Check for duplicate slug
    const existing = await pool.query(
      `SELECT id FROM catalog_items WHERE organization_id = $1 AND slug = $2`,
      [orgId, itemSlug]
    )
    if (existing.rows.length > 0) {
      return NextResponse.json({ error: 'A catalog item with this slug already exists' }, { status: 409 })
    }

    const result = await pool.query(`
      INSERT INTO catalog_items (
        organization_id, name, slug, short_description, description, icon,
        category_id, approval_chain, request_form,
        estimated_fulfillment_days, fulfillment_instructions,
        auto_category, auto_subcategory, application_id,
        display_order, is_active, item_type
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, true, $16)
      RETURNING id
    `, [
      orgId, name.trim(), itemSlug,
      short_description || null, description || null, icon || null,
      category_id || null, approvalChain,
      JSON.stringify(request_form || []),
      estimated_fulfillment_days || null, fulfillment_instructions || null,
      auto_category || null, auto_subcategory || null,
      application_id || null,
      display_order ?? 0,
      'service_request',
    ])

    return NextResponse.json({ id: result.rows[0].id }, { status: 201 })
  } catch (error) {
    console.error('Error creating catalog item:', error)
    return NextResponse.json({ error: 'Failed to create catalog item' }, { status: 500 })
  }
}
