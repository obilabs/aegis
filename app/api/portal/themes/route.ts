/**
 * Custom themes.
 *
 * GET  — every signed-in person: the organisation's custom themes, for the
 *        theme picker. Built-in themes come from @obilabs/ui-foundation.
 * POST — admins (settings capability): add a theme, from fields or from a
 *        theme code copied out of another ObiLabs product.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { decodeThemeCode, validateCustomTheme } from '@obilabs/ui-foundation'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { getClientIp, logAudit } from '@/lib/audit'
import { isDuplicateName, listThemes, newThemeKey } from '@/lib/ui-themes'

const CreateBody = z.union([
  z.object({ code: z.string().max(400) }).strict(),
  z
    .object({
      name: z.string().max(200),
      mode: z.string().max(10),
      accent: z.string().max(20),
    })
    .strict(),
])

export async function GET(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    return NextResponse.json({
      themes: await listThemes(ctx.orgId),
      can_manage: await hasCapabilityOrAdmin(ctx.userId, 'settings'),
    })
  } catch (error) {
    console.error('Failed to list themes:', error)
    return NextResponse.json({ error: 'Failed to load themes' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!(await hasCapabilityOrAdmin(ctx.userId, 'settings'))) {
    return NextResponse.json({ error: 'Only an administrator can add themes' }, { status: 403 })
  }

  const parsed = CreateBody.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Send a name, a base and a colour, or a theme code' }, { status: 400 })
  }

  const key = newThemeKey()
  let theme
  if ('code' in parsed.data) {
    const decoded = decodeThemeCode(parsed.data.code, key)
    if (!decoded.ok) return NextResponse.json({ error: decoded.problems.join(' '), problems: decoded.problems }, { status: 400 })
    if (typeof decoded.choice === 'string') {
      return NextResponse.json(
        { error: 'That code is for a built-in theme, which Aegis already has. Pick it from the theme list.' },
        { status: 400 },
      )
    }
    theme = decoded.choice
  } else {
    const checked = validateCustomTheme({ id: key, ...parsed.data })
    if (!checked.ok) return NextResponse.json({ error: checked.problems.join(' '), problems: checked.problems }, { status: 400 })
    theme = checked.theme
  }

  try {
    await pool.query(
      `INSERT INTO ui_themes (organization_id, theme_key, name, mode, accent, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [ctx.orgId, theme.id, theme.name, theme.mode, theme.accent, ctx.userId],
    )
  } catch (error) {
    if (isDuplicateName(error)) {
      return NextResponse.json({ error: 'A theme with that name already exists.' }, { status: 409 })
    }
    console.error('Failed to add theme:', error)
    return NextResponse.json({ error: 'Failed to add theme' }, { status: 500 })
  }

  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'theme_created', actionCategory: 'settings',
    entityType: 'ui_themes', entityName: theme.name,
    newValues: { id: theme.id, name: theme.name, mode: theme.mode, accent: theme.accent },
    actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ theme }, { status: 201 })
}
