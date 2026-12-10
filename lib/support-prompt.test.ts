import { describe, expect, it } from 'vitest'
import { getStrictnessPrompt } from './support-prompt'

const sendsToTicket = (p: string) => /create a support ticket|tickets\/new/.test(p) && !p.includes('Do NOT')

describe('who is told to open a ticket when the KB has nothing', () => {
  it('end users are; staff are not, an outside provider working tickets included', () => {
    for (const mode of ['strict', 'balanced'] as const) {
      expect(sendsToTicket(getStrictnessPrompt(mode, { depth: 'end_user', crossOrg: false }))).toBe(true)
      expect(getStrictnessPrompt(mode, { depth: 'technician', crossOrg: false })).toContain('Do NOT')
      expect(getStrictnessPrompt(mode, { depth: 'technician', crossOrg: true })).toContain('Do NOT')
      expect(getStrictnessPrompt(mode, { depth: 'admin', crossOrg: true })).toContain('Do NOT')
    }
  })
})
