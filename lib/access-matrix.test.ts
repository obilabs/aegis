/**
 * lib/access-matrix.ts is complete and names the guards the handlers call.
 *
 *   - Every exported method of every route file under app/api/v1 has an
 *     entry, and every entry has a handler: a new route without a declared
 *     access rule fails here.
 *   - Each entry's rule matches the guard the handler calls (in its body or in
 *     a helper of the same file it calls): an entry that says "admin" for a
 *     handler calling requireStaff fails.
 *   - The handlers with no guard (ALLOWED, lib/route-access-allowed.ts) are the
 *     public and own-rows entries.
 *   - docs/access-matrix.md is what scripts/access-matrix.ts writes.
 *
 * What each caller then gets is checked against the running handlers by
 * app/api/v1/access-matrix.db.test.ts.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CALLERS, METHODS, ROUTES, expected, handlers, type Rule } from './access-matrix'
import { renderAccessMatrix } from './access-matrix-doc'
import { ALLOWED } from './route-access-allowed'

const ROOT = join(__dirname, '..')
const API = join(ROOT, 'app', 'api')

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) routeFiles(full, out)
    else if (name === 'route.ts') out.push(full)
  }
  return out
}

const METHOD_RE = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE)\s*\(/g
const FUNCTION_RE = /(?:async\s+)?function\s+(\w+)\s*\(/g

/**
 * The source without comments, so a guard named in a comment does not count.
 * A line comment is `//` at a line start or after whitespace (not `https://`).
 */
export function withoutComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** Each exported handler with its body plus the bodies of same-file helpers it calls. */
export function handlerSources(raw: string): Map<string, string> {
  const src = withoutComments(raw)
  const starts = [...src.matchAll(FUNCTION_RE)].map(m => ({ name: m[1], at: m.index ?? 0 }))
  const bodyOf = new Map<string, string>()
  starts.forEach((s, i) => bodyOf.set(s.name, src.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : src.length)))
  const out = new Map<string, string>()
  for (const m of src.matchAll(METHOD_RE)) {
    const seen = new Set<string>([m[1]])
    let text = bodyOf.get(m[1]) ?? ''
    for (let depth = 0; depth < 3; depth++) {
      for (const [name, body] of bodyOf) {
        if (seen.has(name) || METHODS.includes(name as never)) continue
        if (new RegExp(`\\b${name}\\(`).test(text)) {
          seen.add(name)
          text += '\n' + body
        }
      }
    }
    out.set(m[1], text)
  }
  return out
}

const quoted = (p: string) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Why `src` (a handler and its helpers) does not call the guard `rule` names, or null. */
export function guardMismatch(rule: Rule, src: string, inAllowed: boolean): string | null {
  const has = (re: RegExp) => re.test(src)
  switch (rule.kind) {
    case 'public':
      return inAllowed || rule.note ? null : 'a public handler that calls a guard needs a note'
    case 'self':
      return inAllowed ? null : 'own-rows entries are the handlers in ALLOWED'
    case 'user':
      return has(/\b(requireUser|getAuthContext|validateApiRequest|getUserPermissions)\(|auth\.api\.getSession\(/)
        ? null : 'calls no sign-in check'
    case 'staff':
      return has(/\b(requireStaff|isStaffRequest)\(|ticketAccess\s*===\s*'own'/) ? null : 'calls no staff guard'
    case 'admin':
      return has(/\b(requireAdmin|isAdminRequest|isAdmin)\(/) ? null : 'calls no admin guard'
    case 'owner':
      return has(/\brequireOwner\(/) ? null : 'calls no owner guard'
    case 'recovery':
      return has(/\brequireRecoverySession\(/) ? null : 'calls no emergency account guard'
    case 'permission':
      return has(new RegExp(`\\b(requirePermission|hasPermission)\\([^)]*'${quoted(rule.permission)}'`))
        ? null : `does not check ${rule.permission}`
    case 'triage':
      return has(/\bhasTriage\(|triage:\s*true/) ? null : 'calls no triage check'
    case 'ticket':
      if (!has(/\b(requireTicketAccess|findAccessibleTicket|getTicketAccessFilter)\(/)) return 'calls no ticket access check'
      if (rule.staffOnly && !has(/staffOnly:\s*true|decideTicketEdit\(/)) return 'calls no staff-only ticket check'
      return null
    case 'scope': {
      // ticketCaller and the AI routes' authenticateAiCaller (ai:write) take a
      // session without the scope and check a key's scope with checkScope.
      const fn = rule.sessions === 'any' ? '(?:ticketCaller|checkScope)' : '(?:requireScope|checkScope)'
      const aiCaller = rule.scope === 'ai:write' && rule.sessions === 'any' && has(/\bauthenticateAiCaller\(/)
      if (!aiCaller && !has(new RegExp(`\\b${fn}\\([^)]*'${quoted(rule.scope)}'`))) return `does not check the scope ${rule.scope}`
      if (!!rule.readOnly !== has(/readOnly:\s*true/)) return rule.readOnly ? 'does not mark the read as read-only' : 'marks a write as read-only'
      if (rule.actor && !has(/requireActorAssertion:\s*true/)) return 'does not ask for the action headers'
      if (rule.sessions === 'staff' && !has(/\brequireStaff\(/)) return 'does not ask staff of a session'
      return null
    }
    case 'setup':
      return has(/\brequireSetupToken\(/) ? null : 'calls no setup token check'
  }
}

const onDisk = new Map<string, string>()
for (const file of routeFiles(join(API, 'v1'))) {
  const route = relative(API, file).split(sep).slice(0, -1).join('/')
  for (const [method, src] of handlerSources(readFileSync(file, 'utf8'))) onDisk.set(`${route} ${method}`, src)
}

describe('the access matrix (lib/access-matrix.ts)', () => {
  const declared = handlers()

  it('finds the v1 handlers', () => {
    expect(onDisk.size).toBeGreaterThan(300)
  })

  it('has an entry for every v1 handler', () => {
    const keys = new Set(declared.map(h => h.key))
    expect([...onDisk.keys()].filter(k => !keys.has(k)), 'declare who may call it in lib/access-matrix.ts').toEqual([])
  })

  it('has no entry without a handler', () => {
    expect(declared.map(h => h.key).filter(k => !onDisk.has(k))).toEqual([])
  })

  it('names the guard each handler calls', () => {
    const wrong = declared.flatMap(h => {
      const why = guardMismatch(h.rule, onDisk.get(h.key) ?? '', h.key in ALLOWED)
      return why ? [`${h.key}: ${h.rule.kind} — ${why}`] : []
    })
    expect(wrong).toEqual([])
  })

  it('declares every handler without a guard (ALLOWED) as public or own rows', () => {
    const v1 = Object.keys(ALLOWED).filter(k => k.startsWith('v1/'))
    const byKey = new Map(declared.map(h => [h.key, h.rule.kind]))
    expect(v1.filter(k => !['public', 'self'].includes(byKey.get(k) ?? ''))).toEqual([])
  })

  it('gives every caller an outcome for every handler', () => {
    for (const h of declared) for (const c of CALLERS) expect(expected(h.route, h.rule, c)).toBeTruthy()
    expect(Object.keys(ROUTES).length).toBeGreaterThan(200)
  })

  it('flags a rule that names the wrong guard (control)', () => {
    const src = 'export async function GET(request) {\n  const g = await requireStaff(request)\n}'
    expect(guardMismatch({ kind: 'staff' }, src, false)).toBeNull()
    expect(guardMismatch({ kind: 'admin' }, src, false)).not.toBeNull()
    expect(guardMismatch({ kind: 'permission', permission: 'kb:write' }, src, false)).not.toBeNull()
    expect(guardMismatch({ kind: 'self' }, src, false)).not.toBeNull()
    // A guard named only in a comment does not count.
    const commented = "export async function POST(request) {\n  await requirePermission(request, 'kb:write') // was 'credentials:read'\n  // requirePermission(request, 'credentials:read')\n}"
    expect(guardMismatch({ kind: 'permission', permission: 'credentials:read' }, handlerSources(commented).get('POST')!, false)).not.toBeNull()
    const helper = [
      'async function gate(request) { return requirePermission(request, \'kb:write\') }',
      'export async function POST(request) { const g = await gate(request) }',
    ].join('\n')
    expect(guardMismatch({ kind: 'permission', permission: 'kb:write' }, handlerSources(helper).get('POST')!, false)).toBeNull()
  })

  it('docs/access-matrix.md is up to date (pnpm docs:access-matrix)', () => {
    const committed = readFileSync(join(ROOT, 'docs', 'access-matrix.md'), 'utf8').replace(/\r\n/g, '\n')
    expect(committed === renderAccessMatrix(), 'run pnpm docs:access-matrix and commit docs/access-matrix.md').toBe(true)
  })
})
