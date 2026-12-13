/**
 * The pages' side of the directory under /api/v1: core's person and company
 * shapes, the counts beside the lists, and the one "type" the screens show
 * for a person. Client-safe (no database).
 */
import { ApiError, api } from '@/lib/api-client'

export const COMPANY_TYPES = ['customer', 'prospect', 'vendor', 'partner'] as const
export type CompanyType = (typeof COMPANY_TYPES)[number]

export const COMPANY_TYPE_LABELS: Record<CompanyType, string> = {
  customer: 'Customer',
  prospect: 'Prospect',
  vendor: 'Vendor',
  partner: 'Partner',
}

/** core `company`. */
export interface Company {
  id: string
  name: string
  company_type: CompanyType
  website_url: string | null
  email: string | null
  phone: string | null
  location_id: string | null
  location_name: string | null
  tags: string[]
  abbreviation: string | null
  industry: string | null
  support_email: string | null
  support_phone: string | null
  support_url: string | null
  account_number: string | null
  account_manager_id: string | null
  account_manager_name: string | null
  notes: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

/** A company's address (/api/v1/companies/{id}/address). */
export interface CompanyAddress {
  location_id: string | null
  address: string | null
  address2: string | null
  city: string | null
  state: string | null
  zip: string | null
  country: string | null
}

/** core `person`. */
export interface Person {
  id: string
  person_type: 'staff' | 'contact'
  company_id: string | null
  company_name: string | null
  first_name: string | null
  last_name: string | null
  preferred_name: string | null
  pronouns: string | null
  email: string | null
  work_phone: string | null
  mobile_phone: string | null
  photo_url: string | null
  job_title_id: string | null
  job_title_name: string | null
  department_id: string | null
  department_name: string | null
  location_id: string | null
  location_name: string | null
  reports_to_id: string | null
  reports_to_name: string | null
  is_vip: boolean
  is_primary_contact: boolean
  is_technical_contact: boolean
  is_billing_contact: boolean
  tags: string[]
  notes: string | null
  account_id: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

/** The one type the screens show for a person: employee for staff, else their company's kind. */
export type ContactType = 'employee' | 'customer' | 'vendor' | 'partner'

export function contactTypeOf(
  person: Pick<Person, 'person_type' | 'company_id'>,
  companyTypes: Record<string, CompanyType | undefined>,
): ContactType {
  if (person.person_type === 'staff') return 'employee'
  const t = person.company_id ? companyTypes[person.company_id] : undefined
  return t === 'vendor' || t === 'partner' ? t : 'customer'
}

export function personName(p: Pick<Person, 'first_name' | 'last_name' | 'preferred_name' | 'email'>): string {
  const first = p.preferred_name || p.first_name
  return [first, p.last_name].filter(Boolean).join(' ') || p.email || '(no name)'
}

/**
 * Counts from an Aegis counts endpoint, or null when the caller may not see
 * them (a refusal): the page then hides the figure rather than show a number
 * it does not have.
 */
export async function countsOrNull<T>(path: string): Promise<Record<string, T> | null> {
  try {
    return (await api<{ counts: Record<string, T> }>(path)).counts
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null
    throw err
  }
}

export interface TicketCounts {
  tickets: number
  open: number
  last_ticket_at: string | null
}
