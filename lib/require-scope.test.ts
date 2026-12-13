/**
 * requireScope: which key types must carry the action headers.
 *
 * vendor and mtp_pairing keys are held by an outside firm, so every
 * write/delete must say which of the firm's people acted
 * (X-Aegis-Action-Ticket + X-Aegis-Acting-User-Email). personal keys are a
 * person already and service keys are the organization's own automation:
 * neither needs the headers. Reads never need them unless the route opts in.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('@/lib/api-auth', () => ({
  validateApiRequest: vi.fn(),
  logApiKeyCall: vi.fn(),
}))

import { validateApiRequest, logApiKeyCall, type KeyType } from '@/lib/api-auth'
import { requireScope, ACTOR_HEADER_KEY_TYPES } from './require-scope'

const HEADERS = {
  'x-aegis-action-ticket': 'MTP-123',
  'x-aegis-acting-user-email': 'tech@msp.example',
}

function req(headers: Record<string, string> = {}) {
  return new Request('https://aegis.example/api/v1/tickets', {
    method: 'POST',
    headers,
  }) as any
}

function asKey(keyType: KeyType) {
  vi.mocked(validateApiRequest).mockResolvedValue({
    userId: 'acct-1',
    orgId: 'org-1',
    keyId: 'key-1',
    permissions: ['tickets:read', 'tickets:write'],
    authMethod: 'aegis_bearer',
    keyType,
    keyOwnerUserId: keyType === 'personal' ? 'acct-1' : null,
  })
}

beforeEach(() => vi.clearAllMocks())

describe('requireScope action headers', () => {
  it('names exactly vendor and mtp_pairing as the header-carrying types', () => {
    expect([...ACTOR_HEADER_KEY_TYPES].sort()).toEqual(['mtp_pairing', 'vendor'])
  })

  for (const keyType of ['vendor', 'mtp_pairing'] as const) {
    it(`refuses a ${keyType} write without the headers (412)`, async () => {
      asKey(keyType)
      const res = await requireScope(req(), 'tickets:write')
      expect(res).toBeInstanceOf(NextResponse)
      const r = res as NextResponse
      expect(r.status).toBe(412)
      expect((await r.json()).error).toBe('missing-action-context')
      expect(vi.mocked(logApiKeyCall).mock.calls[0][0].statusCode).toBe(412)
    })

    it(`allows a ${keyType} write with both headers and records them`, async () => {
      asKey(keyType)
      const res = await requireScope(req(HEADERS), 'tickets:write')
      expect(res).not.toBeInstanceOf(NextResponse)
      const logged = vi.mocked(logApiKeyCall).mock.calls[0][0]
      expect(logged.actingUserEmail).toBe('tech@msp.example')
      expect(logged.actionTicketRef).toBe('MTP-123')
    })

    it(`allows a ${keyType} read without the headers`, async () => {
      asKey(keyType)
      const res = await requireScope(req(), 'tickets:read')
      expect(res).not.toBeInstanceOf(NextResponse)
    })

    it(`refuses a ${keyType} read without headers when the route opts in`, async () => {
      asKey(keyType)
      const res = await requireScope(req(), 'tickets:read', { requireActorAssertion: true })
      expect((res as NextResponse).status).toBe(412)
    })

    it(`refuses malformed ${keyType} headers`, async () => {
      asKey(keyType)
      const res = await requireScope(
        req({ 'x-aegis-action-ticket': 'not a ref', 'x-aegis-acting-user-email': 'nope' }),
        'tickets:write',
      )
      expect((res as NextResponse).status).toBe(412)
    })
  }

  for (const keyType of ['personal', 'service'] as const) {
    it(`allows a ${keyType} write without the headers`, async () => {
      asKey(keyType)
      const res = await requireScope(req(), 'tickets:write')
      expect(res).not.toBeInstanceOf(NextResponse)
      const logged = vi.mocked(logApiKeyCall).mock.calls[0][0]
      expect(logged.actingUserEmail).toBeNull()
      expect(logged.actionTicketRef).toBeNull()
    })
  }

  it('still enforces the scope after the headers pass (403)', async () => {
    asKey('vendor')
    const res = await requireScope(req(HEADERS), 'tickets:delete')
    expect((res as NextResponse).status).toBe(403)
  })

  it('checks a session against its role permissions like a key', async () => {
    vi.mocked(validateApiRequest).mockResolvedValue({
      userId: 'acct-1',
      orgId: 'org-1',
      permissions: ['kb:read', 'ai:write'],
      authMethod: 'session',
    })
    const refused = await requireScope(req(), 'tickets:write')
    expect((refused as NextResponse).status).toBe(403)

    vi.mocked(validateApiRequest).mockResolvedValue({
      userId: 'acct-1',
      orgId: 'org-1',
      permissions: ['tickets:read', 'tickets:write'],
      authMethod: 'session',
    })
    const allowed = await requireScope(req(), 'tickets:write')
    expect(allowed).not.toBeInstanceOf(NextResponse)
    // No key, so no key-usage row.
    expect(logApiKeyCall).not.toHaveBeenCalled()
  })
})
