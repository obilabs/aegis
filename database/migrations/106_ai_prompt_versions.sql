-- 106_ai_prompt_versions.sql
--
-- Editable AI prompts, with every version kept.
--
-- The prompts themselves (names, our defaults, the fixed part Aegis always
-- adds) live in code: lib/ai-prompts.ts. This table holds only what an
-- organization chose, as an append-only history:
--
--   * one row per save, reset or restore;
--   * the latest row for a prompt_key is what the AI uses;
--   * instructions IS NULL means "use our default" (that is what Reset
--     writes), so an organization on the default picks up a better default in
--     the next release without anyone copying text;
--   * default_hash is the sha256 of our default at the time of the save, so
--     the page can say "our default has changed since you edited this".
--
-- History is never rewritten: UPDATE, DELETE and TRUNCATE raise, the same
-- shape as audit_log (099). Restoring an old version appends a new row.
--
-- Replaces three hooks nothing could set (no screen or API wrote them):
-- site_settings 'ai_system_prompt', ai_models.system_prompt and
-- ai_presets.system_prompt. A value an install put there by hand is carried
-- over below as the first version of the matching prompt; the columns stay
-- (no data is dropped) but the application no longer reads them.

CREATE TABLE IF NOT EXISTS public.ai_prompt_versions (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    prompt_key character varying(50) NOT NULL,
    instructions text,
    default_hash character(64) NOT NULL,
    action character varying(20) NOT NULL,
    restored_from uuid REFERENCES public.ai_prompt_versions(id) ON DELETE RESTRICT,
    -- NULL only for the carry-over rows written by this migration.
    created_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_prompt_versions_action_check
      CHECK (action IN ('saved', 'reset', 'restored', 'carried_over')),
    CONSTRAINT ai_prompt_versions_length_check
      CHECK (instructions IS NULL OR (length(btrim(instructions)) BETWEEN 1 AND 20000)),
    CONSTRAINT ai_prompt_versions_reset_check
      CHECK ((action = 'reset') = (instructions IS NULL))
);

CREATE INDEX IF NOT EXISTS ai_prompt_versions_key_created_idx
  ON public.ai_prompt_versions (prompt_key, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.ai_prompt_versions_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ai_prompt_versions is append-only: % refused', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_ai_prompt_versions_immutable ON public.ai_prompt_versions;
CREATE TRIGGER trg_ai_prompt_versions_immutable
  BEFORE UPDATE OR DELETE ON public.ai_prompt_versions
  FOR EACH ROW EXECUTE FUNCTION public.ai_prompt_versions_immutable();

DROP TRIGGER IF EXISTS trg_ai_prompt_versions_no_truncate ON public.ai_prompt_versions;
CREATE TRIGGER trg_ai_prompt_versions_no_truncate
  BEFORE TRUNCATE ON public.ai_prompt_versions
  FOR EACH STATEMENT EXECUTE FUNCTION public.ai_prompt_versions_immutable();

-- Carry over a support chat prompt set by hand, once. The hash is of an
-- empty string: we cannot know which default it was written against, so the
-- page will say the default has changed, which is the honest answer.
INSERT INTO public.ai_prompt_versions (prompt_key, instructions, default_hash, action)
SELECT 'support_chat', s.value, encode(sha256(''::bytea), 'hex'), 'carried_over'
FROM public.site_settings s
WHERE s.key = 'ai_system_prompt'
  AND s.value IS NOT NULL AND length(btrim(s.value)) BETWEEN 1 AND 20000
  AND NOT EXISTS (SELECT 1 FROM public.ai_prompt_versions WHERE prompt_key = 'support_chat');

INSERT INTO public.ai_prompt_versions (prompt_key, instructions, default_hash, action)
SELECT 'support_chat', m.system_prompt, encode(sha256(''::bytea), 'hex'), 'carried_over'
FROM public.ai_models m
WHERE m.system_prompt IS NOT NULL AND length(btrim(m.system_prompt)) BETWEEN 1 AND 20000
  AND NOT EXISTS (SELECT 1 FROM public.ai_prompt_versions WHERE prompt_key = 'support_chat')
ORDER BY m.is_default DESC, m.created_at
LIMIT 1;
