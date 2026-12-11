/**
 * Who approves a service request, and who fulfils it (migrations 110, 111, 115).
 *
 * Who approves is set on the service (services.approval_chain), or else the
 * organization default (organizations.settings.request_approval_chain; a
 * missing key means service_owner, the behaviour from before 115):
 *
 *   none                no approval; straight to fulfilment
 *   manager             the requester's manager (contacts.reports_to_id)
 *   service_owner       the owner: the catalog item's own owner, else the
 *                       service owner
 *   manager_then_owner  the manager first; the owner is asked only once the
 *                       manager approves
 *   it                  IT
 *
 * Who fulfils is services.request_handling: it_fulfils (the IT queue,
 * default) or owner_fulfils (the ticket is assigned to the owner).
 *
 * Each step's approver is decided when the step starts (resolveStep) and
 * recorded on request_approvals, with the reason; a waiting step keeps its
 * approver whatever changes later. The rules:
 *
 *   - Nobody decides their own request. A step whose approver would be the
 *     requester goes to IT; an IT step is decided by IT other than the
 *     requester.
 *   - No manager on record, a manager without an active account, no owner, or
 *     the owner role turned off in Settings > People roles: the step goes to
 *     IT, with the reason shown on the request. Never skipped.
 *   - The manager is also the owner: they approve once (nextStep).
 *   - Stand-ins: while an approver has an active delegation for approvals
 *     (Settings > Delegation, between its start and end), their delegate
 *     decides in their place, recorded as stand_in with delegated_from.
 *   - IT (an administrator or a role with triage) may decide any step in place
 *     of its approver, with a reason: it_override, audited.
 *
 * "IT" is what could approve before: an administrator or a role with the
 * triage capability (isIt). The database parts are in lib/request-approvals.ts;
 * this module has no database import, so client pages use its labels.
 */

import type { UserPermissions } from '@/lib/permissions'
import { roleTrackedSql } from '@/lib/people-role-settings'

// ---------------------------------------------------------------------------
// Who fulfils
// ---------------------------------------------------------------------------

export const REQUEST_HANDLING = ['it_fulfils', 'owner_fulfils'] as const
export type RequestHandling = (typeof REQUEST_HANDLING)[number]

export const REQUEST_HANDLING_LABELS: Record<RequestHandling, string> = {
  it_fulfils: 'IT fulfils',
  owner_fulfils: 'The owner fulfils',
}

export function isRequestHandling(value: unknown): value is RequestHandling {
  return typeof value === 'string' && (REQUEST_HANDLING as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// Who approves
// ---------------------------------------------------------------------------

export const APPROVAL_CHAINS = ['none', 'manager', 'service_owner', 'manager_then_owner', 'it'] as const
export type ApprovalChain = (typeof APPROVAL_CHAINS)[number]

export const APPROVAL_CHAIN_LABELS: Record<ApprovalChain, string> = {
  none: 'No approval',
  manager: 'The requester\'s manager',
  service_owner: 'The service owner',
  manager_then_owner: 'The manager, then the service owner',
  it: 'IT',
}

export const APPROVAL_CHAIN_HELP: Record<ApprovalChain, string> = {
  none: 'Requests go straight to fulfilment.',
  manager: 'The requester\'s manager approves. With no manager on record, IT approves.',
  service_owner: 'The service owner approves (a catalog item\'s own owner first). With no owner, IT approves.',
  manager_then_owner: 'The manager approves first; the owner is asked only after that. Someone who is both approves once.',
  it: 'An administrator or a role with triage approves.',
}

/** The organizations.settings key for the organization default. */
export const ORG_APPROVAL_CHAIN_KEY = 'request_approval_chain'
/** The default when the organization never chose one: what Aegis did before. */
export const DEFAULT_APPROVAL_CHAIN: ApprovalChain = 'service_owner'

export function isApprovalChain(value: unknown): value is ApprovalChain {
  return typeof value === 'string' && (APPROVAL_CHAINS as readonly string[]).includes(value)
}

/** The organization default, given organizations.settings. */
export function orgApprovalChain(settings: unknown): ApprovalChain {
  const v = settings && typeof settings === 'object'
    ? (settings as Record<string, unknown>)[ORG_APPROVAL_CHAIN_KEY]
    : undefined
  return isApprovalChain(v) ? v : DEFAULT_APPROVAL_CHAIN
}

/** The chain a service's requests follow: its own, or the organization default. */
export function effectiveChain(serviceChain: unknown, orgSettings: unknown): ApprovalChain {
  return isApprovalChain(serviceChain) ? serviceChain : orgApprovalChain(orgSettings)
}

export type StepKind = 'manager' | 'owner' | 'it'

export const STEP_KIND_LABELS: Record<StepKind, string> = {
  manager: 'Manager approval',
  owner: 'Owner approval',
  it: 'IT approval',
}

/** The steps of a chain, in order. */
export function chainSteps(chain: ApprovalChain): StepKind[] {
  switch (chain) {
    case 'none': return []
    case 'manager': return ['manager']
    case 'service_owner': return ['owner']
    case 'manager_then_owner': return ['manager', 'owner']
    case 'it': return ['it']
  }
}

// ---------------------------------------------------------------------------
// Resolving a step's approver
// ---------------------------------------------------------------------------

/** Why a step went to its approver; stored in request_approvals.route_reason. */
export const ROUTE_REASONS = [
  'manager', 'manager_is_owner', 'service_owner', 'catalog_item_owner', 'it_setting',
  'no_manager', 'manager_left', 'no_owner', 'owner_role_off', 'self',
] as const
export type RouteReason = (typeof ROUTE_REASONS)[number]

/** What the request page says about the step: who and why. */
export function routeReasonText(reason: string | null, approverName: string | null): string {
  const who = approverName || 'they'
  switch (reason) {
    case 'manager': return `${approverName || 'The requester\'s manager'} approves as the requester's manager.`
    case 'manager_is_owner': return `${approverName || 'The requester\'s manager'} approves as the requester's manager and the owner, once.`
    case 'service_owner': return `${approverName || 'The service owner'} approves as the service owner.`
    case 'catalog_item_owner': return `${approverName || 'The catalog item owner'} approves as the owner of this catalog item.`
    case 'it_setting': return 'IT approves: the service is set so.'
    case 'no_manager': return 'No manager on record, so IT approves.'
    case 'manager_left': return 'The requester\'s manager has no active account, so IT approves.'
    case 'no_owner': return 'No owner on record, so IT approves.'
    case 'owner_role_off': return 'The service owner role is turned off in Settings > People roles, so IT approves.'
    case 'self': return 'The approver would be the requester, who cannot approve their own request, so IT approves.'
    default: return approverName ? `Waiting for ${who}.` : 'IT approves.'
  }
}

/** What is known about the people a step could go to, read when it starts. */
export interface StepFacts {
  /** The requester's user account; null when they have none. */
  requesterUserId: string | null
  manager: {
    /** none: no manager on record; left: the manager has no active account. */
    state: 'ok' | 'none' | 'left'
    userId: string | null
    name: string | null
  }
  owner: {
    userId: string | null
    name: string | null
    source: 'catalog_item' | 'service' | null
    /** The service owner role is turned off (Settings > People roles). */
    roleOff: boolean
  }
}

export interface ResolvedStep {
  kind: StepKind
  /** The person asked; null for an IT step. */
  approverUserId: string | null
  approverName: string | null
  reason: RouteReason
}

const toIt = (reason: RouteReason): ResolvedStep => ({ kind: 'it', approverUserId: null, approverName: null, reason })

/** Who a step of this kind goes to, and why. */
export function resolveStep(kind: StepKind, facts: StepFacts): ResolvedStep {
  if (kind === 'manager') {
    const m = facts.manager
    if (m.state === 'none') return toIt('no_manager')
    if (m.state === 'left' || !m.userId) return toIt('manager_left')
    if (facts.requesterUserId && m.userId === facts.requesterUserId) return toIt('self')
    return { kind: 'manager', approverUserId: m.userId, approverName: m.name, reason: 'manager' }
  }
  if (kind === 'owner') {
    const o = facts.owner
    if (!o.userId) return toIt(o.roleOff ? 'owner_role_off' : 'no_owner')
    if (facts.requesterUserId && o.userId === facts.requesterUserId) return toIt('self')
    return {
      kind: 'owner', approverUserId: o.userId, approverName: o.name,
      reason: o.source === 'catalog_item' ? 'catalog_item_owner' : 'service_owner',
    }
  }
  return toIt('it_setting')
}

/** A step already approved, as far as nextStep needs it. */
export interface ApprovedStep {
  stepOrder: number
  approverUserId: string | null
  decidedAs: string | null
}

/**
 * The next step after `last` (null: before the first), or null when the
 * chain is done and the request is approved. step_order is the step's place
 * in the chain. A step whose approver is the person who approved the step
 * before (the manager is also the owner) is not asked again; IT deciding in
 * their place does not count as them approving.
 */
export function nextStep(
  chain: ApprovalChain,
  last: ApprovedStep | null,
  facts: StepFacts,
): (ResolvedStep & { stepOrder: number }) | null {
  const steps = chainSteps(chain)
  for (let i = last ? last.stepOrder : 0; i < steps.length; i++) {
    const r = resolveStep(steps[i], facts)
    const approvedBySamePerson = last && r.approverUserId && last.approverUserId === r.approverUserId
      && last.decidedAs !== 'it_override'
    if (approvedBySamePerson) continue
    const later = steps[i + 1] ? resolveStep(steps[i + 1], facts) : null
    if (r.reason === 'manager' && later?.approverUserId && later.approverUserId === r.approverUserId) {
      return { ...r, reason: 'manager_is_owner', stepOrder: i + 1 }
    }
    return { ...r, stepOrder: i + 1 }
  }
  return null
}

// ---------------------------------------------------------------------------
// Deciding a step
// ---------------------------------------------------------------------------

/**
 * "IT" for requests: an administrator or a role with the triage capability.
 * IT decides IT steps, may decide any step in an approver's place, and gives
 * seats when fulfilling.
 */
export function isIt(perms: UserPermissions): boolean {
  return perms.adminAccess || perms.capabilities.includes('triage')
}

export type DecidedAs = 'manager' | 'owner' | 'it' | 'stand_in' | 'it_override'

export const DECIDED_AS_LABELS: Record<string, string> = {
  manager: 'the manager',
  owner: 'the owner',
  it: 'IT',
  stand_in: 'a stand-in',
  it_override: 'IT in place of the approver',
  admin_override: 'an administrator in place of the owner',
}

/** The waiting step, as recorded. */
export interface WaitingStep {
  kind: StepKind
  approverUserId: string | null
  approverName: string | null
}

export type Decision =
  | { allowed: true; as: DecidedAs }
  | { allowed: false; error: string }

export const OWN_REQUEST_ERROR = 'You cannot approve or reject your own request'

/**
 * May this user approve or reject the waiting step? `standsIn` is true when
 * the user is the approver's active stand-in now (Settings > Delegation). An
 * IT override is allowed here; the caller must still ask for a reason.
 */
export function decideStep(
  step: WaitingStep,
  user: { userId: string; perms: UserPermissions; standsIn?: boolean },
  requesterUserId: string | null,
): Decision {
  if (requesterUserId && user.userId === requesterUserId) return { allowed: false, error: OWN_REQUEST_ERROR }
  if (step.kind === 'it') {
    return isIt(user.perms) ? { allowed: true, as: 'it' } : { allowed: false, error: 'This request is decided by IT' }
  }
  if (step.approverUserId === user.userId) return { allowed: true, as: step.kind }
  if (user.standsIn) return { allowed: true, as: 'stand_in' }
  if (isIt(user.perms)) return { allowed: true, as: 'it_override' }
  return { allowed: false, error: `This request is waiting for ${step.approverName || 'its approver'} to decide` }
}

/** The audit wording of a decision. */
export function decisionSummary(
  decision: 'approve' | 'reject',
  as: DecidedAs,
  approverName: string | null,
): string {
  const verb = decision === 'approve' ? 'approved' : 'rejected'
  const name = approverName || 'the approver'
  if (as === 'stand_in') return `${verb} as stand-in for ${name}`
  if (as === 'it_override') return `${verb} by IT in place of ${name}`
  if (as === 'it') return `${verb} by IT`
  return `${verb} by ${as === 'manager' ? 'the manager' : 'the owner'}`
}

// ---------------------------------------------------------------------------
// Cancelling
// ---------------------------------------------------------------------------

/**
 * May this user cancel the request? The requester, their manager, anyone who
 * is or was an approver of it (asked, decided, or stood in for), the owner,
 * or IT. Anyone else may not. A reason is always required (the caller).
 */
export function mayCancel(input: {
  userId: string
  perms: UserPermissions
  requesterUserId: string | null
  managerUserId: string | null
  ownerUserId: string | null
  approverUserIds: readonly (string | null)[]
}): boolean {
  const u = input.userId
  return isIt(input.perms)
    || u === input.requesterUserId
    || u === input.managerUserId
    || u === input.ownerUserId
    || input.approverUserIds.includes(u)
}

// ---------------------------------------------------------------------------
// The service, its owner and settings, for a query over catalog_items ci
// ---------------------------------------------------------------------------

/**
 * Joins for a query over `catalog_items ci`: the item's application, its
 * service, the organization and the owner. A departed owner (deleted contact,
 * inactive or disabled account) is skipped, so the request falls back to the
 * service owner, then to IT. So is an owner whose role the organization does
 * not track (Settings > People roles): with catalog_item_owner off the
 * service owner decides; with service_owner off as well, IT does.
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
  COALESCE(rr_svc.request_handling, 'it_fulfils') AS rr_handling,
  rr_svc.approval_chain AS rr_service_chain,
  rr_org.settings AS rr_org_settings,
  rr_app.id AS rr_application_id,
  rr_app.name AS rr_application_name,
  rr_svc.id AS rr_service_id,
  rr_svc.name AS rr_service_name,
  rr_owner.user_id AS rr_owner_user_id,
  rr_owner.name AS rr_owner_name,
  rr_owner.source AS rr_owner_source`

export interface Routing {
  handling: RequestHandling
  /** The chain the request follows: the service's own or the organization default. */
  chain: ApprovalChain
  /** Whether the chain is the organization default (the service has none of its own). */
  chainIsDefault: boolean
  applicationId: string | null
  applicationName: string | null
  serviceId: string | null
  /** The service the application belongs to; its owner and settings apply. */
  serviceName: string | null
  ownerUserId: string | null
  ownerName: string | null
  /** Where the owner came from: the catalog item's own owner or the service's. */
  ownerSource: 'catalog_item' | 'service' | null
  /** The service owner role is turned off in Settings > People roles. */
  ownerRoleOff: boolean
}

/** Is the service_owner role turned off in these organization settings? */
export function ownerRoleOff(settings: unknown): boolean {
  const s = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).people_roles_tracked : undefined
  return Array.isArray(s) && !s.includes('service_owner')
}

export function routingFromRow(row: Record<string, unknown>): Routing {
  return {
    handling: isRequestHandling(row.rr_handling) ? row.rr_handling : 'it_fulfils',
    chain: effectiveChain(row.rr_service_chain, row.rr_org_settings),
    chainIsDefault: !isApprovalChain(row.rr_service_chain),
    applicationId: (row.rr_application_id as string | null) ?? null,
    applicationName: (row.rr_application_name as string | null) ?? null,
    serviceId: (row.rr_service_id as string | null) ?? null,
    serviceName: (row.rr_service_name as string | null) ?? null,
    ownerUserId: (row.rr_owner_user_id as string | null) ?? null,
    ownerName: (row.rr_owner_name as string | null) ?? null,
    ownerSource: (row.rr_owner_source as Routing['ownerSource']) ?? null,
    ownerRoleOff: ownerRoleOff(row.rr_org_settings),
  }
}

/** The user the fulfilment ticket is assigned to; null is the IT queue. */
export function fulfilmentAssignee(r: Routing): string | null {
  return r.handling === 'owner_fulfils' && r.ownerUserId ? r.ownerUserId : null
}

/**
 * SQL that is true when the delegation row `dt` lets its delegate decide
 * approvals for its delegator right now (Settings > Delegation: a transfer
 * of approvals or of everything, or specific actions that include
 * approve_for, between its start and end).
 */
export const STAND_IN_ACTIVE = `(dt.is_active = true AND dt.starts_at <= now() AND dt.ends_at > now()
    AND (dt.delegation_type IN ('approvals', 'all')
         OR (dt.delegation_type = 'specific_actions' AND 'approve_for' = ANY(dt.actions))))`
