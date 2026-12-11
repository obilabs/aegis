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

/**
 * People roles of one item (migrations 109-111): its owner, experts, site
 * contact, service or catalog item owner, a license's holders (its seats), or
 * vendor contact, each a link to a contact.
 *
 *   GET    /api/portal/items/[type]/[id]/people   -> { roles, people, canEdit }
 *   POST   { contactId, role }                     give a contact a role
 *   DELETE { contactId, role }                     take it away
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
    return NextResponse.json({ error: `People roles are not available for "${type}" here` }, { status: 400 })
  }
  if (!UUID_RE.test(id)) return NextResponse.json({ error: `${spec.label} not found` }, { status: 404 })
  const found = await pool.query(spec.exists, [id, ctx.orgId])
  if (found.rows.length === 0) return NextResponse.json({ error: `${spec.label} not found` }, { status: 404 })
  return { ctx, type: type as ItemType, id: id.toLowerCase(), write: spec.write }
}

function mayWrite(r: Resolved): boolean {
  return allows(r.ctx.perms, { level: r.write })
}

async function readBody(request: NextRequest): Promise<{ contactId: string; role: unknown } | NextResponse> {
  const body = await request.json().catch(() => null)
  const contactId = body?.contactId
  if (typeof contactId !== 'string' || !UUID_RE.test(contactId)) {
    return NextResponse.json({ error: 'contactId must be a contact id' }, { status: 400 })
  }
  return { contactId, role: body?.role }
}

/** A refusal the database or the role rules gave, as a response. */
function refusal(error: unknown): NextResponse | null {
  if (error instanceof PeopleRoleError) return NextResponse.json({ error: error.message }, { status: 400 })
  const e = error as { code?: string; message?: string }
  if (e?.code === '23505') {
    return NextResponse.json({ error: 'Someone else already holds that role; remove them first' }, { status: 409 })
  }
  if (e?.code === '23000' && e.message?.startsWith('item_links: ')) {
    return NextResponse.json({ error: e.message.slice('item_links: '.length) }, { status: 400 })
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
    return NextResponse.json({
      roles: peopleRolesFor(r.type)
        .filter(role => tracked.includes(role))
        .map(role => ({ role, label: PEOPLE_ROLE_LABELS[role] })),
      people,
      canEdit: mayWrite(r),
    })
  } catch (error) {
    console.error('Error listing people roles:', error)
    return NextResponse.json({ error: 'Failed to load people' }, { status: 500 })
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
    if (!mayWrite(r)) return NextResponse.json({ error: 'You cannot change who is responsible for this item' }, { status: 403 })
    const body = await readBody(request)
    if (body instanceof NextResponse) return body

    // A new role goes to a current contact; someone who has left keeps the
    // roles they held but is not given new ones.
    const contact = await pool.query(
      'SELECT 1 FROM contacts WHERE id = $1 AND organization_id = $2 AND COALESCE(is_deleted, false) = false',
      [body.contactId, r.ctx.orgId],
    )
    if (contact.rows.length === 0) return NextResponse.json({ error: 'Contact not found' }, { status: 400 })

    const added = await addPerson({
      orgId: r.ctx.orgId, item: { type: r.type, id: r.id }, contactId: body.contactId, role: body.role,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    return NextResponse.json({ added }, { status: added ? 201 : 200 })
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error adding a people role:', error)
    return NextResponse.json({ error: 'Failed to add the person' }, { status: 500 })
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
    if (!mayWrite(r)) return NextResponse.json({ error: 'You cannot change who is responsible for this item' }, { status: 403 })
    const body = await readBody(request)
    if (body instanceof NextResponse) return body

    const removed = await removePerson({
      orgId: r.ctx.orgId, item: { type: r.type, id: r.id }, contactId: body.contactId, role: body.role,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    if (!removed) return NextResponse.json({ error: 'That person does not hold that role here' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error removing a people role:', error)
    return NextResponse.json({ error: 'Failed to remove the person' }, { status: 500 })
  }
}
