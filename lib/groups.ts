/**
 * Groups. Person groups are core's `groups`, `group_members` and
 * `group_rules`; asset groups are Aegis-only (`aegis_asset_groups`,
 * `aegis_asset_group_members`, `aegis_asset_group_rules`), because core
 * groups hold people.
 *
 * Membership changes go only through the database functions, which audit
 * every add and remove (a removal is a hard DELETE and an audit row holding
 * the removed row): aegis_add_group_member / aegis_remove_group_member /
 * aegis_evaluate_group / aegis_delete_group, and their asset twins.
 * lib/groups-static.test.ts fails if anything else deletes members.
 *
 * "All staff" is built in (core groups.builtin_key 'all_staff'; a row in
 * aegis_builtin_group_guards keeps a direct DELETE off it): created at setup
 * and at every start, its members are every staff person who is not deleted,
 * computed and never stored. It cannot be deleted, renamed or edited.
 */
import type { PoolClient } from 'pg'
import { pool } from '@/lib/db'
import type { GroupKind } from '@/lib/group-fields'

type Db = Pick<PoolClient, 'query'>

export interface GroupKindConfig {
  kind: GroupKind
  groups: string
  rules: string
  /** Audit entity type and action prefix. */
  entity: 'group' | 'asset_group'
  read: 'groups:read' | 'assets:read'
  write: 'groups:write' | 'assets:write'
  remove: 'groups:delete' | 'assets:delete'
  /** SQL: the member ids of group $1. */
  memberIdsSql: string
  addFn: string
  removeFn: string
  evaluateFn: string
}

export const GROUP_KINDS: Record<GroupKind, GroupKindConfig> = {
  people: {
    kind: 'people',
    groups: 'groups',
    rules: 'group_rules',
    entity: 'group',
    read: 'groups:read',
    write: 'groups:write',
    remove: 'groups:delete',
    memberIdsSql: 'SELECT aegis_group_person_ids($1)',
    addFn: 'aegis_add_group_member',
    removeFn: 'aegis_remove_group_member',
    evaluateFn: 'aegis_evaluate_group',
  },
  asset: {
    kind: 'asset',
    groups: 'aegis_asset_groups',
    rules: 'aegis_asset_group_rules',
    entity: 'asset_group',
    read: 'assets:read',
    write: 'assets:write',
    remove: 'assets:delete',
    memberIdsSql: 'SELECT asset_id FROM aegis_asset_group_members WHERE group_id = $1',
    addFn: 'aegis_add_asset_group_member',
    removeFn: 'aegis_remove_asset_group_member',
    evaluateFn: 'aegis_evaluate_asset_group',
  },
}

/** Create the built-in groups if missing. Setup and every start. */
export async function ensureBuiltInGroups(db: Db, orgId: string): Promise<string> {
  const r = await db.query('SELECT aegis_ensure_builtin_groups($1) AS id', [orgId])
  return r.rows[0].id as string
}

/** ensureBuiltInGroups for the organization, if there is one (startup). */
export async function ensureBuiltInGroupsAtStartup(): Promise<void> {
  const org = await pool.query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
  if (!org.rows[0]) return
  await ensureBuiltInGroups(pool, org.rows[0].id)
}

/** The built-in key of a person group (e.g. 'all_staff'), or null. */
export async function builtInOf(db: Db, groupId: string): Promise<string | null> {
  const r = await db.query('SELECT builtin_key FROM groups WHERE id = $1', [groupId])
  return (r.rows[0]?.builtin_key as string | undefined) ?? null
}

/**
 * Columns of a group list or detail row. A person group is core's `group`
 * shape (builtin_key, is_system, member_count computed: All staff's members
 * are not stored). An asset group is Aegis's own shape, with rule_count.
 */
export function groupSelectSql(cfg: GroupKindConfig, alias = 'g'): string {
  if (cfg.kind === 'people') {
    return `${alias}.id, ${alias}.name, ${alias}.description, ${alias}.email, ${alias}.membership_type,
    ${alias}.rule_logic, ${alias}.refresh_interval_minutes, ${alias}.last_evaluated_at, ${alias}.is_system,
    ${alias}.builtin_key, ${alias}.external_source, ${alias}.external_id,
    (SELECT count(*)::int FROM aegis_group_person_ids(${alias}.id)) AS member_count,
    ${alias}.created_at, ${alias}.updated_at`
  }
  return `${alias}.id, ${alias}.name, ${alias}.description, ${alias}.membership_type, ${alias}.rule_logic,
    ${alias}.refresh_interval_minutes, ${alias}.last_evaluated_at, ${alias}.created_at, ${alias}.updated_at,
    (SELECT count(*)::int FROM aegis_asset_group_members m WHERE m.group_id = ${alias}.id) AS member_count,
    (SELECT count(*)::int FROM ${cfg.rules} r WHERE r.group_id = ${alias}.id) AS rule_count,
    NULL::text AS builtin`
}

/** Is this group row (either shape) a built-in group? */
export function isBuiltInGroup(row: { builtin_key?: string | null; builtin?: string | null }): boolean {
  return !!(row.builtin_key ?? row.builtin)
}

/** Person groups an admin can choose as a KB audience (id and name). */
export async function listAudienceGroups(orgId: string): Promise<{ id: string; name: string; builtin: string | null }[]> {
  const r = await pool.query(
    `SELECT g.id, g.name, g.builtin_key AS builtin
       FROM groups g
      WHERE g.organization_id = $1
      ORDER BY (g.builtin_key IS NULL), lower(g.name)`,
    [orgId],
  )
  return r.rows
}
