import { allows, requireStaff } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { PEOPLE_ROLE_LABELS } from '@/lib/item-types'
import {
  OPTIONAL_PEOPLE_ROLES,
  PEOPLE_ROLES_TRACKED_KEY,
  PEOPLE_ROLE_EXPLANATIONS,
  getTrackedRoles,
  optionalTracked,
  parseTrackedInput,
  roleHolderCounts,
  setTrackedRoles,
} from '@/lib/people-role-settings'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Settings > People roles: which optional people roles the organization
 * tracks (organizations.settings.people_roles_tracked, lib/people-role-settings.ts).
 *
 *   GET  staff    { roles: [{ role, label, explanation, tracked, people, formerPeople, links }], canEdit }
 *   PUT  admins   { tracked: [role, ...] }  the optional roles to track; the rest are turned off
 *
 * Turning a role off hides its links and refuses new ones; nothing is deleted.
 * Every save is audited with the tracked roles before and after.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const [tracked, counts] = await Promise.all([
      getTrackedRoles(ctx.orgId, pool),
      roleHolderCounts(ctx.orgId, pool),
    ])
    return NextResponse.json({
      roles: OPTIONAL_PEOPLE_ROLES.map(role => ({
        role,
        label: PEOPLE_ROLE_LABELS[role],
        explanation: PEOPLE_ROLE_EXPLANATIONS[role],
        tracked: tracked.includes(role),
        ...counts[role],
      })),
      canEdit: allows(ctx.perms, { level: 'admin' }),
    })
  } catch (error) {
    console.error('Error loading people roles settings:', error)
    return NextResponse.json({ error: 'Failed to load people roles' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const body = await request.json().catch(() => null)
    const parsed = parseTrackedInput(body?.tracked)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { before, after } = await setTrackedRoles(admin.orgId, parsed.value, pool)
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'people_roles_updated', actionCategory: 'settings',
      entityType: 'organization', entityId: admin.orgId, entityName: 'People roles',
      oldValues: { [PEOPLE_ROLES_TRACKED_KEY]: optionalTracked(before) },
      newValues: { [PEOPLE_ROLES_TRACKED_KEY]: optionalTracked(after) },
      actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ tracked: optionalTracked(after) })
  } catch (error) {
    console.error('Error saving people roles settings:', error)
    return NextResponse.json({ error: 'Failed to save people roles' }, { status: 500 })
  }
}
