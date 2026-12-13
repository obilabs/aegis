import { NextRequest, NextResponse } from 'next/server'
import { notFound, ok, serverError } from '@/lib/api-reply'
import { changeAccount, isRefusal, loadAccount } from '@/lib/account-changes'
import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** POST /api/v1/accounts/{id}/unsuspend: core accounts.unsuspend. Needs accounts:write and the account rules. */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  try {
    const done = await changeAccount(request, ctx, id, { kind: 'unsuspend' })
    if (isRefusal(done)) return done
    return ok(await loadAccount(pool, id, ctx.orgId))
  } catch (error) {
    console.error('Error reactivating account:', error)
    return serverError('Failed to reactivate the account')
  }
}
