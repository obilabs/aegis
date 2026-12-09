import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { requireCapability } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { CATEGORY_NAME_MAX, deleteRefusal } from '@/lib/kb-categories'

/**
 * One knowledge base category. Needs the `settings` capability.
 *   PATCH  — rename, describe, change the icon or the position. The address
 *            (slug) never changes.
 *   DELETE — only when no article is in it, and never the seeded category.
 * Both are recorded in the audit log.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const patchSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(CATEGORY_NAME_MAX).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    icon: z.string().trim().max(50).nullable().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change')

type Params = { params: Promise<{ id: string }> }

async function load(orgId: string, id: string) {
  if (!UUID_RE.test(id)) return null
  const { rows } = await pool.query(
    `SELECT id, name, slug, description, icon, is_system, sort_order
       FROM kb_categories WHERE id = $1 AND organization_id = $2`,
    [id, orgId],
  )
  return rows[0] ?? null
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  const current = await load(ctx.orgId, id)
  if (!current) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 })
  }
  const data = parsed.data

  if (data.name !== undefined && data.name.toLowerCase() !== current.name.toLowerCase()) {
    const dup = await pool.query(
      `SELECT 1 FROM kb_categories WHERE organization_id = $1 AND lower(name) = lower($2) AND id <> $3`,
      [ctx.orgId, data.name, id],
    )
    if (dup.rows.length > 0) {
      return NextResponse.json({ error: 'A category with this name already exists' }, { status: 409 })
    }
  }

  const sets: string[] = []
  const values: unknown[] = []
  for (const key of ['name', 'description', 'icon', 'sort_order'] as const) {
    if (data[key] !== undefined) {
      values.push(data[key] === '' ? null : data[key])
      sets.push(`${key} = $${values.length}`)
    }
  }
  values.push(id, ctx.orgId)
  const { rows } = await pool.query(
    `UPDATE kb_categories SET ${sets.join(', ')}, updated_at = NOW()
      WHERE id = $${values.length - 1} AND organization_id = $${values.length}
      RETURNING id, name, slug, description, icon, is_system, sort_order`,
    values,
  )
  const old: Record<string, unknown> = {}
  for (const key of Object.keys(data)) old[key] = current[key]
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.update', actionCategory: 'update',
    entityType: 'kb_category', entityId: id, entityName: rows[0].name,
    oldValues: old, newValues: data, actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ category: rows[0] })
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  const current = await load(ctx.orgId, id)
  if (!current) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const count = await client.query(
      `SELECT COUNT(*)::int AS n FROM kb_articles
        WHERE category_id = $1 AND organization_id = $2 AND is_deleted = false`,
      [id, ctx.orgId],
    )
    // The table can nest categories and the link deletes children with the
    // parent. Nothing nests today; refuse rather than take one with it.
    const children = await client.query(
      `SELECT COUNT(*)::int AS n FROM kb_categories WHERE parent_id = $1 AND organization_id = $2`,
      [id, ctx.orgId],
    )
    const refusal = deleteRefusal(current, count.rows[0].n + children.rows[0].n)
    if (refusal) {
      await client.query('ROLLBACK')
      return NextResponse.json(
        {
          error: refusal === 'system'
            ? 'The built-in category cannot be deleted.'
            : `This category is not empty (${count.rows[0].n} article(s)${children.rows[0].n ? `, ${children.rows[0].n} sub-categories` : ''}). Move them first.`,
          kind: refusal,
        },
        { status: 409 },
      )
    }
    // Deleted articles may still point here; clear that so nothing dangles.
    await client.query(
      `UPDATE kb_articles SET category_id = NULL WHERE category_id = $1 AND organization_id = $2`,
      [id, ctx.orgId],
    )
    await client.query(`DELETE FROM kb_categories WHERE id = $1 AND organization_id = $2`, [id, ctx.orgId])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('[kb categories] delete failed:', err)
    return NextResponse.json({ error: 'Could not delete the category' }, { status: 500 })
  } finally {
    client.release()
  }
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.delete', actionCategory: 'delete',
    entityType: 'kb_category', entityId: id, entityName: current.name,
    oldValues: { name: current.name, slug: current.slug }, actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ ok: true })
}
