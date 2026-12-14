import { NextRequest, NextResponse } from 'next/server'
import { ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { recoveryTargets } from '@/lib/recovery'
import { requireRecoverySession } from '@/lib/recovery-guard'

/**
 * GET /api/v1/recovery/accounts: for the emergency account only, the owners
 * and admins it may act on, each with its sign-in provider and the ones an
 * owner may be moved to. An Aegis endpoint (the recovery screen's list).
 */
export async function GET(request: NextRequest) {
  const ctx = await requireRecoverySession(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    return ok({ email: ctx.email, accounts: await recoveryTargets(pool, ctx.orgId) })
  } catch (error) {
    return serverError('Failed to list the accounts', error)
  }
}
