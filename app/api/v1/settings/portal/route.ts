import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { fail, ok, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()
    const org = await queryOne<{ portal_guidance_enabled: boolean }>(
      'SELECT portal_guidance_enabled FROM aegis_organization_details WHERE organization_id = $1',
      [orgId]
    )

    return ok({
      portal_guidance_enabled: org?.portal_guidance_enabled ?? true,
    })
  } catch (error) {
    console.error('Error fetching portal settings:', error)
    return serverError('Failed to fetch portal settings', error)
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    // Only admins can change portal settings
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const orgId = await getOrgId()
    const body = await request.json()

    if (typeof body.portal_guidance_enabled === 'boolean') {
      await queryOne(
        `INSERT INTO aegis_organization_details (organization_id, portal_guidance_enabled)
         VALUES ($2, $1)
         ON CONFLICT (organization_id) DO UPDATE
            SET portal_guidance_enabled = EXCLUDED.portal_guidance_enabled, updated_at = NOW()
         RETURNING organization_id`,
        [body.portal_guidance_enabled, orgId]
      )
    }

    return ok({ success: true })
  } catch (error) {
    console.error('Error updating portal settings:', error)
    return serverError('Failed to update portal settings', error)
  }
}
