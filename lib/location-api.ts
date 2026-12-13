/**
 * core `location` rows for /api/v1/locations. The reply is core's shape
 * exactly (no Aegis fields): `parent_name` is the parent's name.
 */
export const LOCATION_SELECT = `
  SELECT l.id, l.parent_id, p.name AS parent_name, l.name, l.type, l.code,
         l.address_line1, l.address_line2, l.postal_code, l.timezone, l.is_active,
         l.created_at, l.updated_at
    FROM locations l
    LEFT JOIN locations p ON p.id = l.parent_id`
