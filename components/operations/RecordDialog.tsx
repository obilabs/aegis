'use client'

/**
 * Add / edit / remove dialog for domains, certificates and networks. The
 * fields come from lib/operations-records.ts, the same definition the API
 * validates against.
 */
import { errorMessage } from '@/lib/api-client'
import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { LinkedItemsSummary } from '@/components/items/RelatedPanel'
import { OPERATIONS_RECORDS, rowToForm, type RecordField, type RecordKind } from '@/lib/operations-records'

const INPUT = 'w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200 focus:outline-none focus:border-brand-500'

interface Props {
  kind: RecordKind
  open: boolean
  /** the list row being edited; null to add */
  record: (Record<string, unknown> & { id: string }) | null
  onClose: () => void
  onSaved: () => void
}

export function RecordDialog({ kind, open, record, onClose, onSaved }: Props) {
  const type = OPERATIONS_RECORDS[kind]
  const fields = type.fields as RecordField[]
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)

  useEffect(() => {
    if (!open) return
    setValues(rowToForm(kind, record))
    setError(null)
    setConfirmRemove(false)
  }, [open, kind, record])

  const set = (key: string, v: unknown) => setValues(prev => ({ ...prev, [key]: v }))

  async function send(method: 'POST' | 'PATCH' | 'DELETE') {
    setSaving(true)
    setError(null)
    try {
      const url = record ? `/api/v1/${kind}/${record.id}` : `/api/v1/${kind}`
      const res = await fetch(url, {
        method,
        headers: method === 'DELETE' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'DELETE' ? undefined : JSON.stringify(values),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const fieldErrors = body?.error?.details?.fieldErrors as Record<string, string[]> | undefined
        const first = fieldErrors && Object.entries(fieldErrors)[0]
        const label = first && fields.find(f => f.key === first[0])?.label
        setError(first ? `${label ?? first[0]}: ${first[1][0]}` : errorMessage(body, `Could not save (${res.status})`))
        return
      }
      onSaved()
      onClose()
    } catch {
      setError('Could not reach the server')
    } finally {
      setSaving(false)
    }
  }

  function input(f: RecordField) {
    const id = `${kind}-${f.key}`
    const v = values[f.key]
    switch (f.kind) {
      case 'checkbox':
        return (
          <label key={f.key} htmlFor={id} className="flex items-center gap-2 text-sm text-slate-300 sm:col-span-2">
            <input id={id} type="checkbox" checked={Boolean(v)} onChange={e => set(f.key, e.target.checked)} />
            {f.label}
          </label>
        )
      case 'textarea':
        return (
          <div key={f.key} className="sm:col-span-2">
            <label htmlFor={id} className="block text-sm text-slate-400 mb-1">{f.label}</label>
            <textarea id={id} rows={2} className={INPUT} value={String(v ?? '')} onChange={e => set(f.key, e.target.value)} />
          </div>
        )
      default: {
        const value = f.kind === 'list' ? (Array.isArray(v) ? v.join(', ') : '')
          : f.kind === 'number' ? (v == null ? '' : String(v)) : String(v ?? '')
        return (
          <div key={f.key} className={f.kind === 'list' ? 'sm:col-span-2' : ''}>
            <label htmlFor={id} className="block text-sm text-slate-400 mb-1">
              {f.label}{f.required && <span className="text-red-400"> *</span>}
            </label>
            <input
              id={id}
              type={f.kind === 'date' ? 'date' : f.kind === 'number' ? 'number' : 'text'}
              className={INPUT}
              placeholder={f.placeholder}
              value={value}
              onChange={e => {
                const raw = e.target.value
                if (f.kind === 'list') set(f.key, raw.split(',').map(s => s.trim()).filter(Boolean))
                else if (f.kind === 'number') set(f.key, raw === '' ? null : Number.parseInt(raw, 10))
                else set(f.key, raw)
              }}
            />
          </div>
        )
      }
    }
  }

  const noun = type.noun
  return (
    <Modal open={open} onClose={onClose} size="lg">
      <form onSubmit={e => { e.preventDefault(); void send(record ? 'PATCH' : 'POST') }}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">{record ? `Edit ${noun}: ${String(record.name)}` : `Add ${noun}`}</h2>
        </Modal.Header>
        <Modal.Body>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">{fields.map(input)}</div>
          {record && confirmRemove && (
            <div className="mt-4">
              <LinkedItemsSummary
                itemType={type.noun as 'domain' | 'certificate' | 'network'}
                itemId={record.id}
                heading={n => `Linked to ${n} item${n === 1 ? '' : 's'}. The links stay and show it as removed:`}
              />
            </div>
          )}
          {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
        </Modal.Body>
        <Modal.Footer>
          <div className="flex w-full items-center justify-between gap-3">
            <div>
              {record && !confirmRemove && (
                <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)}>Remove</Button>
              )}
              {record && confirmRemove && (
                <span className="flex items-center gap-2 text-sm text-slate-300">
                  Remove this {noun} from the list?
                  <Button type="button" variant="danger" size="sm" isLoading={saving} onClick={() => void send('DELETE')}>Yes, remove</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>No</Button>
                </span>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
              <Button type="submit" isLoading={saving}>{record ? 'Save' : `Add ${noun}`}</Button>
            </div>
          </div>
        </Modal.Footer>
      </form>
    </Modal>
  )
}
