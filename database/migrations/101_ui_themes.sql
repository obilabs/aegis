-- Migration 101: custom themes.
--
-- Aegis offers the shared ObiLabs themes (@obilabs/ui-foundation): Helios and
-- Aegis, light and dark. Those are fixed. This table holds the organisation's
-- own themes: a name, a light or dark base and one accent colour. An admin
-- adds, edits and removes them; every signed-in person can pick one.
--
-- The same rules are checked in the API (validateCustomTheme from the shared
-- package, which also refuses colours that make text hard to read). The CHECKs
-- here keep anything that bypasses the API from storing a value the theme
-- switcher would refuse.

CREATE TABLE IF NOT EXISTS public.ui_themes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    theme_key text NOT NULL CHECK (theme_key ~ '^custom-[a-z0-9-]{1,40}$'),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
    mode text NOT NULL CHECK (mode IN ('light', 'dark')),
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
