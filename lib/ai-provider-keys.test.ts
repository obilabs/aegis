import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { randomBytes } from 'node:crypto'

let keys: typeof import('./ai-provider-keys')

beforeAll(async () => {
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  keys = await import('./ai-provider-keys')
})

describe('AI provider keys at rest', () => {
  it('seals a key so the stored value does not contain it, and opens it again', () => {
    const plain = 'sk-test-1234567890abcdef'
    const stored = keys.sealApiKey(plain)!
    expect(stored.startsWith('enc:v1:')).toBe(true)
    expect(stored).not.toContain(plain)
    expect(keys.openApiKey(stored)).toBe(plain)
  })

  it('stores nothing for a blank key', () => {
    expect(keys.sealApiKey('')).toBeNull()
    expect(keys.sealApiKey('   ')).toBeNull()
    expect(keys.sealApiKey(null)).toBeNull()
    expect(keys.openApiKey(null)).toBeNull()
  })

  it('seals the same key differently each time', () => {
    expect(keys.sealApiKey('same')).not.toBe(keys.sealApiKey('same'))
  })

  it('still reads a key saved before sealing, until startup converts it', () => {
    expect(keys.isSealed('legacy-plain-key')).toBe(false)
    expect(keys.openApiKey('legacy-plain-key')).toBe('legacy-plain-key')
  })

  it('refuses a sealed value that was tampered with', () => {
    const stored = keys.sealApiKey('sk-abc')!
    const body = Buffer.from(stored.slice(7), 'base64')
    body[body.length - 1] ^= 1
    expect(() => keys.openApiKey('enc:v1:' + body.toString('base64'))).toThrow()
  })
})

describe('every use of the stored key goes through lib/ai-provider-keys.ts', () => {
  const ROOT = join(__dirname, '..')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(full)
    }
  }
  walk(join(ROOT, 'app'))
  walk(join(ROOT, 'lib'))

  it('reads the column only inside openApiKey()', () => {
    const bad: string[] = []
    for (const f of files) {
      const rel = relative(ROOT, f).split(sep).join('/')
      if (rel === 'lib/ai-provider-keys.ts') continue
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        // `body.` is the incoming request being cleaned, not the stored column.
        const reads = [...line.matchAll(/(\w+)\.api_key_encrypted\b/g)].filter((m) => m[1] !== 'body')
        if (reads.length && !/openApiKey\([^)]*\.api_key_encrypted/.test(line)) bad.push(`${rel}:${i + 1}`)
      })
    }
    expect(bad, 'wrap the value in openApiKey()').toEqual([])
  })

  it('writes the column only with a sealed value', () => {
    const bad: string[] = []
    for (const f of files) {
      const rel = relative(ROOT, f).split(sep).join('/')
      if (rel === 'lib/ai-provider-keys.ts') continue
      const src = readFileSync(f, 'utf8')
      const writes = /(INSERT INTO ai_providers[\s\S]{0,400}?api_key_encrypted)|(api_key_encrypted\s*=\s*(?!sealApiKey))/.test(src)
      if (writes && !src.includes('sealApiKey(')) bad.push(rel)
    }
    expect(bad, 'store keys with sealApiKey()').toEqual([])
  })
})
