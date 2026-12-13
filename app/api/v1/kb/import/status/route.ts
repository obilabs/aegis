import { NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { auth } from '@/lib/auth'
import { headers } from 'next/headers'
import { isDoclingAvailable, getSupportedFormats } from '@/lib/docling'
import { ok, fail } from '@/lib/api-reply'

export async function GET(request: Request) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({
    headers: await headers(),
  })

  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const available = await isDoclingAvailable()

  if (available) {
    return ok({
      available: true,
      formats: getSupportedFormats(),
    })
  }

  return ok({
    available: false,
    reason: 'Document processing service is not configured',
  })
}
