'use client'

/**
 * The people responsible for one item: its owner, subject matter experts,
 * service owner, site or vendor contact, or a license's holders (people roles,
 * migrations 109-111).
 * Reads and writes /api/v1/items/[type]/[id]/people. Someone who has left
 * keeps the roles they held and is shown as "(former)".
 */
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { apiAll, errorMessage } from '@/lib/api-client'
import { personName, type Person as DirectoryPerson } from '@/lib/directory-client'
import { Badge } from '@/components/ui/Badge'
import { SINGLE_HOLDER_ROLES, type PeopleRole } from '@/lib/item-types'

interface Person {
  linkId: string
  role: PeopleRole
  contactId: string
  name: string
  email: string | null
  companyName: string | null
  former: boolean
}

interface RoleOption { role: PeopleRole; label: string }
interface ContactOption { id: string; label: string }

const selectClass =
  'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-sm text-slate-200 focus:border-brand-500 focus:ring-1 focus:ring-brand-500 outline-none'

export function PeoplePanel({
  itemType,
  itemId,
  roles: only,
  title = 'People',
  onChange,
}: {
  itemType: 'asset' | 'application' | 'catalog_item' | 'location' | 'company' | 'service' | 'license'
  itemId: string
  /** Show only these roles (default: every role the item can have). */
  roles?: PeopleRole[]
  title?: string
  /** Called after a person is added or removed (to refresh counts shown elsewhere). */
  onChange?: () => void
}) {
  const base = `/api/v1/items/${itemType}/${itemId}/people`
  // A string, so a new array with the same roles on each render does not reload.
  const onlyKey = only?.join(',') ?? ''
  const [people, setPeople] = useState<Person[]>([])
  const [roles, setRoles] = useState<RoleOption[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [contacts, setContacts] = useState<ContactOption[] | null>(null)
  const [newRole, setNewRole] = useState<PeopleRole | ''>('')
  const [newContact, setNewContact] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(base)
    const json = await res.json().catch(() => ({}))
    const data = json.data ?? {}
    if (!res.ok) {
      setError(errorMessage(json, 'Could not load people'))
      setLoaded(true)
      return
    }
    const wanted = onlyKey ? onlyKey.split(',') : null
    const shown: RoleOption[] = (data.roles || []).filter((r: RoleOption) => !wanted || wanted.includes(r.role))
    setRoles(shown)
    setPeople((data.people || []).filter((p: Person) => shown.some(r => r.role === p.role)))
    setCanEdit(data.canEdit === true)
    setLoaded(true)
  }, [base, onlyKey])

  useEffect(() => { load() }, [load])

  async function openAdd() {
    setAdding(true)
    setError('')
    setNewRole(roles[0]?.role ?? '')
    if (contacts === null) {
      const rows = await apiAll<DirectoryPerson>('/api/v1/people').catch(() => [] as DirectoryPerson[])
      setContacts(rows.map(c => ({
        id: c.id,
        label: `${personName(c)}${c.company_name ? `, ${c.company_name}` : ''}${c.email ? ` (${c.email})` : ''}`,
      })))
    }
  }

  async function send(method: 'POST' | 'DELETE', contactId: string, role: PeopleRole) {
    setBusy(true)
    setError('')
    const res = await fetch(base, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactId, role }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) {
      setError(errorMessage(data, 'That did not save'))
      return false
    }
    await load()
    onChange?.()
    return true
  }

  async function add() {
    if (!newRole || !newContact) return
    if (await send('POST', newContact, newRole)) {
      setAdding(false)
      setNewContact('')
    }
  }

  const labelOf = (role: PeopleRole) => roles.find(r => r.role === role)?.label ?? role
  const single = (role: PeopleRole) => SINGLE_HOLDER_ROLES.includes(role)

  return (
    <section className="bg-slate-800 rounded-lg border border-slate-700" aria-labelledby={`people-${itemId}`}>
      <div className="p-4 border-b border-slate-700 flex items-center justify-between gap-2">
        <h2 id={`people-${itemId}`} className="text-lg font-semibold text-slate-100">{title}</h2>
        {canEdit && !adding && roles.length > 0 && (
          <Button variant="secondary" size="sm" onClick={openAdd}>Add person</Button>
        )}
      </div>
      <div className="p-4 space-y-4">
        {!loaded && <p className="text-sm text-slate-500">Loading...</p>}
        {loaded && !error && roles.length === 0 && (
          <p className="text-sm text-slate-500">
            These roles are turned off in <Link href="/portal/settings/people-roles" className="text-brand-400 hover:text-brand-300">Settings &gt; People roles</Link>.
          </p>
        )}
        {loaded && roles.map(r => {
          const holders = people.filter(p => p.role === r.role)
          return (
            <div key={r.role}>
              <h3 className="text-xs text-slate-500 uppercase tracking-wider">{r.label}</h3>
              {holders.length === 0 ? (
                <p className="text-sm text-slate-500 mt-1">Nobody yet</p>
              ) : (
                <ul className="mt-1 space-y-1">
                  {holders.map(p => (
                    <li key={p.linkId} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <Link href={`/portal/contacts/${p.contactId}`} className="text-slate-200 hover:text-brand-400">
                          {p.name}
                        </Link>
                        {p.former && <span className="text-slate-500 ml-1">(former)</span>}
                        {p.companyName && <span className="ml-2"><Badge tone="slate">{p.companyName}</Badge></span>}
                      </div>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => send('DELETE', p.contactId, p.role)}
                          aria-label={`Remove ${p.name} as ${labelOf(p.role).toLowerCase()}`}
                        >
                          Remove
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}

        {adding && (
          <div className="space-y-2 border-t border-slate-700 pt-4">
            {roles.length > 1 && (
              <div>
                <label htmlFor={`people-role-${itemId}`} className="block text-sm font-medium text-slate-300 mb-1">Role</label>
                <select id={`people-role-${itemId}`} value={newRole} onChange={e => setNewRole(e.target.value as PeopleRole)} className={selectClass}>
                  {roles.map(r => <option key={r.role} value={r.role}>{r.label}</option>)}
                </select>
              </div>
            )}
            <div>
              <label htmlFor={`people-contact-${itemId}`} className="block text-sm font-medium text-slate-300 mb-1">Person</label>
              <select id={`people-contact-${itemId}`} value={newContact} onChange={e => setNewContact(e.target.value)} className={selectClass}>
                <option value="">{contacts === null ? 'Loading contacts...' : 'Choose a contact'}</option>
                {(contacts || []).map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </div>
            {newRole && single(newRole) && people.some(p => p.role === newRole) && (
              <p className="text-xs text-slate-400">This replaces the current {labelOf(newRole).toLowerCase()}.</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => { setAdding(false); setError('') }}>Cancel</Button>
              <Button size="sm" isLoading={busy} disabled={!newRole || !newContact} onClick={add}>Add</Button>
            </div>
          </div>
        )}

        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      </div>
    </section>
  )
}
