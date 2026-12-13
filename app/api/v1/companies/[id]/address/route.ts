import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireStaff } from '@/lib/access'
import { badRequest, notFound, ok, readJson, serverError } from '@/lib/api-reply'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { hasAddress, placeColumnsSql, saveSite } from '@/lib/location-places'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A company's postal address. Core keeps it on the company's site
 * (companies.location_id, a `site` location under city > region > country);
 * the screens edit it as text, so this Aegis endpoint turns the text into
 * that tree and back (lib/location-places.ts). Staff only, as the company.
 */
const addressBody = z.strictObject({
  address: z.string().max(500).nullable().optional(),
  address2: z.string().max(500).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  state: z.string().max(100).nullable().optional(),
  zip: z.string().max(20).nullable().optional(),
  country: z.string().max(100).nullable().optional(),
})

async function read(id: string, orgId: string) {
  const r = await pool.query(
    `SELECT c.id, c.name, c.location_id, l.address_line1 AS address, l.address_line2 AS address2,
            l.postal_code AS zip, ${placeColumnsSql('l')}
       FROM companies c LEFT JOIN locations l ON l.id = c.location_id
      WHERE c.id = $1 AND c.organization_id = $2`,
    [id, orgId],
  )
  return r.rows[0] ?? null
}

const shape = (row: Record<string, any>) => ({
  location_id: row.location_id ?? null,
  address: row.address ?? null,
  address2: row.address2 ?? null,
  city: row.city ?? null,
  state: row.state ?? null,
  zip: row.zip ?? null,
  country: row.country ?? null,
})

/** GET /api/v1/companies/{id}/address */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Company not found')
  try {
    const row = await read(id, ctx.orgId)
    return row ? ok(shape(row)) : notFound('Company not found')
  } catch (error) {
    console.error('Error reading company address:', error)
    return serverError('Failed to read the address')
  }
}

/** PUT /api/v1/companies/{id}/address: the fields not sent keep their value. */
export async function PUT(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Company not found')
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = addressBody.safeParse(raw)
  if (!parsed.success) {
    return badRequest('The request body does not match this endpoint.',
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })))
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query(`SELECT 1 FROM companies WHERE id = $1 AND organization_id = $2 FOR UPDATE`, [id, ctx.orgId])
    if (lock.rows.length === 0) {
      await client.query('ROLLBACK')
      return notFound('Company not found')
    }
    const before = await read(id, ctx.orgId)
    const next = { ...shape(before), ...Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) }
    const siteId = hasAddress(next) || before.location_id
      ? await saveSite(client, ctx.orgId, before.location_id, before.name, next)
      : null
    if (siteId !== before.location_id) {
      await client.query(`UPDATE companies SET location_id = $2 WHERE id = $1`, [id, siteId])
    }
    await client.query('COMMIT')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'company.update', actionCategory: 'update',
      entityType: 'companies', entityId: id, entityName: before.name,
      newValues: { address: parsed.data }, actorIp: getClientIp(request.headers),
    })
    return ok(shape(await read(id, ctx.orgId)))
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('Error saving company address:', error)
    return serverError('Failed to save the address')
  } finally {
    client.release()
  }
}
