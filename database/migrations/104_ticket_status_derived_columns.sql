-- Migration 104: one source for a ticket status's state.
--
-- A ticket status's state is base_status (open, pending or closed). Two older
-- columns repeat it: mapped_state (read by the ticket_status_summary view) and
-- is_closed. Nothing kept them in step: initialize_ticket_statuses() never set
-- mapped_state, so every built-in status was 'open' there and the ticket
-- summary report counted closed and pending tickets as open.
--
-- 1. A trigger derives both columns from base_status on every insert and
--    update, so they cannot drift again whatever writes the row.
-- 2. Existing rows are corrected (the UPDATE fires the trigger).
-- 3. The view groups by base_status (its column keeps the name mapped_state).
--
-- Idempotent.

CREATE OR REPLACE FUNCTION public.ticket_status_derive_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.mapped_state := NEW.base_status::text;
  NEW.is_closed := (NEW.base_status::text = 'closed');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ticket_status_derive_state ON public.ticket_statuses;
CREATE TRIGGER trg_ticket_status_derive_state
  BEFORE INSERT OR UPDATE ON public.ticket_statuses
  FOR EACH ROW EXECUTE FUNCTION public.ticket_status_derive_state();

UPDATE public.ticket_statuses
   SET mapped_state = base_status::text
 WHERE mapped_state IS DISTINCT FROM base_status::text
    OR is_closed IS DISTINCT FROM (base_status::text = 'closed');

CREATE OR REPLACE VIEW public.ticket_status_summary AS
 SELECT t.organization_id,
    (ts.base_status::text)::character varying(20) AS mapped_state,
    ts.name AS status_name,
    count(*) AS ticket_count,
    (avg((EXTRACT(epoch FROM (COALESCE(t.closed_at, now()) - t.created_at)) / (3600)::numeric)))::integer AS avg_age_hours
   FROM (public.tickets t
     JOIN public.ticket_statuses ts ON ((t.status_id = ts.id)))
  GROUP BY t.organization_id, ts.base_status, ts.name;
