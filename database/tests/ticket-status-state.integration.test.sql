-- Integration test: a ticket status's state has one source (migration 104).
--
-- base_status is the state (open, pending, closed). mapped_state and is_closed
-- repeat it for older readers; a trigger derives them. Before 104 nothing did,
-- and every built-in status read as 'open' in the ticket summary report.
--
-- Self-sufficient: creates its own organisation. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  org uuid;
  sid uuid;
  ms text;
  closed boolean;
  bad int;
BEGIN
  INSERT INTO organizations (name) VALUES ('Status state test')
  RETURNING id INTO org;

  -- T01: the built-in statuses come out consistent.
  PERFORM initialize_ticket_statuses(org);
  SELECT count(*) INTO bad FROM ticket_statuses
   WHERE organization_id = org
     AND (mapped_state IS DISTINCT FROM base_status::text OR is_closed IS DISTINCT FROM (base_status::text = 'closed'));
  IF bad > 0 THEN RAISE EXCEPTION 'T01: % built-in statuses disagree with base_status', bad; END IF;
  IF NOT EXISTS (SELECT 1 FROM ticket_statuses WHERE organization_id = org AND mapped_state = 'closed') THEN
    RAISE EXCEPTION 'T01: no built-in status maps to closed';
  END IF;

  -- T02: an insert that says nothing about the derived columns gets them right.
  INSERT INTO ticket_statuses (organization_id, name, base_status)
  VALUES (org, 'Waiting on parts', 'pending') RETURNING id INTO sid;
  SELECT mapped_state, is_closed INTO ms, closed FROM ticket_statuses WHERE id = sid;
  IF ms <> 'pending' OR closed THEN RAISE EXCEPTION 'T02: got % / %', ms, closed; END IF;

  -- T03: changing base_status moves both; a contradictory write is overridden.
  UPDATE ticket_statuses SET base_status = 'closed', mapped_state = 'open', is_closed = false WHERE id = sid;
  SELECT mapped_state, is_closed INTO ms, closed FROM ticket_statuses WHERE id = sid;
  IF ms <> 'closed' OR NOT closed THEN RAISE EXCEPTION 'T03: got % / %', ms, closed; END IF;

  RAISE NOTICE 'ticket-status-state: all checks passed';
END $$;

ROLLBACK;
