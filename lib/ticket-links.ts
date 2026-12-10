/**
 * The assets, KB articles and documents linked to a ticket, in the row shapes
 * the ticket API has always returned (they were separate join tables until
 * migration 107; now they are item_links, read through lib/item-links.ts).
 *
 * Shared by GET /api/portal/tickets/[id] and GET /api/portal/tickets/[id]/links
 * so the two cannot drift.
 */

import { pool } from '@/lib/db'
import { listLinks, type ItemLink, type ItemType } from '@/lib/item-links'

/** The role ticket links had as `link_type` when none was given. */
export const DEFAULT_TICKET_LINK_TYPE = 'reference'

/** A ticket's asset link marked primary carries this role. */
export const PRIMARY_ROLE = 'primary'

async function linksTo(orgId: string, ticketId: string, otherType: ItemType) {
  const links = await listLinks({ orgId, item: { type: 'ticket', id: ticketId }, otherType })
  return { links, ids: [...new Set(links.map(l => l.other.id))] }
}

function byId<T extends { id: string }>(rows: T[]): Map<string, T> {
  return new Map(rows.map(r => [r.id, r]))
}

function join<T extends { id: string }, R>(links: ItemLink[], rows: T[], shape: (l: ItemLink, row: T) => R): R[] {
  const found = byId(rows)
  const out: R[] = []
  for (const l of links) {
    const row = found.get(l.other.id)
    if (row) out.push(shape(l, row))
  }
  return out
}

export async function fetchTicketAssets(orgId: string, ticketId: string) {
  const { links, ids } = await linksTo(orgId, ticketId, 'asset')
  if (ids.length === 0) return []
  const { rows } = await pool.query(
    `SELECT a.id, a.name, a.asset_tag, a.status, at.name AS type_name
       FROM assets a LEFT JOIN asset_types at ON a.type_id = at.id
      WHERE a.id = ANY($1::uuid[])`,
    [ids],
  )
  const out = join(links, rows, (l, a) => ({
    link_id: l.id,
    is_primary: l.role === PRIMARY_ROLE,
    notes: l.note,
    linked_at: l.createdAt,
    id: a.id,
    name: a.name,
    asset_tag: a.asset_tag,
    status: a.status,
    type_name: a.type_name,
  }))
  // Primary first, then by name (the order the old query gave).
  return out.sort((x, y) =>
    Number(y.is_primary) - Number(x.is_primary) || String(x.name).localeCompare(String(y.name)))
}

/** The most related assets the MTP ticket detail returns. */
export const MTP_RELATED_ASSETS_MAX = 10

/** One entry of `related_assets` in GET /api/v1/mtp/tickets/[id]. */
export interface MtpRelatedAsset {
  name: string
  /** YYYY-MM-DD, or null when the asset has no warranty date. */
  warranty_expire: string | null
  is_important: boolean
}

/**
 * The related-asset preview of the MTP ticket detail: at most ten, exactly
 * the three fields `{ name, warranty_expire, is_important }` in that order.
 * This is a wire contract with installed MTPs; never add, rename or reorder
 * a field. Order: newest link first (the order of listLinks).
 */
export async function fetchMtpRelatedAssets(orgId: string, ticketId: string): Promise<MtpRelatedAsset[]> {
  const { links, ids } = await linksTo(orgId, ticketId, 'asset')
  if (ids.length === 0) return []
  const { rows } = await pool.query(
    `SELECT a.id, a.name, a.warranty_expire, a.is_important
       FROM assets a
      WHERE a.id = ANY($1::uuid[])
        AND a.organization_id = $2`,
    [ids, orgId],
  )
  const seen = new Set<string>()
  const out: MtpRelatedAsset[] = []
  for (const entry of join(links, rows, (_l, a) => a)) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    out.push({
      name: entry.name,
      warranty_expire: entry.warranty_expire
        ? (entry.warranty_expire as Date).toISOString().slice(0, 10)
        : null,
      is_important: entry.is_important,
    })
    if (out.length === MTP_RELATED_ASSETS_MAX) break
  }
  return out
}

export async function fetchTicketKbArticles(orgId: string, ticketId: string) {
  const { links, ids } = await linksTo(orgId, ticketId, 'kb_article')
  if (ids.length === 0) return []
  const { rows } = await pool.query(
    `SELECT a.id, a.title, a.slug, a.summary, c.name AS category_name, c.slug AS category_slug
       FROM kb_articles a LEFT JOIN kb_categories c ON a.category_id = c.id
      WHERE a.id = ANY($1::uuid[])`,
    [ids],
  )
  // listLinks is newest first, the order the old query gave.
  return join(links, rows, (l, a) => ({
    link_id: l.id,
    link_type: l.role ?? DEFAULT_TICKET_LINK_TYPE,
    linked_at: l.createdAt,
    id: a.id,
    title: a.title,
    slug: a.slug,
    summary: a.summary,
    category_name: a.category_name,
    category_slug: a.category_slug,
  }))
}

export async function fetchTicketDocuments(orgId: string, ticketId: string) {
  const { links, ids } = await linksTo(orgId, ticketId, 'document')
  if (ids.length === 0) return []
  const { rows } = await pool.query(
    'SELECT d.id, d.title FROM documents d WHERE d.id = ANY($1::uuid[])',
    [ids],
  )
  return join(links, rows, (l, d) => ({
    link_id: l.id,
    link_type: l.role ?? DEFAULT_TICKET_LINK_TYPE,
    linked_at: l.createdAt,
    id: d.id,
    title: d.title,
  }))
}
