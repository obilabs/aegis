/**
 * Addresses on the core `locations` tree: a street address is a `site`
 * under city > region > country (core allows an address only on a site).
 * Screens still edit city, state/region and country as text; these helpers
 * turn that text into the tree and back.
 *
 *   read:  placeColumnsSql('l')  -> city, state, country of site l
 *   write: placeParentId(db, orgId, { country, state, city }) -> the site's parent_id
 *          saveSite(db, orgId, siteId | null, address)         -> the site id
 */
import type { PoolClient } from 'pg'

type Db = Pick<PoolClient, 'query'>

export interface Address {
  address?: string | null
  address2?: string | null
  city?: string | null
  state?: string | null
  zip?: string | null
  country?: string | null
}

const clean = (v: string | null | undefined) => {
  const t = (v ?? '').trim()
  return t === '' ? null : t
}

/** SQL columns city, state, country for the site alias `l`. */
export const placeColumnsSql = (alias: string, prefix = '') =>
  `aegis_location_ancestor(${alias}.id, 'city') AS ${prefix}city,
   aegis_location_ancestor(${alias}.id, 'region') AS ${prefix}state,
   aegis_location_ancestor(${alias}.id, 'country') AS ${prefix}country`

async function findOrCreate(db: Db, orgId: string, parentId: string | null, type: string, name: string): Promise<string> {
  const found = await db.query(
    `SELECT id FROM locations
      WHERE organization_id = $1 AND type = $2 AND lower(name) = lower($3)
        AND parent_id IS NOT DISTINCT FROM $4
      LIMIT 1`,
    [orgId, type, name, parentId],
  )
  if (found.rows[0]) return found.rows[0].id
  const made = await db.query(
    `INSERT INTO locations (organization_id, parent_id, name, type) VALUES ($1, $2, $3, $4) RETURNING id`,
    [orgId, parentId, name, type],
  )
  return made.rows[0].id
}

/** The country > region > city chain for an address; the deepest node's id, or null. */
export async function placeParentId(db: Db, orgId: string, a: Address): Promise<string | null> {
  let parent: string | null = null
  const country = clean(a.country)
  const region = clean(a.state)
  const city = clean(a.city)
  if (country) parent = await findOrCreate(db, orgId, parent, 'country', country)
  if (region) parent = await findOrCreate(db, orgId, parent, 'region', region)
  if (city) parent = await findOrCreate(db, orgId, parent, 'city', city)
  return parent
}

/** Whether an address has anything in it. */
export function hasAddress(a: Address): boolean {
  return [a.address, a.address2, a.city, a.state, a.zip, a.country].some(v => clean(v) !== null)
}

/**
 * Create or update the site holding an address; returns its id. `name` is
 * the site's name (a company's or organization's name, or the location's).
 */
export async function saveSite(
  db: Db,
  orgId: string,
  siteId: string | null,
  name: string,
  a: Address,
): Promise<string> {
  const parent = await placeParentId(db, orgId, a)
  if (siteId) {
    await db.query(
      `UPDATE locations SET name = $2, parent_id = $3, address_line1 = $4, address_line2 = $5, postal_code = $6
        WHERE id = $1`,
      [siteId, name, parent, clean(a.address), clean(a.address2), clean(a.zip)],
    )
    return siteId
  }
  const made = await db.query(
    `INSERT INTO locations (organization_id, parent_id, name, type, address_line1, address_line2, postal_code)
     VALUES ($1, $2, $3, 'site', $4, $5, $6) RETURNING id`,
    [orgId, parent, name, clean(a.address), clean(a.address2), clean(a.zip)],
  )
  return made.rows[0].id
}
