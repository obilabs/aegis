/**
 * Every field Better Auth's two-factor and passkey plugins write must land on
 * a column of core's table. A field with no mapping is written under its own
 * name, so it must be a column too. Without this, turning two-factor on fails
 * with "column does not exist" only when someone tries it.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { twoFactor } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { PASSKEY_SCHEMA, TWO_FACTOR_SCHEMA } from './auth-plugin-schema'

const coreSql = ['003_accounts.sql']
  .map(f => readFileSync(join(__dirname, '..', 'node_modules', '@obilabs', 'core', 'sql', 'core', f), 'utf8'))
  .join('\n')
  .replace(/\r\n/g, '\n')

function coreColumns(table: string): Set<string> {
  const m = coreSql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`))
  if (!m) throw new Error(`core table ${table} not found`)
  return new Set(
    m[1]
      .split('\n')
      .map(l => l.trim().split(/\s+/)[0])
      .filter(c => c && c !== 'CONSTRAINT'),
  )
}

type Mapping = { modelName: string; fields: Record<string, string> }
type PluginSchema = Record<string, { fields: Record<string, unknown> }>

function unmapped(pluginSchema: PluginSchema, model: string, mapping: Mapping): string[] {
  const columns = coreColumns(mapping.modelName)
  return Object.keys(pluginSchema[model].fields)
    .map(field => mapping.fields[field] ?? field)
    .filter(column => !columns.has(column))
}

describe('auth plugin fields have core columns', () => {
  it('two-factor', () => {
    const schema = twoFactor().schema as unknown as PluginSchema
    expect(unmapped(schema, 'twoFactor', TWO_FACTOR_SCHEMA.twoFactor)).toEqual([])
    expect(coreColumns('accounts').has(TWO_FACTOR_SCHEMA.user.fields.twoFactorEnabled)).toBe(true)
  })

  it('passkeys', () => {
    const schema = passkey().schema as unknown as PluginSchema
    expect(unmapped(schema, 'passkey', PASSKEY_SCHEMA.passkey)).toEqual([])
  })
})
