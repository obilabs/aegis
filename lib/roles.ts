/**
 * Roles: what a role is stored as, the roles every organization starts with,
 * and the permissions the roles screen offers. No database import, so client
 * components can use it.
 *
 * Permission names come from @obilabs/core (one list for role permissions and
 * API key scopes; `admin:full` grants everything). Aegis never defines a name
 * of its own: a new name is added to the core list first.
 *
 * Which tickets a role sees (its own, its team's or all) is not a permission.
 * It is a role setting, `ticket_access`.
 *
 * Stored today in `user_roles.permissions` (jsonb) as
 *   { "permissions": ["tickets:read", ...], "ticket_access": "own" | "team" | "all" }
 */
import { z } from 'zod'
import { AEGIS_PERMISSIONS, hasPermission as grants, isPermission, permissionList, type AegisPermission } from '@obilabs/core'

/** One Aegis permission name (a role permission or an API key scope). */
export const AegisPermissionSchema = z.enum(permissionList('aegis') as [AegisPermission, ...AegisPermission[]])

export type TicketAccess = 'own' | 'team' | 'all'
export const TICKET_ACCESS: readonly TicketAccess[] = ['own', 'team', 'all']

export interface RolePermissions {
  permissions: AegisPermission[]
  ticket_access: TicketAccess
}

/** A role's permissions as the role routes accept them. */
export const RolePermissionsSchema = z.object({
  permissions: z.array(AegisPermissionSchema).default([]),
  ticket_access: z.enum(['own', 'team', 'all']).default('own'),
}).strict()

/** Read a stored role (jsonb) safely: unknown names are dropped. */
export function parseRolePermissions(raw: unknown): RolePermissions {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const names = Array.isArray(p.permissions) ? p.permissions : []
  return {
    permissions: names.filter((n): n is AegisPermission => isPermission('aegis', n)),
    ticket_access: TICKET_ACCESS.includes(p.ticket_access as TicketAccess)
      ? (p.ticket_access as TicketAccess)
      : 'own',
  }
}

/** A signed-in user's permissions, resolved from their role. */
export interface UserPermissions {
  permissions: AegisPermission[]
  ticketAccess: TicketAccess
  /** The role holds `admin:full`. */
  adminAccess: boolean
}

/** The caller's permissions from a stored role (pure). */
export function permissionsFromRole(raw: unknown): UserPermissions {
  const role = parseRolePermissions(raw)
  return {
    permissions: role.permissions,
    ticketAccess: role.ticket_access,
    adminAccess: role.permissions.includes('admin:full'),
  }
}

/** Does this permission set grant the permission? (`admin:full` grants all.) */
export function permits(perms: Pick<UserPermissions, 'permissions'>, permission: AegisPermission): boolean {
  return grants(perms.permissions, permission)
}

/**
 * SQL: is this user_roles row an administrator role? `alias` is the user_roles
 * alias in the query. The one place the stored shape is read in SQL.
 */
export const roleIsAdminSql = (alias: string) => `((${alias}.permissions -> 'permissions') ? 'admin:full')`

/**
 * Triage: see the whole ticket pool, classify and reassign tickets, close in
 * bulk, and act as IT on requests. Administrators and roles that see all
 * tickets; a role limited to its team or its own tickets never triages, even
 * with tickets:write. The one definition (lib/triage.test.ts).
 */
export function canTriage(perms: Pick<UserPermissions, 'adminAccess' | 'ticketAccess'>): boolean {
  return perms.adminAccess || perms.ticketAccess === 'all'
}

/** SQL twin of canTriage for a user_roles row. */
export const roleCanTriageSql = (alias: string) =>
  `(${roleIsAdminSql(alias)} OR (${alias}.permissions ->> 'ticket_access') = 'all')`

/** SQL: does this user_roles row grant the permission? (`admin:full` grants all.) */
export const roleGrantsSql = (alias: string, permission: AegisPermission) =>
  `((${alias}.permissions -> 'permissions') ?| array['admin:full', '${permission}'])`

/**
 * The permissions Aegis checks today, in the order the roles screen lists them.
 * A name here must be checked somewhere (lib/permission-names.test.ts), so the
 * screen never offers a permission that does nothing. `admin:full` is the
 * separate Administrator switch.
 */
export const GRANTABLE_PERMISSIONS = [
  'tickets:write',
  'tickets:delete',
  'kb:write',
  'kb:delete',
  'people:write',
  'people:delete',
  'accounts:read',
  'accounts:write',
  'groups:write',
  'groups:delete',
  'departments:write',
  'departments:delete',
  'credentials:read',
  'credentials:write',
  'credentials:delete',
  'licenses:read',
  'documents:write',
  'reports:read',
  'audit:read',
  'settings:read',
  'settings:write',
] as const satisfies readonly AegisPermission[]

export const PERMISSION_OPTIONS = GRANTABLE_PERMISSIONS.map(name => ({
  name,
  description: AEGIS_PERMISSIONS[name],
}))

export interface RoleDefinition extends RolePermissions {
  name: string
  description: string
  /** Built-in roles are core's five; they cannot be renamed or deleted. */
  is_built_in: boolean
}

/**
 * The roles an organization starts with: core's five built-in roles (owner,
 * admin, technician, reader, member) and HR, an ordinary role an admin may
 * change or delete. Setup (app/api/setup/complete) is the only place that
 * creates them. The person who runs setup is the owner.
 */
export const STARTING_ROLES: readonly RoleDefinition[] = [
  {
    name: 'owner',
    description: 'The person who set up Aegis. Full access.',
    is_built_in: true,
    permissions: ['admin:full'],
    ticket_access: 'all',
  },
  {
    name: 'admin',
    description: 'Full access to Aegis.',
    is_built_in: true,
    permissions: ['admin:full'],
    ticket_access: 'all',
  },
  {
    name: 'technician',
    description: 'Does the day-to-day work: tickets, knowledge base, assets and the credential vault.',
    is_built_in: true,
    permissions: [
      'tickets:read', 'tickets:write', 'tickets:delete',
      'kb:read', 'kb:write', 'kb:delete',
      'assets:read', 'assets:write', 'assets:delete',
      'people:read', 'people:write',
      'companies:read',
      'groups:read',
      'ai:write',
      'credentials:read', 'credentials:write', 'credentials:delete',
    ],
    ticket_access: 'team',
  },
  {
    name: 'reader',
    description: 'Reads, changes nothing.',
    is_built_in: true,
    permissions: [
      'organization:read', 'people:read', 'accounts:read', 'companies:read', 'departments:read',
      'job_titles:read', 'employment_types:read', 'cost_centers:read', 'locations:read',
      'groups:read', 'roles:read', 'tickets:read', 'kb:read', 'assets:read',
      'services:read', 'licenses:read', 'documents:read', 'requests:read', 'reports:read',
    ],
    ticket_access: 'own',
  },
  {
    name: 'member',
    description: 'A person using Aegis for themselves: their own tickets and requests, the knowledge base and the AI assistant.',
    is_built_in: true,
    permissions: ['kb:read', 'ai:write'],
    ticket_access: 'own',
  },
  {
    name: 'HR',
    description: "Human resources: their own tickets. Grant \"View licenses and everyone's license costs\" to see license costs for everyone.",
    is_built_in: false,
    permissions: [],
    ticket_access: 'own',
  },
]

/** The role the person who runs setup gets. */
export const SETUP_OWNER_ROLE = 'owner'
