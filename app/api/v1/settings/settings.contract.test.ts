/**
 * /api/v1/settings/email and /api/v1/settings/telemetry serve core's
 * settings.email.* and settings.telemetry.*, and /api/v1/audit-logs/verify
 * core's audit_logs.verify: each reply strict-parses with parseCoreReply,
 * each body is read with core's schema, each refusal is core's error shape.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const NOW = new Date('2026-12-13T10:00:00Z')

const state = {
  signedIn: true,
  admin: true,
  email: null as Record<string, unknown> | null,
  telemetry: null as { enabled: boolean; updated_at: Date; updated_by: string | null } | null,
  saved: [] as Array<Record<string, unknown>>,
}

vi.mock('@/lib/org', () => ({
  getOrgId: vi.fn(async () => ORG),
  getAuthContext: vi.fn(async () => (state.signedIn ? { session: {}, userId: ADMIN, orgId: ORG } : null)),
}))
vi.mock('@/lib/access', () => ({ isAdminRequest: vi.fn(async () => state.admin) }))
vi.mock('@/lib/permissions', () => ({ isAdmin: vi.fn(async () => state.admin) }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => null }))
vi.mock('@/lib/email-settings', () => ({
  getEmailSettings: vi.fn(async () => (state.email ? { config: { apiKey: 're_test_stored_00000000', domain: 'example.test' } } : null)),
  saveEmailSettings: vi.fn(async (opts: Record<string, unknown>) => {
    state.saved.push(opts)
    state.email = {
      ...emailRow(),
      provider: opts.provider,
      from_address: opts.fromAddress,
      from_name: opts.fromName ?? null,
      reply_to: opts.replyTo ?? null,
      has_config: true,
    }
  }),
}))
vi.mock('@/lib/telemetry-consent', () => ({
  setTelemetryEnabled: vi.fn(async (_org: string, enabled: boolean, by: string | null) => {
    state.telemetry = { enabled, updated_at: NOW, updated_by: by }
  }),
}))
vi.mock('@/lib/audit-chain', () => ({
  verifyAuditChain: vi.fn(async () => ({
    ok: true, checked_rows: 3, first_break_id: null, first_break_seq: null, first_break_reason: null,
  })),
}))
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    if (/FROM email_settings/.test(sql)) return { rows: state.email ? [state.email] : [] }
    if (/UPDATE email_settings/.test(sql)) {
      if (state.email) {
        state.email.updated_by = params[1]
        if (params[2] != null) state.email.queue_rate_per_minute = params[2]
      }
      return { rows: [] }
    }
    if (/FROM telemetry_settings/.test(sql)) return { rows: state.telemetry ? [state.telemetry] : [] }
    return { rows: [] }
  }
  return {
    pool: { query: vi.fn(run) },
    query: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows,
    queryOne: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows[0] ?? null,
  }
})

function emailRow(): Record<string, unknown> {
  return {
    provider: 'resend', has_config: true, from_address: 'it@example.test', from_name: 'IT', reply_to: null,
    last_test_at: NOW, last_test_outcome: 'success', last_test_error: null,
    last_send_at: null, last_send_outcome: null, last_send_error: null,
    queue_paused_at: null, queue_paused_by: null, queue_rate_per_minute: 60,
    updated_at: NOW, updated_by: null,
  }
}

const email = await import('./email/route')
const telemetry = await import('./telemetry/route')
const verify = await import('../audit-logs/verify/route')

const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`https://aegis.example${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  state.signedIn = true
  state.admin = true
  state.email = null
  state.telemetry = null
  state.saved = []
})

describe('settings.email', () => {
  it('GET replies in core emailSettings shape, never the config', async () => {
    state.email = emailRow()
    const res = await email.GET(req('/api/v1/settings/email'))
    expect(res.status).toBe(200)
    const body = parseCoreReply('settings.email.get', await res.json())
    expect(body.data.has_config).toBe(true)
    expect(JSON.stringify(body)).not.toContain('config_envelope')
  })

  it('GET is 404 before the first save, 403 for a non-admin, 401 signed out', async () => {
    expect(errorReply.parse(await (await email.GET(req('/api/v1/settings/email'))).json()).error.code).toBe('not_found')
    state.admin = false
    const forbidden = await email.GET(req('/api/v1/settings/email'))
    expect(forbidden.status).toBe(403)
    errorReply.parse(await forbidden.json())
    state.signedIn = false
    expect((await email.GET(req('/api/v1/settings/email'))).status).toBe(401)
  })

  it('PATCH takes core emailSettingsUpdate and replies with the settings', async () => {
    const res = await email.PATCH(req('/api/v1/settings/email', 'PATCH', {
      provider: 'resend', config: { apiKey: 're_test_00000000000000', domain: 'example.test' }, from_address: 'it@example.test',
    }))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const body = parseCoreReply('settings.email.update', await res.json())
    expect(body.data.provider).toBe('resend')
    expect(body.data.updated_by).toBe(ADMIN)
  })

  it('PATCH refuses a body outside core shape, and a first save without config', async () => {
    const extra = await email.PATCH(req('/api/v1/settings/email', 'PATCH', { provider: 'resend', configured: true }))
    expect(extra.status).toBe(400)
    errorReply.parse(await extra.json())
    const noConfig = await email.PATCH(req('/api/v1/settings/email', 'PATCH', { provider: 'resend', from_address: 'it@example.test' }))
    expect(noConfig.status).toBe(400)
    expect(state.saved).toHaveLength(0)
  })

  it('PATCH of the sender alone keeps the stored config', async () => {
    state.email = emailRow()
    const res = await email.PATCH(req('/api/v1/settings/email', 'PATCH', { from_name: 'Help desk', queue_rate_per_minute: 30 }))
    expect(res.status).toBe(200)
    const body = parseCoreReply('settings.email.update', await res.json())
    expect(body.data.from_name).toBe('Help desk')
    expect(body.data.queue_rate_per_minute).toBe(30)
    expect(state.saved[0].config).toBeTruthy()
  })
})

describe('settings.telemetry', () => {
  it('PATCH takes core telemetrySettingsUpdate; GET replies with the stored choice', async () => {
    expect((await telemetry.GET(req('/api/v1/settings/telemetry'))).status).toBe(404)
    const res = await telemetry.PATCH(req('/api/v1/settings/telemetry', 'PATCH', { enabled: false }))
    expect(res.status).toBe(200)
    expect(parseCoreReply('settings.telemetry.update', await res.json()).data).toMatchObject({ enabled: false, updated_by: ADMIN })
    const got = await telemetry.GET(req('/api/v1/settings/telemetry'))
    expect(parseCoreReply('settings.telemetry.get', await got.json()).data.enabled).toBe(false)
  })

  it('PATCH refuses the old body and a non-admin', async () => {
    const old = await telemetry.PATCH(req('/api/v1/settings/telemetry', 'PATCH', { telemetry_enabled: true }))
    expect(old.status).toBe(400)
    errorReply.parse(await old.json())
    state.admin = false
    expect((await telemetry.PATCH(req('/api/v1/settings/telemetry', 'PATCH', { enabled: true }))).status).toBe(403)
    expect(state.telemetry).toBeNull()
  })
})

describe('audit_logs.verify', () => {
  it('replies in core auditChainCheck shape', async () => {
    const res = await verify.GET(req('/api/v1/audit-logs/verify'))
    expect(res.status).toBe(200)
    expect(parseCoreReply('audit_logs.verify', await res.json()).data.checked_rows).toBe(3)
  })
})
