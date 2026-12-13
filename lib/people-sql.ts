/**
 * SQL helpers for people on the core tables.
 *
 * Core keeps a person as `staff` or `contact`, and a company as `customer`,
 * `prospect`, `vendor` or `partner`. Lists that still show one "type" per
 * person (the deleted-people list, search) say employee for staff and the
 * company's kind for a contact.
 */

/**
 * SQL: the type of person `p` as one word, using company `co` (joined
 * `LEFT JOIN companies co ON co.id = p.company_id`): employee, vendor,
 * partner or customer (a prospect's or companyless contact too).
 */
export const contactTypeSql = (p: string, co: string) =>
  `(CASE WHEN ${p}.person_type = 'staff' THEN 'employee'
         WHEN ${co}.company_type = 'vendor' THEN 'vendor'
         WHEN ${co}.company_type = 'partner' THEN 'partner'
         ELSE 'customer' END)`

/** SQL: the display name of person `p` (core: preferred name, "(deleted)", "Deleted user"). */
export const personNameSql = (p: string) => `person_display_name(${p})`
