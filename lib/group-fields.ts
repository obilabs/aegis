/**
 * What a group rule may test. Client-safe (no database).
 *
 * The database checks the same lists (aegis_group_rule_fields() and
 * aegis_asset_group_rule_fields() in init.sql) and skips any other field;
 * lib/group-fields.test.ts fails if the two drift.
 */

export type GroupKind = 'people' | 'asset'

export const PEOPLE_RULE_FIELDS = [
  { value: 'department_id', label: 'Department' },
  { value: 'location_id', label: 'Location' },
  { value: 'job_title_id', label: 'Job title' },
  { value: 'employment_type_id', label: 'Employment type' },
  { value: 'company_id', label: 'Company' },
  { value: 'person_type', label: 'Person type (staff or contact)' },
  { value: 'email', label: 'Email' },
  { value: 'reports_to_id', label: 'Reports to' },
] as const

export const ASSET_RULE_FIELDS = [
  { value: 'type_id', label: 'Asset type' },
  { value: 'subtype_id', label: 'Asset subtype' },
  { value: 'model_id', label: 'Model' },
  { value: 'vendor_id', label: 'Vendor' },
  { value: 'os_id', label: 'Operating system' },
  { value: 'status', label: 'Status' },
  { value: 'location_id', label: 'Location' },
  { value: 'external_source', label: 'External source' },
  { value: 'is_managed', label: 'Is managed' },
] as const

export const RULE_OPERATORS = [
  { value: 'equals', label: 'equals' },
  { value: 'not_equals', label: 'not equals' },
  { value: 'contains', label: 'contains' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'in_list', label: 'in list' },
  { value: 'is_empty', label: 'is empty' },
  { value: 'is_not_empty', label: 'is not empty' },
  { value: 'is_under', label: 'is under (department or location)' },
] as const

/** Operators that take no value. */
export const VALUELESS_OPERATORS: readonly string[] = ['is_empty', 'is_not_empty']

export function ruleFields(kind: GroupKind) {
  return kind === 'people' ? PEOPLE_RULE_FIELDS : ASSET_RULE_FIELDS
}

/** Why a rule cannot be saved, or null. */
export function ruleProblem(kind: GroupKind, field: string, operator: string): string | null {
  if (!ruleFields(kind).some(f => f.value === field)) return `A rule cannot test "${field}"`
  if (!RULE_OPERATORS.some(o => o.value === operator)) return `Unknown operator "${operator}"`
  if (operator === 'is_under' && field !== 'department_id' && field !== 'location_id') {
    return '"is under" works on a department or a location'
  }
  return null
}

/** The built-in group every staff person is in (kept current, never stored). */
export const ALL_STAFF_NAME = 'All staff'
