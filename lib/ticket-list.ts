/**
 * GET/POST /api/v1/tickets and GET /api/v1/tickets/counts: one surface for
 * the portal and for integrations.
 *
 * Who may call: a browser session (any signed-in account, as the portal
 * always allowed: an end user lists and raises their own tickets), or an API
 * key holding the scope (`checkScope`, unchanged for every key type). Which
 * rows: a caller acting as one person (a session or a personal key) gets that
 * account's ticket access through `getTicketAccessFilter`, the one filter the
 * ticket pages use; an org-owned key (service, vendor, MTP pairing) acts for
 * the organization.
 */
import type { NextRequest, NextResponse } from 'next/server'
import type { AegisPermission } from '@obilabs/core'
import { actsAsAccount, validateApiRequest, type ApiAuthContext } from '@/lib/api-auth'
import { asCoreError } from '@/lib/api-reply'
import { getTicketAccessFilter } from '@/lib/permissions'
import { checkScope } from '@/lib/require-scope'

export async function ticketCaller(
  request: NextRequest,
  scope: AegisPermission,
): Promise<ApiAuthContext | NextResponse> {
  const ctx = await validateApiRequest(request)
  if (ctx instanceof Response) return asCoreError(ctx)
  if (ctx.authMethod === 'session') return ctx
  const checked = await checkScope(request, ctx, scope)
  return checked instanceof Response ? asCoreError(checked) : checked
}

/** The caller's ticket access clause on alias `t`, starting at $`index`. */
export async function ticketAccessFor(
  ctx: ApiAuthContext,
  index: number,
): Promise<{ clause: string; params: unknown[] }> {
  if (!actsAsAccount(ctx)) return { clause: '', params: [] }
  return getTicketAccessFilter(ctx.userId, ctx.orgId, 't', index)
}

/** Filters a list may take (each optional; 'all' means none). */
export interface TicketFilters {
  status?: string | null
  base_status?: string | null
  priority?: string | null
  category?: string | null
  search?: string | null
  updated_since?: string | null
}

export function readTicketFilters(url: URL): TicketFilters {
  const get = (k: string) => {
    const v = url.searchParams.get(k)
    return v && v !== 'all' ? v : null
  }
  return {
    status: get('status'),
    base_status: get('base_status'),
    priority: get('priority'),
    category: get('category'),
    search: get('search'),
    updated_since: get('updated_since'),
  }
}

/** WHERE for the list: organization, filters, then the caller's ticket access. */
export async function ticketWhere(
  ctx: ApiAuthContext,
  f: TicketFilters,
): Promise<{ where: string; values: unknown[]; next: number }> {
  const conditions = ['t.organization_id = $1']
  const values: unknown[] = [ctx.orgId]
  let i = 2
  if (f.status) { conditions.push(`ts.name = $${i++}`); values.push(f.status) }
  if (f.base_status) { conditions.push(`ts.base_status = $${i++}`); values.push(f.base_status) }
  if (f.priority) { conditions.push(`t.priority = $${i++}`); values.push(f.priority) }
  if (f.category) { conditions.push(`tc.name = $${i++}`); values.push(f.category) }
  if (f.updated_since) { conditions.push(`t.updated_at >= $${i++}`); values.push(f.updated_since) }
  if (f.search) {
    conditions.push(`(t.subject ILIKE $${i} OR t.ticket_number::text LIKE $${i} OR c.first_name ILIKE $${i} OR c.last_name ILIKE $${i} OR tc.name ILIKE $${i})`)
    values.push(`%${f.search}%`)
    i++
  }
  const access = await ticketAccessFor(ctx, i)
  values.push(...access.params)
  i += access.params.length
  return { where: conditions.join(' AND ') + (access.clause ? ` ${access.clause}` : ''), values, next: i }
}
