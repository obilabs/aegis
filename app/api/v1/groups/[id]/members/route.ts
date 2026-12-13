import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { memberRoutes } from '@/lib/group-routes'

const routes = memberRoutes('people')

export async function GET(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:read')
  if (ctx instanceof NextResponse) return ctx
  return routes.GET(request, ctx, context)
}

export async function POST(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.POST(request, ctx, context)
}
