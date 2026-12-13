import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { listRoutes } from '@/lib/group-routes'

const routes = listRoutes('asset')

export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'assets:read')
  if (ctx instanceof NextResponse) return ctx
  return routes.GET(request, ctx)
}

export async function POST(request: NextRequest) {
  const ctx = await requirePermission(request, 'assets:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.POST(request, ctx)
}
