/**
 * People and companies on the core tables, read and written in the words the
 * screens still use (the API reply shapes move in a later change).
 *
 * Core keeps a person as `staff` or `contact`, and a company as `customer`,
 * `vendor` or `partner`. The screens say employee / customer / vendor /
 * partner for a person (what kind of company a contact works for) and
 * client / customer / prospect / vendor / partner for a company. The one
 * mapping each way is here.
 */

/** Contact types the screens use for a person. */
export const CONTACT_TYPES = ['employee', 'customer', 'vendor', 'partner'] as const
export type ContactType = (typeof CONTACT_TYPES)[number]

/** Company types the screens accept; client and prospect are customers. */
export const API_COMPANY_TYPES = ['client', 'customer', 'prospect', 'vendor', 'partner'] as const
export type ApiCompanyType = (typeof API_COMPANY_TYPES)[number]

/** Core person_type for a screen contact type. */
export function personTypeFor(contactType: string | null | undefined): 'staff' | 'contact' {
  return contactType === 'employee' || contactType == null ? 'staff' : 'contact'
}

/** Core company_type for a screen company type (client, prospect -> customer). */
export function coreCompanyType(apiType: string | null | undefined): 'customer' | 'vendor' | 'partner' {
  if (apiType === 'vendor' || apiType === 'partner') return apiType
  return 'customer'
}

/**
 * SQL: the screen contact type of person `p`, using company `co` (joined
 * `LEFT JOIN companies co ON co.id = p.company_id`).
 */
export const contactTypeSql = (p: string, co: string) =>
  `(CASE WHEN ${p}.person_type = 'staff' THEN 'employee'
         WHEN ${co}.company_type = 'vendor' THEN 'vendor'
         WHEN ${co}.company_type = 'partner' THEN 'partner'
         ELSE 'customer' END)`

/**
 * SQL: is person `p` of screen contact type `$n`? Usable in WHERE without a
 * company join.
 */
export const contactTypeIsSql = (p: string, param: string) =>
  `(CASE WHEN ${p}.person_type = 'staff' THEN 'employee'
         ELSE COALESCE((SELECT CASE c.company_type WHEN 'vendor' THEN 'vendor' WHEN 'partner' THEN 'partner' ELSE 'customer' END
                          FROM companies c WHERE c.id = ${p}.company_id), 'customer') END) = ${param}`

/** SQL: the display name of person `p` (core: preferred name, "(deleted)", "Deleted user"). */
export const personNameSql = (p: string) => `person_display_name(${p})`
