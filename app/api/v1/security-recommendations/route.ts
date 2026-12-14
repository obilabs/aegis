import { NextRequest, NextResponse } from 'next/server'
import { forbidden, pageOf, readListQuery, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getOrgId } from '@/lib/org'
import { securityRecommendations } from '@/lib/recovery'

/**
 * GET /api/v1/security-recommendations: core's security_recommendations.list
 * (core_security_recommendations): more than 2 owners, no emergency account,
 * an emergency account without a second factor, a test due. Administrators.
 */
export async function GET(request: NextRequest) {
  if (!(await isAdminRequest(request))) return forbidden('Administrators only.')
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    return pageOf(await securityRecommendations(pool, await getOrgId()), q)
  } catch (error) {
    return serverError('Failed to read the security recommendations', error)
  }
}
