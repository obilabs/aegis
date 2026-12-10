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
 * link's company, removes a hard-deleted item's links, and writes every added
 * or removed link to the audit log. The actor for that audit row is passed
 * here and handed to the trigger through transaction settings
 * (`aegis.actor_user_id`, `aegis.actor_ip`) in the same statement.
 */

import { pool } from '@/lib/db'

/** Every item type a link may join. Same list as the CHECK in migration 107. */
export const ITEM_TYPES = [
  'asset',
  'credential',
  'contact',
  'kb_article',
  'document',
  'domain',
  'website',
  'certificate',
  'software',
  'network',
  'location',
  'system',
  'ticket',
  'recurring_ticket',
  'project',
  'company',
] as const

export type ItemType = (typeof ITEM_TYPES)[number]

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
}

/** The subset of pg's Pool / PoolClient used here, so a caller's transaction can be passed in. */
export interface Queryable {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_ROLE_LENGTH = 50

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && (ITEM_TYPES as readonly string[]).includes(value)
}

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
// runs before the row is written and the audit trigger can read it.
const ACTOR_CTE = `actor AS (
  SELECT set_config('aegis.actor_user_id', $1::text, true) AS u,
         set_config('aegis.actor_ip', $2::text, true) AS ip)`

function actorParams(actor: LinkActor | undefined): [string, string] {
  const userId = actor?.userId && UUID_RE.test(actor.userId) ? actor.userId : ''
  return [userId, actor?.ip ?? '']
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
  const note = input.note?.trim() ? input.note.trim() : null
  const res = await db.query(
    `WITH ${ACTOR_CTE}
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
    `WITH ${ACTOR_CTE}
     DELETE FROM item_links il USING actor
      WHERE il.organization_id = $3 AND il.a_type = $4 AND il.a_id = $5 AND il.b_type = $6 AND il.b_id = $7
        AND ($8::boolean OR COALESCE(il.role, '') = COALESCE($9::text, ''))`,
    [...actorParams(input.actor), input.orgId, a.type, a.id, b.type, b.id, anyRole, anyRole ? null : normalizeRole(input.role)],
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
 * Remove every link of these items, on the caller's client (and so inside the
 * caller's transaction). For a purge, which must count what it removes; a
 * plain hard delete of the item does this by itself through the database.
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
