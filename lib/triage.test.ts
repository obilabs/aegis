import { describe, expect, it } from 'vitest'
import { canTriage, permissionsFromRole, STARTING_ROLES } from '@/lib/roles'
import { isIt } from '@/lib/request-routing'
import { allows } from '@/lib/access-policy'

const role = (name: string) => {
  const r = STARTING_ROLES.find(x => x.name === name)!
  return permissionsFromRole({ permissions: r.permissions, ticket_access: r.ticket_access })
}

describe('triage', () => {
  it('belongs to administrators and roles that see all tickets', () => {
    expect(canTriage(role('owner'))).toBe(true)
    expect(canTriage(role('admin'))).toBe(true)
    expect(canTriage(permissionsFromRole({ permissions: ['tickets:read'], ticket_access: 'all' }))).toBe(true)
  })

  it('never comes from tickets:write alone', () => {
    const technician = role('technician')
    expect(technician.permissions).toContain('tickets:write')
    expect(technician.ticketAccess).toBe('team')
    expect(canTriage(technician)).toBe(false)
    expect(canTriage(permissionsFromRole({ permissions: ['tickets:write', 'tickets:delete'], ticket_access: 'own' }))).toBe(false)
  })

  it('is refused to reader, member and HR', () => {
    for (const name of ['reader', 'member', 'HR']) expect(canTriage(role(name)), name).toBe(false)
  })

  it('is what makes someone IT for requests and passes the triage gate', () => {
    expect(isIt(role('admin'))).toBe(true)
    expect(isIt(role('technician'))).toBe(false)
    expect(allows(role('technician'), { triage: true })).toBe(false)
    expect(allows(role('admin'), { triage: true })).toBe(true)
  })
})
