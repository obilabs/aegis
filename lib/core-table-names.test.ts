/**
 * Aegis's people and accounts live on @obilabs/core's tables (people,
 * accounts, roles, account_roles, auth_*). The tables they replaced are gone
 * from the schema, so SQL naming one fails only when that query runs. This
 * finds it before then: no SQL in the repo may read or write them.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..')
const DIRS = ['app', 'lib', 'mcp', 'components', 'scripts', 'database']
const FILES = ['instrumentation.ts', 'middleware.ts', 'docker-entrypoint.sh']
const SELF = 'lib/core-table-names.test.ts'

// Better Auth's default table names and Aegis's tables from before the move
// (audit_log → core audit_logs; organization_feature_flags and (vocabulary-allow)
// feature_registry → core feature_flags plus the registry in code). (vocabulary-allow)
const RETIRED = /\b(FROM|JOIN|INTO|UPDATE|TABLE|REFERENCES)\s+(public\.)?(users|contacts|"user"|"session"|"account"|"verification"|user_roles|audit_log|organization_feature_flags|feature_registry)(?![\w"])/ // vocabulary-allow: the retired name, quoted to refuse it

function walk(dir: string): string[] {
  let out: string[] = []
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return out }
  for (const name of names) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out = out.concat(walk(p))
    else if (/\.(ts|tsx|mjs|js|sql|sh)$/.test(name)) out.push(p)
  }
  return out
}

describe('core table names', () => {
  it('the pattern catches the old names and leaves the new ones alone', () => {
    expect(RETIRED.test('SELECT id FROM users WHERE')).toBe(true)
    expect(RETIRED.test('LEFT JOIN "user" u ON')).toBe(true)
    expect(RETIRED.test('INSERT INTO user_roles (')).toBe(true) // vocabulary-allow: the retired name, quoted to refuse it
    expect(RETIRED.test('SELECT id FROM accounts WHERE')).toBe(false)
    expect(RETIRED.test('JOIN people p ON')).toBe(false)
    expect(RETIRED.test('INSERT INTO audit_log (')).toBe(true) // vocabulary-allow: the retired name, quoted to refuse it
    expect(RETIRED.test('INSERT INTO audit_logs (')).toBe(false)
    expect(RETIRED.test('SELECT enabled FROM organization_feature_flags')).toBe(true) // vocabulary-allow: the retired name, quoted to refuse it
    expect(RETIRED.test('SELECT is_enabled FROM feature_flags')).toBe(false)
  })

  it('no SQL in the repo names a retired table', () => {
    const files = [...DIRS.flatMap(d => walk(join(ROOT, d))), ...FILES.map(f => join(ROOT, f))]
    const hits: string[] = []
    for (const f of files) {
      const rel = relative(ROOT, f).replace(/\\/g, '/')
      if (rel === SELF || rel === 'lib/route-guards.test.ts' || rel.endsWith('/role.test.ts')) continue
      let text = ''
      try { text = readFileSync(f, 'utf8') } catch { continue }
      text.split('\n').forEach((line, i) => { if (RETIRED.test(line)) hits.push(`${rel}:${i + 1}`) })
    }
    expect(hits).toEqual([])
  })
})
