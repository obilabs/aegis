import { describe, expect, it } from 'vitest'
import { countDelta, voteRefusal } from './kb-votes'

describe('KB helpful votes', () => {
  it('refuses the author and nobody else', () => {
    expect(voteRefusal('u1', 'u1')).toMatch(/You wrote this article/)
    expect(voteRefusal('u1', 'u2')).toBeNull()
    expect(voteRefusal(null, 'u2')).toBeNull()
  })

  it('counts a first vote once', () => {
    expect(countDelta(null, true)).toEqual({ helpful: 1, notHelpful: 0 })
    expect(countDelta(null, false)).toEqual({ helpful: 0, notHelpful: 1 })
  })

  it('moves a changed vote instead of adding a second one', () => {
    expect(countDelta(true, false)).toEqual({ helpful: -1, notHelpful: 1 })
    expect(countDelta(false, true)).toEqual({ helpful: 1, notHelpful: -1 })
  })

  it('changes nothing when the same vote is cast again', () => {
    expect(countDelta(true, true)).toEqual({ helpful: 0, notHelpful: 0 })
    expect(countDelta(false, false)).toEqual({ helpful: 0, notHelpful: 0 })
  })
})
