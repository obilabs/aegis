/**
 * Completing setup, in two steps so a failure part-way can be retried.
 *
 *   1. claimSetup (one transaction, the caller's): name the organization,
 *      record Aegis's details, create the starting roles and the built-in
 *      All staff group, and make the account
 *      running setup the owner. Safe to run again: the owner grant is made
 *      once.
 *   2. The route seeds the defaults (statuses, categories, catalog, articles,
 *      policies); every seed skips what exists.
 *   3. finishSetup marks the organization set up. Only then is setup closed
 *      (and the setup token destroyed), so a failure in step 1 or 2 leaves
 *      setup open and the same request can simply be sent again.
 */
import type { PoolClient } from 'pg'
import { createStartingRoles, grantBootstrapOwner } from '@/lib/role-store'
import { ensureBuiltInGroups } from '@/lib/groups'
import { ensureGoogleProvider } from '@/lib/sign-in'

type Db = Pick<PoolClient, 'query'>

export async function claimSetup(
  db: Db,
  input: { orgId: string; accountId: string; orgName: string; instanceId: string; tier: number; settings: unknown },
): Promise<'claimed' | 'already_complete'> {
  const org = await db.query(`SELECT setup_completed_at FROM organizations WHERE id = $1 FOR UPDATE`, [input.orgId])
  if (!org.rows[0] || org.rows[0].setup_completed_at) return 'already_complete'
  await db.query(`UPDATE organizations SET name = $2 WHERE id = $1`, [input.orgId, input.orgName])
  // instance_id is kept on a retry: it identifies this install.
  await db.query(
    `INSERT INTO aegis_organization_details (organization_id, instance_id, telemetry_tier, settings)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id) DO UPDATE SET
       instance_id = COALESCE(aegis_organization_details.instance_id, EXCLUDED.instance_id),
       telemetry_tier = EXCLUDED.telemetry_tier,
       settings = EXCLUDED.settings,
       updated_at = now()`,
    [input.orgId, input.instanceId, input.tier, JSON.stringify(input.settings)],
  )
  await createStartingRoles(db, input.orgId, input.accountId)
  await ensureBuiltInGroups(db, input.orgId)
  await ensureGoogleProvider(db, input.orgId)
  await grantBootstrapOwner(db, input.orgId, input.accountId)
  return 'claimed'
}

/** Close setup. False when another request closed it first. */
export async function finishSetup(db: Db, orgId: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE organizations SET setup_completed_at = now() WHERE id = $1 AND setup_completed_at IS NULL`,
    [orgId],
  )
  return (r.rowCount ?? 0) > 0
}
