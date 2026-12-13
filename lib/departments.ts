import { personNameSql } from '@/lib/people-sql'

/**
 * Settings > Departments reads every department through this one query.
 *
 * Nothing about the tree or the headcount is stored: `depth` and `path`
 * (names from the top, "Engineering / Platform") are walked up the parent
 * chain here, and `employee_count` counts the current people in the
 * department.
 *
 * `head_contact_id` (departments.head_id) is who heads the department: the
 * license cost view (lib/license-cost-visibility.ts) shows a department head
 * the costs of everyone in their department. A head who has left reads
 * "Name (deleted)".
 */
export const DEPARTMENT_SELECT = `
  SELECT d.id, d.name, d.code, d.description, d.parent_id,
         d.head_id AS head_contact_id,
         CASE WHEN h.id IS NULL THEN NULL ELSE ${personNameSql('h')} END AS head_name,
         d.cost_center_id,
         cc.name AS cost_center,
         tree.depth,
         tree.path,
         (SELECT COUNT(*)::int FROM people p
           WHERE p.department_id = d.id AND p.deleted_at IS NULL) AS employee_count
    FROM departments d
    LEFT JOIN people h ON h.id = d.head_id
    LEFT JOIN cost_centers cc ON cc.id = d.cost_center_id
    LEFT JOIN LATERAL (
      WITH RECURSIVE up AS (
        SELECT x.id, x.parent_id, x.name, 0 AS lvl FROM departments x WHERE x.id = d.id
        UNION ALL
        SELECT x.id, x.parent_id, x.name, up.lvl + 1
          FROM departments x JOIN up ON x.id = up.parent_id
         WHERE up.lvl < 50
      )
      SELECT MAX(lvl)::int AS depth, string_agg(name, ' / ' ORDER BY lvl DESC) AS path FROM up
    ) tree ON true
`
