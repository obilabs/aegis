'use client'

/**
 * Groups: people groups (core groups) and asset groups, each assigned (members
 * picked by hand) or dynamic (members from rules). The built-in All staff group
 * is every staff person, kept current; it is read-only here.
 */
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { RULE_OPERATORS, VALUELESS_OPERATORS, ruleFields, type GroupKind } from '@/lib/group-fields'
import { apiAll, errorMessage, messageOf } from '@/lib/api-client'

interface Group {
  id: string
  name: string
  description: string | null
  membership_type: 'assigned' | 'dynamic'
  rule_logic: 'and' | 'or'
  member_count: number
  last_evaluated_at: string | null
  /** People groups (core group): the built-in group's key, e.g. all_staff. */
  builtin_key?: string | null
  /** Asset groups (Aegis): the built-in marker and the number of rules. */
  builtin?: string | null
  rule_count?: number
}

const isBuiltIn = (g: Group) => !!(g.builtin_key ?? g.builtin)

interface Rule {
  id: string
  field: string
  operator: string
  value: string | null
  sort_order: number
}

interface Member {
  person_id?: string
  person_name?: string
  person_type?: string
  /** People groups: from the people list, not the member row (core groupMember has neither). */
  email?: string | null
  department?: string | null
  asset_id?: string
  asset_name?: string
  asset_tag?: string | null
  status?: string | null
  type_name?: string | null
  membership_source: 'assigned' | 'dynamic'
}

interface Option { id: string; label: string }

const API: Record<GroupKind, string> = { people: '/api/v1/groups', asset: '/api/v1/asset-groups' }

interface PersonRow {
  id: string
  first_name: string | null
  last_name: string | null
  preferred_name: string | null
  email: string | null
  company_name: string | null
  department_name: string | null
}

const personLabel = (p: PersonRow) =>
  [p.preferred_name || p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || ''

const inputClass =
  'w-full px-3 py-2 text-sm bg-slate-800 border border-slate-700 rounded-lg text-slate-200 placeholder-slate-500 ' +
  'focus:outline-none focus:ring-2 focus:ring-brand-500/50'

async function errorOf(res: Response): Promise<string> {
  return errorMessage(await res.json().catch(() => null), `Request failed (${res.status})`)
}

function memberKey(kind: GroupKind, m: Member): string {
  return (kind === 'people' ? m.person_id : m.asset_id) ?? ''
}

function fieldLabel(kind: GroupKind, field: string) {
  return ruleFields(kind).find(f => f.value === field)?.label ?? field
}

function opLabel(op: string) {
  return RULE_OPERATORS.find(o => o.value === op)?.label ?? op
}

// ---------------------------------------------------------------------------

function GroupForm({ kind, group, onClose, onSaved }: {
  kind: GroupKind
  group: Group | null
  onClose: () => void
  onSaved: (g: Group) => void
}) {
  const [name, setName] = useState(group?.name ?? '')
  const [description, setDescription] = useState(group?.description ?? '')
  const [membershipType, setMembershipType] = useState<'assigned' | 'dynamic'>(group?.membership_type ?? 'dynamic')
  const [ruleLogic, setRuleLogic] = useState<'and' | 'or'>(group?.rule_logic ?? 'and')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async () => {
    setSaving(true)
    setError('')
    const res = await fetch(group ? `${API[kind]}/${group.id}` : API[kind], {
      method: group ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        description: description.trim() || null,
        membership_type: membershipType,
        rule_logic: ruleLogic,
      }),
    })
    setSaving(false)
    if (!res.ok) return setError(await errorOf(res))
    onSaved((await res.json()).data)
  }

  return (
    <Modal open onClose={onClose}>
      <Modal.Header>
        <h2 className="text-lg font-semibold text-slate-100">
          {group ? 'Edit group' : kind === 'people' ? 'New people group' : 'New asset group'}
        </h2>
      </Modal.Header>
      <Modal.Body className="space-y-4">
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div>
          <label htmlFor="group-name" className="block text-sm font-medium text-slate-300 mb-1.5">Name</label>
          <input id="group-name" className={inputClass} value={name} onChange={e => setName(e.target.value)}
            placeholder={kind === 'people' ? 'e.g. Engineering' : 'e.g. Windows laptops'} />
        </div>
        <div>
          <label htmlFor="group-description" className="block text-sm font-medium text-slate-300 mb-1.5">Description</label>
          <textarea id="group-description" className={inputClass} rows={2} value={description}
            onChange={e => setDescription(e.target.value)} />
        </div>
        <div>
          <span className="block text-sm font-medium text-slate-300 mb-1.5">Members</span>
          <div className="flex gap-2">
            <Button variant={membershipType === 'dynamic' ? 'primary' : 'secondary'} size="sm"
              onClick={() => setMembershipType('dynamic')}>From rules</Button>
            <Button variant={membershipType === 'assigned' ? 'primary' : 'secondary'} size="sm"
              onClick={() => setMembershipType('assigned')}>Picked by hand</Button>
          </div>
        </div>
        {membershipType === 'dynamic' && (
          <div>
            <span className="block text-sm font-medium text-slate-300 mb-1.5">Rules must</span>
            <div className="flex gap-2">
              <Button variant={ruleLogic === 'and' ? 'primary' : 'secondary'} size="sm" onClick={() => setRuleLogic('and')}>All match</Button>
              <Button variant={ruleLogic === 'or' ? 'primary' : 'secondary'} size="sm" onClick={() => setRuleLogic('or')}>Any match</Button>
            </div>
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button onClick={save} isLoading={saving} disabled={!name.trim()}>{group ? 'Save' : 'Create group'}</Button>
      </Modal.Footer>
    </Modal>
  )
}

// ---------------------------------------------------------------------------

function RuleForm({ kind, onAdd }: { kind: GroupKind; onAdd: (r: { field: string; operator: string; value: string | null }) => Promise<void> }) {
  const fields = ruleFields(kind)
  const [field, setField] = useState<string>(fields[0].value)
  const [operator, setOperator] = useState('equals')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const valueless = VALUELESS_OPERATORS.includes(operator)

  const add = async () => {
    setBusy(true)
    try {
      await onAdd({ field, operator, value: valueless ? null : value.trim() })
      setValue('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
      <select aria-label="Rule field" className={inputClass} value={field} onChange={e => setField(e.target.value)}>
        {fields.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
      </select>
      <select aria-label="Rule operator" className={inputClass} value={operator} onChange={e => setOperator(e.target.value)}>
        {RULE_OPERATORS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <input aria-label="Rule value" className={inputClass} value={value} disabled={valueless}
        placeholder={valueless ? 'No value needed' : 'Value'} onChange={e => setValue(e.target.value)} />
      <Button size="sm" onClick={add} isLoading={busy} disabled={!valueless && !value.trim()}>Add rule</Button>
    </div>
  )
}

// ---------------------------------------------------------------------------

function GroupDetail({ kind, group, onChanged, onEdit, onDelete }: {
  kind: GroupKind
  group: Group
  onChanged: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const [rules, setRules] = useState<Rule[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [options, setOptions] = useState<Option[] | null>(null)
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const builtIn = isBuiltIn(group)
  const dynamic = group.membership_type === 'dynamic'

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [r, m] = await Promise.all([
        apiAll<Rule>(`${API[kind]}/${group.id}/rules`),
        apiAll<Member>(`${API[kind]}/${group.id}/members`),
      ])
      setRules(r)
      if (kind === 'people') {
        // A member row names the person; email and department come from the people list.
        const people = new Map<string, PersonRow>()
        try {
          for (const p of await apiAll<PersonRow>('/api/v1/people')) people.set(p.id, p)
        } catch {
          // Not fatal: members show by name only.
        }
        setMembers(m.map(x => {
          const p = x.person_id ? people.get(x.person_id) : undefined
          return { ...x, email: p?.email ?? null, department: p?.department_name ?? null }
        }))
      } else {
        setMembers(m)
      }
    } catch (err) {
      setError(messageOf(err))
    }
    setLoading(false)
  }, [kind, group.id])

  useEffect(() => { setError(''); setNotice(''); setOptions(null); load() }, [load])

  const act = async (fn: () => Promise<Response>, message?: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    const res = await fn()
    setBusy(false)
    if (!res.ok) return setError(await errorOf(res))
    if (message) setNotice(message)
    await load()
    onChanged()
  }

  const evaluate = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    const res = await fetch(`${API[kind]}/${group.id}/evaluate`, { method: 'POST' })
    setBusy(false)
    if (!res.ok) return setError(await errorOf(res))
    const r = (await res.json()).data
    setNotice(`Rules applied: ${r.added} added, ${r.removed} removed, ${r.unchanged} unchanged`)
    await load()
    onChanged()
  }

  const addRule = async (rule: { field: string; operator: string; value: string | null }) => {
    await act(() => fetch(`${API[kind]}/${group.id}/rules`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rule),
    }), 'Rule added. Apply the rules to update the members.')
  }

  const openPicker = async () => {
    if (options) return
    const present = new Set(members.map(m => memberKey(kind, m)))
    if (kind === 'people') {
      const people = await apiAll<PersonRow>('/api/v1/people').catch(() => [] as PersonRow[])
      setOptions(people.filter(p => !present.has(p.id)).map(p => ({
        id: p.id, label: `${personLabel(p)}${p.company_name ? `, ${p.company_name}` : ''}${p.email ? ` (${p.email})` : ''}`,
      })))
      return
    }
    const assets = await apiAll<{ id: string; name: string; asset_tag?: string }>('/api/v1/assets').catch(() => [])
    setOptions(assets.filter((a: { id: string }) => !present.has(a.id)).map((a: { id: string; name: string; asset_tag?: string }) => ({
      id: a.id, label: `${a.name}${a.asset_tag ? ` (${a.asset_tag})` : ''}`,
    })))
  }

  const addMember = () => act(() => fetch(`${API[kind]}/${group.id}/members`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(kind === 'people' ? { person_id: pick } : { asset_id: pick }),
  })).then(() => { setPick(''); setOptions(null) })

  return (
    <div data-testid="group-detail" className="bg-slate-900 rounded-xl border border-slate-800 p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-slate-100">{group.name}</h2>
            {builtIn && <Badge tone="brand">Built in</Badge>}
            <Badge tone={dynamic ? 'purple' : 'blue'}>{dynamic ? 'From rules' : 'Picked by hand'}</Badge>
          </div>
          {group.description && <p className="text-sm text-slate-400 mt-1">{group.description}</p>}
        </div>
        {!builtIn && (
          <div className="flex gap-2">
            {dynamic && <Button size="sm" variant="secondary" onClick={evaluate} isLoading={busy}>Apply rules now</Button>}
            <Button size="sm" variant="secondary" onClick={onEdit}>Edit</Button>
            <Button size="sm" variant="danger" onClick={onDelete}>Delete</Button>
          </div>
        )}
      </div>

      {builtIn && (
        <p className="text-sm text-slate-400 bg-slate-800/60 border border-slate-700 rounded-lg p-3">
          Everyone who works here (every staff person who has not been deleted) is in this group, kept current
          automatically. External contacts, including people who signed themselves up from outside your
          organization&apos;s domains, are never in it. Choose it as a knowledge base article&apos;s audience for
          articles every employee may read. It cannot be renamed or deleted.
        </p>
      )}

      {error && <p className="text-sm text-red-400">{error}</p>}
      {notice && <p className="text-sm text-emerald-400">{notice}</p>}

      {dynamic && !builtIn && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-200">
            Rules <span className="text-slate-500 font-normal">({group.rule_logic === 'and' ? 'all must match' : 'any may match'})</span>
          </h3>
          {rules.length === 0 && !loading && <p className="text-sm text-slate-500">No rules yet: the group has no members.</p>}
          <ul className="space-y-2">
            {rules.map(r => (
              <li key={r.id} className="flex items-center justify-between gap-2 text-sm bg-slate-800/60 border border-slate-700 rounded-lg px-3 py-2">
                <span className="text-slate-300">
                  {fieldLabel(kind, r.field)} <span className="text-slate-500">{opLabel(r.operator)}</span> {r.value ?? ''}
                </span>
                <Button size="sm" variant="ghost" onClick={() => act(() => fetch(`${API[kind]}/${group.id}/rules/${r.id}`, { method: 'DELETE' }))}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <RuleForm kind={kind} onAdd={addRule} />
        </section>
      )}

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-200">Members ({members.length})</h3>
        {!dynamic && !builtIn && (
          <div className="flex gap-2">
            <select aria-label="Member to add" className={inputClass} value={pick} onFocus={openPicker} onClick={openPicker}
              onChange={e => setPick(e.target.value)}>
              <option value="">{kind === 'people' ? 'Choose a person to add' : 'Choose an asset to add'}</option>
              {(options ?? []).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <Button size="sm" onClick={addMember} disabled={!pick} isLoading={busy}>Add</Button>
          </div>
        )}
        {loading ? (
          <p className="text-sm text-slate-500">Loading...</p>
        ) : members.length === 0 ? (
          <p className="text-sm text-slate-500">No members.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {members.map(m => (
              <li key={memberKey(kind, m)} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="text-slate-300 min-w-0 truncate">
                  {kind === 'people'
                    ? <>{m.person_name}{m.email ? <span className="text-slate-500"> {m.email}</span> : null}{m.department ? <span className="text-slate-500">, {m.department}</span> : null}</>
                    : <>{m.asset_name}{m.asset_tag ? <span className="text-slate-500"> {m.asset_tag}</span> : null}{m.type_name ? <span className="text-slate-500">, {m.type_name}</span> : null}</>}
                </span>
                <span className="flex items-center gap-2">
                  {kind === 'people' && m.person_type === 'contact' && <Badge tone="amber">Contact</Badge>}
                  {!builtIn && <Badge tone={m.membership_source === 'dynamic' ? 'purple' : 'blue'}>{m.membership_source === 'dynamic' ? 'Rule' : 'Added'}</Badge>}
                  {!dynamic && !builtIn && (
                    <Button size="sm" variant="ghost"
                      onClick={() => act(() => fetch(`${API[kind]}/${group.id}/members/${memberKey(kind, m)}`, { method: 'DELETE' }))}>
                      Remove
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

// ---------------------------------------------------------------------------

export default function GroupsPage() {
  const [kind, setKind] = useState<GroupKind>('people')
  const [groups, setGroups] = useState<Group[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<Group | 'new' | null>(null)
  const [deleting, setDeleting] = useState<Group | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setGroups(await apiAll<Group>(API[kind]))
      setError('')
    } catch (err) {
      setGroups([])
      setError(messageOf(err))
    }
    setLoading(false)
  }, [kind])

  useEffect(() => { setSelectedId(null); load() }, [load])

  const selected = groups.find(g => g.id === selectedId) ?? null

  const confirmDelete = async () => {
    if (!deleting) return
    setBusy(true)
    const res = await fetch(`${API[kind]}/${deleting.id}`, { method: 'DELETE' })
    setBusy(false)
    if (!res.ok) return setDeleteError(await errorOf(res))
    setDeleting(null)
    setSelectedId(null)
    load()
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">Groups</h1>
          <p className="text-slate-400 mt-1">People and assets, picked by hand or kept current by rules</p>
        </div>
        <Button onClick={() => setEditing('new')}>{kind === 'people' ? 'New people group' : 'New asset group'}</Button>
      </div>

      <div className="flex gap-2">
        <Button variant={kind === 'people' ? 'primary' : 'secondary'} size="sm" onClick={() => setKind('people')}>People groups</Button>
        <Button variant={kind === 'asset' ? 'primary' : 'secondary'} size="sm" onClick={() => setKind('asset')}>Asset groups</Button>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-2">
          {loading ? (
            <p className="text-sm text-slate-500">Loading...</p>
          ) : groups.length === 0 ? (
            <p className="text-sm text-slate-500">No groups yet.</p>
          ) : groups.map(g => (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedId(g.id)}
              className={`w-full text-left rounded-lg border px-4 py-3 transition-colors ${
                g.id === selectedId ? 'border-brand-500/50 bg-brand-500/10' : 'border-slate-800 bg-slate-900 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-100 truncate">{g.name}</span>
                {isBuiltIn(g) && <Badge tone="brand">Built in</Badge>}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {g.member_count} {g.member_count === 1 ? 'member' : 'members'}
                {g.membership_type === 'dynamic' && !isBuiltIn(g) && g.rule_count !== undefined ? `, ${g.rule_count} ${g.rule_count === 1 ? 'rule' : 'rules'}` : ''}
              </div>
            </button>
          ))}
        </div>
        <div className="lg:col-span-2">
          {selected ? (
            <GroupDetail
              kind={kind}
              group={selected}
              onChanged={load}
              onEdit={() => setEditing(selected)}
              onDelete={() => { setDeleteError(''); setDeleting(selected) }}
            />
          ) : (
            <p className="text-sm text-slate-500">Choose a group to see its rules and members.</p>
          )}
        </div>
      </div>

      {editing && (
        <GroupForm
          kind={kind}
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(g) => { setEditing(null); setSelectedId(g.id); load() }}
        />
      )}

      <Modal open={!!deleting} onClose={() => setDeleting(null)} size="sm" closeOnBackdrop={false}>
        <Modal.Header><h2 className="text-lg font-semibold text-slate-100">Delete {deleting?.name}?</h2></Modal.Header>
        <Modal.Body className="space-y-2">
          <p className="text-sm text-slate-400">
            The group and its rules are deleted. Each member&apos;s removal is recorded in the activity log.
          </p>
          {deleteError && <p className="text-sm text-red-400">{deleteError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="danger" onClick={confirmDelete} isLoading={busy}>Delete</Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
