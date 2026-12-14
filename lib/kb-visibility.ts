/**
 * KB article visibility — the ONE predicate builder.
 *
 * Semantics are taken verbatim from `search_kb_articles_for_user()`
 * (init.sql, the canonical implementation): four tiers —
 *   public         → everyone
 *   authenticated  → any signed-in user OR any known contact
 *   internal       → signed-in user whose role is a STAFF role
 *   private        → user/contact matching one of the article's audience arrays
 *                    (roles, companies, locations, departments, job titles,
 *                    employment types, or a group the person is in, such as
 *                    the built-in All staff)
 *
 * ⚠️ BEHAVIOUR CHANGE (kb-attestations Phase 2, design §3.6): the pre-existing
 * public article route gated `internal` on session-existence ALONE. This adopts
 * the SQL function's stricter rule — `internal` requires a STAFF role — so a
 * signed-in NON-staff user (e.g. a customer contact's linked user) can no longer
 * see `internal` articles. This is the intended consolidation; note it in the PR.
 *
 * Consolidating here fixes the two routes that skipped visibility entirely and the
 * portal page that fetched the public endpoint (design §2, §10.4). Do NOT hand-roll
 * a visibility check anywhere else — call this.
 */

import { pool } from '@/lib/db';
import { allows } from '@/lib/access-policy';
import { getUserPermissions } from '@/lib/permissions';

// Staff may see `internal` articles: an account whose roles hold admin:full or
// ticket access team/all (allows(..., { level: 'staff' })). The database twin
// is aegis_account_is_staff(), which search_kb_articles_for_user() (init.sql)
// uses. If you change one, change both.

/** Resolved viewer attributes the visibility predicate keys on. */
export interface KbViewer {
  user_id: string | null;
  /** The viewer's role makes them staff; drives the `internal` gate. */
  is_staff: boolean;
  contact_id: string | null;
  company_id: string | null;
  location_id: string | null;
  department_id: string | null;
  job_title_id: string | null;
  employment_type_id: string | null;
  /** Groups the viewer's person is in (aegis_person_group_ids; All staff included for live staff). */
  group_ids: string[];
}

const EMPTY_VIEWER: KbViewer = {
  user_id: null, is_staff: false, contact_id: null,
  company_id: null, location_id: null, department_id: null,
  job_title_id: null, employment_type_id: null, group_ids: [],
};

/**
 * Resolve a viewer's role + contact attributes from the DB — mirrors the
 * DECLARE/SELECT block of search_kb_articles_for_user(). Either id may be null
 * (anonymous → all-null viewer → only `public` articles are visible).
 */
export async function resolveKbViewer(
  user_id: string | null,
  contact_id: string | null,
): Promise<KbViewer> {
  const viewer: KbViewer = { ...EMPTY_VIEWER, user_id, contact_id };

  if (user_id) {
    viewer.is_staff = allows(await getUserPermissions(user_id), { level: 'staff' });
  }

  if (contact_id) {
    const r = await pool.query(
      `SELECT company_id, location_id, department_id, job_title_id, employment_type_id
         FROM people WHERE id = $1`,
      [contact_id],
    );
    const c = r.rows[0];
    if (c) {
      viewer.company_id = c.company_id ?? null;
      viewer.location_id = c.location_id ?? null;
      viewer.department_id = c.department_id ?? null;
      viewer.job_title_id = c.job_title_id ?? null;
      viewer.employment_type_id = c.employment_type_id ?? null;
    }
  }

  // Groups: the viewer's person, from the contact or else the account (the
  // same rule as search_kb_articles_for_user()).
  let personId = contact_id
  if (!personId && user_id) {
    const a = await pool.query('SELECT person_id FROM accounts WHERE id = $1', [user_id])
    personId = a.rows[0]?.person_id ?? null
  }
  if (personId) {
    const g = await pool.query('SELECT aegis_person_group_ids($1) AS ids', [personId])
    viewer.group_ids = g.rows[0]?.ids ?? []
  }

  return viewer;
}

/** True iff this viewer is a signed-in staff member (may see `internal`). */
export function isKbStaff(viewer: KbViewer): boolean {
  return viewer.user_id !== null && viewer.is_staff;
}

/**
 * Build the visibility WHERE-fragment to AND into a query over `kb_articles`.
 *
 * The public / authenticated / internal tiers depend only on the VIEWER (not the
 * row beyond its `visibility` column), so they are folded to TRUE/FALSE literals
 * here — only the `private` audience checks need bound params. Returns the SQL
 * fragment (already parenthesised) plus the ordered params; pass `startIndex` =
 * one past however many params the caller has already placed.
 *
 * Null viewer attributes are safe: `$k = ANY(array)` with a NULL `$k` yields NULL
 * (treated as false), exactly matching the SQL function's `IS NOT NULL AND` guards.
 */
export function kbVisibilityPredicate(
  viewer: KbViewer,
  opts: { alias?: string; startIndex?: number } = {},
): { sql: string; params: unknown[] } {
  const a = opts.alias ?? 'a';
  let i = opts.startIndex ?? 1;
  const params: unknown[] = [];
  const p = (v: unknown): string => {
    params.push(v);
    // Every bound value here is a uuid. The explicit type matters: a NULL
    // parameter used in `$n IS NOT NULL` is otherwise untyped (42P08).
    return `$${i++}::uuid`;
  };

  const authenticatedOk = viewer.user_id !== null || viewer.contact_id !== null;
  const internalOk = isKbStaff(viewer);

  // Private-tier bound params: one per audience array the article can carry.
  // Roles: the viewer's account holds one of the article's roles
  // (account_roles; visible_to_roles holds roles.id values).
  const accountId = p(viewer.user_id);
  const company_id = p(viewer.company_id);
  const location_id = p(viewer.location_id);
  const department_id = p(viewer.department_id);
  const job_title_id = p(viewer.job_title_id);
  const employment_type_id = p(viewer.employment_type_id);
  params.push(viewer.group_ids);
  const group_ids = `$${i++}::uuid[]`;

  const sql = `(
    ${a}.visibility = 'public'
    OR (${a}.visibility = 'authenticated' AND ${authenticatedOk ? 'TRUE' : 'FALSE'})
    OR (${a}.visibility = 'internal' AND ${internalOk ? 'TRUE' : 'FALSE'})
    OR (${a}.visibility = 'private' AND (
        EXISTS (SELECT 1 FROM account_roles ar
                 WHERE ar.account_id = ${accountId} AND ar.role_id = ANY(${a}.visible_to_roles))
        OR ${company_id} = ANY(${a}.visible_to_companies)
        OR ${location_id} = ANY(${a}.visible_to_locations)
        OR ${department_id} = ANY(${a}.visible_to_departments)
        OR ${job_title_id} = ANY(${a}.visible_to_job_titles)
        OR ${employment_type_id} = ANY(${a}.visible_to_employment_types)
        OR ${a}.visible_to_groups && ${group_ids}
    ))
  )`;

  return { sql, params };
}

/**
 * The visibility predicate for a signed-in account, its contact looked up the
 * way the article route does. Every route that finds one article by slug or id
 * for a signed-in caller ANDs this in, so an article the caller cannot read is
 * "not found" on every route, not only on the article page.
 */
export async function kbVisibilityForAccount(
  user_id: string,
  opts: { alias?: string; startIndex?: number } = {},
): Promise<{ sql: string; params: unknown[] }> {
  const a = await pool.query('SELECT person_id AS contact_id FROM accounts WHERE id = $1', [user_id]);
  const viewer = await resolveKbViewer(user_id, a.rows[0]?.contact_id ?? null);
  return kbVisibilityPredicate(viewer, opts);
}
