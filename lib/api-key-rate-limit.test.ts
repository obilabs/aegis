/**
 * An API key's limit is per minute (api_keys.rate_limit_per_minute, labelled
 * "requests per minute" in Settings > API keys). Fails if the window goes back
 * to an hour (a key would be held for up to an hour after one busy minute).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() }, query: vi.fn(), queryOne: vi.fn() }))

afterEach(() => vi.useRealTimers())

describe('checkRateLimit', () => {
  it('allows the limit within a minute and again in the next minute', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'))
    const { checkRateLimit } = await import('./api-keys')
    expect(checkRateLimit('key-a', 2)).toBe(true)
    expect(checkRateLimit('key-a', 2)).toBe(true)
    expect(checkRateLimit('key-a', 2)).toBe(false)
    vi.setSystemTime(new Date('2026-12-13T10:01:01Z'))
    expect(checkRateLimit('key-a', 2)).toBe(true)
  })
})
