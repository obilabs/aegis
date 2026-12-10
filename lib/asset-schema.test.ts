import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ASSET_OWNERSHIPS, createAssetSchema, ownershipProblem, updateAssetSchema } from './asset-schema'

const CO = '11111111-1111-4111-8111-111111111111'

describe('asset ownership', () => {
  it('matches the CHECK in migration 109', () => {
    const sql = readFileSync(join(__dirname, '..', 'database', 'migrations', '109_people_roles_and_asset_ownership.sql'), 'utf8')
    const check = sql.match(/assets_ownership_check\s+CHECK \(ownership IN \(([^)]*)\)\)/)
    expect(check).not.toBeNull()
    expect([...check![1].matchAll(/'([a-z_]+)'/g)].map(m => m[1])).toEqual([...ASSET_OWNERSHIPS])
  })

  it('defaults a new asset to owned and refuses an unknown ownership', () => {
    expect(createAssetSchema.parse({ name: 'copier' }).ownership).toBe('owned')
    expect(updateAssetSchema.safeParse({ ownership: 'borrowed' }).success).toBe(false)
    expect(updateAssetSchema.parse({ owned_by_company_id: '', ownership_ends_on: '' }))
      .toEqual({ owned_by_company_id: null, ownership_ends_on: null })
  })

  it('names the owning company exactly when the organization does not own it', () => {
    expect(ownershipProblem({ ownership: 'owned' })).toBeNull()
    expect(ownershipProblem({})).toBeNull()
    expect(ownershipProblem({ ownership: 'leased', owned_by_company_id: CO, ownership_ends_on: '2028-06-30' })).toBeNull()
    expect(ownershipProblem({ ownership: 'vendor_owned', owned_by_company_id: CO })).toBeNull()
    expect(ownershipProblem({ ownership: 'rented' })).toMatch(/Choose the company/)
    expect(ownershipProblem({ ownership: 'owned', owned_by_company_id: CO })).toMatch(/no owning company/)
    expect(ownershipProblem({ ownership: 'owned', ownership_ends_on: '2028-01-01' })).toMatch(/end date/)
  })
})
