-- Integration test: AI prompt history is append-only (migration 106).
--
-- Every save, reset and restore of an AI prompt is a new row in
-- ai_prompt_versions. Rewriting or deleting history must fail loudly, and a
-- row must say plainly whether it is a custom text or "our default".
--
-- Self-sufficient. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  vid uuid;
  h char(64) := repeat('a', 64);
  refused boolean;
BEGIN
  INSERT INTO ai_prompt_versions (prompt_key, instructions, default_hash, action)
  VALUES ('support_chat', 'Answer briefly.', h, 'saved') RETURNING id INTO vid;

  -- T01: an UPDATE is refused.
  refused := false;
  BEGIN
    UPDATE ai_prompt_versions SET instructions = 'rewritten' WHERE id = vid;
  EXCEPTION WHEN integrity_constraint_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T01: UPDATE of a prompt version was allowed'; END IF;

  -- T02: a DELETE is refused.
  refused := false;
  BEGIN
    DELETE FROM ai_prompt_versions WHERE id = vid;
  EXCEPTION WHEN integrity_constraint_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T02: DELETE of a prompt version was allowed'; END IF;

  -- T03: TRUNCATE is refused.
  refused := false;
  BEGIN
    TRUNCATE ai_prompt_versions;
  EXCEPTION WHEN integrity_constraint_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T03: TRUNCATE of prompt history was allowed'; END IF;

  -- T04: a reset carries no text, and only a reset may.
  refused := false;
  BEGIN
    INSERT INTO ai_prompt_versions (prompt_key, instructions, default_hash, action)
    VALUES ('support_chat', 'text', h, 'reset');
  EXCEPTION WHEN check_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T04: a reset row with text was allowed'; END IF;

  refused := false;
  BEGIN
    INSERT INTO ai_prompt_versions (prompt_key, instructions, default_hash, action)
    VALUES ('support_chat', NULL, h, 'saved');
  EXCEPTION WHEN check_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T04: a saved row without text was allowed'; END IF;

  -- T05: blank text is refused.
  refused := false;
  BEGIN
    INSERT INTO ai_prompt_versions (prompt_key, instructions, default_hash, action)
    VALUES ('support_chat', '   ', h, 'saved');
  EXCEPTION WHEN check_violation THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'T05: a blank prompt was allowed'; END IF;

  -- T06: a reset row is accepted.
  INSERT INTO ai_prompt_versions (prompt_key, instructions, default_hash, action)
  VALUES ('support_chat', NULL, h, 'reset');

  RAISE NOTICE 'ai-prompt-versions: 6 checks passed';
END;
$$;

ROLLBACK;
