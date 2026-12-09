import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { requireStaff, requireCapability } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { CATEGORY_NAME_MAX, slugifyCategory, uniqueSlug } from '@/lib/kb-categories'

/**
 * Knowledge base categories, for staff.
 *   GET  — every category with its article counts (all statuses), in order.
 *   POST — create one. Needs the `settings` capability, as editing any
 *          article does. Recorded in the audit log.
 */

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(CATEGORY_NAME_MAX),
  description: z.string().trim().max(500).optional(),
  icon: z.string().trim().max(50).optional(),
})

export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.slug, c.description, c.icon, c.is_system, c.sort_order,
            COUNT(a.id) FILTER (WHERE a.is_deleted = false)::int AS article_count,
            COUNT(a.id) FILTER (WHERE a.is_deleted = false AND a.status = 'published')::int AS published_count
       FROM kb_categories c
       LEFT JOIN kb_articles a ON a.category_id = c.id AND a.organization_id = c.organization_id
      WHERE c.organization_id = $1
      GROUP BY c.id
      ORDER BY c.sort_order, c.name`,
    [ctx.orgId],
  )
  return NextResponse.json({ categories: rows })
}

export async function POST(request: NextRequest) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 })
  }
  const { name, description, icon } = parsed.data

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const dup = await client.query(
      `SELECT 1 FROM kb_categories WHERE organization_id = $1 AND lower(name) = lower($2)`,
      [ctx.orgId, name],
    )
    if (dup.rows.length > 0) {
      await client.query('ROLLBACK')
      return NextResponse.json({ error: 'A category with this name already exists' }, { status: 409 })
    }
    const taken = await client.query(`SELECT slug FROM kb_categories WHERE organization_id = $1`, [ctx.orgId])
    const slug = uniqueSlug(slugifyCategory(name), new Set(taken.rows.map((r) => r.slug)))
    const order = await client.query(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM kb_categories WHERE organization_id = $1`,
      [ctx.orgId],
    )
    const { rows } = await client.query(
      `INSERT INTO kb_categories (organization_id, name, slug, description, icon, sort_order, is_system)
       VALUES ($1, $2, $3, $4, $5, $6, false)
       RETURNING id, name, slug, description, icon, is_system, sort_order`,
      [ctx.orgId, name, slug, description || null, icon || null, order.rows[0].next],
    )
    await client.query('COMMIT')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.create', actionCategory: 'create',
      entityType: 'kb_category', entityId: rows[0].id, entityName: name,
      newValues: { name, slug, description: description || null }, actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ category: { ...rows[0], article_count: 0, published_count: 0 } }, { status: 201 })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('[kb categories] create failed:', err)
    return NextResponse.json({ error: 'Could not create the category' }, { status: 500 })
  } finally {
    client.release()
  }
}
