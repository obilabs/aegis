import { NextRequest, NextResponse } from 'next/server';
import { setFeature } from '@/lib/feature-flags';
import { getAuthContext } from '@/lib/org';
import { isAdmin } from '@/lib/permissions';
import { FEATURES } from '@/lib/features';
import { logAudit, getClientIp } from '@/lib/audit';

// POST /api/features/disable - Disable a feature for the organization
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
    const { featureKey } = body;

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

    // Check if feature can be disabled
    if (!feature.canDisable) {
      return NextResponse.json({
        success: false,
        error: 'This feature cannot be disabled',
      });
    }

    try {
      await setFeature(organizationId, featureKey, false, userId)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown DB error'
      return NextResponse.json(
        { success: false, error: `Failed to persist feature flag: ${message}` },
        { status: 500 }
      )
    }

    logAudit({
      orgId: organizationId, userId, action: 'feature.disable', actionCategory: 'settings',
      entityType: 'feature', entityId: featureKey, entityName: feature.name,
      newValues: { featureKey, enabled: false },
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({
      success: true,
      feature: featureKey,
      message: 'Feature disabled',
    });
  } catch (error) {
    console.error('Error disabling feature:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to disable feature' },
      { status: 500 }
    );
  }
}
