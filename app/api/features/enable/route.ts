import { NextRequest, NextResponse } from 'next/server';
import { setFeature } from '@/lib/feature-flags';
import { getAuthContext } from '@/lib/org';
import { isAdmin } from '@/lib/permissions';
import { FEATURES, needsAcknowledgement } from '@/lib/features';
import { logAudit, getClientIp } from '@/lib/audit';

// POST /api/features/enable - Enable a feature for the organization
export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request);

    if (!ctx) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const { userId, orgId: organizationId } = ctx;

    // Authorization (audit M1): toggling org feature flags is admin-only.
    if (!(await isAdmin(userId))) {
      return NextResponse.json(
        { success: false, error: 'Admin access required' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { featureKey, acknowledgeBeta = false } = body;

    if (!featureKey) {
      return NextResponse.json(
        { success: false, error: 'Feature key is required' },
        { status: 400 }
      );
    }

    // Check if feature exists
    const feature = FEATURES[featureKey];
    if (!feature) {
      return NextResponse.json(
        { success: false, error: 'Feature not found' },
        { status: 404 }
      );
    }

    // A feature that is not stable asks for an acknowledgement first
    if (needsAcknowledgement(feature.maturity) && !acknowledgeBeta) {
      return NextResponse.json({
        success: false,
        error: 'Acknowledgement required',
        requiresAcknowledgment: true,
        maturity: feature.maturity,
        stable_version: feature.stableVersion,
        message: `This feature is ${feature.maturity}. It may have bugs or change significantly. ` +
          `It will become stable in version ${feature.stableVersion || 'a future release'}. ` +
          `Do you want to enable it anyway?`,
      });
    }

    try {
      await setFeature(organizationId, featureKey, true, userId)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown DB error'
      return NextResponse.json(
        { success: false, error: `Failed to persist feature flag: ${message}` },
        { status: 500 }
      )
    }

    logAudit({
      orgId: organizationId, userId, action: 'feature.enable', actionCategory: 'settings',
      entityType: 'feature', entityId: featureKey, entityName: feature.name,
      newValues: { featureKey, maturity: feature.maturity, acknowledgeBeta },
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({
      success: true,
      feature: featureKey,
      maturity: feature.maturity,
      message: feature.maturity === 'preview'
        ? 'Feature enabled (preview)'
        : feature.maturity === 'experimental'
        ? 'Feature enabled (experimental - use with caution)'
        : 'Feature enabled',
    });
  } catch (error) {
    console.error('Error enabling feature:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to enable feature' },
      { status: 500 }
    );
  }
}
