import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { evaluateRoutes } from '@/lib/group-routes'

const routes = evaluateRoutes('people')

export async function POST(request: NextRequest, context: { params: Promise<Record<'id', string>> }) {
  const ctx = await requirePermission(request, 'groups:write')
  if (ctx instanceof NextResponse) return ctx
  return routes.POST(request, ctx, context)
}
