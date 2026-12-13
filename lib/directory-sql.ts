/**
 * The directory rows in @obilabs/core's reply shapes (core `person`,
 * `company`, `department`), read from the core tables. Shared by the
 * /api/v1/people, /api/v1/companies and /api/v1/departments routes.
 *
 *   personSelect({ showAccount })  one person; add `WHERE ...` on `p`
 *   COMPANY_SELECT                 one company; add `WHERE ...` on `c`
 *   DEPARTMENT_SELECT              one department; add `WHERE ...` on `d`
 *   JOB_TITLE_COLUMNS              core `jobTitle` columns of job_titles
 *
 * Derived figures (ticket, asset and people counts) are never part of these
 * shapes: they come from the Aegis counts endpoints beside the lists.
 */

/**
 * core `person`. `account_id` follows its own permission: it says whether the
 * person has an account, so it is filled only for a caller holding
 * accounts:read (`showAccount`) and null otherwise. Dates are `YYYY-MM-DD`.
 */
export function personSelect(opts: { showAccount: boolean }): string {
  const account = opts.showAccount
    ? `(SELECT a.id FROM accounts a WHERE a.person_id = p.id AND a.status <> 'deleted' LIMIT 1)`
    : 'NULL::uuid'
  return `
  SELECT p.id, p.person_type, p.company_id, co.name AS company_name,
         p.first_name, p.last_name, p.preferred_name, p.pronouns, p.email,
         p.work_phone, p.mobile_phone, p.photo_url,
         p.job_title_id, jt.name AS job_title_name,
         p.department_id, dep.name AS department_name,
         p.location_id, loc.name AS location_name,
         p.employment_type_id, et.name AS employment_type_name,
         p.cost_center_id, cc.name AS cost_center_name,
         p.reports_to_id, CASE WHEN mgr.id IS NULL THEN NULL ELSE person_display_name(mgr) END AS reports_to_name,
         p.is_vip, p.is_primary_contact, p.is_technical_contact, p.is_billing_contact, p.tags,
         p.employee_id, to_char(p.start_date, 'YYYY-MM-DD') AS start_date, to_char(p.end_date, 'YYYY-MM-DD') AS end_date,
         p.notes, p.custom_fields, p.external_source, p.external_id, p.last_synced_at,
         ${account} AS account_id,
         p.created_at, p.updated_at, p.deleted_at, p.deleted_by, p.deleted_reason, p.restored_at, p.restored_by
    FROM people p
    LEFT JOIN companies co ON co.id = p.company_id
    LEFT JOIN job_titles jt ON jt.id = p.job_title_id
    LEFT JOIN departments dep ON dep.id = p.department_id
    LEFT JOIN locations loc ON loc.id = p.location_id
    LEFT JOIN employment_types et ON et.id = p.employment_type_id
    LEFT JOIN cost_centers cc ON cc.id = p.cost_center_id
    LEFT JOIN people mgr ON mgr.id = p.reports_to_id`
}

/** core `company`. The account manager is a person; a manager who left reads "(deleted)". */
export const COMPANY_SELECT = `
  SELECT c.id, c.name, c.company_type, c.website_url, c.email, c.phone,
         c.location_id, l.name AS location_name,
         c.tags, c.abbreviation, c.industry, c.support_email, c.support_phone, c.support_url,
         c.account_number, c.account_manager_id,
         CASE WHEN am.id IS NULL THEN NULL ELSE person_display_name(am) END AS account_manager_name,
         c.notes, c.custom_fields, c.external_source, c.external_id,
         c.created_at, c.updated_at, c.deleted_at
    FROM companies c
    LEFT JOIN locations l ON l.id = c.location_id
    LEFT JOIN people am ON am.id = c.account_manager_id`

/**
 * core `department`. The tree (depth, path) is built by the page from
 * parent_id; the headcount is GET /api/v1/people/counts?by=department.
 * A head who has left reads "(deleted)".
 */
export const DEPARTMENT_SELECT = `
  SELECT d.id, d.parent_id, d.name, d.code, d.description,
         d.head_id, CASE WHEN h.id IS NULL THEN NULL ELSE person_display_name(h) END AS head_name,
         d.cost_center_id, cc.name AS cost_center_name,
         d.is_active, d.created_at, d.updated_at
    FROM departments d
    LEFT JOIN people h ON h.id = d.head_id
    LEFT JOIN cost_centers cc ON cc.id = d.cost_center_id`

/** Core `jobTitle`: the job_titles columns /api/v1/job-titles replies with. */
export const JOB_TITLE_COLUMNS = 'id, name, description, is_active, created_at, updated_at'
