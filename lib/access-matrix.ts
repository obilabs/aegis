/**
 * Who may call each /api/v1 handler: the one declared source of expected
 * access, read by three things so they cannot drift apart:
 *
 *   - lib/access-matrix.test.ts: every handler under app/api/v1 has an entry
 *     for each exported method (and nothing else does), and each entry names
 *     the guard the handler actually calls; docs/access-matrix.md is what
 *     scripts/access-matrix.ts writes from this file.
 *   - app/api/v1/access-matrix.db.test.ts: calls every handler, as every
 *     caller kind below, against a real database and checks it allows or
 *     refuses exactly as expected() says.
 *   - lib/route-access-allowed.ts (ALLOWED) and lib/v1-session-access.test.ts
 *     (the handlers a member may call) are read from here.
 *
 * A rule names the guard; what each caller gets follows from the rule and the
 * caller's permissions (lib/roles.ts STARTING_ROLES, the key's scopes), so a
 * change to a starting role changes the expected matrix with it. `except`
 * records a handler that answers some caller differently from its guard,
 * with the reason in `note`; `gap` marks a known difference still to be
 * resolved.
 *
 * Out of scope: which rows a caller sees once allowed (ticket access, the
 * restricted queue, KB visibility in lib/kb-visibility.ts, folder grants).
 * Those are row-level and have their own scenario tests
 * (app/api/v1/kb/kb-access.db.test.ts, lib/v1-session-access.test.ts).
 */
import { permissionList, type AegisPermission } from '@obilabs/core'
import { STARTING_ROLES, canTriage, permits, type TicketAccess } from './roles'

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type Method = (typeof METHODS)[number]

// ---------------------------------------------------------------------------
// Caller kinds
// ---------------------------------------------------------------------------

export type KeyType = 'personal' | 'service' | 'vendor' | 'mtp_pairing'

/** Every Aegis permission but admin:full: what a key "with the scope" holds. */
export const ALL_SCOPES: readonly AegisPermission[] = permissionList('aegis').filter(p => p !== 'admin:full')

export type Caller =
  | { id: string; label: string; kind: 'anonymous' }
  | { id: string; label: string; kind: 'session'; role: string; guest?: boolean }
  | {
      id: string
      label: string
      kind: 'key'
      keyType: KeyType
      /** The account a personal key belongs to (its role caps the key). */
      ownerRole?: string
      scopes: 'all' | 'none'
      /** Sends X-Aegis-Action-Ticket and X-Aegis-Acting-User-Email. */
      actorHeaders: boolean
    }

const sessionCallers: Caller[] = STARTING_ROLES.map(r => ({
  id: r.name,
  label: r.name,
  kind: 'session' as const,
  role: r.name,
}))

export const CALLERS: readonly Caller[] = [
  { id: 'signed-out', label: 'Signed out', kind: 'anonymous' },
  ...sessionCallers,
  { id: 'guest', label: 'Guest (contact, member role)', kind: 'session', role: 'member', guest: true },
  { id: 'key-personal', label: 'Personal key (technician)', kind: 'key', keyType: 'personal', ownerRole: 'technician', scopes: 'all', actorHeaders: false },
  { id: 'key-personal-capped', label: 'Personal key (member)', kind: 'key', keyType: 'personal', ownerRole: 'member', scopes: 'all', actorHeaders: false },
  { id: 'key-service', label: 'Service key', kind: 'key', keyType: 'service', scopes: 'all', actorHeaders: false },
  { id: 'key-service-no-scope', label: 'Service key, no scope', kind: 'key', keyType: 'service', scopes: 'none', actorHeaders: false },
  { id: 'key-vendor', label: 'Vendor key', kind: 'key', keyType: 'vendor', scopes: 'all', actorHeaders: true },
  { id: 'key-vendor-no-headers', label: 'Vendor key, no action headers', kind: 'key', keyType: 'vendor', scopes: 'all', actorHeaders: false },
  { id: 'key-vendor-no-scope', label: 'Vendor key, no scope', kind: 'key', keyType: 'vendor', scopes: 'none', actorHeaders: true },
  { id: 'key-mtp', label: 'MTP pairing key', kind: 'key', keyType: 'mtp_pairing', scopes: 'all', actorHeaders: true },
  { id: 'key-mtp-no-scope', label: 'MTP pairing key, no scope', kind: 'key', keyType: 'mtp_pairing', scopes: 'none', actorHeaders: true },
]

export type CallerId = string

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/**
 * allow: past the guard (any status but a refusal).
 * deny: 401 or 403.  hidden: 404, so the caller cannot tell the item exists.
 * headers: 412, a vendor or MTP key writing without the action headers.
 * closed: 409, first-run setup is already complete.
 */
export type Outcome = 'allow' | 'deny' | 'hidden' | 'headers' | 'closed'

interface RuleExtras {
  /** Why the handler answers as it does, when the guard alone does not say. */
  note?: string
  /** Callers this handler answers differently from its guard. */
  except?: Partial<Record<CallerId, Outcome>>
  /**
   * A known difference from what the guard or the role intends, still open:
   * an id the maintainers track it by. The expected outcome is today's, so
   * the fix changes this entry and the matrix with it.
   */
  gap?: string
  /** A session also needs these permissions (checked after the guard, often in a shared helper). */
  also?: AegisPermission[]
  /** A session must also be able to triage (lib/roles.ts canTriage). */
  triage?: boolean
  /** A session refused by this handler gets 404, so it cannot tell the item exists. */
  deniedAs?: 'hidden'
}

export type Rule = RuleExtras &
  (
    /** No sign-in needed. Without a guard call it is in ALLOWED (lib/route-access-allowed.ts) with the reason. */
    | { kind: 'public' }
    /** Any signed-in session; no guard call, the query is limited to the caller (ALLOWED, with the reason). */
    | { kind: 'self' }
    /** Any signed-in session (requireUser or a like check); rows limited by the handler. */
    | { kind: 'user' }
    /** A session with admin, or ticket access team or all (requireStaff). */
    | { kind: 'staff' }
    /** A session holding admin:full (requireAdmin, isAdminRequest). */
    | { kind: 'admin' }
    /** A session whose role holds the permission (requirePermission, hasPermission). */
    | { kind: 'permission'; permission: AegisPermission }
    /** A session that may triage: admin or ticket access all (hasTriage). */
    | { kind: 'triage' }
    /**
     * A session whose ticket access covers the ticket, else 404; staffOnly
     * also needs staff (staffFirst: checked before the ticket is looked up,
     * so an end user gets 403 rather than 404).
     */
    | { kind: 'ticket'; staffOnly?: boolean; staffFirst?: boolean }
    /**
     * requireScope: a session whose role holds the scope, or a key holding it
     * (a personal key capped by its owner's role). `actor` asks the action
     * headers of a vendor or MTP key on a read too; `sessions: 'any'` lets
     * every session through (rows limited by ticket access), `sessions:
     * 'staff'` asks staff of a session instead of the scope.
     */
    | { kind: 'scope'; scope: AegisPermission; actor?: boolean; sessions?: 'any' | 'staff' }
    /** First-run setup: the one-time setup token, and only while setup is open. */
    | { kind: 'setup' }
  )

const pub: Rule = { kind: 'public' }
const self: Rule = { kind: 'self' }
const user: Rule = { kind: 'user' }
const staff: Rule = { kind: 'staff' }
const admin: Rule = { kind: 'admin' }
const triage: Rule = { kind: 'triage' }
const setup: Rule = { kind: 'setup' }
const perm = (permission: AegisPermission): Rule => ({ kind: 'permission', permission })
const ticket = (o: { staffOnly?: boolean; staffFirst?: boolean } = {}): Rule => ({ kind: 'ticket', ...o })
const scope = (s: AegisPermission, o: { actor?: boolean; sessions?: 'any' | 'staff' } & RuleExtras = {}): Rule =>
  ({ kind: 'scope', scope: s, ...o })
/** The rule with a note, exceptions or a known gap added. */
const and = (rule: Rule, extras: RuleExtras): Rule => ({ ...rule, ...extras }) as Rule

const each = (ids: CallerId[], outcome: Outcome) => Object.fromEntries(ids.map(id => [id, outcome]))

/** Keys the AI chat routes take: every key but a pairing key (confined to /api/v1/mtp). */
const AI_KEYS = each(
  CALLERS.filter(c => c.kind === 'key' && c.keyType !== 'mtp_pairing').map(c => c.id),
  'allow',
)
const AI_KEY_GAP = 'AM-1'

/** Everyone but a pairing key in its pairing window. */
const NOT_PAIRING = each(
  CALLERS.filter(c => !(c.kind === 'key' && c.keyType === 'mtp_pairing')).map(c => c.id),
  'deny',
)

// ---------------------------------------------------------------------------
// The routes: path under app/api, then method.
// ---------------------------------------------------------------------------

export const ROUTES: Readonly<Record<string, Partial<Record<Method, Rule>>>> = {
  'v1/accounts': { GET: staff },
  'v1/accounts/[id]': { GET: perm('accounts:read') },
  'v1/accounts/[id]/password-reset': { POST: perm('accounts:write') },
  'v1/accounts/[id]/roles': { GET: perm('accounts:read'), POST: perm('accounts:write') },
  'v1/accounts/[id]/roles/[role_id]': { DELETE: perm('accounts:write') },
  'v1/accounts/[id]/suspend': { POST: perm('accounts:write') },
  'v1/accounts/[id]/unsuspend': { POST: perm('accounts:write') },
  'v1/accounts/invitations': { POST: perm('accounts:write') },
  'v1/accounts/roles': { GET: staff },
  'v1/admin/kb/import/bookstack': { GET: perm('kb:write'), POST: perm('kb:write') },
  'v1/admin/kb/reseed': { GET: admin, POST: admin },
  'v1/admin/settings': { GET: admin, PUT: admin },
  'v1/ai/chat': { POST: and(user, { note: 'a member chats in the end-user context', except: AI_KEYS, gap: AI_KEY_GAP }) },
  'v1/ai/chat/suggestions': { GET: self },
  'v1/ai/disclaimer': { GET: self },
  'v1/ai/draft-reply': { POST: staff },
  'v1/ai/escalate': { POST: and(user, { note: "the caller's own chat session (any session for an administrator)", except: AI_KEYS, gap: AI_KEY_GAP }) },
  'v1/ai/process': { POST: staff },
  'v1/ai/sessions': { GET: and(user, { note: "the caller's own chat sessions (every session for an administrator)", except: AI_KEYS, gap: AI_KEY_GAP }) },
  'v1/ai/sessions/[id]/messages': { GET: and(user, { note: "the caller's own chat session (any session for staff)", except: AI_KEYS, gap: AI_KEY_GAP }) },
  'v1/ai/sessions/resolve': { POST: and(user, { note: "the caller's own chat session (any session for an administrator)", except: AI_KEYS, gap: AI_KEY_GAP }) },
  'v1/api-keys': { GET: admin, POST: admin },
  'v1/api-keys/[id]': { PATCH: admin, DELETE: admin },
  'v1/api-keys/[id]/cascade-preview': { GET: admin },
  'v1/api-keys/[id]/revoke-cascade': { POST: admin },
  'v1/api-keys/[id]/revoke-cascade/cancel': { POST: admin },
  'v1/api-keys/dismiss-migration-banner': { POST: admin },
  'v1/applications': { GET: user },
  'v1/asset-groups': { GET: perm('assets:read'), POST: perm('assets:write') },
  'v1/asset-groups/[id]': {
    GET: perm('assets:read'),
    PATCH: perm('assets:write'),
    DELETE: perm('assets:delete'),
  },
  'v1/asset-groups/[id]/evaluate': { POST: perm('assets:write') },
  'v1/asset-groups/[id]/members': { GET: perm('assets:read'), POST: perm('assets:write') },
  'v1/asset-groups/[id]/members/[assetId]': { DELETE: perm('assets:write') },
  'v1/asset-groups/[id]/rules': { GET: perm('assets:read'), POST: perm('assets:write') },
  'v1/asset-groups/[id]/rules/[ruleId]': { PATCH: perm('assets:write'), DELETE: perm('assets:write') },
  'v1/assets': {
    GET: scope('assets:read', { sessions: 'staff', note: "a session needs staff; a personal key's owner must be staff too" }),
    POST: staff,
  },
  'v1/assets/[id]': { GET: staff, PATCH: staff, DELETE: staff },
  'v1/assets/counts': { GET: scope('assets:read') },
  'v1/assets/mine': { GET: self },
  'v1/audit-logs': { GET: perm('audit:read') },
  'v1/audit-logs/export': { GET: perm('audit:read') },
  'v1/audit-logs/verify': { GET: admin },
  'v1/auth/set-password': { POST: pub },
  'v1/auth/signup-status': { GET: pub },
  'v1/backlog': { GET: staff, POST: staff },
  'v1/backlog/[id]': { GET: staff, PATCH: triage, DELETE: triage },
  'v1/backlog/[id]/comments': { POST: staff },
  'v1/banners': { GET: self, POST: perm('settings:write') },
  'v1/catalog': { GET: self },
  'v1/catalog/[slug]': { GET: self },
  'v1/categories': { GET: self },
  'v1/categories/[id]/template': { GET: self },
  'v1/certificates': { GET: staff, POST: staff },
  'v1/certificates/[id]': { PATCH: staff, DELETE: staff },
  'v1/companies': { GET: staff, POST: staff },
  'v1/companies/[id]': { GET: staff, PATCH: staff, DELETE: staff },
  'v1/companies/[id]/address': { GET: staff, PUT: staff },
  'v1/credentials': { GET: perm('credentials:read'), POST: perm('credentials:write') },
  'v1/credentials/[id]': {
    GET: perm('credentials:read'),
    PUT: perm('credentials:write'),
    DELETE: perm('credentials:delete'),
  },
  'v1/credentials/[id]/reveal': { POST: perm('credentials:read') },
  'v1/credentials/categories': { GET: perm('credentials:read') },
  'v1/dashboard': { GET: staff },
  'v1/dashboard/my-hardware': { GET: self },
  'v1/dashboard/my-software': { GET: self },
  'v1/dashboard/my-tickets': { GET: self },
  'v1/dashboard/policy-progress': { GET: self },
  'v1/dashboard/preference': {
    GET: self,
    POST: self,
  },
  'v1/dashboard/training-progress': { GET: self },
  'v1/delegations': { GET: perm('settings:read'), POST: perm('settings:write') },
  'v1/delegations/[id]': { DELETE: and(user, { note: 'the delegator, or an administrator' }) },
  'v1/departments': { GET: staff, POST: and(staff, { gap: 'AM-2' }) },
  'v1/departments/[id]': { GET: staff, PATCH: perm('departments:write'), DELETE: perm('departments:delete') },
  'v1/documents': { GET: user, POST: and(staff, { gap: 'AM-2' }) },
  'v1/documents/[id]': { GET: user, PUT: and(staff, { gap: 'AM-2' }), DELETE: and(staff, { gap: 'AM-2' }) },
  'v1/documents/[id]/attachments': { GET: user, POST: and(staff, { gap: 'AM-2' }) },
  'v1/documents/[id]/attachments/[attachmentId]': { GET: user, DELETE: and(staff, { gap: 'AM-2' }) },
  'v1/documents/folders': { GET: user, POST: and(staff, { gap: 'AM-2' }) },
  'v1/documents/folders/[id]': { GET: staff, PUT: and(staff, { gap: 'AM-2' }), DELETE: and(staff, { gap: 'AM-2' }) },
  'v1/documents/folders/[id]/permissions': { GET: staff, PUT: perm('documents:write') },
  'v1/documents/templates': { GET: self },
  'v1/domains': { GET: staff, POST: and(staff, { also: ['settings:write'] }) },
  'v1/domains/[id]': { PATCH: and(staff, { also: ['settings:write'] }), DELETE: and(staff, { also: ['settings:write'] }) },
  'v1/employment-types': { GET: staff },
  'v1/features': { GET: pub },
  'v1/features/[feature_key]': { PATCH: admin },
  'v1/files/public/[...key]': { GET: pub },
  'v1/groups': { GET: perm('groups:read'), POST: perm('groups:write') },
  'v1/groups/[id]': { GET: perm('groups:read'), PATCH: perm('groups:write'), DELETE: perm('groups:delete') },
  'v1/groups/[id]/evaluate': { POST: perm('groups:write') },
  'v1/groups/[id]/members': { GET: perm('groups:read'), POST: perm('groups:write') },
  'v1/groups/[id]/members/[personId]': { DELETE: perm('groups:write') },
  'v1/groups/[id]/rules': { GET: perm('groups:read'), POST: perm('groups:write') },
  'v1/groups/[id]/rules/[ruleId]': { PATCH: perm('groups:write'), DELETE: perm('groups:write') },
  'v1/health': { GET: pub },
  'v1/items/[type]/[id]/people': { GET: staff, POST: staff, DELETE: staff },
  'v1/items/[type]/[id]/related': { GET: user, POST: user, DELETE: user },
  'v1/job-titles': { GET: staff, POST: admin },
  'v1/job-titles/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/job-titles/[id]/entitlements': { GET: staff, POST: admin },
  'v1/job-titles/[id]/entitlements/[eid]': { PATCH: admin, DELETE: admin },
  'v1/job-titles/counts': { GET: staff },
  'v1/kb': { GET: and(user, { note: 'drafts too with kb:write' }) },
  'v1/kb/[slug]/acknowledge': { POST: self },
  'v1/kb/[slug]/acknowledgment-status': { GET: self },
  'v1/kb/[slug]/complete-training': { POST: self },
  'v1/kb/[slug]/feedback': {
    GET: self,
    POST: self,
  },
  'v1/kb/[slug]/training-status': { GET: self },
  'v1/kb/articles': { GET: perm('kb:write'), POST: perm('kb:write') },
  'v1/kb/articles/[id]': {
    GET: and(perm('kb:write'), { deniedAs: 'hidden', note: 'or the author' }),
    PUT: and(perm('kb:write'), { note: 'or the author' }),
    DELETE: and(perm('kb:write'), { note: 'or the author' }),
  },
  'v1/kb/audience-groups': { GET: perm('kb:write') },
  'v1/kb/categories': { GET: staff, POST: perm('kb:write') },
  'v1/kb/categories/[id]': { PATCH: perm('kb:write'), DELETE: perm('kb:delete') },
  'v1/kb/generate': { POST: perm('kb:write') },
  'v1/kb/images/[id]': {
    GET: pub,
  },
  'v1/kb/import': { POST: perm('kb:write') },
  'v1/kb/import/status': { GET: staff },
  'v1/kb/public': { GET: pub },
  'v1/kb/public/article/[slug]': {
    GET: and(pub, { note: 'a published article the viewer may read (kb-visibility); others are 404; drafts with kb:write' }),
  },
  'v1/kb/public/article/[slug]/feedback': {
    POST: pub,
  },
  'v1/kb/public/search': { GET: pub },
  'v1/kb/search': { GET: and(user, { note: 'drafts too with kb:write' }) },
  'v1/kb/suggestions': { GET: staff },
  'v1/license-costs': { GET: user },
  'v1/locations': { GET: staff },
  'v1/locations/sites': { POST: staff },
  'v1/me/api-keys': {
    GET: self,
    POST: self,
  },
  'v1/me/api-keys/[id]': { DELETE: self },
  'v1/me/stand-in': { GET: user, POST: user },
  'v1/me/stand-in/[id]': { DELETE: user },
  'v1/media': { GET: self, POST: staff },
  'v1/mtp/handshake': {
    POST: and(pub, { note: 'the pairing key inside its pairing window is the credential', except: NOT_PAIRING }),
  },
  'v1/mtp/revoke': { POST: scope('tickets:read', { actor: true }) },
  'v1/mtp/tickets': { GET: scope('tickets:read') },
  'v1/mtp/tickets/[id]': { GET: scope('tickets:read', { actor: true }) },
  'v1/mtp/tickets/[id]/assignee': { PATCH: scope('tickets:write') },
  'v1/mtp/tickets/[id]/comment': { POST: scope('tickets:write') },
  'v1/mtp/tickets/[id]/status': { PATCH: scope('tickets:write') },
  'v1/my-tasks': { GET: self },
  'v1/networks': { GET: staff, POST: staff },
  'v1/networks/[id]': { PATCH: staff, DELETE: staff },
  'v1/notes': { GET: self, POST: self },
  'v1/notes/[id]': {
    PATCH: self,
    DELETE: self,
  },
  'v1/notifications': { GET: user, POST: user },
  'v1/openapi': { GET: pub },
  'v1/operations/batch-complete': { POST: triage },
  'v1/operations/board': { GET: staff },
  'v1/operations/onboard': { POST: staff },
  'v1/people': { GET: scope('people:read'), POST: perm('people:write') },
  'v1/people/[id]': { GET: scope('people:read'), PATCH: perm('people:write'), DELETE: perm('people:delete') },
  'v1/people/[id]/impact': { GET: admin },
  'v1/people/[id]/legal-hold': { PATCH: admin },
  'v1/people/[id]/purge': { DELETE: admin },
  'v1/people/[id]/restore': { POST: admin },
  'v1/people/bulk/purge': { POST: admin },
  'v1/people/bulk/restore': { POST: admin },
  'v1/people/counts': { GET: scope('people:read') },
  'v1/people/trash': { GET: admin },
  'v1/permissions': { GET: and(user, { note: "the caller's own role permissions and ticket access, for the navigation" }) },
  'v1/policies': { GET: staff },
  'v1/policies/[id]': { GET: staff, POST: self },
  'v1/providers': { GET: perm('settings:read') },
  'v1/queue': { GET: user },
  'v1/queue/refresh': { POST: triage },
  'v1/queue/stats': { GET: staff },
  'v1/reports/asset-inventory': { GET: staff },
  'v1/reports/compliance': { GET: perm('reports:read') },
  'v1/reports/compliance/export': { GET: perm('reports:read') },
  'v1/reports/sla': { GET: perm('reports:read') },
  'v1/reports/ticket-summary': { GET: staff },
  'v1/reports/training': { GET: perm('reports:read') },
  'v1/reports/training/[id]': { GET: perm('reports:read') },
  'v1/requests': { GET: user, POST: user },
  'v1/requests/[id]': { GET: user, PATCH: user },
  'v1/requests/[id]/approve': { POST: user },
  'v1/requests/[id]/delegate': { POST: staff },
  'v1/requests/[id]/reject': { POST: user },
  'v1/requests/[id]/seat': { POST: and(user, { triage: true, note: 'IT gives seats' }) },
  'v1/requests/approvals': { GET: user },
  'v1/roles': { GET: staff, POST: admin },
  'v1/roles/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/search': { GET: user },
  'v1/settings/ai/config': { GET: admin, PATCH: admin },
  'v1/settings/ai/prompts': { GET: admin },
  'v1/settings/ai/prompts/[key]': { GET: admin, POST: admin },
  'v1/settings/ai/providers': { GET: staff, POST: admin },
  'v1/settings/ai/providers/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/ai/providers/[id]/models': { POST: admin },
  'v1/settings/ai/providers/[id]/test': { POST: admin },
  'v1/settings/approval-workflows': { GET: staff, POST: admin },
  'v1/settings/approval-workflows/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/settings/approval-workflows/[id]/steps': { GET: staff, POST: admin },
  'v1/settings/approval-workflows/[id]/steps/[stepId]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-models': { GET: staff, POST: admin },
  'v1/settings/asset-models/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-subtypes/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-types': { GET: staff, POST: admin },
  'v1/settings/asset-types/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/settings/asset-types/[id]/subtypes': { GET: staff, POST: admin },
  'v1/settings/catalog': { GET: staff, POST: admin },
  'v1/settings/catalog/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/categories': { GET: staff, POST: admin },
  'v1/settings/categories/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/checklist-templates': { GET: staff, POST: admin },
  'v1/settings/checklist-templates/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/settings/data-retention': { GET: admin },
  'v1/settings/data-retention/[entityType]': { PATCH: admin },
  'v1/settings/delegation/rules': { GET: staff, POST: admin },
  'v1/settings/delegation/rules/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/delegation/transfers': { GET: staff, POST: admin },
  'v1/settings/delegation/transfers/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/email': { GET: admin, PATCH: admin },
  'v1/settings/email/egress-ip': { GET: perm('settings:read') },
  'v1/settings/email/test': { POST: admin },
  'v1/settings/kb-contributors': { GET: perm('kb:write'), POST: and(perm('kb:write'), { also: ['reports:read'] }) },
  'v1/settings/kb-contributors/[id]': { PUT: and(staff, { also: ['reports:read'] }), DELETE: admin },
  'v1/settings/knowledge-base/gaps': { GET: and(perm('kb:write'), { triage: true }) },
  'v1/settings/knowledge-base/gaps/[id]': { PATCH: and(perm('kb:write'), { triage: true }) },
  'v1/settings/master-data': { GET: staff, PATCH: admin },
  'v1/settings/master-data/seed': { POST: admin },
  'v1/settings/operating-systems': { GET: staff, POST: admin },
  'v1/settings/operating-systems/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/organization-domains': { GET: staff, POST: admin },
  'v1/settings/organization-domains/[id]': { PUT: admin, DELETE: admin },
  'v1/settings/people-roles': { GET: staff, PUT: admin },
  'v1/settings/request-approvals': { GET: staff, PUT: admin },
  'v1/settings/services': { GET: staff, POST: admin },
  'v1/settings/services/[id]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/applications': { POST: admin },
  'v1/settings/services/[id]/applications/[appId]': { PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/licenses': { POST: admin },
  'v1/settings/services/[id]/licenses/[licenseId]': { GET: staff, PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/licenses/[licenseId]/devices': { GET: staff, POST: admin, DELETE: admin },
  'v1/settings/telemetry': { GET: admin, PATCH: admin },
  'v1/settings/telemetry/consent-banner': { GET: pub },
  'v1/settings/telemetry/details': { GET: admin, PATCH: admin },
  'v1/settings/ticket-types': { GET: perm('settings:read') },
  'v1/settings/ticket-types/[id]': { PATCH: admin },
  'v1/setup/complete': { POST: setup },
  'v1/setup/status': { GET: pub },
  'v1/setup/templates': { GET: pub },
  'v1/support/chat': { POST: user },
  'v1/support/conversations': {
    GET: self,
    DELETE: self,
  },
  'v1/support/conversations/[id]/messages': { GET: self },
  'v1/tasks': { GET: self, POST: self },
  'v1/tasks/[id]': {
    PATCH: self,
    DELETE: self,
  },
  'v1/ticket-statuses': { GET: self, POST: perm('settings:write') },
  'v1/ticket-statuses/[id]': { PATCH: perm('settings:write'), DELETE: perm('settings:write') },
  'v1/ticket-types': { GET: user },
  'v1/tickets': {
    GET: scope('tickets:read', { sessions: 'any', note: "a session gets the tickets its role's ticket access shows" }),
    POST: scope('tickets:write', { sessions: 'any', note: 'a member raises a ticket for themselves; change and problem tickets stay staff only' }),
  },
  'v1/tickets/[id]': { GET: ticket(), PATCH: ticket({ staffOnly: true, staffFirst: true }) },
  'v1/tickets/[id]/assign': { PATCH: triage },
  'v1/tickets/[id]/attachments': { GET: ticket(), POST: ticket() },
  'v1/tickets/[id]/attachments/[attachmentId]': { GET: ticket() },
  'v1/tickets/[id]/claim': { POST: ticket({ staffOnly: true }) },
  'v1/tickets/[id]/history': { GET: ticket() },
  'v1/tickets/[id]/links': { GET: ticket(), POST: ticket(), DELETE: ticket({ staffOnly: true }) },
  'v1/tickets/[id]/replies': { POST: ticket() },
  'v1/tickets/[id]/sla': { GET: ticket() },
  'v1/tickets/[id]/tasks': { GET: ticket(), POST: ticket({ staffOnly: true }) },
  'v1/tickets/[id]/tasks/[taskId]': { PATCH: ticket({ staffOnly: true }), DELETE: ticket({ staffOnly: true }) },
  'v1/tickets/[id]/tasks/apply-template': { POST: ticket({ staffOnly: true }) },
  'v1/tickets/[id]/triage': { GET: ticket({ staffOnly: true }), POST: and(ticket({ staffOnly: true }), { triage: true }) },
  'v1/tickets/[id]/view': { POST: ticket({ staffOnly: true }) },
  'v1/tickets/counts': {
    GET: scope('tickets:read', { sessions: 'any', note: "counts over the tickets the caller's ticket access shows; by person or company needs every ticket" }),
  },
}

// ---------------------------------------------------------------------------
// Expected outcome
// ---------------------------------------------------------------------------

interface RolePerms {
  permissions: AegisPermission[]
  ticketAccess: TicketAccess
  adminAccess: boolean
}

export function rolePermissions(role: string): RolePerms {
  const def = STARTING_ROLES.find(r => r.name === role)
  if (!def) throw new Error(`unknown starting role ${role}`)
  return {
    permissions: [...def.permissions],
    ticketAccess: def.ticket_access,
    adminAccess: def.permissions.includes('admin:full'),
  }
}

const isStaff = (p: RolePerms) => p.adminAccess || p.ticketAccess !== 'own'

/**
 * The scopes a key acts with: its own, and for a personal key no more than
 * its owner's role (lib/api-key-scopes.ts userMaxScopes: the role plus
 * kb:read and ai:write, or everything for admin:full).
 */
export function keyPermissions(caller: Extract<Caller, { kind: 'key' }>): AegisPermission[] {
  const own = caller.scopes === 'all' ? [...ALL_SCOPES] : []
  if (caller.keyType !== 'personal') return own
  const role = rolePermissions(caller.ownerRole!)
  if (role.adminAccess) return own
  const ceiling = new Set<string>(['kb:read', 'ai:write', ...role.permissions])
  return own.filter(s => ceiling.has(s))
}

/**
 * Does the caller's ticket access cover the fixture ticket? The database test
 * raises it as the owner and assigns it to the technician, so ticket access
 * all (and admin) sees it, team sees it as the technician's, own does not.
 */
function seesFixtureTicket(p: RolePerms): boolean {
  return p.adminAccess || p.ticketAccess !== 'own'
}

/** Key types whose write and delete calls need the action headers (lib/require-scope.ts). */
const ACTOR_HEADER_KEYS: readonly KeyType[] = ['vendor', 'mtp_pairing']

/** What `caller` gets from the handler at `route` (a path under app/api) with `rule`. */
export function expected(route: string, rule: Rule, caller: Caller): Outcome {
  const exception = rule.except?.[caller.id]
  if (exception) return exception
  if (rule.kind === 'public') return 'allow'
  if (caller.kind === 'anonymous') return 'deny'
  const mtpPath = route.startsWith('v1/mtp/')

  if (caller.kind === 'session') {
    const p = rolePermissions(caller.role)
    const got = sessionOutcome(rule, p, mtpPath)
    if (got !== 'allow') return got === 'deny' && rule.deniedAs ? rule.deniedAs : got
    if (rule.also && !rule.also.every(x => permits(p, x))) return rule.deniedAs ?? 'deny'
    if (rule.triage && !canTriage(p)) return rule.deniedAs ?? 'deny'
    return 'allow'
  }

  // An API key: only requireScope takes one.
  if (rule.kind !== 'scope') return 'deny'
  if (caller.keyType === 'mtp_pairing' && !mtpPath) return 'deny'
  const write = rule.actor === true || /:(write|delete)$/.test(rule.scope)
  if (write && ACTOR_HEADER_KEYS.includes(caller.keyType) && !caller.actorHeaders) return 'headers'
  if (rule.sessions === 'staff' && caller.keyType === 'personal' && !isStaff(rolePermissions(caller.ownerRole!))) return 'deny'
  return permits({ permissions: keyPermissions(caller) }, rule.scope) ? 'allow' : 'deny'
}

/** The guard's answer to a session, before `also`, `triage` and `deniedAs`. */
function sessionOutcome(rule: Rule, p: RolePerms, mtpPath: boolean): Outcome {
  switch (rule.kind) {
    case 'public':
    case 'self':
    case 'user':
      return 'allow'
    case 'staff':
      return isStaff(p) ? 'allow' : 'deny'
    case 'admin':
      return p.adminAccess ? 'allow' : 'deny'
    case 'permission':
      return permits(p, rule.permission) ? 'allow' : 'deny'
    case 'triage':
      return canTriage(p) ? 'allow' : 'deny'
    case 'ticket':
      if (rule.staffFirst && !isStaff(p)) return 'deny'
      if (!seesFixtureTicket(p)) return 'hidden'
      return rule.staffOnly && !isStaff(p) ? 'deny' : 'allow'
    case 'scope':
      if (mtpPath) return 'deny'
      if (rule.sessions === 'any') return 'allow'
      if (rule.sessions === 'staff') return isStaff(p) ? 'allow' : 'deny'
      return permits(p, rule.scope) ? 'allow' : 'deny'
    case 'setup':
      return 'closed'
  }
}

/** Every handler as "path METHOD" with its rule. */
export function handlers(): Array<{ key: string; route: string; method: Method; rule: Rule }> {
  return Object.entries(ROUTES).flatMap(([route, methods]) =>
    METHODS.filter(m => methods[m]).map(m => ({ key: `${route} ${m}`, route, method: m, rule: methods[m]! })),
  )
}
