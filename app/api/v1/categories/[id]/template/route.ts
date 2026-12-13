import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { ok, fail } from '@/lib/api-reply'

/**
 * GET /api/v1/categories/[id]/template
 *
 * Returns the description_template and subject_prefix for a category.
 * Used by the ticket creation form to load category-specific templates.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params

    const category = await queryOne<{
      description_template: string | null
      subject_prefix: string | null
    }>(
      `SELECT description_template, subject_prefix
       FROM ticket_categories
       WHERE id = $1`,
      [id]
    )

    if (!category) {
      return fail(404, 'not_found', 'Category not found')
    }

    return ok({
      description_template: category.description_template,
      subject_prefix: category.subject_prefix,
    })
  } catch (error) {
    console.error('Error fetching category template:', error)
    return fail(500, 'internal_error', 'Failed to fetch template')
  }
}
