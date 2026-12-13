/**
 * Domains, certificates and networks: one definition per record type, used by
 * both the add/edit form (components/operations/RecordDialog.tsx) and the API
 * (lib/operations-records-api.ts), so the form and the server cannot drift.
 */
import { z } from 'zod'

export type FieldKind = 'text' | 'textarea' | 'date' | 'checkbox' | 'number' | 'list'

export interface RecordField {
  /** camelCase key sent by the form */
  key: string
  /** column in the table, also the key the list API returns */
  column: string
  label: string
  kind: FieldKind
  required?: boolean
  max?: number
  placeholder?: string
}

export interface RecordType {
  table: 'domains' | 'certificates' | 'networks'
  /** singular, lower case, for messages and audit actions */
  noun: string
  /** permission needed to change records; undefined = any staff member */
  permission?: 'settings:write'
  fields: RecordField[]
}

export const OPERATIONS_RECORDS = {
  domains: {
    table: 'domains',
    noun: 'domain',
    permission: 'settings:write',
    fields: [
      { key: 'name', column: 'name', label: 'Domain name', kind: 'text', required: true, max: 255, placeholder: 'example.com' },
      { key: 'registrar', column: 'registrar', label: 'Registrar', kind: 'text', max: 255 },
      { key: 'registrarUrl', column: 'registrar_url', label: 'Registrar URL', kind: 'text', max: 500 },
      { key: 'registeredAt', column: 'registered_at', label: 'Registered', kind: 'date' },
      { key: 'expiresAt', column: 'expires_at', label: 'Expires', kind: 'date' },
      { key: 'autoRenew', column: 'auto_renew', label: 'Renews automatically', kind: 'checkbox' },
      { key: 'nameservers', column: 'nameservers', label: 'Name servers', kind: 'list', placeholder: 'ns1.example.net, ns2.example.net' },
      { key: 'dnsProvider', column: 'dns_provider', label: 'DNS provider', kind: 'text', max: 255 },
      { key: 'webhost', column: 'webhost', label: 'Web host', kind: 'text', max: 255 },
      { key: 'mailProvider', column: 'mail_provider', label: 'Mail provider', kind: 'text', max: 100 },
      { key: 'description', column: 'description', label: 'Description', kind: 'textarea' },
      { key: 'notes', column: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },
  certificates: {
    table: 'certificates',
    noun: 'certificate',
    fields: [
      { key: 'name', column: 'name', label: 'Name', kind: 'text', required: true, max: 255, placeholder: 'Public website' },
      { key: 'domainName', column: 'domain_name', label: 'Domain', kind: 'text', max: 255, placeholder: 'www.example.com' },
      { key: 'sanDomains', column: 'san_domains', label: 'Other names on the certificate', kind: 'list', placeholder: 'example.com, mail.example.com' },
      { key: 'issuer', column: 'issuer', label: 'Issuer', kind: 'text', max: 255 },
      { key: 'issuedAt', column: 'issued_at', label: 'Issued', kind: 'date' },
      { key: 'expiresAt', column: 'expires_at', label: 'Expires', kind: 'date' },
      { key: 'certType', column: 'cert_type', label: 'Type', kind: 'text', max: 50, placeholder: 'DV, OV, EV' },
      { key: 'serialNumber', column: 'serial_number', label: 'Serial number', kind: 'text', max: 255 },
      { key: 'isWildcard', column: 'is_wildcard', label: 'Wildcard', kind: 'checkbox' },
      { key: 'autoRenew', column: 'auto_renew', label: 'Renews automatically', kind: 'checkbox' },
      { key: 'notes', column: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },
  networks: {
    table: 'networks',
    noun: 'network',
    fields: [
      { key: 'name', column: 'name', label: 'Name', kind: 'text', required: true, max: 255, placeholder: 'Office LAN' },
      { key: 'network', column: 'network', label: 'Network (CIDR)', kind: 'text', required: true, max: 64, placeholder: '192.168.1.0/24' },
      { key: 'gateway', column: 'gateway', label: 'Gateway', kind: 'text', max: 45 },
      { key: 'subnetMask', column: 'subnet_mask', label: 'Subnet mask', kind: 'text', max: 45 },
      { key: 'vlanId', column: 'vlan_id', label: 'VLAN ID', kind: 'number' },
      { key: 'vlanName', column: 'vlan_name', label: 'VLAN name', kind: 'text', max: 100 },
      { key: 'dhcpEnabled', column: 'dhcp_enabled', label: 'DHCP on this network', kind: 'checkbox' },
      { key: 'dhcpStart', column: 'dhcp_start', label: 'DHCP range start', kind: 'text', max: 45 },
      { key: 'dhcpEnd', column: 'dhcp_end', label: 'DHCP range end', kind: 'text', max: 45 },
      { key: 'dhcpServer', column: 'dhcp_server', label: 'DHCP server', kind: 'text', max: 45 },
      { key: 'dnsServers', column: 'dns_servers', label: 'DNS servers', kind: 'list', placeholder: '192.168.1.1, 1.1.1.1' },
      { key: 'description', column: 'description', label: 'Description', kind: 'textarea' },
      { key: 'notes', column: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },
} satisfies Record<string, RecordType>

export type RecordKind = keyof typeof OPERATIONS_RECORDS

function fieldSchema(f: RecordField): z.ZodTypeAny {
  switch (f.kind) {
    case 'checkbox': return z.boolean()
    case 'number': return z.number().int().nullable()
    case 'list': return z.array(z.string().trim().min(1).max(255)).max(50)
    case 'date': return z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}/)]).nullable()
    default: {
      const s = z.string().trim().max(f.max ?? 10000)
      return f.required ? s.min(1, `${f.label} is required`) : s.nullable()
    }
  }
}

/** Zod schema for a create (required fields required) or an update (all optional). */
export function recordSchema(kind: RecordKind, mode: 'create' | 'update') {
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const f of OPERATIONS_RECORDS[kind].fields as RecordField[]) {
    const s = fieldSchema(f)
    shape[f.key] = mode === 'update' || !f.required ? s.optional() : s
  }
  return z.object(shape).strict()
}

/** Validated form data → column/value pairs; blank text and dates become NULL. */
export function toColumns(kind: RecordKind, data: Record<string, unknown>): [string, unknown][] {
  const out: [string, unknown][] = []
  for (const f of OPERATIONS_RECORDS[kind].fields as RecordField[]) {
    if (!(f.key in data)) continue
    const v = data[f.key]
    out.push([f.column, typeof v === 'string' && v.trim() === '' ? null : v])
  }
  return out
}

/** A list-API row → the form's starting values. */
export function rowToForm(kind: RecordKind, row: Record<string, unknown> | null): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const f of OPERATIONS_RECORDS[kind].fields as RecordField[]) {
    const v = row?.[f.column]
    if (f.kind === 'checkbox') values[f.key] = Boolean(v)
    else if (f.kind === 'list') values[f.key] = Array.isArray(v) ? v : []
    else if (f.kind === 'number') values[f.key] = typeof v === 'number' ? v : null
    else if (f.kind === 'date') values[f.key] = typeof v === 'string' ? v.slice(0, 10) : ''
    else values[f.key] = v == null ? '' : String(v)
  }
  return values
}
