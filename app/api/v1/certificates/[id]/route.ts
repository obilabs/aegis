import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { updateRecord, removeRecord } from '@/lib/operations-records-api'

// Edit and remove; the field definitions are in lib/operations-records.ts.
// The helpers also check the settings:write permission where the record type needs it.
type Ctx = { params: Promise<{ id: string }> }

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  return updateRecord(request, 'certificates', (await params).id)
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  return removeRecord(request, 'certificates', (await params).id)
}
