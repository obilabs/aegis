import { NextRequest } from 'next/server'
import { forbidden, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getOrgId } from '@/lib/org'
import { describeRecoveryAction, recentRecoveryActivity } from '@/lib/recovery'

/**
 * GET /api/v1/recovery/activity: the emergency account's sign-ins and
 * actions of the last 14 days, newest first, for the banner every owner and
 * admin sees. Administrators. An Aegis endpoint.
 */
export async function GET(request: NextRequest) {
  if (!(await isAdminRequest(request))) return forbidden('Administrators only.')
  try {
    const rows = await recentRecoveryActivity(pool, await getOrgId())
    return ok(rows.map(r => ({ ...r, summary: describeRecoveryAction(r.action, r.target_name) })))
  } catch (error) {
    return serverError('Failed to read the emergency account activity', error)
  }
}
