import { requireUser, type AccessContext } from '@/lib/access'
import { auth } from '@/lib/auth'
import { getClientIp } from '@/lib/audit'
import { addLink, listLinks, normalizeRole, removeLinks, type ItemRef } from '@/lib/item-links'
import { RELATED_ADDABLE_TYPES, isPeopleRole, linkRolesFor } from '@/lib/item-types'
import { getTrackedRoles, isRoleShown, roleTurnedOffMessage } from '@/lib/people-role-settings'
import { pool } from '@/lib/db'
import {
  isRelatedType,
  loadRelated,
  relatedViewer,
  seeItem,
  type RelatedViewer,
  type SeenItem,
} from '@/lib/related-items'
import { allows } from '@/lib/access-policy'
import { NextRequest, NextResponse } from 'next/server'

/**
 * The Related panel of one item: its links to other items.
 *
 *   GET    /api/portal/items/[type]/[id]/related
 *            -> { item, groups, hidden, total, canEdit, addTypes }
 *   POST   { type, id, role?, note? }   link another item
 *   DELETE { type, id, role }           remove one link (role null = the link without a role)
 *
 * A link is listed only when the viewer may see both ends, each checked with
 * its type's own rule (lib/related-items.ts); the rest are counted in
 * `hidden`, with no names. Adding or removing a link needs edit rights on
 * both ends. Everything goes through lib/item-links.ts, and the database
 * audits each change with the actor passed here. People roles turned off in
 * Settings > People roles are neither listed, offered nor changed.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_NOTE = 1000
const notFound = () => NextResponse.json({ error: 'Item not found' }, { status: 404 })

type Params = { params: Promise<{ type: string; id: string }> }
type Resolved = { ctx: AccessContext; viewer: RelatedViewer; ref: ItemRef; item: SeenItem }

async function resolve(request: NextRequest, params: Params['params']): Promise<Resolved | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const { type, id } = await params
  if (!isRelatedType(type) || !UUID_RE.test(id)) return notFound()
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null)
  const viewer = await relatedViewer({
    userId: ctx.userId, orgId: ctx.orgId, perms: ctx.perms,
    sessionRole: (session?.user as { role?: string } | undefined)?.role ?? null,
  })
  const ref: ItemRef = { type, id: id.toLowerCase() }
  // An item the viewer cannot see answers 404, so its existence is not confirmed.
  const item = await seeItem(viewer, ref)
  if (!item) return notFound()
  return { ctx, viewer, ref, item }
}

/** The other end from the request body, checked like the item itself. */
async function otherEnd(r: Resolved, body: any): Promise<{ ref: ItemRef; item: SeenItem } | NextResponse> {
  const type = body?.type
  const id = body?.id
  if (!isRelatedType(type) || typeof id !== 'string' || !UUID_RE.test(id)) {
    return NextResponse.json({ error: 'type and id must name an item' }, { status: 400 })
  }
  const ref: ItemRef = { type, id: id.toLowerCase() }
  if (ref.type === r.ref.type && ref.id === r.ref.id) {
    return NextResponse.json({ error: 'An item cannot be linked to itself' }, { status: 400 })
  }
  const item = await seeItem(r.viewer, ref)
  if (!item) return notFound()
  if (!r.item.canEdit || !item.canEdit) {
    return NextResponse.json({ error: 'You cannot change the links of both items' }, { status: 403 })
  }
  return { ref, item }
}

/** A refusal the database gave, as a response. */
function refusal(error: unknown): NextResponse | null {
  const e = error as { code?: string; message?: string }
  if (e?.code === '23505') return NextResponse.json({ error: 'That link already exists' }, { status: 409 })
  if (e?.code === '23000' && e.message?.startsWith('item_links: ')) {
    return NextResponse.json({ error: e.message.slice('item_links: '.length) }, { status: 400 })
  }
  return null
}

export async function GET(request: NextRequest, { params }: Params) {
  try {
    const r = await resolve(request, params)
    if (r instanceof NextResponse) return r
    const tracked = await getTrackedRoles(r.ctx.orgId, pool)
    // People roles turned off in Settings > People roles are hidden; their links stay.
    const links = (await listLinks({ orgId: r.ctx.orgId, item: r.ref })).filter(l => isRoleShown(l.role, tracked))
    const related = await loadRelated(r.viewer, r.ref, links)
    const staff = allows(r.ctx.perms, { level: 'staff' })
    const addTypes = !r.item.canEdit || !staff ? [] : RELATED_ADDABLE_TYPES.filter(t =>
      t !== 'credential' || allows(r.ctx.perms, { permission: 'credentials:read' }))
    return NextResponse.json({
      item: { type: r.ref.type, id: r.ref.id, name: r.item.name, url: r.item.url },
      ...related,
      canEdit: r.item.canEdit,
      addTypes: addTypes.map(t => ({ type: t, roles: linkRolesFor(r.ref.type, t, tracked) })),
    })
  } catch (error) {
    console.error('Error listing related items:', error)
    return NextResponse.json({ error: 'Failed to load related items' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const r = await resolve(request, params)
    if (r instanceof NextResponse) return r
    const body = await request.json().catch(() => null)
    const other = await otherEnd(r, body)
    if (other instanceof NextResponse) return other

    let role: string | null
    try {
      role = normalizeRole(typeof body?.role === 'string' ? body.role : null)
    } catch {
      return NextResponse.json({ error: 'Role too long' }, { status: 400 })
    }
    if (role !== null && !linkRolesFor(r.ref.type, other.ref.type).includes(role)) {
      return NextResponse.json({ error: 'That role does not fit these two items' }, { status: 400 })
    }
    if (isPeopleRole(role) && !(await getTrackedRoles(r.ctx.orgId, pool)).includes(role)) {
      return NextResponse.json({ error: roleTurnedOffMessage(role) }, { status: 400 })
    }
    const note = typeof body?.note === 'string' ? body.note.trim() : ''
    if (note.length > MAX_NOTE) {
      return NextResponse.json({ error: `Note longer than ${MAX_NOTE} characters` }, { status: 400 })
    }

    const id = await addLink({
      orgId: r.ctx.orgId, from: r.ref, to: other.ref, role, note: note || null,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    return NextResponse.json({ added: id !== null }, { status: id ? 201 : 200 })
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error adding a link:', error)
    return NextResponse.json({ error: 'Failed to add the link' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  try {
    const r = await resolve(request, params)
    if (r instanceof NextResponse) return r
    const body = await request.json().catch(() => null)
    const other = await otherEnd(r, body)
    if (other instanceof NextResponse) return other
    if (body?.role !== null && typeof body?.role !== 'string') {
      return NextResponse.json({ error: 'role must be the link\'s role, or null' }, { status: 400 })
    }
    if (isPeopleRole(body.role) && !(await getTrackedRoles(r.ctx.orgId, pool)).includes(body.role)) {
      return NextResponse.json({ error: roleTurnedOffMessage(body.role) }, { status: 400 })
    }

    const removed = await removeLinks({
      orgId: r.ctx.orgId, from: r.ref, to: other.ref, role: body.role,
      actor: { userId: r.ctx.userId, ip: getClientIp(request.headers) },
    })
    if (removed === 0) return NextResponse.json({ error: 'That link does not exist' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error) {
    const response = refusal(error)
    if (response) return response
    console.error('Error removing a link:', error)
    return NextResponse.json({ error: 'Failed to remove the link' }, { status: 500 })
  }
}
