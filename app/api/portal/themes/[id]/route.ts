/**
 * One custom theme. Admins (settings capability) only.
 *
 * PATCH  — change its name or colour; the result is checked again.
 * DELETE — remove it. The theme the organisation uses cannot be removed;
 *          choose another one first.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { validateCustomTheme } from '@obilabs/ui-foundation'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { getClientIp, logAudit } from '@/lib/audit'
import { getTheme, isDuplicateName } from '@/lib/ui-themes'

const PatchBody = z
  .object({
    name: z.string().max(200).optional(),
    accent: z.string().max(20).optional(),
  })
  .strict()

type Params = { params: Promise<{ id: string }> }

async function guard(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  if (!(await hasCapabilityOrAdmin(ctx.userId, 'settings'))) {
    return { error: NextResponse.json({ error: 'Only an administrator can change themes' }, { status: 403 }) }
  }
  return { ctx }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const g = await guard(request)
  if (g.error) return g.error
  const { ctx } = g
  const { id } = await params

  const existing = await getTheme(ctx.orgId, id)
  if (!existing) return NextResponse.json({ error: 'Theme not found' }, { status: 404 })

  const parsed = PatchBody.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Send a name or a colour' }, { status: 400 })

  const checked = validateCustomTheme({
    id: existing.id,
    name: parsed.data.name ?? existing.name,
    accent: parsed.data.accent ?? existing.accent,
  })
  if (!checked.ok) return NextResponse.json({ error: checked.problems.join(' '), problems: checked.problems }, { status: 400 })
  const theme = checked.theme

  try {
    await pool.query(
      `UPDATE ui_themes SET name = $3, accent = $4, updated_at = now()
        WHERE organization_id = $1 AND theme_key = $2 AND deleted_at IS NULL`,
      [ctx.orgId, theme.id, theme.name, theme.accent],
    )
  } catch (error) {
    if (isDuplicateName(error)) {
      return NextResponse.json({ error: 'A theme with that name already exists.' }, { status: 409 })
    }
    console.error('Failed to update theme:', error)
    return NextResponse.json({ error: 'Failed to update theme' }, { status: 500 })
  }

  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'theme_updated', actionCategory: 'settings',
    entityType: 'ui_themes', entityName: theme.name,
    oldValues: { name: existing.name, accent: existing.accent },
    newValues: { name: theme.name, accent: theme.accent },
    actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ theme })
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const g = await guard(request)
  if (g.error) return g.error
  const { ctx } = g
  const { id } = await params

  const existing = await getTheme(ctx.orgId, id)
  if (!existing) return NextResponse.json({ error: 'Theme not found' }, { status: 404 })
  const inUse = await pool.query(
    `SELECT 1 FROM ui_theme_settings WHERE organization_id = $1 AND theme_key = $2`,
    [ctx.orgId, id],
  )
  if (inUse.rows.length) {
    return NextResponse.json(
      { error: 'This is the theme your organisation uses. Choose another one for the organisation first.' },
      { status: 409 },
    )
  }

  await pool.query(
    `UPDATE ui_themes SET deleted_at = now() WHERE organization_id = $1 AND theme_key = $2 AND deleted_at IS NULL`,
    [ctx.orgId, id],
  )
  logAudit({
    orgId: ctx.orgId, userId: ctx.userId, action: 'theme_deleted', actionCategory: 'settings',
    entityType: 'ui_themes', entityName: existing.name,
    oldValues: { id: existing.id, name: existing.name, accent: existing.accent },
    actorIp: getClientIp(request.headers),
  })
  return NextResponse.json({ deleted: true })
}
