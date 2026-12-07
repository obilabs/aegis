-- Migration 101: the email queue stores intents, not messages.
--
-- The outgoing email queue now comes from @obilabs/email (shared with
-- Helios). A queued email holds what it is for (the purpose, the recipient,
-- the ticket or reply id) and the message is built when it is sent. The
-- pg-boss job (queue `aegis-email`) is the record of each email: its state,
-- attempts and last error.
--
-- What this migration does:
--
--   1. Adds the queue's pause switch and per-minute sending limit to
--      email_settings (same columns and defaults as Helios).
--   2. Clears the message bodies kept in the old `email_queue` table, which
--      the app no longer writes, and marks rows that were still waiting as not
--      sent, so nothing reads as pending forever.
--   3. Removes the message bodies from jobs on the old pg-boss queue `email`,
--      which no worker reads any more, and cancels the ones still waiting.
--      Emails waiting at upgrade time are therefore not sent.
--
-- Additive: no table or column is dropped. Re-runnable: every step is a
-- no-op the second time.

BEGIN;

-- 1. Pause switch and sending limit -------------------------------------------

ALTER TABLE email_settings ADD COLUMN IF NOT EXISTS queue_paused BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE email_settings ADD COLUMN IF NOT EXISTS queue_paused_at TIMESTAMPTZ;
ALTER TABLE email_settings ADD COLUMN IF NOT EXISTS queue_rate_per_minute INTEGER NOT NULL DEFAULT 30;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'email_settings_queue_rate_chk'
  ) THEN
    ALTER TABLE email_settings
      ADD CONSTRAINT email_settings_queue_rate_chk
      CHECK (queue_rate_per_minute BETWEEN 1 AND 600);
  END IF;
END $$;

-- 2. The old email_queue table --------------------------------------------------

UPDATE email_queue
   SET body_html = NULL,
       body_text = NULL,
       updated_at = NOW()
 WHERE body_html IS NOT NULL
    OR body_text IS NOT NULL;

UPDATE email_queue
   SET status = 'failed',
       last_error = 'Not sent: the email queue was replaced at upgrade.',
       next_retry_at = NULL,
       updated_at = NOW()
 WHERE status IN ('pending', 'sending');

COMMENT ON TABLE email_queue IS
  'Legacy. No longer written by the app since migration 101; the pg-boss queue aegis-email is the record of outgoing email.';

-- 3. Jobs on the old pg-boss queue `email` ----------------------------------------
-- pg-boss creates its schema at runtime, so it may not exist yet.

DO $$
BEGIN
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    UPDATE pgboss.job
       SET data = data - 'html' - 'text'
     WHERE name = 'email'
       AND (data ? 'html' OR data ? 'text');

    UPDATE pgboss.job
       SET state = 'cancelled',
           completed_on = NOW()
     WHERE name = 'email'
       AND state IN ('created', 'retry');
  END IF;
END $$;

COMMIT;
