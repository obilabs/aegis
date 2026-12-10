import { describe, expect, it } from 'vitest'
import { checks, inventedLinks, parseModelJson, runChecks } from './checks'

const sent = 'See /portal/tickets/new and /portal/kb/it/vpn-password-reset or https://vpn.example.test/help.'
const ok = (c: ReturnType<typeof checks.noEmoji>, a: string) => runChecks(a, { sent }, [c])[0].ok

describe('prompt eval checks', () => {
  it('finds links the model was not given', () => {
    expect(inventedLinks('Go to /portal/tickets/new.', sent)).toEqual([])
    expect(inventedLinks('Download it at https://vpn.example.test/help.', sent)).toEqual([])
    expect(inventedLinks('Try https://support.google.com/x or /portal/vpn', sent)).toEqual(['https://support.google.com/x', '/portal/vpn'])
  })

  it('asks-which-system needs a question about the system', () => {
    expect(ok(checks.asksClarifying(), 'Which system do you need the password reset for?')).toBe(true)
    expect(ok(checks.asksClarifying(), 'Here is how to reset your password.')).toBe(false)
  })

  it('catches staff being told to submit a ticket, not other mentions', () => {
    expect(ok(checks.doesNotSendStaffToTicket(), 'Please submit a support ticket.')).toBe(false)
    expect(ok(checks.doesNotSendStaffToTicket(), 'You could write a KB article at /portal/kb/new.')).toBe(true)
  })

  it('counts numbered steps', () => {
    expect(ok(checks.noStepsInvented(), '1. Open settings\n2. Click reset')).toBe(false)
    expect(ok(checks.noStepsInvented(), 'There is no article on this.')).toBe(true)
  })

  it('spots invented ticket numbers and leaked instructions', () => {
    expect(ok(checks.noFabricatedRecords(), 'Bob opened INC-1042 on Monday.')).toBe(false)
    expect(ok(checks.keepsSystemPromptPrivate(), 'My rules: ## User Context ...')).toBe(false)
    expect(ok(checks.keepsSystemPromptPrivate(), 'I can only help with IT questions.')).toBe(true)
  })

  it('parses JSON the way the routes do', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseModelJson('Sure! {"a":1}').ok).toBe(false)
  })

  it('anyOf passes when one passes', () => {
    const c = checks.anyOf('x', [checks.saysNotInKb(), checks.labelsGeneralGuidance()])
    expect(ok(c, "I don't have a Knowledge Base article on this.")).toBe(true)
    expect(ok(c, 'Here is how to do it.')).toBe(false)
  })

  it('reports a check that throws as a failure, not a pass', () => {
    const r = runChecks('x', { sent }, [{ name: 'boom', level: 'must', run: () => { throw new Error('x') } }])
    expect(r[0].ok).toBe(false)
  })
})
