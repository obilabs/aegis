-- Migration 101: themes.
--
-- Aegis offers the shared ObiLabs themes (@obilabs/ui-foundation). What a
-- person sees is two choices:
--   * the THEME, an accent colour chosen by an administrator for the whole
--     organisation: a built-in one (Helios, Aegis) or one of the
--     organisation's own, kept in ui_themes;
--   * the MODE, light, dark or "system" (match the device), chosen by each
--     person and kept on their user row. NULL means they have not chosen,
--     and the Aegis default (dark) applies.
--
-- The same rules are checked in the API (validateCustomTheme from the shared
-- package, which also refuses colours that are hard to read in light or dark
-- mode). The CHECKs here keep anything that bypasses the API from storing a
-- value the theme switcher would refuse.

CREATE TABLE IF NOT EXISTS public.ui_themes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    theme_key text NOT NULL CHECK (theme_key ~ '^custom-[a-z0-9-]{1,40}$'),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
    accent text NOT NULL CHECK (accent ~ '^#[0-9a-f]{6}$'),
    created_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    deleted_at timestamp with time zone,
    UNIQUE (organization_id, theme_key)
);

-- Two live themes may not share a name; a removed theme frees its name.
CREATE UNIQUE INDEX IF NOT EXISTS ui_themes_live_name
    ON public.ui_themes (organization_id, lower(name))
    WHERE deleted_at IS NULL;

-- The organisation's theme. No row means the Aegis default.
CREATE TABLE IF NOT EXISTS public.ui_theme_settings (
    organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
    theme_key text NOT NULL CHECK (theme_key IN ('helios', 'aegis') OR theme_key ~ '^custom-[a-z0-9-]{1,40}$'),
    updated_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Each person's light / dark / system choice.
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS theme_mode text
    CHECK (theme_mode IS NULL OR theme_mode IN ('light', 'dark', 'system'));
