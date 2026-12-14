import { describe, expect, it } from 'vitest'
import { keyTypeAllowedOnPath } from './key-type-paths'

describe('keyTypeAllowedOnPath (C4 pairing-key path scope)', () => {
  it('confines an mtp_pairing key to /api/v1/mtp/*', () => {
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/mtp/tickets')).toBe(true)
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/mtp/tickets/abc')).toBe(true)
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/mtp/handshake')).toBe(true)
  })

  it('rejects an mtp_pairing key on any non-MTP path', () => {
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/tickets')).toBe(false)
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/people')).toBe(false)
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/assets')).toBe(false)
    // Must not be fooled by a lookalike prefix.
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/mtptickets')).toBe(false)
    expect(keyTypeAllowedOnPath('mtp_pairing', '/api/v1/mtp')).toBe(false)
  })

  it('lets other key types use every path except the MTP endpoints', () => {
    for (const kt of ['personal', 'service', 'vendor']) {
      expect(keyTypeAllowedOnPath(kt, '/api/v1/tickets')).toBe(true)
      expect(keyTypeAllowedOnPath(kt, '/api/v1/mtpx')).toBe(true)
      expect(keyTypeAllowedOnPath(kt, '/api/v1/mtp/tickets')).toBe(false)
      expect(keyTypeAllowedOnPath(kt, '/api/v1/mtp/revoke')).toBe(false)
    }
  })

  it('treats undefined / unknown key types as unrestricted outside the MTP endpoints', () => {
    expect(keyTypeAllowedOnPath(undefined, '/api/v1/tickets')).toBe(true)
    expect(keyTypeAllowedOnPath('something-new', '/api/v1/tickets')).toBe(true)
    expect(keyTypeAllowedOnPath(undefined, '/api/v1/mtp/tickets')).toBe(false)
  })
})
