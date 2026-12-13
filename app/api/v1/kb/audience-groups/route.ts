import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { listAudienceGroups } from '@/lib/groups'
import { fail, pageOf, readListQuery } from '@/lib/api-reply'

/**
 * The person groups a KB editor can choose as a private article's audience
 * (All staff first). Needs kb:write, as editing an article does; groups:read
 * is not required to pick an audience.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'kb:write')
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    return pageOf(await listAudienceGroups(ctx.orgId), q)
  } catch (error) {
    console.error('Error fetching audience groups:', error)
    return fail(500, 'internal_error', 'Failed to fetch groups')
  }
}
