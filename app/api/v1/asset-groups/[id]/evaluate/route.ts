import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { evaluateRoutes } from '@/lib/group-routes'

const routes = evaluateRoutes('asset')

export async function POST(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'assets:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.POST(request, ctx, context)
}
