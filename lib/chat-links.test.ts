import { describe, expect, it } from 'vitest'
import { splitAnswer } from './chat-links'

const links = (a: string, cited: string[] = []) =>
  splitAnswer(a, cited).filter((p) => p.kind === 'link').map((p) => (p.kind === 'link' ? p.href : ''))

describe('chat answer links', () => {
  it('links known paths, with the browser supplying the domain', () => {
    expect(links('Create one at /portal/tickets/new.')).toEqual(['/portal/tickets/new'])
    expect(links('See [your tickets](/portal/tickets) or /portal/kb')).toEqual(['/portal/tickets', '/portal/kb'])
    expect(links('Ticket /portal/tickets/1042 is open')).toEqual(['/portal/tickets/1042'])
  })

  it('links a cited article and nothing invented', () => {
    const cited = ['/portal/kb/it-help/vpn-password-reset']
    expect(links('Read /portal/kb/it-help/vpn-password-reset', cited)).toEqual(cited)
    expect(links('Read /portal/kb/it-help/made-up-article', cited)).toEqual([])
    expect(links('Go to /portal/admin/secret-page')).toEqual([])
  })

  it('never links a full web address, even around a real path', () => {
    expect(links('Visit https://portal/tickets/new')).toEqual([])
    expect(links('Visit https://support.example.com/portal/tickets/new')).toEqual([])
    expect(links('[here](https://evil.example/portal/tickets/new)')).toEqual([])
  })

  it('keeps the text intact', () => {
    const a = 'Hi.\nUse /portal/tickets/new, then wait.'
    expect(splitAnswer(a).map((p) => p.text).join('')).toBe(a)
  })
})
