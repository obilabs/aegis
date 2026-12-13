import { describe, expect, it } from 'vitest'
import { FEATURE_MATURITIES } from '@obilabs/core'
import { FEATURES, needsAcknowledgement } from './features'

// Feature maturity is @obilabs/core's: stable, preview or experimental. A
// feature that is not built is not in the list at all (no "coming soon").
describe('feature maturity', () => {
  it('every feature has a core maturity', () => {
    const bad = Object.values(FEATURES).filter(f => !(FEATURE_MATURITIES as readonly string[]).includes(f.maturity))
    expect(bad.map(f => f.key)).toEqual([])
  })

  it('every feature key matches its entry', () => {
    expect(Object.entries(FEATURES).filter(([k, f]) => k !== f.key).map(([k]) => k)).toEqual([])
  })

  it('only stable features turn on without an acknowledgement', () => {
    expect(needsAcknowledgement('stable')).toBe(false)
    expect(needsAcknowledgement('preview')).toBe(true)
    expect(needsAcknowledgement('experimental')).toBe(true)
  })
})
