/**
 * The signed-in person's own light / dark / "match my device" choice.
 * Anyone signed in may set it for themselves, and only for themselves.
 *
 * PUT { mode } — 'light', 'dark' or 'system'.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { MODE_PREFERENCES } from '@obilabs/ui-foundation'
import { pool } from '@/lib/db'
import { requireUser } from '@/lib/access'

const Body = z.object({ mode: z.enum(MODE_PREFERENCES) }).strict()

export async function PUT(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx

  const parsed = Body.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Choose light, dark or match my device' }, { status: 400 })

  await pool.query(`UPDATE users SET theme_mode = $3 WHERE id = $1 AND organization_id = $2`, [
    ctx.userId,
    ctx.orgId,
    parsed.data.mode,
  ])
  return NextResponse.json({ mode: parsed.data.mode })
}
