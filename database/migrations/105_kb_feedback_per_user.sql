-- Migration 105: "Was this article helpful?" is one vote per signed-in person.
--
-- kb_article_feedback was built for the anonymous public knowledge base, where
-- a voter is told apart by IP address and browser. Inside the portal that
-- merges colleagues behind one office address into a single voter. Portal votes
-- now carry the user, one per person per article, and can be changed.
--
-- Anonymous public-KB votes keep user_id NULL and their session-based rule.
-- Idempotent.

ALTER TABLE public.kb_article_feedback
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_article_feedback_article_user
  ON public.kb_article_feedback (article_id, user_id)
  WHERE user_id IS NOT NULL;
