import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { auditEveryoneView, listLicenseCosts, loadCostScope } from '@/lib/license-cost-visibility'
import { isUuid } from '@/lib/services'

/**
 * GET /api/portal/license-costs?person=<contact id>&department=<department id>
 *
 * The license costs the caller may see, and nothing else: who sees whom is
 * decided in lib/license-cost-visibility.ts. The filters only narrow that
 * view; a person or department outside it reads as not found. Viewing
 * everyone's costs writes an audit row (at most one every few minutes).
 */
export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx

  const sp = request.nextUrl.searchParams
  const person = sp.get('person') || null
  const department = sp.get('department') || null
  if ((person && !isUuid(person)) || (department && !isUuid(department))) {
    return NextResponse.json({ error: 'person and department must be ids' }, { status: 400 })
  }

  try {
    const scope = await loadCostScope(ctx)
    const view = await listLicenseCosts(ctx.orgId, scope, { person, department })
    if (person && !view.filters.people.some(p => p.id === person)) {
      return NextResponse.json({ error: 'No such person in your view' }, { status: 404 })
    }
    if (department && !view.filters.departments.some(d => d.id === department)) {
      return NextResponse.json({ error: 'No such department in your view' }, { status: 404 })
    }
    if (scope.kind === 'everyone') {
      await auditEveryoneView(ctx, getClientIp(request.headers), { person, department })
    }
    return NextResponse.json(view)
  } catch (error) {
    console.error('License costs error:', error)
    return NextResponse.json({ error: 'Failed to load license costs' }, { status: 500 })
  }
}
