import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { saveSite } from '@/lib/location-places'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const quickCreateSchema = z.object({
  name: z.string().min(1).max(200),
  city: z.string().max(100).optional().nullable(),
  country: z.string().max(100).optional().nullable(),
})

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()
    const body = await request.json()
    const parsed = quickCreateSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data

    // A new site, under its city and country in the locations tree.
    const client = await pool.connect()
    let id: string
    try {
      await client.query('BEGIN')
      id = await saveSite(client, orgId, null, data.name.trim(), { city: data.city, country: data.country })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    return NextResponse.json({
      id,
      name: data.name.trim(),
      city: data.city?.trim() || null,
      country: data.country?.trim() || null,
    }, { status: 201 })
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A location with this name already exists' }, { status: 409 })
    }
    console.error('Error creating location:', error)
    return NextResponse.json({ error: 'Failed to create location' }, { status: 500 })
  }
}
