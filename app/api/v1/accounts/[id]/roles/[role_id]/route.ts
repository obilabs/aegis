import { NextRequest, NextResponse } from 'next/server'
import { noContent, notFound, serverError } from '@/lib/api-reply'
import { changeAccount, isRefusal } from '@/lib/account-changes'
import { requirePermission } from '@/lib/access'

type Params = { params: Promise<{ id: string; role_id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * DELETE /api/v1/accounts/{id}/roles/{role_id}: core accounts.roles.revoke.
 * Needs accounts:write, and the role-grant rules (lib/account-changes.ts).
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id, role_id } = await params
  if (!UUID.test(id) || !UUID.test(role_id)) return notFound('Account or role not found')
  try {
    const done = await changeAccount(request, ctx, id, { kind: 'revoke', roleId: role_id })
    return isRefusal(done) ? done : noContent()
  } catch (error) {
    console.error('Error revoking role:', error)
    return serverError('Failed to remove the role')
  }
}
