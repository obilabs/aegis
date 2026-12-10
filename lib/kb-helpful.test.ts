import { describe, expect, it } from 'vitest'
import { helpfulText } from './kb-helpful'

describe('helpfulText', () => {
  it('says so when nobody has voted', () => {
    expect(helpfulText(0, 0)).toBe('No votes yet')
    expect(helpfulText(undefined, null)).toBe('No votes yet')
  })
  it('gives the percentage and the number of votes', () => {
    expect(helpfulText(3, 1)).toBe('75% of 4 votes')
    expect(helpfulText(1, 0)).toBe('100% of 1 vote')
    expect(helpfulText(1, 2)).toBe('33% of 3 votes')
  })
  it('never prints a bare percent sign', () => {
    for (const [y, n] of [[0, 0], [0, 5], [NaN, 2], [-1, -1]] as const) {
      expect(helpfulText(y, n)).not.toMatch(/^%|^\s*%/)
    }
  })
})
