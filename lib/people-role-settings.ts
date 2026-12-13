/**
 * Which people roles the organization tracks (Settings > People roles).
 *
 * Stored once: aegis_organization_details.settings.people_roles_tracked, an array of the
 * optional role names below. A missing key (or anything that is not an
 * array) means every role is tracked, so an install from before this setting
 * loses nothing. license_holder is not optional: it is how seats are counted.
 *
 * An untracked role is hidden, never removed: its links stay in item_links,
 * People panels, lists and Related leave them out, new ones are refused, and
 * turning the role back on shows them again. Request routing ignores an
 * untracked service_owner or catalog_item_owner, so the request goes to IT.
 *
 * No database import: the pure parts are safe in the browser, and the reader
 * and writer take the caller's pool or client.
 */

import { PEOPLE_ROLES, PEOPLE_ROLE_LABELS, isPeopleRole, type PeopleRole } from '@/lib/item-types'

/** The settings key. */
export const PEOPLE_ROLES_TRACKED_KEY = 'people_roles_tracked'

/** Roles the admin may turn off, in the order the settings page lists them. */
export const OPTIONAL_PEOPLE_ROLES = [
  'service_owner', 'sme', 'site_contact', 'owner', 'vendor_contact', 'catalog_item_owner',
] as const satisfies readonly PeopleRole[]
export type OptionalPeopleRole = (typeof OPTIONAL_PEOPLE_ROLES)[number]

/** What each optional role is for, as the settings page shows it. */
export const PEOPLE_ROLE_EXPLANATIONS: Record<OptionalPeopleRole, string> = {
  service_owner: 'Service owner. Approves who gets access to a service before they use it.',
  sme: 'Subject matter expert. Knows a service or asset well and answers people\'s questions before they go to the admins.',
  site_contact: 'Site contact. The person to ask about a location.',
  owner: 'Owner. Accountable for an asset, application, service or knowledge base article.',
  vendor_contact: 'Vendor contact. The person to reach at a vendor company.',
  catalog_item_owner: 'Catalog item owner. Approves one catalog item instead of the service owner.',
}

export function isOptionalPeopleRole(value: unknown): value is OptionalPeopleRole {
  return typeof value === 'string' && (OPTIONAL_PEOPLE_ROLES as readonly string[]).includes(value)
}

/**
 * The people roles tracked, given the organization settings. Every people role
 * when the key is missing or not an array; otherwise the optional roles it
 * names (unknown names ignored) plus every role that is not optional.
 * Ordered as PEOPLE_ROLES.
 */
export function trackedRoles(settings: unknown): PeopleRole[] {
  const stored = settings && typeof settings === 'object'
    ? (settings as Record<string, unknown>)[PEOPLE_ROLES_TRACKED_KEY]
    : undefined
  if (!Array.isArray(stored)) return [...PEOPLE_ROLES]
  return PEOPLE_ROLES.filter(r => !isOptionalPeopleRole(r) || stored.includes(r))
}

/** The optional roles among `tracked`, in settings-page order (what is stored). */
export function optionalTracked(tracked: readonly PeopleRole[]): OptionalPeopleRole[] {
  return OPTIONAL_PEOPLE_ROLES.filter(r => tracked.includes(r))
}

/** Whether a link with this role is shown: any role that is not a people role, or a tracked one. */
export function isRoleShown(role: string | null, tracked: readonly PeopleRole[]): boolean {
  return !isPeopleRole(role) || tracked.includes(role)
}

/** The answer to a request that uses a role that is turned off. */
export function roleTurnedOffMessage(role: PeopleRole): string {
  return `The ${PEOPLE_ROLE_LABELS[role]} role is turned off in Settings > People roles`
}

/** Check a request body's list of tracked roles: an array of optional role names. */
export function parseTrackedInput(
  value: unknown,
): { ok: true; value: OptionalPeopleRole[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: 'tracked must be a list of role names' }
  for (const v of value) {
    if (!isOptionalPeopleRole(v)) {
      return { ok: false, error: `Unknown role ${JSON.stringify(v)}. Use any of: ${OPTIONAL_PEOPLE_ROLES.join(', ')}` }
    }
  }
  return { ok: true, value: OPTIONAL_PEOPLE_ROLES.filter(r => value.includes(r)) }
}

/**
 * SQL that is true when `roleExpr` is shown under `settingsExpr` (an
 * aegis_organization_details.settings value): the same rule as isRoleShown(role,
 * trackedRoles(settings)), for queries that cannot call back into
 * TypeScript (request routing, lists). Both arguments are SQL expressions
 * written by the caller, never user input.
 */
export function roleTrackedSql(settingsExpr: string, roleExpr: string): string {
  const optional = OPTIONAL_PEOPLE_ROLES.map(r => `'${r}'`).join(', ')
  const key = `'${PEOPLE_ROLES_TRACKED_KEY}'`
  return `(COALESCE(${roleExpr}, '') <> ALL (ARRAY[${optional}]::text[])
       OR jsonb_typeof(${settingsExpr} -> ${key}) IS DISTINCT FROM 'array'
       OR (${settingsExpr} -> ${key}) @> to_jsonb((${roleExpr})::text))`
}

/** The subset of pg's Pool / PoolClient used here. */
interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>
}

/** The people roles this organization tracks. */
export async function getTrackedRoles(orgId: string, db: Queryable): Promise<PeopleRole[]> {
  const res = await db.query('SELECT settings FROM aegis_organization_details WHERE organization_id = $1', [orgId])
  return trackedRoles(res.rows[0]?.settings)
}

/**
 * Store which optional roles are tracked. Returns the tracked roles before
 * and after, for the audit log. Links are not touched.
 */
export async function setTrackedRoles(
  orgId: string,
  tracked: readonly OptionalPeopleRole[],
  db: Queryable,
): Promise<{ before: PeopleRole[]; after: PeopleRole[] }> {
  const value = OPTIONAL_PEOPLE_ROLES.filter(r => tracked.includes(r))
  // The organization row is locked so two saves cannot interleave; its
  // details row may not exist yet, so it is written with an upsert.
  const res = await db.query(
    `WITH prev AS (
       SELECT o.id, d.settings FROM organizations o
         LEFT JOIN aegis_organization_details d ON d.organization_id = o.id
        WHERE o.id = $1
        FOR UPDATE OF o
     )
     INSERT INTO aegis_organization_details AS d (organization_id, settings)
     SELECT prev.id, jsonb_set(COALESCE(prev.settings, '{}'::jsonb), '{${PEOPLE_ROLES_TRACKED_KEY}}', $2::jsonb) FROM prev
     ON CONFLICT (organization_id) DO UPDATE
        SET settings = jsonb_set(COALESCE(d.settings, '{}'::jsonb), '{${PEOPLE_ROLES_TRACKED_KEY}}', $2::jsonb),
            updated_at = NOW()
     RETURNING (SELECT settings FROM prev) AS before, d.settings AS after`,
    [orgId, JSON.stringify(value)],
  )
  if (res.rows.length === 0) throw new Error('Organization not found')
  return { before: trackedRoles(res.rows[0].before), after: trackedRoles(res.rows[0].after) }
}

export interface RoleHolders {
  /** Distinct current people holding the role somewhere. */
  people: number
  /** Distinct people who have left (contact deleted) and still hold it. */
  formerPeople: number
  /** Every link with the role, kept whether or not the role is tracked. */
  links: number
}

/** For each people role, how many people hold it and how many links carry it. */
export async function roleHolderCounts(orgId: string, db: Queryable): Promise<Record<PeopleRole, RoleHolders>> {
  const res = await db.query(
    `SELECT l.role,
            count(DISTINCT c.id) FILTER (WHERE c.deleted_at IS NULL)::int AS people,
            count(DISTINCT c.id) FILTER (WHERE c.deleted_at IS NOT NULL)::int AS former_people,
            count(*)::int AS links
       FROM (
         SELECT role, a_id AS contact_id FROM item_links
          WHERE organization_id = $1 AND a_type = 'contact' AND role = ANY($2::text[])
         UNION ALL
         SELECT role, b_id FROM item_links
          WHERE organization_id = $1 AND b_type = 'contact' AND a_type <> 'contact' AND role = ANY($2::text[])
       ) l
       JOIN people c ON c.id = l.contact_id
      GROUP BY l.role`,
    [orgId, [...PEOPLE_ROLES]],
  )
  const counts = Object.fromEntries(
    PEOPLE_ROLES.map(r => [r, { people: 0, formerPeople: 0, links: 0 }]),
  ) as Record<PeopleRole, RoleHolders>
  for (const row of res.rows) {
    const role: unknown = row.role
    if (isPeopleRole(role)) counts[role] = { people: row.people, formerPeople: row.former_people, links: row.links }
  }
  return counts
}
