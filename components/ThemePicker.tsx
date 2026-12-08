'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  PRODUCT_DEFAULTS,
  applyModePreference,
  applyTheme,
  currentModePreference,
  isThemeId,
  type CustomTheme,
  type ModePreference,
} from '@obilabs/ui-foundation'
import { ModePreferenceField } from '@obilabs/ui-foundation/react'

const AEGIS = PRODUCT_DEFAULTS.aegis

interface ThemeState {
  themes: CustomTheme[]
  organization_theme: string
  mode: ModePreference | null
  can_manage: boolean
}

/** Show the organisation's theme, given its key and its own themes. */
export function applyOrganizationTheme(key: string, themes: CustomTheme[]): void {
  const custom = themes.find((t) => t.id === key)
  applyTheme(custom ?? (isThemeId(key) ? key : AEGIS.theme))
}

/**
 * Mounted once in the portal: loads the organisation's theme and this
 * person's light / dark choice from the server and applies both. The boot
 * script has already painted what this browser saw last time.
 */
export function ThemeSync() {
  useEffect(() => {
    fetch('/api/portal/themes')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ThemeState | null) => {
        if (!data) return
        applyOrganizationTheme(data.organization_theme, data.themes)
        applyModePreference(data.mode, AEGIS.mode)
      })
      .catch(() => {})
  }, [])
  return null
}

/**
 * The appearance choice in the user menu: light, dark or match my device,
 * saved on the person's account. Administrators also get a link to the
 * organisation's themes.
 */
export function ThemePicker({ onNavigate }: { onNavigate?: () => void }) {
  const [mode, setMode] = useState<ModePreference>(AEGIS.mode)
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setMode(currentModePreference() ?? AEGIS.mode)
    fetch('/api/portal/themes')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ThemeState | null) => {
        if (!data) return
        setCanManage(data.can_manage)
        setMode(data.mode ?? AEGIS.mode)
      })
      .catch(() => {})
  }, [])

  const choose = async (next: ModePreference) => {
    setMode(next)
    setError(null)
    applyModePreference(next, AEGIS.mode)
    const res = await fetch('/api/portal/themes/mode', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: next }),
    }).catch(() => null)
    if (!res?.ok) setError('Shown here, but not saved to your account. Try again later.')
  }

  return (
    <div className="px-4 py-3 border-b border-slate-700">
      <ModePreferenceField value={mode} onChange={choose} />
      {error && <p className="mt-2 text-xs text-amber-300">{error}</p>}
      {canManage && (
        <Link
          href="/portal/settings/themes"
          onClick={onNavigate}
          className="mt-2 inline-block text-xs text-brand-400 hover:text-brand-300"
        >
          Organisation theme
        </Link>
      )}
    </div>
  )
}
