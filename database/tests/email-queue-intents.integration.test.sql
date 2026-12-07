-- Integration test: migration 101 clears stored email bodies and is re-runnable.
--
-- Run from the repo root after the schema is built (CI does this):
--   psql -v ON_ERROR_STOP=1 -f database/tests/email-queue-intents.integration.test.sql
--
-- Before 101, every queued email was written twice with its rendered body: to
-- the `email_queue` table and to the data of a job on the pg-boss queue
-- `email`. This seeds both the way the old code did, runs the migration
-- again, and checks that no body is left, that rows still waiting are marked
-- as not sent, that the queue controls exist with their defaults, and that a
-- second run changes nothing.
--
-- The migration has its own BEGIN/COMMIT, so this file cannot wrap it in a
-- rollback. It removes what it added at the end. It creates a stand-in
-- `pgboss.job` only when pg-boss has not created its schema (CI); on a
-- database where pg-boss already runs it leaves that table alone and skips the
-- pg-boss checks.

\set ON_ERROR_STOP on
\set VERBOSITY terse

-- ---------------------------------------------------------------------------
-- Seed
-- ---------------------------------------------------------------------------

CREATE TEMP TABLE eqi_state AS
  SELECT to_regclass('pgboss.job') IS NULL AS fake_pgboss;

DO $$
BEGIN
  IF (SELECT fake_pgboss FROM eqi_state) THEN
    CREATE SCHEMA IF NOT EXISTS pgboss;
    CREATE TABLE pgboss.job (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      data jsonb,
      state text NOT NULL DEFAULT 'created',
      completed_on timestamptz
    );
  END IF;
END $$;

INSERT INTO organizations (name) VALUES ('email queue intents test org');

INSERT INTO email_queue (organization_id, to_email, subject, body_html, body_text, status)
SELECT id, 'eqi-pending@example.com', 'Password Reset Code', '<p>Your code is 482913</p>', 'Your code is 482913', 'pending'
  FROM organizations WHERE name = 'email queue intents test org';

INSERT INTO email_queue (organization_id, to_email, subject, body_html, status, sent_at)
SELECT id, 'eqi-sent@example.com', 'Ticket updated', '<p>Ticket updated</p>', 'sent', NOW()
  FROM organizations WHERE name = 'email queue intents test org';

DO $$
BEGIN
  IF (SELECT fake_pgboss FROM eqi_state) THEN
    INSERT INTO pgboss.job (name, data, state) VALUES
      ('email', '{"to":"eqi-waiting@example.com","subject":"Code","html":"<p>482913</p>","text":"482913"}', 'created'),
      ('email', '{"to":"eqi-done@example.com","subject":"Done","html":"<p>done</p>"}', 'completed'),
      ('aegis-email', '{"to":"eqi-new@example.com","purpose":"ticket_notification"}', 'created');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Run the migration (again: CI already applied it to the empty schema)
-- ---------------------------------------------------------------------------

\ir ../migrations/101_email_queue_intents.sql

-- ---------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  n int;
BEGIN
  -- T01: no body is left in email_queue.
  SELECT count(*) INTO n FROM email_queue WHERE body_html IS NOT NULL OR body_text IS NOT NULL;
  IF n <> 0 THEN RAISE EXCEPTION 'T01: % email_queue rows still hold a body', n; END IF;

  -- T02: a row that was waiting is marked as not sent; a sent row stays sent.
  SELECT count(*) INTO n FROM email_queue
   WHERE to_email = 'eqi-pending@example.com' AND status = 'failed' AND last_error LIKE 'Not sent:%';
  IF n <> 1 THEN RAISE EXCEPTION 'T02: the waiting row was not marked as not sent'; END IF;
  SELECT count(*) INTO n FROM email_queue WHERE to_email = 'eqi-sent@example.com' AND status = 'sent';
  IF n <> 1 THEN RAISE EXCEPTION 'T02: the sent row changed status'; END IF;

  -- T03: the queue controls exist with their defaults.
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_name = 'email_settings'
     AND column_name IN ('queue_paused', 'queue_paused_at', 'queue_rate_per_minute');
  IF n <> 3 THEN RAISE EXCEPTION 'T03: expected 3 queue columns on email_settings, found %', n; END IF;
  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_name = 'email_settings' AND column_name = 'queue_rate_per_minute' AND column_default = '30';
  IF n <> 1 THEN RAISE EXCEPTION 'T03: queue_rate_per_minute should default to 30'; END IF;

  -- T04: old pg-boss jobs hold no body; waiting ones are cancelled; the new queue is untouched.
  IF (SELECT fake_pgboss FROM eqi_state) THEN
    SELECT count(*) INTO n FROM pgboss.job WHERE name = 'email' AND (data ? 'html' OR data ? 'text');
    IF n <> 0 THEN RAISE EXCEPTION 'T04: % old pg-boss jobs still hold a body', n; END IF;
    SELECT count(*) INTO n FROM pgboss.job
     WHERE name = 'email' AND data->>'to' = 'eqi-waiting@example.com' AND state = 'cancelled' AND completed_on IS NOT NULL;
    IF n <> 1 THEN RAISE EXCEPTION 'T04: the waiting old job was not cancelled'; END IF;
    SELECT count(*) INTO n FROM pgboss.job WHERE name = 'email' AND data->>'to' = 'eqi-done@example.com' AND state = 'completed';
    IF n <> 1 THEN RAISE EXCEPTION 'T04: a finished old job changed state'; END IF;
    SELECT count(*) INTO n FROM pgboss.job WHERE name = 'aegis-email' AND state = 'created' AND data ? 'purpose';
    IF n <> 1 THEN RAISE EXCEPTION 'T04: a job on the new queue was touched'; END IF;
  ELSE
    RAISE NOTICE 'T04 skipped: pg-boss already runs on this database';
  END IF;

  RAISE NOTICE 'email-queue-intents: T01-T04 passed';
END $$;

-- T05: a third run is a no-op and does not fail.
\ir ../migrations/101_email_queue_intents.sql

-- ---------------------------------------------------------------------------
-- Clean up
-- ---------------------------------------------------------------------------

DELETE FROM email_queue WHERE to_email IN ('eqi-pending@example.com', 'eqi-sent@example.com');
DO $$
BEGIN
  DELETE FROM organizations WHERE name = 'email queue intents test org';
EXCEPTION WHEN others THEN
  RAISE NOTICE 'test organization left in place: %', SQLERRM;
END $$;

DO $$
BEGIN
  IF (SELECT fake_pgboss FROM eqi_state) THEN
    DROP TABLE pgboss.job;
    DROP SCHEMA pgboss;
  END IF;
END $$;
