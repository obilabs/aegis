import { allows, requireStaff, type AccessContext } from '@/lib/access'
import { pool } from '@/lib/db'
import { getClientIp } from '@/lib/audit'
import {
  PEOPLE_ROLE_LABELS,
  PeopleRoleError,
  addPerson,
  listPeople,
  peopleRolesFor,
  removePerson,
  type ItemType,
} from '@/lib/item-links'
import { getTrackedRoles } from '@/lib/people-role-settings'
import { NextRequest, NextResponse } from 'next/server'
import { badRequest, conflict, created, forbidden, noContent, notFound, ok, serverError } from '@/lib/api-reply'

/**
 * People roles of one item (migrations 109-111): its owner, experts, site
 * contact, service or catalog item owner, a license's holders (its seats), or
 * vendor contact, each a link to a contact.
 *
 *   GET    /api/v1/items/[type]/[id]/people       -> { roles, people, canEdit }
 *   POST   { contactId, role }                     give a contact a role -> { added }
 *   DELETE { contactId, role }                     take it away (204)
 *
 * Checked like the item itself: staff read every type here; changing the
 * people of an application, catalog item, service or license needs admin, as
 * editing them does; the others need staff, as editing them does. Reads and writes go through
 * lib/item-links.ts, so every change is audited with the actor. A role turned
 * off in Settings > People roles is not listed and is refused (400); its links
 * are kept.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The item types this route serves, where to find them and who may change their people. */
const ITEMS: Partial<Record<ItemType, { exists: string; label: string; write: 'staff' | 'admin' }>> = {
  asset: {
    exists: 'SELECT 1 FROM assets WHERE id = $1 AND organization_id = $2 AND is_deleted = false',
    label: 'Asset', write: 'staff',
  },
  application: {
    exists: 'SELECT 1 FROM applications WHERE id = $1 AND organization_id = $2',
    label: 'Application', write: 'admin',
  },
  catalog_item: {
    exists: 'SELECT 1 FROM catalog_items WHERE id = $1 AND organization_id = $2',
    label: 'Catalog item', write: 'admin',
  },
  service: {
    exists: 'SELECT 1 FROM services WHERE id = $1 AND organization_id = $2',
    label: 'Service', write: 'admin',
  },
  license: {
    exists: 'SELECT 1 FROM service_licenses WHERE id = $1 AND organization_id = $2',
    label: 'License', write: 'admin',
  },
  location: {
    exists: 'SELECT 1 FROM locations WHERE id = $1 AND organization_id = $2',
    label: 'Location', write: 'staff',
  },
  company: {
    exists: 'SELECT 1 FROM companies WHERE id = $1 AND organization_id = $2',
    label: 'Company', write: 'staff',
  },
}

type Resolved = { ctx: AccessContext; type: ItemType; id: string; write: 'staff' | 'admin' }

async function resolve(
  ctx: AccessContext,
  params: Promise<{ type: string; id: string }>,
): Promise<Resolved | NextResponse> {
  const { type, id } = await params
  const spec = ITEMS[type as ItemType]
  if (!spec) {
    return badRequest(`People roles are not available for "${type}" here`)
  }
  if (!UUID_RE.test(id)) return notFound(`${spec.label} not found`)
  const found = await pool.query(spec.exists, [id, ctx.orgId])
  if (found.rows.length === 0) return notFound(`${spec.label} not found`)
  return { ctx, type: type as ItemType, id: id.toLowerCase(), write: spec.write }
}

function mayWrite(r: Resolved): boolean {
  return allows(r.ctx.perms, { level: r.write })
}

async function readBody(request: NextRequest): Promise<{ contactId: string; role: unknown } | NextResponse> {
  const body = await request.json().catch(() => null)
  const contactId = body?.contactId
  if (typeof contactId !== 'string' || !UUID_RE.test(contactId)) {
    return badRequest('contactId must be a contact id')
  }
  return { contactId, role: body?.role }
}

/** A refusal the database or the role rules gave, as a response. */
function refusal(error: unknown): NextResponse | null {
  if (error instanceof PeopleRoleError) return badRequest(error.message)
  const e = error as { code?: string; message?: string }
  if (e?.code === '23505') {
    return conflict('Someone else already holds that role; remove them first')
  }
  if (e?.code === '23000' && e.message?.startsWith('item_links: ')) {
    return badRequest(e.message.slice('item_links: '.length))
  }
  return null
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ type: string; id: string }> },
) {
  try {
    const ctx = await requireStaff(request)
    if (ctx instanceof NextResponse) return ctx
    const r = await resolve(ctx, params)
    if (r instanceof NextResponse) return r
    const [people, tracked] = await Promise.all([
      listPeople({ orgId: r.ctx.orgId, item: { type: r.type, id: r.id } }),
      getTrackedRoles(r.ctx.orgId, pool),
    ])
    return ok({
      roles: peopleRolesFor(r.type)
        .filter(role => tracked.includes(role))
        .map(role => ({ role, label: PEOPLE_ROLE_LABELS[role] })),
      people,
      canEdit: mayWrite(r),
    })
  } catch (error) {
    console.error('Error listing people roles:', error)
    return serverError('Failed to load people')
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ type: string; id: string }> },
) {
  try {
    const ctx = await requireStaff(request)
    if (ctx instanceof NextResponse) return ctx
    const r = await resolve(ctx, params)
    if (r instanceof NextResponse) return r
    if (!mayWrite(r)) return forbidden('You cannot change who is responsible for this item')
    const body = await readBody(request)
    if (body instanceof NextResponse) return body

    // A new role goes to a current contact; someone who has left keeps the
    // roles they held but is not given new ones.
    const contact = await pool.query(
      'SELECT 1 FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL',
      [body.contactId, r.ctx.orgId],
    )
    if (contact.rows.length === 0) return badRequest('Contact not found')

    const added = await addPerson({
      orgId: r.ctx.orgId, item: { type: r.type, id: r.id }, contactId: body.contactId, role: body.role,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    return added ? created({ added }) : ok({ added })
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error adding a people role:', error)
    return serverError('Failed to add the person')
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ type: string; id: string }> },
) {
  try {
    const ctx = await requireStaff(request)
    if (ctx instanceof NextResponse) return ctx
    const r = await resolve(ctx, params)
    if (r instanceof NextResponse) return r
    if (!mayWrite(r)) return forbidden('You cannot change who is responsible for this item')
    const body = await readBody(request)
    if (body instanceof NextResponse) return body

    const removed = await removePerson({
      orgId: r.ctx.orgId, item: { type: r.type, id: r.id }, contactId: body.contactId, role: body.role,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    if (!removed) return notFound('That person does not hold that role here')
    return noContent()
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error removing a people role:', error)
    return serverError('Failed to remove the person')
  }
}
