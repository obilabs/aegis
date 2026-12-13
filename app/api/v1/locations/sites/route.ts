import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStaff } from '@/lib/access'
import { badRequest, conflict, created, readJson, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { LOCATION_SELECT } from '@/lib/location-api'
import { saveSite } from '@/lib/location-places'

const siteBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  city: z.string().max(100).optional().nullable(),
  country: z.string().max(100).optional().nullable(),
})

/**
 * POST /api/v1/locations/sites: a new site from the pickers' "create new",
 * `{ name, city?, country? }`. The city and country are found or made in
 * the locations tree (lib/location-places.ts), so this is Aegis's, beside
 * core's locations.create. Staff only, as before. Reply: core's location.
 */
export async function POST(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const raw = await readJson<unknown>(request)
  if (raw instanceof NextResponse) return raw
  const parsed = siteBody.safeParse(raw)
  if (!parsed.success) return badRequest('Validation failed', parsed.error.flatten())
  const data = parsed.data

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const id = await saveSite(client, ctx.orgId, null, data.name, { city: data.city, country: data.country })
    await client.query('COMMIT')
    const r = await pool.query(`${LOCATION_SELECT} WHERE l.id = $1 AND l.organization_id = $2`, [id, ctx.orgId])
    return created(r.rows[0])
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if ((error as { code?: string })?.code === '23505') return conflict('A location with this name already exists')
    console.error('Error creating location:', error)
    return serverError('Failed to create location')
  } finally {
    client.release()
  }
}
