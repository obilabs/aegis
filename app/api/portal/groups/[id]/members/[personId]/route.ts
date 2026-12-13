import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { memberItemRoutes } from '@/lib/group-routes'

const routes = memberItemRoutes('people')

export async function DELETE(request: NextRequest, context: { params: Promise<Record<'id' | 'personId', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.DELETE(request, ctx, context)
}
