'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  PRODUCT_DEFAULT_THEME,
  THEMES,
  applyTheme,
  currentTheme,
  type CustomTheme,
  type ThemeChoice,
} from '@obilabs/ui-foundation'
import { ThemeSwatch } from '@obilabs/ui-foundation/react'

/**
 * Theme choice for this browser: the built-in themes every ObiLabs product
 * offers, then the organisation's own. Aegis Dark is the default.
 */
export function ThemePicker({ onNavigate }: { onNavigate?: () => void }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [custom, setCustom] = useState<CustomTheme[]>([])
  const [canManage, setCanManage] = useState(false)

  useEffect(() => {
    const now = currentTheme()
    setSelected(now)
    fetch('/api/portal/themes')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { themes: CustomTheme[]; can_manage: boolean } | null) => {
        if (!data) return
        setCustom(data.themes)
        setCanManage(data.can_manage)
        // Keep a chosen custom theme in step with the stored one: re-apply
        // it if an admin changed it, fall back to the default if removed.
        if (now?.startsWith('custom-')) {
          const match = data.themes.find((t) => t.id === now)
          const next: ThemeChoice = match ?? PRODUCT_DEFAULT_THEME.aegis
          applyTheme(next)
          setSelected(typeof next === 'string' ? next : next.id)
        }
      })
      .catch(() => {})
  }, [])

  const pick = (choice: ThemeChoice) => {
    applyTheme(choice)
    setSelected(typeof choice === 'string' ? choice : choice.id)
  }

  const option = (key: string, label: string, choice: ThemeChoice) => {
    const active = selected === key
    return (
      <button
        key={key}
        type="button"
        role="radio"
        aria-checked={active}
        onClick={() => pick(choice)}
        className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs text-left ${
          active ? 'border-brand-500 text-slate-100' : 'border-slate-700 text-slate-300 hover:bg-slate-700'
        }`}
      >
        <ThemeSwatch choice={choice} />
        <span className="truncate">{label}</span>
      </button>
    )
  }

  return (
    <div className="px-4 py-3 border-b border-slate-700" role="radiogroup" aria-label="Theme">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-400 mb-2">Theme</p>
      <div className="grid grid-cols-1 gap-1">
        {THEMES.map((t) => option(t.id, t.name, t.id))}
        {custom.map((t) => option(t.id, t.name, t))}
      </div>
      {canManage && (
        <Link
          href="/portal/settings/themes"
          onClick={onNavigate}
          className="mt-2 inline-block text-xs text-brand-400 hover:text-brand-300"
        >
          Manage themes
        </Link>
      )}
    </div>
  )
}
