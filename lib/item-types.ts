/**
 * Item types and people roles for links (migrations 107 and 109), without the
 * database: safe to import in the browser. lib/item-links.ts re-exports all of
 * this and is the only place links are read or written.
 */

/** Every item type a link may join. Same list as the CHECK in migration 110 (107 plus application and catalog_item). */
export const ITEM_TYPES = [
  'application',
  'asset',
  'catalog_item',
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

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && (ITEM_TYPES as readonly string[]).includes(value)
}

/**
 * People roles (migrations 109 and 110): the part a contact plays for an item. A fixed
 * list, unlike other roles, which stay free text ('primary', a certificate's
 * usage type, ...). Each fits only a contact and the item types listed; the
 * database refuses any other pair too (item_link_people_role_types).
 */
export const PEOPLE_ROLES = [
  'owner', 'sme', 'site_contact', 'application_owner', 'catalog_item_owner', 'vendor_contact',
] as const
export type PeopleRole = (typeof PEOPLE_ROLES)[number]

const OWNED_TYPES = ['application', 'asset', 'kb_article', 'software', 'system'] as const

/** The item types each people role joins to a contact. */
export const PEOPLE_ROLE_ITEM_TYPES: Record<PeopleRole, readonly ItemType[]> = {
  owner: OWNED_TYPES,
  sme: OWNED_TYPES,
  site_contact: ['location'],
  application_owner: ['application'],
  catalog_item_owner: ['catalog_item'],
  vendor_contact: ['company'],
}

export const PEOPLE_ROLE_LABELS: Record<PeopleRole, string> = {
  owner: 'Owner',
  sme: 'Subject matter expert',
  site_contact: 'Site contact',
  application_owner: 'Application owner',
  catalog_item_owner: 'Catalog item owner',
  vendor_contact: 'Vendor contact',
}

/** Roles held by one person at a time for an item (a unique index for each, migrations 109 and 110). */
export const SINGLE_HOLDER_ROLES: readonly PeopleRole[] = ['application_owner', 'catalog_item_owner']

export function isPeopleRole(value: unknown): value is PeopleRole {
  return typeof value === 'string' && (PEOPLE_ROLES as readonly string[]).includes(value)
}

/** The people roles an item of this type can have. */
export function peopleRolesFor(itemType: ItemType): PeopleRole[] {
  return PEOPLE_ROLES.filter(r => PEOPLE_ROLE_ITEM_TYPES[r].includes(itemType))
}

/**
 * Throws when `role` is a people role and the two ends are not a contact and
 * one of the types it fits. Any other role passes (free text).
 */
export function assertRoleFits(role: string | null, x: ItemType, y: ItemType): void {
  if (!isPeopleRole(role)) return
  const allowed = PEOPLE_ROLE_ITEM_TYPES[role]
  const fits = (x === 'contact' && allowed.includes(y)) || (y === 'contact' && allowed.includes(x))
  if (!fits) {
    throw new Error(`The ${role} role joins a contact to a ${allowed.join(' / ')}, not a ${x} to a ${y}`)
  }
}
