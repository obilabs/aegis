import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { listAudienceGroups } from '@/lib/groups'

/**
 * The person groups a KB editor can choose as a private article's audience
 * (All staff first). Needs kb:write, as editing an article does; groups:read
 * is not required to pick an audience.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'kb:write')
  if (ctx instanceof NextResponse) return ctx
  try {
    return NextResponse.json({ groups: await listAudienceGroups(ctx.orgId) })
  } catch (error) {
    console.error('Error fetching audience groups:', error)
    return NextResponse.json({ error: 'Failed to fetch groups' }, { status: 500 })
  }
}
