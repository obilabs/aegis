import { describe, it, expect } from 'vitest'
import { OPERATIONS_RECORDS, recordSchema, toColumns, rowToForm, type RecordKind } from './operations-records'
import { createTicketStatusSchema, updateTicketStatusSchema } from './ticket-status-schema'
import { csvCell, toCsv, clampDays, CSV_COLUMNS } from './activity-log'

describe('operations records', () => {
  const kinds = Object.keys(OPERATIONS_RECORDS) as RecordKind[]

  it('maps every field to a distinct key and column', () => {
    for (const kind of kinds) {
      const fields = OPERATIONS_RECORDS[kind].fields
      expect(new Set(fields.map(f => f.key)).size).toBe(fields.length)
      expect(new Set(fields.map(f => f.column)).size).toBe(fields.length)
      for (const f of fields) expect(f.column).toMatch(/^[a-z_]+$/)
    }
  })

  it('requires the required fields on create but not on update', () => {
    expect(recordSchema('networks', 'create').safeParse({ name: 'LAN' }).success).toBe(false)
    expect(recordSchema('networks', 'create').safeParse({ name: 'LAN', network: '10.0.0.0/24' }).success).toBe(true)
    expect(recordSchema('networks', 'update').safeParse({ gateway: '10.0.0.1' }).success).toBe(true)
    expect(recordSchema('domains', 'create').safeParse({ name: '  ' }).success).toBe(false)
  })

  it('refuses keys it does not know (no writing to other columns)', () => {
    expect(recordSchema('domains', 'update').safeParse({ organization_id: 'x' }).success).toBe(false)
    expect(recordSchema('certificates', 'update').safeParse({ privateKeyEncrypted: 'x' }).success).toBe(false)
  })

  it('turns blank text and dates into NULL and leaves unsent fields alone', () => {
    const parsed = recordSchema('domains', 'update').parse({ registrar: '', expiresAt: '', autoRenew: false })
    expect(toColumns('domains', parsed)).toEqual([['registrar', null], ['expires_at', null], ['auto_renew', false]])
  })

  it('fills a form from a list row, and an empty form for a new record', () => {
    const form = rowToForm('networks', { name: 'LAN', network: '10.0.0.0/24', vlan_id: 20, dns_servers: ['1.1.1.1'], dhcp_enabled: true, gateway: null })
    expect(form).toMatchObject({ name: 'LAN', network: '10.0.0.0/24', vlanId: 20, dnsServers: ['1.1.1.1'], dhcpEnabled: true, gateway: '' })
    expect(rowToForm('domains', { expires_at: '2027-03-01T00:00:00.000Z' }).expiresAt).toBe('2027-03-01')
    expect(rowToForm('certificates', null)).toMatchObject({ name: '', isWildcard: false, sanDomains: [] })
  })
})

describe('ticket status schema', () => {
  it('needs a name and a base status to create', () => {
    expect(createTicketStatusSchema.safeParse({ name: 'Waiting on parts' }).success).toBe(false)
    const ok = createTicketStatusSchema.parse({ name: 'Waiting on parts', base_status: 'pending' })
    expect(ok.color).toBe('#6366f1')
  })

  it('only allows true for is_default (the default moves, it is never just cleared)', () => {
    expect(updateTicketStatusSchema.safeParse({ is_default: true }).success).toBe(true)
    expect(updateTicketStatusSchema.safeParse({ is_default: false }).success).toBe(false)
  })

  it('refuses system flags and bad colours', () => {
    expect(updateTicketStatusSchema.safeParse({ is_system: false }).success).toBe(false)
    expect(updateTicketStatusSchema.safeParse({ color: 'red' }).success).toBe(false)
  })
})

describe('activity log CSV', () => {
  it('quotes commas, quotes and new lines', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
  })

  it('stops a spreadsheet running a value as a formula', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  })

  it('writes dates, objects and empty values', () => {
    expect(csvCell(new Date('2026-12-10T00:00:00Z'))).toBe('2026-12-10T00:00:00.000Z')
    expect(csvCell({ name: 'x' })).toBe('"{""name"":""x""}"')
    expect(csvCell(null)).toBe('')
  })

  it('has a header row and one line per entry', () => {
    const csv = toCsv([{ action: 'asset_updated', success: true }])
    const lines = csv.trimEnd().split('\r\n')
    expect(lines[0]).toBe(CSV_COLUMNS.join(','))
    expect(lines).toHaveLength(2)
  })

  it('keeps the period between 1 day and 10 years', () => {
    expect(clampDays(null)).toBe(7)
    expect(clampDays('0')).toBe(1)
    expect(clampDays('99999')).toBe(3650)
    expect(clampDays('abc')).toBe(7)
  })
})
