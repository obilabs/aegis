-- Migration 103: importing a knowledge base from another system (BookStack first).
--
-- 1. kb_images: images that belong to knowledge-base articles. Unlike
--    public_assets (served to anyone with the link), these are served by
--    /api/kb/images/{id}, which shows an image only to someone who can read an
--    article that contains it. Imported pages often hold internal material
--    (network maps, server set-ups), so their images must not be public.
-- 2. kb_import_runs: one row per import, with its progress and outcome.
-- 3. kb_import_items: what each source item became, so running the import
--    again adds what is new and updates what changed at the source, instead of
--    making copies. An article edited in Aegis after it was imported is never
--    overwritten (its updated_at is later than imported_at).
--
-- Additive and idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS public.kb_images (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    storage_key text NOT NULL UNIQUE,
    file_name character varying(255) NOT NULL,
    content_type character varying(100) NOT NULL,
    size_bytes integer NOT NULL,
    source_url text,
    created_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_kb_images_org ON public.kb_images (organization_id);

CREATE TABLE IF NOT EXISTS public.kb_import_runs (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    source character varying(30) NOT NULL,
    source_url text NOT NULL,
    source_version character varying(50),
    visibility character varying(20) NOT NULL,
    status character varying(20) NOT NULL DEFAULT 'running',
    counts jsonb NOT NULL DEFAULT '{}'::jsonb,
    problems jsonb NOT NULL DEFAULT '[]'::jsonb,
    error text,
    started_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    started_at timestamp with time zone NOT NULL DEFAULT now(),
    finished_at timestamp with time zone,
    CONSTRAINT kb_import_runs_status_chk CHECK (status IN ('running', 'done', 'failed'))
);
CREATE INDEX IF NOT EXISTS idx_kb_import_runs_org ON public.kb_import_runs (organization_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.kb_import_items (
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
    source character varying(30) NOT NULL,
    source_url text NOT NULL,
    source_type character varying(20) NOT NULL,
    source_id character varying(100) NOT NULL,
    target_type character varying(20) NOT NULL,
    target_id uuid NOT NULL,
    source_updated_at timestamp with time zone,
    imported_at timestamp with time zone NOT NULL DEFAULT now(),
    run_id uuid REFERENCES public.kb_import_runs(id) ON DELETE RESTRICT,
    PRIMARY KEY (organization_id, source, source_url, source_type, source_id)
);

COMMIT;
