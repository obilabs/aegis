/**
 * The ticket page shows staff controls only to staff.
 *
 * An end user opening their own ticket used to see Claim, Change Status,
 * Edit, the Internal Note tab, Tasks and the link editor; each click was
 * refused by the API (lib/ticket-edit-policy.ts) with nothing on screen, and
 * loading the page fired requests the API refuses for them (view, triage,
 * queue, tasks). The page now asks /api/portal/permissions and keeps those
 * for staff.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isStaffViewer } from '@/lib/access-policy'

const page = readFileSync(join(__dirname, 'page.tsx'), 'utf8')

describe('isStaffViewer', () => {
  it('is false for an end user and while permissions are loading', () => {
    expect(isStaffViewer({ adminAccess: false, ticketAccess: 'own' })).toBe(false)
    expect(isStaffViewer(null)).toBe(false)
    expect(isStaffViewer(undefined)).toBe(false)
    expect(isStaffViewer({})).toBe(false)
  })

  it('is true for technicians and administrators', () => {
    expect(isStaffViewer({ adminAccess: false, ticketAccess: 'team' })).toBe(true)
    expect(isStaffViewer({ adminAccess: false, ticketAccess: 'all' })).toBe(true)
    expect(isStaffViewer({ adminAccess: true, ticketAccess: 'own' })).toBe(true)
  })
})

describe('ticket page', () => {
  it('gates Claim, Change Status and Edit on the viewer being staff', () => {
    expect(page).toMatch(/\{viewerIsStaff && !ticket\.assigned_to && \([\s\S]{0,200}handleClaimTicket/)
    expect(page).toMatch(/\{viewerIsStaff && \(<>[\s\S]{0,400}Change Status[\s\S]{0,4000}openEditModal[\s\S]{0,300}<\/>\)\}/)
  })

  it('gates the Internal Note tab, Tasks and the link editor', () => {
    expect(page).toMatch(/\{viewerIsStaff && \(\s*<button\s+onClick=\{\(\) => setReplyType\('internal_note'\)\}/)
    expect(page).toMatch(/Ticket Tasks \(Checklist\) — staff only \*\/\}\s*\{viewerIsStaff && \(/)
    expect(page).toMatch(/<LinkItems[\s\S]{0,200}readOnly=\{!viewerIsStaff\}/)
  })

  it('loads view, triage, queue and tasks only for staff', () => {
    const staffEffect = page.match(/useEffect\(\(\) => \{\s*if \(!viewerIsStaff\) return([\s\S]*?)\}, \[params\.id, viewerIsStaff\]\)/)
    expect(staffEffect).not.toBeNull()
    for (const call of ['fetchTasks()', 'fetchTemplates()', 'fetchQueueContext()', '/view`']) {
      expect(staffEffect![1]).toContain(call)
    }
    const firstEffect = page.match(/useEffect\(\(\) => \{\s*fetchTicketData\(\)([\s\S]*?)\}, \[params\.id\]\)/)
    expect(firstEffect).not.toBeNull()
    expect(firstEffect![1]).not.toMatch(/fetchTasks|fetchQueueContext|\/view/)
  })

  it('says when a reply or note could not be sent', () => {
    expect(page).toMatch(/setReplyError\(errorMessage\([\s\S]{0,80}\), 'Could not send\. Try again\.'\)\)/)
    expect(page).toMatch(/\{replyError && \([\s\S]{0,120}role="alert"/)
  })
})
