'use client'

/**
 * Settings > People roles: which people roles the organization keeps track
 * of. An administrator ticks the ones they care about and fills them in where
 * they exist; staff may read. Turning a role off hides its links and refuses
 * new ones; nothing is deleted. Reads and writes /api/portal/settings/people-roles.
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import type { OptionalPeopleRole } from '@/lib/people-role-settings'

interface RoleRow {
  role: OptionalPeopleRole
  label: string
  explanation: string
  tracked: boolean
  people: number
  formerPeople: number
  links: number
}

function holdersText(r: RoleRow): string {
  const people = `${r.people} ${r.people === 1 ? 'person holds' : 'people hold'} this role`
  return r.formerPeople > 0 ? `${people}, and ${r.formerPeople} former` : people
}

export default function PeopleRolesSettingsPage() {
  const [roles, setRoles] = useState<RoleRow[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState<OptionalPeopleRole | null>(null)
  const [confirming, setConfirming] = useState<RoleRow | null>(null)

  async function load() {
    const res = await fetch('/api/portal/settings/people-roles')
    const data = await res.json().catch(() => ({}))
    if (res.ok) {
      setRoles(data.roles || [])
      setCanEdit(data.canEdit === true)
    } else {
      setError(data.error || 'Could not load people roles')
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function save(role: OptionalPeopleRole, track: boolean) {
    setSaving(role)
    setError('')
    const tracked = roles.filter(r => (r.role === role ? track : r.tracked)).map(r => r.role)
    const res = await fetch('/api/portal/settings/people-roles', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tracked }),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(null)
    if (!res.ok) {
      setError(data.error || 'That did not save')
      return
    }
    await load()
  }

  function toggle(r: RoleRow) {
    if (r.tracked && (r.links > 0 || r.role === 'service_owner')) {
      setConfirming(r)
      return
    }
    save(r.role, !r.tracked)
  }

  async function confirmOff() {
    if (!confirming) return
    const role = confirming.role
    setConfirming(null)
    await save(role, false)
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100">People roles</h1>
        <p className="text-slate-400 mt-1">
          Choose the roles your organization keeps track of, then fill them in where they exist.
          A role you turn off is hidden everywhere and cannot be given; nobody&apos;s role is deleted.
        </p>
        <p className="text-sm text-slate-500 mt-2">
          Reporting managers come from each person&apos;s manager field; they are not a role here.
        </p>
        {!loading && !canEdit && (
          <p className="text-sm text-slate-500 mt-2">Only an administrator can change these.</p>
        )}
      </div>

      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}

      <div className="bg-slate-800 rounded-lg border border-slate-700 divide-y divide-slate-700">
        {loading ? (
          <p className="p-6 text-center text-slate-500">Loading...</p>
        ) : roles.map(r => (
          <div key={r.role} className="p-4 flex items-start gap-4">
            <input
              id={`track-${r.role}`}
              type="checkbox"
              checked={r.tracked}
              disabled={!canEdit || saving !== null}
              onChange={() => toggle(r)}
              className="mt-1 rounded border-slate-600 bg-slate-800 text-brand-500"
            />
            <div className="flex-1 min-w-0">
              <label htmlFor={`track-${r.role}`} className="block text-sm text-slate-200">
                {r.explanation}
              </label>
              <div className="flex flex-wrap items-center gap-2 mt-1">
                <span className="text-xs text-slate-400">{holdersText(r)}</span>
                {!r.tracked && <Badge tone="slate">Off</Badge>}
                {!r.tracked && r.links > 0 && (
                  <span className="text-xs text-slate-500">
                    {r.links} {r.links === 1 ? 'link is' : 'links are'} kept, hidden until you turn this back on
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <p className="text-sm text-slate-500">
        License holders are always tracked: they are how seats are counted on{' '}
        <Link href="/portal/settings/services" className="text-brand-400 hover:text-brand-300">Services</Link>.
      </p>

      <Modal open={confirming !== null} onClose={() => setConfirming(null)}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Turn off {confirming?.label.toLowerCase()}?</h2>
        </Modal.Header>
        <Modal.Body className="space-y-2">
          {confirming && confirming.links > 0 && (
            <p className="text-sm text-slate-300">
              {confirming.links} {confirming.links === 1 ? 'link is' : 'links are'} kept but hidden until you turn this back on.
            </p>
          )}
          {confirming?.role === 'service_owner' && (
            <p className="text-sm text-slate-300">Access requests will go to IT for approval.</p>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel</Button>
          <Button variant="danger" onClick={confirmOff}>Turn off</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
