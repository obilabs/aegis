import { NextRequest } from 'next/server'
import { forbidden, notFound, ok, serverError, unauthorized } from '@/lib/api-reply'
import { loadAccount } from '@/lib/account-changes'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/v1/accounts/{id}: core accounts.get. Your own account, or any with accounts:read. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await getAuthContext(request)
  if (!ctx) return unauthorized()
  const { id } = await params
  if (id !== ctx.userId && !(await hasPermission(ctx.userId, 'accounts:read'))) {
    return forbidden('Requires the accounts:read permission')
  }
  if (!UUID.test(id)) return notFound('Account not found')
  try {
    const account = await loadAccount(pool, id, ctx.orgId)
    return account ? ok(account) : notFound('Account not found')
  } catch (error) {
    console.error('Error reading account:', error)
    return serverError('Failed to read account')
  }
}
