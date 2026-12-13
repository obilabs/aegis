/**
 * The rule fields the screens offer (lib/group-fields.ts) are the ones the
 * database evaluates (aegis_group_rule_fields / aegis_asset_group_rule_fields
 * in init.sql). Fails if one list changes without the other.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSET_RULE_FIELDS, PEOPLE_RULE_FIELDS, ruleProblem } from './group-fields'

const init = readFileSync(join(__dirname, '..', 'database', 'init.sql'), 'utf8')

function sqlFields(fn: string): string[] {
  const m = new RegExp(`FUNCTION public\\.${fn}\\(\\)[\\s\\S]*?SELECT ARRAY\\[([\\s\\S]*?)\\]`).exec(init)
  if (!m) throw new Error(`${fn} not found in init.sql`)
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map(x => x[1])
}

describe('group rule fields', () => {
  it('people fields match aegis_group_rule_fields()', () => {
    expect(PEOPLE_RULE_FIELDS.map(f => f.value)).toEqual(sqlFields('aegis_group_rule_fields'))
  })

  it('asset fields match aegis_asset_group_rule_fields()', () => {
    expect(ASSET_RULE_FIELDS.map(f => f.value)).toEqual(sqlFields('aegis_asset_group_rule_fields'))
  })

  it('refuses unknown fields and operators, and "is under" off the trees', () => {
    expect(ruleProblem('people', 'department_id', 'equals')).toBeNull()
    expect(ruleProblem('people', 'erased_by', 'equals')).not.toBeNull()
    expect(ruleProblem('people', 'email', 'matches')).not.toBeNull()
    expect(ruleProblem('people', 'email', 'is_under')).not.toBeNull()
    expect(ruleProblem('asset', 'location_id', 'is_under')).toBeNull()
  })
})
