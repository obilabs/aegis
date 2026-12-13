import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { memberItemRoutes } from '@/lib/group-routes'

const routes = memberItemRoutes('asset')

export async function DELETE(request: NextRequest, context: { params: Promise<Record<'id' | 'assetId', string>> }) {
  const ctx = await requirePermission(request, 'assets:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.DELETE(request, ctx, context)
}
