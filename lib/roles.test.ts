/**
 * Roles and permission names come from @obilabs/core.
 *
 * - Every permission Aegis checks, grants or stores is an Aegis permission
 *   name in core (a static scan of the checks in app/, lib/, mcp/ and
 *   components/).
 * - The starting roles are core's built-in roles, plus HR as an ordinary role.
 * - Roles are seeded in one place: setup (app/api/v1/setup/complete).
 * - "Sees own, team or all tickets" is a role setting, never a permission.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILT_IN_ROLES, isPermission } from '@obilabs/core'
import {
  AegisPermissionSchema,
  GRANTABLE_PERMISSIONS,
  RolePermissionsSchema,
  SETUP_OWNER_ROLE,
  STARTING_ROLES,
  parseRolePermissions,
  permissionsFromRole,
} from './roles'

const ROOT = join(__dirname, '..')

function files(dir: string, test: RegExp): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules' && name !== '.next') out.push(...files(p, test))
    } else if (test.test(name)) {
      out.push(p)
    }
  }
  return out
}

const SOURCE = ['app', 'lib', 'mcp', 'components']
  .flatMap(d => files(join(ROOT, d), /\.(ts|tsx)$/))
  .filter(f => !/\.test\.tsx?$/.test(f))

/** Permission names in the places a permission is checked or required. */
function checkedPermissions(): Array<{ file: string; name: string }> {
  const found: Array<{ file: string; name: string }> = []
  // The permission is the second argument of each of these.
  const call = /(?<!function )\b(?:requirePermission|hasPermission|permits|requireScope|roleGrantsSql|requestAllows)\s*\(\s*[^,()]+,\s*'([^']+)'/g
  // `{ permission: 'thing:verb' }` (page and route requirements). A folder's
  // `permission: 'read'` is a different setting, so only thing:verb values.
  const prop = /\bpermission\s*:\s*'([^':]+:[^']+)'/g
  for (const file of SOURCE) {
    const src = readFileSync(file, 'utf8')
    const rel = relative(ROOT, file).replace(/\\/g, '/')
    for (const re of [call, prop]) {
      for (const m of src.matchAll(re)) found.push({ file: rel, name: m[1] })
    }
  }
  return found
}

describe('permission names', () => {
  const found = checkedPermissions()

  it('the scan finds the checks (guards against a scan that matches nothing)', () => {
    expect(found.length).toBeGreaterThan(60)
  })

  it('every permission Aegis checks is an Aegis permission in @obilabs/core', () => {
    expect(found.filter(f => !isPermission('aegis', f.name))).toEqual([])
  })

  it('every permission a role can be given is checked somewhere', () => {
    const checked = new Set(found.map(f => f.name))
    expect(GRANTABLE_PERMISSIONS.filter(p => !checked.has(p))).toEqual([])
  })

  it('an API key scope must be a core name: users:read is refused, people:read accepted', () => { // vocabulary-allow: the retired name, quoted to refuse it
    expect(AegisPermissionSchema.safeParse('users:read').success).toBe(false) // vocabulary-allow: the retired name, quoted to refuse it
    expect(AegisPermissionSchema.safeParse('people:read').success).toBe(true)
  })

  it('ticket visibility is not a permission name', () => {
    for (const name of ['tickets:own', 'tickets:team', 'tickets:all', 'ticket_access']) {
      expect(isPermission('aegis', name)).toBe(false)
    }
  })
})

describe('stored role permissions', () => {
  it('accept only core names plus the ticket access setting', () => {
    expect(RolePermissionsSchema.safeParse({ permissions: ['tickets:write'], ticket_access: 'team' }).success).toBe(true)
    expect(RolePermissionsSchema.safeParse({ permissions: ['triage'], ticket_access: 'team' }).success).toBe(false)
    expect(RolePermissionsSchema.safeParse({ capabilities: ['triage'], ticket_access: 'team' }).success).toBe(false)
  })

  it('reading a stored role keeps core names only, and defaults to own tickets', () => {
    expect(parseRolePermissions({ permissions: ['kb:read', 'settings'], ticket_access: 'nope' }))
      .toEqual({ permissions: ['kb:read'], ticket_access: 'own' })
    expect(parseRolePermissions(null)).toEqual({ permissions: [], ticket_access: 'own' })
  })

  it('a role is an administrator exactly when it holds admin:full', () => {
    expect(permissionsFromRole({ permissions: ['admin:full'], ticket_access: 'all' }).adminAccess).toBe(true)
    expect(permissionsFromRole({ permissions: ['settings:write'], ticket_access: 'all' }).adminAccess).toBe(false)
  })
})

describe('starting roles', () => {
  it('are core\'s built-in roles, plus HR as an ordinary editable role', () => {
    // Core's recovery role is no starting role: it holds no permission and
    // is given only on Settings > Emergency access (lib/recovery.ts).
    const builtIn = STARTING_ROLES.filter(r => r.is_built_in).map(r => r.name)
    expect([...builtIn].sort()).toEqual(BUILT_IN_ROLES.filter(r => r !== 'recovery').sort())
    expect(STARTING_ROLES.some(r => r.name === 'recovery')).toBe(false)
    const others = STARTING_ROLES.filter(r => !r.is_built_in).map(r => r.name)
    expect(others).toEqual(['HR'])
  })

  it('grant only Aegis permission names', () => {
    const bad = STARTING_ROLES.flatMap(r => r.permissions.filter(p => !isPermission('aegis', p)).map(p => `${r.name}: ${p}`))
    expect(bad).toEqual([])
  })

  it('make the person who ran setup the owner, an administrator', () => {
    expect(SETUP_OWNER_ROLE).toBe('owner')
    const owner = STARTING_ROLES.find(r => r.name === SETUP_OWNER_ROLE)!
    expect(owner.permissions).toContain('admin:full')
  })

  it('are seeded in one place: setup', () => {
    const repoFiles = [
      ...SOURCE,
      ...files(join(ROOT, 'scripts'), /\.(sql|mjs|ts|sh)$/),
      ...files(join(ROOT, 'database', 'migrations'), /\.sql$/),
    ]
    const seeding = repoFiles
      .filter(f => /INSERT INTO (public\.)?roles\b/i.test(readFileSync(f, 'utf8')))
      .map(f => relative(ROOT, f).replace(/\\/g, '/'))
      .sort()
    // lib/role-store.ts creates the starting roles (setup calls it); the
    // roles route creates an admin's own roles.
    expect(seeding).toEqual(['app/api/v1/roles/route.ts', 'lib/role-store.ts'])
    // Setup creates them through lib/setup-complete.ts (claimSetup).
    expect(readFileSync(join(ROOT, 'app/api/v1/setup/complete/route.ts'), 'utf8')).toMatch(/claimSetup\(/)
    expect(readFileSync(join(ROOT, 'lib/setup-complete.ts'), 'utf8')).toMatch(/createStartingRoles\(/)
  })
})
