import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { pool } from '@/lib/db'
import { requireCapability } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import {
  CATEGORY_NAME_MAX,
  deleteRefusal,
  treeErrorMessage,
  type ArticleChoice,
  type ChildChoice,
} from '@/lib/kb-categories'

/**
 * One knowledge base category. Needs the `settings` capability.
 *   PATCH  — rename, describe, change the icon or the position, or move it
 *            under another category (`parent_id`, null for the top level).
 *            Its sub-categories move with it. The address (slug) never
 *            changes.
 *   DELETE — never a built-in category. When sub-categories are under it,
 *            the caller must say whether they move up a level or under
 *            another category; when articles are in it, whether they move
 *            (and where) or are deleted. Nothing is decided for them.
 * Both are recorded in the audit log.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const patchSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(CATEGORY_NAME_MAX).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    icon: z.string().trim().max(50).nullable().optional(),
    sort_order: z.number().int().min(0).max(100000).optional(),
    // null moves the category to the top level.
    parent_id: z.string().regex(UUID_RE).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change')

type Params = { params: Promise<{ id: string }> }

async function load(orgId: string, id: string) {
  if (!UUID_RE.test(id)) return null
  const { rows } = await pool.query(
    `SELECT id, name, slug, description, icon, is_system, sort_order, parent_id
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
  const data = { ...parsed.data }
  const moving = data.parent_id !== undefined && data.parent_id !== current.parent_id
  const parentId: string | null = data.parent_id !== undefined ? data.parent_id : current.parent_id

  if (moving && parentId) {
    const parent = await pool.query(
      `SELECT 1 FROM kb_categories WHERE id = $1 AND organization_id = $2`,
      [parentId, ctx.orgId],
    )
    if (parent.rows.length === 0) return NextResponse.json({ error: 'Parent category not found' }, { status: 404 })
  }

  // Names are unique among the categories that share a parent.
  const newName = data.name ?? current.name
  if (moving || newName.toLowerCase() !== current.name.toLowerCase()) {
    const dup = await pool.query(
      `SELECT 1 FROM kb_categories
        WHERE organization_id = $1 AND lower(name) = lower($2) AND id <> $3
          AND parent_id IS NOT DISTINCT FROM $4`,
      [ctx.orgId, newName, id, parentId],
    )
    if (dup.rows.length > 0) {
      return NextResponse.json({ error: 'A category with this name already exists here' }, { status: 409 })
    }
  }

  // A moved category goes to the end of its new siblings unless told otherwise.
  if (moving && data.sort_order === undefined) {
    const next = await pool.query(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM kb_categories
        WHERE organization_id = $1 AND parent_id IS NOT DISTINCT FROM $2`,
      [ctx.orgId, parentId],
    )
    data.sort_order = next.rows[0].next
  }

  const sets: string[] = []
  const values: unknown[] = []
  for (const key of ['name', 'description', 'icon', 'sort_order', 'parent_id'] as const) {
    if (data[key] !== undefined) {
      values.push(data[key] === '' ? null : data[key])
      sets.push(`${key} = $${values.length}`)
    }
  }
  values.push(id, ctx.orgId)
  let rows
  try {
    ;({ rows } = await pool.query(
      `UPDATE kb_categories SET ${sets.join(', ')}, updated_at = NOW()
        WHERE id = $${values.length - 1} AND organization_id = $${values.length}
        RETURNING id, name, slug, description, icon, is_system, sort_order, parent_id`,
      values,
    ))
  } catch (err) {
    const tree = treeErrorMessage(err)
    if (tree) return NextResponse.json({ error: tree }, { status: 409 })
    throw err
  }
  const old: Record<string, unknown> = {}
  for (const key of Object.keys(data)) old[key] = current[key]
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId,
    action: moving ? 'kb_category.move' : 'kb_category.update', actionCategory: 'update',
    entityType: 'kb_category', entityId: id, entityName: rows[0].name,
    oldValues: old, newValues: data, actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ category: rows[0] })
}

// What happens to what is inside. No body, or an empty one, means "no choice
// made yet": the route then answers 409 with what needs deciding.
const deleteSchema = z
  .object({
    articles: z.enum(['move', 'delete']).optional(),
    move_to: z.string().regex(UUID_RE).optional(),
    children: z.enum(['move_up', 'move']).optional(),
    children_to: z.string().regex(UUID_RE).optional(),
  })
  .refine((v) => v.articles !== 'move' || !!v.move_to, 'Choose the category to move the articles to')
  .refine((v) => v.children !== 'move' || !!v.children_to, 'Choose the category to move the sub-categories under')
  .nullable()

export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requireCapability(request, 'settings')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  const current = await load(ctx.orgId, id)
  if (!current) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

  const raw = await request.text()
  let body: unknown = null
  try {
    body = raw.trim() ? JSON.parse(raw) : null
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = deleteSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid choice' }, { status: 400 })
  }
  const b = parsed.data
  const choice: ArticleChoice | null =
    b?.articles === 'move' ? { articles: 'move', move_to: b.move_to! } : b?.articles === 'delete' ? { articles: 'delete' } : null
  const childChoice: ChildChoice | null =
    b?.children === 'move' ? { children: 'move', children_to: b.children_to! } : b?.children === 'move_up' ? { children: 'move_up' } : null

  const client = await pool.connect()
  let affected: { id: string; title: string }[] = []
  let movedTo: { id: string; name: string } | null = null
  let childRows: { id: string; name: string }[] = []
  let childParent: { id: string | null; name: string } | null = null
  try {
    await client.query('BEGIN')
    const articles = await client.query(
      `SELECT id, title FROM kb_articles
        WHERE category_id = $1 AND organization_id = $2 AND is_deleted = false
        FOR UPDATE`,
      [id, ctx.orgId],
    )
    const children = await client.query(
      `SELECT id, name FROM kb_categories WHERE parent_id = $1 AND organization_id = $2
        ORDER BY sort_order, name FOR UPDATE`,
      [id, ctx.orgId],
    )
    const refusal = deleteRefusal(current, articles.rows.length, children.rows.length, choice, childChoice)
    if (refusal) {
      await client.query('ROLLBACK')
      const messages: Record<typeof refusal, string> = {
        system: 'A built-in category cannot be deleted.',
        needs_child_choice: `This category has ${children.rows.length} sub-categor${children.rows.length === 1 ? 'y' : 'ies'}. Choose whether to move them up a level or under another category.`,
        needs_choice: `This category has ${articles.rows.length} article(s). Choose whether to move them to another category or delete them.`,
        bad_target: 'Choose a different category to move the articles to.',
        bad_child_target: 'Choose a different category to move the sub-categories under.',
      }
      return NextResponse.json(
        {
          error: messages[refusal],
          kind: refusal,
          article_count: articles.rows.length,
          child_count: children.rows.length,
        },
        { status: 409 },
      )
    }

    // 1. Sub-categories first, so a chosen article target that is one of
    //    them survives.
    childRows = children.rows
    if (childRows.length > 0 && childChoice) {
      let newParent: string | null
      if (childChoice.children === 'move_up') {
        newParent = current.parent_id
        childParent = { id: newParent, name: newParent ? '' : '(top level)' }
        if (newParent) {
          const p = await client.query(`SELECT name FROM kb_categories WHERE id = $1`, [newParent])
          childParent.name = p.rows[0]?.name ?? ''
        }
      } else {
        // Not under the category being deleted or anything below it.
        const below = await client.query(
          `WITH RECURSIVE d(id) AS (
             SELECT id FROM kb_categories WHERE parent_id = $1 AND organization_id = $2
             UNION SELECT c.id FROM kb_categories c JOIN d ON c.parent_id = d.id
           ) SELECT 1 FROM d WHERE id = $3`,
          [id, ctx.orgId, childChoice.children_to],
        )
        const target = await client.query(
          `SELECT id, name FROM kb_categories WHERE id = $1 AND organization_id = $2`,
          [childChoice.children_to, ctx.orgId],
        )
        if (below.rows.length > 0 || target.rows.length === 0) {
          await client.query('ROLLBACK')
          return NextResponse.json(
            { error: 'Choose a category outside the one being deleted.', kind: 'bad_child_target' },
            { status: 409 },
          )
        }
        newParent = target.rows[0].id
        childParent = { id: newParent, name: target.rows[0].name }
      }
      // Names stay unique among siblings.
      const clash = await client.query(
        `SELECT name FROM kb_categories
          WHERE organization_id = $1 AND parent_id IS NOT DISTINCT FROM $2 AND id <> $3
            AND lower(name) = ANY($4::text[])`,
        [ctx.orgId, newParent, id, childRows.map((c) => c.name.toLowerCase())],
      )
      if (clash.rows.length > 0) {
        await client.query('ROLLBACK')
        return NextResponse.json(
          {
            error: `Already a category there named ${clash.rows.map((r) => `"${r.name}"`).join(', ')}. Rename one first.`,
            kind: 'name_clash',
          },
          { status: 409 },
        )
      }
      const next = await client.query(
        `SELECT COALESCE(MAX(sort_order), 0) AS last FROM kb_categories
          WHERE organization_id = $1 AND parent_id IS NOT DISTINCT FROM $2`,
        [ctx.orgId, newParent],
      )
      let order = Number(next.rows[0].last)
      for (const c of childRows) {
        order += 1
        await client.query(
          `UPDATE kb_categories SET parent_id = $1, sort_order = $2, updated_at = NOW() WHERE id = $3`,
          [newParent, order, c.id],
        )
      }
    }

    // 2. Articles.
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
    const tree = treeErrorMessage(err)
    if (tree) return NextResponse.json({ error: tree, kind: 'tree' }, { status: 409 })
    console.error('[kb categories] delete failed:', err)
    return NextResponse.json({ error: 'Could not delete the category' }, { status: 500 })
  } finally {
    client.release()
  }

  const ip = getClientIp(request.headers)
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.delete', actionCategory: 'delete',
    entityType: 'kb_category', entityId: id, entityName: current.name,
    oldValues: { name: current.name, slug: current.slug, parent_id: current.parent_id },
    newValues: {
      articles: affected.length === 0 ? 'none' : choice?.articles,
      article_count: affected.length,
      ...(movedTo ? { moved_to: movedTo.name } : {}),
      sub_categories: childRows.length === 0 ? 'none' : childChoice?.children,
      sub_category_count: childRows.length,
      ...(childParent ? { sub_categories_moved_under: childParent.name || '(top level)' } : {}),
    },
    actorIp: ip,
  })
  for (const c of childRows) {
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'kb_category.move', actionCategory: 'update',
      entityType: 'kb_category', entityId: c.id, entityName: c.name,
      oldValues: { parent: current.name },
      newValues: { parent: childParent?.name || '(top level)', reason: `parent "${current.name}" deleted` },
      actorIp: ip,
    })
  }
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
  return NextResponse.json({
    ok: true,
    articles: affected.length,
    moved_to: movedTo?.id ?? null,
    sub_categories: childRows.length,
  })
}
