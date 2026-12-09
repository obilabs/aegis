import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { requireCapability } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { CATEGORY_NAME_MAX, deleteRefusal, type ArticleChoice } from '@/lib/kb-categories'

/**
 * One knowledge base category. Needs the `settings` capability.
 *   PATCH  — rename, describe, change the icon or the position. The address
 *            (slug) never changes.
 *   DELETE — never the seeded category. When articles are in it, the caller
 *            must say whether to move them (and where) or delete them.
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

const deleteSchema = z
  .union([
    z.object({ articles: z.literal('move'), move_to: z.string().regex(UUID_RE) }),
    z.object({ articles: z.literal('delete') }),
  ])
  .nullable()

export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  const current = await load(ctx.orgId, id)
  if (!current) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

  // No body, or an empty one, means "no choice made yet".
  const raw = await request.text()
  let body: unknown = null
  try {
    body = raw.trim() ? JSON.parse(raw) : null
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsedChoice = deleteSchema.safeParse(body)
  if (!parsedChoice.success) {
    return NextResponse.json(
      { error: "Choose what happens to the articles: { articles: 'move', move_to } or { articles: 'delete' }" },
      { status: 400 },
    )
  }
  const choice: ArticleChoice | null = parsedChoice.data

  const client = await pool.connect()
  let affected: { id: string; title: string }[] = []
  let movedTo: { id: string; name: string } | null = null
  try {
    await client.query('BEGIN')
    const articles = await client.query(
      `SELECT id, title FROM kb_articles
        WHERE category_id = $1 AND organization_id = $2 AND is_deleted = false
        FOR UPDATE`,
      [id, ctx.orgId],
    )
    // The table can nest categories and its link would delete children with
    // the parent. Nothing in Aegis creates nesting today, so refuse rather
    // than take one with it. When nesting is built, this becomes a choice
    // like the articles one: move them up a level, or under another category.
    const children = await client.query(
      `SELECT COUNT(*)::int AS n FROM kb_categories WHERE parent_id = $1 AND organization_id = $2`,
      [id, ctx.orgId],
    )
    const refusal = deleteRefusal(current, articles.rows.length, children.rows[0].n, choice)
    if (refusal) {
      await client.query('ROLLBACK')
      const messages: Record<typeof refusal, string> = {
        system: 'The built-in category cannot be deleted.',
        has_children: 'This category has sub-categories. Move or delete them first.',
        needs_choice: `This category has ${articles.rows.length} article(s). Choose whether to move them to another category or delete them.`,
        bad_target: 'Choose a different category to move the articles to.',
      }
      return NextResponse.json(
        { error: messages[refusal], kind: refusal, article_count: articles.rows.length },
        { status: 409 },
      )
    }

    affected = articles.rows
    if (affected.length > 0 && choice?.articles === 'move') {
      const target = await client.query(
        `SELECT id, name FROM kb_categories WHERE id = $1 AND organization_id = $2`,
        [choice.move_to, ctx.orgId],
      )
      if (target.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'The category to move to was not found', kind: 'bad_target' }, { status: 409 })
      }
      movedTo = target.rows[0]
      await client.query(
        `UPDATE kb_articles SET category_id = $1, updated_at = NOW()
          WHERE category_id = $2 AND organization_id = $3 AND is_deleted = false`,
        [choice.move_to, id, ctx.orgId],
      )
    } else if (affected.length > 0 && choice?.articles === 'delete') {
      await client.query(
        `UPDATE kb_articles SET is_deleted = true, updated_at = NOW()
          WHERE category_id = $1 AND organization_id = $2 AND is_deleted = false`,
        [id, ctx.orgId],
      )
    }
    // Articles deleted earlier may still point here; clear that so nothing dangles.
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

  const ip = getClientIp(request.headers)
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.delete', actionCategory: 'delete',
    entityType: 'kb_category', entityId: id, entityName: current.name,
    oldValues: { name: current.name, slug: current.slug },
    newValues: {
      articles: affected.length === 0 ? 'none' : choice?.articles,
      article_count: affected.length,
      ...(movedTo ? { moved_to: movedTo.name } : {}),
    },
    actorIp: ip,
  })
  for (const a of affected) {
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId,
      action: movedTo ? 'kb_article.move' : 'kb_article.delete',
      actionCategory: movedTo ? 'update' : 'delete',
      entityType: 'kb_article', entityId: a.id, entityName: a.title,
      oldValues: { category: current.name },
      newValues: movedTo ? { category: movedTo.name } : { deleted_with_category: current.name },
      actorIp: ip,
    })
  }
  return NextResponse.json({ ok: true, articles: affected.length, moved_to: movedTo?.id ?? null })
}
