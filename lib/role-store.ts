/**
 * Roles on the core tables: `roles` (with core's `ticket_access`; NULL reads
 * as 'own'), `role_permissions` and `account_roles`. Every write to a role's
 * permissions or to a grant goes through here.
 *
 * Core enforces the grant rules in the database: only an active owner or
 * admin grants a role, only an owner grants owner, nobody grants themselves,
 * a grant is never edited, the last owner cannot be removed, and the one
 * grant without granted_by is the bootstrap owner of an organization that has
 * no grants yet.
 */
import type { PoolClient } from 'pg'
import { pool } from '@/lib/db'
import { STARTING_ROLES, parseRolePermissions, roleShapeSql, type RolePermissions, type TicketAccess } from '@/lib/roles'

type Db = Pick<PoolClient, 'query'>

/**
 * Make a role's stored permissions and ticket access equal `next`; a field
 * left out is not touched. Only the difference is written, so saving an
 * unchanged role changes no row. ticket_access is core's roles.ticket_access:
 * NULL reads as 'own', and every starting role sets it explicitly.
 */
export async function saveRolePermissions(
  db: Db,
  roleId: string,
  next: { permissions?: readonly string[]; ticket_access?: TicketAccess | null },
): Promise<boolean> {
  let changed = 0
  if (next.permissions !== undefined) {
    const want = [...new Set(next.permissions)]
    const removed = await db.query(
      `DELETE FROM role_permissions WHERE role_id = $1 AND NOT (permission = ANY ($2::text[]))`,
      [roleId, want],
    )
    const added = await db.query(
      `INSERT INTO role_permissions (role_id, permission)
       SELECT $1, p FROM unnest($2::text[]) AS p
       ON CONFLICT DO NOTHING`,
      [roleId, want],
    )
    changed += (removed.rowCount ?? 0) + (added.rowCount ?? 0)
  }
  if (next.ticket_access !== undefined) {
    const access = await db.query(
      `UPDATE roles SET ticket_access = $2 WHERE id = $1 AND ticket_access IS DISTINCT FROM $2`,
      [roleId, next.ticket_access],
    )
    changed += access.rowCount ?? 0
  }
  return changed > 0
}

/**
 * The columns of core's role reply (CORE_ENDPOINTS roles.*) for a `roles`
 * alias: permissions as names, ticket_access as stored (NULL allowed),
 * account_count from core's role_account_count().
 */
export const roleReplyColumns = (alias: string) =>
  `${alias}.id, ${alias}.name, ${alias}.description, ${alias}.is_built_in,
   COALESCE((SELECT array_agg(rp.permission ORDER BY rp.permission)
               FROM role_permissions rp WHERE rp.role_id = ${alias}.id), '{}'::text[]) AS permissions,
   ${alias}.ticket_access, role_account_count(${alias}.id) AS account_count,
   ${alias}.created_at, ${alias}.updated_at`

/** One role of the organization in core's reply shape, or null. */
export async function loadRoleReply(db: Db, roleId: string, orgId: string) {
  const r = await db.query(
    `SELECT ${roleReplyColumns('r')} FROM roles r WHERE r.id = $1 AND r.organization_id = $2`,
    [roleId, orgId],
  )
  return r.rows[0] ?? null
}

/** A role's stored permissions and ticket access. */
export async function loadRolePermissions(db: Db, roleId: string): Promise<RolePermissions> {
  const r = await db.query(`SELECT ${roleShapeSql('r')} AS shape FROM roles r WHERE r.id = $1`, [roleId])
  return parseRolePermissions(r.rows[0]?.shape)
}

/**
 * Give core's five built-in roles of the organization the permissions in
 * STARTING_ROLES. Run at setup and at every startup; built-in roles cannot be
 * changed from the roles screen, so this is the only writer. Returns the
 * names of the roles it changed (empty on a second run).
 */
export async function syncBuiltInRoles(db: Db, orgId: string): Promise<string[]> {
  await db.query('SELECT core_create_built_in_roles($1)', [orgId])
  const changed: string[] = []
  for (const def of STARTING_ROLES.filter(r => r.is_built_in)) {
    const row = await db.query(
      `SELECT id FROM roles WHERE organization_id = $1 AND name = $2 AND is_built_in`,
      [orgId, def.name],
    )
    const id = row.rows[0]?.id as string | undefined
    if (!id) throw new Error(`built-in role ${def.name} is missing`)
    if (await saveRolePermissions(db, id, def)) changed.push(def.name)
    await db.query(
      `UPDATE roles SET description = $2 WHERE id = $1 AND description IS DISTINCT FROM $2`,
      [id, def.description],
    )
  }
  return changed
}

/**
 * The starting roles of a new organization: the built-ins (synced) and the
 * ordinary ones (HR), created once. Setup only.
 */
export async function createStartingRoles(db: Db, orgId: string, createdBy: string | null): Promise<void> {
  await syncBuiltInRoles(db, orgId)
  for (const def of STARTING_ROLES.filter(r => !r.is_built_in)) {
    const existing = await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [orgId, def.name])
    if (existing.rows[0]) continue
    const ins = await db.query(
      `INSERT INTO roles (organization_id, name, description, is_built_in, created_by)
       VALUES ($1, $2, $3, false, $4) RETURNING id`,
      [orgId, def.name, def.description, createdBy],
    )
    await saveRolePermissions(db, ins.rows[0].id, def)
  }
}

/** Run syncBuiltInRoles for the organization, if there is one (startup). */
export async function syncBuiltInRolesAtStartup(): Promise<void> {
  const org = await pool.query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
  if (!org.rows[0]) return
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const changed = await syncBuiltInRoles(client, org.rows[0].id)
    await client.query('COMMIT')
    if (changed.length) console.log(`[roles] built-in role permissions updated: ${changed.join(', ')}`)
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/**
 * The bootstrap owner: the person who runs setup. Core allows it once; a
 * second call for an account that already holds owner does nothing (setup
 * may be retried).
 */
export async function grantBootstrapOwner(db: Db, orgId: string, accountId: string): Promise<void> {
  await db.query(
    `INSERT INTO account_roles (account_id, role_id, granted_by)
     SELECT $2, r.id, NULL FROM roles r
      WHERE r.organization_id = $1 AND r.name = 'owner' AND r.is_built_in
        AND NOT EXISTS (SELECT 1 FROM account_roles ar WHERE ar.account_id = $2 AND ar.role_id = r.id)
     ON CONFLICT DO NOTHING`,
    [orgId, accountId],
  )
}

/**
 * Self-signup: an account the signup rules let in gets the default role of
 * its email domain (core's sign_in_domains rule, core_sign_in_domain_for),
 * with no granter; without a rule, the built-in member role. Core allows a
 * granter-less grant of member or of that default only, never admin or owner
 * (which are never a default). A default other than member needs a verified
 * email (core): an unverified sign-up gets member instead, when member is
 * within the domain's maximum, else no role until an administrator grants
 * one. The account that sets
 * Aegis up is skipped: setup makes it the owner.
 */
export async function grantSignupDefaultRole(db: Db, accountId: string): Promise<void> {
  await db.query(
    `INSERT INTO account_roles (account_id, role_id, granted_by)
     SELECT x.account_id, x.role_id, NULL
       FROM (SELECT a.id AS account_id,
                    CASE WHEN rule.default_role_id IS NULL THEN core_member_role(a.organization_id)
                         WHEN rule.default_role_id = core_member_role(a.organization_id) OR a.email_verified
                           THEN rule.default_role_id
                         WHEN rule.maximum_role_id IS NULL
                           OR core_role_within(core_member_role(a.organization_id), rule.maximum_role_id)
                           THEN core_member_role(a.organization_id)
                    END AS role_id
               FROM accounts a
               JOIN organizations o ON o.id = a.organization_id
               CROSS JOIN LATERAL core_sign_in_domain_for(a.organization_id, a.email) AS rule
              WHERE a.id = $1 AND o.setup_completed_at IS NOT NULL) x
      WHERE x.role_id IS NOT NULL
     ON CONFLICT DO NOTHING`,
    [accountId],
  )
}

/**
 * Make the account hold exactly `roleIds`. A grant is never edited: roles
 * no longer wanted are removed and new ones granted by `grantedBy`.
 */
export async function setAccountRoles(db: Db, accountId: string, roleIds: string[], grantedBy: string): Promise<void> {
  const want = [...new Set(roleIds)]
  // The emergency account's role is given and taken only on Settings >
  // Emergency access (app/api/v1/recovery), never from a role picker.
  const recovery = await db.query(
    `SELECT 1 FROM roles WHERE id = ANY ($1::uuid[]) AND is_built_in AND name = 'recovery'`, [want])
  if ((recovery.rowCount ?? 0) > 0) throw new RecoveryRoleRefused()
  // Only an owner takes the owner role off an account. Core checks who
  // grants owner, and keeps the last owner, but lets any admin remove one.
  const removesOwner = await db.query(
    `SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id
      WHERE ar.account_id = $1 AND r.is_built_in AND r.name = 'owner'
        AND NOT (ar.role_id = ANY ($2::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM accounts g WHERE g.id = $3
                          AND core_account_holds_built_in_role(g.id, g.organization_id, ARRAY['owner']))`,
    [accountId, want, grantedBy],
  )
  if ((removesOwner.rowCount ?? 0) > 0) throw new OwnerRoleRefused()
  // Grant first, so replacing one owner role with another never leaves the
  // organization without an owner in between.
  await db.query(
    `INSERT INTO account_roles (account_id, role_id, granted_by)
     SELECT $1, r, $3 FROM unnest($2::uuid[]) AS r
     ON CONFLICT DO NOTHING`,
    [accountId, want, grantedBy],
  )
  await db.query(
    `DELETE FROM account_roles WHERE account_id = $1 AND NOT (role_id = ANY ($2::uuid[]))`,
    [accountId, want],
  )
}

/** Refusal: only an owner removes the owner role (SQLSTATE 42501, like core's grant rules). */
export class OwnerRoleRefused extends Error {
  readonly code = '42501'
  constructor() {
    super('Only an owner can remove the owner role.')
    this.name = 'OwnerRoleRefused'
  }
}

/** Refusal: the recovery role is not granted from a role picker (SQLSTATE 42501). */
export class RecoveryRoleRefused extends Error {
  readonly code = '42501'
  constructor() {
    super('The emergency account is set up on Settings > Emergency access.')
    this.name = 'RecoveryRoleRefused'
  }
}

/** Role ids an account holds. */
export async function accountRoleIds(db: Db, accountId: string): Promise<string[]> {
  const r = await db.query(`SELECT role_id FROM account_roles WHERE account_id = $1`, [accountId])
  return r.rows.map(x => x.role_id as string)
}
