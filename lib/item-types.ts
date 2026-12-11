/**
 * Item types and people roles for links (migrations 107 and 109), without the
 * database: safe to import in the browser. lib/item-links.ts re-exports all of
 * this and is the only place links are read or written.
 */

/**
 * Every item type a link may join. Same list as the CHECK in migration 111
 * (107 plus application, catalog_item, service and license; software and
 * system are gone).
 */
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
  'network',
  'location',
  'service',
  'license',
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
 * People roles (migrations 109-111): the part a contact plays for an item. A fixed
 * list, unlike other roles, which stay free text ('primary', a certificate's
 * usage type, ...). Each fits only a contact and the item types listed; the
 * database refuses any other pair too (item_link_people_role_types).
 */
export const PEOPLE_ROLES = [
  'owner', 'sme', 'site_contact', 'service_owner', 'license_holder', 'catalog_item_owner', 'vendor_contact',
] as const
export type PeopleRole = (typeof PEOPLE_ROLES)[number]

const OWNED_TYPES = ['application', 'asset', 'kb_article', 'service'] as const

/** The item types each people role joins to a contact. */
export const PEOPLE_ROLE_ITEM_TYPES: Record<PeopleRole, readonly ItemType[]> = {
  owner: OWNED_TYPES,
  sme: OWNED_TYPES,
  site_contact: ['location'],
  service_owner: ['service'],
  license_holder: ['license'],
  catalog_item_owner: ['catalog_item'],
  vendor_contact: ['company'],
}

export const PEOPLE_ROLE_LABELS: Record<PeopleRole, string> = {
  owner: 'Owner',
  sme: 'Subject matter expert',
  site_contact: 'Site contact',
  service_owner: 'Service owner',
  license_holder: 'License holder',
  catalog_item_owner: 'Catalog item owner',
  vendor_contact: 'Vendor contact',
}

/** Roles held by one person at a time for an item (a unique index for each, migrations 110 and 111). */
export const SINGLE_HOLDER_ROLES: readonly PeopleRole[] = ['service_owner', 'catalog_item_owner']

export function isPeopleRole(value: unknown): value is PeopleRole {
  return typeof value === 'string' && (PEOPLE_ROLES as readonly string[]).includes(value)
}

/** The people roles an item of this type can have. */
export function peopleRolesFor(itemType: ItemType): PeopleRole[] {
  return PEOPLE_ROLES.filter(r => PEOPLE_ROLE_ITEM_TYPES[r].includes(itemType))
}

/**
 * A device seat (migration 113): a fixed link role between an asset and a
 * license whose seats are held by devices. Not a people role; the database
 * refuses it on any other pair (item_link_check) and on a license held by
 * people.
 */
export const DEVICE_LICENSE_ROLE = 'device_license' as const

/**
 * Throws when `role` is a people role and the two ends are not a contact and
 * one of the types it fits. Any other role passes (free text).
 */
export function assertRoleFits(role: string | null, x: ItemType, y: ItemType): void {
  if (role === DEVICE_LICENSE_ROLE) {
    if (!((x === 'asset' && y === 'license') || (y === 'asset' && x === 'license'))) {
      throw new Error(`The ${DEVICE_LICENSE_ROLE} role joins an asset to a license, not a ${x} to a ${y}`)
    }
    return
  }
  if (!isPeopleRole(role)) return
  const allowed = PEOPLE_ROLE_ITEM_TYPES[role]
  const fits = (x === 'contact' && allowed.includes(y)) || (y === 'contact' && allowed.includes(x))
  if (!fits) {
    throw new Error(`The ${role} role joins a contact to a ${allowed.join(' / ')}, not a ${x} to a ${y}`)
  }
}

/**
 * Item types with a People section on their page (PeoplePanel). Their people
 * roles show there and are left out of the Related panel, so nothing is
 * listed twice. On every other item, the contact's own page included, people
 * roles show in Related with their role.
 */
export const PEOPLE_SECTION_TYPES: readonly ItemType[] = [
  'asset', 'application', 'catalog_item', 'location', 'company', 'service', 'license',
]

/**
 * True when a link with this role is shown in the People section of
 * `itemType` (or, for a license, its device seats) rather than in Related.
 */
export function isShownInPeople(itemType: ItemType, role: string | null): boolean {
  if (itemType === 'license' && role === DEVICE_LICENSE_ROLE) return true
  return isPeopleRole(role) && PEOPLE_SECTION_TYPES.includes(itemType)
}

/**
 * The roles an item of this type shows in its own section (People, or a
 * license's device seats) and so leaves out of Related and its counts.
 */
export function rolesShownOutsideRelated(itemType: ItemType): string[] {
  const roles: string[] = PEOPLE_SECTION_TYPES.includes(itemType) ? [...PEOPLE_ROLES] : []
  if (itemType === 'license') roles.push(DEVICE_LICENSE_ROLE)
  return roles
}

/** Display labels for item types, singular and plural. */
export const ITEM_TYPE_LABELS: Record<ItemType, { one: string; many: string }> = {
  application: { one: 'Application', many: 'Applications' },
  catalog_item: { one: 'Catalog item', many: 'Catalog items' },
  asset: { one: 'Asset', many: 'Assets' },
  credential: { one: 'Credential', many: 'Credentials' },
  contact: { one: 'Person', many: 'People' },
  kb_article: { one: 'Knowledge base article', many: 'Knowledge base articles' },
  document: { one: 'Document', many: 'Documents' },
  domain: { one: 'Domain', many: 'Domains' },
  website: { one: 'Website', many: 'Websites' },
  certificate: { one: 'Certificate', many: 'Certificates' },
  network: { one: 'Network', many: 'Networks' },
  location: { one: 'Location', many: 'Locations' },
  service: { one: 'Service', many: 'Services' },
  license: { one: 'License', many: 'Licenses' },
  ticket: { one: 'Ticket', many: 'Tickets' },
  recurring_ticket: { one: 'Recurring ticket', many: 'Recurring tickets' },
  project: { one: 'Project', many: 'Projects' },
  company: { one: 'Company', many: 'Companies' },
}

/**
 * Types a link can be added to from the Related panel: those with a table, a
 * page to open and a search. 'website' has no table yet.
 */
export const RELATED_ADDABLE_TYPES = ['asset', 'credential', 'contact', 'kb_article', 'document', 'domain'] as const
export type RelatedAddableType = (typeof RELATED_ADDABLE_TYPES)[number]

/** Roles a link added from the Related panel may carry, besides people roles. */
export const LINK_ROLES = ['admin_login', 'service_account', 'runs_on'] as const
export type LinkRole = (typeof LINK_ROLES)[number]

const LINK_ROLE_LABELS: Record<LinkRole | typeof DEVICE_LICENSE_ROLE, string> = {
  device_license: 'Device license',
  admin_login: 'Admin login',
  service_account: 'Service account',
  runs_on: 'Runs on',
}

/**
 * The roles offered for a link between these two types: the people roles that
 * fit (except a role one person holds at a time, which is set in People, and
 * any not in `tracked`, the roles the organization tracks; default all), a
 * credential's login kinds, and "runs on" between assets and what they run.
 */
export function linkRolesFor(x: ItemType, y: ItemType, tracked: readonly PeopleRole[] = PEOPLE_ROLES): string[] {
  const roles: string[] = []
  const other = x === 'contact' ? y : y === 'contact' ? x : null
  if (other && other !== 'contact') {
    for (const r of peopleRolesFor(other)) if (!SINGLE_HOLDER_ROLES.includes(r) && tracked.includes(r)) roles.push(r)
  }
  if (x === 'credential' || y === 'credential') roles.push('admin_login', 'service_account')
  const runs: ItemType[] = ['application', 'service']
  if ((x === 'asset' && runs.includes(y)) || (y === 'asset' && runs.includes(x))) roles.push('runs_on')
  return roles
}

/** A role as shown to people: the fixed labels, otherwise the stored text made readable. */
export function linkRoleLabel(role: string | null): string | null {
  if (!role) return null
  if (isPeopleRole(role)) return PEOPLE_ROLE_LABELS[role]
  if (role === DEVICE_LICENSE_ROLE || (LINK_ROLES as readonly string[]).includes(role)) {
    return LINK_ROLE_LABELS[role as LinkRole | typeof DEVICE_LICENSE_ROLE]
  }
  const text = role.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
