/**
 * The theme the organisation uses. Admins (settings capability) only.
 *
 * PUT { theme } — a built-in theme id ('helios', 'aegis') or the key of one
 * of the organisation's own themes. Everyone sees it on their next page;
 * each person still chooses light or dark for themselves.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getTheme as getBuiltIn, isThemeId } from '@obilabs/ui-foundation'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { getClientIp, logAudit } from '@/lib/audit'
import { getOrganizationTheme, getTheme, listThemes } from '@/lib/ui-themes'

const Body = z.object({ theme: z.string().max(60) }).strict()

export async function PUT(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await hasCapabilityOrAdmin(ctx.userId, 'settings'))) {
    return NextResponse.json({ error: "Only an administrator can choose the organisation's theme" }, { status: 403 })
  }

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Send the theme to use' }, { status: 400 })
  const key = parsed.data.theme

  let name: string
  if (isThemeId(key)) {
    name = getBuiltIn(key).name
  } else {
    const custom = await getTheme(ctx.orgId, key)
    if (!custom) return NextResponse.json({ error: 'Theme not found' }, { status: 404 })
    name = custom.name
  }

  const before = await getOrganizationTheme(ctx.orgId, await listThemes(ctx.orgId))
  await pool.query(
    `INSERT INTO ui_theme_settings (organization_id, theme_key, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (organization_id) DO UPDATE SET theme_key = $2, updated_by = $3, updated_at = now()`,
    [ctx.orgId, key, ctx.userId],
  )
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'theme_organization_set', actionCategory: 'settings',
    entityType: 'ui_themes', entityName: name,
    oldValues: { theme: before }, newValues: { theme: key },
    actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ organization_theme: key })
}
