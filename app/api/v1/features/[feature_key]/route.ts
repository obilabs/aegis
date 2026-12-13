import { NextRequest, NextResponse } from 'next/server'
import { setFeature, featureChoices, featureList } from '@/lib/feature-flags'
import { requireAdmin } from '@/lib/require-admin'
import { FEATURES } from '@/lib/features'
import { logAudit, getClientIp } from '@/lib/audit'
import { conflict, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'

// PATCH /api/v1/features/{feature_key} (core features.update): turn a feature
// on or off. Administrators only. A preview or experimental feature asks for
// an acknowledgement in the settings page before this is sent.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ feature_key: string }> }) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const { userId, orgId } = admin

  const { feature_key: featureKey } = await params
  const feature = Object.prototype.hasOwnProperty.call(FEATURES, featureKey) ? FEATURES[featureKey] : undefined
  if (!feature) return notFound('Feature not found.')

  const body = await readCoreBody(request, 'features.update')
  if (body instanceof NextResponse) return body

  if (!body.is_enabled && !feature.canDisable) return conflict('This feature cannot be turned off.')

  try {
    await setFeature(orgId, featureKey, body.is_enabled, userId)
  } catch (err) {
    console.error('Error saving feature flag:', err)
    return serverError('Could not save the feature setting.')
  }

  logAudit({
    orgId, userId, action: body.is_enabled ? 'feature.enable' : 'feature.disable', actionCategory: 'settings',
    entityType: 'feature', entityId: featureKey, entityName: feature.name,
    newValues: { featureKey, enabled: body.is_enabled, maturity: feature.maturity },
    actorIp: getClientIp(request.headers),
  })

  const saved = featureList(await featureChoices(orgId)).find(f => f.feature_key === featureKey)!
  return ok(saved)
}
