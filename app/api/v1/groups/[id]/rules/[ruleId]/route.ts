import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { ruleItemRoutes } from '@/lib/group-routes'

const routes = ruleItemRoutes('people')

export async function PATCH(request: NextRequest, context: { params: Promise<Record<'id' | 'ruleId', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.PATCH(request, ctx, context)
}

export async function DELETE(request: NextRequest, context: { params: Promise<Record<'id' | 'ruleId', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.DELETE(request, ctx, context)
}
