/**
 * The Related panel's server side: an item's links, grouped by the other
 * end's type, filtered to what the viewer may open.
 *
 * Links are read and written only through lib/item-links.ts. This module
 * decides, per item type, which items a viewer may see and change, using the
 * rule that type's own routes use (KB: kbVisibilityPredicate; credentials: the
 * vault's the credentials permissions, name only; documents: staff and folder access;
 * tickets: the ticket access filter; the rest: staff). A link shows only when
 * the viewer may see both ends; the viewer always sees the item asked about
 * (the route answers 404 otherwise), so a link to anything else they cannot
 * see is counted as hidden, with no name.
 */

import { pool } from '@/lib/db'
import { allows } from '@/lib/access-policy'
import type { UserPermissions } from '@/lib/permissions'
import { getTicketAccessFilter } from '@/lib/permissions'
import { kbVisibilityPredicate, resolveKbViewer, type KbViewer } from '@/lib/kb-visibility'
import { folderAccess, folderAccessFilter } from '@/lib/folder-access'
import {
  ITEM_TYPES,
  ITEM_TYPE_LABELS,
  isShownInPeople,
  linkRoleLabel,
  type ItemType,
} from '@/lib/item-types'
import type { ItemLink, ItemRef } from '@/lib/item-links'

export interface RelatedViewer {
  userId: string
  orgId: string
  perms: UserPermissions
  /** Names of the account's roles, matched against folder_permissions.role. */
  roleNames: string[]
  kb: KbViewer
}

/** An item the viewer may see, as the panel shows it. */
export interface SeenItem {
  id: string
  name: string
  /** Where it opens; null when the type has no page to open. */
  url: string | null
  /** Deleted (soft) or retired: still listed, not opened. */
  former: boolean
  /** The viewer may change this item, and so add or remove its links. */
  canEdit: boolean
}

export interface RelatedEntry extends SeenItem {
  type: ItemType
  links: { id: string; role: string | null; roleLabel: string | null; note: string | null }[]
}

export interface RelatedGroup {
  type: ItemType
  label: string
  count: number
  items: RelatedEntry[]
}

export interface RelatedResult {
  groups: RelatedGroup[]
  /** Linked items the viewer cannot open. */
  hidden: number
  /** Every linked item, seen or hidden: the "Used on (N)" number. */
  total: number
}

/** Build the viewer from the access context, the account's roles and its person. */
export async function relatedViewer(input: {
  userId: string
  orgId: string
  perms: UserPermissions
  roleNames: string[]
}): Promise<RelatedViewer> {
  const res = await pool.query('SELECT person_id FROM accounts WHERE id = $1', [input.userId])
  const kb = await resolveKbViewer(input.userId, res.rows[0]?.person_id ?? null)
  return { ...input, kb }
}

const isStaff = (v: RelatedViewer) => allows(v.perms, { level: 'staff' })

type Row = { id: string; name: string | null; former?: boolean; url_part?: string | null; author_id?: string | null }

interface TypeRule {
  /** The rows among `ids` the viewer may see. */
  load: (v: RelatedViewer, ids: string[]) => Promise<Row[]>
  url: (row: Row) => string | null
  canEdit: (v: RelatedViewer, row: Row) => boolean
}

async function rows(sql: string, params: unknown[]): Promise<Row[]> {
  return (await pool.query(sql, params)).rows as Row[]
}

/** A type only staff see and change, read from one table. */
function staffType(sql: string, url: (row: Row) => string | null): TypeRule {
  return {
    load: (v, ids) => (isStaff(v) ? rows(sql, [v.orgId, ids]) : Promise.resolve([])),
    url,
    canEdit: v => isStaff(v),
  }
}

const RULES: Partial<Record<ItemType, TypeRule>> = {
  asset: staffType(
    `SELECT id, name, (deleted_at IS NOT NULL) AS former FROM assets WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    r => `/portal/assets/${r.id}`,
  ),
  contact: staffType(
    `SELECT p.id, NULLIF(btrim(person_display_name(p)), '') AS name,
            (p.deleted_at IS NOT NULL) AS former
       FROM people p WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[])`,
    r => `/portal/contacts/${r.id}`,
  ),
  // The vault: the credentials permissions (admins always). Only the name is
  // read; nothing secret leaves the vault through a link.
  credential: {
    load: (v, ids) => allows(v.perms, { permission: 'credentials:read' })
      ? rows(`SELECT id, name, (deleted_at IS NOT NULL) AS former FROM credentials
               WHERE organization_id = $1 AND id = ANY($2::uuid[])`, [v.orgId, ids])
      : Promise.resolve([]),
    url: r => `/portal/credentials/${r.id}`,
    canEdit: v => allows(v.perms, { permission: 'credentials:write' }),
  },
  // The one KB visibility rule. Published, unexpired articles for everyone it
  // allows; drafts too for their author and for KB editors (settings).
  kb_article: {
    load: (v, ids) => {
      const vis = kbVisibilityPredicate(v.kb, { alias: 'a', startIndex: 5 })
      return rows(
        `SELECT a.id, a.title AS name, (a.deleted_at IS NOT NULL) AS former, a.author_id,
                COALESCE(c.slug, 'article') || '/' || a.slug AS url_part
           FROM kb_articles a
           LEFT JOIN kb_categories c ON c.id = a.category_id
          WHERE a.organization_id = $1 AND a.id = ANY($2::uuid[])
            AND ${vis.sql}
            AND ((a.status = 'published' AND (a.expires_at IS NULL OR a.expires_at > NOW()))
                 OR $3::boolean OR a.author_id = $4::uuid)`,
        [v.orgId, ids, allows(v.perms, { permission: 'kb:write' }), v.userId, ...vis.params],
      )
    },
    url: r => (r.url_part ? `/portal/kb/${r.url_part}` : null),
    canEdit: (v, r) => (!!r.author_id && r.author_id === v.userId) || allows(v.perms, { permission: 'kb:write' }),
  },
  // Staff only, as the documents pages are (app/portal/documents/layout.tsx),
  // and then only outside folders the viewer is kept out of.
  document: {
    load: (v, ids) => {
      if (!isStaff(v)) return Promise.resolve([])
      const folder = folderAccessFilter(folderAccess(v.perms, v.roleNames), 3, { folderId: 'd.folder_id', nullable: true })
      return rows(
        `SELECT d.id, d.title AS name, (d.deleted_at IS NOT NULL) AS former
           FROM documents d
           LEFT JOIN folders f ON f.id = d.folder_id
          WHERE d.organization_id = $1 AND d.id = ANY($2::uuid[]) ${folder.clause}`,
        [v.orgId, ids, ...folder.params],
      )
    },
    url: r => `/portal/documents/${r.id}`,
    canEdit: v => isStaff(v),
  },
  domain: staffType(
    `SELECT id, name, NOT COALESCE(is_active, true) AS former FROM domains WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    r => `/portal/operations/domains/${r.id}`,
  ),
  certificate: staffType(
    `SELECT id, name, NOT COALESCE(is_active, true) AS former FROM certificates WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    () => '/portal/operations/certificates',
  ),
  network: staffType(
    `SELECT id, name, NOT COALESCE(is_active, true) AS former FROM networks WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    () => '/portal/operations/networks',
  ),
  location: staffType(
    `SELECT id, name FROM locations WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    () => null,
  ),
  company: staffType(
    `SELECT id, name, NOT COALESCE(is_active, true) AS former FROM companies WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    r => `/portal/companies/${r.id}`,
  ),
  project: staffType(
    `SELECT id, name FROM projects WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    () => null,
  ),
  recurring_ticket: staffType(
    `SELECT id, 'Recurring ticket (' || frequency || ')' AS name, NOT COALESCE(is_active, true) AS former
       FROM recurring_tickets WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    () => null,
  ),
  // Services, their applications and licenses: staff see them, admins change
  // them, as Settings > Services does. Opening one leads to its service.
  application: {
    ...staffType(
      `SELECT id, name, NOT COALESCE(is_active, true) AS former, service_id::text AS url_part
         FROM applications WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      r => `/portal/settings/services/${r.url_part}`,
    ),
    canEdit: v => allows(v.perms, { level: 'admin' }),
  },
  service: {
    ...staffType(
      `SELECT id, name, NOT is_active AS former FROM services WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      r => `/portal/settings/services/${r.id}`,
    ),
    canEdit: v => allows(v.perms, { level: 'admin' }),
  },
  license: {
    ...staffType(
      `SELECT l.id, s.name || ': ' || l.name AS name, NOT l.is_active AS former,
              l.service_id::text || '/licenses/' || l.id::text AS url_part
         FROM licenses l JOIN services s ON s.id = l.service_id
        WHERE l.organization_id = $1 AND l.id = ANY($2::uuid[])`,
      r => `/portal/settings/services/${r.url_part}`,
    ),
    canEdit: v => allows(v.perms, { level: 'admin' }),
  },
  // Changed by admins, as its Service Catalog settings are.
  catalog_item: {
    ...staffType(
      `SELECT id, name, NOT COALESCE(is_active, true) AS former FROM catalog_items WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
      () => '/portal/settings/catalog',
    ),
    canEdit: v => allows(v.perms, { level: 'admin' }),
  },
  // Tickets inside the viewer's ticket access; staff change links.
  ticket: {
    load: async (v, ids) => {
      const access = await getTicketAccessFilter(v.userId, v.orgId, 't', 3)
      return rows(
        `SELECT t.id, COALESCE(t.prefix, 'TKT') || '-' || t.ticket_number || ' ' || COALESCE(t.subject, '') AS name
           FROM tickets t WHERE t.organization_id = $1 AND t.id = ANY($2::uuid[]) ${access.clause}`,
        [v.orgId, ids, ...access.params],
      )
    },
    url: r => `/portal/tickets/${r.id}`,
    canEdit: v => isStaff(v),
  },
}

/** Types the Related panel can show (everything with a table). */
export function isRelatedType(type: unknown): type is ItemType {
  return typeof type === 'string' && type in RULES
}

/** The items of one type among `ids` the viewer may see, by id. */
export async function seeItems(v: RelatedViewer, type: ItemType, ids: string[]): Promise<Map<string, SeenItem>> {
  const rule = RULES[type]
  const seen = new Map<string, SeenItem>()
  if (!rule || ids.length === 0) return seen
  for (const r of await rule.load(v, ids)) {
    const former = r.former === true
    seen.set(r.id, {
      id: r.id,
      name: r.name?.trim() || `Unnamed ${ITEM_TYPE_LABELS[type].one.toLowerCase()}`,
      url: former ? null : rule.url(r),
      former,
      canEdit: rule.canEdit(v, r),
    })
  }
  return seen
}

/** One item, if the viewer may see it. */
export async function seeItem(v: RelatedViewer, ref: ItemRef): Promise<SeenItem | null> {
  return (await seeItems(v, ref.type, [ref.id.toLowerCase()])).get(ref.id.toLowerCase()) ?? null
}

const key = (type: string, id: string) => `${type}:${id}`

/**
 * Group an item's links by the other end's type. Pure: `seen` holds the
 * other ends the viewer may see (key `type:id`); every other end is counted
 * once in `hidden`, with nothing about it returned. Links whose role belongs
 * in the item's People section are left out (isShownInPeople).
 */
export function groupRelated(item: ItemRef, links: ItemLink[], seen: Map<string, SeenItem>): RelatedResult {
  const entries = new Map<string, RelatedEntry>()
  const hidden = new Set<string>()
  for (const link of links) {
    if (isShownInPeople(item.type, link.role)) continue
    const k = key(link.other.type, link.other.id)
    const item2 = seen.get(k)
    if (!item2) { hidden.add(k); continue }
    let entry = entries.get(k)
    if (!entry) {
      entry = { ...item2, type: link.other.type, links: [] }
      entries.set(k, entry)
    }
    entry.links.push({ id: link.id, role: link.role, roleLabel: linkRoleLabel(link.role), note: link.note })
  }
  const groups: RelatedGroup[] = []
  for (const type of ITEM_TYPES) {
    const items = [...entries.values()]
      .filter(e => e.type === type)
      .sort((x, y) => Number(x.former) - Number(y.former) || x.name.localeCompare(y.name))
    if (items.length > 0) groups.push({ type, label: ITEM_TYPE_LABELS[type].many, count: items.length, items })
  }
  return { groups, hidden: hidden.size, total: entries.size + hidden.size }
}

/** Load what `groupRelated` needs and group. */
export async function loadRelated(v: RelatedViewer, item: ItemRef, links: ItemLink[]): Promise<RelatedResult> {
  const idsByType = new Map<ItemType, Set<string>>()
  for (const l of links) {
    if (isShownInPeople(item.type, l.role)) continue
    const set = idsByType.get(l.other.type) ?? new Set<string>()
    set.add(l.other.id)
    idsByType.set(l.other.type, set)
  }
  const seen = new Map<string, SeenItem>()
  await Promise.all([...idsByType].map(async ([type, ids]) => {
    for (const [id, s] of await seeItems(v, type, [...ids])) seen.set(key(type, id), s)
  }))
  return groupRelated(item, links, seen)
}
