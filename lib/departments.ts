/**
 * Settings > Departments reads every department through this one query.
 *
 * `employee_count` is counted here from the people in the department (current
 * contacts only). The `departments.employee_count` column is never kept up to
 * date, so reading it showed 0 for every department.
 *
 * `head_contact_id` is who heads the department: the license cost view
 * (lib/license-cost-visibility.ts) shows a department head the costs of
 * everyone in their department.
 */
export const DEPARTMENT_SELECT = `
  SELECT d.id, d.name, d.code, d.description, d.parent_id,
         d.head_contact_id,
         NULLIF(TRIM(CONCAT(h.first_name, ' ', h.last_name)), '') AS head_name,
         (SELECT COUNT(*)::int FROM contacts c
           WHERE c.department_id = d.id AND c.deleted_at IS NULL) AS employee_count
    FROM departments d
    LEFT JOIN contacts h ON h.id = d.head_contact_id
`
