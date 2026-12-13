import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { itemRoutes } from '@/lib/group-routes'

const routes = itemRoutes('people')

export async function GET(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:read')
  if (ctx instanceof NextResponse) return ctx
  return routes.GET(request, ctx, context)
}

export async function PATCH(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.PATCH(request, ctx, context)
}

export async function DELETE(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:delete')
  if (ctx instanceof NextResponse) return ctx
  return routes.DELETE(request, ctx, context)
}
