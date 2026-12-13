'use client'

/**
 * Add / edit a vault credential, and change its password.
 *
 * Changing a password shows everything the credential is linked to first, and
 * asks for confirmation when it is used in more than one place, so nobody
 * changes a shared password for one item without seeing what else it affects.
 */
import { errorMessage } from '@/lib/api-client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { LinkedItemsSummary, hiddenText, useRelated } from '@/components/items/RelatedPanel'
import { ITEM_TYPE_LABELS } from '@/lib/item-types'

export const CREDENTIAL_CATEGORIES: { value: string; label: string }[] = [
  { value: 'application', label: 'Application' },
  { value: 'server', label: 'Server' },
  { value: 'database', label: 'Database' },
  { value: 'api', label: 'API key' },
  { value: 'network', label: 'Network' },
  { value: 'other', label: 'Other' },
]

export interface EditableCredential {
  id: string
  name: string
  description: string
  category: string
  username: string
  uri?: string
  expiresAt?: string | null
}

const INPUT = 'w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200 focus:outline-none focus:border-brand-500'
const LABEL = 'block text-sm font-medium text-slate-300 mb-1'

/** A random password from a browser-side CSPRNG; nothing is sent anywhere. */
export function generatePassword(length = 24): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+'
  const bytes = new Uint32Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => chars[b % chars.length]).join('')
}

async function errorText(res: Response): Promise<string> {
  try {
    return errorMessage(await res.json(), `Request failed (${res.status})`)
  } catch {
    return `Request failed (${res.status})`
  }
}

function PasswordField({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  const [show, setShow] = useState(false)
  return (
    <div className="flex gap-2">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        className={INPUT}
        value={value}
        onChange={e => onChange(e.target.value)}
      />
      <Button type="button" variant="secondary" size="sm" onClick={() => setShow(s => !s)}>
        {show ? 'Hide' : 'Show'}
      </Button>
      <Button type="button" variant="secondary" size="sm" onClick={() => { onChange(generatePassword()); setShow(true) }}>
        Generate
      </Button>
    </div>
  )
}

export function CredentialFormDialog({
  open,
  credential,
  onClose,
  onSaved,
}: {
  open: boolean
  /** Absent: add a new credential. Present: edit it. */
  credential?: EditableCredential | null
  onClose: () => void
  onSaved: () => void
}) {
  const editing = !!credential
  const [name, setName] = useState('')
  const [category, setCategory] = useState('other')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [uri, setUri] = useState('')
  const [description, setDescription] = useState('')
  const [expires, setExpires] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setName(credential?.name ?? '')
    setCategory(credential?.category || 'other')
    setUsername(credential?.username ?? '')
    setPassword('')
    setUri(credential?.uri ?? '')
    setDescription(credential?.description ?? '')
    setExpires(credential?.expiresAt ? String(credential.expiresAt).slice(0, 10) : '')
    setNotes('')
    setConfirmDelete(false)
    setError('')
  }, [open, credential])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) { setError('Give the credential a name.'); return }
    setSaving(true)
    setError('')
    const body: Record<string, unknown> = {
      name: name.trim(),
      category,
      username,
      uri,
      description,
      expiresAt: expires ? new Date(`${expires}T00:00:00Z`).toISOString() : (editing ? null : undefined),
    }
    if (!editing) {
      if (password) body.password = password
      if (notes) body.notes = notes
    }
    const res = await fetch(editing ? `/api/v1/credentials/${credential!.id}` : '/api/v1/credentials', {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    setSaving(false)
    if (!res.ok) { setError(await errorText(res)); return }
    onSaved()
    onClose()
  }

  async function remove() {
    if (!credential) return
    setSaving(true)
    setError('')
    const res = await fetch(`/api/v1/credentials/${credential.id}`, { method: 'DELETE' })
    setSaving(false)
    if (!res.ok) { setError(await errorText(res)); return }
    onSaved()
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} size="lg">
      <form onSubmit={save}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">{editing ? `Edit “${credential!.name}”` : 'Add credential'}</h2>
        </Modal.Header>
        <Modal.Body className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cred-name" className={LABEL}>Name</label>
              <input id="cred-name" className={INPUT} value={name} onChange={e => setName(e.target.value)} required maxLength={255} />
            </div>
            <div>
              <label htmlFor="cred-category" className={LABEL}>Category</label>
              <select id="cred-category" className={INPUT} value={category} onChange={e => setCategory(e.target.value)}>
                {CREDENTIAL_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cred-username" className={LABEL}>Username</label>
              <input id="cred-username" className={INPUT} value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" maxLength={500} />
            </div>
            <div>
              <label htmlFor="cred-uri" className={LABEL}>Address (URL or host)</label>
              <input id="cred-uri" className={INPUT} value={uri} onChange={e => setUri(e.target.value)} maxLength={500} />
            </div>
          </div>
          {!editing && (
            <div>
              <label htmlFor="cred-password" className={LABEL}>Password</label>
              <PasswordField id="cred-password" value={password} onChange={setPassword} />
            </div>
          )}
          <div>
            <label htmlFor="cred-description" className={LABEL}>Description</label>
            <input id="cred-description" className={INPUT} value={description} onChange={e => setDescription(e.target.value)} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cred-expires" className={LABEL}>Expires (optional)</label>
              <input id="cred-expires" type="date" className={INPUT} value={expires} onChange={e => setExpires(e.target.value)} />
            </div>
          </div>
          {!editing && (
            <div>
              <label htmlFor="cred-notes" className={LABEL}>Notes (encrypted)</label>
              <textarea id="cred-notes" rows={3} className={INPUT} value={notes} onChange={e => setNotes(e.target.value)} />
            </div>
          )}
          {editing && (
            <p className="text-xs text-slate-500">
              The password is changed with “Change password” in the list, so you can see what else uses it first.
            </p>
          )}
          {editing && confirmDelete && credential && (
            <LinkedItemsSummary
              itemType="credential"
              itemId={credential.id}
              heading={n => `Used on (${n}). Deleting it leaves these items without this login:`}
            />
          )}
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        </Modal.Body>
        <Modal.Footer>
          <div className="flex w-full items-center justify-between gap-3">
          <div>
            {editing && !confirmDelete && (
              <Button type="button" variant="ghost" onClick={() => setConfirmDelete(true)}>Delete</Button>
            )}
            {editing && confirmDelete && (
              <span className="flex items-center gap-2">
                <span className="text-sm text-slate-300">Move to the deleted items?</span>
                <Button type="button" variant="danger" size="sm" onClick={remove} isLoading={saving}>Yes, delete</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>No</Button>
              </span>
            )}
          </div>
          <div className="flex gap-3">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" isLoading={saving}>{editing ? 'Save' : 'Add credential'}</Button>
          </div>
          </div>
        </Modal.Footer>
      </form>
    </Modal>
  )
}

export function ChangePasswordDialog({
  open,
  credential,
  onClose,
  onSaved,
}: {
  open: boolean
  credential: { id: string; name: string } | null
  onClose: () => void
  onSaved: () => void
}) {
  const [password, setPassword] = useState('')
  const [understood, setUnderstood] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Where it is used: the same links and count as the credential's Related panel.
  const related = useRelated('credential', credential?.id, open)
  const loaded = related.loaded

  useEffect(() => {
    if (!open || !credential) return
    setPassword('')
    setUnderstood(false)
    setError('')
  }, [open, credential])

  const usedOn = related.data?.total ?? 0
  const needsConfirm = usedOn > 1

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!credential) return
    if (!password) { setError('Enter or generate the new password.'); return }
    if (needsConfirm && !understood) { setError('Confirm that you are changing it everywhere it is used.'); return }
    setSaving(true)
    setError('')
    const res = await fetch(`/api/v1/credentials/${credential.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    setSaving(false)
    if (!res.ok) { setError(await errorText(res)); return }
    onSaved()
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} size="md">
      <form onSubmit={save}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Change password: {credential?.name}</h2>
        </Modal.Header>
        <Modal.Body className="space-y-4">
          <div data-testid="credential-used-on">
            <p className="text-sm font-medium text-slate-300">
              {loaded ? `Used on (${usedOn})` : 'Checking where it is used…'}
            </p>
            {loaded && related.error && <p className="text-sm text-red-400 mt-1">Could not load where this credential is used.</p>}
            {loaded && !related.error && usedOn === 0 && (
              <p className="text-sm text-slate-500 mt-1">Not linked to any other item.</p>
            )}
            {related.data && related.data.groups.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm">
                {related.data.groups.flatMap(g => g.items.map(e => (
                  <li key={`${e.type}-${e.id}`}>
                    {e.url
                      ? <Link className="text-brand-400 hover:underline" href={e.url}>{e.name}</Link>
                      : <span className="text-slate-300">{e.name}</span>}
                    <span className="text-slate-500"> · {ITEM_TYPE_LABELS[e.type].one.toLowerCase()}</span>
                  </li>
                )))}
              </ul>
            )}
            {related.data && related.data.hidden > 0 && (
              <p className="text-sm text-slate-400 mt-1">{hiddenText(related.data.hidden)}</p>
            )}
          </div>
          <div>
            <label htmlFor="cred-new-password" className={LABEL}>New password</label>
            <PasswordField id="cred-new-password" value={password} onChange={setPassword} />
          </div>
          {needsConfirm && (
            <label className="flex items-start gap-2 text-sm text-amber-300">
              <input type="checkbox" className="mt-1" checked={understood} onChange={e => setUnderstood(e.target.checked)} />
              <span>This password is used in {usedOn} places. I am changing it on all of them.</span>
            </label>
          )}
          {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" isLoading={saving} disabled={!loaded}>Change password</Button>
        </Modal.Footer>
      </form>
    </Modal>
  )
}
