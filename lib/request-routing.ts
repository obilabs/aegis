/**
 * Who approves a service request, and who fulfils it (migrations 110, 111).
 *
 * The default: the owner decides who gets access, IT does the work. The owner
 * is the catalog item's own owner (a catalog_item_owner link) or else the
 * owner of the service the application belongs to (a service_owner link),
 * resolved to that contact's active user account. The service chooses how
 * requests are handled (services.request_handling):
 *
 *   owner_approves  the owner approves; the fulfilment ticket goes to the IT
 *                   queue (unassigned)                              (default)
 *   it_only         IT approves and fulfils; the owner is not involved
 *   owner_handles   the owner approves and the ticket is assigned to them
 *
 * A catalog item with no application follows the default. When no owner can
 * be found (none set, the owner has left or their account is disabled, or the
 * role is turned off in Settings > People roles) IT approves. "IT" here is
 * what could approve before: an administrator or a role with the triage
 * capability. An administrator may also decide a
 * request that waits on an owner; that is an override, needs a reason and is
 * written to the audit log.
 *
 * Every reader goes through ROUTING_JOIN / ROUTING_COLUMNS and the pure
 * functions below, so the approvals list, the approve and reject routes and
 * fulfilment all agree.
 */

import type { UserPermissions } from '@/lib/permissions'
import { roleTrackedSql } from '@/lib/people-role-settings'

export const REQUEST_HANDLING = ['owner_approves', 'it_only', 'owner_handles'] as const
export type RequestHandling = (typeof REQUEST_HANDLING)[number]

export const REQUEST_HANDLING_LABELS: Record<RequestHandling, string> = {
  owner_approves: 'Owner approves, IT fulfils',
  it_only: 'IT approves and fulfils',
  owner_handles: 'Owner approves and fulfils',
}

export function isRequestHandling(value: unknown): value is RequestHandling {
  return typeof value === 'string' && (REQUEST_HANDLING as readonly string[]).includes(value)
}

/**
 * Joins for a query over `catalog_items ci`: the item's application, its
 * service and the owner. A departed owner (deleted contact, inactive or
 * disabled account) is skipped, so the request falls back to the service
 * owner, then to IT. So is an owner whose role the organization does not
 * track (Settings > People roles): with catalog_item_owner off the service
 * owner decides; with service_owner off as well, IT does.
 */
export const ROUTING_JOIN = `
  LEFT JOIN applications rr_app
         ON rr_app.id = ci.application_id AND rr_app.organization_id = ci.organization_id
  LEFT JOIN services rr_svc
         ON rr_svc.id = rr_app.service_id AND rr_svc.organization_id = ci.organization_id
  LEFT JOIN organizations rr_org ON rr_org.id = ci.organization_id
  LEFT JOIN LATERAL (
    SELECT u.id AS user_id, o.source,
           COALESCE(NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email) AS name
      FROM (
        SELECT 1 AS rank, 'catalog_item'::text AS source, il.b_id AS contact_id
          FROM item_links il
         WHERE il.organization_id = ci.organization_id AND il.a_type = 'catalog_item'
           AND il.a_id = ci.id AND il.b_type = 'contact' AND il.role = 'catalog_item_owner'
           AND ${roleTrackedSql('rr_org.settings', "'catalog_item_owner'")}
        UNION ALL
        SELECT 2, 'service', il.a_id
          FROM item_links il
         WHERE il.organization_id = ci.organization_id AND il.b_type = 'service'
           AND il.b_id = rr_svc.id AND il.a_type = 'contact' AND il.role = 'service_owner'
           AND ${roleTrackedSql('rr_org.settings', "'service_owner'")}
      ) o
      JOIN contacts c ON c.id = o.contact_id AND COALESCE(c.is_deleted, false) = false
      JOIN users u ON u.contact_id = c.id AND u.organization_id = ci.organization_id
                  AND u.status = 'active' AND u.disabled_at IS NULL
     ORDER BY o.rank, u.created_at, u.id
     LIMIT 1
  ) rr_owner ON true`

/** Columns ROUTING_JOIN adds; read them with routingFromRow(). */
export const ROUTING_COLUMNS = `
  COALESCE(rr_svc.request_handling, 'owner_approves') AS rr_handling,
  rr_app.id AS rr_application_id,
  rr_app.name AS rr_application_name,
  rr_svc.id AS rr_service_id,
  rr_svc.name AS rr_service_name,
  rr_owner.user_id AS rr_owner_user_id,
  rr_owner.name AS rr_owner_name,
  rr_owner.source AS rr_owner_source`

export interface Routing {
  handling: RequestHandling
  applicationId: string | null
  applicationName: string | null
  serviceId: string | null
  /** The service the application belongs to; its owner and request handling apply. */
  serviceName: string | null
  ownerUserId: string | null
  ownerName: string | null
  /** Where the owner came from: the catalog item's own owner or the service's. */
  ownerSource: 'catalog_item' | 'service' | null
}

export function routingFromRow(row: Record<string, unknown>): Routing {
  return {
    handling: isRequestHandling(row.rr_handling) ? row.rr_handling : 'owner_approves',
    applicationId: (row.rr_application_id as string | null) ?? null,
    applicationName: (row.rr_application_name as string | null) ?? null,
    serviceId: (row.rr_service_id as string | null) ?? null,
    serviceName: (row.rr_service_name as string | null) ?? null,
    ownerUserId: (row.rr_owner_user_id as string | null) ?? null,
    ownerName: (row.rr_owner_name as string | null) ?? null,
    ownerSource: (row.rr_owner_source as Routing['ownerSource']) ?? null,
  }
}

/** Who decides: the owner, or IT when the service says so or there is no owner. */
export function approverOf(r: Routing): { kind: 'owner'; userId: string; name: string | null } | { kind: 'it' } {
  if (r.handling === 'it_only' || !r.ownerUserId) return { kind: 'it' }
  return { kind: 'owner', userId: r.ownerUserId, name: r.ownerName }
}

/** The user the fulfilment ticket is assigned to; null is the IT queue. */
export function fulfilmentAssignee(r: Routing): string | null {
  return r.handling === 'owner_handles' && r.ownerUserId ? r.ownerUserId : null
}

/**
 * "IT" for requests: an administrator or a role with the triage capability.
 * IT decides requests nobody else owns and gives seats when fulfilling.
 */
export function isIt(perms: UserPermissions): boolean {
  return perms.adminAccess || perms.capabilities.includes('triage')
}

export type DecidedAs ='owner' | 'it' | 'admin_override'

export type Decision =
  | { allowed: true; as: DecidedAs }
  | { allowed: false; error: string }

/**
 * May this user approve or reject the request? An override (an administrator
 * deciding in place of the owner) is allowed here; the caller must still ask
 * for a reason.
 */
export function decide(r: Routing, user: { userId: string; perms: UserPermissions }): Decision {
  const approver = approverOf(r)
  if (approver.kind === 'owner') {
    if (approver.userId === user.userId) return { allowed: true, as: 'owner' }
    if (user.perms.adminAccess) return { allowed: true, as: 'admin_override' }
    return { allowed: false, error: `This request is waiting for ${approver.name || 'its owner'} to decide` }
  }
  if (isIt(user.perms)) return { allowed: true, as: 'it' }
  return { allowed: false, error: 'This request is decided by IT' }
}
