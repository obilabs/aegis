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

/** A key's scopes: every permission but admin:full, none, one, or all but one. */
export type KeyScopes = 'all' | 'none' | { only: AegisPermission } | { allBut: AegisPermission }

export type Caller =
  | { id: string; label: string; kind: 'anonymous'; probe?: boolean }
  | {
      id: string
      label: string
      kind: 'session'
      /** A starting role, or a role made for the test (`custom`). */
      role: string
      guest?: boolean
      /**
       * The emergency account (core's recovery role, no permissions): every
       * handler refuses it but its three powers (lib/recovery.ts).
       */
      recovery?: boolean
      custom?: { permissions: AegisPermission[]; ticketAccess: TicketAccess }
      /** Made to tell permissions apart; tested, not shown in docs/access-matrix.md. */
      probe?: boolean
    }
  | {
      id: string
      label: string
      kind: 'key'
      keyType: KeyType
      /** The account a personal key belongs to (its role caps the key). */
      ownerRole?: string
      scopes: KeyScopes
      /** Sends X-Aegis-Action-Ticket and X-Aegis-Acting-User-Email. */
      actorHeaders: boolean
      /**
       * A pairing key's handshake: done (paired_at set), not yet done inside
       * its pairing window, or not done and the window closed.
       */
      pairing?: 'paired' | 'unpaired' | 'expired'
      probe?: boolean
    }

const sessionCallers: Caller[] = STARTING_ROLES.map(r => ({
  id: r.name,
  label: r.name,
  kind: 'session' as const,
  role: r.name,
}))

/** The callers the document shows: signed out, the starting roles, a guest, and keys by type. */
const BASE_CALLERS: readonly Caller[] = [
  { id: 'signed-out', label: 'Signed out', kind: 'anonymous' },
  ...sessionCallers,
  { id: 'guest', label: 'Guest (contact, member role)', kind: 'session', role: 'member', guest: true },
  { id: 'recovery', label: 'Emergency account (recovery role)', kind: 'session', role: 'recovery', recovery: true },
  { id: 'key-personal', label: 'Personal key (technician)', kind: 'key', keyType: 'personal', ownerRole: 'technician', scopes: 'all', actorHeaders: false },
  { id: 'key-personal-capped', label: 'Personal key (member)', kind: 'key', keyType: 'personal', ownerRole: 'member', scopes: 'all', actorHeaders: false },
  { id: 'key-service', label: 'Service key', kind: 'key', keyType: 'service', scopes: 'all', actorHeaders: false },
  { id: 'key-service-no-scope', label: 'Service key, no scope', kind: 'key', keyType: 'service', scopes: 'none', actorHeaders: false },
  { id: 'key-vendor', label: 'Vendor key', kind: 'key', keyType: 'vendor', scopes: 'all', actorHeaders: true },
  { id: 'key-vendor-no-headers', label: 'Vendor key, no action headers', kind: 'key', keyType: 'vendor', scopes: 'all', actorHeaders: false },
  { id: 'key-vendor-no-scope', label: 'Vendor key, no scope', kind: 'key', keyType: 'vendor', scopes: 'none', actorHeaders: true },
  { id: 'key-mtp', label: 'MTP pairing key', kind: 'key', keyType: 'mtp_pairing', scopes: 'all', actorHeaders: true, pairing: 'paired' },
  { id: 'key-mtp-no-scope', label: 'MTP pairing key, no scope', kind: 'key', keyType: 'mtp_pairing', scopes: 'none', actorHeaders: true, pairing: 'paired' },
  { id: 'key-mtp-unpaired', label: 'MTP pairing key, before its handshake', kind: 'key', keyType: 'mtp_pairing', scopes: 'all', actorHeaders: true, pairing: 'unpaired' },
  { id: 'key-mtp-expired', label: 'MTP pairing key, never paired, window closed', kind: 'key', keyType: 'mtp_pairing', scopes: 'all', actorHeaders: true, pairing: 'expired' },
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
  /** Callers this handler answers differently from its guard (undefined: as the guard says). */
  except?: (caller: Caller) => Outcome | undefined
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
    /** An active owner (requireOwner): the emergency account's setup. */
    | { kind: 'owner' }
    /** The emergency account's own session (requireRecoverySession): its three powers and its list. */
    | { kind: 'recovery' }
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
    | { kind: 'scope'; scope: AegisPermission; actor?: boolean; readOnly?: boolean; sessions?: 'any' | 'staff' }
    /** First-run setup: the one-time setup token, and only while setup is open. */
    | { kind: 'setup' }
  )

const pub: Rule = { kind: 'public' }
const self: Rule = { kind: 'self' }
const user: Rule = { kind: 'user' }
const staff: Rule = { kind: 'staff' }
const admin: Rule = { kind: 'admin' }
const owner: Rule = { kind: 'owner' }
const recovery: Rule = { kind: 'recovery' }
const triage: Rule = { kind: 'triage' }
const setup: Rule = { kind: 'setup' }
const perm = (permission: AegisPermission): Rule => ({ kind: 'permission', permission })
const ticket = (o: { staffOnly?: boolean; staffFirst?: boolean } = {}): Rule => ({ kind: 'ticket', ...o })
const scope = (s: AegisPermission, o: { actor?: boolean; readOnly?: boolean; sessions?: 'any' | 'staff' } & RuleExtras = {}): Rule =>
  ({ kind: 'scope', scope: s, ...o })
/** The rule with a note, exceptions or a known gap added. */
const and = (rule: Rule, extras: RuleExtras): Rule => ({ ...rule, ...extras }) as Rule

/** A settings list a technician's forms read outside Settings: staff, not settings:read. */
const staffReference = (form: string): Rule => and(staff, { note: `reference list the ${form} reads` })

/** Everyone but a pairing key in its pairing window that has not completed its handshake. */
const NOT_PAIRING = (c: Caller): Outcome | undefined =>
  c.kind === 'key' && c.keyType === 'mtp_pairing' && c.pairing === 'unpaired' ? undefined : 'deny'

// ---------------------------------------------------------------------------
// The routes: path under app/api, then method.
// ---------------------------------------------------------------------------

export const ROUTES: Readonly<Record<string, Partial<Record<Method, Rule>>>> = {
  'v1/accounts': { GET: perm('accounts:read') },
  'v1/accounts/names': { GET: staff },
  'v1/accounts/[id]': { GET: perm('accounts:read') },
  'v1/accounts/[id]/password-reset': {
    POST: and(perm('passwords:write'), { note: "only on an account the caller may act on (an owner's needs an owner, an admin's an owner or admin)" }),
  },
  'v1/accounts/[id]/roles': { GET: perm('accounts:read'), POST: perm('accounts:write') },
  'v1/accounts/[id]/roles/[role_id]': { DELETE: perm('accounts:write') },
  'v1/accounts/[id]/sessions': {
    GET: and(perm('accounts:read'), { note: "your own account without accounts:read; an owner's or admin's needs an actor who may act on it" }),
  },
  'v1/accounts/[id]/sessions/end-all': {
    POST: and(perm('accounts:write'), { note: "core also refuses an actor who may not act on the account (an owner's or admin's)" }),
  },
  'v1/accounts/[id]/suspend': { POST: perm('accounts:write') },
  'v1/accounts/[id]/unsuspend': { POST: perm('accounts:write') },
  'v1/accounts/invitations': { POST: perm('accounts:write') },
  'v1/accounts/roles': { GET: staff },
  'v1/admin/kb/import/bookstack': { GET: perm('kb:write'), POST: perm('kb:write') },
  'v1/admin/kb/reseed': { GET: admin, POST: admin },
  'v1/admin/settings': { GET: admin, PUT: admin },
  'v1/ai/chat': { POST: scope('ai:write', { sessions: 'any', note: 'a member chats in the end-user context' }) },
  'v1/ai/chat/suggestions': { GET: self },
  'v1/ai/disclaimer': { GET: self },
  'v1/ai/draft-reply': { POST: staff },
  'v1/ai/escalate': { POST: scope('ai:write', { sessions: 'any', note: "the caller's own chat session (any session for an administrator or an admin:full key)" }) },
  'v1/ai/process': { POST: staff },
  'v1/ai/sessions': { GET: scope('ai:write', { sessions: 'any', readOnly: true, note: "the caller's own chat sessions (every session for an administrator or an admin:full key)" }) },
  'v1/ai/sessions/[id]/messages': { GET: scope('ai:write', { sessions: 'any', readOnly: true, note: "the caller's own chat session (any session for staff or an admin:full key)" }) },
  'v1/ai/sessions/resolve': { POST: scope('ai:write', { sessions: 'any', note: "the caller's own chat session (any session for an administrator or an admin:full key)" }) },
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
  'v1/departments': { GET: staff, POST: perm('departments:write') },
  'v1/departments/[id]': { GET: staff, PATCH: perm('departments:write'), DELETE: perm('departments:delete') },
  'v1/documents': { GET: user, POST: perm('documents:write') },
  'v1/documents/[id]': { GET: user, PUT: perm('documents:write'), DELETE: perm('documents:delete') },
  'v1/documents/[id]/attachments': { GET: user, POST: perm('documents:write') },
  'v1/documents/[id]/attachments/[attachmentId]': { GET: user, DELETE: perm('documents:delete') },
  'v1/documents/folders': { GET: user, POST: perm('documents:write') },
  'v1/documents/folders/[id]': { GET: staff, PUT: perm('documents:write'), DELETE: perm('documents:delete') },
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
    DELETE: perm('kb:delete'),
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
    POST: and(pub, { note: 'a pairing key not yet paired, inside its pairing window, is the credential', except: NOT_PAIRING }),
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
  'v1/recovery': { GET: admin, POST: owner, PUT: owner, DELETE: owner },
  'v1/recovery/accounts': { GET: recovery },
  'v1/recovery/accounts/[id]/owner': { POST: recovery },
  'v1/recovery/accounts/[id]/reset-sign-in': { POST: recovery },
  'v1/recovery/accounts/[id]/sign-in-provider': { PUT: recovery },
  'v1/recovery/activity': { GET: admin, POST: admin },
  'v1/reports/asset-inventory': { GET: perm('reports:read') },
  'v1/reports/compliance': { GET: perm('reports:read') },
  'v1/reports/compliance/export': { GET: perm('reports:read') },
  'v1/reports/sla': { GET: perm('reports:read') },
  'v1/reports/ticket-summary': { GET: perm('reports:read') },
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
  'v1/security-recommendations': { GET: admin },
  'v1/sessions': { GET: user },
  'v1/sessions/[id]': { DELETE: user },
  'v1/sessions/end-others': { POST: user },
  'v1/settings/ai/config': { GET: admin, PATCH: admin },
  'v1/settings/ai/prompts': { GET: admin },
  'v1/settings/ai/prompts/[key]': { GET: admin, POST: admin },
  'v1/settings/ai/providers': { GET: perm('settings:read'), POST: admin },
  'v1/settings/ai/providers/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/ai/providers/[id]/models': { POST: admin },
  'v1/settings/ai/providers/[id]/test': { POST: admin },
  'v1/settings/approval-workflows': { GET: perm('settings:read'), POST: admin },
  'v1/settings/approval-workflows/[id]': { GET: perm('settings:read'), PATCH: admin, DELETE: admin },
  'v1/settings/approval-workflows/[id]/steps': { GET: perm('settings:read'), POST: admin },
  'v1/settings/approval-workflows/[id]/steps/[stepId]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-models': { GET: perm('settings:read'), POST: admin },
  'v1/settings/asset-models/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-subtypes/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/asset-types': { GET: staffReference('asset form'), POST: admin },
  'v1/settings/asset-types/[id]': { GET: perm('settings:read'), PATCH: admin, DELETE: admin },
  'v1/settings/asset-types/[id]/subtypes': { GET: perm('settings:read'), POST: admin },
  'v1/settings/catalog': { GET: perm('settings:read'), POST: admin },
  'v1/settings/catalog/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/categories': { GET: staffReference('ticket form'), POST: admin },
  'v1/settings/categories/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/checklist-templates': { GET: staffReference('ticket page'), POST: admin },
  'v1/settings/checklist-templates/[id]': { GET: perm('settings:read'), PATCH: admin, DELETE: admin },
  'v1/settings/data-retention': { GET: admin },
  'v1/settings/data-retention/[entityType]': { PATCH: admin },
  'v1/settings/delegation/rules': { GET: perm('settings:read'), POST: admin },
  'v1/settings/delegation/rules/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/delegation/transfers': { GET: perm('settings:read'), POST: admin },
  'v1/settings/delegation/transfers/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/email': { GET: admin, PATCH: admin },
  'v1/settings/email/egress-ip': { GET: perm('settings:read') },
  'v1/settings/email/test': { POST: admin },
  'v1/settings/kb-contributors': { GET: perm('kb:write'), POST: and(perm('kb:write'), { also: ['reports:read'] }) },
  'v1/settings/kb-contributors/[id]': { PUT: and(staff, { also: ['reports:read'] }), DELETE: admin },
  'v1/settings/knowledge-base/gaps': { GET: and(perm('kb:write'), { triage: true }) },
  'v1/settings/knowledge-base/gaps/[id]': { PATCH: and(perm('kb:write'), { triage: true }) },
  'v1/settings/master-data': { GET: perm('settings:read'), PATCH: admin },
  'v1/settings/master-data/seed': { POST: admin },
  'v1/settings/operating-systems': { GET: perm('settings:read'), POST: admin },
  'v1/settings/operating-systems/[id]': { PATCH: admin, DELETE: admin },
  'v1/settings/organization-domains': { GET: perm('settings:read'), POST: admin },
  'v1/settings/organization-domains/[id]': { PUT: admin, DELETE: admin },
  'v1/settings/people-roles': { GET: perm('settings:read'), PUT: admin },
  'v1/settings/request-approvals': { GET: perm('settings:read'), PUT: admin },
  'v1/settings/services': { GET: perm('settings:read'), POST: admin },
  'v1/settings/services/[id]': { GET: perm('settings:read'), PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/applications': { POST: admin },
  'v1/settings/services/[id]/applications/[appId]': { PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/licenses': { POST: admin },
  'v1/settings/services/[id]/licenses/[licenseId]': { GET: perm('settings:read'), PATCH: admin, DELETE: admin },
  'v1/settings/services/[id]/licenses/[licenseId]/devices': { GET: perm('settings:read'), POST: admin, DELETE: admin },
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

/** A session caller's permissions: its made-up role, or its starting role. */
export function callerPermissions(caller: Extract<Caller, { kind: 'session' }>): RolePerms {
  if (!caller.custom) return rolePermissions(caller.role)
  return {
    permissions: [...caller.custom.permissions],
    ticketAccess: caller.custom.ticketAccess,
    adminAccess: caller.custom.permissions.includes('admin:full'),
  }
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
  const s = caller.scopes
  const own =
    s === 'all' ? [...ALL_SCOPES]
    : s === 'none' ? []
    : 'only' in s ? [s.only]
    : ALL_SCOPES.filter(x => x !== s.allBut)
  if (caller.keyType !== 'personal') return own
  const role = rolePermissions(caller.ownerRole!)
  if (role.adminAccess) return own
  const ceiling = new Set<string>(['kb:read', 'ai:write', ...role.permissions])
  return own.filter(s => ceiling.has(s))
}

/**
 * The fixture ticket of the database test: raised by the member, assigned to
 * the technician. So ticket access all (and admin) sees it, team sees it as
 * the technician's, own sees it only as the member's own: the staff-only
 * actions are refused to the member with 403 on a ticket they can see.
 */
export const FIXTURE_TICKET = { raisedBy: 'member', assignedTo: 'technician' } as const

function seesFixtureTicket(caller: Caller, p: RolePerms): boolean {
  if (p.adminAccess || p.ticketAccess === 'all') return true
  if (caller.id === FIXTURE_TICKET.raisedBy) return true
  return p.ticketAccess === 'team' && caller.id === FIXTURE_TICKET.assignedTo
}

/** Key types whose write and delete calls need the action headers (lib/require-scope.ts). */
const ACTOR_HEADER_KEYS: readonly KeyType[] = ['vendor', 'mtp_pairing']

/** What `caller` gets from the handler at `route` (a path under app/api) with `rule`. */
export function expected(route: string, rule: Rule, caller: Caller): Outcome {
  const exception = rule.except?.(caller)
  if (exception) return exception
  if (rule.kind === 'public') return 'allow'
  if (caller.kind === 'anonymous') return 'deny'
  const mtpPath = route.startsWith('v1/mtp/')

  if (caller.kind === 'session') {
    // The emergency account: its session reads as nobody signed in
    // everywhere but its own routes.
    if (caller.recovery) return rule.kind === 'recovery' ? 'allow' : 'deny'
    if (rule.kind === 'recovery') return 'deny'
    const p = callerPermissions(caller)
    const got = sessionOutcome(rule, p, mtpPath, caller)
    if (got !== 'allow') return got === 'deny' && rule.deniedAs ? rule.deniedAs : got
    if (rule.also && !rule.also.every(x => permits(p, x))) return rule.deniedAs ?? 'deny'
    if (rule.triage && !canTriage(p)) return rule.deniedAs ?? 'deny'
    return 'allow'
  }

  // An API key: only requireScope takes one.
  if (rule.kind !== 'scope') return 'deny'
  if (caller.keyType === 'mtp_pairing' && !mtpPath) return 'deny'
  // The MTP endpoints take only a pairing key, and only after its handshake
  // (lib/key-type-paths.ts, lib/api-auth.ts), before scope and headers.
  if (mtpPath && caller.keyType !== 'mtp_pairing') return 'deny'
  if (caller.keyType === 'mtp_pairing' && caller.pairing !== 'paired') return 'deny'
  const write = rule.actor === true || (!rule.readOnly && /:(write|delete)$/.test(rule.scope))
  if (write && ACTOR_HEADER_KEYS.includes(caller.keyType) && !caller.actorHeaders) return 'headers'
  if (rule.sessions === 'staff' && caller.keyType === 'personal' && !isStaff(rolePermissions(caller.ownerRole!))) return 'deny'
  return permits({ permissions: keyPermissions(caller) }, rule.scope) ? 'allow' : 'deny'
}

/** The guard's answer to a session, before `also`, `triage` and `deniedAs`. */
function sessionOutcome(rule: Rule, p: RolePerms, mtpPath: boolean, caller: Caller): Outcome {
  switch (rule.kind) {
    case 'public':
    case 'self':
    case 'user':
      return 'allow'
    case 'staff':
      return isStaff(p) ? 'allow' : 'deny'
    case 'admin':
      return p.adminAccess ? 'allow' : 'deny'
    case 'owner':
      return caller.kind === 'session' && caller.role === 'owner' && !caller.custom ? 'allow' : 'deny'
    case 'recovery':
      return 'deny'
    case 'permission':
      return permits(p, rule.permission) ? 'allow' : 'deny'
    case 'triage':
      return canTriage(p) ? 'allow' : 'deny'
    case 'ticket':
      if (rule.staffFirst && !isStaff(p)) return 'deny'
      if (!seesFixtureTicket(caller, p)) return 'hidden'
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

// ---------------------------------------------------------------------------
// Probe callers
// ---------------------------------------------------------------------------

/**
 * The permissions some rule checks: as a role permission, an extra
 * permission, or a scope.
 */
export function checkedPermissions(): AegisPermission[] {
  const out = new Set<AegisPermission>()
  for (const { rule } of handlers()) {
    if (rule.kind === 'permission') out.add(rule.permission)
    if (rule.kind === 'scope') out.add(rule.scope)
    for (const p of rule.also ?? []) out.add(p)
  }
  return [...out].sort()
}

/** The scopes some requireScope rule checks. */
export function checkedScopes(): AegisPermission[] {
  return [...new Set(handlers().flatMap(({ rule }) => (rule.kind === 'scope' ? [rule.scope] : [])))].sort()
}

/**
 * Callers made to tell permissions apart, which the starting roles cannot:
 * for every permission a rule checks, a role holding only it (ticket access
 * own), so a handler checking the wrong permission, or none, fails; a team
 * role holding nothing (staff, no permission); a role seeing all tickets
 * without admin (may triage, is not an administrator). For every scope a
 * rule checks, a service key holding only it, one holding every scope but
 * it, and a vendor key holding only it.
 */
function probeCallers(): Caller[] {
  const roles: Caller[] = checkedPermissions().map(p => ({
    id: `role-only:${p}`,
    label: `Role with only ${p}`,
    kind: 'session' as const,
    role: `only ${p}`,
    custom: { permissions: [p], ticketAccess: 'own' as const },
    probe: true,
  }))
  roles.push(
    { id: 'role-team-nothing', label: 'Team role, no permission', kind: 'session', role: 'team, nothing', custom: { permissions: [], ticketAccess: 'team' }, probe: true },
    { id: 'role-all-tickets', label: 'Role seeing all tickets, not admin', kind: 'session', role: 'all tickets', custom: { permissions: [], ticketAccess: 'all' }, probe: true },
  )
  const keys: Caller[] = checkedScopes().flatMap(sc => [
    { id: `key-service-only:${sc}`, label: `Service key, only ${sc}`, kind: 'key' as const, keyType: 'service' as const, scopes: { only: sc }, actorHeaders: false, probe: true },
    { id: `key-service-all-but:${sc}`, label: `Service key, all but ${sc}`, kind: 'key' as const, keyType: 'service' as const, scopes: { allBut: sc }, actorHeaders: false, probe: true },
    { id: `key-vendor-only:${sc}`, label: `Vendor key, only ${sc}`, kind: 'key' as const, keyType: 'vendor' as const, scopes: { only: sc }, actorHeaders: true, probe: true },
  ])
  return [...roles, ...keys]
}

/** Every caller kind the database test uses: the documented ones, then the probes. */
export const CALLERS: readonly Caller[] = [...BASE_CALLERS, ...probeCallers()]
