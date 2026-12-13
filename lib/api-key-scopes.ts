/**
 * API key scope helpers — role-to-scope mapping, quota, intersection.
 *
 * Spec: openspec/changes/api-keys-typed-scoped/design.md (D4)
 *
 * Three exported helpers:
 *   - userMaxScopes(userId): the set of canonical scopes a user can grant
 *     on a personal key: the permissions of their role. This
 *     is the ceiling — the user can never grant scopes that exceed their
 *     own in-app permissions.
 *   - personalKeysForUser(userId): { count, keys } for the org's personal
 *     keys owned by this user. Used by the quota check and the
 *     non-admin list view.
 *   - intersectScopes(requested, allowed): given a requested scope array
 *     and the user's ceiling, returns the subset that's actually
 *     granted + the dropped scopes for UI display.
 */

import type { AegisPermission } from '@obilabs/core'
import { query, queryOne } from './db'
import { accountRoleShapeSql, parseRolePermissions } from './roles'

export const PERSONAL_KEY_QUOTA = 5

/**
 * Every signed-in user may use the knowledge base and the AI assistant, so a
 * personal key may carry those scopes whatever the role says.
 */
const BASELINE_SCOPES: AegisPermission[] = ['kb:read', 'ai:write']

/**
 * The maximum scope set a user can grant on a personal API key: their role's
 * permissions (the same list as API key scopes) plus the baseline. A role
 * with `admin:full` returns just the wildcard.
 */
export async function userMaxScopes(userId: string): Promise<AegisPermission[]> {
  const row = await queryOne<{ permissions: unknown }>(
    `SELECT ${accountRoleShapeSql('ac.id')} AS permissions
       FROM accounts ac
      WHERE ac.id = $1`,
    [userId],
  )
  const role = parseRolePermissions(row?.permissions)
  if (role.permissions.includes('admin:full')) return ['admin:full']
  return Array.from(new Set([...BASELINE_SCOPES, ...role.permissions])).sort()
}

export interface PersonalKeyListItem {
  id: string
  key_prefix: string
  name: string
  scopes: string[]
  last_used_at: Date | null
  expires_at: Date | null
  created_at: Date
  is_active: boolean
}

export interface PersonalKeyList {
  count: number
  keys: PersonalKeyListItem[]
}

/**
 * Return the count of non-revoked personal keys owned by this user, plus
 * the list itself. Used both by the quota check (count) and the
 * non-admin list view (keys).
 *
 * Non-revoked = revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW()).
 * Revoked keys don't count toward the per-user quota.
 */
export async function personalKeysForUser(userId: string): Promise<PersonalKeyList> {
  const keys = await query<PersonalKeyListItem>(
    `SELECT id, key_prefix, name, scopes, last_used_at, expires_at,
            created_at, (revoked_at IS NULL) AS is_active
       FROM api_keys
      WHERE key_type = 'personal'
        AND account_id = $1
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
      ORDER BY created_at DESC`,
    [userId],
  )
  return { count: keys.length, keys }
}

export interface IntersectionResult {
  /** Scopes that survived the ceiling check — what the key actually gets. */
  granted: AegisPermission[]
  /** Scopes the user requested but isn't allowed to grant — for UI hint. */
  dropped: AegisPermission[]
}

/**
 * Intersect a requested scope set with the user's ceiling. Anything the
 * user can't grant gets dropped (silently from the key's perspective,
 * loudly via the dropped array so the UI can show "we removed these").
 *
 * Special case: if the ceiling includes admin:full, every requested
 * scope is granted (admin:full is the wildcard).
 */
export function intersectScopes(
  requested: readonly AegisPermission[],
  allowed: readonly AegisPermission[],
): IntersectionResult {
  if (allowed.includes('admin:full')) {
    return { granted: [...requested], dropped: [] }
  }
  const allowedSet = new Set<string>(allowed)
  const granted: AegisPermission[] = []
  const dropped: AegisPermission[] = []
  for (const scope of requested) {
    if (allowedSet.has(scope)) {
      granted.push(scope)
    } else {
      dropped.push(scope)
    }
  }
  return { granted, dropped }
}

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * Core lets only an active built-in owner or admin create a key holding
 * admin:full, and never adds admin:full to an existing key (its
 * api_keys_check_admin_full trigger). Checked before writing so the caller
 * gets a clear 403, not a database error. `existingScopes` is given for an
 * update. Null when the write may go ahead.
 */
export async function adminFullKeyRefusal(
  db: Db,
  accountId: string,
  scopes: readonly string[],
  existingScopes?: readonly string[] | null,
): Promise<string | null> {
  if (!scopes.includes('admin:full')) return null
  if (existingScopes && !existingScopes.includes('admin:full')) {
    return 'Full administrator access cannot be added to an existing key. Create a new key.'
  }
  if (existingScopes) return null
  const r = await db.query(
    `SELECT core_account_is_admin(a.id, a.organization_id) AS ok FROM accounts a WHERE a.id = $1`,
    [accountId],
  )
  return r.rows[0]?.ok === true
    ? null
    : 'Only an active owner or admin can create a key with full administrator access.'
}

/** The database refused an api_keys write (SQLSTATE 42501): a 403 with a fixed message. */
export function apiKeyWriteRefusal(err: unknown): { status: 403; message: string } | null {
  const e = err as { code?: string } | null
  if (e?.code !== '42501') return null
  return { status: 403, message: 'Only an active owner or admin can give a key full administrator access.' }
}
