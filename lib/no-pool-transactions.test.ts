/**
 * A transaction must run on one client from pool.connect(). BEGIN, COMMIT or
 * ROLLBACK through the shared query() helper can each land on a different
 * pooled connection, so the statements between them are not one transaction.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const DIRS = ['lib', 'app', 'scripts']
const POOL_TX = /(^|[^.\w])query\(\s*['"`](BEGIN|COMMIT|ROLLBACK)\b/

function files(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...files(p))
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('transactions', () => {
  it('never run BEGIN, COMMIT or ROLLBACK through the shared pool', () => {
    const found: string[] = []
    for (const d of DIRS) {
      for (const f of files(join(ROOT, d))) {
        readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
          if (POOL_TX.test(line)) found.push(`${relative(ROOT, f)}:${i + 1}`)
        })
      }
    }
    expect(found).toEqual([])
  }, 60_000)
})
