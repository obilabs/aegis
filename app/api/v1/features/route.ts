import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { featureChoices, featureList } from '@/lib/feature-flags'
import { getOrgId } from '@/lib/org'
import { pageOf, readListQuery, serverError } from '@/lib/api-reply'

// GET /api/v1/features (core features.list). The navigation reads it; before
// sign-in, and before setup, every feature shows its default.
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) return pageOf(featureList(), q)

    let organizationId: string | null = null
    try {
      organizationId = await getOrgId()
    } catch {
      // Not set up yet
    }
    if (!organizationId) return pageOf(featureList(), q)

    return pageOf(featureList(await featureChoices(organizationId)), q)
  } catch (error) {
    console.error('Error fetching features:', error)
    return serverError('Could not read the features.')
  }
}
