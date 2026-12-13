/**
 * The group routes, written once for both kinds of group:
 * /api/v1/groups/* (people, core tables, core's group shapes: groups.*,
 * groups.members.*, groups.rules.*) and /api/v1/asset-groups/* (assets,
 * Aegis tables, Aegis's own shapes). Each route file exports the handlers of
 * one kind. Both answer in the /api/v1 reply shapes (lib/api-reply.ts:
 * `{ data }`, lists `{ data, next_cursor }`, errors `{ error: { code, message } }`).
 *
 * Bodies use core's shapes (groupCreate, groupUpdate, groupMemberAdd,
 * groupRuleCreate, groupRuleUpdate). Membership changes go through the
 * audited database functions (lib/groups.ts). The built-in All staff group
 * is read-only here: no rename, edit, rules, hand-picked members or delete.
 *
 * The route files check the permission (requirePermission) and pass the
 * checked context in, so lib/route-guards.test.ts sees every guard.
 */
import { NextResponse, type NextRequest } from 'next/server'
import { created, fail as failReply, noContent, ok, pageOf, readListQuery } from '@/lib/api-reply'
import { z } from 'zod'
import { groupCreate, groupMemberAdd, groupRuleCreate, groupRuleUpdate, groupUpdate } from '@obilabs/core'
import type { AccessContext } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { ruleProblem, type GroupKind } from '@/lib/group-fields'
import { GROUP_KINDS, groupSelectSql, isBuiltInGroup, type GroupKindConfig } from '@/lib/groups'

type Params<K extends string> = { params: Promise<Record<K, string>> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const CODES: Record<number, string> = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict', 500: 'internal_error' }
const bad = (error: string, status = 400) => failReply(status, CODES[status] ?? 'error', error)
const notFound = () => bad('Group not found', 404)
const BUILT_IN = 'All staff is built in: its name, rules and members cannot be changed, and it cannot be deleted'

const assetGroupMemberAdd = z.strictObject({ asset_id: z.string().uuid() })

/**
 * core's groupMember for group $1. All staff's members are computed, not
 * stored: such a member has no group_members row, so its id is the person's
 * and created_at is when the person was added.
 */
const PEOPLE_MEMBER_SELECT = `
  SELECT COALESCE(gm.id, p.id) AS id, $1::uuid AS group_id, p.id AS person_id,
         COALESCE(person_display_name(p), p.email, '') AS person_name, p.person_type,
         COALESCE(gm.membership_source, 'dynamic') AS membership_source, gm.rule_matched_at,
         COALESCE(gm.created_at, p.created_at) AS created_at
    FROM aegis_group_person_ids($1) x(id)
    JOIN people p ON p.id = x.id
    LEFT JOIN group_members gm ON gm.group_id = $1 AND gm.person_id = p.id
   WHERE true`

async function body(request: NextRequest): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

function zodMessage(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  const i = error.issues[0]
  return i ? `${i.path.join('.') || 'body'}: ${i.message}` : 'Invalid body'
}

/** A database refusal as a reply, or null to rethrow. */
function refusal(err: unknown): NextResponse | null {
  const code = (err as { code?: string })?.code
  if (code === '23505') return bad('A group with this name already exists', 409)
  if (code === '23001') return bad(BUILT_IN, 409)
  if (code === '23503') return bad('This group is still in use (a delegation rule names it)', 409)
  if (code === '23514') return bad((err as Error).message.replace(/^\w+: /, ''), 400)
  return null
}

function fail(what: string, err: unknown): NextResponse {
  const r = refusal(err)
  if (r) return r
  console.error(`Error ${what}:`, err)
  return bad(`Failed to ${what}`, 500)
}

async function loadGroup(cfg: GroupKindConfig, id: string, orgId: string) {
  if (!UUID.test(id)) return null
  const r = await pool.query(`SELECT ${groupSelectSql(cfg)} FROM ${cfg.groups} g WHERE g.id = $1 AND g.organization_id = $2`, [id, orgId])
  return r.rows[0] ?? null
}

/** Run fn in a transaction whose audit rows carry the caller's IP. */
async function inTransaction<T>(request: NextRequest, fn: (c: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('aegis.actor_ip', $1, true)`, [getClientIp(request.headers) ?? ''])
    const out = await fn(client)
    await client.query('COMMIT')
    return out
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

const AUDIT_ACTIONS = {
  people: {
    group: { create: 'group.create', update: 'group.update', delete: 'group.delete' },
    rule: { create: 'group_rule.create', update: 'group_rule.update', delete: 'group_rule.delete' },
  },
  asset: {
    group: { create: 'asset_group.create', update: 'asset_group.update', delete: 'asset_group.delete' },
    rule: { create: 'asset_group_rule.create', update: 'asset_group_rule.update', delete: 'asset_group_rule.delete' },
  },
} as const

function audit(request: NextRequest, ctx: AccessContext, cfg: GroupKindConfig, verb: 'create' | 'update' | 'delete',
  thing: 'group' | 'rule', group: { id: string; name: string }, oldValues?: Record<string, unknown>, newValues?: Record<string, unknown>) {
  logAudit({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS[cfg.kind][thing][verb],
    actionCategory: verb,
    entityType: cfg.entity,
    entityId: group.id,
    entityName: group.name,
    oldValues,
    newValues,
    actorIp: getClientIp(request.headers),
  })
}

// ---------------------------------------------------------------------------
// /groups
// ---------------------------------------------------------------------------
export function listRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]
  const createSchema = kind === 'people' ? groupCreate : groupCreate.omit({ email: true })

  async function GET(request: NextRequest, ctx: AccessContext) {
    const q = readListQuery(request)
    if (q instanceof NextResponse) return q
    try {
      const r = await pool.query(
        `SELECT ${groupSelectSql(cfg)} FROM ${cfg.groups} g WHERE g.organization_id = $1
          ORDER BY (${kind === 'people' ? 'g.builtin_key IS NULL' : 'true'}), lower(g.name), g.id`,
        [ctx.orgId],
      )
      return pageOf(r.rows, q)
    } catch (err) {
      return fail('fetch groups', err)
    }
  }

  async function POST(request: NextRequest, ctx: AccessContext) {
    const parsed = createSchema.safeParse(await body(request))
    if (!parsed.success) return bad(zodMessage(parsed.error))
    const d = parsed.data as z.infer<typeof groupCreate>
    try {
      const cols = ['organization_id', 'name', 'description', 'membership_type', 'rule_logic', 'refresh_interval_minutes', 'created_by']
      const vals: unknown[] = [ctx.orgId, d.name.trim(), d.description ?? null, d.membership_type ?? 'assigned',
        d.rule_logic ?? 'and', d.refresh_interval_minutes ?? null, ctx.userId]
      if (kind === 'people') { cols.push('email'); vals.push(d.email ?? null) }
      const ins = await pool.query(
        `INSERT INTO ${cfg.groups} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        vals,
      )
      const group = await loadGroup(cfg, ins.rows[0].id, ctx.orgId)
      audit(request, ctx, cfg, 'create', 'group', group, undefined, group)
      return created(group)
    } catch (err) {
      return fail('create group', err)
    }
  }

  return { GET, POST }
}

// ---------------------------------------------------------------------------
// /groups/[id]
// ---------------------------------------------------------------------------
export function itemRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]
  const updateSchema = kind === 'people' ? groupUpdate : groupUpdate.omit({ email: true })

  async function GET(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      // core groups.get: the group alone; its rules are /groups/{id}/rules.
      if (kind === 'people') return ok(group)
      const rules = await pool.query(
        `SELECT id, group_id, field, operator, value, sort_order, created_at, updated_at
           FROM ${cfg.rules} WHERE group_id = $1 ORDER BY sort_order, created_at`,
        [id],
      )
      return ok({ ...group, rules: rules.rows })
    } catch (err) {
      return fail('fetch group', err)
    }
  }

  async function PATCH(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    const parsed = updateSchema.safeParse(await body(request))
    if (!parsed.success) return bad(zodMessage(parsed.error))
    try {
      const before = await loadGroup(cfg, id, ctx.orgId)
      if (!before) return notFound()
      if (isBuiltInGroup(before)) return bad(BUILT_IN, 409)
      const d = parsed.data as Record<string, unknown>
      const sets: string[] = []
      const vals: unknown[] = []
      for (const [k, v] of Object.entries(d)) {
        if (v === undefined) continue
        vals.push(k === 'name' && typeof v === 'string' ? v.trim() : v)
        sets.push(`${k} = $${vals.length}`)
      }
      if (sets.length === 0) return bad('No updates provided')
      if (kind === 'asset') sets.push('updated_at = now()')
      vals.push(id)
      await pool.query(`UPDATE ${cfg.groups} SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals)
      const after = await loadGroup(cfg, id, ctx.orgId)
      audit(request, ctx, cfg, 'update', 'group', after, before, after)
      return ok(after)
    } catch (err) {
      return fail('update group', err)
    }
  }

  async function DELETE(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      await inTransaction(request, async (c) => {
        if (kind === 'people') {
          // Removes and audits each member, then the group (group.delete).
          await c.query('SELECT aegis_delete_group($1, $2)', [id, ctx.userId])
        } else {
          const members = await c.query(cfg.memberIdsSql, [id])
          for (const m of members.rows) {
            await c.query(`SELECT ${cfg.removeFn}($1, $2, $3, 'group deleted')`, [id, Object.values(m)[0], ctx.userId])
          }
          await c.query(`DELETE FROM ${cfg.groups} WHERE id = $1`, [id])
          await c.query(
            `SELECT aegis_group_audit($1, $2, 'asset_group.delete', 'delete', 'asset_group', $3, $4, $5::jsonb, NULL)`,
            [ctx.orgId, ctx.userId, id, group.name, JSON.stringify(group)],
          )
        }
      })
      return noContent()
    } catch (err) {
      return fail('delete group', err)
    }
  }

  return { GET, PATCH, DELETE }
}

// ---------------------------------------------------------------------------
// /groups/[id]/members and /groups/[id]/members/[memberId]
// ---------------------------------------------------------------------------
export function memberRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]

  async function GET(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    const q = readListQuery(request)
    if (q instanceof NextResponse) return q
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      const r = kind === 'people'
        ? await pool.query(`${PEOPLE_MEMBER_SELECT} ORDER BY lower(person_display_name(p)), p.id`, [id])
        : await pool.query(
          `SELECT a.id AS asset_id, a.name AS asset_name, a.asset_tag, a.status, at.name AS type_name,
                  m.membership_source, m.created_at
             FROM aegis_asset_group_members m
             JOIN assets a ON a.id = m.asset_id
             LEFT JOIN asset_types at ON at.id = a.type_id
            WHERE m.group_id = $1
            ORDER BY lower(a.name)`,
          [id])
      return pageOf(r.rows, q)
    } catch (err) {
      return fail('fetch group members', err)
    }
  }

  async function POST(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    const parsed = (kind === 'people' ? groupMemberAdd : assetGroupMemberAdd).safeParse(await body(request))
    if (!parsed.success) return bad(zodMessage(parsed.error))
    const memberId = kind === 'people'
      ? (parsed.data as { person_id: string }).person_id
      : (parsed.data as { asset_id: string }).asset_id
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      if (group.membership_type === 'dynamic') return bad('The members of a dynamic group come from its rules')
      const added = await inTransaction(request, async (c) => {
        const r = await c.query(`SELECT ${cfg.addFn}($1, $2, $3) AS added`, [id, memberId, ctx.userId])
        return r.rows[0].added as boolean
      })
      if (kind === 'people') {
        // core groups.members.add: the member row, new (201) or already there (200).
        const m = await pool.query(`${PEOPLE_MEMBER_SELECT} AND p.id = $2`, [id, memberId])
        return added ? created(m.rows[0]) : ok(m.rows[0])
      }
      return added ? created({ added }) : ok({ added })
    } catch (err) {
      return fail('add group member', err)
    }
  }

  return { GET, POST }
}

export function memberItemRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]
  const key = kind === 'people' ? 'personId' : 'assetId'

  async function DELETE(request: NextRequest, ctx: AccessContext, { params }: Params<string>) {
    const p = await params
    const id = p.id
    const memberId = p[key]
    if (!memberId || !UUID.test(memberId)) return bad('Member not found', 404)
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      const removed = await inTransaction(request, async (c) => {
        const r = await c.query(`SELECT ${cfg.removeFn}($1, $2, $3) AS removed`, [id, memberId, ctx.userId])
        return r.rows[0].removed as boolean
      })
      if (!removed) return bad('Member not found', 404)
      return noContent()
    } catch (err) {
      return fail('remove group member', err)
    }
  }

  return { DELETE }
}

// ---------------------------------------------------------------------------
// /groups/[id]/rules and /groups/[id]/rules/[ruleId]
// ---------------------------------------------------------------------------
export function ruleRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]

  async function GET(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    const q = readListQuery(request)
    if (q instanceof NextResponse) return q
    try {
      if (!(await loadGroup(cfg, id, ctx.orgId))) return notFound()
      const r = await pool.query(
        `SELECT id, group_id, field, operator, value, sort_order, created_at, updated_at
           FROM ${cfg.rules} WHERE group_id = $1 ORDER BY sort_order, created_at`, [id])
      return pageOf(r.rows, q)
    } catch (err) {
      return fail('fetch group rules', err)
    }
  }

  async function POST(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    const parsed = groupRuleCreate.safeParse(await body(request))
    if (!parsed.success) return bad(zodMessage(parsed.error))
    const d = parsed.data
    const problem = ruleProblem(kind, d.field, d.operator)
    if (problem) return bad(problem)
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      const r = await pool.query(
        `INSERT INTO ${cfg.rules} (group_id, field, operator, value, sort_order, created_by)
         VALUES ($1, $2, $3, $4, COALESCE($5, (SELECT COALESCE(max(sort_order), -1) + 1 FROM ${cfg.rules} WHERE group_id = $1)), $6)
         RETURNING id, group_id, field, operator, value, sort_order, created_at, updated_at`,
        [id, d.field, d.operator, d.value ?? null, d.sort_order ?? null, ctx.userId],
      )
      audit(request, ctx, cfg, 'create', 'rule', group, undefined, r.rows[0])
      return created(r.rows[0])
    } catch (err) {
      return fail('create group rule', err)
    }
  }

  return { GET, POST }
}

export function ruleItemRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]

  async function load(ctx: AccessContext, id: string, ruleId: string) {
    const group = await loadGroup(cfg, id, ctx.orgId)
    if (!group || !UUID.test(ruleId)) return { group, rule: null }
    const r = await pool.query(`SELECT * FROM ${cfg.rules} WHERE id = $1 AND group_id = $2`, [ruleId, id])
    return { group, rule: r.rows[0] ?? null }
  }

  async function PATCH(request: NextRequest, ctx: AccessContext, { params }: Params<'id' | 'ruleId'>) {
    const { id, ruleId } = await params
    const parsed = groupRuleUpdate.safeParse(await body(request))
    if (!parsed.success) return bad(zodMessage(parsed.error))
    try {
      const { group, rule } = await load(ctx, id, ruleId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      if (!rule) return bad('Rule not found', 404)
      const next = { ...rule, ...Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) }
      const problem = ruleProblem(kind, next.field, next.operator)
      if (problem) return bad(problem)
      const r = await pool.query(
        `UPDATE ${cfg.rules} SET field = $2, operator = $3, value = $4, sort_order = $5, updated_at = now()
          WHERE id = $1 RETURNING id, group_id, field, operator, value, sort_order, created_at, updated_at`,
        [ruleId, next.field, next.operator, next.value ?? null, next.sort_order],
      )
      audit(request, ctx, cfg, 'update', 'rule', group, rule, r.rows[0])
      return ok(r.rows[0])
    } catch (err) {
      return fail('update group rule', err)
    }
  }

  async function DELETE(request: NextRequest, ctx: AccessContext, { params }: Params<'id' | 'ruleId'>) {
    const { id, ruleId } = await params
    try {
      const { group, rule } = await load(ctx, id, ruleId)
      if (!group) return notFound()
      if (isBuiltInGroup(group)) return bad(BUILT_IN, 409)
      if (!rule) return bad('Rule not found', 404)
      await pool.query(`DELETE FROM ${cfg.rules} WHERE id = $1`, [ruleId])
      audit(request, ctx, cfg, 'delete', 'rule', group, rule)
      return noContent()
    } catch (err) {
      return fail('delete group rule', err)
    }
  }

  return { PATCH, DELETE }
}

// ---------------------------------------------------------------------------
// /groups/[id]/evaluate
// ---------------------------------------------------------------------------
export function evaluateRoutes(kind: GroupKind) {
  const cfg = GROUP_KINDS[kind]

  async function POST(request: NextRequest, ctx: AccessContext, { params }: Params<'id'>) {
    const { id } = await params
    try {
      const group = await loadGroup(cfg, id, ctx.orgId)
      if (!group) return notFound()
      const r = await inTransaction(request, (c) => c.query(`SELECT * FROM ${cfg.evaluateFn}($1, $2)`, [id, ctx.userId]))
      const e = r.rows[0] ?? { added: 0, removed: 0, unchanged: 0 }
      return ok({ added: e.added, removed: e.removed, unchanged: e.unchanged })
    } catch (err) {
      return fail('evaluate group', err)
    }
  }

  return { POST }
}

