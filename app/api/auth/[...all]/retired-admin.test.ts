/**
 * The admin plugin is gone; its paths answer 403, never reach Better Auth.
 */
import { describe, expect, it, vi } from 'vitest'

const betterAuth = vi.fn(async () => new Response('{}', { status: 200 }))
vi.mock('@/lib/auth', () => ({ auth: {} }))
vi.mock('better-auth/next-js', () => ({ toNextJsHandler: () => ({ GET: betterAuth, POST: betterAuth }) }))
vi.mock('@/lib/audit', () => ({ logAuthEvent: vi.fn(), getClientIp: vi.fn() }))
vi.mock('@/lib/org', () => ({ getUserId: vi.fn() }))

describe('retired admin plugin paths', () => {
  it.each(['/api/auth/admin/set-role', '/api/auth/admin/impersonate-user', '/api/auth/admin/list-users'])(
    '%s is refused with 403',
    async (path) => {
      const { GET, POST } = await import('./route')
      for (const call of [GET, POST]) {
        const res = await call(new Request(`http://localhost${path}`, { method: call === GET ? 'GET' : 'POST' }))
        expect(res.status).toBe(403)
      }
      expect(betterAuth).not.toHaveBeenCalled()
    },
  )

  it('other auth paths still reach Better Auth', async () => {
    const { GET } = await import('./route')
    const res = await GET(new Request('http://localhost/api/auth/get-session'))
    expect(res.status).toBe(200)
    expect(betterAuth).toHaveBeenCalledTimes(1)
  })
})
