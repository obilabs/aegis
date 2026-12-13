/**
 * Links between two items (migration 107, `item_links`).
 *
 * The one place the application reads and writes `item_links`. A link is
 * stored once, in a fixed order — (a_type, a_id) < (b_type, b_id), compared
 * byte-wise — and read from both sides. That order is decided here
 * (`canonicalPair`) and enforced by a CHECK in the database; nowhere else
 * should know about it.
 *
 * The database also checks that both ends exist, are in the link's
 * organization and do not belong to two different client companies, sets the
 * link's company, removes the links of a hard-deleted Aegis item (a trigger on
 * each Aegis item table), and writes every added or removed link to the audit
 * log. People, companies and locations are core tables without that trigger:
 * people and companies are only soft-deleted, and code that hard-deletes a
 * location removes its links with removeAllLinksOf() in the same transaction. The actor for that audit row is passed
 * here and handed to the trigger through transaction settings
 * (`aegis.actor_user_id`, `aegis.actor_ip`, and since migration 112
 * `aegis.actor_reason`) in the same statement.
 */

import { pool } from '@/lib/db'
import {
  ITEM_TYPES,
  PEOPLE_ROLES,
  PEOPLE_ROLE_ITEM_TYPES,
  PEOPLE_ROLE_LABELS,
  SINGLE_HOLDER_ROLES,
  assertRoleFits,
  isItemType,
  isPeopleRole,
  peopleRolesFor,
  rolesShownOutsideRelated,
  type ItemType,
  type PeopleRole,
} from '@/lib/item-types'
import { getTrackedRoles, roleTrackedSql, roleTurnedOffMessage } from '@/lib/people-role-settings'

// Re-exported so callers keep one import for links.
export {
  ITEM_TYPES, PEOPLE_ROLES, PEOPLE_ROLE_ITEM_TYPES, PEOPLE_ROLE_LABELS,
  assertRoleFits, isItemType, isPeopleRole, peopleRolesFor,
}
export type { ItemType, PeopleRole }

export interface ItemRef {
  type: ItemType
  id: string
}

export interface ItemLink {
  /** item_links.id */
  id: string
  /** The end that is not the item asked about. */
  other: ItemRef
  role: string | null
  note: string | null
  createdBy: string | null
  createdAt: Date
}

export interface LinkActor {
  userId?: string | null
  ip?: string | null
  /** Why, written to the audit row (migration 112), e.g. "released at offboarding". */
  reason?: string | null
}

/** The subset of pg's Pool / PoolClient used here, so a caller's transaction can be passed in. */
export interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ROLE_LENGTH = 50

function checkRef(ref: ItemRef): ItemRef {
  if (!isItemType(ref.type)) throw new Error(`Unknown item type: ${String(ref.type)}`)
  if (!UUID_RE.test(ref.id)) throw new Error(`Invalid ${ref.type} id`)
  return { type: ref.type, id: ref.id.toLowerCase() }
}

/** Byte-wise compare, the same as Postgres COLLATE "C" on these ASCII values. */
function compare(x: string, y: string): number {
  return x < y ? -1 : x > y ? 1 : 0
}

/**
 * Put two items in the order they are stored in: by type, then by id.
 * Ids compare as lowercase hex, which is the order Postgres gives uuids.
 */
export function canonicalPair(x: ItemRef, y: ItemRef): { a: ItemRef; b: ItemRef } {
  const p = checkRef(x)
  const q = checkRef(y)
  const byType = compare(p.type, q.type)
  const order = byType !== 0 ? byType : compare(p.id, q.id)
  if (order === 0) throw new Error('An item cannot be linked to itself')
  return order < 0 ? { a: p, b: q } : { a: q, b: p }
}

/** Trimmed role, or null for none. Throws if longer than the column allows. */
export function normalizeRole(role: string | null | undefined): string | null {
  if (role === null || role === undefined) return null
  const trimmed = role.trim()
  if (trimmed === '') return null
  if (trimmed.length > MAX_ROLE_LENGTH) throw new Error(`Link role longer than ${MAX_ROLE_LENGTH} characters`)
  return trimmed
}

// Sets the audit actor for the current transaction; referenced in FROM so it
// runs before the row is written and the audit trigger can read it. The
// reason is the statement's last parameter, so every write sets or clears it
// and it never carries over to the next write in the same transaction.
const actorCte = (reasonParam: number) => `actor AS (
  SELECT set_config('aegis.actor_user_id', $1::text, true) AS u,
         set_config('aegis.actor_ip', $2::text, true) AS ip,
         set_config('aegis.actor_reason', $${reasonParam}::text, true) AS r)`

function actorParams(actor: LinkActor | undefined): [string, string] {
  const userId = actor?.userId && UUID_RE.test(actor.userId) ? actor.userId : ''
  return [userId, actor?.ip ?? '']
}

function actorReason(actor: LinkActor | undefined): string {
  return actor?.reason?.trim().slice(0, 255) ?? ''
}

/**
 * Link two items. Returns the new link's id, or null when nothing was added
 * because the same link already exists (or, with `onePerPair`, any link
 * between the two items already exists, whatever its role).
 */
export async function addLink(
  input: {
    orgId: string
    from: ItemRef
    to: ItemRef
    role?: string | null
    note?: string | null
    actor?: LinkActor
    onePerPair?: boolean
  },
  db: Queryable = pool,
): Promise<string | null> {
  const { a, b } = canonicalPair(input.from, input.to)
  assertRoleFits(normalizeRole(input.role), a.type, b.type)
  const note = input.note?.trim() ? input.note.trim() : null
  const res = await db.query(
    `WITH ${actorCte(12)}
     INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role, note, created_by)
     SELECT $3::uuid, $4::text, $5::uuid, $6::text, $7::uuid, $8::text, $9::text, $10::uuid FROM actor
      WHERE NOT ($11::boolean AND EXISTS (
        SELECT 1 FROM item_links
         WHERE organization_id = $3::uuid AND a_type = $4::text AND a_id = $5::uuid
           AND b_type = $6::text AND b_id = $7::uuid))
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      ...actorParams(input.actor),
      input.orgId, a.type, a.id, b.type, b.id,
      normalizeRole(input.role), note,
      input.actor?.userId && UUID_RE.test(input.actor.userId) ? input.actor.userId : null,
      input.onePerPair === true,
      actorReason(input.actor),
    ],
  )
  return res.rows[0]?.id ?? null
}

/**
 * Unlink two items. With `role` undefined every link between them goes;
 * otherwise only the link with that role (null = the link without a role).
 * Returns how many links were removed.
 */
export async function removeLinks(
  input: { orgId: string; from: ItemRef; to: ItemRef; role?: string | null; actor?: LinkActor },
  db: Queryable = pool,
): Promise<number> {
  const { a, b } = canonicalPair(input.from, input.to)
  const anyRole = input.role === undefined
  const res = await db.query(
    `WITH ${actorCte(10)}
     DELETE FROM item_links il USING actor
      WHERE il.organization_id = $3 AND il.a_type = $4 AND il.a_id = $5 AND il.b_type = $6 AND il.b_id = $7
        AND ($8::boolean OR COALESCE(il.role, '') = COALESCE($9::text, ''))`,
    [...actorParams(input.actor), input.orgId, a.type, a.id, b.type, b.id, anyRole, anyRole ? null : normalizeRole(input.role), actorReason(input.actor)],
  )
  return res.rowCount ?? 0
}

/** Every link of one item, newest first, optionally only those to one type. */
export async function listLinks(
  input: { orgId: string; item: ItemRef; otherType?: ItemType },
  db: Queryable = pool,
): Promise<ItemLink[]> {
  const item = checkRef(input.item)
  if (input.otherType !== undefined && !isItemType(input.otherType)) {
    throw new Error(`Unknown item type: ${String(input.otherType)}`)
  }
  const res = await db.query(
    `SELECT id, other_type, other_id, role, note, created_by, created_at FROM (
       SELECT id, b_type AS other_type, b_id AS other_id, role, note, created_by, created_at
         FROM item_links WHERE organization_id = $1 AND a_type = $2 AND a_id = $3
       UNION ALL
       SELECT id, a_type, a_id, role, note, created_by, created_at
         FROM item_links WHERE organization_id = $1 AND b_type = $2 AND b_id = $3
     ) l
     WHERE $4::text IS NULL OR other_type = $4
     ORDER BY created_at DESC, id`,
    [input.orgId, item.type, item.id, input.otherType ?? null],
  )
  return res.rows.map((r: any) => ({
    id: r.id,
    other: { type: r.other_type, id: r.other_id },
    role: r.role,
    note: r.note,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }))
}

/**
 * For each of several items of one type, how many distinct items of another
 * type it is linked to. Items with no links are absent from the map.
 */
export async function countLinkedItems(
  input: { orgId: string; itemType: ItemType; itemIds: string[]; otherType: ItemType },
  db: Queryable = pool,
): Promise<Map<string, number>> {
  if (!isItemType(input.itemType) || !isItemType(input.otherType)) throw new Error('Unknown item type')
  const counts = new Map<string, number>()
  if (input.itemIds.length === 0) return counts
  const res = await db.query(
    `SELECT item_id, count(DISTINCT other_id)::int AS n FROM (
       SELECT a_id AS item_id, b_id AS other_id FROM item_links
        WHERE organization_id = $1 AND a_type = $2 AND a_id = ANY($3::uuid[]) AND b_type = $4
       UNION ALL
       SELECT b_id, a_id FROM item_links
        WHERE organization_id = $1 AND b_type = $2 AND b_id = ANY($3::uuid[]) AND a_type = $4
     ) l GROUP BY item_id`,
    [input.orgId, input.itemType, input.itemIds, input.otherType],
  )
  for (const r of res.rows) counts.set(r.item_id, r.n)
  return counts
}

/**
 * For each of several items of one type, how many distinct items it is linked
 * to, of any type: the "Used on (N)" and Related panel count. Leaves out the
 * people roles that the item's People section shows instead (see
 * isShownInPeople) and people roles the organization does not track
 * (lib/people-role-settings.ts), so the number matches the Related panel's total.
 */
export async function countRelatedItems(
  input: { orgId: string; itemType: ItemType; itemIds: string[] },
  db: Queryable = pool,
): Promise<Map<string, number>> {
  if (!isItemType(input.itemType)) throw new Error('Unknown item type')
  const counts = new Map<string, number>()
  if (input.itemIds.length === 0) return counts
  const skipRoles = rolesShownOutsideRelated(input.itemType)
  const res = await db.query(
    `SELECT item_id, count(DISTINCT (other_type, other_id))::int AS n FROM (
       SELECT a_id AS item_id, b_type AS other_type, b_id AS other_id, role FROM item_links
        WHERE organization_id = $1 AND a_type = $2 AND a_id = ANY($3::uuid[])
       UNION ALL
       SELECT b_id, a_type, a_id, role FROM item_links
        WHERE organization_id = $1 AND b_type = $2 AND b_id = ANY($3::uuid[])
     ) l
     CROSS JOIN (SELECT settings FROM organizations WHERE id = $1) org
     WHERE NOT (COALESCE(role, '') = ANY($4::text[]))
       AND ${roleTrackedSql('org.settings', 'l.role')}
     GROUP BY item_id`,
    [input.orgId, input.itemType, input.itemIds, skipRoles],
  )
  for (const r of res.rows) counts.set(r.item_id, r.n)
  return counts
}

/**
 * Remove every link of these items, on the caller's client (and so inside the
 * caller's transaction). For a purge, which must count what it removes, and
 * for a hard-deleted location (core table, no trigger). A plain hard delete of
 * an Aegis item does this by itself through the database.
 */
export async function removeAllLinksOf(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> },
  itemType: ItemType,
  itemIds: string[],
): Promise<number> {
  if (!isItemType(itemType)) throw new Error(`Unknown item type: ${String(itemType)}`)
  const res = await db.query(
    `DELETE FROM item_links
      WHERE (a_type = $1 AND a_id = ANY($2::uuid[]))
         OR (b_type = $1 AND b_id = ANY($2::uuid[]))`,
    [itemType, itemIds],
  )
  return res.rowCount ?? 0
}

/** Answer to a request that still sends an application's owner_id (dropped in migration 109; owners are on the service since 111). */
export const OWNER_MOVED =
  'owner_id is no longer stored on the application. The owner is set on its service: POST /api/portal/items/service/<id>/people with { "contactId": ..., "role": "service_owner" }.'

/** Answer to a request that still sends catalog_items.owner_id (dropped in migration 110). */
export const CATALOG_OWNER_MOVED =
  'owner_id is no longer stored on the catalog item. Set its owner with POST /api/portal/items/catalog_item/<id>/people and { "contactId": ..., "role": "catalog_item_owner" }.'

/** Whether the id is an application of this organization (for a catalog item's application_id). */
export async function isOrgApplication(orgId: string, applicationId: unknown, db: Queryable = pool): Promise<boolean> {
  if (typeof applicationId !== 'string' || !UUID_RE.test(applicationId)) return false
  const res = await db.query('SELECT 1 FROM applications WHERE id = $1 AND organization_id = $2', [applicationId, orgId])
  return res.rows.length > 0
}

/** A person holding a people role for an item, as shown on the item. */
export interface ItemPerson {
  /** item_links.id */
  linkId: string
  role: PeopleRole
  contactId: string
  name: string
  email: string | null
  companyName: string | null
  /** The contact was deleted (soft): they held the role and have left. */
  former: boolean
}

/**
 * The people roles of one item, departed people included (shown as former).
 * Roles the organization does not track are left out; their links stay.
 * Ordered by role, then name.
 */
export async function listPeople(
  input: { orgId: string; item: ItemRef },
  db: Queryable = pool,
): Promise<ItemPerson[]> {
  const item = checkRef(input.item)
  if (item.type === 'contact') throw new Error('A contact has no people roles of its own')
  const res = await db.query(
    `SELECT l.id, l.role, c.id AS contact_id,
            NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name,
            c.email, co.name AS company_name, c.deleted_at IS NOT NULL AS former
       FROM (
         SELECT id, b_id AS contact_id, role FROM item_links
          WHERE organization_id = $1 AND a_type = $2 AND a_id = $3 AND b_type = 'contact'
         UNION ALL
         SELECT id, a_id, role FROM item_links
          WHERE organization_id = $1 AND b_type = $2 AND b_id = $3 AND a_type = 'contact'
       ) l
       JOIN people c ON c.id = l.contact_id
       LEFT JOIN companies co ON co.id = c.company_id
       LEFT JOIN aegis_organization_details org ON org.organization_id = $1
      WHERE l.role = ANY($4::text[])
        AND ${roleTrackedSql('org.settings', 'l.role')}
      ORDER BY array_position($4::text[], l.role), c.deleted_at IS NOT NULL, name, l.id`,
    [input.orgId, item.type, item.id, [...PEOPLE_ROLES]],
  )
  return res.rows.map((r: any) => ({
    linkId: r.id,
    role: r.role,
    contactId: r.contact_id,
    name: r.name ?? r.email ?? 'Unnamed contact',
    email: r.email,
    companyName: r.company_name,
    former: r.former === true,
  }))
}

/** Thrown for a people-role request the item cannot take; the message is for the user. */
export class PeopleRoleError extends Error {}

function checkPeopleRole(item: ItemRef, role: unknown): PeopleRole {
  if (!isPeopleRole(role)) throw new PeopleRoleError(`Unknown role. Use one of: ${PEOPLE_ROLES.join(', ')}`)
  if (!PEOPLE_ROLE_ITEM_TYPES[role].includes(item.type)) {
    throw new PeopleRoleError(`A ${item.type} cannot have a ${PEOPLE_ROLE_LABELS[role].toLowerCase()}`)
  }
  return role
}

/**
 * Refuse a role the organization does not track. Its links are kept as they
 * are, hidden, until the role is turned back on, so they are neither added
 * to nor removed.
 */
export async function assertTracked(orgId: string, role: PeopleRole, db: Queryable = pool): Promise<void> {
  if (!(await getTrackedRoles(orgId, db)).includes(role)) throw new PeopleRoleError(roleTurnedOffMessage(role))
}

/**
 * Give a contact a people role on an item. For a role one person holds at a
 * time (service owner) the previous holder is replaced, in one
 * transaction. Returns false when the contact already holds the role.
 */
export async function addPerson(input: {
  orgId: string
  item: ItemRef
  contactId: string
  role: unknown
  actor?: LinkActor
}): Promise<boolean> {
  const item = checkRef(input.item)
  const role = checkPeopleRole(item, input.role)
  const contact: ItemRef = { type: 'contact', id: input.contactId }
  if (!SINGLE_HOLDER_ROLES.includes(role)) {
    await assertTracked(input.orgId, role)
    return (await addLink({ orgId: input.orgId, from: item, to: contact, role, actor: input.actor })) !== null
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await assertTracked(input.orgId, role, client)
    const current = await listPeople({ orgId: input.orgId, item }, client)
    const holders = current.filter(p => p.role === role)
    if (holders.some(p => p.contactId === contact.id.toLowerCase())) {
      await client.query('ROLLBACK')
      return false
    }
    for (const p of holders) {
      await removeLinks({ orgId: input.orgId, from: item, to: { type: 'contact', id: p.contactId }, role, actor: input.actor }, client)
    }
    const id = await addLink({ orgId: input.orgId, from: item, to: contact, role, actor: input.actor }, client)
    await client.query('COMMIT')
    return id !== null
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Take a people role away from a contact (not one that is turned off). Returns whether a link was removed. */
export async function removePerson(input: {
  orgId: string
  item: ItemRef
  contactId: string
  role: unknown
  actor?: LinkActor
}): Promise<boolean> {
  const item = checkRef(input.item)
  const role = checkPeopleRole(item, input.role)
  await assertTracked(input.orgId, role)
  const n = await removeLinks({
    orgId: input.orgId, from: item, to: { type: 'contact', id: input.contactId }, role, actor: input.actor,
  })
  return n > 0
}

/**
 * The user account of a service's owner: the service_owner link's contact,
 * through accounts.person_id. Null when the service has no owner or the owner
 * has no account. Requests for the service's applications are routed through
 * lib/request-routing.ts, which skips an owner who has left.
 */
export async function serviceOwnerUserId(
  orgId: string,
  serviceId: string,
  db: Queryable = pool,
): Promise<string | null> {
  if (!UUID_RE.test(serviceId)) return null
  const res = await db.query(
    `SELECT u.id
       FROM item_links il
       JOIN accounts u ON u.person_id = il.a_id AND u.organization_id = il.organization_id
                      AND u.status <> 'deleted'
      WHERE il.organization_id = $1 AND il.b_type = 'service' AND il.b_id = $2
        AND il.a_type = 'contact' AND il.role = 'service_owner'
      ORDER BY u.created_at, u.id
      LIMIT 1`,
    [orgId, serviceId],
  )
  return res.rows[0]?.id ?? null
}
