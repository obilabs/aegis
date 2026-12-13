--
-- Aegis ITSM — consolidated fresh-install schema
--
-- REGENERATED 2026-12-12 from a database built by the PREVIOUS init.sql plus
-- every migration through 116, then dumped schema-only. It is COMPLETE on its
-- own: `psql -f database/init.sql` produces the same schema the container boot
-- produces, with no migration chain required.
--
-- Migration 116 removed the tables no application code used (and the views
-- and functions that only served them). Because this file is rebuilt from the
-- result, a fresh install never creates those tables, nor the ones migrations
-- 092, 107, 108 and 111 used to create-then-drop. Nothing before v1.0.0 is
-- carried over: there are no *_legacy_backup tables.
--
-- THREE THINGS THIS FILE DELIBERATELY DOES:
--
-- 1. It EXCLUDES the `pgboss` schema. pg-boss creates its own schema at
--    runtime; baking it in caused the drift fixed in 376907d. A naive pg_dump
--    re-introduces it — regenerate with `--exclude-schema=pgboss` or that bug
--    comes straight back.
--
-- 2. It re-applies the audit_log ACL from migration 099 after the dump
--    (role-agnostic: the dump is taken --no-privileges, and its GRANT lines
--    would name the role of whoever ran pg_dump).
--
-- 3. It PRE-POPULATES `schema_migrations` with every migration folded in, at
--    the end (schema-qualified: pg_dump resets search_path to ''). The
--    entrypoint runs init.sql and THEN the migration loop; without this the
--    loop would re-apply migrations against a schema that already has
--    everything.
--
-- The migrations directory is RETAINED: it is the upgrade path for databases
-- created before this consolidation. Do not delete it.
--
-- TO REGENERATE (after adding a migration):
--   build a database from this file plus the new migration, then
--   pg_dump --schema-only --no-owner --no-privileges --exclude-schema=pgboss
--   and re-append the three blocks after "PostgreSQL database dump complete":
--   the seed INSERTs, the audit_log ACL and the schema_migrations ledger.
--

--
-- PostgreSQL database dump
--

\restrict S4eb08iWBHNeDkLJUjYEsFCekbzkX8oLgK7zKOIxDHTF3wg3cXXpPBcrxHLMVOq

-- Dumped from database version 16.15 (Debian 16.15-1.pgdg12+2)
-- Dumped by pg_dump version 16.15 (Debian 16.15-1.pgdg12+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: uuid-ossp; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;


--
-- Name: EXTENSION "uuid-ossp"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION "uuid-ossp" IS 'generate universally unique identifiers (UUIDs)';


--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;


--
-- Name: EXTENSION vector; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION vector IS 'vector data type and ivfflat and hnsw access methods';


--
-- Name: action_date_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.action_date_type AS ENUM (
    'complete_by',
    'scheduled_for'
);


--
-- Name: api_key_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.api_key_type AS ENUM (
    'provider',
    'integration',
    'personal',
    'service'
);


--
-- Name: chat_context_level; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.chat_context_level AS ENUM (
    'end_user',
    'technician',
    'admin',
    'provider'
);


--
-- Name: credential_request_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.credential_request_status AS ENUM (
    'pending',
    'approved',
    'denied',
    'expired',
    'revoked'
);


--
-- Name: credential_share_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.credential_share_mode AS ENUM (
    'never',
    'on_demand',
    'time_boxed',
    'break_glass'
);


--
-- Name: dashboard_view_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.dashboard_view_type AS ENUM (
    'end_user',
    'manager',
    'hr',
    'executive',
    'it_admin',
    'provider',
    'custom'
);


--
-- Name: policy_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.policy_type AS ENUM (
    'company_policy',
    'it_security_policy',
    'compliance_policy',
    'procedure'
);


--
-- Name: request_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.request_category AS ENUM (
    'incident',
    'service_request',
    'hardware_request',
    'change_request',
    'onboarding',
    'offboarding',
    'problem'
);


--
-- Name: ticket_base_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.ticket_base_status AS ENUM (
    'open',
    'pending',
    'closed'
);


--
-- Name: _ensure_api_key_usage_partition(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public._ensure_api_key_usage_partition(month_start date) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  partition_name text := 'api_key_usage_logs_' || to_char(month_start, 'YYYY_MM');
  range_end date := (month_start + interval '1 month')::date;
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.api_key_usage_logs FOR VALUES FROM (%L) TO (%L)',
    partition_name, month_start, range_end
  );
END;
$$;


--
-- Name: acknowledge_kb_article(uuid, uuid, uuid, character varying, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.acknowledge_kb_article(p_article_id uuid, p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid, p_ip_address character varying DEFAULT NULL::character varying, p_user_agent text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_article_version INT;
BEGIN
    -- Get current article version
    SELECT COALESCE(
        (SELECT MAX(version_number) FROM kb_article_versions WHERE article_id = p_article_id),
        1
    ) INTO v_article_version;
    
    -- Insert acknowledgment
    INSERT INTO kb_article_acknowledgments (
        article_id, user_id, contact_id, ip_address, user_agent, article_version
    ) VALUES (
        p_article_id, p_user_id, p_contact_id, p_ip_address, p_user_agent, v_article_version
    )
    ON CONFLICT DO NOTHING;
    
    RETURN FOUND;
END;
$$;


--
-- Name: ai_get_ticket(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ai_get_ticket(p_session_id uuid, p_ticket_id uuid) RETURNS TABLE(id uuid, ticket_number text, subject character varying, description text, status_name character varying, priority character varying, category_name character varying, created_at timestamp with time zone, updated_at timestamp with time zone, can_view_details boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_session RECORD;
    v_policy RECORD;
    v_can_access BOOLEAN;
    v_redacted_fields TEXT[];
BEGIN
    -- Get session and policy
    SELECT * INTO v_session FROM ai_chat_sessions WHERE id = p_session_id;
    SELECT * INTO v_policy 
    FROM ai_data_access_policies 
    WHERE organization_id = v_session.organization_id 
      AND context_level = v_session.context_level
      AND resource_type = 'tickets';
    
    -- Check access
    v_can_access := can_ai_access_resource(p_session_id, 'tickets', p_ticket_id);
    v_redacted_fields := get_ai_redacted_fields(p_session_id, 'tickets');
    
    IF NOT v_can_access THEN
        RETURN; -- Return empty result
    END IF;
    
    RETURN QUERY
    SELECT 
        t.id,
        t.prefix || '-' || t.number::TEXT as ticket_number,
        t.subject,
        CASE 
            WHEN 'description' = ANY(v_redacted_fields) THEN '[Content hidden]'::TEXT
            ELSE t.description
        END as description,
        ts.name as status_name,
        t.priority,
        tc.name as category_name,
        t.created_at,
        t.updated_at,
        NOT ('internal_notes' = ANY(v_redacted_fields)) as can_view_details
    FROM tickets t
    LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
    LEFT JOIN ticket_categories tc ON t.category_id = tc.id
    WHERE t.id = p_ticket_id
      AND t.organization_id = v_session.organization_id;
END;
$$;


--
-- Name: ai_prompt_versions_immutable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ai_prompt_versions_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'ai_prompt_versions is append-only: % refused', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;


--
-- Name: ai_search_kb(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ai_search_kb(p_session_id uuid, p_query text, p_limit integer DEFAULT 5) RETURNS TABLE(id uuid, title character varying, excerpt text, category_name character varying, relevance_score double precision)
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_session RECORD;
    v_policy RECORD;
    v_allowed_visibility TEXT[];
BEGIN
    -- Get session and policy
    SELECT * INTO v_session FROM ai_chat_sessions WHERE ai_chat_sessions.id = p_session_id;
    SELECT * INTO v_policy
    FROM ai_data_access_policies
    WHERE ai_data_access_policies.organization_id = v_session.organization_id
      AND ai_data_access_policies.context_level = v_session.context_level
      AND ai_data_access_policies.resource_type = 'kb_articles';

    -- Determine allowed visibility levels
    IF v_policy.scope_restrictions ? 'visibility' THEN
        SELECT array_agg(value::TEXT) INTO v_allowed_visibility
        FROM jsonb_array_elements_text(v_policy.scope_restrictions->'visibility');
    ELSE
        v_allowed_visibility := ARRAY['public', 'internal', 'private'];
    END IF;

    -- Search with visibility filter (FIXED: was 'knowledge_base_articles', now 'kb_articles')
    RETURN QUERY
    SELECT
        kb.id,
        kb.title,
        LEFT(kb.content_plain, 300) as excerpt,
        cat.name as category_name,
        ts_rank(
            to_tsvector('english', COALESCE(kb.title::text, '') || ' ' || COALESCE(kb.content_plain, '')),
            plainto_tsquery('english', p_query)
        )::double precision as relevance_score
    FROM kb_articles kb
    LEFT JOIN kb_categories cat ON kb.category_id = cat.id
    WHERE kb.organization_id = v_session.organization_id
      AND kb.status = 'published'
      AND kb.visibility = ANY(v_allowed_visibility)
      AND kb.is_deleted = false
      AND (kb.expires_at IS NULL OR kb.expires_at > NOW())
      AND (
          to_tsvector('english', COALESCE(kb.title::text, '') || ' ' || COALESCE(kb.content_plain, ''))
          @@ plainto_tsquery('english', p_query)
          OR kb.title ILIKE '%' || p_query || '%'
      )
    ORDER BY relevance_score DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: ai_search_my_tickets(uuid, text, character varying, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ai_search_my_tickets(p_session_id uuid, p_query text DEFAULT NULL::text, p_status character varying DEFAULT NULL::character varying, p_limit integer DEFAULT 10) RETURNS TABLE(id uuid, ticket_number text, subject character varying, status_name character varying, priority character varying, created_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_session RECORD;
BEGIN
    SELECT * INTO v_session FROM ai_chat_sessions WHERE id = p_session_id;
    
    RETURN QUERY
    SELECT 
        t.id,
        t.prefix || '-' || t.number::TEXT as ticket_number,
        t.subject,
        ts.name as status_name,
        t.priority,
        t.created_at
    FROM tickets t
    LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
    WHERE t.organization_id = v_session.organization_id
      AND (t.created_by = v_session.user_id OR t.contact_id = v_session.contact_id)
      AND (p_status IS NULL OR ts.base_status = p_status::ticket_base_status)
      AND (p_query IS NULL OR t.subject ILIKE '%' || p_query || '%')
    ORDER BY t.created_at DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: assign_onboarding_policies(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.assign_onboarding_policies(p_contact_id uuid) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_contact RECORD;
    v_policy RECORD;
    v_count INT := 0;
BEGIN
    -- Get contact details
    SELECT * INTO v_contact FROM contacts WHERE id = p_contact_id;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;
    
    -- Find applicable policies
    FOR v_policy IN 
        SELECT * FROM policies 
        WHERE organization_id = v_contact.organization_id
          AND status = 'published'
          AND requires_acknowledgment = true
          AND (
              required_for_all = true
              OR v_contact.contact_type = ANY(required_contact_types)
              -- Add more conditions for roles, departments, job titles
          )
    LOOP
        -- Check if already assigned
        IF NOT EXISTS (
            SELECT 1 FROM policy_assignments 
            WHERE policy_id = v_policy.id AND contact_id = p_contact_id
        ) THEN
            INSERT INTO policy_assignments (
                policy_id, contact_id, due_date
            ) VALUES (
                v_policy.id, 
                p_contact_id, 
                CURRENT_DATE + v_policy.acknowledgment_deadline_days
            );
            v_count := v_count + 1;
        END IF;
    END LOOP;
    
    RETURN v_count;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    actor_type character varying(20) NOT NULL,
    user_id uuid,
    provider_user_id uuid,
    provider_id uuid,
    actor_email character varying(255),
    actor_name character varying(255),
    actor_ip character varying(45),
    action character varying(100) NOT NULL,
    action_category character varying(20),
    entity_type character varying(50),
    entity_id uuid,
    entity_name character varying(255),
    old_values jsonb,
    new_values jsonb,
    changed_fields text[],
    success boolean DEFAULT true,
    error_message text,
    created_at timestamp with time zone DEFAULT now(),
    revoked_by_cascade_id uuid,
    chain_seq bigint NOT NULL,
    hash_version smallint DEFAULT 1 NOT NULL,
    previous_hash character varying(64),
    record_hash character varying(64),
    CONSTRAINT audit_log_hash_version_consistent CHECK ((((hash_version = 0) AND (record_hash IS NULL) AND (previous_hash IS NULL)) OR ((hash_version >= 1) AND (record_hash IS NOT NULL))))
);


--
-- Name: TABLE audit_log; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.audit_log IS 'APPEND-ONLY, hash-chained audit trail. UPDATE / DELETE / TRUNCATE are rejected by trigger and revoked at the table ACL. Verify with SELECT * FROM verify_audit_log_chain(). See migration 098 and docs/AUDIT_LOG_INTEGRITY.md.';


--
-- Name: COLUMN audit_log.chain_seq; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.audit_log.chain_seq IS 'Total append order. Assigned under an advisory lock so it agrees with the hash links. Gaps are expected (rolled-back appends) and harmless.';


--
-- Name: COLUMN audit_log.hash_version; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.audit_log.hash_version IS '0 = written before migration 098, never hash-protected (record_hash IS NULL). 1 = canonical payload v1.';


--
-- Name: COLUMN audit_log.previous_hash; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.audit_log.previous_hash IS 'record_hash of the preceding chained row; NULL for the genesis row.';


--
-- Name: COLUMN audit_log.record_hash; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.audit_log.record_hash IS 'sha256 hex of this row''s canonical payload (see audit_log_canonical_payload_v1), which includes previous_hash.';


--
-- Name: audit_log_canonical_payload_v1(public.audit_log); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_canonical_payload_v1(r public.audit_log) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT 'aegis.audit_log.v1|22|'
      || audit_log_hash_field(r.id::text)
      || audit_log_hash_field(r.organization_id::text)
      || audit_log_hash_field(r.actor_type)
      || audit_log_hash_field(r.user_id::text)
      || audit_log_hash_field(r.provider_user_id::text)
      || audit_log_hash_field(r.provider_id::text)
      || audit_log_hash_field(r.actor_email)
      || audit_log_hash_field(r.actor_name)
      || audit_log_hash_field(r.actor_ip)
      || audit_log_hash_field(r.action)
      || audit_log_hash_field(r.action_category)
      || audit_log_hash_field(r.entity_type)
      || audit_log_hash_field(r.entity_id::text)
      || audit_log_hash_field(r.entity_name)
      || audit_log_hash_field(r.old_values::text)
      || audit_log_hash_field(r.new_values::text)
      || audit_log_hash_field(r.changed_fields::text)
      || audit_log_hash_field(r.success::text)
      || audit_log_hash_field(r.error_message)
      || audit_log_hash_field(
           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      || audit_log_hash_field(r.revoked_by_cascade_id::text)
      || audit_log_hash_field(r.previous_hash);
$$;


--
-- Name: FUNCTION audit_log_canonical_payload_v1(r public.audit_log); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.audit_log_canonical_payload_v1(r public.audit_log) IS 'Canonical, unambiguous serialisation of an audit_log row (22 length-prefixed fields incl. previous_hash). See the header of migration 098 for the field list. Never edit in place — add a v2.';


--
-- Name: audit_log_chain_before_insert(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_chain_before_insert() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_previous_hash varchar(64);
BEGIN
  -- Serialise appenders for the whole transaction. Without this, two
  -- concurrent inserts read the same chain head and fork the chain, which is
  -- indistinguishable from tampering at verification time. Key 7741098 is this
  -- migration's number; it is this table's lock and nothing else's.
  PERFORM pg_advisory_xact_lock(7741098);

  SELECT record_hash INTO v_previous_hash
    FROM audit_log
   WHERE hash_version >= 1
   ORDER BY chain_seq DESC
   LIMIT 1;

  -- The chain's framing is the database's to set, never the caller's.
  NEW.chain_seq     := nextval('audit_log_chain_seq');
  NEW.hash_version  := 1;
  NEW.previous_hash := v_previous_hash;
  NEW.record_hash   := audit_log_record_hash(NEW);

  RETURN NEW;
END $$;


--
-- Name: audit_log_hash_field(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_hash_field(p_value text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE
           WHEN p_value IS NULL THEN '-1:'
           ELSE octet_length(p_value)::text || ':' || p_value
         END;
$$;


--
-- Name: FUNCTION audit_log_hash_field(p_value text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.audit_log_hash_field(p_value text) IS 'Length-prefixed (netstring-style) encoding of one audit field, so free-text values cannot shift bytes across a field boundary. NULL is -1:, empty string is 0:.';


--
-- Name: audit_log_record_hash(public.audit_log); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_record_hash(r public.audit_log) RETURNS character varying
    LANGUAGE plpgsql IMMUTABLE
    AS $$
BEGIN
  IF COALESCE(r.hash_version, 1) <> 1 THEN
    RAISE EXCEPTION 'audit_log: no canonical payload for hash_version % (row id=%)',
      r.hash_version, r.id
      USING ERRCODE = 'feature_not_supported';
  END IF;
  RETURN encode(sha256(convert_to(public.audit_log_canonical_payload_v1(r), 'UTF8')), 'hex');
END $$;


--
-- Name: audit_log_reject_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_reject_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION
      'audit_log is append-only: DELETE rejected (id=%, chain_seq=%)', OLD.id, OLD.chain_seq
      USING ERRCODE = 'integrity_constraint_violation',
            DETAIL  = 'Audit history is immutable and hash-chained; removing this row would break the chain for every row after it.',
            HINT    = 'Nothing in Aegis may delete audit rows. Record the correction as a NEW audit event. Retention purges delete the audited entities, never the audit trail.';
  END IF;

  RAISE EXCEPTION
    'audit_log is append-only: UPDATE rejected (id=%, chain_seq=%)', OLD.id, OLD.chain_seq
    USING ERRCODE = 'integrity_constraint_violation',
          DETAIL  = 'Audit history is immutable and hash-chained; editing this row would invalidate its record_hash.',
          HINT    = 'Nothing in Aegis may edit audit rows. Record the correction as a NEW audit event.';
END $$;


--
-- Name: audit_log_reject_truncate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.audit_log_reject_truncate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: TRUNCATE rejected'
    USING ERRCODE = 'integrity_constraint_violation',
          DETAIL  = 'Audit history is immutable and hash-chained; TRUNCATE would destroy the whole chain at once.',
          HINT    = 'There is no supported way to clear the audit trail.';
END $$;


--
-- Name: auto_assign_ticket(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auto_assign_ticket(p_ticket_id uuid, p_team_id uuid) RETURNS uuid
    LANGUAGE plpgsql
    AS $$ -- Returns assigned user_id
DECLARE
    v_team RECORD;
    v_agent RECORD;
    v_last_assigned UUID;
BEGIN
    -- Get team settings
    SELECT * INTO v_team FROM teams WHERE id = p_team_id;
    IF NOT FOUND OR NOT v_team.auto_assign_enabled THEN
        RETURN NULL;
    END IF;
    
    IF v_team.auto_assign_method = 'round_robin' THEN
        -- Get last assigned agent for this team
        SELECT assigned_to INTO v_last_assigned
        FROM tickets
        WHERE team_id = p_team_id AND assigned_to IS NOT NULL
        ORDER BY created_at DESC
        LIMIT 1;
        
        -- Get next available agent after the last assigned
        SELECT tm.user_id INTO v_agent
        FROM team_members tm
        JOIN users u ON tm.user_id = u.id
        WHERE tm.team_id = p_team_id
          AND tm.is_available = true
          AND (tm.out_of_office_until IS NULL OR tm.out_of_office_until < CURRENT_DATE)
          AND tm.current_ticket_count < tm.max_open_tickets
          AND (v_last_assigned IS NULL OR tm.user_id > v_last_assigned)
        ORDER BY tm.user_id
        LIMIT 1;
        
        -- If no agent found after last, wrap around
        IF v_agent IS NULL THEN
            SELECT tm.user_id INTO v_agent
            FROM team_members tm
            WHERE tm.team_id = p_team_id
              AND tm.is_available = true
              AND (tm.out_of_office_until IS NULL OR tm.out_of_office_until < CURRENT_DATE)
              AND tm.current_ticket_count < tm.max_open_tickets
            ORDER BY tm.user_id
            LIMIT 1;
        END IF;
        
    ELSIF v_team.auto_assign_method = 'least_busy' THEN
        -- Get agent with lowest ticket count
        SELECT user_id INTO v_agent
        FROM get_available_agents(p_team_id)
        LIMIT 1;
    END IF;
    
    -- Assign ticket
    IF v_agent IS NOT NULL THEN
        UPDATE tickets SET assigned_to = v_agent.user_id WHERE id = p_ticket_id;
        
        -- Update agent's ticket count
        UPDATE team_members 
        SET current_ticket_count = current_ticket_count + 1
        WHERE team_id = p_team_id AND user_id = v_agent.user_id;
        
        RETURN v_agent.user_id;
    END IF;
    
    RETURN NULL;
END;
$$;


--
-- Name: calculate_next_occurrence(character varying, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.calculate_next_occurrence(p_schedule_type character varying, p_schedule_config jsonb, p_from_date timestamp with time zone DEFAULT now()) RETURNS timestamp with time zone
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_next TIMESTAMP WITH TIME ZONE;
    v_time TIME;
    v_day_of_week INT;
    v_day_of_month INT;
    v_month INT;
BEGIN
    v_time := COALESCE((p_schedule_config->>'time')::TIME, '09:00'::TIME);

    CASE p_schedule_type
        WHEN 'daily' THEN
            v_next := DATE_TRUNC('day', p_from_date) + INTERVAL '1 day' + v_time;

        WHEN 'weekly' THEN
            v_day_of_week := COALESCE((p_schedule_config->>'dayOfWeek')::INT, 1); -- Monday default
            v_next := DATE_TRUNC('week', p_from_date) + ((v_day_of_week - 1) || ' days')::INTERVAL + v_time;
            IF v_next <= p_from_date THEN
                v_next := v_next + INTERVAL '1 week';
            END IF;

        WHEN 'monthly' THEN
            v_day_of_month := COALESCE((p_schedule_config->>'dayOfMonth')::INT, 1);
            v_next := DATE_TRUNC('month', p_from_date) + ((v_day_of_month - 1) || ' days')::INTERVAL + v_time;
            IF v_next <= p_from_date THEN
                v_next := v_next + INTERVAL '1 month';
            END IF;

        WHEN 'yearly' THEN
            v_month := COALESCE((p_schedule_config->>'month')::INT, 1);
            v_day_of_month := COALESCE((p_schedule_config->>'dayOfMonth')::INT, 1);
            v_next := DATE_TRUNC('year', p_from_date) +
                     ((v_month - 1) || ' months')::INTERVAL +
                     ((v_day_of_month - 1) || ' days')::INTERVAL +
                     v_time;
            IF v_next <= p_from_date THEN
                v_next := v_next + INTERVAL '1 year';
            END IF;

        ELSE
            -- Default to tomorrow
            v_next := DATE_TRUNC('day', p_from_date) + INTERVAL '1 day' + v_time;
    END CASE;

    RETURN v_next;
END;
$$;


--
-- Name: can_ai_access_resource(uuid, character varying, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_ai_access_resource(p_session_id uuid, p_resource_type character varying, p_resource_id uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_session RECORD;
    v_policy RECORD;
    v_can_access BOOLEAN := false;
BEGIN
    -- Get session info
    SELECT * INTO v_session FROM ai_chat_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    
    -- Get policy for this context level and resource type
    SELECT * INTO v_policy 
    FROM ai_data_access_policies 
    WHERE organization_id = v_session.organization_id 
      AND context_level = v_session.context_level
      AND resource_type = p_resource_type;
    
    IF NOT FOUND OR NOT v_policy.can_read THEN
        RETURN false;
    END IF;
    
    -- Check scope restrictions
    IF v_policy.scope_restrictions ? 'own_only' AND (v_policy.scope_restrictions->>'own_only')::boolean THEN
        -- For "own_only", check if the resource belongs to the user
        CASE p_resource_type
            WHEN 'tickets' THEN
                SELECT EXISTS(
                    SELECT 1 FROM tickets 
                    WHERE id = p_resource_id 
                    AND (created_by = v_session.user_id OR contact_id = v_session.contact_id)
                ) INTO v_can_access;
            ELSE
                v_can_access := false;
        END CASE;
    ELSE
        v_can_access := true;
    END IF;
    
    RETURN v_can_access;
END;
$$;


--
-- Name: can_user_perform_kb_action(uuid, character varying, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.can_user_perform_kb_action(p_user_id uuid, p_action character varying, p_article_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_user_role VARCHAR(50);
    v_is_author BOOLEAN := false;
    v_has_permission BOOLEAN := false;
BEGIN
    -- Get user role
    SELECT role INTO v_user_role FROM users WHERE id = p_user_id;
    
    -- Admins can do everything
    IF v_user_role = 'admin' THEN
        RETURN true;
    END IF;
    
    -- Check if user is the article author
    IF p_article_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM kb_articles a
            JOIN kb_contributors c ON a.author_id = c.id
            WHERE a.id = p_article_id AND c.user_id = p_user_id
        ) INTO v_is_author;
    END IF;
    
    -- Check explicit permissions
    SELECT EXISTS (
        SELECT 1 FROM kb_permissions p
        WHERE p.user_id = p_user_id
          AND p.permission = p_action
          AND (p.expires_at IS NULL OR p.expires_at > NOW())
          AND (p.category_ids IS NULL OR p_category_id = ANY(p.category_ids))
    ) INTO v_has_permission;
    
    -- Handle specific actions
    CASE p_action
        WHEN 'kb.view.public' THEN RETURN true; -- Everyone can view public
        WHEN 'kb.view.internal' THEN RETURN v_user_role IN ('admin', 'manager', 'technician') OR v_has_permission;
        WHEN 'kb.create.draft' THEN RETURN v_has_permission OR EXISTS (SELECT 1 FROM kb_contributors WHERE user_id = p_user_id AND is_active);
        WHEN 'kb.edit.own' THEN RETURN v_is_author OR v_has_permission;
        WHEN 'kb.edit.all' THEN RETURN v_user_role IN ('admin', 'manager') OR v_has_permission;
        WHEN 'kb.publish' THEN RETURN v_user_role IN ('admin', 'manager') OR v_has_permission;
        WHEN 'kb.delete' THEN RETURN v_user_role = 'admin' OR v_has_permission;
        ELSE RETURN v_has_permission;
    END CASE;
END;
$$;


--
-- Name: check_provider_permission(uuid, character varying, character varying, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_provider_permission(p_provider_id uuid, p_permission character varying, p_entity_type character varying DEFAULT NULL::character varying, p_entity_id uuid DEFAULT NULL::uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_has_permission BOOLEAN := false;
    v_grant RECORD;
BEGIN
    -- Check all active grants for this provider
    FOR v_grant IN 
        SELECT permissions, scope_config, valid_from, valid_until
        FROM provider_access_grants
        WHERE provider_id = p_provider_id
          AND is_active = true
          AND (valid_from IS NULL OR valid_from <= NOW())
          AND (valid_until IS NULL OR valid_until > NOW())
    LOOP
        -- Check if permission is in the grant
        IF p_permission = ANY(v_grant.permissions) OR '*' = ANY(v_grant.permissions) THEN
            -- TODO: Check scope restrictions if entity provided
            v_has_permission := true;
            EXIT;
        END IF;
        
        -- Check wildcard permissions (e.g., 'tickets:*' matches 'tickets:read')
        IF EXISTS (
            SELECT 1 FROM unnest(v_grant.permissions) perm
            WHERE perm LIKE split_part(p_permission, ':', 1) || ':*'
        ) THEN
            v_has_permission := true;
            EXIT;
        END IF;
    END LOOP;
    
    RETURN v_has_permission;
END;
$$;


--
-- Name: compute_scheduling_active_from(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.compute_scheduling_active_from() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.action_date_type = 'scheduled_for' AND NEW.scheduled_for IS NOT NULL THEN
    NEW.is_scheduled := true;
    NEW.scheduling_active_from := NEW.scheduled_for - (COALESCE(NEW.lead_time_days, 3) || ' days')::INTERVAL;
  ELSIF NEW.action_date_type = 'complete_by' THEN
    -- complete_by mode: clear scheduling fields (unless manually set)
    IF NEW.scheduled_for IS NULL THEN
      NEW.is_scheduled := false;
      NEW.scheduling_active_from := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: contact_deletion_impact(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.contact_deletion_impact(p_contact_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  result JSONB;
BEGIN
  SELECT jsonb_build_object(
    'open_tickets', (SELECT COUNT(*) FROM tickets t LEFT JOIN ticket_statuses ts ON t.status_id = ts.id WHERE t.contact_id = p_contact_id AND (ts.name IS NULL OR ts.name NOT IN ('Closed', 'Resolved'))),
    'closed_tickets', (SELECT COUNT(*) FROM tickets t JOIN ticket_statuses ts ON t.status_id = ts.id WHERE t.contact_id = p_contact_id AND ts.name IN ('Closed', 'Resolved')),
    'credentials', (SELECT COUNT(*) FROM item_links il WHERE il.a_type = 'contact' AND il.a_id = p_contact_id AND il.b_type = 'credential'),
    'kb_articles', (SELECT COUNT(*) FROM kb_contributors WHERE contact_id = p_contact_id),
    'group_memberships', (SELECT COUNT(*) FROM dynamic_group_members WHERE contact_id = p_contact_id AND is_active = true),
    'documents', (SELECT COUNT(*) FROM documents WHERE created_by = (SELECT u.id FROM users u WHERE u.contact_id = p_contact_id LIMIT 1)),
    'asset_assignments', (SELECT COUNT(*) FROM item_links il WHERE il.a_type = 'asset' AND il.b_type = 'contact' AND il.b_id = p_contact_id),
    'onboarding_requests', (SELECT COUNT(*) FROM onboarding_requests WHERE contact_id = p_contact_id),
    'projects', (SELECT COUNT(*) FROM projects WHERE contact_id = p_contact_id),
    'team_memberships', (SELECT COUNT(*) FROM team_members WHERE contact_id = p_contact_id),
    'service_ownerships', (SELECT COUNT(*) FROM item_links il
                            WHERE il.a_type = 'contact' AND il.a_id = p_contact_id AND il.b_type = 'service'
                              AND il.role IN ('service_owner', 'owner'))
  ) INTO result;

  RETURN result;
END;
$$;


--
-- Name: contacts_reporting_check(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.contacts_reporting_check() RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_self  bigint;
  v_loops bigint;
  v_cross bigint;
BEGIN
  SELECT count(*) INTO v_self FROM public.contacts WHERE reports_to_id = id;
  WITH RECURSIVE up AS (
    SELECT c.id AS start_id, c.reports_to_id AS cur, 1 AS depth
      FROM public.contacts c WHERE c.reports_to_id IS NOT NULL AND c.reports_to_id <> c.id
    UNION ALL
    SELECT up.start_id, m.reports_to_id, up.depth + 1
      FROM up JOIN public.contacts m ON m.id = up.cur
     WHERE m.reports_to_id IS NOT NULL AND up.cur <> up.start_id AND up.depth < 100
  )
  SELECT count(DISTINCT start_id) INTO v_loops FROM up WHERE cur = start_id;
  SELECT count(*) INTO v_cross FROM public.contacts c JOIN public.contacts m ON m.id = c.reports_to_id
   WHERE m.organization_id <> c.organization_id;
  IF v_self + v_loops + v_cross > 0 THEN
    RAISE EXCEPTION 'contacts: reporting lines to fix first: % contacts are their own manager, % are in a reporting loop, % have a manager in another organization. Fix them (Contacts > Manager), then run migration 115 again.',
      v_self, v_loops, v_cross;
  END IF;
END $$;


--
-- Name: FUNCTION contacts_reporting_check(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.contacts_reporting_check() IS 'Raises with counts (no names) when a contact is their own manager, in a reporting loop, or has a manager in another organization (migration 115).';


--
-- Name: contacts_reports_to_check(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.contacts_reports_to_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_mgr   public.contacts%ROWTYPE;
  v_cur   uuid;
  v_depth int := 0;
BEGIN
  IF NEW.reports_to_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.reports_to_id = NEW.id THEN
    RAISE EXCEPTION 'A person cannot be their own manager'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
  END IF;
  -- One reporting-line change per organization at a time, so two changes
  -- made at once cannot close a loop between them.
  PERFORM pg_advisory_xact_lock(hashtext('contacts_reports_to:' || NEW.organization_id::text));
  SELECT * INTO v_mgr FROM public.contacts WHERE id = NEW.reports_to_id;
  -- A new manager must be a current contact of the same organization. An
  -- unchanged one is not checked again (a manager deleted since stays
  -- recorded; approvals treat them as gone).
  IF TG_OP = 'INSERT' OR NEW.reports_to_id IS DISTINCT FROM OLD.reports_to_id THEN
    IF NOT FOUND OR v_mgr.organization_id IS DISTINCT FROM NEW.organization_id THEN
      RAISE EXCEPTION 'Manager not found in this organization'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
    IF COALESCE(v_mgr.is_deleted, false) THEN
      RAISE EXCEPTION 'That manager has been deleted; choose a current contact'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
  END IF;
  -- Walk up from the manager; reaching this person is a loop.
  v_cur := NEW.reports_to_id;
  WHILE v_cur IS NOT NULL AND v_depth < 100 LOOP
    IF v_cur = NEW.id THEN
      RAISE EXCEPTION 'That person reports to this one, so they cannot be their manager'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
    SELECT reports_to_id INTO v_cur FROM public.contacts WHERE id = v_cur;
    v_depth := v_depth + 1;
  END LOOP;
  RETURN NEW;
END $$;


--
-- Name: FUNCTION contacts_reports_to_check(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.contacts_reports_to_check() IS 'contacts.reports_to_id: not self, no loop, a current contact of the same organization (migration 115).';


--
-- Name: create_ticket_from_chat(uuid, character varying, text, uuid, character varying, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_ticket_from_chat(p_session_id uuid, p_subject character varying, p_description text, p_category_id uuid DEFAULT NULL::uuid, p_priority character varying DEFAULT 'medium'::character varying, p_ai_suggested boolean DEFAULT false) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_session RECORD;
    v_ticket_id UUID;
BEGIN
    -- Get session info
    SELECT * INTO v_session FROM ai_chat_sessions WHERE id = p_session_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Chat session not found';
    END IF;

    -- Create ticket
    INSERT INTO tickets (
        organization_id,
        subject,
        description,
        source,
        priority,
        category_id,
        created_by,
        custom_fields
    ) VALUES (
        v_session.organization_id,
        p_subject,
        p_description,
        'chat',
        p_priority,
        p_category_id,
        v_session.user_id,
        jsonb_build_object('chat_session_id', p_session_id)
    )
    RETURNING id INTO v_ticket_id;

    -- Update session
    UPDATE ai_chat_sessions
    SET
        resolution_status = 'ticket_created',
        created_ticket_id = v_ticket_id,
        updated_at = NOW()
    WHERE id = p_session_id;

    -- Record conversion
    INSERT INTO chat_ticket_conversions (session_id, ticket_id, created_by)
    VALUES (p_session_id, v_ticket_id, CASE WHEN p_ai_suggested THEN 'ai_suggested' ELSE 'user_requested' END);

    RETURN v_ticket_id;
END;
$$;


--
-- Name: disable_feature(uuid, character varying, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.disable_feature(p_organization_id uuid, p_feature_key character varying, p_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_feature RECORD;
BEGIN
    -- Get feature info
    SELECT * INTO v_feature
    FROM feature_registry
    WHERE feature_key = p_feature_key;
    
    -- Feature doesn't exist
    IF v_feature IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Feature not found');
    END IF;
    
    -- Can't disable core features
    IF NOT v_feature.can_disable THEN
        RETURN jsonb_build_object('success', false, 'error', 'This feature cannot be disabled');
    END IF;
    
    -- Disable the feature
    INSERT INTO organization_feature_flags (
        organization_id, feature_key, enabled, enabled_at, enabled_by
    ) VALUES (
        p_organization_id, p_feature_key, false, NOW(), p_user_id
    )
    ON CONFLICT (organization_id, feature_key) DO UPDATE SET
        enabled = false,
        updated_at = NOW();
    
    
    RETURN jsonb_build_object('success', true, 'feature', p_feature_key, 'message', 'Feature disabled');
END;
$$;


--
-- Name: enable_feature(uuid, character varying, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enable_feature(p_organization_id uuid, p_feature_key character varying, p_user_id uuid, p_acknowledge_beta boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_feature RECORD;
    v_result JSONB;
BEGIN
    -- Get feature info
    SELECT * INTO v_feature
    FROM feature_registry
    WHERE feature_key = p_feature_key;
    
    -- Feature doesn't exist
    IF v_feature IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Feature not found');
    END IF;
    
    -- Can't enable coming soon features
    IF v_feature.status = 'coming_soon' THEN
        RETURN jsonb_build_object(
            'success', false, 
            'error', 'This feature is coming soon and cannot be enabled yet',
            'stable_version', v_feature.stable_version
        );
    END IF;
    
    -- Can't enable deprecated features
    IF v_feature.status = 'deprecated' THEN
        RETURN jsonb_build_object('success', false, 'error', 'This feature has been deprecated');
    END IF;
    
    -- Beta/Alpha features require acknowledgment
    IF v_feature.status IN ('beta', 'alpha') AND NOT p_acknowledge_beta THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Beta acknowledgment required',
            'requires_acknowledgment', true,
            'status', v_feature.status,
            'stable_version', v_feature.stable_version,
            'message', format(
                'This feature is in %s. It may have bugs or change significantly. ' ||
                'It will become stable in version %s. Do you want to enable it anyway?',
                upper(v_feature.status),
                COALESCE(v_feature.stable_version, 'a future release')
            )
        );
    END IF;
    
    -- Enable the feature
    INSERT INTO organization_feature_flags (
        organization_id, feature_key, enabled, enabled_at, enabled_by,
        beta_acknowledged, beta_acknowledged_at, beta_acknowledged_by
    ) VALUES (
        p_organization_id, p_feature_key, true, NOW(), p_user_id,
        v_feature.status IN ('beta', 'alpha'), 
        CASE WHEN v_feature.status IN ('beta', 'alpha') THEN NOW() END,
        CASE WHEN v_feature.status IN ('beta', 'alpha') THEN p_user_id END
    )
    ON CONFLICT (organization_id, feature_key) DO UPDATE SET
        enabled = true,
        enabled_at = NOW(),
        enabled_by = p_user_id,
        beta_acknowledged = COALESCE(organization_feature_flags.beta_acknowledged, v_feature.status IN ('beta', 'alpha')),
        beta_acknowledged_at = COALESCE(organization_feature_flags.beta_acknowledged_at, 
            CASE WHEN v_feature.status IN ('beta', 'alpha') THEN NOW() END),
        beta_acknowledged_by = COALESCE(organization_feature_flags.beta_acknowledged_by,
            CASE WHEN v_feature.status IN ('beta', 'alpha') THEN p_user_id END),
        updated_at = NOW();
    
    
    RETURN jsonb_build_object(
        'success', true,
        'feature', p_feature_key,
        'status', v_feature.status,
        'message', CASE 
            WHEN v_feature.status = 'beta' THEN 'Feature enabled (Beta)'
            WHEN v_feature.status = 'alpha' THEN 'Feature enabled (Alpha - use with caution)'
            ELSE 'Feature enabled'
        END
    );
END;
$$;


--
-- Name: enforce_flat_cascade(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enforce_flat_cascade() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.parent_key_id IS NOT NULL THEN
    PERFORM 1 FROM public.api_keys
      WHERE id = NEW.parent_key_id
        AND parent_key_id IS NOT NULL;
    IF FOUND THEN
      RAISE EXCEPTION
        'api_keys: cascade depth cap (1); parent % already has a parent_key_id',
        NEW.parent_key_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: evaluate_dynamic_group(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.evaluate_dynamic_group(p_group_id uuid) RETURNS TABLE(added integer, removed integer, unchanged integer)
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_group RECORD;
    v_rule RECORD;
    v_matching_ids UUID[];
    v_rule_matches UUID[];
    v_current_dynamic UUID[];
    v_to_add UUID[];
    v_to_remove UUID[];
    v_added INT := 0;
    v_removed INT := 0;
    v_unchanged INT := 0;
    v_first_rule BOOLEAN := true;
    v_sql TEXT;
BEGIN
    SELECT * INTO v_group FROM dynamic_groups WHERE id = p_group_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Group not found';
    END IF;

    -- Build matching set from rules
    FOR v_rule IN
        SELECT * FROM dynamic_group_rules WHERE group_id = p_group_id ORDER BY sort_order
    LOOP
        -- Build dynamic SQL based on group_type and field_name
        IF v_group.group_type = 'user' THEN
            v_sql := 'SELECT id FROM contacts WHERE organization_id = ' ||
                     quote_literal(v_group.organization_id) ||
                     ' AND archived_at IS NULL AND is_active = true';
        ELSIF v_group.group_type = 'asset' THEN
            v_sql := 'SELECT id FROM assets WHERE organization_id = ' ||
                     quote_literal(v_group.organization_id);
        ELSE
            v_sql := 'SELECT id FROM contacts WHERE organization_id = ' ||
                     quote_literal(v_group.organization_id) ||
                     ' AND archived_at IS NULL';
        END IF;

        -- Add field condition
        CASE v_rule.operator
            WHEN 'equals' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || '::text = ' || quote_literal(v_rule.value);
            WHEN 'not_equals' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || '::text != ' || quote_literal(v_rule.value);
            WHEN 'contains' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || '::text ILIKE ' || quote_literal('%' || v_rule.value || '%');
            WHEN 'starts_with' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || '::text ILIKE ' || quote_literal(v_rule.value || '%');
            WHEN 'in_list' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || '::text = ANY(ARRAY(SELECT jsonb_array_elements_text(' || quote_literal(v_rule.value) || '::jsonb)))';
            WHEN 'is_empty' THEN
                v_sql := v_sql || ' AND (' || quote_ident(v_rule.field_name) || ' IS NULL OR ' || quote_ident(v_rule.field_name) || '::text = '''')';
            WHEN 'is_not_empty' THEN
                v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || ' IS NOT NULL AND ' || quote_ident(v_rule.field_name) || '::text != ''''';
            WHEN 'is_under' THEN
                -- Hierarchical match: use recursive CTE for departments/locations
                IF v_rule.field_name = 'department_id' OR v_rule.field_name = 'department_id' THEN
                    v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || ' IN (
                        WITH RECURSIVE dept_tree AS (
                            SELECT id FROM departments WHERE id = ' || quote_literal(v_rule.value) || '::uuid
                            UNION ALL
                            SELECT d.id FROM departments d JOIN dept_tree dt ON d.parent_id = dt.id
                        ) SELECT id FROM dept_tree
                    )';
                ELSIF v_rule.field_name = 'location_id' THEN
                    -- locations is flat: being under a location is being at it
                    v_sql := v_sql || ' AND ' || quote_ident(v_rule.field_name) || ' = ' || quote_literal(v_rule.value) || '::uuid';
                END IF;
            ELSE
                -- Unsupported operator, skip
                CONTINUE;
        END CASE;

        EXECUTE 'SELECT ARRAY(' || v_sql || ')' INTO v_rule_matches;

        IF v_first_rule THEN
            v_matching_ids := v_rule_matches;
            v_first_rule := false;
        ELSE
            IF v_group.rule_logic = 'AND' THEN
                -- Intersection
                SELECT ARRAY(SELECT unnest(v_matching_ids) INTERSECT SELECT unnest(v_rule_matches)) INTO v_matching_ids;
            ELSE
                -- Union
                SELECT ARRAY(SELECT DISTINCT unnest(v_matching_ids) UNION SELECT unnest(v_rule_matches)) INTO v_matching_ids;
            END IF;
        END IF;
    END LOOP;

    -- Handle case with no rules
    IF v_matching_ids IS NULL THEN
        v_matching_ids := ARRAY[]::UUID[];
    END IF;

    -- Get current dynamic members
    IF v_group.group_type = 'user' THEN
        SELECT ARRAY(
            SELECT contact_id FROM dynamic_group_members
            WHERE group_id = p_group_id AND membership_source = 'dynamic' AND is_active = true
        ) INTO v_current_dynamic;
    ELSIF v_group.group_type = 'asset' THEN
        SELECT ARRAY(
            SELECT asset_id FROM dynamic_group_members
            WHERE group_id = p_group_id AND membership_source = 'dynamic' AND is_active = true
        ) INTO v_current_dynamic;
    END IF;

    IF v_current_dynamic IS NULL THEN
        v_current_dynamic := ARRAY[]::UUID[];
    END IF;

    -- Calculate diff
    SELECT ARRAY(SELECT unnest(v_matching_ids) EXCEPT SELECT unnest(v_current_dynamic)) INTO v_to_add;
    SELECT ARRAY(SELECT unnest(v_current_dynamic) EXCEPT SELECT unnest(v_matching_ids)) INTO v_to_remove;

    -- Add new members
    IF v_group.group_type = 'user' OR v_group.group_type = 'contact' THEN
        INSERT INTO dynamic_group_members (group_id, contact_id, membership_source, rule_matched_at)
        SELECT p_group_id, unnest(v_to_add), 'dynamic', NOW()
        ON CONFLICT (group_id, contact_id) DO UPDATE SET is_active = true, rule_matched_at = NOW(), removed_at = NULL;
    ELSIF v_group.group_type = 'asset' THEN
        INSERT INTO dynamic_group_members (group_id, asset_id, membership_source, rule_matched_at)
        SELECT p_group_id, unnest(v_to_add), 'dynamic', NOW()
        ON CONFLICT (group_id, asset_id) DO UPDATE SET is_active = true, rule_matched_at = NOW(), removed_at = NULL;
    END IF;
    v_added := COALESCE(array_length(v_to_add, 1), 0);

    -- Soft-remove members who no longer match
    UPDATE dynamic_group_members
    SET is_active = false, removed_at = NOW()
    WHERE group_id = p_group_id
      AND membership_source = 'dynamic'
      AND is_active = true
      AND (
          (v_group.group_type IN ('user', 'contact') AND contact_id = ANY(v_to_remove)) OR
          (v_group.group_type = 'asset' AND asset_id = ANY(v_to_remove))
      );
    v_removed := COALESCE(array_length(v_to_remove, 1), 0);

    v_unchanged := COALESCE(array_length(v_matching_ids, 1), 0) - v_added;

    -- Update group stats
    UPDATE dynamic_groups
    SET last_evaluated_at = NOW(),
        member_count = (SELECT COUNT(*) FROM dynamic_group_members WHERE group_id = p_group_id AND is_active = true),
        updated_at = NOW()
    WHERE id = p_group_id;

    RETURN QUERY SELECT v_added, v_removed, v_unchanged;
END;
$$;


--
-- Name: find_category_matches(uuid, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.find_category_matches(p_workspace_id uuid, p_subject text, p_description text, p_limit integer DEFAULT 5) RETURNS TABLE(category_id uuid, category_name character varying, category_path text, base_type public.request_category, keyword_score integer, total_score numeric)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT 
        tc.id,
        tc.name,
        tc.path,
        tc.base_type,
        -- Count keyword matches
        (
            SELECT COUNT(*)::INT 
            FROM unnest(tc.keywords) k 
            WHERE LOWER(p_subject || ' ' || COALESCE(p_description, '')) LIKE '%' || LOWER(k) || '%'
        ) as keyword_score,
        -- Total score (can be enhanced with ML)
        (
            SELECT COUNT(*)::DECIMAL 
            FROM unnest(tc.keywords) k 
            WHERE LOWER(p_subject || ' ' || COALESCE(p_description, '')) LIKE '%' || LOWER(k) || '%'
        ) as total_score
    FROM ticket_categories tc
    WHERE tc.workspace_id = p_workspace_id
      AND tc.is_active = true
      AND tc.depth > 0 -- Only return subcategories
    ORDER BY total_score DESC, tc.total_tickets DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: generate_project_number(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.generate_project_number() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.project_number IS NULL THEN
        NEW.project_number := 'PRJ-' || LPAD(nextval('project_number_seq')::TEXT, 4, '0');
    END IF;
    RETURN NEW;
END;
$$;


--
-- Name: get_ai_redacted_fields(uuid, character varying); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_ai_redacted_fields(p_session_id uuid, p_resource_type character varying) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
    v_session RECORD;
    v_policy RECORD;
BEGIN
    SELECT * INTO v_session FROM ai_chat_sessions WHERE id = p_session_id;
    IF NOT FOUND THEN
        RETURN ARRAY[]::TEXT[];
    END IF;
    
    SELECT redacted_fields INTO v_policy 
    FROM ai_data_access_policies 
    WHERE organization_id = v_session.organization_id 
      AND context_level = v_session.context_level
      AND resource_type = p_resource_type;
    
    RETURN COALESCE(v_policy.redacted_fields, ARRAY[]::TEXT[]);
END;
$$;


--
-- Name: get_all_reports(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_all_reports(manager_id uuid) RETURNS TABLE(contact_id uuid, depth integer)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    WITH RECURSIVE reports AS (
        SELECT id, 1 as depth
        FROM contacts
        WHERE reports_to_id = manager_id AND archived_at IS NULL
        
        UNION ALL
        
        SELECT c.id, r.depth + 1
        FROM contacts c
        INNER JOIN reports r ON c.reports_to_id = r.id
        WHERE c.archived_at IS NULL
    )
    SELECT id, depth FROM reports;
END;
$$;


--
-- Name: get_available_agents(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_available_agents(p_team_id uuid, p_workspace_id uuid DEFAULT NULL::uuid) RETURNS TABLE(user_id uuid, name text, current_tickets integer, max_tickets integer, availability_score numeric)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT 
        tm.user_id,
        u.first_name || ' ' || u.last_name as name,
        tm.current_ticket_count as current_tickets,
        tm.max_open_tickets as max_tickets,
        -- Score: lower is better (more available)
        CASE 
            WHEN tm.max_open_tickets = 0 THEN 999
            ELSE (tm.current_ticket_count::DECIMAL / tm.max_open_tickets)
        END as availability_score
    FROM team_members tm
    JOIN users u ON tm.user_id = u.id
    WHERE tm.team_id = p_team_id
      AND tm.is_available = true
      AND (tm.out_of_office_until IS NULL OR tm.out_of_office_until < CURRENT_DATE)
      AND tm.current_ticket_count < tm.max_open_tickets
    ORDER BY availability_score ASC, tm.current_ticket_count ASC;
END;
$$;


--
-- Name: get_department_tree(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_department_tree(p_organization_id uuid) RETURNS TABLE(id uuid, name character varying, code character varying, path text, depth integer, parent_id uuid, head_name text, employee_count bigint, children_count bigint)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT 
        d.id,
        d.name,
        d.code,
        d.path,
        d.depth,
        d.parent_id,
        COALESCE(c.first_name || ' ' || c.last_name, '') as head_name,
        (SELECT COUNT(*) FROM contacts ct WHERE ct.department_id = d.id AND ct.archived_at IS NULL) as employee_count,
        (SELECT COUNT(*) FROM departments cd WHERE cd.parent_id = d.id AND cd.is_active = true) as children_count
    FROM departments d
    LEFT JOIN contacts c ON d.head_contact_id = c.id
    WHERE d.organization_id = p_organization_id AND d.is_active = true
    ORDER BY d.path;
END;
$$;


--
-- Name: get_direct_reports_count(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_direct_reports_count(manager_id uuid) RETURNS integer
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN (SELECT COUNT(*) FROM contacts WHERE reports_to_id = manager_id AND archived_at IS NULL);
END;
$$;


--
-- Name: get_organization_features(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_organization_features(p_organization_id uuid) RETURNS TABLE(feature_key character varying, feature_name character varying, description text, category character varying, status character varying, icon character varying, badge_text character varying, badge_color character varying, is_enabled boolean, can_enable boolean, can_disable boolean, requires_beta_ack boolean, beta_acknowledged boolean, stable_version character varying, docs_url character varying)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT 
        r.feature_key,
        r.feature_name,
        r.description,
        r.category,
        r.status,
        r.icon,
        r.badge_text,
        r.badge_color,
        COALESCE(f.enabled, r.default_enabled) as is_enabled,
        r.status NOT IN ('coming_soon', 'deprecated') as can_enable,
        r.can_disable,
        r.status IN ('beta', 'alpha') as requires_beta_ack,
        COALESCE(f.beta_acknowledged, false) as beta_acknowledged,
        r.stable_version,
        r.docs_url
    FROM feature_registry r
    LEFT JOIN organization_feature_flags f 
        ON r.feature_key = f.feature_key 
        AND f.organization_id = p_organization_id
    ORDER BY 
        CASE r.category
            WHEN 'core' THEN 1
            WHEN 'standard' THEN 2
            WHEN 'advanced' THEN 3
            WHEN 'enterprise' THEN 4
            WHEN 'experimental' THEN 5
        END,
        r.feature_name;
END;
$$;


--
-- Name: get_pending_acknowledgments(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_pending_acknowledgments(p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid) RETURNS TABLE(article_id uuid, title character varying, category_name character varying, acknowledgment_required_by date, days_overdue integer)
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  v_contact_id uuid;
  v_resolved_user_id uuid;
BEGIN
  -- Resolve contact_id from user_id if not provided
  v_contact_id := p_contact_id;
  v_resolved_user_id := p_user_id;
  IF v_contact_id IS NULL AND p_user_id IS NOT NULL THEN
    SELECT u.contact_id INTO v_contact_id FROM users u WHERE u.id = p_user_id;
  END IF;
  -- And the inverse — for the kb_article_owes call
  IF v_resolved_user_id IS NULL AND p_contact_id IS NOT NULL THEN
    SELECT u.id INTO v_resolved_user_id FROM users u WHERE u.contact_id = p_contact_id LIMIT 1;
  END IF;

  RETURN QUERY
  SELECT
    a.id,
    a.title,
    c.name AS category_name,
    -- Effective deadline: LEAST of fixed date and relative date (preserves existing semantics)
    CASE
      WHEN a.acknowledgment_required_by IS NOT NULL AND a.acknowledgment_days IS NOT NULL AND v_contact_id IS NOT NULL THEN
        LEAST(
          a.acknowledgment_required_by,
          (SELECT (COALESCE(ct.start_date, ct.created_at::date) + a.acknowledgment_days)
             FROM contacts ct WHERE ct.id = v_contact_id)
        )
      WHEN a.acknowledgment_days IS NOT NULL AND v_contact_id IS NOT NULL THEN
        (SELECT (COALESCE(ct.start_date, ct.created_at::date) + a.acknowledgment_days)
           FROM contacts ct WHERE ct.id = v_contact_id)
      ELSE
        a.acknowledgment_required_by
    END AS acknowledgment_required_by,
    -- Days overdue based on the effective deadline
    CASE
      WHEN a.acknowledgment_required_by IS NOT NULL AND a.acknowledgment_days IS NOT NULL AND v_contact_id IS NOT NULL THEN
        GREATEST(0, (CURRENT_DATE - LEAST(
          a.acknowledgment_required_by,
          (SELECT (COALESCE(ct.start_date, ct.created_at::date) + a.acknowledgment_days)
             FROM contacts ct WHERE ct.id = v_contact_id)
        ))::integer)
      WHEN a.acknowledgment_days IS NOT NULL AND v_contact_id IS NOT NULL THEN
        GREATEST(0, (CURRENT_DATE - (
          SELECT (COALESCE(ct.start_date, ct.created_at::date) + a.acknowledgment_days)
            FROM contacts ct WHERE ct.id = v_contact_id
        ))::integer)
      WHEN a.acknowledgment_required_by IS NOT NULL THEN
        GREATEST(0, (CURRENT_DATE - a.acknowledgment_required_by)::integer)
      ELSE 0
    END AS days_overdue
  FROM kb_articles a
  LEFT JOIN kb_categories c ON a.category_id = c.id
  WHERE a.requires_acknowledgment = true
    AND a.status = 'published'
    AND a.is_deleted = false
    -- The audience check — single source of truth via kb_article_owes
    AND v_resolved_user_id IS NOT NULL
    AND public.kb_article_owes(a.id, v_resolved_user_id) = true
    AND NOT EXISTS (
      SELECT 1 FROM kb_article_acknowledgments ack
      WHERE ack.article_id = a.id
        AND (
          (p_user_id IS NOT NULL AND ack.user_id = p_user_id)
          OR (p_contact_id IS NOT NULL AND ack.contact_id = p_contact_id)
        )
    )
  ORDER BY acknowledgment_required_by ASC NULLS LAST, a.title;
END;
$$;


--
-- Name: get_pending_emails(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_pending_emails(p_limit integer DEFAULT 50) RETURNS TABLE(id uuid, to_email character varying, to_name character varying, subject character varying, body_text text, body_html text, attachments jsonb)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    UPDATE email_queue eq
    SET status = 'sending', updated_at = NOW()
    WHERE eq.id IN (
        SELECT e.id FROM email_queue e
        WHERE e.status = 'pending'
        AND e.scheduled_at <= NOW()
        ORDER BY e.priority DESC, e.scheduled_at ASC
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED
    )
    RETURNING eq.id, eq.to_email, eq.to_name, eq.subject, eq.body_text, eq.body_html, eq.attachments;
END;
$$;


--
-- Name: get_pending_policies(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_pending_policies(p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid) RETURNS TABLE(policy_id uuid, policy_name character varying, policy_type public.policy_type, version character varying, due_date date, days_until_due integer, is_overdue boolean)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT 
        p.id,
        p.name,
        p.policy_type,
        p.version,
        pa.due_date,
        (pa.due_date - CURRENT_DATE)::INT as days_until_due,
        pa.due_date < CURRENT_DATE as is_overdue
    FROM policy_assignments pa
    JOIN policies p ON pa.policy_id = p.id
    WHERE pa.status = 'pending'
      AND (
          (p_user_id IS NOT NULL AND pa.user_id = p_user_id) OR
          (p_contact_id IS NOT NULL AND pa.contact_id = p_contact_id)
      )
    ORDER BY pa.due_date ASC;
END;
$$;


--
-- Name: get_suggested_articles_for_ticket(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_suggested_articles_for_ticket(p_ticket_id uuid, p_limit integer DEFAULT 5) RETURNS TABLE(article_id uuid, title character varying, slug character varying, relevance_source character varying)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    WITH ticket_info AS (
        SELECT
            t.organization_id,
            t.subject,
            t.description,
            t.type,
            t.category_id
        FROM tickets t
        WHERE t.id = p_ticket_id
    )
    SELECT DISTINCT ON (a.id)
        a.id as article_id,
        a.title,
        a.slug,
        CASE
            WHEN a.related_ticket_types @> ARRAY[(SELECT type FROM ticket_info)] THEN 'ticket_type_match'
            ELSE 'text_search'
        END as relevance_source
    FROM kb_articles a, ticket_info ti
    WHERE a.organization_id = ti.organization_id
      AND a.status = 'published'
      AND a.visibility IN ('public', 'authenticated', 'internal')
      AND (
          -- Match by ticket type
          a.related_ticket_types @> ARRAY[ti.type]
          -- Or by text search
          OR to_tsvector('english', coalesce(a.title, '') || ' ' || coalesce(a.content_plain, ''))
             @@ plainto_tsquery('english', coalesce(ti.subject, '') || ' ' || coalesce(LEFT(ti.description, 500), ''))
      )
    ORDER BY a.id,
             CASE WHEN a.related_ticket_types @> ARRAY[ti.type] THEN 0 ELSE 1 END,
             a.helpful_count DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: get_user_ui_mode(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_user_ui_mode(p_user_id uuid) RETURNS character varying
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_user_mode VARCHAR(20);
    v_org_mode VARCHAR(20);
BEGIN
    SELECT u.ui_mode, o.ui_mode
    INTO v_user_mode, v_org_mode
    FROM users u
    JOIN organizations o ON u.organization_id = o.id
    WHERE u.id = p_user_id;
    
    RETURN COALESCE(v_user_mode, v_org_mode, 'standard');
END;
$$;


--
-- Name: handle_ticket_status_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_ticket_status_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    old_status_record RECORD;
    new_status_record RECORD;
    pause_duration INTEGER;
    -- Sentinel surrogates so subsequent IF/ELSIF branches that compare
    -- old_status_record.* keep working when there's no prior status.
    has_old BOOLEAN := false;
BEGIN
    -- Get old and new status details
    IF OLD.status_id IS NOT NULL THEN
        SELECT * INTO old_status_record FROM ticket_statuses WHERE id = OLD.status_id;
        has_old := FOUND;
    END IF;

    SELECT * INTO new_status_record FROM ticket_statuses WHERE id = NEW.status_id;

    -- Handle SLA pause/resume — only when we have an old status to compare against.
    IF has_old THEN
        IF old_status_record.sla_paused = true AND new_status_record.sla_paused = false THEN
            -- Resuming from paused state - calculate pause duration
            IF OLD.sla_paused_at IS NOT NULL THEN
                pause_duration := EXTRACT(EPOCH FROM (NOW() - OLD.sla_paused_at))::INTEGER;
                NEW.sla_total_paused_seconds := COALESCE(OLD.sla_total_paused_seconds, 0) + pause_duration;
                NEW.sla_paused_at := NULL;

                -- Adjust due dates by pause duration
                IF NEW.sla_due_at IS NOT NULL THEN
                    NEW.sla_due_at := NEW.sla_due_at + (pause_duration || ' seconds')::INTERVAL;
                END IF;
                IF NEW.sla_resolution_due_at IS NOT NULL THEN
                    NEW.sla_resolution_due_at := NEW.sla_resolution_due_at + (pause_duration || ' seconds')::INTERVAL;
                END IF;
            END IF;
        ELSIF old_status_record.sla_paused = false AND new_status_record.sla_paused = true THEN
            -- Entering paused state
            NEW.sla_paused_at := NOW();
        END IF;
    ELSE
        -- No prior status. If the new status itself is paused, mark the start.
        IF new_status_record.sla_paused = true THEN
            NEW.sla_paused_at := NOW();
        END IF;
    END IF;

    -- Handle closed status — same guard.
    IF has_old THEN
        IF new_status_record.base_status = 'closed' AND old_status_record.base_status != 'closed' THEN
            NEW.sla_resolved_at := NOW();
            NEW.closed_at := NOW();
        ELSIF new_status_record.base_status != 'closed' AND old_status_record.base_status = 'closed' THEN
            -- Reopening ticket
            NEW.sla_resolved_at := NULL;
            NEW.closed_at := NULL;
        END IF;
    ELSE
        -- No prior. If transitioning straight into closed, set the timestamps.
        IF new_status_record.base_status = 'closed' THEN
            NEW.sla_resolved_at := COALESCE(NEW.sla_resolved_at, NOW());
            NEW.closed_at := COALESCE(NEW.closed_at, NOW());
        END IF;
    END IF;

    RETURN NEW;
END;
$$;


--
-- Name: has_acknowledged_required_policies(uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_acknowledged_required_policies(p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid, p_for_onboarding boolean DEFAULT false) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_pending_count INT;
BEGIN
    SELECT COUNT(*) INTO v_pending_count
    FROM policy_assignments pa
    JOIN policies p ON pa.policy_id = p.id
    WHERE pa.status = 'pending'
      AND (
          (p_user_id IS NOT NULL AND pa.user_id = p_user_id) OR
          (p_contact_id IS NOT NULL AND pa.contact_id = p_contact_id)
      )
      AND (
          NOT p_for_onboarding OR p.required_for_onboarding = true
      )
      AND p.blocks_access_until_acknowledged = true;
    
    RETURN v_pending_count = 0;
END;
$$;


--
-- Name: initialize_ticket_statuses(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.initialize_ticket_statuses(org_id uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
    INSERT INTO ticket_statuses (
        organization_id, name, color, icon, description, 
        base_status, sla_paused, is_default, is_system, sort_order
    )
    SELECT 
        org_id, name, color, icon, description,
        base_status, sla_paused, is_default, is_system, sort_order
    FROM ticket_status_templates
    ON CONFLICT (organization_id, name) DO NOTHING;
END;
$$;


--
-- Name: is_feature_enabled_v2(uuid, character varying); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_feature_enabled_v2(p_organization_id uuid, p_feature_key character varying) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_registry_status VARCHAR(20);
    v_default_enabled BOOLEAN;
    v_override_enabled BOOLEAN;
BEGIN
    -- Get feature from registry
    SELECT status, default_enabled
    INTO v_registry_status, v_default_enabled
    FROM feature_registry
    WHERE feature_key = p_feature_key;
    
    -- Feature doesn't exist
    IF v_registry_status IS NULL THEN
        RETURN false;
    END IF;
    
    -- Coming soon features are never enabled
    IF v_registry_status = 'coming_soon' THEN
        RETURN false;
    END IF;
    
    -- Deprecated features are disabled
    IF v_registry_status = 'deprecated' THEN
        RETURN false;
    END IF;
    
    -- Check for organization override
    SELECT enabled
    INTO v_override_enabled
    FROM organization_feature_flags
    WHERE organization_id = p_organization_id
      AND feature_key = p_feature_key;
    
    -- Return override if exists, otherwise default
    RETURN COALESCE(v_override_enabled, v_default_enabled);
END;
$$;


--
-- Name: item_link_check(uuid, text, uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_link_check(p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid, p_role text, OUT problem text, OUT company_id uuid) RETURNS record
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  a record;
  b record;
  v_types text[];
  v_a_company uuid;
  v_b_company uuid;
  v_license uuid;
  v_assigned text;
BEGIN
  IF p_a_type IN ('system', 'website') OR p_b_type IN ('system', 'website') THEN
    problem := format('links to a %s are not supported yet (no table for that type)',
                      CASE WHEN p_a_type IN ('system', 'website') THEN p_a_type ELSE p_b_type END);
    RETURN;
  END IF;
  IF p_a_type = p_b_type AND p_a_id = p_b_id THEN
    problem := 'an item cannot be linked to itself';
    RETURN;
  END IF;

  v_types := public.item_link_people_role_types(p_role);
  IF v_types IS NOT NULL
     AND NOT ((p_a_type = 'contact' AND p_b_type = ANY (v_types))
              OR (p_b_type = 'contact' AND p_a_type = ANY (v_types))) THEN
    problem := format('the %s role joins a contact to a %s, not a %s to a %s',
                      p_role, array_to_string(v_types, ' / '), p_a_type, p_b_type);
    RETURN;
  END IF;

  -- A device seat: an asset and a license, nothing else (113).
  IF p_role = 'device_license'
     AND NOT ((p_a_type = 'asset' AND p_b_type = 'license')
              OR (p_b_type = 'asset' AND p_a_type = 'license')) THEN
    problem := format('the device_license role joins an asset to a license, not a %s to a %s', p_a_type, p_b_type);
    RETURN;
  END IF;

  a := public.item_link_end_owner(p_a_type, p_a_id);
  IF NOT a.item_exists THEN problem := format('%s %s does not exist', p_a_type, p_a_id); RETURN; END IF;
  b := public.item_link_end_owner(p_b_type, p_b_id);
  IF NOT b.item_exists THEN problem := format('%s %s does not exist', p_b_type, p_b_id); RETURN; END IF;

  IF p_org IS NULL OR a.org_id IS DISTINCT FROM p_org OR b.org_id IS DISTINCT FROM p_org THEN
    problem := 'both ends must belong to the link''s organization';
    RETURN;
  END IF;

  -- A license takes holders of its kind (113).
  IF p_role IN ('license_holder', 'device_license') THEN
    v_license := CASE WHEN p_a_type = 'license' THEN p_a_id ELSE p_b_id END;
    SELECT l.assigned_to INTO v_assigned FROM public.service_licenses l WHERE l.id = v_license;
    IF p_role = 'license_holder' AND v_assigned = 'devices' THEN
      problem := 'this license is held by devices, not people: give it to an asset from the license page';
      RETURN;
    END IF;
    IF p_role = 'device_license' AND v_assigned IS DISTINCT FROM 'devices' THEN
      problem := 'this license is held by people, not devices: give it to a person from the license page';
      RETURN;
    END IF;
  END IF;

  v_a_company := a.company_id;
  v_b_company := b.company_id;
  -- A vendor's, partner's or the organization's own person may own, know or
  -- look after a client's item; their company is not a client company here.
  IF v_types IS NOT NULL AND p_role <> 'vendor_contact' THEN
    IF p_a_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_a_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_a_company := NULL;
    END IF;
    IF p_b_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_b_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_b_company := NULL;
    END IF;
  END IF;

  IF v_a_company IS NOT NULL AND v_b_company IS NOT NULL AND v_a_company <> v_b_company THEN
    problem := 'the ends belong to different client companies';
    RETURN;
  END IF;
  company_id := COALESCE(v_a_company, v_b_company);
END;
$$;


--
-- Name: item_link_end_owner(text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_link_end_owner(p_type text, p_id uuid, OUT item_exists boolean, OUT org_id uuid, OUT company_id uuid) RETURNS record
    LANGUAGE plpgsql STABLE
    AS $$
BEGIN
  CASE p_type
    WHEN 'asset' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.assets t WHERE t.id = p_id;
    WHEN 'credential' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.credentials t WHERE t.id = p_id;
    WHEN 'contact' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.contacts t WHERE t.id = p_id;
    WHEN 'document' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.documents t WHERE t.id = p_id;
    WHEN 'domain' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.domains t WHERE t.id = p_id;
    WHEN 'certificate' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.certificates t WHERE t.id = p_id;
    WHEN 'network' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.networks t WHERE t.id = p_id;
    WHEN 'location' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.locations t WHERE t.id = p_id;
    -- No company column on these: they are the organization's own.
    WHEN 'application' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.applications t WHERE t.id = p_id;
    WHEN 'catalog_item' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.catalog_items t WHERE t.id = p_id;
    WHEN 'service' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.services t WHERE t.id = p_id;
    WHEN 'license' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.service_licenses t WHERE t.id = p_id;
    WHEN 'kb_article' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.kb_articles t WHERE t.id = p_id;
    WHEN 'ticket' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.tickets t WHERE t.id = p_id;
    WHEN 'recurring_ticket' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.recurring_tickets t WHERE t.id = p_id;
    WHEN 'project' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.projects t WHERE t.id = p_id;
    -- A company is its own client company.
    WHEN 'company' THEN
      SELECT true, t.organization_id, t.id INTO item_exists, org_id, company_id
        FROM public.companies t WHERE t.id = p_id;
    ELSE
      -- 'website' has no table yet (see 107).
      item_exists := false;
  END CASE;
  item_exists := COALESCE(item_exists, false);
END;
$$;


--
-- Name: item_link_people_role_types(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_link_people_role_types(p_role text) RETURNS text[]
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE p_role
    WHEN 'owner' THEN ARRAY['application', 'asset', 'kb_article', 'service']
    WHEN 'sme' THEN ARRAY['application', 'asset', 'kb_article', 'service']
    WHEN 'site_contact' THEN ARRAY['location']
    WHEN 'service_owner' THEN ARRAY['service']
    WHEN 'license_holder' THEN ARRAY['license']
    WHEN 'catalog_item_owner' THEN ARRAY['catalog_item']
    WHEN 'vendor_contact' THEN ARRAY['company']
  END
$$;


--
-- Name: item_link_problem(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_link_problem(p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT (public.item_link_check(p_org, p_a_type, p_a_id, p_b_type, p_b_id, NULL)).problem
$$;


--
-- Name: item_link_problem(uuid, text, uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_link_problem(p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid, p_role text) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT (public.item_link_check(p_org, p_a_type, p_a_id, p_b_type, p_b_id, p_role)).problem
$$;


--
-- Name: item_links_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_links_audit() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  v_row     public.item_links;
  v_actor   text := NULLIF(current_setting('aegis.actor_user_id', true), '');
  v_user_id uuid;
  v_email   text;
  v_name    text;
  v_ip      text := NULLIF(current_setting('aegis.actor_ip', true), '');
  v_reason  text := NULLIF(left(current_setting('aegis.actor_reason', true), 255), '');
  v_extra   jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN v_row := NEW; ELSE v_row := OLD; END IF;

  IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT u.id, u.email INTO v_user_id, v_email FROM public.users u WHERE u.id = v_actor::uuid;
    IF v_email IS NOT NULL THEN
      SELECT ba.name INTO v_name FROM public."user" ba WHERE ba.email = v_email LIMIT 1;
    END IF;
  END IF;

  v_extra := CASE WHEN v_reason IS NULL THEN NULL ELSE jsonb_build_object('reason', v_reason) END;

  INSERT INTO public.audit_log (
    organization_id, actor_type, user_id, actor_email, actor_name, actor_ip,
    action, action_category, entity_type, entity_id, entity_name,
    old_values, new_values, success)
  VALUES (
    v_row.organization_id,
    CASE WHEN v_user_id IS NULL THEN 'system' ELSE 'user' END,
    v_user_id, v_email, COALESCE(v_name, v_email), left(v_ip, 45),
    CASE WHEN TG_OP = 'INSERT' THEN 'item_link_added' ELSE 'item_link_removed' END,
    CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'delete' END,
    'item_link', v_row.id,
    left(v_row.a_type || ' ' || v_row.a_id || ' <-> ' || v_row.b_type || ' ' || v_row.b_id, 255),
    CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(v_row) END,
    CASE WHEN TG_OP = 'INSERT' THEN to_jsonb(v_row) || COALESCE(v_extra, '{}'::jsonb) ELSE v_extra END,
    true);
  RETURN NULL;
END;
$_$;


--
-- Name: item_links_forget_item(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_links_forget_item() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM public.item_links
   WHERE (a_type = TG_ARGV[0] AND a_id = OLD.id)
      OR (b_type = TG_ARGV[0] AND b_id = OLD.id);
  RETURN OLD;
END;
$$;


--
-- Name: item_links_validate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.item_links_validate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v record;
BEGIN
  v := public.item_link_check(NEW.organization_id, NEW.a_type, NEW.a_id, NEW.b_type, NEW.b_id, NEW.role);
  IF v.problem IS NOT NULL THEN
    RAISE EXCEPTION 'item_links: %', v.problem
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.company_id := v.company_id;
  RETURN NEW;
END;
$$;


--
-- Name: kb_article_audience_count(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.kb_article_audience_count(p_article_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM users u
  WHERE kb_article_owes(p_article_id, u.id) = true;
  RETURN v_count;
END;
$$;


--
-- Name: kb_article_owes(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.kb_article_owes(p_article_id uuid, p_user_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  a kb_articles%ROWTYPE;
  v_contact_type varchar(20);
  v_user_role uuid;
  v_user_department uuid;
  v_user_job_title uuid;
  v_user_employment_type uuid;
  v_user_company uuid;
  v_user_location uuid;
BEGIN
  SELECT * INTO a FROM kb_articles WHERE id = p_article_id;
  IF NOT FOUND OR a.is_deleted = true THEN
    RETURN false;
  END IF;
  IF a.required_for_audience_kind = 'none' THEN
    RETURN false;
  END IF;

  -- Resolve user attributes in a single query.
  SELECT c.contact_type,
         u.role_id,
         c.department_id,
         c.job_title_id,
         c.employment_type_id,
         c.company_id,
         c.location_id
    INTO v_contact_type, v_user_role, v_user_department, v_user_job_title,
         v_user_employment_type, v_user_company, v_user_location
    FROM users u
    LEFT JOIN contacts c ON c.id = u.contact_id
    WHERE u.id = p_user_id;

  IF a.required_for_audience_kind = 'internal' THEN
    -- All employees owe; external contact types (customer/vendor/partner) do not.
    -- COALESCE handles users with no contact link (admin, system users) — they
    -- have NULL contact_type which would otherwise return NULL instead of false.
    RETURN COALESCE(v_contact_type = 'employee', false);
  END IF;

  -- 'targeted' — match any required_for_* axis (OR semantics)
  RETURN
    (a.required_for_roles <> '{}' AND v_user_role IS NOT NULL AND v_user_role = ANY(a.required_for_roles))
    OR (a.required_for_departments <> '{}' AND v_user_department IS NOT NULL AND v_user_department = ANY(a.required_for_departments))
    OR (a.required_for_job_titles <> '{}' AND v_user_job_title IS NOT NULL AND v_user_job_title = ANY(a.required_for_job_titles))
    OR (a.required_for_employment_types <> '{}' AND v_user_employment_type IS NOT NULL AND v_user_employment_type = ANY(a.required_for_employment_types))
    OR (a.required_for_companies <> '{}' AND v_user_company IS NOT NULL AND v_user_company = ANY(a.required_for_companies))
    OR (a.required_for_locations <> '{}' AND v_user_location IS NOT NULL AND v_user_location = ANY(a.required_for_locations));
END;
$$;


--
-- Name: kb_articles_compute_assessment_hash(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.kb_articles_compute_assessment_hash() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.assessment IS NULL THEN
    NEW.assessment_hash = NULL;
  ELSE
    -- jsonb_strip_nulls + cast → md5. Deterministic and key-order independent
    -- because jsonb stores objects in canonical key order.
    NEW.assessment_hash = md5(jsonb_strip_nulls(NEW.assessment)::text);
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: kb_category_tree_guard(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.kb_category_tree_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  max_depth CONSTANT integer := 3;
  parent_org uuid;
  parent_depth integer;
  forms_loop boolean;
  subtree_height integer := 1;
BEGIN
  IF NEW.parent_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT organization_id INTO parent_org FROM public.kb_categories WHERE id = NEW.parent_id;
  IF parent_org IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'kb_categories: parent must belong to the same organization'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Walk up from the new parent: its depth, and whether NEW is above it
  -- (which would form a loop). Capped so an existing bad row cannot hang it.
  WITH RECURSIVE up(id, parent_id, depth) AS (
    SELECT c.id, c.parent_id, 1 FROM public.kb_categories c WHERE c.id = NEW.parent_id
    UNION ALL
    SELECT c.id, c.parent_id, up.depth + 1
      FROM public.kb_categories c JOIN up ON c.id = up.parent_id
     WHERE up.depth < 50
  )
  SELECT max(depth), coalesce(bool_or(id = NEW.id), false) INTO parent_depth, forms_loop FROM up;

  IF forms_loop THEN
    RAISE EXCEPTION 'kb_categories: a category cannot be placed under itself or its own sub-category'
      USING ERRCODE = 'check_violation';
  END IF;

  -- When an existing category moves, its own sub-categories move with it.
  IF TG_OP = 'UPDATE' THEN
    WITH RECURSIVE down(id, height) AS (
      SELECT c.id, 2 FROM public.kb_categories c WHERE c.parent_id = NEW.id
      UNION ALL
      SELECT c.id, down.height + 1
        FROM public.kb_categories c JOIN down ON c.parent_id = down.id
       WHERE down.height < 50
    )
    SELECT coalesce(max(height), 1) INTO subtree_height FROM down;
  END IF;

  IF parent_depth + subtree_height > max_depth THEN
    RAISE EXCEPTION 'kb_categories: categories nest at most % levels', max_depth
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;


--
-- Name: log_ai_data_access(uuid, character varying, uuid, character varying, text, integer, boolean, text, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_ai_data_access(p_session_id uuid, p_resource_type character varying, p_resource_id uuid, p_action character varying, p_query_text text, p_results_count integer, p_access_granted boolean, p_denial_reason text DEFAULT NULL::text, p_redacted_fields text[] DEFAULT NULL::text[]) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_log_id UUID;
BEGIN
    INSERT INTO ai_chat_data_access_log (
        session_id, resource_type, resource_id, action, 
        query_text, results_count, access_granted, denial_reason, redacted_fields
    ) VALUES (
        p_session_id, p_resource_type, p_resource_id, p_action,
        p_query_text, p_results_count, p_access_granted, p_denial_reason, p_redacted_fields
    )
    RETURNING id INTO v_log_id;
    
    RETURN v_log_id;
END;
$$;


--
-- Name: log_audit_event(uuid, character varying, uuid, uuid, uuid, character varying, character varying, uuid, jsonb, jsonb, character varying, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_audit_event(p_organization_id uuid, p_actor_type character varying, p_user_id uuid, p_provider_user_id uuid, p_provider_id uuid, p_action character varying, p_entity_type character varying, p_entity_id uuid, p_old_values jsonb DEFAULT NULL::jsonb, p_new_values jsonb DEFAULT NULL::jsonb, p_actor_ip character varying DEFAULT NULL::character varying, p_success boolean DEFAULT true, p_error_message text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_audit_id UUID;
    v_actor_email VARCHAR(255);
    v_actor_name VARCHAR(255);
    v_entity_name VARCHAR(255);
    v_changed_fields TEXT[];
BEGIN
    -- Get actor details
    IF p_user_id IS NOT NULL THEN
        SELECT email, CONCAT(first_name, ' ', last_name) INTO v_actor_email, v_actor_name
        FROM users WHERE id = p_user_id;
    ELSIF p_provider_user_id IS NOT NULL THEN
        SELECT email, name INTO v_actor_email, v_actor_name
        FROM provider_users WHERE id = p_provider_user_id;
    END IF;
    
    -- Calculate changed fields
    IF p_old_values IS NOT NULL AND p_new_values IS NOT NULL THEN
        SELECT array_agg(key) INTO v_changed_fields
        FROM (
            SELECT key FROM jsonb_each(p_new_values)
            EXCEPT
            SELECT key FROM jsonb_each(p_old_values) WHERE p_old_values->key = p_new_values->key
        ) changed;
    END IF;
    
    -- Insert audit record
    INSERT INTO audit_log (
        organization_id, actor_type, user_id, provider_user_id, provider_id,
        actor_email, actor_name, actor_ip,
        action, entity_type, entity_id, entity_name,
        old_values, new_values, changed_fields,
        success, error_message
    ) VALUES (
        p_organization_id, p_actor_type, p_user_id, p_provider_user_id, p_provider_id,
        v_actor_email, v_actor_name, p_actor_ip,
        p_action, p_entity_type, p_entity_id, v_entity_name,
        p_old_values, p_new_values, v_changed_fields,
        p_success, p_error_message
    ) RETURNING id INTO v_audit_id;
    
    RETURN v_audit_id;
END;
$$;


--
-- Name: mark_notifications_read(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_notifications_read(p_user_id uuid, p_notification_ids uuid[] DEFAULT NULL::uuid[]) RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_count INT;
BEGIN
    IF p_notification_ids IS NULL THEN
        -- Mark all as read
        UPDATE notifications
        SET is_read = true, read_at = NOW()
        WHERE user_id = p_user_id AND is_read = false;
    ELSE
        -- Mark specific ones
        UPDATE notifications
        SET is_read = true, read_at = NOW()
        WHERE user_id = p_user_id
        AND id = ANY(p_notification_ids)
        AND is_read = false;
    END IF;

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;


--
-- Name: restore_deleted_item(character varying, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.restore_deleted_item(p_entity_type character varying, p_entity_id uuid, p_restored_by_user_id uuid) RETURNS boolean
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_entity_name VARCHAR(500);
    v_org_id UUID;
BEGIN
    CASE p_entity_type
        WHEN 'ticket' THEN
            UPDATE tickets 
            SET is_deleted = false,
                deleted_at = NULL,
                deleted_by_user_id = NULL,
                deleted_by_provider_id = NULL,
                deleted_by_name = NULL,
                delete_reason = NULL,
                restored_at = NOW(),
                restored_by_user_id = p_restored_by_user_id
            WHERE id = p_entity_id AND is_deleted = true
            RETURNING subject INTO v_entity_name;
            
        WHEN 'asset' THEN
            UPDATE assets 
            SET is_deleted = false,
                deleted_at = NULL,
                deleted_by_user_id = NULL,
                deleted_by_provider_id = NULL,
                deleted_by_name = NULL,
                delete_reason = NULL,
                restored_at = NOW(),
                restored_by_user_id = p_restored_by_user_id
            WHERE id = p_entity_id AND is_deleted = true
            RETURNING name INTO v_entity_name;
            
        WHEN 'contact' THEN
            UPDATE contacts 
            SET is_deleted = false,
                deleted_at = NULL,
                deleted_by_user_id = NULL,
                deleted_by_provider_id = NULL,
                deleted_by_name = NULL,
                delete_reason = NULL,
                restored_at = NOW(),
                restored_by_user_id = p_restored_by_user_id
            WHERE id = p_entity_id AND is_deleted = true
            RETURNING COALESCE(first_name || ' ' || last_name, email) INTO v_entity_name;
            
        WHEN 'credential' THEN
            UPDATE credentials 
            SET is_deleted = false,
                deleted_at = NULL,
                deleted_by_user_id = NULL,
                deleted_by_provider_id = NULL,
                deleted_by_name = NULL,
                delete_reason = NULL,
                restored_at = NOW(),
                restored_by_user_id = p_restored_by_user_id
            WHERE id = p_entity_id AND is_deleted = true
            RETURNING name INTO v_entity_name;
            
        WHEN 'kb_article' THEN
            UPDATE kb_articles 
            SET is_deleted = false,
                deleted_at = NULL,
                deleted_by_user_id = NULL,
                deleted_by_provider_id = NULL,
                deleted_by_name = NULL,
                delete_reason = NULL,
                restored_at = NOW(),
                restored_by_user_id = p_restored_by_user_id
            WHERE id = p_entity_id AND is_deleted = true
            RETURNING title INTO v_entity_name;
            
        ELSE
            RAISE EXCEPTION 'Unknown entity type: %', p_entity_type;
    END CASE;
    
    RETURN v_entity_name IS NOT NULL;
END;
$$;


--
-- Name: search_documents(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_documents(p_organization_id uuid, p_query text, p_limit integer DEFAULT 50) RETURNS TABLE(id uuid, title character varying, description text, folder_id uuid, company_id uuid, rank real)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT
        d.id,
        d.title,
        d.description,
        d.folder_id,
        d.company_id,
        ts_rank(
            to_tsvector('english', coalesce(d.title, '') || ' ' || coalesce(d.content_raw, '')),
            plainto_tsquery('english', p_query)
        ) as rank
    FROM documents d
    WHERE d.organization_id = p_organization_id
      AND to_tsvector('english', coalesce(d.title, '') || ' ' || coalesce(d.content_raw, ''))
          @@ plainto_tsquery('english', p_query)
    ORDER BY rank DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: search_kb_articles(uuid, text, character varying, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_kb_articles(p_organization_id uuid, p_query text, p_visibility character varying DEFAULT 'public'::character varying, p_category_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 10) RETURNS TABLE(id uuid, title character varying, summary text, slug character varying, category_id uuid, category_name character varying, relevance_score real, view_count integer, helpful_ratio numeric)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT
        a.id,
        a.title,
        a.summary,
        a.slug,
        a.category_id,
        c.name as category_name,
        ts_rank(
            to_tsvector('english', coalesce(a.title, '') || ' ' || coalesce(a.content_plain, '')),
            plainto_tsquery('english', p_query)
        ) as relevance_score,
        a.view_count,
        CASE
            WHEN (a.helpful_count + a.not_helpful_count) > 0
            THEN ROUND(a.helpful_count::DECIMAL * 100 / (a.helpful_count + a.not_helpful_count), 1)
            ELSE NULL
        END as helpful_ratio
    FROM kb_articles a
    LEFT JOIN kb_categories c ON a.category_id = c.id
    WHERE a.organization_id = p_organization_id
      AND a.status = 'published'
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
      AND (
          p_visibility = 'all'
          OR a.visibility = p_visibility
          OR (p_visibility = 'authenticated' AND a.visibility IN ('public', 'authenticated'))
      )
      AND (p_category_id IS NULL OR a.category_id = p_category_id)
      AND to_tsvector('english', coalesce(a.title, '') || ' ' || coalesce(a.content_plain, ''))
          @@ plainto_tsquery('english', p_query)
    ORDER BY relevance_score DESC, a.view_count DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: search_kb_articles_for_user(uuid, text, uuid, uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_kb_articles_for_user(p_organization_id uuid, p_query text, p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 10) RETURNS TABLE(id uuid, title character varying, summary text, slug character varying, category_id uuid, category_name character varying, category_slug character varying, visibility character varying, relevance_score real, view_count integer, helpful_ratio numeric, requires_acknowledgment boolean, is_acknowledged boolean, updated_at timestamp with time zone)
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_user_is_staff BOOLEAN := false;
    v_user_role_id UUID;
    v_contact_company_id UUID;
    v_contact_location_id UUID;
    v_contact_department_id UUID;
    v_contact_job_title_id UUID;
    v_contact_employment_type_id UUID;
BEGIN
    -- Get user attributes for filtering. Staff (may read `internal`
    -- articles): a role with admin:full or ticket access team/all, the same
    -- rule as the application (lib/access-policy.ts, lib/kb-visibility.ts).
    IF p_user_id IS NOT NULL THEN
        SELECT COALESCE(
                 (ur.permissions -> 'permissions') ? 'admin:full'
                 OR ur.permissions ->> 'ticket_access' IN ('team', 'all'),
                 false),
               u.role_id
        INTO v_user_is_staff, v_user_role_id
        FROM users u
        LEFT JOIN user_roles ur ON ur.id = u.role_id
        WHERE u.id = p_user_id;
    END IF;

    -- Get contact attributes using structured FK fields
    IF p_contact_id IS NOT NULL THEN
        SELECT
            c.company_id,
            c.location_id,
            c.department_id,
            c.job_title_id,
            c.employment_type_id
        INTO
            v_contact_company_id,
            v_contact_location_id,
            v_contact_department_id,
            v_contact_job_title_id,
            v_contact_employment_type_id
        FROM contacts c
        WHERE c.id = p_contact_id;
    END IF;

    RETURN QUERY
    SELECT
        a.id,
        a.title,
        a.summary,
        a.slug,
        a.category_id,
        c.name as category_name,
        c.slug as category_slug,
        a.visibility,
        ts_rank(
            to_tsvector('english', coalesce(a.title, '') || ' ' || coalesce(a.content_plain, '')),
            plainto_tsquery('english', p_query)
        ) as relevance_score,
        a.view_count,
        CASE
            WHEN (a.helpful_count + a.not_helpful_count) > 0
            THEN ROUND(a.helpful_count::DECIMAL * 100 / (a.helpful_count + a.not_helpful_count), 1)
            ELSE NULL
        END as helpful_ratio,
        a.requires_acknowledgment,
        CASE
            WHEN a.requires_acknowledgment THEN
                EXISTS (
                    SELECT 1 FROM kb_article_acknowledgments ack
                    WHERE ack.article_id = a.id
                    AND (ack.user_id = p_user_id OR ack.contact_id = p_contact_id)
                )
            ELSE NULL
        END as is_acknowledged,
        a.updated_at
    FROM kb_articles a
    LEFT JOIN kb_categories c ON a.category_id = c.id
    WHERE a.organization_id = p_organization_id
      AND a.status = 'published'
      AND a.is_deleted = false
      AND (a.expires_at IS NULL OR a.expires_at > NOW())
      AND (p_category_id IS NULL OR a.category_id = p_category_id)
      AND (
          p_query IS NULL
          OR p_query = ''
          OR to_tsvector('english', coalesce(a.title, '') || ' ' || coalesce(a.content_plain, ''))
             @@ plainto_tsquery('english', p_query)
      )
      AND (
          a.visibility = 'public'
          OR (a.visibility = 'authenticated' AND (p_user_id IS NOT NULL OR p_contact_id IS NOT NULL))
          OR (a.visibility = 'internal' AND p_user_id IS NOT NULL AND v_user_is_staff)
          OR (
              a.visibility = 'private'
              AND (
                  (v_user_role_id IS NOT NULL AND v_user_role_id = ANY(a.visible_to_roles))
                  OR (v_contact_company_id IS NOT NULL AND v_contact_company_id = ANY(a.visible_to_companies))
                  OR (v_contact_location_id IS NOT NULL AND v_contact_location_id = ANY(a.visible_to_locations))
                  OR (v_contact_department_id IS NOT NULL AND v_contact_department_id = ANY(a.visible_to_departments))
                  OR (v_contact_job_title_id IS NOT NULL AND v_contact_job_title_id = ANY(a.visible_to_job_titles))
                  OR (v_contact_employment_type_id IS NOT NULL AND v_contact_employment_type_id = ANY(a.visible_to_employment_types))
              )
          )
      )
    ORDER BY relevance_score DESC, a.view_count DESC
    LIMIT p_limit;
END;
$$;


--
-- Name: seed_asset_master_data(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seed_asset_master_data(p_organization_id uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_type_id UUID;
    v_os_id UUID;
BEGIN
    -- Asset Types (if they don't already exist for this org)

    -- Computer
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Computer', 'Desktops, laptops, workstations', 'computer-desktop', 'blue')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Desktop', 'desktop', 1),
            (p_organization_id, v_type_id, 'Laptop', 'laptop', 2),
            (p_organization_id, v_type_id, 'Workstation', 'workstation', 3),
            (p_organization_id, v_type_id, 'Mini PC', 'mini-pc', 4),
            (p_organization_id, v_type_id, 'All-in-One', 'all-in-one', 5)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Mobile Device
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Mobile Device', 'Phones and tablets', 'device-phone-mobile', 'green')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Phone', 'phone', 1),
            (p_organization_id, v_type_id, 'Tablet', 'tablet', 2)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Network Equipment
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Network Equipment', 'Routers, switches, firewalls, APs', 'signal', 'amber')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Router', 'router', 1),
            (p_organization_id, v_type_id, 'Switch', 'switch', 2),
            (p_organization_id, v_type_id, 'Firewall', 'firewall', 3),
            (p_organization_id, v_type_id, 'Access Point', 'access-point', 4),
            (p_organization_id, v_type_id, 'Load Balancer', 'load-balancer', 5),
            (p_organization_id, v_type_id, 'Modem', 'modem', 6)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Server
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Server', 'Physical and virtual servers', 'server-stack', 'purple')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Rack Server', 'rack-server', 1),
            (p_organization_id, v_type_id, 'Tower Server', 'tower-server', 2),
            (p_organization_id, v_type_id, 'Virtual Machine', 'virtual-machine', 3),
            (p_organization_id, v_type_id, 'Cloud Instance', 'cloud-instance', 4)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Peripheral
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Peripheral', 'Monitors, printers, docking stations, etc.', 'printer', 'slate')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Monitor', 'monitor', 1),
            (p_organization_id, v_type_id, 'Printer', 'printer', 2),
            (p_organization_id, v_type_id, 'Scanner', 'scanner', 3),
            (p_organization_id, v_type_id, 'Docking Station', 'docking-station', 4),
            (p_organization_id, v_type_id, 'Webcam', 'webcam', 5),
            (p_organization_id, v_type_id, 'Headset', 'headset', 6),
            (p_organization_id, v_type_id, 'Keyboard', 'keyboard', 7),
            (p_organization_id, v_type_id, 'Mouse', 'mouse', 8),
            (p_organization_id, v_type_id, 'Speaker', 'speaker', 9),
            (p_organization_id, v_type_id, 'KVM Switch', 'kvm-switch', 10)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Storage
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Storage', 'NAS, SAN, external drives', 'circle-stack', 'cyan')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'NAS', 'nas', 1),
            (p_organization_id, v_type_id, 'SAN', 'san', 2),
            (p_organization_id, v_type_id, 'External Drive', 'external-drive', 3),
            (p_organization_id, v_type_id, 'USB Drive', 'usb-drive', 4),
            (p_organization_id, v_type_id, 'Tape Library', 'tape-library', 5)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Software License
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Software License', 'Desktop, server, and SaaS licenses', 'key', 'emerald')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Desktop License', 'desktop-license', 1),
            (p_organization_id, v_type_id, 'Server License', 'server-license', 2),
            (p_organization_id, v_type_id, 'SaaS Subscription', 'saas-subscription', 3),
            (p_organization_id, v_type_id, 'Volume License', 'volume-license', 4),
            (p_organization_id, v_type_id, 'OEM License', 'oem-license', 5)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Power / UPS
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Power', 'UPS, PDU, generators', 'bolt', 'yellow')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'UPS', 'ups', 1),
            (p_organization_id, v_type_id, 'PDU', 'pdu', 2),
            (p_organization_id, v_type_id, 'Surge Protector', 'surge-protector', 3)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Furniture
    INSERT INTO asset_types (organization_id, name, description, icon, color)
    VALUES (p_organization_id, 'Furniture', 'Desks, chairs, standing desks', 'home', 'stone')
    ON CONFLICT (organization_id, name) DO NOTHING
    RETURNING id INTO v_type_id;
    IF v_type_id IS NOT NULL THEN
        INSERT INTO asset_subtypes (organization_id, asset_type_id, name, slug, sort_order) VALUES
            (p_organization_id, v_type_id, 'Desk', 'desk', 1),
            (p_organization_id, v_type_id, 'Chair', 'chair', 2),
            (p_organization_id, v_type_id, 'Standing Desk', 'standing-desk', 3),
            (p_organization_id, v_type_id, 'Monitor Arm', 'monitor-arm', 4),
            (p_organization_id, v_type_id, 'Filing Cabinet', 'filing-cabinet', 5)
        ON CONFLICT DO NOTHING;
    END IF;

    -- Seed common operating systems
    INSERT INTO operating_systems (organization_id, platform, name, version, sort_order) VALUES
        -- Windows
        (p_organization_id, 'windows', 'Windows 11 Pro', '24H2', 1),
        (p_organization_id, 'windows', 'Windows 11 Enterprise', '24H2', 2),
        (p_organization_id, 'windows', 'Windows 11 Home', '24H2', 3),
        (p_organization_id, 'windows', 'Windows 10 Pro', '22H2', 4),
        (p_organization_id, 'windows', 'Windows 10 Enterprise', '22H2', 5),
        (p_organization_id, 'windows', 'Windows Server 2022', 'Standard', 10),
        (p_organization_id, 'windows', 'Windows Server 2022', 'Datacenter', 11),
        (p_organization_id, 'windows', 'Windows Server 2019', 'Standard', 12),
        -- macOS
        (p_organization_id, 'macos', 'macOS Sequoia', '15', 20),
        (p_organization_id, 'macos', 'macOS Sonoma', '14', 21),
        (p_organization_id, 'macos', 'macOS Ventura', '13', 22),
        -- Linux
        (p_organization_id, 'linux', 'Ubuntu 24.04 LTS', '24.04', 30),
        (p_organization_id, 'linux', 'Ubuntu 22.04 LTS', '22.04', 31),
        (p_organization_id, 'linux', 'RHEL 9', '9', 32),
        (p_organization_id, 'linux', 'Debian 12', '12', 33),
        (p_organization_id, 'linux', 'Fedora 40', '40', 34),
        -- Mobile
        (p_organization_id, 'ios', 'iOS 18', '18', 40),
        (p_organization_id, 'ios', 'iOS 17', '17', 41),
        (p_organization_id, 'ios', 'iPadOS 18', '18', 42),
        (p_organization_id, 'android', 'Android 15', '15', 50),
        (p_organization_id, 'android', 'Android 14', '14', 51),
        -- ChromeOS
        (p_organization_id, 'chromeos', 'ChromeOS', NULL, 60)
    ON CONFLICT DO NOTHING;
END;
$$;


--
-- Name: service_licenses_seat_rules(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.service_licenses_seat_rules() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.seat_limit IS NULL THEN
    NEW.seat_limit := CASE WHEN NEW.seat_count IS NULL THEN 'not_entered' ELSE 'fixed' END;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
     AND EXISTS (SELECT 1 FROM public.item_links il
                  WHERE il.organization_id = OLD.organization_id
                    AND il.b_type = 'license' AND il.b_id = OLD.id
                    AND il.role IN ('license_holder', 'device_license')) THEN
    RAISE EXCEPTION 'service_licenses: the license has holders; take back every seat before changing who holds it'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: stamp_contact_link_erasure(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.stamp_contact_link_erasure() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_link  text := TG_ARGV[0];
  v_stamp text := TG_ARGV[1];
BEGIN
  -- Only the transition "named -> not named" is an erasure. A row that was
  -- already null stays as it is, and so does its existing stamp.
  IF (to_jsonb(OLD) ->> v_link) IS NOT NULL
     AND (to_jsonb(NEW) ->> v_link) IS NULL THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(v_stamp, NOW()));
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION stamp_contact_link_erasure(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.stamp_contact_link_erasure() IS 'BEFORE UPDATE trigger: stamps TG_ARGV[1] when the contact link in TG_ARGV[0] goes from set to null, which is what ON DELETE SET NULL does during a contact purge.';


--
-- Name: ticket_status_derive_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ticket_status_derive_state() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.mapped_state := NEW.base_status::text;
  NEW.is_closed := (NEW.base_status::text = 'closed');
  RETURN NEW;
END;
$$;


--
-- Name: update_category_path(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_category_path() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_parent_path TEXT;
    v_parent_depth INT;
BEGIN
    IF NEW.parent_id IS NULL THEN
        NEW.path := NEW.name;
        NEW.depth := 0;
    ELSE
        SELECT path, depth INTO v_parent_path, v_parent_depth 
        FROM ticket_categories WHERE id = NEW.parent_id;
        
        NEW.path := v_parent_path || ' > ' || NEW.name;
        NEW.depth := v_parent_depth + 1;
    END IF;
    
    RETURN NEW;
END;
$$;


--
-- Name: update_department_path(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_department_path() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
    v_parent_path TEXT;
    v_parent_depth INT;
BEGIN
    IF NEW.parent_id IS NULL THEN
        NEW.path := NEW.name;
        NEW.depth := 0;
    ELSE
        SELECT path, depth INTO v_parent_path, v_parent_depth 
        FROM departments WHERE id = NEW.parent_id;
        
        NEW.path := v_parent_path || '/' || NEW.name;
        NEW.depth := v_parent_depth + 1;
    END IF;
    
    RETURN NEW;
END;
$$;


--
-- Name: update_kb_category_count(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_kb_category_count() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
        UPDATE kb_categories SET article_count = (
            SELECT COUNT(*) FROM kb_articles
            WHERE category_id = NEW.category_id AND status = 'published'
        ) WHERE id = NEW.category_id;
    END IF;

    IF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' THEN
        UPDATE kb_categories SET article_count = (
            SELECT COUNT(*) FROM kb_articles
            WHERE category_id = OLD.category_id AND status = 'published'
        ) WHERE id = OLD.category_id;
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;


--
-- Name: verify_audit_log_chain(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.verify_audit_log_chain(p_from_seq bigint DEFAULT NULL::bigint) RETURNS TABLE(ok boolean, checked_rows bigint, unchained_legacy_rows bigint, chain_start_seq bigint, chain_end_seq bigint, first_break_id uuid, first_break_seq bigint, first_break_created_at timestamp with time zone, first_break_reason text)
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  r              audit_log;
  v_expected     varchar(64);
  v_checked      bigint := 0;
  v_legacy       bigint;
  v_start        bigint;
  v_end          bigint;
  v_break_id     uuid;
  v_break_seq    bigint;
  v_break_at     timestamptz;
  v_break_reason text;
  v_recomputed   varchar(64);
BEGIN
  SELECT COUNT(*) INTO v_legacy FROM audit_log WHERE hash_version = 0;

  -- Where to start, and what previous_hash the first inspected row must carry.
  IF p_from_seq IS NULL THEN
    -- Whole chain: the first chained row is the genesis and must have no
    -- predecessor.
    v_expected := NULL;
  ELSE
    -- Partial verification from a known-good point: trust that row's own
    -- previous_hash as the seed. Content hashes are still checked.
    SELECT previous_hash INTO v_expected
      FROM audit_log
     WHERE hash_version >= 1 AND chain_seq >= p_from_seq
     ORDER BY chain_seq
     LIMIT 1;
  END IF;

  FOR r IN
    SELECT *
      FROM audit_log
     WHERE hash_version >= 1
       AND (p_from_seq IS NULL OR chain_seq >= p_from_seq)
     ORDER BY chain_seq
  LOOP
    IF v_start IS NULL THEN
      v_start := r.chain_seq;
    END IF;
    v_end     := r.chain_seq;
    v_checked := v_checked + 1;

    IF r.hash_version <> 1 THEN
      v_break_id     := r.id;
      v_break_seq    := r.chain_seq;
      v_break_at     := r.created_at;
      v_break_reason := format('unsupported_hash_version: row carries hash_version %s, this verifier knows v1', r.hash_version);
      EXIT;
    END IF;

    -- (a) The link. Catches a DELETED row: the successor still points at the
    --     hash of a row that is no longer in front of it.
    IF r.previous_hash IS DISTINCT FROM v_expected THEN
      v_break_id     := r.id;
      v_break_seq    := r.chain_seq;
      v_break_at     := r.created_at;
      v_break_reason := format(
        'chain_link_mismatch: row previous_hash=%s but predecessor record_hash=%s (a row before this one was removed or altered)',
        COALESCE(r.previous_hash, '<genesis>'), COALESCE(v_expected, '<genesis>'));
      EXIT;
    END IF;

    -- (b) The content. Catches an EDITED row.
    v_recomputed := audit_log_record_hash(r);
    IF v_recomputed <> r.record_hash THEN
      v_break_id     := r.id;
      v_break_seq    := r.chain_seq;
      v_break_at     := r.created_at;
      v_break_reason := format(
        'record_hash_mismatch: stored=%s recomputed=%s (this row''s contents were altered)',
        r.record_hash, v_recomputed);
      EXIT;
    END IF;

    v_expected := r.record_hash;
  END LOOP;

  RETURN QUERY SELECT
    v_break_reason IS NULL,
    v_checked,
    v_legacy,
    v_start,
    v_end,
    v_break_id,
    v_break_seq,
    v_break_at,
    v_break_reason;
END $$;


--
-- Name: FUNCTION verify_audit_log_chain(p_from_seq bigint); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.verify_audit_log_chain(p_from_seq bigint) IS 'Walks the audit_log hash chain in chain_seq order and returns the FIRST break with its row id, chain_seq, created_at and reason (chain_link_mismatch | record_hash_mismatch | unsupported_hash_version). Rows written before migration 098 (hash_version 0) are counted separately, never treated as verified. Pass p_from_seq to verify a suffix from a known-good point.';


--
-- Name: account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account (
    id text NOT NULL,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamp without time zone,
    "refreshTokenExpiresAt" timestamp without time zone,
    scope text,
    password text,
    "createdAt" timestamp without time zone DEFAULT now(),
    "updatedAt" timestamp without time zone DEFAULT now()
);


--
-- Name: ai_chat_data_access_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_chat_data_access_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    resource_type character varying(50) NOT NULL,
    resource_id uuid,
    action character varying(50) NOT NULL,
    query_text text,
    results_count integer,
    access_granted boolean NOT NULL,
    denial_reason text,
    redacted_fields text[],
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: ai_chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    role character varying(20) NOT NULL,
    content text NOT NULL,
    tokens_used integer,
    model_used character varying(100),
    created_at timestamp with time zone DEFAULT now(),
    message_type character varying(50) DEFAULT 'text'::character varying,
    suggested_action jsonb,
    action_taken jsonb,
    kb_articles_referenced uuid[],
    was_helpful boolean,
    metadata jsonb DEFAULT '{}'::jsonb,
    kb_gap boolean DEFAULT false,
    kb_gap_processed boolean DEFAULT false
);


--
-- Name: ai_chat_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_chat_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    context_type character varying(50),
    context_id uuid,
    title character varying(255),
    status character varying(20) DEFAULT 'active'::character varying,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    chat_type character varying(20) DEFAULT 'general'::character varying,
    channel character varying(20) DEFAULT 'web'::character varying,
    is_support_chat boolean DEFAULT false,
    resolution_status character varying(20),
    created_ticket_id uuid,
    escalated_to_user_id uuid,
    escalated_at timestamp with time zone,
    satisfaction_rating integer,
    satisfaction_feedback text,
    resolved_at timestamp with time zone,
    context_level public.chat_context_level DEFAULT 'end_user'::public.chat_context_level,
    contact_id uuid,
    provider_access_grant_id uuid,
    CONSTRAINT ai_chat_sessions_satisfaction_rating_check CHECK (((satisfaction_rating >= 1) AND (satisfaction_rating <= 5)))
);


--
-- Name: ai_data_access_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_data_access_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    context_level public.chat_context_level NOT NULL,
    resource_type character varying(50) NOT NULL,
    can_read boolean DEFAULT false,
    can_search boolean DEFAULT false,
    scope_restrictions jsonb DEFAULT '{}'::jsonb,
    redacted_fields text[] DEFAULT '{}'::text[],
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: ai_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_models (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider_id uuid NOT NULL,
    model_name character varying(100) NOT NULL,
    display_name character varying(100),
    use_case character varying(50) DEFAULT 'general'::character varying,
    system_prompt text,
    temperature numeric(3,2) DEFAULT 0.7,
    max_tokens integer DEFAULT 2000,
    is_default boolean DEFAULT false,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: ai_prompt_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_prompt_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    prompt_key character varying(50) NOT NULL,
    instructions text,
    default_hash character(64) NOT NULL,
    action character varying(20) NOT NULL,
    restored_from uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_prompt_versions_action_check CHECK (((action)::text = ANY ((ARRAY['saved'::character varying, 'reset'::character varying, 'restored'::character varying, 'carried_over'::character varying])::text[]))),
    CONSTRAINT ai_prompt_versions_length_check CHECK (((instructions IS NULL) OR ((length(btrim(instructions)) >= 1) AND (length(btrim(instructions)) <= 20000)))),
    CONSTRAINT ai_prompt_versions_reset_check CHECK ((((action)::text = 'reset'::text) = (instructions IS NULL)))
);


--
-- Name: ai_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    api_url character varying(500),
    api_key_encrypted text,
    is_active boolean DEFAULT true,
    is_default boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    provider_type character varying(50) DEFAULT 'ollama'::character varying,
    is_local boolean DEFAULT false,
    embedding_model character varying(100),
    embedding_dimension integer,
    embedding_api_url character varying(500),
    last_connection_status character varying(20) DEFAULT 'unknown'::character varying,
    last_connection_at timestamp with time zone,
    last_connection_error text
);


--
-- Name: ai_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    response_mode character varying(20) DEFAULT 'balanced'::character varying NOT NULL,
    auto_draft_threshold integer DEFAULT 3 NOT NULL,
    session_retention_days integer DEFAULT 90 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_settings_auto_draft_threshold_check CHECK (((auto_draft_threshold >= 0) AND (auto_draft_threshold <= 20))),
    CONSTRAINT ai_settings_response_mode_check CHECK (((response_mode)::text = ANY (ARRAY[('strict'::character varying)::text, ('balanced'::character varying)::text, ('open'::character varying)::text]))),
    CONSTRAINT ai_settings_session_retention_days_check CHECK (((session_retention_days >= 7) AND (session_retention_days <= 365)))
);


--
-- Name: ai_triage_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_triage_results (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    triaged_at timestamp with time zone DEFAULT now(),
    ai_response jsonb,
    suggested_category character varying(50),
    suggested_subcategory_id uuid,
    category_confidence numeric(3,2),
    category_accepted boolean,
    suggested_priority character varying(20),
    priority_confidence numeric(3,2),
    priority_accepted boolean,
    suggested_team_id uuid,
    suggested_user_id uuid,
    routing_confidence numeric(3,2),
    routing_accepted boolean,
    suggested_kb_articles uuid[],
    kb_confidence numeric(3,2),
    kb_article_used uuid,
    similar_ticket_ids uuid[],
    similar_confidence numeric(3,2),
    was_auto_categorized boolean DEFAULT false,
    was_auto_prioritized boolean DEFAULT false,
    was_auto_routed boolean DEFAULT false,
    was_auto_assigned boolean DEFAULT false,
    agent_feedback character varying(20),
    feedback_notes text,
    feedback_at timestamp with time zone,
    feedback_by uuid
);


--
-- Name: api_key_usage_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
)
PARTITION BY RANGE (created_at);


--
-- Name: api_key_usage_logs_2026_03; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_03 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_04; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_04 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_05; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_05 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_06; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_06 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_07; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_07 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_08; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_08 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_09; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_09 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_10; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_10 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_key_usage_logs_2026_11; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_key_usage_logs_2026_11 (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    method character varying(10) NOT NULL,
    path text NOT NULL,
    status_code integer,
    required_scope character varying(100),
    scope_granted boolean,
    duration_ms integer,
    request_ip character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acting_user_email character varying(320),
    action_ticket_ref character varying(60)
);


--
-- Name: api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    key_hash character varying(255) NOT NULL,
    key_prefix character varying(20),
    permissions jsonb DEFAULT '[]'::jsonb,
    rate_limit integer DEFAULT 1000,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    is_active boolean DEFAULT true,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    ai_context_level character varying(20) DEFAULT 'end_user'::character varying,
    scopes text[] DEFAULT '{}'::text[] NOT NULL,
    key_type character varying(32) DEFAULT 'standard'::character varying NOT NULL,
    provider_name character varying(200),
    provider_contact_email character varying(255),
    provider_company character varying(200),
    allowed_ips text[],
    allowed_hours_start time without time zone,
    allowed_hours_end time without time zone,
    allowed_days integer[],
    rate_limit_per_minute integer,
    rate_limit_per_hour integer,
    rate_limit_per_day integer,
    requires_contract boolean DEFAULT false NOT NULL,
    required_contract_id uuid,
    contract_acknowledged boolean DEFAULT false NOT NULL,
    is_revoked boolean DEFAULT false NOT NULL,
    revoked_at timestamp with time zone,
    revoked_by uuid,
    revoked_reason text,
    total_requests bigint DEFAULT 0 NOT NULL,
    last_used_ip character varying(45),
    key_owner_user_id uuid,
    migrated_at timestamp with time zone,
    pairing_window_expires_at timestamp with time zone,
    paired_at timestamp with time zone,
    paired_from_ip text,
    paired_user_agent text,
    parent_key_id uuid,
    CONSTRAINT api_keys_key_type_chk CHECK (((key_type)::text = ANY (ARRAY[('personal'::character varying)::text, ('mtp-polling'::character varying)::text, ('delegated-write'::character varying)::text, ('standard'::character varying)::text, ('aegis-mtp-pairing'::character varying)::text])))
);


--
-- Name: applications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.applications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon_url text,
    access_levels jsonb DEFAULT '["Standard"]'::jsonb,
    requires_approval boolean DEFAULT true,
    approval_levels integer DEFAULT 1,
    provisioning_notes text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    service_id uuid NOT NULL
);


--
-- Name: COLUMN applications.service_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.applications.service_id IS 'The service this application belongs to (migration 111).';


--
-- Name: approval_workflow_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.approval_workflow_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    step_order integer NOT NULL,
    name character varying(255),
    approver_type character varying(50) NOT NULL,
    approver_id uuid,
    approval_mode character varying(20) DEFAULT 'any'::character varying,
    required_approvals integer DEFAULT 1,
    can_skip boolean DEFAULT false,
    skip_if_same_approver boolean DEFAULT true,
    timeout_hours integer DEFAULT 48,
    timeout_action character varying(20) DEFAULT 'escalate'::character varying,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: approval_workflows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.approval_workflows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    workflow_type character varying(50) DEFAULT 'sequential'::character varying,
    auto_approve_conditions jsonb,
    escalation_enabled boolean DEFAULT false,
    escalation_after_hours integer DEFAULT 48,
    escalation_to uuid,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: asset_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_models (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    asset_subtype_id uuid NOT NULL,
    vendor_id uuid,
    name character varying(255) NOT NULL,
    model_number character varying(100),
    description text,
    end_of_life_date date,
    end_of_support_date date,
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: asset_subtypes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_subtypes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    asset_type_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    slug character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: asset_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_types (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    color character varying(20),
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    asset_tag character varying(100),
    type_id uuid,
    make character varying(100),
    model character varying(100),
    serial_number character varying(100),
    os character varying(100),
    os_version character varying(100),
    purchase_date date,
    purchase_cost numeric(10,2),
    vendor_id uuid,
    warranty_expire date,
    warranty_notes text,
    company_id uuid,
    contact_id uuid,
    location_id uuid,
    physical_location character varying(255),
    status character varying(50) DEFAULT 'active'::character varying,
    install_date date,
    retire_date date,
    primary_ip character varying(45),
    primary_mac character varying(17),
    hostname character varying(255),
    domain character varying(255),
    uri character varying(500),
    notes text,
    is_important boolean DEFAULT false,
    is_managed boolean DEFAULT true,
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    is_requestable boolean DEFAULT false,
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(200),
    delete_reason text,
    created_by_provider_id uuid,
    created_by_provider_name character varying(200),
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(200),
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    subtype_id uuid,
    model_id uuid,
    external_source character varying(50),
    external_id character varying(255),
    external_data jsonb DEFAULT '{}'::jsonb,
    last_synced_at timestamp with time zone,
    os_id uuid,
    legal_hold boolean DEFAULT false,
    ownership character varying(20) DEFAULT 'owned'::character varying NOT NULL,
    owned_by_company_id uuid,
    ownership_ends_on date,
    CONSTRAINT assets_ownership_check CHECK (((ownership)::text = ANY ((ARRAY['owned'::character varying, 'leased'::character varying, 'vendor_owned'::character varying, 'rented'::character varying])::text[]))),
    CONSTRAINT assets_ownership_company_check CHECK ((((ownership)::text = 'owned'::text) = (owned_by_company_id IS NULL))),
    CONSTRAINT assets_ownership_ends_check CHECK ((((ownership)::text <> 'owned'::text) OR (ownership_ends_on IS NULL)))
);


--
-- Name: COLUMN assets.ownership; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.assets.ownership IS 'owned (default), leased, vendor_owned or rented: whether the organization owns the asset or only uses it (migration 109).';


--
-- Name: COLUMN assets.owned_by_company_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.assets.owned_by_company_id IS 'The company that owns an asset the organization does not own; set exactly when ownership is not owned.';


--
-- Name: COLUMN assets.ownership_ends_on; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.assets.ownership_ends_on IS 'When a lease or rental ends, or a vendor takes the asset back; empty for owned assets.';


--
-- Name: audit_log_chain_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_log_chain_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: backlog_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.backlog_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    backlog_item_id uuid NOT NULL,
    user_id uuid,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: cascade_revocation_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cascade_revocation_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    pairing_key_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    reason text NOT NULL,
    state character varying(16) DEFAULT 'queued'::character varying NOT NULL,
    queued_at timestamp with time zone DEFAULT now() NOT NULL,
    commit_after timestamp with time zone DEFAULT (now() + '00:01:00'::interval) NOT NULL,
    committed_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    failure_reason text,
    cascade_audit_id uuid,
    CONSTRAINT cascade_revocation_queue_state_check CHECK (((state)::text = ANY (ARRAY[('queued'::character varying)::text, ('cancelled'::character varying)::text, ('committed'::character varying)::text, ('failed'::character varying)::text])))
);


--
-- Name: catalog_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    color character varying(20),
    parent_id uuid,
    display_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: catalog_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.catalog_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    short_description character varying(500),
    description text,
    category_id uuid,
    item_type character varying(50) NOT NULL,
    resource_type character varying(50),
    resource_id uuid,
    resource_config jsonb DEFAULT '{}'::jsonb,
    icon character varying(50),
    image_url character varying(500),
    display_order integer DEFAULT 0,
    is_requestable boolean DEFAULT true,
    approval_workflow_id uuid,
    available_to character varying(50) DEFAULT 'all'::character varying,
    available_to_roles uuid[],
    available_to_groups uuid[],
    estimated_fulfillment_days integer DEFAULT 3,
    fulfillment_instructions text,
    fulfillment_team uuid,
    has_cost boolean DEFAULT false,
    cost_type character varying(20),
    cost_amount numeric(10,2),
    currency_code character varying(3) DEFAULT 'USD'::character varying,
    cost_center character varying(100),
    track_inventory boolean DEFAULT false,
    available_quantity integer,
    request_form jsonb DEFAULT '[]'::jsonb,
    is_active boolean DEFAULT true,
    tags character varying(100)[],
    slug character varying(100),
    approval_config jsonb DEFAULT '{"levels": []}'::jsonb,
    auto_category character varying(100),
    auto_subcategory character varying(100),
    application_id uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    approval_chain character varying(30),
    CONSTRAINT catalog_items_approval_chain_check CHECK (((approval_chain IS NULL) OR ((approval_chain)::text = ANY ((ARRAY['none'::character varying, 'manager'::character varying, 'service_owner'::character varying, 'manager_then_owner'::character varying, 'it'::character varying])::text[]))))
);


--
-- Name: COLUMN catalog_items.approval_chain; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.catalog_items.approval_chain IS 'Who approves requests for this item: none, manager, service_owner, manager_then_owner or it. NULL uses its application''s service, or the organization default when it has no application. Replaces requires_approval (migration 115).';


--
-- Name: certificates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.certificates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    domain_id uuid,
    name character varying(255) NOT NULL,
    domain_name character varying(255),
    san_domains text[],
    issuer character varying(255),
    issued_at date,
    expires_at date,
    serial_number character varying(255),
    fingerprint character varying(255),
    cert_type character varying(50),
    is_wildcard boolean DEFAULT false,
    public_key_encrypted text,
    private_key_encrypted text,
    chain_encrypted text,
    is_active boolean DEFAULT true,
    auto_renew boolean DEFAULT false,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: chat_support_metrics; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.chat_support_metrics AS
 SELECT date_trunc('day'::text, created_at) AS date,
    organization_id,
    chat_type,
    count(*) AS total_sessions,
    count(*) FILTER (WHERE is_support_chat) AS support_sessions,
    count(*) FILTER (WHERE ((resolution_status)::text = 'resolved_by_ai'::text)) AS resolved_by_ai,
    count(*) FILTER (WHERE ((resolution_status)::text = 'escalated'::text)) AS escalated,
    count(*) FILTER (WHERE ((resolution_status)::text = 'ticket_created'::text)) AS tickets_created,
    round((((count(*) FILTER (WHERE ((resolution_status)::text = 'resolved_by_ai'::text)))::numeric * (100)::numeric) / (NULLIF(count(*) FILTER (WHERE (resolution_status IS NOT NULL)), 0))::numeric), 1) AS ai_resolution_rate,
    round(avg(satisfaction_rating), 2) AS avg_satisfaction,
    count(*) FILTER (WHERE (satisfaction_rating >= 4)) AS satisfied_count,
    round(avg((EXTRACT(epoch FROM (resolved_at - created_at)) / (60)::numeric)), 1) AS avg_resolution_minutes
   FROM public.ai_chat_sessions s
  WHERE (is_support_chat = true)
  GROUP BY (date_trunc('day'::text, created_at)), organization_id, chat_type;


--
-- Name: chat_ticket_conversions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_ticket_conversions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    ticket_id uuid NOT NULL,
    created_by character varying(20),
    ai_suggested_fields jsonb,
    user_modified_fields jsonb,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: checklist_template_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_template_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    title character varying(255) NOT NULL,
    description text,
    sort_order integer DEFAULT 0,
    is_required boolean DEFAULT false,
    service_category character varying(100),
    default_assignee_type character varying(50) DEFAULT 'ticket_assignee'::character varying,
    default_assignee_id uuid,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: checklist_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    category_id uuid,
    is_active boolean DEFAULT true,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: companies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.companies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    abbreviation character varying(20),
    type character varying(50) DEFAULT 'client'::character varying,
    website character varying(255),
    phone character varying(50),
    email character varying(255),
    address text,
    city character varying(100),
    state character varying(100),
    zip character varying(20),
    country character varying(100),
    tax_id character varying(100),
    industry character varying(100),
    employee_count integer,
    currency_code character varying(3) DEFAULT 'USD'::character varying,
    net_terms integer DEFAULT 30,
    hourly_rate numeric(10,2),
    notes text,
    referral_source character varying(255),
    is_active boolean DEFAULT true,
    is_lead boolean DEFAULT false,
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    external_source character varying(50),
    external_id character varying(255),
    last_synced_at timestamp with time zone,
    support_phone character varying(50),
    support_email character varying(255),
    support_url character varying(500),
    account_number character varying(100),
    account_manager character varying(100),
    account_manager_email character varying(255),
    account_manager_phone character varying(50)
);


--
-- Name: clients; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.clients AS
 SELECT id,
    organization_id,
    name,
    abbreviation,
    type,
    website,
    phone,
    email,
    address,
    city,
    state,
    zip,
    country,
    tax_id,
    industry,
    employee_count,
    currency_code,
    net_terms,
    hourly_rate,
    notes,
    referral_source,
    is_active,
    is_lead,
    tags,
    custom_fields,
    created_at,
    updated_at,
    external_source,
    external_id,
    last_synced_at,
    support_phone,
    support_email,
    support_url,
    account_number,
    account_manager,
    account_manager_email,
    account_manager_phone
   FROM public.companies;


--
-- Name: contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    location_id uuid,
    first_name character varying(100),
    last_name character varying(100),
    email character varying(255),
    phone character varying(50),
    mobile character varying(50),
    title character varying(100),
    department_legacy character varying(100),
    photo_url character varying(500),
    is_primary boolean DEFAULT false,
    is_technical boolean DEFAULT false,
    is_billing boolean DEFAULT false,
    is_vip boolean DEFAULT false,
    has_portal_access boolean DEFAULT false,
    portal_password_hash character varying(255),
    portal_pin character varying(10),
    portal_last_login timestamp with time zone,
    notes text,
    is_active boolean DEFAULT true,
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    reports_to_id uuid,
    job_title character varying(255),
    employee_id character varying(50),
    start_date date,
    end_date date,
    contact_type character varying(50) DEFAULT 'employee'::character varying,
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(200),
    delete_reason text,
    created_by_provider_id uuid,
    created_by_provider_name character varying(200),
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(200),
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    external_source character varying(50),
    external_id character varying(255),
    last_synced_at timestamp with time zone,
    job_title_id uuid,
    department_id uuid,
    employment_type_id uuid,
    embedding public.vector,
    embedding_status character varying(20) DEFAULT 'pending'::character varying,
    embedding_model character varying(100),
    embedded_at timestamp with time zone,
    legal_hold boolean DEFAULT false
);


--
-- Name: credential_access_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credential_access_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    credential_id uuid NOT NULL,
    user_id uuid,
    action character varying(50) NOT NULL,
    ip_address character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: credential_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credential_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    color character varying(20),
    display_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: credential_reveal_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credential_reveal_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    credential_name character varying(200),
    revealed_by_type character varying(20) NOT NULL,
    revealed_by_user_id uuid,
    revealed_by_api_key_id uuid,
    revealed_by_name character varying(200),
    revealed_by_email character varying(255),
    reveal_method character varying(50),
    fields_revealed text[],
    ip_address character varying(45),
    user_agent text,
    session_id character varying(100),
    revealed_at timestamp with time zone DEFAULT now(),
    masked_at timestamp with time zone,
    view_duration_seconds integer,
    is_break_glass boolean DEFAULT false,
    break_glass_justification text,
    incident_created boolean DEFAULT false,
    incident_id uuid
);


--
-- Name: credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credentials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    name character varying(255) NOT NULL,
    description text,
    category character varying(100),
    username character varying(500),
    password_encrypted text,
    otp_secret_encrypted text,
    notes_encrypted text,
    uri character varying(500),
    uri_type character varying(50),
    is_important boolean DEFAULT false,
    expires_at timestamp with time zone,
    password_changed_at timestamp with time zone,
    tags character varying(100)[],
    custom_fields_encrypted text,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(200),
    delete_reason text,
    created_by_provider_id uuid,
    created_by_provider_name character varying(200),
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(200),
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    legal_hold boolean DEFAULT false
);


--
-- Name: data_retention_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.data_retention_policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    entity_type character varying(50) NOT NULL,
    retention_mode character varying(20) DEFAULT 'manual_only'::character varying NOT NULL,
    retention_days integer,
    exempt_if_closed boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT data_retention_policies_entity_type_check CHECK (((entity_type)::text = ANY (ARRAY[('contacts'::character varying)::text, ('tickets'::character varying)::text, ('assets'::character varying)::text, ('credentials'::character varying)::text, ('kb_articles'::character varying)::text, ('documents'::character varying)::text]))),
    CONSTRAINT data_retention_policies_retention_days_check CHECK (((retention_days IS NULL) OR (retention_days >= 365))),
    CONSTRAINT data_retention_policies_retention_mode_check CHECK (((retention_mode)::text = ANY (ARRAY[('manual_only'::character varying)::text, ('auto_purge'::character varying)::text])))
);


--
-- Name: delegation_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delegation_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    delegator_type character varying(50) NOT NULL,
    delegator_id uuid,
    action character varying(50) NOT NULL,
    target_scope character varying(50) NOT NULL,
    target_group_id uuid,
    requires_justification boolean DEFAULT false,
    max_cost numeric(10,2),
    allowed_catalog_categories uuid[],
    is_active boolean DEFAULT true,
    starts_at timestamp with time zone DEFAULT now(),
    ends_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: delegation_transfers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delegation_transfers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    delegator_id uuid NOT NULL,
    delegate_id uuid NOT NULL,
    delegation_type character varying(50) NOT NULL,
    actions character varying(50)[],
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    notify_on_action boolean DEFAULT true,
    reason text,
    is_active boolean DEFAULT true,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: departments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.departments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    code character varying(20),
    description text,
    parent_id uuid,
    head_contact_id uuid,
    cost_center character varying(50),
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    path text,
    depth integer DEFAULT 0,
    employee_count integer DEFAULT 0
);


--
-- Name: dns_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dns_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    domain_id uuid NOT NULL,
    record_type character varying(10) NOT NULL,
    name character varying(255) NOT NULL,
    value text NOT NULL,
    ttl integer DEFAULT 3600,
    priority integer,
    weight integer,
    port integer,
    notes text,
    is_managed boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: document_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    document_id uuid NOT NULL,
    file_name character varying(255) NOT NULL,
    file_type character varying(100),
    file_size bigint,
    storage_key text NOT NULL,
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: document_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    content text,
    category character varying(100),
    is_active boolean DEFAULT true,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: document_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    document_id uuid NOT NULL,
    version_number integer NOT NULL,
    title character varying(500) NOT NULL,
    content text,
    change_summary text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    folder_id uuid,
    title character varying(500) NOT NULL,
    description text,
    content text,
    content_raw text,
    is_public boolean DEFAULT false,
    is_pinned boolean DEFAULT false,
    is_template boolean DEFAULT false,
    is_important boolean DEFAULT false,
    view_count integer DEFAULT 0,
    last_viewed_at timestamp with time zone,
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_by uuid,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(200),
    delete_reason text,
    created_by_provider_id uuid,
    created_by_provider_name character varying(200),
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(200),
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    legal_hold boolean DEFAULT false
);


--
-- Name: domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.domains (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    name character varying(255) NOT NULL,
    description text,
    registrar character varying(255),
    registrar_url character varying(500),
    registered_at date,
    expires_at date,
    auto_renew boolean DEFAULT true,
    nameservers character varying(255)[],
    dns_provider character varying(255),
    webhost character varying(255),
    webhost_url character varying(500),
    mail_provider character varying(100),
    mx_records text[],
    is_active boolean DEFAULT true,
    is_important boolean DEFAULT false,
    notes text,
    tags character varying(100)[],
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: dynamic_group_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dynamic_group_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    group_id uuid NOT NULL,
    contact_id uuid,
    user_id uuid,
    asset_id uuid,
    membership_source character varying(20) DEFAULT 'dynamic'::character varying NOT NULL,
    rule_matched_at timestamp with time zone,
    is_active boolean DEFAULT true,
    joined_at timestamp with time zone DEFAULT now(),
    removed_at timestamp with time zone
);


--
-- Name: dynamic_group_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dynamic_group_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    group_id uuid NOT NULL,
    field_name character varying(100) NOT NULL,
    operator character varying(30) NOT NULL,
    value text,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: dynamic_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dynamic_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    group_type character varying(50) DEFAULT 'user'::character varying NOT NULL,
    membership_type character varying(20) DEFAULT 'dynamic'::character varying NOT NULL,
    rule_logic character varying(10) DEFAULT 'AND'::character varying,
    refresh_interval_minutes integer DEFAULT 60,
    last_evaluated_at timestamp with time zone,
    member_count integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by uuid
);


--
-- Name: email_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    provider character varying(20) NOT NULL,
    to_address character varying(320) NOT NULL,
    subject text,
    status character varying(20) NOT NULL,
    error_code character varying(50),
    error_message text,
    provider_message_id text,
    queue_job_id text,
    attempted_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_attempts_status_chk CHECK (((status)::text = ANY (ARRAY[('success'::character varying)::text, ('failed'::character varying)::text])))
);


--
-- Name: email_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    to_email character varying(255) NOT NULL,
    to_name character varying(255),
    cc_emails text[],
    bcc_emails text[],
    reply_to character varying(255),
    subject character varying(500) NOT NULL,
    body_text text,
    body_html text,
    attachments jsonb DEFAULT '[]'::jsonb,
    status character varying(20) DEFAULT 'pending'::character varying,
    priority integer DEFAULT 0,
    scheduled_at timestamp with time zone DEFAULT now(),
    sent_at timestamp with time zone,
    attempts integer DEFAULT 0,
    max_attempts integer DEFAULT 3,
    last_error text,
    next_retry_at timestamp with time zone,
    related_type character varying(50),
    related_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb,
    message_id character varying(255),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: email_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_settings (
    organization_id uuid NOT NULL,
    provider character varying(20) DEFAULT 'gmail-relay'::character varying NOT NULL,
    config_envelope text,
    from_address character varying(255) NOT NULL,
    from_name character varying(255),
    reply_to character varying(255),
    last_test_at timestamp with time zone,
    last_test_status character varying(20),
    last_test_error_message text,
    last_send_at timestamp with time zone,
    last_send_status character varying(20),
    last_send_error_message text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT email_settings_provider_chk CHECK (((provider)::text = ANY (ARRAY[('gmail-relay'::character varying)::text, ('gmail-smtp'::character varying)::text, ('resend'::character varying)::text, ('ses'::character varying)::text, ('sendgrid'::character varying)::text, ('smtp'::character varying)::text]))),
    CONSTRAINT email_settings_send_status_chk CHECK (((last_send_status IS NULL) OR ((last_send_status)::text = ANY (ARRAY[('success'::character varying)::text, ('failed'::character varying)::text])))),
    CONSTRAINT email_settings_test_status_chk CHECK (((last_test_status IS NULL) OR ((last_test_status)::text = ANY (ARRAY[('success'::character varying)::text, ('failed'::character varying)::text]))))
);


--
-- Name: employment_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.employment_types (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    code character varying(20),
    description text,
    max_access_level integer DEFAULT 100,
    requires_background_check boolean DEFAULT false,
    requires_nda boolean DEFAULT false,
    is_temporary boolean DEFAULT false,
    default_duration_days integer,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: feature_registry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feature_registry (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    feature_key character varying(100) NOT NULL,
    feature_name character varying(200) NOT NULL,
    description text,
    category character varying(50) NOT NULL,
    status character varying(20) DEFAULT 'coming_soon'::character varying NOT NULL,
    introduced_version character varying(20),
    stable_version character varying(20),
    deprecated_version character varying(20),
    icon character varying(50),
    badge_text character varying(50),
    badge_color character varying(20) DEFAULT 'gray'::character varying,
    depends_on text[],
    conflicts_with text[],
    default_enabled boolean DEFAULT false,
    can_disable boolean DEFAULT true,
    requires_restart boolean DEFAULT false,
    docs_url character varying(500),
    changelog_url character varying(500),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: folder_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folder_permissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    folder_id uuid NOT NULL,
    role character varying(50) NOT NULL,
    permission character varying(20) DEFAULT 'read'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    parent_id uuid,
    name character varying(255) NOT NULL,
    description text,
    icon character varying(50),
    display_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    is_restricted boolean DEFAULT false NOT NULL
);


--
-- Name: inbound_email_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbound_email_log (
    id bigint NOT NULL,
    mailbox_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    message_id text,
    in_reply_to text,
    references_chain text,
    from_address text,
    to_address text,
    subject text,
    raw_size_bytes integer,
    status character varying(40) NOT NULL,
    ticket_id uuid,
    reply_id uuid,
    match_path character varying(32),
    signature_validated boolean,
    sender_authorized boolean,
    signed_by_previous_key boolean,
    foreign_instance_uuid uuid,
    rejection_reason text,
    parse_error text,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    CONSTRAINT inbound_email_log_match_path_check CHECK (((match_path)::text = ANY (ARRAY[('duplicate'::character varying)::text, ('signed_valid'::character varying)::text, ('signed_invalid_replay'::character varying)::text, ('header_legacy'::character varying)::text, ('subject_token'::character varying)::text, ('foreign_instance'::character varying)::text, ('new'::character varying)::text]))),
    CONSTRAINT inbound_email_log_status_check CHECK (((status)::text = ANY (ARRAY[('received'::character varying)::text, ('parsed'::character varying)::text, ('threaded_existing'::character varying)::text, ('created_new'::character varying)::text, ('created_new_auth_failed_signed'::character varying)::text, ('created_new_auth_failed_header'::character varying)::text, ('rejected_bounce'::character varying)::text, ('rejected_autoresponder'::character varying)::text, ('rejected_loop'::character varying)::text, ('rejected_size'::character varying)::text, ('rejected_foreign_instance'::character varying)::text, ('failed_parse'::character varying)::text, ('failed_create'::character varying)::text])))
);


--
-- Name: inbound_email_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.inbound_email_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: inbound_email_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.inbound_email_log_id_seq OWNED BY public.inbound_email_log.id;


--
-- Name: inbound_mailboxes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbound_mailboxes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name text NOT NULL,
    host text NOT NULL,
    port integer DEFAULT 993 NOT NULL,
    use_tls boolean DEFAULT true NOT NULL,
    username text NOT NULL,
    password_encrypted text NOT NULL,
    folder text DEFAULT 'INBOX'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    poll_interval_seconds integer DEFAULT 60 NOT NULL,
    last_poll_at timestamp with time zone,
    last_poll_status character varying(16),
    last_poll_error text,
    last_uid_seen bigint,
    last_uidvalidity bigint,
    backfill_days_on_activation integer DEFAULT 0 NOT NULL,
    default_ticket_kind character varying(16) DEFAULT 'conversation'::character varying NOT NULL,
    shadow_mode boolean DEFAULT false NOT NULL,
    post_process_mode character varying(20) DEFAULT 'passive'::character varying NOT NULL,
    processed_folder text,
    reply_address text,
    message_id_host text,
    attachment_size_limit_bytes bigint DEFAULT 26214400 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inbound_mailboxes_backfill_days_on_activation_check CHECK (((backfill_days_on_activation >= 0) AND (backfill_days_on_activation <= 90))),
    CONSTRAINT inbound_mailboxes_default_ticket_kind_check CHECK (((default_ticket_kind)::text = ANY (ARRAY[('incident'::character varying)::text, ('request'::character varying)::text, ('conversation'::character varying)::text]))),
    CONSTRAINT inbound_mailboxes_last_poll_status_check CHECK (((last_poll_status)::text = ANY (ARRAY[('ok'::character varying)::text, ('auth_failed'::character varying)::text, ('connect_failed'::character varying)::text, ('parse_failed'::character varying)::text, ('unknown_error'::character varying)::text]))),
    CONSTRAINT inbound_mailboxes_poll_interval_seconds_check CHECK ((poll_interval_seconds >= 30)),
    CONSTRAINT inbound_mailboxes_post_process_mode_check CHECK (((post_process_mode)::text = ANY (ARRAY[('passive'::character varying)::text, ('mark_seen'::character varying)::text, ('move_processed'::character varying)::text, ('delete_processed'::character varying)::text])))
);


--
-- Name: item_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    a_type text NOT NULL,
    a_id uuid NOT NULL,
    b_type text NOT NULL,
    b_id uuid NOT NULL,
    role text,
    note text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT item_links_a_type_check CHECK ((a_type = ANY (ARRAY['application'::text, 'asset'::text, 'catalog_item'::text, 'credential'::text, 'contact'::text, 'kb_article'::text, 'document'::text, 'domain'::text, 'website'::text, 'certificate'::text, 'network'::text, 'location'::text, 'service'::text, 'license'::text, 'ticket'::text, 'recurring_ticket'::text, 'project'::text, 'company'::text]))),
    CONSTRAINT item_links_b_type_check CHECK ((b_type = ANY (ARRAY['application'::text, 'asset'::text, 'catalog_item'::text, 'credential'::text, 'contact'::text, 'kb_article'::text, 'document'::text, 'domain'::text, 'website'::text, 'certificate'::text, 'network'::text, 'location'::text, 'service'::text, 'license'::text, 'ticket'::text, 'recurring_ticket'::text, 'project'::text, 'company'::text]))),
    CONSTRAINT item_links_canonical_order CHECK ((((a_type COLLATE "C") < (b_type COLLATE "C")) OR ((a_type = b_type) AND (a_id < b_id)))),
    CONSTRAINT item_links_role_check CHECK (((role IS NULL) OR ((length(btrim(role)) >= 1) AND (length(btrim(role)) <= 50))))
);


--
-- Name: TABLE item_links; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.item_links IS 'Every link between two items (migration 107). Stored once in canonical order; read from both sides via lib/item-links.ts.';


--
-- Name: job_title_entitlements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_title_entitlements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    job_title_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    entitlement_type character varying(50) NOT NULL,
    resource_id uuid,
    resource_name character varying(255) NOT NULL,
    requires_approval boolean DEFAULT false,
    approval_workflow_id uuid,
    service_category character varying(100),
    default_assignee_type character varying(50) DEFAULT 'it_admin'::character varying,
    default_assignee_id uuid,
    task_title character varying(255),
    task_description text,
    is_required boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: job_titles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_titles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    department character varying(255),
    description text,
    is_active boolean DEFAULT true,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    cloned_from_id uuid,
    clone_notes text
);


--
-- Name: kb_article_acknowledgments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_article_acknowledgments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    article_id uuid NOT NULL,
    user_id uuid,
    contact_id uuid,
    ip_address character varying(45),
    user_agent text,
    article_version integer DEFAULT 1,
    acknowledged_at timestamp with time zone DEFAULT now()
);


--
-- Name: kb_article_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_article_chunks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    article_id uuid NOT NULL,
    chunk_index integer NOT NULL,
    chunk_text text NOT NULL,
    token_count integer,
    embedding public.vector,
    embedding_status character varying(20) DEFAULT 'pending'::character varying,
    embedding_model character varying(100),
    embedded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: kb_article_feedback; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_article_feedback (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    article_id uuid NOT NULL,
    session_id character varying(64) NOT NULL,
    is_helpful boolean NOT NULL,
    feedback_text text,
    feedback_category character varying(50),
    source character varying(30) DEFAULT 'public_kb'::character varying NOT NULL,
    ip_address character varying(45),
    user_agent text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid,
    updated_at timestamp with time zone
);


--
-- Name: kb_article_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_article_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    article_id uuid NOT NULL,
    storage_key text NOT NULL,
    original_filename character varying(255),
    mime_type character varying(100),
    byte_size bigint,
    sha256 character(64),
    extracted_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: kb_article_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_article_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    article_id uuid NOT NULL,
    version_number integer NOT NULL,
    title character varying(255),
    content text,
    content_plain text,
    summary text,
    change_note text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: kb_articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_articles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    title character varying(255) NOT NULL,
    slug character varying(255),
    summary text,
    content text,
    content_plain text,
    category_id uuid,
    author_id uuid,
    status character varying(20) DEFAULT 'draft'::character varying,
    visibility character varying(20) DEFAULT 'public'::character varying,
    is_published boolean DEFAULT false,
    published_at timestamp with time zone,
    view_count integer DEFAULT 0,
    helpful_count integer DEFAULT 0,
    not_helpful_count integer DEFAULT 0,
    requires_acknowledgment boolean DEFAULT false,
    acknowledgment_required_by date,
    expires_at timestamp with time zone,
    approved_by uuid,
    approved_at timestamp with time zone,
    submitted_for_review_at timestamp with time zone,
    visible_to_roles uuid[] DEFAULT '{}'::uuid[],
    visible_to_companies uuid[] DEFAULT '{}'::uuid[],
    visible_to_locations uuid[] DEFAULT '{}'::uuid[],
    visible_to_employment_types uuid[] DEFAULT '{}'::uuid[],
    acknowledgment_days integer,
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(255),
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(255),
    delete_reason text,
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    is_system boolean DEFAULT false,
    content_version integer DEFAULT 1,
    article_type character varying(20) DEFAULT 'standard'::character varying,
    tags character varying(100)[] DEFAULT '{}'::character varying[],
    assessment jsonb,
    assessment_dsl text,
    passing_score numeric(5,2) DEFAULT 80,
    is_assigned boolean DEFAULT false,
    embedding public.vector,
    embedding_status character varying(20) DEFAULT 'pending'::character varying,
    embedding_model character varying(100),
    embedded_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    legal_hold boolean DEFAULT false,
    required_for_audience_kind character varying(20) DEFAULT 'internal'::character varying NOT NULL,
    required_for_roles uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    required_for_departments uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    required_for_job_titles uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    required_for_employment_types uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    required_for_companies uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    required_for_locations uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    assessment_hash text,
    visible_to_departments uuid[] DEFAULT '{}'::uuid[],
    visible_to_job_titles uuid[] DEFAULT '{}'::uuid[],
    content_format character varying(20) DEFAULT 'html'::character varying NOT NULL,
    CONSTRAINT kb_articles_article_type_chk CHECK (((article_type)::text = ANY (ARRAY[('standard'::character varying)::text, ('policy'::character varying)::text, ('procedure'::character varying)::text, ('training'::character varying)::text]))),
    CONSTRAINT kb_articles_content_format_chk CHECK (((content_format)::text = ANY (ARRAY[('html'::character varying)::text, ('markdown'::character varying)::text]))),
    CONSTRAINT kb_articles_required_for_audience_kind_chk CHECK (((required_for_audience_kind)::text = ANY (ARRAY[('none'::character varying)::text, ('internal'::character varying)::text, ('targeted'::character varying)::text])))
);


--
-- Name: kb_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    slug character varying(100),
    icon character varying(50),
    color character varying(20),
    parent_id uuid,
    display_order integer DEFAULT 0,
    is_public boolean DEFAULT true,
    is_internal boolean DEFAULT false,
    article_count integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    inherit_visibility boolean DEFAULT true,
    visible_to_companies uuid[] DEFAULT '{}'::uuid[],
    visible_to_locations uuid[] DEFAULT '{}'::uuid[],
    visible_to_employment_types uuid[] DEFAULT '{}'::uuid[],
    is_system boolean DEFAULT false,
    visible_to_departments uuid[] DEFAULT '{}'::uuid[],
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT kb_categories_not_own_parent CHECK (((parent_id IS NULL) OR (parent_id <> id)))
);


--
-- Name: kb_contributors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_contributors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    contact_id uuid,
    display_name character varying(100),
    bio text,
    expertise_areas character varying(100)[],
    avatar_url character varying(500),
    articles_published integer DEFAULT 0,
    articles_drafted integer DEFAULT 0,
    total_views integer DEFAULT 0,
    total_helpful_votes integer DEFAULT 0,
    is_active boolean DEFAULT true,
    is_featured boolean DEFAULT false,
    requires_approval boolean DEFAULT true,
    can_self_publish boolean DEFAULT false,
    allowed_categories uuid[],
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT kb_contrib_target CHECK ((((user_id IS NOT NULL) AND (contact_id IS NULL)) OR ((user_id IS NULL) AND (contact_id IS NOT NULL))))
);


--
-- Name: kb_gaps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_gaps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    topic character varying(200) NOT NULL,
    search_queries text[] DEFAULT '{}'::text[],
    sample_questions text[] DEFAULT '{}'::text[],
    occurrence_count integer DEFAULT 1 NOT NULL,
    draft_article_id uuid,
    resolved_ticket_id uuid,
    status character varying(20) DEFAULT 'open'::character varying NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT kb_gaps_status_check CHECK (((status)::text = ANY (ARRAY[('open'::character varying)::text, ('draft_created'::character varying)::text, ('resolved'::character varying)::text, ('dismissed'::character varying)::text])))
);


--
-- Name: kb_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_images (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    storage_key text NOT NULL,
    file_name character varying(255) NOT NULL,
    content_type character varying(100) NOT NULL,
    size_bytes integer NOT NULL,
    source_url text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: kb_import_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_import_items (
    organization_id uuid NOT NULL,
    source character varying(30) NOT NULL,
    source_url text NOT NULL,
    source_type character varying(20) NOT NULL,
    source_id character varying(100) NOT NULL,
    target_type character varying(20) NOT NULL,
    target_id uuid NOT NULL,
    source_updated_at timestamp with time zone,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    run_id uuid
);


--
-- Name: kb_import_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_import_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    source character varying(30) NOT NULL,
    source_url text NOT NULL,
    source_version character varying(50),
    visibility character varying(20) NOT NULL,
    status character varying(20) DEFAULT 'running'::character varying NOT NULL,
    counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    problems jsonb DEFAULT '[]'::jsonb NOT NULL,
    error text,
    started_by uuid,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT kb_import_runs_status_chk CHECK (((status)::text = ANY ((ARRAY['running'::character varying, 'done'::character varying, 'failed'::character varying])::text[])))
);


--
-- Name: kb_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kb_permissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    contact_id uuid,
    role_id uuid,
    permission character varying(50) NOT NULL,
    category_ids uuid[],
    granted_by uuid,
    granted_at timestamp with time zone DEFAULT now(),
    expires_at timestamp with time zone,
    CONSTRAINT kb_perm_target CHECK ((((user_id IS NOT NULL) AND (contact_id IS NULL) AND (role_id IS NULL)) OR ((user_id IS NULL) AND (contact_id IS NOT NULL) AND (role_id IS NULL)) OR ((user_id IS NULL) AND (contact_id IS NULL) AND (role_id IS NOT NULL))))
);


--
-- Name: locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    name character varying(255) NOT NULL,
    address text,
    city character varying(100),
    state character varying(100),
    zip character varying(20),
    country character varying(100),
    phone character varying(50),
    is_primary boolean DEFAULT false,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: master_data_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.master_data_settings (
    organization_id uuid NOT NULL,
    enforce_departments boolean DEFAULT false,
    enforce_locations boolean DEFAULT false,
    enforce_job_titles boolean DEFAULT false,
    enforce_asset_types boolean DEFAULT false,
    enforce_asset_models boolean DEFAULT false,
    enforce_vendors boolean DEFAULT false,
    enforce_operating_systems boolean DEFAULT false,
    departments_migrated boolean DEFAULT false,
    locations_migrated boolean DEFAULT false,
    job_titles_migrated boolean DEFAULT false,
    allow_inline_creation boolean DEFAULT false,
    updated_at timestamp with time zone DEFAULT now(),
    updated_by uuid
);


--
-- Name: networks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.networks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    company_id uuid,
    location_id uuid,
    name character varying(255) NOT NULL,
    description text,
    network cidr NOT NULL,
    gateway character varying(45),
    subnet_mask character varying(45),
    broadcast character varying(45),
    dhcp_enabled boolean DEFAULT false,
    dhcp_start character varying(45),
    dhcp_end character varying(45),
    dhcp_server character varying(45),
    dns_servers character varying(45)[],
    vlan_id integer,
    vlan_name character varying(100),
    notes text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    type character varying(50) NOT NULL,
    title character varying(255),
    message text,
    link character varying(500),
    entity_type character varying(50),
    entity_id uuid,
    is_read boolean DEFAULT false,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: onboarding_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.onboarding_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    contact_id uuid,
    user_id uuid,
    job_title_id uuid,
    job_title_name character varying(255),
    department character varying(255),
    start_date date NOT NULL,
    manager_id uuid,
    buddy_id uuid,
    initiated_by uuid NOT NULL,
    location_id uuid,
    ticket_id uuid,
    status character varying(20) DEFAULT 'pending'::character varying,
    total_tasks integer DEFAULT 0,
    completed_tasks integer DEFAULT 0,
    notes text,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: operating_systems; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.operating_systems (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    platform character varying(50) NOT NULL,
    name character varying(100) NOT NULL,
    version character varying(50),
    build character varying(50),
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: organization_domains; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organization_domains (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    domain character varying(255) NOT NULL,
    domain_type character varying(20) DEFAULT 'internal'::character varying NOT NULL,
    auto_contact_type character varying(20) DEFAULT 'employee'::character varying,
    auto_role_id uuid,
    auto_department character varying(100),
    is_verified boolean DEFAULT false,
    verified_at timestamp with time zone,
    verification_token character varying(100),
    sso_enabled boolean DEFAULT false,
    sso_provider character varying(50),
    sso_config jsonb DEFAULT '{}'::jsonb,
    allow_self_registration boolean DEFAULT true,
    require_email_verification boolean DEFAULT false,
    auto_approve_users boolean DEFAULT true,
    description text,
    is_primary boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: organization_feature_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organization_feature_flags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    feature_key character varying(100) NOT NULL,
    enabled boolean NOT NULL,
    enabled_at timestamp with time zone,
    enabled_by uuid,
    beta_acknowledged boolean DEFAULT false,
    beta_acknowledged_at timestamp with time zone,
    beta_acknowledged_by uuid,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: organizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.organizations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(255) NOT NULL,
    domain character varying(255),
    phone character varying(50),
    email character varying(255),
    address text,
    city character varying(100),
    state character varying(100),
    zip character varying(20),
    country character varying(100),
    website character varying(255),
    logo_url character varying(500),
    timezone character varying(50) DEFAULT 'UTC'::character varying,
    locale character varying(10) DEFAULT 'en-US'::character varying,
    currency character varying(3) DEFAULT 'USD'::character varying,
    settings jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    ui_mode character varying(20) DEFAULT 'standard'::character varying,
    onboarding_completed boolean DEFAULT false,
    onboarding_step integer DEFAULT 0,
    industry character varying(50),
    team_size character varying(20),
    instance_id character varying(50),
    license_key character varying(25),
    telemetry_tier integer DEFAULT 0,
    portal_guidance_enabled boolean DEFAULT true,
    migration_banner_dismissed_at timestamp with time zone
);


--
-- Name: passkey; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.passkey (
    id text NOT NULL,
    name text,
    "publicKey" text NOT NULL,
    "userId" text NOT NULL,
    "credentialID" text NOT NULL,
    counter integer NOT NULL,
    "deviceType" text NOT NULL,
    "backedUp" boolean NOT NULL,
    transports text,
    "createdAt" timestamp without time zone DEFAULT now(),
    aaguid text
);


--
-- Name: password_setup_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_setup_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    purpose character varying(16) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT password_setup_tokens_purpose_chk CHECK (((purpose)::text = ANY (ARRAY['invite'::text, 'reset'::text])))
);


--
-- Name: project_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.project_number_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: projects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    project_number character varying(50),
    category character varying(100),
    project_type character varying(50),
    contact_id uuid,
    status character varying(50) DEFAULT 'planning'::character varying,
    priority character varying(20) DEFAULT 'medium'::character varying,
    health character varying(20) DEFAULT 'on_track'::character varying,
    start_date date,
    target_end_date date,
    actual_end_date date,
    budget_hours integer,
    budget_amount numeric(12,2),
    currency character varying(3) DEFAULT 'USD'::character varying,
    percent_complete integer DEFAULT 0,
    hours_logged numeric(10,2) DEFAULT 0,
    amount_spent numeric(12,2) DEFAULT 0,
    manager_id uuid,
    team_members uuid[],
    parent_project_id uuid,
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    notes text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    archived_at timestamp with time zone,
    CONSTRAINT projects_percent_complete_check CHECK (((percent_complete >= 0) AND (percent_complete <= 100)))
);


--
-- Name: provider_access_grants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_access_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    permissions text[] DEFAULT '{}'::text[] NOT NULL,
    scope_config jsonb DEFAULT '{}'::jsonb,
    valid_from timestamp with time zone DEFAULT now(),
    valid_until timestamp with time zone,
    is_active boolean DEFAULT true,
    approved_by uuid,
    approved_at timestamp with time zone,
    approval_notes text,
    revoked_by uuid,
    revoked_at timestamp with time zone,
    revocation_reason text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: provider_action_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_action_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    api_key_id uuid NOT NULL,
    provider_name character varying(200),
    provider_user_name character varying(200),
    provider_user_email character varying(255),
    action character varying(100) NOT NULL,
    scope_used character varying(100),
    resource_type character varying(50),
    resource_id uuid,
    resource_name character varying(500),
    request_method character varying(10),
    request_path character varying(500),
    request_body_hash character varying(64),
    response_status integer,
    response_success boolean,
    error_message text,
    ip_address character varying(45),
    user_agent text,
    request_id character varying(100),
    started_at timestamp with time zone DEFAULT now(),
    completed_at timestamp with time zone,
    duration_ms integer,
    fields_accessed text[],
    fields_modified text[],
    old_values jsonb,
    new_values jsonb
);


--
-- Name: provider_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider_id uuid NOT NULL,
    external_user_id character varying(100) NOT NULL,
    email character varying(255) NOT NULL,
    name character varying(255),
    is_active boolean DEFAULT true,
    last_access_at timestamp with time zone,
    current_session_id character varying(255),
    session_started_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: public_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.public_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    file_name character varying(255) NOT NULL,
    file_type character varying(100) NOT NULL,
    file_size bigint NOT NULL,
    storage_key text NOT NULL,
    alt_text character varying(500),
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: recurring_tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recurring_tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    frequency character varying(20) NOT NULL,
    day_of_week integer,
    day_of_month integer,
    time_of_day time without time zone,
    next_run_at timestamp with time zone,
    last_run_at timestamp with time zone,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: request_approvals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.request_approvals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    request_id uuid NOT NULL,
    workflow_step_id uuid,
    step_order integer,
    approver_id uuid,
    decision character varying(20),
    decision_notes text,
    decided_at timestamp with time zone,
    delegated_from uuid,
    last_reminder_at timestamp with time zone,
    reminder_count integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    decided_as character varying(20),
    approver_kind character varying(20),
    route_reason character varying(40),
    decided_by uuid,
    CONSTRAINT request_approvals_approver_check CHECK (((approver_id IS NOT NULL) OR ((approver_kind)::text = 'it'::text))),
    CONSTRAINT request_approvals_approver_kind_check CHECK (((approver_kind IS NULL) OR ((approver_kind)::text = ANY ((ARRAY['manager'::character varying, 'owner'::character varying, 'it'::character varying])::text[])))),
    CONSTRAINT request_approvals_decided_as_check CHECK (((decided_as IS NULL) OR ((decided_as)::text = ANY ((ARRAY['manager'::character varying, 'owner'::character varying, 'it'::character varying, 'stand_in'::character varying, 'it_override'::character varying, 'admin_override'::character varying])::text[])))),
    CONSTRAINT request_approvals_decision_check CHECK (((decision IS NULL) OR ((decision)::text = ANY ((ARRAY['approved'::character varying, 'rejected'::character varying, 'cancelled'::character varying, 'superseded'::character varying])::text[]))))
);


--
-- Name: COLUMN request_approvals.approver_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.approver_id IS 'The person asked, recorded when the step starts; empty for an IT step. Migration 115.';


--
-- Name: COLUMN request_approvals.delegated_from; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.delegated_from IS 'Set when a stand-in decided: the approver they stood in for (Settings > Delegation). Migration 115.';


--
-- Name: COLUMN request_approvals.decided_as; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.decided_as IS 'manager, owner, it, stand_in, or it_override (IT in place of the approver, reason in decision_notes). owner / it / admin_override on rows from 110. Migration 115.';


--
-- Name: COLUMN request_approvals.approver_kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.approver_kind IS 'manager, owner or it: whose step this is. Migration 115.';


--
-- Name: COLUMN request_approvals.route_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.route_reason IS 'Why this approver (lib/request-routing.ts ROUTE_REASONS), e.g. manager, service_owner, no_manager, self. Migration 115.';


--
-- Name: COLUMN request_approvals.decided_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.request_approvals.decided_by IS 'Who decided the step: the approver, their stand-in, or IT in their place. Migration 115.';


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: service_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    display_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: service_licenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_licenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    service_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    cost numeric(10,2),
    currency_code character varying(3),
    billing_period character varying(10),
    seat_count integer,
    renews_on date,
    notes text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    seat_limit character varying(20) NOT NULL,
    assigned_to character varying(10) DEFAULT 'people'::character varying NOT NULL,
    CONSTRAINT service_licenses_assigned_to_check CHECK (((assigned_to)::text = ANY ((ARRAY['people'::character varying, 'devices'::character varying])::text[]))),
    CONSTRAINT service_licenses_billing_period_check CHECK (((billing_period IS NULL) OR ((billing_period)::text = ANY ((ARRAY['month'::character varying, 'year'::character varying, 'once'::character varying])::text[])))),
    CONSTRAINT service_licenses_cost_check CHECK (((cost IS NULL) OR (cost >= (0)::numeric))),
    CONSTRAINT service_licenses_currency_check CHECK (((currency_code IS NULL) OR ((currency_code)::text ~ '^[A-Z]{3}$'::text))),
    CONSTRAINT service_licenses_name_check CHECK ((length(btrim((name)::text)) > 0)),
    CONSTRAINT service_licenses_seat_count_check CHECK (((seat_count IS NULL) OR (seat_count >= 0))),
    CONSTRAINT service_licenses_seat_limit_check CHECK (((seat_limit)::text = ANY ((ARRAY['fixed'::character varying, 'unlimited'::character varying, 'not_entered'::character varying])::text[]))),
    CONSTRAINT service_licenses_seat_limit_count_check CHECK ((((seat_limit)::text = 'fixed'::text) = (seat_count IS NOT NULL)))
);


--
-- Name: TABLE service_licenses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.service_licenses IS 'A license of a service: cost, seat count (NULL = seats not counted) and renewal. Who holds a seat is a license_holder link (migration 111).';


--
-- Name: COLUMN service_licenses.seat_count; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_licenses.seat_count IS 'The number of seats when seat_limit is fixed; empty otherwise (migration 113).';


--
-- Name: COLUMN service_licenses.seat_limit; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_licenses.seat_limit IS 'fixed (seat_count seats), unlimited, or not_entered (nobody entered the number yet). seat_count is set exactly when fixed (migration 113).';


--
-- Name: COLUMN service_licenses.assigned_to; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_licenses.assigned_to IS 'Who holds a seat: people (license_holder links from contacts) or devices (device_license links from assets). Migration 113.';


--
-- Name: service_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    provider_id character varying(100) NOT NULL,
    provider_name character varying(255) NOT NULL,
    provider_domain character varying(255),
    contact_email character varying(255),
    contact_phone character varying(50),
    status character varying(20) DEFAULT 'pending'::character varying,
    contract_type character varying(50),
    contract_start date,
    contract_end date,
    api_key_hash character varying(255),
    last_api_key_rotation timestamp with time zone,
    require_mfa boolean DEFAULT true,
    ip_whitelist inet[],
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by uuid
);


--
-- Name: service_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    request_number integer NOT NULL,
    requester_id uuid,
    requested_for_id uuid,
    catalog_item_id uuid NOT NULL,
    quantity integer DEFAULT 1,
    form_responses jsonb DEFAULT '{}'::jsonb,
    justification text,
    status character varying(20) DEFAULT 'pending_approval'::character varying,
    priority character varying(20) DEFAULT 'normal'::character varying,
    current_approval_step integer DEFAULT 1,
    workflow_id uuid,
    submitted_at timestamp with time zone,
    approved_at timestamp with time zone,
    rejected_at timestamp with time zone,
    fulfilled_at timestamp with time zone,
    fulfilled_by uuid,
    fulfillment_notes text,
    ticket_id uuid,
    assignment_id uuid,
    total_cost numeric(10,2),
    cost_approved boolean,
    notes text,
    approved_by uuid,
    rejected_by uuid,
    rejection_reason text,
    cancelled_at timestamp with time zone,
    cancelled_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    requester_erased_at timestamp with time zone,
    license_id uuid,
    seat_given_at timestamp with time zone,
    seat_given_by uuid,
    cancel_reason text,
    approval_chain character varying(30),
    CONSTRAINT service_requests_approval_chain_check CHECK (((approval_chain IS NULL) OR ((approval_chain)::text = ANY ((ARRAY['none'::character varying, 'manager'::character varying, 'service_owner'::character varying, 'manager_then_owner'::character varying, 'it'::character varying])::text[])))),
    CONSTRAINT service_requests_requester_present CHECK (((requester_id IS NOT NULL) OR (requester_erased_at IS NOT NULL))),
    CONSTRAINT service_requests_seat_given_check CHECK ((((license_id IS NULL) AND (seat_given_at IS NULL) AND (seat_given_by IS NULL)) OR ((license_id IS NOT NULL) AND (seat_given_at IS NOT NULL))))
);


--
-- Name: COLUMN service_requests.requester_erased_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_requests.requester_erased_at IS 'Set when the requesting contact was purged and the link nulled.';


--
-- Name: COLUMN service_requests.license_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_requests.license_id IS 'The license IT gave a seat on for this request (migration 112). The seat is a license_holder link.';


--
-- Name: COLUMN service_requests.cancel_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_requests.cancel_reason IS 'Why the request was cancelled (required since migration 115).';


--
-- Name: COLUMN service_requests.approval_chain; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.service_requests.approval_chain IS 'The approval chain the request follows, fixed when it is submitted: the catalog item''s, else its service''s, else the organization default. Later changes to any of them do not change it. Migration 115.';


--
-- Name: service_requests_request_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.service_requests_request_number_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: service_requests_request_number_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.service_requests_request_number_seq OWNED BY public.service_requests.request_number;


--
-- Name: services; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.services (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    kind character varying(20),
    vendor_id uuid,
    request_handling character varying(20) DEFAULT 'it_fulfils'::character varying NOT NULL,
    login_url text,
    notes text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    approval_chain character varying(30),
    CONSTRAINT services_approval_chain_check CHECK (((approval_chain IS NULL) OR ((approval_chain)::text = ANY ((ARRAY['none'::character varying, 'manager'::character varying, 'service_owner'::character varying, 'manager_then_owner'::character varying, 'it'::character varying])::text[])))),
    CONSTRAINT services_kind_check CHECK (((kind IS NULL) OR ((kind)::text = ANY ((ARRAY['cloud'::character varying, 'internal'::character varying])::text[])))),
    CONSTRAINT services_name_check CHECK ((length(btrim((name)::text)) > 0)),
    CONSTRAINT services_request_handling_check CHECK (((request_handling)::text = ANY ((ARRAY['it_fulfils'::character varying, 'owner_fulfils'::character varying])::text[])))
);


--
-- Name: TABLE services; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.services IS 'What the organization uses: a cloud or internal service, with its applications and licenses (migration 111).';


--
-- Name: COLUMN services.vendor_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.vendor_id IS 'The company that provides the service; empty for an in-house service.';


--
-- Name: COLUMN services.request_handling; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.request_handling IS 'Who fulfils approved requests: it_fulfils (the IT queue; default) or owner_fulfils (assigned to the owner). Who approves is approval_chain. Migration 115.';


--
-- Name: COLUMN services.approval_chain; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.services.approval_chain IS 'Who approves requests: none, manager, service_owner, manager_then_owner or it. NULL uses the organization default (organizations.settings request_approval_chain; missing means service_owner). Migration 115.';


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text NOT NULL,
    "expiresAt" timestamp without time zone NOT NULL,
    token text NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now(),
    "updatedAt" timestamp without time zone DEFAULT now(),
    "ipAddress" text,
    "userAgent" text,
    "userId" text NOT NULL,
    "impersonatedBy" text
);


--
-- Name: setup_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.setup_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    industry character varying(50),
    team_size character varying(20),
    ticket_categories jsonb DEFAULT '[]'::jsonb,
    ticket_statuses jsonb DEFAULT '[]'::jsonb,
    kb_folders jsonb DEFAULT '[]'::jsonb,
    asset_types jsonb DEFAULT '[]'::jsonb,
    user_roles jsonb DEFAULT '[]'::jsonb,
    features_to_enable text[],
    recommended_ui_mode character varying(20) DEFAULT 'standard'::character varying,
    is_default boolean DEFAULT false,
    display_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: site_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.site_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    key character varying(100) NOT NULL,
    value text,
    value_type character varying(20) DEFAULT 'string'::character varying,
    description text,
    is_sensitive boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: support_conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.support_conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title character varying(255) DEFAULT 'Support Chat'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: support_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.support_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    role character varying(20) NOT NULL,
    sender_type character varying(20) NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT support_messages_role_check CHECK (((role)::text = ANY (ARRAY[('user'::character varying)::text, ('model'::character varying)::text]))),
    CONSTRAINT support_messages_sender_type_check CHECK (((sender_type)::text = ANY (ARRAY[('user'::character varying)::text, ('bot'::character varying)::text])))
);


--
-- Name: system_install; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.system_install (
    id integer DEFAULT 1 NOT NULL,
    instance_uuid uuid DEFAULT gen_random_uuid() NOT NULL,
    installed_at timestamp with time zone DEFAULT now() NOT NULL,
    key_rotated_at timestamp with time zone,
    CONSTRAINT system_install_id_check CHECK ((id = 1))
);


--
-- Name: task_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.task_number_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: team_backlog_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_backlog_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    team_id uuid,
    title character varying(255) NOT NULL,
    description text,
    category character varying(100),
    status character varying(20) DEFAULT 'backlog'::character varying NOT NULL,
    priority character varying(20) DEFAULT 'medium'::character varying,
    submitted_by uuid,
    review_by timestamp with time zone DEFAULT (now() + '30 days'::interval),
    converted_ticket_id uuid,
    abort_reason character varying(50),
    abort_notes text,
    aborted_by uuid,
    aborted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT chk_backlog_abort_reason CHECK ((((status)::text <> 'aborted'::text) OR (abort_reason IS NOT NULL))),
    CONSTRAINT chk_backlog_status CHECK (((status)::text = ANY (ARRAY[('backlog'::character varying)::text, ('planning'::character varying)::text, ('converted'::character varying)::text, ('done'::character varying)::text, ('aborted'::character varying)::text])))
);


--
-- Name: team_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_id uuid NOT NULL,
    user_id uuid,
    contact_id uuid,
    role character varying(50) DEFAULT 'member'::character varying,
    is_team_lead boolean DEFAULT false,
    max_open_tickets integer DEFAULT 20,
    current_ticket_count integer DEFAULT 0,
    skills text[],
    is_available boolean DEFAULT true,
    out_of_office_until date,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT team_member_person CHECK (((user_id IS NOT NULL) OR (contact_id IS NOT NULL)))
);


--
-- Name: team_workload; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.team_workload AS
SELECT
    NULL::uuid AS team_id,
    NULL::character varying(100) AS team_name,
    NULL::integer AS tier_level,
    NULL::bigint AS member_count,
    NULL::bigint AS total_tickets,
    NULL::bigint AS total_capacity,
    NULL::numeric AS utilization_percentage,
    NULL::bigint AS available_agents;


--
-- Name: teams; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.teams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    code character varying(20),
    description text,
    parent_team_id uuid,
    escalation_team_id uuid,
    tier_level integer DEFAULT 1,
    is_active boolean DEFAULT true,
    is_default boolean DEFAULT false,
    auto_assign_enabled boolean DEFAULT true,
    auto_assign_method character varying(50) DEFAULT 'round_robin'::character varying,
    working_hours jsonb DEFAULT '{}'::jsonb,
    timezone character varying(50) DEFAULT 'UTC'::character varying,
    skills text[],
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: telemetry_consent_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry_consent_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid,
    action character varying(20) NOT NULL,
    source character varying(40) NOT NULL,
    prev_state character varying(20) NOT NULL,
    new_state character varying(20) NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT telemetry_consent_log_action_chk CHECK (((action)::text = ANY (ARRAY[('acknowledged'::character varying)::text, ('enabled'::character varying)::text, ('disabled'::character varying)::text]))),
    CONSTRAINT telemetry_consent_log_new_state_chk CHECK (((new_state)::text = ANY (ARRAY[('on'::character varying)::text, ('off'::character varying)::text]))),
    CONSTRAINT telemetry_consent_log_prev_state_chk CHECK (((prev_state)::text = ANY (ARRAY[('on'::character varying)::text, ('off'::character varying)::text, ('default-on'::character varying)::text]))),
    CONSTRAINT telemetry_consent_log_source_chk CHECK (((source)::text = ANY (ARRAY[('setup_wizard'::character varying)::text, ('settings_ui'::character varying)::text, ('env_var'::character varying)::text, ('retroactive_pre_consent_release'::character varying)::text])))
);


--
-- Name: telemetry_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    tier integer NOT NULL,
    event_type character varying(50) NOT NULL,
    payload jsonb NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying,
    response_code integer,
    error_message text,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: telemetry_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telemetry_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by_user_id uuid
);


--
-- Name: ticket_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_attachments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    reply_id uuid,
    filename character varying(255) NOT NULL,
    original_filename character varying(255),
    file_path character varying(500),
    file_size bigint,
    mime_type character varying(100),
    uploaded_by uuid,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: ticket_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    color character varying(20),
    display_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    description_template text,
    subject_prefix character varying(50),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    parent_id uuid,
    depth smallint DEFAULT 0 NOT NULL,
    CONSTRAINT ticket_categories_max_depth CHECK (((depth >= 0) AND (depth <= 2)))
);


--
-- Name: ticket_field_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_field_changes (
    id bigint NOT NULL,
    organization_id uuid NOT NULL,
    ticket_id uuid NOT NULL,
    field_name character varying(100) NOT NULL,
    old_value text,
    new_value text,
    changed_by uuid,
    change_source character varying(20) DEFAULT 'user'::character varying NOT NULL,
    change_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ticket_field_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ticket_field_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ticket_field_changes_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ticket_field_changes_id_seq OWNED BY public.ticket_field_changes.id;


--
-- Name: ticket_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    user_id uuid,
    action character varying(100) NOT NULL,
    field_name character varying(100),
    old_value text,
    new_value text,
    notes text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: ticket_queue_scores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_queue_scores (
    ticket_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    action_state character varying(30) DEFAULT 'new_unreviewed'::character varying NOT NULL,
    confidence numeric(3,2),
    priority_weight smallint DEFAULT 50 NOT NULL,
    sla_urgency smallint DEFAULT 0 NOT NULL,
    action_boost smallint DEFAULT 0 NOT NULL,
    wait_time_factor smallint DEFAULT 0 NOT NULL,
    customer_impact smallint DEFAULT 0 NOT NULL,
    base_score smallint GENERATED ALWAYS AS (((((((priority_weight * 3) + (sla_urgency * 4)) + (action_boost * 2)) + wait_time_factor) + customer_impact) / 11)) STORED,
    reasoning text,
    scored_at timestamp with time zone DEFAULT now(),
    last_scored_by character varying(20) DEFAULT 'heuristic'::character varying
);


--
-- Name: ticket_relations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_relations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    source_ticket_id uuid NOT NULL,
    target_ticket_id uuid NOT NULL,
    relation_type character varying(50) DEFAULT 'related'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    CONSTRAINT ticket_relations_no_self CHECK ((source_ticket_id <> target_ticket_id))
);


--
-- Name: ticket_replies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_replies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    user_id uuid,
    contact_id uuid,
    content text NOT NULL,
    content_html text,
    is_internal boolean DEFAULT false,
    time_spent_minutes integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    outbound_message_id text,
    inbound_message_id text,
    source_mailbox_id uuid,
    via_pairing_key_id uuid,
    msp_actor_email character varying(320)
);


--
-- Name: COLUMN ticket_replies.via_pairing_key_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.ticket_replies.via_pairing_key_id IS 'MSP pairing key that authored this reply via /api/v1/mtp/tickets/{id}/comment. NULL for replies authored inside this install. Drives the msp actor_type and the D8 cross-MSP internal-note filter.';


--
-- Name: COLUMN ticket_replies.msp_actor_email; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.ticket_replies.msp_actor_email IS 'Asserted acting MSP technician (X-Aegis-Acting-User-Email). Denormalised so authorship survives the tech having no local user row and the pairing key later being revoked.';


--
-- Name: ticket_status_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_status_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    from_status_id uuid,
    to_status_id uuid NOT NULL,
    changed_by uuid,
    reason text,
    sla_paused_seconds_at_change integer DEFAULT 0,
    sla_was_paused boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: ticket_statuses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_statuses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    color character varying(20) DEFAULT '#6B7280'::character varying,
    icon character varying(50),
    display_order integer DEFAULT 0,
    is_default boolean DEFAULT false,
    is_closed boolean DEFAULT false,
    sla_paused boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    mapped_state character varying(20) DEFAULT 'open'::character varying,
    requires_time_entry boolean DEFAULT false,
    requires_resolution boolean DEFAULT false,
    auto_close_days integer,
    base_status public.ticket_base_status DEFAULT 'open'::public.ticket_base_status NOT NULL,
    is_system boolean DEFAULT false,
    is_enabled boolean DEFAULT true,
    sort_order integer DEFAULT 0
);


--
-- Name: tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    ticket_number integer NOT NULL,
    prefix character varying(10) DEFAULT 'TKT'::character varying,
    subject character varying(500) NOT NULL,
    description text,
    source character varying(50) DEFAULT 'portal'::character varying,
    type character varying(50) DEFAULT 'incident'::character varying,
    priority character varying(20) DEFAULT 'medium'::character varying,
    status_id uuid,
    category_id uuid,
    assigned_to uuid,
    assigned_team character varying(100),
    contact_id uuid,
    asset_id uuid,
    location_id uuid,
    due_at timestamp with time zone,
    first_response_at timestamp with time zone,
    resolved_at timestamp with time zone,
    closed_at timestamp with time zone,
    is_billable boolean DEFAULT false,
    time_spent_minutes integer DEFAULT 0,
    is_scheduled boolean DEFAULT false,
    scheduled_for timestamp with time zone,
    is_onsite boolean DEFAULT false,
    external_ticket_number character varying(100),
    external_url character varying(500),
    satisfaction_rating integer,
    satisfaction_feedback text,
    url_key character varying(100),
    tags character varying(100)[],
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_by uuid,
    closed_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    type_id uuid,
    resolution_notes text,
    approved_at timestamp with time zone,
    approved_by uuid,
    sla_paused_at timestamp with time zone,
    sla_total_paused_seconds integer DEFAULT 0,
    sla_due_at timestamp with time zone,
    sla_first_response_due_at timestamp with time zone,
    sla_first_response_at timestamp with time zone,
    sla_resolution_due_at timestamp with time zone,
    sla_resolved_at timestamp with time zone,
    sla_breached boolean DEFAULT false,
    request_category public.request_category DEFAULT 'incident'::public.request_category,
    team_id uuid,
    ai_triaged boolean DEFAULT false,
    ai_triage_id uuid,
    is_deleted boolean DEFAULT false,
    deleted_at timestamp with time zone,
    deleted_by_user_id uuid,
    deleted_by_provider_id uuid,
    deleted_by_name character varying(200),
    delete_reason text,
    created_by_provider_id uuid,
    created_by_provider_name character varying(200),
    last_modified_by_provider_id uuid,
    last_modified_by_provider_name character varying(200),
    restored_at timestamp with time zone,
    restored_by_user_id uuid,
    root_cause text,
    resolution_steps text,
    resolution_category character varying(50),
    first_viewed_at timestamp with time zone,
    first_viewed_by uuid,
    embedding public.vector,
    embedding_status character varying(20) DEFAULT 'pending'::character varying,
    embedding_model character varying(100),
    embedded_at timestamp with time zone,
    legal_hold boolean DEFAULT false,
    action_date_type public.action_date_type DEFAULT 'complete_by'::public.action_date_type,
    lead_time_days integer DEFAULT 3,
    scheduling_active_from timestamp with time zone,
    kind character varying(16) DEFAULT 'incident'::character varying NOT NULL,
    requester_email text,
    cc_list text[] DEFAULT '{}'::text[] NOT NULL,
    collaborators text[] DEFAULT '{}'::text[] NOT NULL,
    source_mailbox_id uuid,
    CONSTRAINT chk_lead_time_days CHECK (((lead_time_days >= 1) AND (lead_time_days <= 30))),
    CONSTRAINT tickets_kind_check CHECK (((kind)::text = ANY (ARRAY[('incident'::character varying)::text, ('request'::character varying)::text, ('conversation'::character varying)::text, ('task'::character varying)::text]))),
    CONSTRAINT tickets_satisfaction_rating_check CHECK (((satisfaction_rating >= 1) AND (satisfaction_rating <= 5)))
);


--
-- Name: ticket_status_summary; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.ticket_status_summary AS
 SELECT t.organization_id,
    ((ts.base_status)::text)::character varying(20) AS mapped_state,
    ts.name AS status_name,
    count(*) AS ticket_count,
    (avg((EXTRACT(epoch FROM (COALESCE(t.closed_at, now()) - t.created_at)) / (3600)::numeric)))::integer AS avg_age_hours
   FROM (public.tickets t
     JOIN public.ticket_statuses ts ON ((t.status_id = ts.id)))
  GROUP BY t.organization_id, ts.base_status, ts.name;


--
-- Name: ticket_status_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_status_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(100) NOT NULL,
    color character varying(7) NOT NULL,
    icon character varying(50),
    description text,
    base_status public.ticket_base_status NOT NULL,
    sla_paused boolean DEFAULT false,
    is_default boolean DEFAULT false,
    is_system boolean DEFAULT false,
    sort_order integer DEFAULT 0
);


--
-- Name: ticket_status_transitions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_status_transitions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    from_status_id uuid,
    to_status_id uuid NOT NULL,
    allowed_roles uuid[],
    allowed_for_creator boolean DEFAULT true,
    requires_comment boolean DEFAULT false,
    requires_time_entry boolean DEFAULT false,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: ticket_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    ticket_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    title character varying(255) NOT NULL,
    is_completed boolean DEFAULT false,
    completed_at timestamp with time zone,
    completed_by uuid,
    sort_order integer DEFAULT 0,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    is_required boolean DEFAULT false,
    assigned_to uuid,
    description text,
    service_category character varying(100),
    template_id uuid,
    template_item_id uuid
);


--
-- Name: ticket_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ticket_types (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    icon character varying(50),
    color character varying(20),
    default_priority character varying(20) DEFAULT 'medium'::character varying,
    default_category_id uuid,
    requires_approval boolean DEFAULT false,
    approval_workflow_id uuid,
    requires_time_entry boolean DEFAULT false,
    requires_resolution boolean DEFAULT true,
    minimum_time_minutes integer,
    sla_response_minutes integer,
    sla_resolution_minutes integer,
    description_template text,
    required_fields jsonb DEFAULT '[]'::jsonb,
    display_order integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: tickets_ticket_number_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tickets_ticket_number_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tickets_ticket_number_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tickets_ticket_number_seq OWNED BY public.tickets.ticket_number;


--
-- Name: training_completions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.training_completions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    article_id uuid NOT NULL,
    attempt_number integer DEFAULT 1 NOT NULL,
    answers jsonb DEFAULT '[]'::jsonb NOT NULL,
    total_questions integer DEFAULT 0 NOT NULL,
    correct_answers integer DEFAULT 0 NOT NULL,
    score numeric(5,2) DEFAULT 0 NOT NULL,
    passed boolean DEFAULT false NOT NULL,
    passing_score numeric(5,2) DEFAULT 80 NOT NULL,
    time_spent_seconds integer DEFAULT 0,
    completed_at timestamp with time zone DEFAULT now(),
    assessment_hash text
);


--
-- Name: twoFactor; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."twoFactor" (
    id text NOT NULL,
    secret text NOT NULL,
    "backupCodes" text NOT NULL,
    "userId" text NOT NULL,
    verified boolean DEFAULT true,
    "failedVerificationCount" integer DEFAULT 0,
    "lockedUntil" timestamp without time zone
);


--
-- Name: user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."user" (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    "emailVerified" boolean DEFAULT false,
    image text,
    "createdAt" timestamp without time zone DEFAULT now(),
    "updatedAt" timestamp without time zone DEFAULT now(),
    role text DEFAULT 'user'::text,
    "twoFactorEnabled" boolean DEFAULT false,
    "twoFactorSecret" text,
    "twoFactorBackupCodes" text,
    banned boolean DEFAULT false,
    "banReason" text,
    "banExpires" timestamp without time zone
);


--
-- Name: user_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    resource_type character varying(50) NOT NULL,
    resource_id uuid NOT NULL,
    resource_name character varying(255),
    quantity integer DEFAULT 1,
    returned_quantity integer DEFAULT 0,
    serial_number character varying(255),
    asset_tag character varying(100),
    assigned_at timestamp with time zone DEFAULT now(),
    assigned_by uuid,
    reason character varying(255),
    status character varying(20) DEFAULT 'active'::character varying,
    expected_return_date date,
    returned_at timestamp with time zone,
    returned_to uuid,
    return_condition character varying(50),
    return_notes text,
    transferred_to_user uuid,
    transferred_at timestamp with time zone,
    notes text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: user_delegations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_delegations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    delegator_id uuid NOT NULL,
    delegate_id uuid NOT NULL,
    scope character varying(30) DEFAULT 'queue'::character varying NOT NULL,
    reason text,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    cancelled_at timestamp with time zone,
    cancelled_by uuid,
    CONSTRAINT no_self_delegation CHECK ((delegator_id <> delegate_id)),
    CONSTRAINT valid_date_range CHECK ((ends_at > starts_at))
);


--
-- Name: user_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    is_archived boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    name character varying(100) NOT NULL,
    description text,
    permissions jsonb DEFAULT '[]'::jsonb,
    is_system boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: user_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    user_id uuid NOT NULL,
    title character varying(255) NOT NULL,
    is_completed boolean DEFAULT false,
    is_archived boolean DEFAULT false,
    completed_at timestamp with time zone,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    email character varying(255) NOT NULL,
    password_hash character varying(255),
    first_name character varying(100),
    last_name character varying(100),
    phone character varying(50),
    avatar_url character varying(500),
    role_id uuid,
    auth_method character varying(50) DEFAULT 'local'::character varying,
    status character varying(20) DEFAULT 'active'::character varying,
    email_verified boolean DEFAULT false,
    last_login_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    ui_mode character varying(20),
    show_tooltips boolean DEFAULT true,
    compact_view boolean DEFAULT false,
    keyboard_shortcuts_enabled boolean DEFAULT true,
    external_source character varying(50),
    external_id character varying(255),
    last_synced_at timestamp with time zone,
    contact_id uuid,
    dismissed_banners text[] DEFAULT '{}'::text[],
    dashboard_view_preference character varying(20),
    user_origin character varying(32) DEFAULT 'customer_native'::character varying NOT NULL,
    msp_pairing_key_id uuid,
    disabled_at timestamp with time zone,
    disabled_reason text,
    key_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT users_user_origin_chk CHECK (((user_origin)::text = ANY (ARRAY[('msp_provisioned'::character varying)::text, ('customer_native'::character varying)::text, ('customer_linked_to_msp'::character varying)::text])))
);


--
-- Name: v_feature_summary; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_feature_summary AS
 SELECT category,
    status,
    count(*) AS feature_count,
    array_agg(feature_key ORDER BY feature_name) AS features
   FROM public.feature_registry
  GROUP BY category, status
  ORDER BY
        CASE category
            WHEN 'core'::text THEN 1
            WHEN 'standard'::text THEN 2
            WHEN 'advanced'::text THEN 3
            WHEN 'enterprise'::text THEN 4
            ELSE NULL::integer
        END,
        CASE status
            WHEN 'stable'::text THEN 1
            WHEN 'beta'::text THEN 2
            WHEN 'alpha'::text THEN 3
            WHEN 'coming_soon'::text THEN 4
            WHEN 'deprecated'::text THEN 5
            ELSE NULL::integer
        END;


--
-- Name: v_training_best_attempt; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_training_best_attempt AS
 SELECT DISTINCT ON (user_id, article_id) organization_id,
    user_id,
    article_id,
    score,
    passed,
    attempt_number,
    completed_at,
    assessment_hash
   FROM public.training_completions
  ORDER BY user_id, article_id, score DESC, completed_at DESC;


--
-- Name: verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamp without time zone NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now(),
    "updatedAt" timestamp without time zone DEFAULT now()
);


--
-- Name: api_key_usage_logs_2026_03; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_03 FOR VALUES FROM ('2026-03-01 00:00:00+00') TO ('2026-04-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_04; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_04 FOR VALUES FROM ('2026-04-01 00:00:00+00') TO ('2026-05-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_05; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_05 FOR VALUES FROM ('2026-05-01 00:00:00+00') TO ('2026-06-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_06; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_06 FOR VALUES FROM ('2026-06-01 00:00:00+00') TO ('2026-07-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_07; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_07 FOR VALUES FROM ('2026-07-01 00:00:00+00') TO ('2026-08-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_08; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_08 FOR VALUES FROM ('2026-08-01 00:00:00+00') TO ('2026-09-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_09; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_09 FOR VALUES FROM ('2026-09-01 00:00:00+00') TO ('2026-10-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_10; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_10 FOR VALUES FROM ('2026-10-01 00:00:00+00') TO ('2026-11-01 00:00:00+00');


--
-- Name: api_key_usage_logs_2026_11; Type: TABLE ATTACH; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs ATTACH PARTITION public.api_key_usage_logs_2026_11 FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00');


--
-- Name: inbound_email_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log ALTER COLUMN id SET DEFAULT nextval('public.inbound_email_log_id_seq'::regclass);


--
-- Name: service_requests request_number; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests ALTER COLUMN request_number SET DEFAULT nextval('public.service_requests_request_number_seq'::regclass);


--
-- Name: ticket_field_changes id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_field_changes ALTER COLUMN id SET DEFAULT nextval('public.ticket_field_changes_id_seq'::regclass);


--
-- Name: tickets ticket_number; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets ALTER COLUMN ticket_number SET DEFAULT nextval('public.tickets_ticket_number_seq'::regclass);


--
-- Name: account account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_pkey PRIMARY KEY (id);


--
-- Name: ai_chat_data_access_log ai_chat_data_access_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_data_access_log
    ADD CONSTRAINT ai_chat_data_access_log_pkey PRIMARY KEY (id);


--
-- Name: ai_chat_messages ai_chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_messages
    ADD CONSTRAINT ai_chat_messages_pkey PRIMARY KEY (id);


--
-- Name: ai_chat_sessions ai_chat_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_pkey PRIMARY KEY (id);


--
-- Name: ai_data_access_policies ai_data_access_policies_organization_id_context_level_resou_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_data_access_policies
    ADD CONSTRAINT ai_data_access_policies_organization_id_context_level_resou_key UNIQUE (organization_id, context_level, resource_type);


--
-- Name: ai_data_access_policies ai_data_access_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_data_access_policies
    ADD CONSTRAINT ai_data_access_policies_pkey PRIMARY KEY (id);


--
-- Name: ai_models ai_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_models
    ADD CONSTRAINT ai_models_pkey PRIMARY KEY (id);


--
-- Name: ai_prompt_versions ai_prompt_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_prompt_versions
    ADD CONSTRAINT ai_prompt_versions_pkey PRIMARY KEY (id);


--
-- Name: ai_providers ai_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_providers
    ADD CONSTRAINT ai_providers_pkey PRIMARY KEY (id);


--
-- Name: ai_settings ai_settings_organization_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_settings
    ADD CONSTRAINT ai_settings_organization_id_key UNIQUE (organization_id);


--
-- Name: ai_settings ai_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_settings
    ADD CONSTRAINT ai_settings_pkey PRIMARY KEY (id);


--
-- Name: ai_triage_results ai_triage_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_triage_results
    ADD CONSTRAINT ai_triage_results_pkey PRIMARY KEY (id);


--
-- Name: api_key_usage_logs api_key_usage_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs
    ADD CONSTRAINT api_key_usage_logs_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_03 api_key_usage_logs_2026_03_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_03
    ADD CONSTRAINT api_key_usage_logs_2026_03_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_04 api_key_usage_logs_2026_04_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_04
    ADD CONSTRAINT api_key_usage_logs_2026_04_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_05 api_key_usage_logs_2026_05_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_05
    ADD CONSTRAINT api_key_usage_logs_2026_05_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_06 api_key_usage_logs_2026_06_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_06
    ADD CONSTRAINT api_key_usage_logs_2026_06_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_07 api_key_usage_logs_2026_07_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_07
    ADD CONSTRAINT api_key_usage_logs_2026_07_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_08 api_key_usage_logs_2026_08_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_08
    ADD CONSTRAINT api_key_usage_logs_2026_08_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_09 api_key_usage_logs_2026_09_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_09
    ADD CONSTRAINT api_key_usage_logs_2026_09_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_10 api_key_usage_logs_2026_10_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_10
    ADD CONSTRAINT api_key_usage_logs_2026_10_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_key_usage_logs_2026_11 api_key_usage_logs_2026_11_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_key_usage_logs_2026_11
    ADD CONSTRAINT api_key_usage_logs_2026_11_pkey PRIMARY KEY (id, created_at);


--
-- Name: api_keys api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_pkey PRIMARY KEY (id);


--
-- Name: applications applications_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applications
    ADD CONSTRAINT applications_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: applications applications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applications
    ADD CONSTRAINT applications_pkey PRIMARY KEY (id);


--
-- Name: approval_workflow_steps approval_workflow_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.approval_workflow_steps
    ADD CONSTRAINT approval_workflow_steps_pkey PRIMARY KEY (id);


--
-- Name: approval_workflows approval_workflows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.approval_workflows
    ADD CONSTRAINT approval_workflows_pkey PRIMARY KEY (id);


--
-- Name: asset_models asset_models_organization_id_asset_subtype_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_models
    ADD CONSTRAINT asset_models_organization_id_asset_subtype_id_name_key UNIQUE (organization_id, asset_subtype_id, name);


--
-- Name: asset_models asset_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_models
    ADD CONSTRAINT asset_models_pkey PRIMARY KEY (id);


--
-- Name: asset_subtypes asset_subtypes_organization_id_asset_type_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_subtypes
    ADD CONSTRAINT asset_subtypes_organization_id_asset_type_id_slug_key UNIQUE (organization_id, asset_type_id, slug);


--
-- Name: asset_subtypes asset_subtypes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_subtypes
    ADD CONSTRAINT asset_subtypes_pkey PRIMARY KEY (id);


--
-- Name: asset_types asset_types_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_types
    ADD CONSTRAINT asset_types_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: asset_types asset_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_types
    ADD CONSTRAINT asset_types_pkey PRIMARY KEY (id);


--
-- Name: assets assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: backlog_comments backlog_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backlog_comments
    ADD CONSTRAINT backlog_comments_pkey PRIMARY KEY (id);


--
-- Name: cascade_revocation_queue cascade_revocation_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cascade_revocation_queue
    ADD CONSTRAINT cascade_revocation_queue_pkey PRIMARY KEY (id);


--
-- Name: catalog_categories catalog_categories_organization_id_name_parent_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_categories
    ADD CONSTRAINT catalog_categories_organization_id_name_parent_id_key UNIQUE (organization_id, name, parent_id);


--
-- Name: catalog_categories catalog_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_categories
    ADD CONSTRAINT catalog_categories_pkey PRIMARY KEY (id);


--
-- Name: catalog_items catalog_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_items
    ADD CONSTRAINT catalog_items_pkey PRIMARY KEY (id);


--
-- Name: certificates certificates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.certificates
    ADD CONSTRAINT certificates_pkey PRIMARY KEY (id);


--
-- Name: chat_ticket_conversions chat_ticket_conversions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_ticket_conversions
    ADD CONSTRAINT chat_ticket_conversions_pkey PRIMARY KEY (id);


--
-- Name: checklist_template_items checklist_template_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_template_items
    ADD CONSTRAINT checklist_template_items_pkey PRIMARY KEY (id);


--
-- Name: checklist_templates checklist_templates_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: checklist_templates checklist_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_pkey PRIMARY KEY (id);


--
-- Name: companies clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT clients_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_pkey PRIMARY KEY (id);


--
-- Name: credential_access_log credential_access_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_access_log
    ADD CONSTRAINT credential_access_log_pkey PRIMARY KEY (id);


--
-- Name: credential_categories credential_categories_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_categories
    ADD CONSTRAINT credential_categories_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: credential_categories credential_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_categories
    ADD CONSTRAINT credential_categories_pkey PRIMARY KEY (id);


--
-- Name: credential_reveal_log credential_reveal_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_reveal_log
    ADD CONSTRAINT credential_reveal_log_pkey PRIMARY KEY (id);


--
-- Name: credentials credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_pkey PRIMARY KEY (id);


--
-- Name: data_retention_policies data_retention_policies_organization_id_entity_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.data_retention_policies
    ADD CONSTRAINT data_retention_policies_organization_id_entity_type_key UNIQUE (organization_id, entity_type);


--
-- Name: data_retention_policies data_retention_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.data_retention_policies
    ADD CONSTRAINT data_retention_policies_pkey PRIMARY KEY (id);


--
-- Name: delegation_rules delegation_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_rules
    ADD CONSTRAINT delegation_rules_pkey PRIMARY KEY (id);


--
-- Name: delegation_transfers delegation_transfers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_transfers
    ADD CONSTRAINT delegation_transfers_pkey PRIMARY KEY (id);


--
-- Name: departments departments_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: departments departments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_pkey PRIMARY KEY (id);


--
-- Name: dns_records dns_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dns_records
    ADD CONSTRAINT dns_records_pkey PRIMARY KEY (id);


--
-- Name: document_attachments document_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_attachments
    ADD CONSTRAINT document_attachments_pkey PRIMARY KEY (id);


--
-- Name: document_templates document_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_templates
    ADD CONSTRAINT document_templates_pkey PRIMARY KEY (id);


--
-- Name: document_versions document_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_pkey PRIMARY KEY (id);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


--
-- Name: domains domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domains
    ADD CONSTRAINT domains_pkey PRIMARY KEY (id);


--
-- Name: dynamic_group_members dynamic_group_members_group_id_asset_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_group_id_asset_id_key UNIQUE (group_id, asset_id);


--
-- Name: dynamic_group_members dynamic_group_members_group_id_contact_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_group_id_contact_id_key UNIQUE (group_id, contact_id);


--
-- Name: dynamic_group_members dynamic_group_members_group_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_group_id_user_id_key UNIQUE (group_id, user_id);


--
-- Name: dynamic_group_members dynamic_group_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_pkey PRIMARY KEY (id);


--
-- Name: dynamic_group_rules dynamic_group_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_rules
    ADD CONSTRAINT dynamic_group_rules_pkey PRIMARY KEY (id);


--
-- Name: dynamic_groups dynamic_groups_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_groups
    ADD CONSTRAINT dynamic_groups_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: dynamic_groups dynamic_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_groups
    ADD CONSTRAINT dynamic_groups_pkey PRIMARY KEY (id);


--
-- Name: email_attempts email_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_attempts
    ADD CONSTRAINT email_attempts_pkey PRIMARY KEY (id);


--
-- Name: email_queue email_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_queue
    ADD CONSTRAINT email_queue_pkey PRIMARY KEY (id);


--
-- Name: email_settings email_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_settings
    ADD CONSTRAINT email_settings_pkey PRIMARY KEY (organization_id);


--
-- Name: employment_types employment_types_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employment_types
    ADD CONSTRAINT employment_types_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: employment_types employment_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employment_types
    ADD CONSTRAINT employment_types_pkey PRIMARY KEY (id);


--
-- Name: feature_registry feature_registry_feature_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_registry
    ADD CONSTRAINT feature_registry_feature_key_key UNIQUE (feature_key);


--
-- Name: feature_registry feature_registry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feature_registry
    ADD CONSTRAINT feature_registry_pkey PRIMARY KEY (id);


--
-- Name: folder_permissions folder_permissions_folder_id_role_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_permissions
    ADD CONSTRAINT folder_permissions_folder_id_role_key UNIQUE (folder_id, role);


--
-- Name: folder_permissions folder_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_permissions
    ADD CONSTRAINT folder_permissions_pkey PRIMARY KEY (id);


--
-- Name: folders folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_pkey PRIMARY KEY (id);


--
-- Name: inbound_email_log inbound_email_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log
    ADD CONSTRAINT inbound_email_log_pkey PRIMARY KEY (id);


--
-- Name: inbound_mailboxes inbound_mailboxes_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_mailboxes
    ADD CONSTRAINT inbound_mailboxes_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: inbound_mailboxes inbound_mailboxes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_mailboxes
    ADD CONSTRAINT inbound_mailboxes_pkey PRIMARY KEY (id);


--
-- Name: item_links item_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_links
    ADD CONSTRAINT item_links_pkey PRIMARY KEY (id);


--
-- Name: job_title_entitlements job_title_entitlements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_title_entitlements
    ADD CONSTRAINT job_title_entitlements_pkey PRIMARY KEY (id);


--
-- Name: job_titles job_titles_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_titles
    ADD CONSTRAINT job_titles_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: job_titles job_titles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_titles
    ADD CONSTRAINT job_titles_pkey PRIMARY KEY (id);


--
-- Name: kb_article_acknowledgments kb_article_acknowledgments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_acknowledgments
    ADD CONSTRAINT kb_article_acknowledgments_pkey PRIMARY KEY (id);


--
-- Name: kb_article_chunks kb_article_chunks_article_chunk_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_chunks
    ADD CONSTRAINT kb_article_chunks_article_chunk_unique UNIQUE (article_id, chunk_index);


--
-- Name: kb_article_chunks kb_article_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_chunks
    ADD CONSTRAINT kb_article_chunks_pkey PRIMARY KEY (id);


--
-- Name: kb_article_feedback kb_article_feedback_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_feedback
    ADD CONSTRAINT kb_article_feedback_pkey PRIMARY KEY (id);


--
-- Name: kb_article_sources kb_article_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_sources
    ADD CONSTRAINT kb_article_sources_pkey PRIMARY KEY (id);


--
-- Name: kb_article_versions kb_article_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_versions
    ADD CONSTRAINT kb_article_versions_pkey PRIMARY KEY (id);


--
-- Name: kb_articles kb_articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_articles
    ADD CONSTRAINT kb_articles_pkey PRIMARY KEY (id);


--
-- Name: kb_categories kb_categories_organization_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_categories
    ADD CONSTRAINT kb_categories_organization_id_slug_key UNIQUE (organization_id, slug);


--
-- Name: kb_categories kb_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_categories
    ADD CONSTRAINT kb_categories_pkey PRIMARY KEY (id);


--
-- Name: kb_contributors kb_contributors_organization_id_contact_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_organization_id_contact_id_key UNIQUE (organization_id, contact_id);


--
-- Name: kb_contributors kb_contributors_organization_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_organization_id_user_id_key UNIQUE (organization_id, user_id);


--
-- Name: kb_contributors kb_contributors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_pkey PRIMARY KEY (id);


--
-- Name: kb_gaps kb_gaps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_gaps
    ADD CONSTRAINT kb_gaps_pkey PRIMARY KEY (id);


--
-- Name: kb_images kb_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_images
    ADD CONSTRAINT kb_images_pkey PRIMARY KEY (id);


--
-- Name: kb_images kb_images_storage_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_images
    ADD CONSTRAINT kb_images_storage_key_key UNIQUE (storage_key);


--
-- Name: kb_import_items kb_import_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_items
    ADD CONSTRAINT kb_import_items_pkey PRIMARY KEY (organization_id, source, source_url, source_type, source_id);


--
-- Name: kb_import_runs kb_import_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_runs
    ADD CONSTRAINT kb_import_runs_pkey PRIMARY KEY (id);


--
-- Name: kb_permissions kb_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_pkey PRIMARY KEY (id);


--
-- Name: locations locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_pkey PRIMARY KEY (id);


--
-- Name: master_data_settings master_data_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_data_settings
    ADD CONSTRAINT master_data_settings_pkey PRIMARY KEY (organization_id);


--
-- Name: networks networks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: onboarding_requests onboarding_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_pkey PRIMARY KEY (id);


--
-- Name: operating_systems operating_systems_organization_id_name_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operating_systems
    ADD CONSTRAINT operating_systems_organization_id_name_version_key UNIQUE (organization_id, name, version);


--
-- Name: operating_systems operating_systems_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operating_systems
    ADD CONSTRAINT operating_systems_pkey PRIMARY KEY (id);


--
-- Name: organization_domains organization_domains_organization_id_domain_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_domains
    ADD CONSTRAINT organization_domains_organization_id_domain_key UNIQUE (organization_id, domain);


--
-- Name: organization_domains organization_domains_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_domains
    ADD CONSTRAINT organization_domains_pkey PRIMARY KEY (id);


--
-- Name: organization_feature_flags organization_feature_flags_organization_id_feature_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_organization_id_feature_key_key UNIQUE (organization_id, feature_key);


--
-- Name: organization_feature_flags organization_feature_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_pkey PRIMARY KEY (id);


--
-- Name: organizations organizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);


--
-- Name: passkey passkey_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkey
    ADD CONSTRAINT passkey_pkey PRIMARY KEY (id);


--
-- Name: password_setup_tokens password_setup_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_setup_tokens
    ADD CONSTRAINT password_setup_tokens_pkey PRIMARY KEY (id);


--
-- Name: projects projects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_pkey PRIMARY KEY (id);


--
-- Name: provider_access_grants provider_access_grants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_access_grants
    ADD CONSTRAINT provider_access_grants_pkey PRIMARY KEY (id);


--
-- Name: provider_action_log provider_action_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_action_log
    ADD CONSTRAINT provider_action_log_pkey PRIMARY KEY (id);


--
-- Name: provider_users provider_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_users
    ADD CONSTRAINT provider_users_pkey PRIMARY KEY (id);


--
-- Name: provider_users provider_users_provider_id_external_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_users
    ADD CONSTRAINT provider_users_provider_id_external_user_id_key UNIQUE (provider_id, external_user_id);


--
-- Name: public_assets public_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.public_assets
    ADD CONSTRAINT public_assets_pkey PRIMARY KEY (id);


--
-- Name: recurring_tickets recurring_tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recurring_tickets
    ADD CONSTRAINT recurring_tickets_pkey PRIMARY KEY (id);


--
-- Name: request_approvals request_approvals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_pkey PRIMARY KEY (id);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: service_categories service_categories_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_categories
    ADD CONSTRAINT service_categories_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: service_categories service_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_categories
    ADD CONSTRAINT service_categories_pkey PRIMARY KEY (id);


--
-- Name: service_licenses service_licenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_licenses
    ADD CONSTRAINT service_licenses_pkey PRIMARY KEY (id);


--
-- Name: service_providers service_providers_organization_id_provider_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_organization_id_provider_id_key UNIQUE (organization_id, provider_id);


--
-- Name: service_providers service_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_pkey PRIMARY KEY (id);


--
-- Name: service_requests service_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_pkey PRIMARY KEY (id);


--
-- Name: services services_id_organization_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_id_organization_key UNIQUE (id, organization_id);


--
-- Name: services services_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);


--
-- Name: session session_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_token_key UNIQUE (token);


--
-- Name: setup_templates setup_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.setup_templates
    ADD CONSTRAINT setup_templates_pkey PRIMARY KEY (id);


--
-- Name: site_settings site_settings_organization_id_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_settings
    ADD CONSTRAINT site_settings_organization_id_key_key UNIQUE (organization_id, key);


--
-- Name: site_settings site_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_settings
    ADD CONSTRAINT site_settings_pkey PRIMARY KEY (id);


--
-- Name: support_conversations support_conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.support_conversations
    ADD CONSTRAINT support_conversations_pkey PRIMARY KEY (id);


--
-- Name: support_messages support_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.support_messages
    ADD CONSTRAINT support_messages_pkey PRIMARY KEY (id);


--
-- Name: system_install system_install_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.system_install
    ADD CONSTRAINT system_install_pkey PRIMARY KEY (id);


--
-- Name: team_backlog_items team_backlog_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_pkey PRIMARY KEY (id);


--
-- Name: team_members team_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_pkey PRIMARY KEY (id);


--
-- Name: team_members team_members_team_id_contact_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_team_id_contact_id_key UNIQUE (team_id, contact_id);


--
-- Name: team_members team_members_team_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_team_id_user_id_key UNIQUE (team_id, user_id);


--
-- Name: teams teams_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_pkey PRIMARY KEY (id);


--
-- Name: telemetry_consent_log telemetry_consent_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_consent_log
    ADD CONSTRAINT telemetry_consent_log_pkey PRIMARY KEY (id);


--
-- Name: telemetry_log telemetry_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_log
    ADD CONSTRAINT telemetry_log_pkey PRIMARY KEY (id);


--
-- Name: telemetry_settings telemetry_settings_organization_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_settings
    ADD CONSTRAINT telemetry_settings_organization_id_key UNIQUE (organization_id);


--
-- Name: telemetry_settings telemetry_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_settings
    ADD CONSTRAINT telemetry_settings_pkey PRIMARY KEY (id);


--
-- Name: ticket_attachments ticket_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attachments
    ADD CONSTRAINT ticket_attachments_pkey PRIMARY KEY (id);


--
-- Name: ticket_categories ticket_categories_org_parent_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_categories
    ADD CONSTRAINT ticket_categories_org_parent_name_key UNIQUE (organization_id, parent_id, name);


--
-- Name: ticket_categories ticket_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_categories
    ADD CONSTRAINT ticket_categories_pkey PRIMARY KEY (id);


--
-- Name: ticket_field_changes ticket_field_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_field_changes
    ADD CONSTRAINT ticket_field_changes_pkey PRIMARY KEY (id);


--
-- Name: ticket_history ticket_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_history
    ADD CONSTRAINT ticket_history_pkey PRIMARY KEY (id);


--
-- Name: ticket_queue_scores ticket_queue_scores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_queue_scores
    ADD CONSTRAINT ticket_queue_scores_pkey PRIMARY KEY (ticket_id);


--
-- Name: ticket_relations ticket_relations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_pkey PRIMARY KEY (id);


--
-- Name: ticket_relations ticket_relations_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_unique UNIQUE (source_ticket_id, target_ticket_id, relation_type);


--
-- Name: ticket_replies ticket_replies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_replies
    ADD CONSTRAINT ticket_replies_pkey PRIMARY KEY (id);


--
-- Name: ticket_status_history ticket_status_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_history
    ADD CONSTRAINT ticket_status_history_pkey PRIMARY KEY (id);


--
-- Name: ticket_status_templates ticket_status_templates_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_templates
    ADD CONSTRAINT ticket_status_templates_name_key UNIQUE (name);


--
-- Name: ticket_status_templates ticket_status_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_templates
    ADD CONSTRAINT ticket_status_templates_pkey PRIMARY KEY (id);


--
-- Name: ticket_status_transitions ticket_status_transitions_organization_id_from_status_id_to_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_transitions
    ADD CONSTRAINT ticket_status_transitions_organization_id_from_status_id_to_key UNIQUE (organization_id, from_status_id, to_status_id);


--
-- Name: ticket_status_transitions ticket_status_transitions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_transitions
    ADD CONSTRAINT ticket_status_transitions_pkey PRIMARY KEY (id);


--
-- Name: ticket_statuses ticket_statuses_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_statuses
    ADD CONSTRAINT ticket_statuses_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: ticket_statuses ticket_statuses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_statuses
    ADD CONSTRAINT ticket_statuses_pkey PRIMARY KEY (id);


--
-- Name: ticket_tasks ticket_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_pkey PRIMARY KEY (id);


--
-- Name: ticket_types ticket_types_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_types
    ADD CONSTRAINT ticket_types_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: ticket_types ticket_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_types
    ADD CONSTRAINT ticket_types_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_pkey PRIMARY KEY (id);


--
-- Name: tickets tickets_url_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_url_key_key UNIQUE (url_key);


--
-- Name: training_completions training_completions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_completions
    ADD CONSTRAINT training_completions_pkey PRIMARY KEY (id);


--
-- Name: training_completions training_completions_user_article_attempt; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_completions
    ADD CONSTRAINT training_completions_user_article_attempt UNIQUE (user_id, article_id, attempt_number);


--
-- Name: twoFactor twoFactor_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."twoFactor"
    ADD CONSTRAINT "twoFactor_pkey" PRIMARY KEY (id);


--
-- Name: user_assignments user_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_pkey PRIMARY KEY (id);


--
-- Name: user user_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_email_key UNIQUE (email);


--
-- Name: user_notes user_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_pkey PRIMARY KEY (id);


--
-- Name: user user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_organization_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_organization_id_name_key UNIQUE (organization_id, name);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


--
-- Name: user_tasks user_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_tasks
    ADD CONSTRAINT user_tasks_pkey PRIMARY KEY (id);


--
-- Name: users users_organization_id_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_organization_id_email_key UNIQUE (organization_id, email);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: verification verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);


--
-- Name: ai_prompt_versions_key_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_prompt_versions_key_created_idx ON public.ai_prompt_versions USING btree (prompt_key, created_at DESC, id DESC);


--
-- Name: idx_api_key_usage_logs_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_key_usage_logs_key ON ONLY public.api_key_usage_logs USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_03_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_03_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_03 USING btree (api_key_id, created_at DESC);


--
-- Name: idx_api_key_usage_logs_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_key_usage_logs_org ON ONLY public.api_key_usage_logs USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_03_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_03_organization_id_created_at_idx ON public.api_key_usage_logs_2026_03 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_04_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_04_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_04 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_04_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_04_organization_id_created_at_idx ON public.api_key_usage_logs_2026_04 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_05_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_05_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_05 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_05_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_05_organization_id_created_at_idx ON public.api_key_usage_logs_2026_05 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_06_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_06_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_06 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_06_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_06_organization_id_created_at_idx ON public.api_key_usage_logs_2026_06 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_07_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_07_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_07 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_07_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_07_organization_id_created_at_idx ON public.api_key_usage_logs_2026_07 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_08_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_08_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_08 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_08_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_08_organization_id_created_at_idx ON public.api_key_usage_logs_2026_08 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_09_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_09_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_09 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_09_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_09_organization_id_created_at_idx ON public.api_key_usage_logs_2026_09 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_10_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_10_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_10 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_10_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_10_organization_id_created_at_idx ON public.api_key_usage_logs_2026_10 USING btree (organization_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_11_api_key_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_11_api_key_id_created_at_idx ON public.api_key_usage_logs_2026_11 USING btree (api_key_id, created_at DESC);


--
-- Name: api_key_usage_logs_2026_11_organization_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_key_usage_logs_2026_11_organization_id_created_at_idx ON public.api_key_usage_logs_2026_11 USING btree (organization_id, created_at DESC);


--
-- Name: idx_account_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_account_user_id ON public.account USING btree ("userId");


--
-- Name: idx_ai_chat_messages_kb_gap; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_messages_kb_gap ON public.ai_chat_messages USING btree (session_id) WHERE (kb_gap = true);


--
-- Name: idx_ai_chat_messages_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_messages_session ON public.ai_chat_messages USING btree (session_id);


--
-- Name: idx_ai_chat_sessions_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_contact ON public.ai_chat_sessions USING btree (contact_id);


--
-- Name: idx_ai_chat_sessions_context; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_context ON public.ai_chat_sessions USING btree (context_level);


--
-- Name: idx_ai_chat_sessions_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_organization ON public.ai_chat_sessions USING btree (organization_id);


--
-- Name: idx_ai_chat_sessions_resolution; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_resolution ON public.ai_chat_sessions USING btree (resolution_status);


--
-- Name: idx_ai_chat_sessions_support; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_support ON public.ai_chat_sessions USING btree (is_support_chat);


--
-- Name: idx_ai_chat_sessions_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_type ON public.ai_chat_sessions USING btree (chat_type);


--
-- Name: idx_ai_chat_sessions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_chat_sessions_user ON public.ai_chat_sessions USING btree (user_id);


--
-- Name: idx_ai_data_access_log_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_data_access_log_created ON public.ai_chat_data_access_log USING btree (created_at);


--
-- Name: idx_ai_data_access_log_resource; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_data_access_log_resource ON public.ai_chat_data_access_log USING btree (resource_type, resource_id);


--
-- Name: idx_ai_data_access_log_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_data_access_log_session ON public.ai_chat_data_access_log USING btree (session_id);


--
-- Name: idx_ai_data_access_policies_level; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_data_access_policies_level ON public.ai_data_access_policies USING btree (context_level);


--
-- Name: idx_ai_data_access_policies_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_data_access_policies_org ON public.ai_data_access_policies USING btree (organization_id);


--
-- Name: idx_ai_models_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_models_provider ON public.ai_models USING btree (provider_id);


--
-- Name: idx_ai_providers_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_providers_org ON public.ai_providers USING btree (organization_id);


--
-- Name: idx_ai_settings_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_settings_org ON public.ai_settings USING btree (organization_id);


--
-- Name: idx_ai_triage_results_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_triage_results_ticket ON public.ai_triage_results USING btree (ticket_id);


--
-- Name: idx_api_keys_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_hash ON public.api_keys USING btree (key_hash);


--
-- Name: idx_api_keys_is_revoked; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_is_revoked ON public.api_keys USING btree (is_revoked) WHERE (is_revoked = false);


--
-- Name: idx_api_keys_key_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_key_type ON public.api_keys USING btree (key_type);


--
-- Name: idx_api_keys_org_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_org_active ON public.api_keys USING btree (organization_id, is_active);


--
-- Name: idx_api_keys_org_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_org_type ON public.api_keys USING btree (organization_id, key_type);


--
-- Name: idx_api_keys_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_owner ON public.api_keys USING btree (key_owner_user_id) WHERE (key_owner_user_id IS NOT NULL);


--
-- Name: idx_api_keys_pairing_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_pairing_lookup ON public.api_keys USING btree (key_prefix) WHERE (((key_type)::text = 'aegis-mtp-pairing'::text) AND (paired_at IS NULL));


--
-- Name: idx_api_keys_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_api_keys_parent ON public.api_keys USING btree (parent_key_id) WHERE (parent_key_id IS NOT NULL);


--
-- Name: idx_applications_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_applications_active ON public.applications USING btree (organization_id, is_active) WHERE (is_active = true);


--
-- Name: idx_applications_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_applications_org ON public.applications USING btree (organization_id);


--
-- Name: idx_applications_service; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_applications_service ON public.applications USING btree (service_id);


--
-- Name: idx_approval_workflow_steps_workflow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_approval_workflow_steps_workflow ON public.approval_workflow_steps USING btree (workflow_id);


--
-- Name: idx_approval_workflows_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_approval_workflows_org ON public.approval_workflows USING btree (organization_id);


--
-- Name: idx_asset_models_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_models_org ON public.asset_models USING btree (organization_id);


--
-- Name: idx_asset_models_subtype; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_models_subtype ON public.asset_models USING btree (asset_subtype_id);


--
-- Name: idx_asset_models_vendor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_models_vendor ON public.asset_models USING btree (vendor_id);


--
-- Name: idx_asset_subtypes_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_subtypes_active ON public.asset_subtypes USING btree (organization_id, is_active) WHERE (is_active = true);


--
-- Name: idx_asset_subtypes_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_subtypes_org ON public.asset_subtypes USING btree (organization_id);


--
-- Name: idx_asset_subtypes_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_asset_subtypes_type ON public.asset_subtypes USING btree (asset_type_id);


--
-- Name: idx_assets_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_company ON public.assets USING btree (company_id);


--
-- Name: idx_assets_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_deleted ON public.assets USING btree (is_deleted) WHERE (is_deleted = true);


--
-- Name: idx_assets_external; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_external ON public.assets USING btree (external_source, external_id) WHERE (external_id IS NOT NULL);


--
-- Name: idx_assets_model; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_model ON public.assets USING btree (model_id);


--
-- Name: idx_assets_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_organization ON public.assets USING btree (organization_id);


--
-- Name: idx_assets_os; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_os ON public.assets USING btree (os_id);


--
-- Name: idx_assets_owned_by_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_owned_by_company ON public.assets USING btree (owned_by_company_id) WHERE (owned_by_company_id IS NOT NULL);


--
-- Name: idx_assets_requestable; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_requestable ON public.assets USING btree (is_requestable) WHERE (is_requestable = true);


--
-- Name: idx_assets_serial; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_serial ON public.assets USING btree (serial_number);


--
-- Name: idx_assets_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_status ON public.assets USING btree (status);


--
-- Name: idx_assets_subtype; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_subtype ON public.assets USING btree (subtype_id);


--
-- Name: idx_assets_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assets_type ON public.assets USING btree (type_id);


--
-- Name: idx_audit_log_actor_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_actor_type ON public.audit_log USING btree (actor_type);


--
-- Name: idx_audit_log_cascade; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_cascade ON public.audit_log USING btree (revoked_by_cascade_id) WHERE (revoked_by_cascade_id IS NOT NULL);


--
-- Name: idx_audit_log_chain_seq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_audit_log_chain_seq ON public.audit_log USING btree (chain_seq);


--
-- Name: idx_audit_log_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_created ON public.audit_log USING btree (created_at);


--
-- Name: idx_audit_log_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_entity ON public.audit_log USING btree (entity_type, entity_id);


--
-- Name: idx_audit_log_entity_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_entity_type ON public.audit_log USING btree (entity_type);


--
-- Name: idx_audit_log_org_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_org_created ON public.audit_log USING btree (organization_id, created_at DESC);


--
-- Name: idx_audit_log_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_log_user_id ON public.audit_log USING btree (user_id);


--
-- Name: idx_backlog_comments; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_backlog_comments ON public.backlog_comments USING btree (backlog_item_id);


--
-- Name: idx_backlog_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_backlog_org ON public.team_backlog_items USING btree (organization_id, status);


--
-- Name: idx_backlog_review; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_backlog_review ON public.team_backlog_items USING btree (review_by) WHERE ((status)::text = ANY (ARRAY[('backlog'::character varying)::text, ('planning'::character varying)::text]));


--
-- Name: idx_backlog_team; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_backlog_team ON public.team_backlog_items USING btree (team_id, status);


--
-- Name: idx_cascade_queue_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cascade_queue_org ON public.cascade_revocation_queue USING btree (organization_id, state);


--
-- Name: idx_cascade_queue_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cascade_queue_pending ON public.cascade_revocation_queue USING btree (commit_after) WHERE ((state)::text = 'queued'::text);


--
-- Name: idx_catalog_categories_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_categories_org ON public.catalog_categories USING btree (organization_id);


--
-- Name: idx_catalog_categories_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_categories_parent ON public.catalog_categories USING btree (parent_id);


--
-- Name: idx_catalog_items_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_items_active ON public.catalog_items USING btree (is_active, is_requestable);


--
-- Name: idx_catalog_items_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_items_category ON public.catalog_items USING btree (category_id);


--
-- Name: idx_catalog_items_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_items_org ON public.catalog_items USING btree (organization_id);


--
-- Name: idx_catalog_items_org_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_catalog_items_org_slug ON public.catalog_items USING btree (organization_id, slug) WHERE (slug IS NOT NULL);


--
-- Name: idx_catalog_items_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_catalog_items_type ON public.catalog_items USING btree (item_type);


--
-- Name: idx_certificates_domain; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_certificates_domain ON public.certificates USING btree (domain_id);


--
-- Name: idx_certificates_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_certificates_expires ON public.certificates USING btree (expires_at);


--
-- Name: idx_certificates_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_certificates_org ON public.certificates USING btree (organization_id);


--
-- Name: idx_certificates_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_certificates_organization ON public.certificates USING btree (organization_id);


--
-- Name: idx_chat_ticket_conversions_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_ticket_conversions_session ON public.chat_ticket_conversions USING btree (session_id);


--
-- Name: idx_chat_ticket_conversions_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chat_ticket_conversions_ticket ON public.chat_ticket_conversions USING btree (ticket_id);


--
-- Name: idx_checklist_template_items; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_checklist_template_items ON public.checklist_template_items USING btree (template_id);


--
-- Name: idx_checklist_templates_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_checklist_templates_category ON public.checklist_templates USING btree (category_id) WHERE (is_active = true);


--
-- Name: idx_clients_external; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clients_external ON public.companies USING btree (external_source, external_id) WHERE (external_id IS NOT NULL);


--
-- Name: idx_clients_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clients_name ON public.companies USING btree (name);


--
-- Name: idx_clients_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clients_organization ON public.companies USING btree (organization_id);


--
-- Name: idx_contacts_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_company ON public.contacts USING btree (company_id);


--
-- Name: idx_contacts_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_deleted ON public.contacts USING btree (is_deleted) WHERE (is_deleted = true);


--
-- Name: idx_contacts_department_new; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_department_new ON public.contacts USING btree (department_id);


--
-- Name: idx_contacts_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_email ON public.contacts USING btree (email);


--
-- Name: idx_contacts_embedding_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_embedding_status ON public.contacts USING btree (embedding_status) WHERE ((embedding_status)::text <> 'complete'::text);


--
-- Name: idx_contacts_external; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_external ON public.contacts USING btree (external_source, external_id) WHERE (external_id IS NOT NULL);


--
-- Name: idx_contacts_job_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_job_title ON public.contacts USING btree (job_title_id);


--
-- Name: idx_contacts_location; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_location ON public.contacts USING btree (location_id);


--
-- Name: idx_contacts_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_organization ON public.contacts USING btree (organization_id);


--
-- Name: idx_contacts_reports_to; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_reports_to ON public.contacts USING btree (reports_to_id);


--
-- Name: idx_contacts_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contacts_type ON public.contacts USING btree (contact_type);


--
-- Name: idx_cred_reveal_log_break_glass; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cred_reveal_log_break_glass ON public.credential_reveal_log USING btree (is_break_glass) WHERE (is_break_glass = true);


--
-- Name: idx_cred_reveal_log_cred; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cred_reveal_log_cred ON public.credential_reveal_log USING btree (credential_id);


--
-- Name: idx_cred_reveal_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cred_reveal_log_time ON public.credential_reveal_log USING btree (revealed_at DESC);


--
-- Name: idx_credential_access_log_credential; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_credential_access_log_credential ON public.credential_access_log USING btree (credential_id);


--
-- Name: idx_credentials_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_credentials_company ON public.credentials USING btree (company_id);


--
-- Name: idx_credentials_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_credentials_deleted ON public.credentials USING btree (is_deleted) WHERE (is_deleted = true);


--
-- Name: idx_credentials_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_credentials_name ON public.credentials USING btree (name);


--
-- Name: idx_credentials_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_credentials_organization ON public.credentials USING btree (organization_id);


--
-- Name: idx_delegation_rules_delegator; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegation_rules_delegator ON public.delegation_rules USING btree (delegator_type, delegator_id);


--
-- Name: idx_delegation_rules_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegation_rules_org ON public.delegation_rules USING btree (organization_id);


--
-- Name: idx_delegation_transfers_dates; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegation_transfers_dates ON public.delegation_transfers USING btree (starts_at, ends_at);


--
-- Name: idx_delegation_transfers_delegate; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegation_transfers_delegate ON public.delegation_transfers USING btree (delegate_id);


--
-- Name: idx_delegation_transfers_delegator; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegation_transfers_delegator ON public.delegation_transfers USING btree (delegator_id);


--
-- Name: idx_delegations_delegate; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegations_delegate ON public.user_delegations USING btree (delegate_id, is_active);


--
-- Name: idx_delegations_delegator; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegations_delegator ON public.user_delegations USING btree (delegator_id, is_active);


--
-- Name: idx_delegations_org_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_delegations_org_active ON public.user_delegations USING btree (organization_id, is_active) WHERE (is_active = true);


--
-- Name: idx_departments_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_departments_org ON public.departments USING btree (organization_id);


--
-- Name: idx_departments_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_departments_parent ON public.departments USING btree (parent_id);


--
-- Name: idx_departments_path; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_departments_path ON public.departments USING btree (path);


--
-- Name: idx_dns_records_domain; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dns_records_domain ON public.dns_records USING btree (domain_id);


--
-- Name: idx_document_attachments_document; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_document_attachments_document ON public.document_attachments USING btree (document_id);


--
-- Name: idx_document_attachments_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_document_attachments_org ON public.document_attachments USING btree (organization_id);


--
-- Name: idx_documents_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_company ON public.documents USING btree (company_id);


--
-- Name: idx_documents_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_deleted ON public.documents USING btree (is_deleted) WHERE (is_deleted = true);


--
-- Name: idx_documents_folder; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_folder ON public.documents USING btree (folder_id);


--
-- Name: idx_documents_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_organization ON public.documents USING btree (organization_id);


--
-- Name: idx_documents_search; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_search ON public.documents USING gin (to_tsvector('english'::regconfig, (((COALESCE(title, ''::character varying))::text || ' '::text) || COALESCE(content_raw, ''::text))));


--
-- Name: idx_documents_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_documents_title ON public.documents USING btree (title);


--
-- Name: idx_domains_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_domains_company ON public.domains USING btree (company_id);


--
-- Name: idx_domains_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_domains_expires ON public.domains USING btree (expires_at);


--
-- Name: idx_domains_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_domains_organization ON public.domains USING btree (organization_id);


--
-- Name: idx_dynamic_group_members_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_group_members_asset ON public.dynamic_group_members USING btree (asset_id) WHERE (is_active = true);


--
-- Name: idx_dynamic_group_members_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_group_members_contact ON public.dynamic_group_members USING btree (contact_id) WHERE (is_active = true);


--
-- Name: idx_dynamic_group_members_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_group_members_group ON public.dynamic_group_members USING btree (group_id) WHERE (is_active = true);


--
-- Name: idx_dynamic_group_members_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_group_members_user ON public.dynamic_group_members USING btree (user_id) WHERE (is_active = true);


--
-- Name: idx_dynamic_group_rules_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_group_rules_group ON public.dynamic_group_rules USING btree (group_id);


--
-- Name: idx_dynamic_groups_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_groups_org ON public.dynamic_groups USING btree (organization_id);


--
-- Name: idx_dynamic_groups_refresh; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_groups_refresh ON public.dynamic_groups USING btree (last_evaluated_at) WHERE (((membership_type)::text = 'dynamic'::text) AND (refresh_interval_minutes > 0));


--
-- Name: idx_dynamic_groups_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dynamic_groups_type ON public.dynamic_groups USING btree (group_type);


--
-- Name: idx_email_attempts_attempted_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_attempts_attempted_at ON public.email_attempts USING btree (attempted_at);


--
-- Name: idx_email_attempts_org_attempted_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_attempts_org_attempted_at ON public.email_attempts USING btree (organization_id, attempted_at DESC);


--
-- Name: idx_email_queue_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_queue_created ON public.email_queue USING btree (created_at);


--
-- Name: idx_email_queue_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_queue_pending ON public.email_queue USING btree (status, scheduled_at) WHERE ((status)::text = 'pending'::text);


--
-- Name: idx_email_queue_retry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_queue_retry ON public.email_queue USING btree (status, next_retry_at) WHERE ((status)::text = 'failed'::text);


--
-- Name: idx_email_queue_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_queue_status ON public.email_queue USING btree (status);


--
-- Name: idx_employment_types_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_employment_types_org ON public.employment_types USING btree (organization_id);


--
-- Name: idx_feature_registry_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feature_registry_category ON public.feature_registry USING btree (category);


--
-- Name: idx_feature_registry_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_feature_registry_status ON public.feature_registry USING btree (status);


--
-- Name: idx_folder_permissions_folder; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_folder_permissions_folder ON public.folder_permissions USING btree (folder_id);


--
-- Name: idx_folders_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_folders_organization ON public.folders USING btree (organization_id);


--
-- Name: idx_folders_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_folders_parent ON public.folders USING btree (parent_id);


--
-- Name: idx_inbound_email_log_mailbox_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbound_email_log_mailbox_time ON public.inbound_email_log USING btree (mailbox_id, received_at DESC);


--
-- Name: idx_inbound_email_log_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbound_email_log_message_id ON public.inbound_email_log USING btree (mailbox_id, message_id) WHERE (message_id IS NOT NULL);


--
-- Name: idx_inbound_email_log_security_events; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbound_email_log_security_events ON public.inbound_email_log USING btree (received_at DESC) WHERE ((status)::text = ANY (ARRAY[('created_new_auth_failed_signed'::character varying)::text, ('created_new_auth_failed_header'::character varying)::text, ('rejected_foreign_instance'::character varying)::text]));


--
-- Name: idx_inbound_email_log_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbound_email_log_ticket ON public.inbound_email_log USING btree (ticket_id) WHERE (ticket_id IS NOT NULL);


--
-- Name: idx_inbound_mailboxes_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inbound_mailboxes_active ON public.inbound_mailboxes USING btree (is_active, last_poll_at);


--
-- Name: idx_job_title_entitlements_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_job_title_entitlements_org ON public.job_title_entitlements USING btree (organization_id);


--
-- Name: idx_job_title_entitlements_title; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_job_title_entitlements_title ON public.job_title_entitlements USING btree (job_title_id);


--
-- Name: idx_job_titles_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_job_titles_active ON public.job_titles USING btree (organization_id, is_active);


--
-- Name: idx_job_titles_cloned; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_job_titles_cloned ON public.job_titles USING btree (cloned_from_id);


--
-- Name: idx_job_titles_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_job_titles_org ON public.job_titles USING btree (organization_id);


--
-- Name: idx_kb_article_ack_article; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_ack_article ON public.kb_article_acknowledgments USING btree (article_id);


--
-- Name: idx_kb_article_ack_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_ack_user ON public.kb_article_acknowledgments USING btree (user_id);


--
-- Name: idx_kb_article_chunks_article; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_chunks_article ON public.kb_article_chunks USING btree (article_id);


--
-- Name: idx_kb_article_chunks_embedding_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_chunks_embedding_status ON public.kb_article_chunks USING btree (embedding_status) WHERE ((embedding_status)::text <> 'complete'::text);


--
-- Name: idx_kb_article_chunks_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_chunks_org ON public.kb_article_chunks USING btree (organization_id);


--
-- Name: idx_kb_article_feedback_article_session; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_kb_article_feedback_article_session ON public.kb_article_feedback USING btree (article_id, session_id);


--
-- Name: idx_kb_article_feedback_article_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_kb_article_feedback_article_user ON public.kb_article_feedback USING btree (article_id, user_id) WHERE (user_id IS NOT NULL);


--
-- Name: idx_kb_article_sources_article; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_sources_article ON public.kb_article_sources USING btree (article_id);


--
-- Name: idx_kb_article_sources_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_sources_org ON public.kb_article_sources USING btree (organization_id);


--
-- Name: idx_kb_article_versions_article; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_article_versions_article ON public.kb_article_versions USING btree (article_id);


--
-- Name: idx_kb_articles_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_category ON public.kb_articles USING btree (category_id);


--
-- Name: idx_kb_articles_embedding_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_embedding_status ON public.kb_articles USING btree (embedding_status) WHERE ((embedding_status)::text <> 'complete'::text);


--
-- Name: idx_kb_articles_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_org ON public.kb_articles USING btree (organization_id);


--
-- Name: idx_kb_articles_required_for_companies; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_companies ON public.kb_articles USING gin (required_for_companies);


--
-- Name: idx_kb_articles_required_for_departments; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_departments ON public.kb_articles USING gin (required_for_departments);


--
-- Name: idx_kb_articles_required_for_employment_types; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_employment_types ON public.kb_articles USING gin (required_for_employment_types);


--
-- Name: idx_kb_articles_required_for_job_titles; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_job_titles ON public.kb_articles USING gin (required_for_job_titles);


--
-- Name: idx_kb_articles_required_for_locations; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_locations ON public.kb_articles USING gin (required_for_locations);


--
-- Name: idx_kb_articles_required_for_roles; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_required_for_roles ON public.kb_articles USING gin (required_for_roles);


--
-- Name: idx_kb_articles_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_kb_articles_slug ON public.kb_articles USING btree (organization_id, slug);


--
-- Name: idx_kb_articles_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_status ON public.kb_articles USING btree (organization_id, status);


--
-- Name: idx_kb_articles_system; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_system ON public.kb_articles USING btree (organization_id, is_system) WHERE (is_system = true);


--
-- Name: idx_kb_articles_tags; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_tags ON public.kb_articles USING gin (tags);


--
-- Name: idx_kb_articles_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_articles_type ON public.kb_articles USING btree (organization_id, article_type);


--
-- Name: idx_kb_categories_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_categories_org ON public.kb_categories USING btree (organization_id);


--
-- Name: idx_kb_categories_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_categories_parent ON public.kb_categories USING btree (parent_id);


--
-- Name: idx_kb_categories_parent_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_categories_parent_order ON public.kb_categories USING btree (organization_id, parent_id, sort_order);


--
-- Name: idx_kb_categories_slug; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_categories_slug ON public.kb_categories USING btree (slug);


--
-- Name: idx_kb_contributors_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_contributors_contact ON public.kb_contributors USING btree (contact_id);


--
-- Name: idx_kb_contributors_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_contributors_user ON public.kb_contributors USING btree (user_id);


--
-- Name: idx_kb_gaps_org_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_gaps_org_status ON public.kb_gaps USING btree (organization_id, status);


--
-- Name: idx_kb_gaps_topic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_gaps_topic ON public.kb_gaps USING btree (organization_id, topic);


--
-- Name: idx_kb_images_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_images_org ON public.kb_images USING btree (organization_id);


--
-- Name: idx_kb_import_runs_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_import_runs_org ON public.kb_import_runs USING btree (organization_id, started_at DESC);


--
-- Name: idx_kb_permissions_perm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_permissions_perm ON public.kb_permissions USING btree (permission);


--
-- Name: idx_kb_permissions_role; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_permissions_role ON public.kb_permissions USING btree (role_id);


--
-- Name: idx_kb_permissions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kb_permissions_user ON public.kb_permissions USING btree (user_id);


--
-- Name: idx_locations_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_locations_company ON public.locations USING btree (company_id);


--
-- Name: idx_networks_company; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_networks_company ON public.networks USING btree (company_id);


--
-- Name: idx_networks_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_networks_organization ON public.networks USING btree (organization_id);


--
-- Name: idx_notifications_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_entity ON public.notifications USING btree (entity_type, entity_id);


--
-- Name: idx_notifications_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_unread ON public.notifications USING btree (user_id, is_read) WHERE (is_read = false);


--
-- Name: idx_notifications_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_user ON public.notifications USING btree (user_id, is_read);


--
-- Name: idx_onboarding_requests_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_onboarding_requests_org ON public.onboarding_requests USING btree (organization_id);


--
-- Name: idx_onboarding_requests_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_onboarding_requests_status ON public.onboarding_requests USING btree (organization_id, status);


--
-- Name: idx_onboarding_requests_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_onboarding_requests_ticket ON public.onboarding_requests USING btree (ticket_id);


--
-- Name: idx_operating_systems_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_operating_systems_org ON public.operating_systems USING btree (organization_id);


--
-- Name: idx_operating_systems_platform; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_operating_systems_platform ON public.operating_systems USING btree (platform);


--
-- Name: idx_org_domains_domain; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_org_domains_domain ON public.organization_domains USING btree (domain);


--
-- Name: idx_org_domains_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_org_domains_org ON public.organization_domains USING btree (organization_id);


--
-- Name: idx_org_domains_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_org_domains_type ON public.organization_domains USING btree (domain_type);


--
-- Name: idx_org_feature_flags_feature; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_org_feature_flags_feature ON public.organization_feature_flags USING btree (feature_key);


--
-- Name: idx_org_feature_flags_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_org_feature_flags_org ON public.organization_feature_flags USING btree (organization_id);


--
-- Name: idx_projects_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_projects_contact ON public.projects USING btree (contact_id);


--
-- Name: idx_projects_dates; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_projects_dates ON public.projects USING btree (start_date, target_end_date);


--
-- Name: idx_projects_manager; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_projects_manager ON public.projects USING btree (manager_id);


--
-- Name: idx_projects_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_projects_org ON public.projects USING btree (organization_id);


--
-- Name: idx_projects_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_projects_status ON public.projects USING btree (status);


--
-- Name: idx_provider_access_grants_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_access_grants_active ON public.provider_access_grants USING btree (is_active, valid_until);


--
-- Name: idx_provider_access_grants_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_access_grants_provider ON public.provider_access_grants USING btree (provider_id);


--
-- Name: idx_provider_action_log_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_action_log_key ON public.provider_action_log USING btree (api_key_id);


--
-- Name: idx_provider_action_log_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_action_log_org ON public.provider_action_log USING btree (organization_id);


--
-- Name: idx_provider_action_log_resource; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_action_log_resource ON public.provider_action_log USING btree (resource_type, resource_id);


--
-- Name: idx_provider_action_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_action_log_time ON public.provider_action_log USING btree (started_at DESC);


--
-- Name: idx_provider_users_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_users_email ON public.provider_users USING btree (email);


--
-- Name: idx_provider_users_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_users_provider ON public.provider_users USING btree (provider_id);


--
-- Name: idx_public_assets_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_public_assets_org ON public.public_assets USING btree (organization_id);


--
-- Name: idx_queue_scores_action_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_queue_scores_action_state ON public.ticket_queue_scores USING btree (organization_id, action_state);


--
-- Name: idx_queue_scores_org_score; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_queue_scores_org_score ON public.ticket_queue_scores USING btree (organization_id, base_score DESC);


--
-- Name: idx_recurring_tickets_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_recurring_tickets_active ON public.recurring_tickets USING btree (is_active);


--
-- Name: idx_recurring_tickets_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_recurring_tickets_org ON public.recurring_tickets USING btree (organization_id);


--
-- Name: idx_request_approvals_approver; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_request_approvals_approver ON public.request_approvals USING btree (approver_id, decision);


--
-- Name: idx_request_approvals_request; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_request_approvals_request ON public.request_approvals USING btree (request_id);


--
-- Name: idx_service_providers_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_providers_org ON public.service_providers USING btree (organization_id);


--
-- Name: idx_service_providers_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_providers_status ON public.service_providers USING btree (status);


--
-- Name: idx_service_requests_item; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_item ON public.service_requests USING btree (catalog_item_id);


--
-- Name: idx_service_requests_license_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_license_id ON public.service_requests USING btree (license_id) WHERE (license_id IS NOT NULL);


--
-- Name: idx_service_requests_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_org ON public.service_requests USING btree (organization_id);


--
-- Name: idx_service_requests_requester; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_requester ON public.service_requests USING btree (requester_id, status);


--
-- Name: idx_service_requests_requester_erased; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_requester_erased ON public.service_requests USING btree (requester_erased_at) WHERE (requester_erased_at IS NOT NULL);


--
-- Name: idx_service_requests_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_status ON public.service_requests USING btree (organization_id, status);


--
-- Name: idx_services_vendor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_services_vendor ON public.services USING btree (vendor_id) WHERE (vendor_id IS NOT NULL);


--
-- Name: idx_session_token; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_session_token ON public.session USING btree (token);


--
-- Name: idx_session_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_session_user_id ON public.session USING btree ("userId");


--
-- Name: idx_setup_templates_industry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_setup_templates_industry ON public.setup_templates USING btree (industry);


--
-- Name: idx_support_conversations_updated_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_support_conversations_updated_at ON public.support_conversations USING btree (updated_at DESC);


--
-- Name: idx_support_conversations_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_support_conversations_user_id ON public.support_conversations USING btree (user_id);


--
-- Name: idx_support_messages_conversation_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_support_messages_conversation_id ON public.support_messages USING btree (conversation_id);


--
-- Name: idx_support_messages_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_support_messages_created_at ON public.support_messages USING btree (created_at);


--
-- Name: idx_team_members_available; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_team_members_available ON public.team_members USING btree (is_available) WHERE (is_available = true);


--
-- Name: idx_team_members_team; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_team_members_team ON public.team_members USING btree (team_id);


--
-- Name: idx_team_members_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_team_members_user ON public.team_members USING btree (user_id) WHERE (user_id IS NOT NULL);


--
-- Name: idx_teams_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_teams_active ON public.teams USING btree (is_active) WHERE (is_active = true);


--
-- Name: idx_telemetry_consent_log_org_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_consent_log_org_created ON public.telemetry_consent_log USING btree (organization_id, created_at DESC);


--
-- Name: idx_telemetry_log_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_log_org ON public.telemetry_log USING btree (organization_id, created_at DESC);


--
-- Name: idx_telemetry_log_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_log_status ON public.telemetry_log USING btree (status) WHERE ((status)::text = ('pending'::character varying)::text);


--
-- Name: idx_telemetry_settings_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telemetry_settings_org ON public.telemetry_settings USING btree (organization_id);


--
-- Name: idx_ticket_categories_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_categories_active ON public.ticket_categories USING btree (is_active) WHERE (is_active = true);


--
-- Name: idx_ticket_categories_org_name_root; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_ticket_categories_org_name_root ON public.ticket_categories USING btree (organization_id, name) WHERE (parent_id IS NULL);


--
-- Name: idx_ticket_categories_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_categories_parent ON public.ticket_categories USING btree (parent_id);


--
-- Name: idx_ticket_field_changes_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_field_changes_created ON public.ticket_field_changes USING btree (created_at);


--
-- Name: idx_ticket_field_changes_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_field_changes_org ON public.ticket_field_changes USING btree (organization_id);


--
-- Name: idx_ticket_field_changes_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_field_changes_ticket ON public.ticket_field_changes USING btree (ticket_id);


--
-- Name: idx_ticket_history_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_history_ticket ON public.ticket_history USING btree (ticket_id);


--
-- Name: idx_ticket_relations_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_relations_org ON public.ticket_relations USING btree (organization_id);


--
-- Name: idx_ticket_relations_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_relations_source ON public.ticket_relations USING btree (source_ticket_id);


--
-- Name: idx_ticket_relations_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_relations_target ON public.ticket_relations USING btree (target_ticket_id);


--
-- Name: idx_ticket_replies_inbound_msgid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_replies_inbound_msgid ON public.ticket_replies USING btree (inbound_message_id) WHERE (inbound_message_id IS NOT NULL);


--
-- Name: idx_ticket_replies_outbound_msgid; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_replies_outbound_msgid ON public.ticket_replies USING btree (outbound_message_id) WHERE (outbound_message_id IS NOT NULL);


--
-- Name: idx_ticket_replies_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_replies_ticket ON public.ticket_replies USING btree (ticket_id);


--
-- Name: idx_ticket_replies_via_pairing_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_replies_via_pairing_key ON public.ticket_replies USING btree (via_pairing_key_id) WHERE (via_pairing_key_id IS NOT NULL);


--
-- Name: idx_ticket_status_history_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_status_history_created ON public.ticket_status_history USING btree (created_at);


--
-- Name: idx_ticket_status_history_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_status_history_ticket ON public.ticket_status_history USING btree (ticket_id);


--
-- Name: idx_ticket_status_transitions_from; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_status_transitions_from ON public.ticket_status_transitions USING btree (from_status_id);


--
-- Name: idx_ticket_status_transitions_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_status_transitions_org ON public.ticket_status_transitions USING btree (organization_id);


--
-- Name: idx_ticket_statuses_base; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_statuses_base ON public.ticket_statuses USING btree (base_status);


--
-- Name: idx_ticket_statuses_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_statuses_enabled ON public.ticket_statuses USING btree (is_enabled) WHERE (is_enabled = true);


--
-- Name: idx_ticket_statuses_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_statuses_org ON public.ticket_statuses USING btree (organization_id);


--
-- Name: idx_ticket_tasks_assigned; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_tasks_assigned ON public.ticket_tasks USING btree (assigned_to) WHERE ((assigned_to IS NOT NULL) AND (is_completed = false));


--
-- Name: idx_ticket_tasks_service_cat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_tasks_service_cat ON public.ticket_tasks USING btree (service_category) WHERE ((service_category IS NOT NULL) AND (is_completed = false));


--
-- Name: idx_ticket_tasks_ticket; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_tasks_ticket ON public.ticket_tasks USING btree (ticket_id);


--
-- Name: idx_ticket_types_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ticket_types_org ON public.ticket_types USING btree (organization_id);


--
-- Name: idx_tickets_assigned; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_assigned ON public.tickets USING btree (assigned_to);


--
-- Name: idx_tickets_assigned_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_assigned_status ON public.tickets USING btree (assigned_to, status_id) WHERE (assigned_to IS NOT NULL);


--
-- Name: idx_tickets_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_category ON public.tickets USING btree (request_category);


--
-- Name: idx_tickets_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_contact ON public.tickets USING btree (contact_id);


--
-- Name: idx_tickets_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_created ON public.tickets USING btree (created_at);


--
-- Name: idx_tickets_deleted; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_deleted ON public.tickets USING btree (is_deleted) WHERE (is_deleted = true);


--
-- Name: idx_tickets_embedding_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_embedding_status ON public.tickets USING btree (embedding_status) WHERE ((embedding_status)::text <> 'complete'::text);


--
-- Name: idx_tickets_first_viewed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_first_viewed ON public.tickets USING btree (first_viewed_at) WHERE (first_viewed_at IS NULL);


--
-- Name: idx_tickets_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_kind ON public.tickets USING btree (kind);


--
-- Name: idx_tickets_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_number ON public.tickets USING btree (organization_id, ticket_number);


--
-- Name: idx_tickets_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_organization ON public.tickets USING btree (organization_id);


--
-- Name: idx_tickets_requester_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_requester_email ON public.tickets USING btree (requester_email) WHERE (requester_email IS NOT NULL);


--
-- Name: idx_tickets_resolution_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_resolution_category ON public.tickets USING btree (organization_id, resolution_category) WHERE (resolution_category IS NOT NULL);


--
-- Name: idx_tickets_scheduling; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_scheduling ON public.tickets USING btree (organization_id, scheduling_active_from) WHERE ((is_scheduled = true) AND (is_deleted = false));


--
-- Name: idx_tickets_sla_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_sla_due ON public.tickets USING btree (sla_due_at) WHERE (sla_breached = false);


--
-- Name: idx_tickets_source_mailbox; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_source_mailbox ON public.tickets USING btree (source_mailbox_id) WHERE (source_mailbox_id IS NOT NULL);


--
-- Name: idx_tickets_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_status ON public.tickets USING btree (status_id);


--
-- Name: idx_tickets_team; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_team ON public.tickets USING btree (team_id);


--
-- Name: idx_tickets_unassigned_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tickets_unassigned_open ON public.tickets USING btree (organization_id, created_at DESC) WHERE (assigned_to IS NULL);


--
-- Name: idx_training_completions_article; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_training_completions_article ON public.training_completions USING btree (article_id);


--
-- Name: idx_training_completions_org; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_training_completions_org ON public.training_completions USING btree (organization_id);


--
-- Name: idx_training_completions_passed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_training_completions_passed ON public.training_completions USING btree (organization_id, article_id, passed);


--
-- Name: idx_training_completions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_training_completions_user ON public.training_completions USING btree (user_id, article_id);


--
-- Name: idx_user_assignments_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_assignments_organization ON public.user_assignments USING btree (organization_id);


--
-- Name: idx_user_assignments_resource; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_assignments_resource ON public.user_assignments USING btree (resource_type, resource_id);


--
-- Name: idx_user_assignments_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_assignments_status ON public.user_assignments USING btree (status);


--
-- Name: idx_user_assignments_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_assignments_user ON public.user_assignments USING btree (user_id);


--
-- Name: idx_user_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_email ON public."user" USING btree (email);


--
-- Name: idx_user_notes_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_notes_user ON public.user_notes USING btree (user_id, is_archived);


--
-- Name: idx_user_tasks_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_tasks_user ON public.user_tasks USING btree (user_id, is_archived);


--
-- Name: idx_users_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_contact ON public.users USING btree (contact_id);


--
-- Name: idx_users_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_email ON public.users USING btree (email);


--
-- Name: idx_users_external; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_external ON public.users USING btree (external_source, external_id) WHERE (external_id IS NOT NULL);


--
-- Name: idx_users_msp_pairing; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_msp_pairing ON public.users USING btree (msp_pairing_key_id) WHERE (msp_pairing_key_id IS NOT NULL);


--
-- Name: idx_users_organization; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_organization ON public.users USING btree (organization_id);


--
-- Name: item_links_a_end_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX item_links_a_end_idx ON public.item_links USING btree (a_type, a_id);


--
-- Name: item_links_b_end_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX item_links_b_end_idx ON public.item_links USING btree (b_type, b_id);


--
-- Name: item_links_b_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX item_links_b_idx ON public.item_links USING btree (organization_id, b_type, b_id);


--
-- Name: item_links_one_catalog_item_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_links_one_catalog_item_owner ON public.item_links USING btree (organization_id, a_id) WHERE ((a_type = 'catalog_item'::text) AND (b_type = 'contact'::text) AND (role = 'catalog_item_owner'::text));


--
-- Name: item_links_one_service_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_links_one_service_owner ON public.item_links USING btree (organization_id, b_id) WHERE ((a_type = 'contact'::text) AND (b_type = 'service'::text) AND (role = 'service_owner'::text));


--
-- Name: item_links_pair_role_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX item_links_pair_role_key ON public.item_links USING btree (organization_id, a_type, a_id, b_type, b_id, COALESCE(role, ''::text));


--
-- Name: passkey_credentialID_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "passkey_credentialID_idx" ON public.passkey USING btree ("credentialID");


--
-- Name: passkey_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "passkey_userId_idx" ON public.passkey USING btree ("userId");


--
-- Name: password_setup_tokens_token_hash_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX password_setup_tokens_token_hash_idx ON public.password_setup_tokens USING btree (token_hash);


--
-- Name: password_setup_tokens_user_purpose_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX password_setup_tokens_user_purpose_idx ON public.password_setup_tokens USING btree (user_id, purpose);


--
-- Name: request_approvals_decided_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX request_approvals_decided_by_idx ON public.request_approvals USING btree (decided_by) WHERE (decided_by IS NOT NULL);


--
-- Name: request_approvals_one_waiting; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX request_approvals_one_waiting ON public.request_approvals USING btree (request_id) WHERE (decision IS NULL);


--
-- Name: service_licenses_service_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX service_licenses_service_name_key ON public.service_licenses USING btree (service_id, lower((name)::text));


--
-- Name: services_org_name_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX services_org_name_key ON public.services USING btree (organization_id, lower((name)::text));


--
-- Name: twoFactor_secret_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "twoFactor_secret_idx" ON public."twoFactor" USING btree (secret);


--
-- Name: twoFactor_userId_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "twoFactor_userId_idx" ON public."twoFactor" USING btree ("userId");


--
-- Name: api_key_usage_logs_2026_03_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_03_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_03_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_03_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_03_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_03_pkey;


--
-- Name: api_key_usage_logs_2026_04_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_04_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_04_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_04_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_04_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_04_pkey;


--
-- Name: api_key_usage_logs_2026_05_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_05_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_05_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_05_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_05_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_05_pkey;


--
-- Name: api_key_usage_logs_2026_06_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_06_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_06_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_06_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_06_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_06_pkey;


--
-- Name: api_key_usage_logs_2026_07_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_07_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_07_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_07_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_07_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_07_pkey;


--
-- Name: api_key_usage_logs_2026_08_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_08_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_08_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_08_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_08_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_08_pkey;


--
-- Name: api_key_usage_logs_2026_09_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_09_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_09_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_09_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_09_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_09_pkey;


--
-- Name: api_key_usage_logs_2026_10_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_10_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_10_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_10_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_10_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_10_pkey;


--
-- Name: api_key_usage_logs_2026_11_api_key_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_key ATTACH PARTITION public.api_key_usage_logs_2026_11_api_key_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_11_organization_id_created_at_idx; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.idx_api_key_usage_logs_org ATTACH PARTITION public.api_key_usage_logs_2026_11_organization_id_created_at_idx;


--
-- Name: api_key_usage_logs_2026_11_pkey; Type: INDEX ATTACH; Schema: public; Owner: -
--

ALTER INDEX public.api_key_usage_logs_pkey ATTACH PARTITION public.api_key_usage_logs_2026_11_pkey;


--
-- Name: team_workload _RETURN; Type: RULE; Schema: public; Owner: -
--

CREATE OR REPLACE VIEW public.team_workload AS
 SELECT t.id AS team_id,
    t.name AS team_name,
    t.tier_level,
    count(DISTINCT tm.id) AS member_count,
    sum(tm.current_ticket_count) AS total_tickets,
    sum(tm.max_open_tickets) AS total_capacity,
    round((((sum(tm.current_ticket_count))::numeric / (NULLIF(sum(tm.max_open_tickets), 0))::numeric) * (100)::numeric), 1) AS utilization_percentage,
    count(DISTINCT tm.id) FILTER (WHERE (tm.is_available = true)) AS available_agents
   FROM (public.teams t
     LEFT JOIN public.team_members tm ON ((t.id = tm.team_id)))
  WHERE (t.is_active = true)
  GROUP BY t.id;


--
-- Name: contacts contacts_reports_to_check; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER contacts_reports_to_check BEFORE INSERT OR UPDATE OF reports_to_id ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.contacts_reports_to_check();


--
-- Name: departments department_path_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER department_path_trigger BEFORE INSERT OR UPDATE OF parent_id, name ON public.departments FOR EACH ROW EXECUTE FUNCTION public.update_department_path();


--
-- Name: kb_articles kb_articles_assessment_hash_trg; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER kb_articles_assessment_hash_trg BEFORE INSERT OR UPDATE OF assessment ON public.kb_articles FOR EACH ROW EXECUTE FUNCTION public.kb_articles_compute_assessment_hash();


--
-- Name: tickets ticket_status_change_trigger; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER ticket_status_change_trigger BEFORE UPDATE OF status_id ON public.tickets FOR EACH ROW WHEN ((old.status_id IS DISTINCT FROM new.status_id)) EXECUTE FUNCTION public.handle_ticket_status_change();


--
-- Name: ai_prompt_versions trg_ai_prompt_versions_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_ai_prompt_versions_immutable BEFORE DELETE OR UPDATE ON public.ai_prompt_versions FOR EACH ROW EXECUTE FUNCTION public.ai_prompt_versions_immutable();


--
-- Name: ai_prompt_versions trg_ai_prompt_versions_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_ai_prompt_versions_no_truncate BEFORE TRUNCATE ON public.ai_prompt_versions FOR EACH STATEMENT EXECUTE FUNCTION public.ai_prompt_versions_immutable();


--
-- Name: api_keys trg_api_keys_flat_cascade; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_api_keys_flat_cascade BEFORE INSERT OR UPDATE OF parent_key_id ON public.api_keys FOR EACH ROW EXECUTE FUNCTION public.enforce_flat_cascade();


--
-- Name: audit_log trg_audit_log_chain; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_audit_log_chain BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_chain_before_insert();


--
-- Name: audit_log trg_audit_log_no_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_audit_log_no_delete BEFORE DELETE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_reject_mutation();


--
-- Name: audit_log trg_audit_log_no_truncate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_audit_log_no_truncate BEFORE TRUNCATE ON public.audit_log FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_reject_truncate();


--
-- Name: audit_log trg_audit_log_no_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_audit_log_no_update BEFORE UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.audit_log_reject_mutation();


--
-- Name: tickets trg_compute_scheduling_active_from; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_compute_scheduling_active_from BEFORE INSERT OR UPDATE OF action_date_type, scheduled_for, lead_time_days ON public.tickets FOR EACH ROW EXECUTE FUNCTION public.compute_scheduling_active_from();


--
-- Name: item_links trg_item_links_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_audit AFTER INSERT OR DELETE ON public.item_links FOR EACH ROW EXECUTE FUNCTION public.item_links_audit();


--
-- Name: applications trg_item_links_forget_applications; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_applications AFTER DELETE ON public.applications FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('application');


--
-- Name: assets trg_item_links_forget_assets; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_assets AFTER DELETE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('asset');


--
-- Name: catalog_items trg_item_links_forget_catalog_items; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_catalog_items AFTER DELETE ON public.catalog_items FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('catalog_item');


--
-- Name: certificates trg_item_links_forget_certificates; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_certificates AFTER DELETE ON public.certificates FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('certificate');


--
-- Name: companies trg_item_links_forget_companies; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_companies AFTER DELETE ON public.companies FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('company');


--
-- Name: contacts trg_item_links_forget_contacts; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_contacts AFTER DELETE ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('contact');


--
-- Name: credentials trg_item_links_forget_credentials; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_credentials AFTER DELETE ON public.credentials FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('credential');


--
-- Name: documents trg_item_links_forget_documents; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_documents AFTER DELETE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('document');


--
-- Name: domains trg_item_links_forget_domains; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_domains AFTER DELETE ON public.domains FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('domain');


--
-- Name: kb_articles trg_item_links_forget_kb_articles; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_kb_articles AFTER DELETE ON public.kb_articles FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('kb_article');


--
-- Name: locations trg_item_links_forget_locations; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_locations AFTER DELETE ON public.locations FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('location');


--
-- Name: networks trg_item_links_forget_networks; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_networks AFTER DELETE ON public.networks FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('network');


--
-- Name: projects trg_item_links_forget_projects; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_projects AFTER DELETE ON public.projects FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('project');


--
-- Name: recurring_tickets trg_item_links_forget_recurring_tickets; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_recurring_tickets AFTER DELETE ON public.recurring_tickets FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('recurring_ticket');


--
-- Name: service_licenses trg_item_links_forget_service_licenses; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_service_licenses AFTER DELETE ON public.service_licenses FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('license');


--
-- Name: services trg_item_links_forget_services; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_services AFTER DELETE ON public.services FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('service');


--
-- Name: tickets trg_item_links_forget_tickets; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_forget_tickets AFTER DELETE ON public.tickets FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('ticket');


--
-- Name: item_links trg_item_links_validate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_item_links_validate BEFORE INSERT OR UPDATE ON public.item_links FOR EACH ROW EXECUTE FUNCTION public.item_links_validate();


--
-- Name: kb_categories trg_kb_category_tree_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_kb_category_tree_guard BEFORE INSERT OR UPDATE OF parent_id, organization_id ON public.kb_categories FOR EACH ROW EXECUTE FUNCTION public.kb_category_tree_guard();


--
-- Name: service_licenses trg_service_licenses_seat_rules; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_service_licenses_seat_rules BEFORE INSERT OR UPDATE ON public.service_licenses FOR EACH ROW EXECUTE FUNCTION public.service_licenses_seat_rules();


--
-- Name: service_requests trg_service_requests_requester_erasure; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_service_requests_requester_erasure BEFORE UPDATE ON public.service_requests FOR EACH ROW EXECUTE FUNCTION public.stamp_contact_link_erasure('requester_id', 'requester_erased_at');


--
-- Name: ticket_statuses trg_ticket_status_derive_state; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_ticket_status_derive_state BEFORE INSERT OR UPDATE ON public.ticket_statuses FOR EACH ROW EXECUTE FUNCTION public.ticket_status_derive_state();


--
-- Name: projects trigger_generate_project_number; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_generate_project_number BEFORE INSERT ON public.projects FOR EACH ROW EXECUTE FUNCTION public.generate_project_number();


--
-- Name: account account_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id);


--
-- Name: ai_chat_data_access_log ai_chat_data_access_log_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_data_access_log
    ADD CONSTRAINT ai_chat_data_access_log_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE;


--
-- Name: ai_chat_messages ai_chat_messages_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_messages
    ADD CONSTRAINT ai_chat_messages_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE;


--
-- Name: ai_chat_sessions ai_chat_sessions_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: ai_chat_sessions ai_chat_sessions_created_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_created_ticket_id_fkey FOREIGN KEY (created_ticket_id) REFERENCES public.tickets(id);


--
-- Name: ai_chat_sessions ai_chat_sessions_escalated_to_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_escalated_to_user_id_fkey FOREIGN KEY (escalated_to_user_id) REFERENCES public.users(id);


--
-- Name: ai_chat_sessions ai_chat_sessions_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_chat_sessions ai_chat_sessions_provider_access_grant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_provider_access_grant_id_fkey FOREIGN KEY (provider_access_grant_id) REFERENCES public.provider_access_grants(id) ON DELETE SET NULL;


--
-- Name: ai_chat_sessions ai_chat_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_chat_sessions
    ADD CONSTRAINT ai_chat_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ai_data_access_policies ai_data_access_policies_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_data_access_policies
    ADD CONSTRAINT ai_data_access_policies_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_models ai_models_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_models
    ADD CONSTRAINT ai_models_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.ai_providers(id) ON DELETE CASCADE;


--
-- Name: ai_prompt_versions ai_prompt_versions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_prompt_versions
    ADD CONSTRAINT ai_prompt_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: ai_prompt_versions ai_prompt_versions_restored_from_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_prompt_versions
    ADD CONSTRAINT ai_prompt_versions_restored_from_fkey FOREIGN KEY (restored_from) REFERENCES public.ai_prompt_versions(id) ON DELETE RESTRICT;


--
-- Name: ai_providers ai_providers_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_providers
    ADD CONSTRAINT ai_providers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_settings ai_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_settings
    ADD CONSTRAINT ai_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ai_triage_results ai_triage_results_feedback_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_triage_results
    ADD CONSTRAINT ai_triage_results_feedback_by_fkey FOREIGN KEY (feedback_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ai_triage_results ai_triage_results_suggested_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_triage_results
    ADD CONSTRAINT ai_triage_results_suggested_team_id_fkey FOREIGN KEY (suggested_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;


--
-- Name: ai_triage_results ai_triage_results_suggested_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_triage_results
    ADD CONSTRAINT ai_triage_results_suggested_user_id_fkey FOREIGN KEY (suggested_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ai_triage_results ai_triage_results_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_triage_results
    ADD CONSTRAINT ai_triage_results_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: api_keys api_keys_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: api_keys api_keys_key_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_key_owner_user_id_fkey FOREIGN KEY (key_owner_user_id) REFERENCES public.users(id);


--
-- Name: api_keys api_keys_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: api_keys api_keys_parent_key_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_keys
    ADD CONSTRAINT api_keys_parent_key_id_fkey FOREIGN KEY (parent_key_id) REFERENCES public.api_keys(id) ON DELETE SET NULL;


--
-- Name: applications applications_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applications
    ADD CONSTRAINT applications_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: applications applications_service_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applications
    ADD CONSTRAINT applications_service_id_fkey FOREIGN KEY (service_id, organization_id) REFERENCES public.services(id, organization_id) ON DELETE RESTRICT;


--
-- Name: approval_workflow_steps approval_workflow_steps_workflow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.approval_workflow_steps
    ADD CONSTRAINT approval_workflow_steps_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES public.approval_workflows(id) ON DELETE CASCADE;


--
-- Name: approval_workflows approval_workflows_escalation_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.approval_workflows
    ADD CONSTRAINT approval_workflows_escalation_to_fkey FOREIGN KEY (escalation_to) REFERENCES public.users(id);


--
-- Name: approval_workflows approval_workflows_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.approval_workflows
    ADD CONSTRAINT approval_workflows_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: asset_models asset_models_asset_subtype_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_models
    ADD CONSTRAINT asset_models_asset_subtype_id_fkey FOREIGN KEY (asset_subtype_id) REFERENCES public.asset_subtypes(id) ON DELETE CASCADE;


--
-- Name: asset_models asset_models_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_models
    ADD CONSTRAINT asset_models_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: asset_models asset_models_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_models
    ADD CONSTRAINT asset_models_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: asset_subtypes asset_subtypes_asset_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_subtypes
    ADD CONSTRAINT asset_subtypes_asset_type_id_fkey FOREIGN KEY (asset_type_id) REFERENCES public.asset_types(id) ON DELETE CASCADE;


--
-- Name: asset_subtypes asset_subtypes_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_subtypes
    ADD CONSTRAINT asset_subtypes_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: asset_types asset_types_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_types
    ADD CONSTRAINT asset_types_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: assets assets_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: assets assets_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: assets assets_deleted_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_deleted_by_user_id_fkey FOREIGN KEY (deleted_by_user_id) REFERENCES public.users(id);


--
-- Name: assets assets_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE SET NULL;


--
-- Name: assets assets_model_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_model_id_fkey FOREIGN KEY (model_id) REFERENCES public.asset_models(id) ON DELETE SET NULL;


--
-- Name: assets assets_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: assets assets_os_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_os_id_fkey FOREIGN KEY (os_id) REFERENCES public.operating_systems(id) ON DELETE SET NULL;


--
-- Name: assets assets_owned_by_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_owned_by_company_id_fkey FOREIGN KEY (owned_by_company_id) REFERENCES public.companies(id) ON DELETE RESTRICT;


--
-- Name: assets assets_restored_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_restored_by_user_id_fkey FOREIGN KEY (restored_by_user_id) REFERENCES public.users(id);


--
-- Name: assets assets_subtype_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_subtype_id_fkey FOREIGN KEY (subtype_id) REFERENCES public.asset_subtypes(id) ON DELETE SET NULL;


--
-- Name: assets assets_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_type_id_fkey FOREIGN KEY (type_id) REFERENCES public.asset_types(id);


--
-- Name: audit_log audit_log_revoked_by_cascade_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_revoked_by_cascade_id_fkey FOREIGN KEY (revoked_by_cascade_id) REFERENCES public.audit_log(id);


--
-- Name: backlog_comments backlog_comments_backlog_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backlog_comments
    ADD CONSTRAINT backlog_comments_backlog_item_id_fkey FOREIGN KEY (backlog_item_id) REFERENCES public.team_backlog_items(id) ON DELETE CASCADE;


--
-- Name: backlog_comments backlog_comments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backlog_comments
    ADD CONSTRAINT backlog_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: cascade_revocation_queue cascade_revocation_queue_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cascade_revocation_queue
    ADD CONSTRAINT cascade_revocation_queue_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.users(id);


--
-- Name: cascade_revocation_queue cascade_revocation_queue_cascade_audit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cascade_revocation_queue
    ADD CONSTRAINT cascade_revocation_queue_cascade_audit_id_fkey FOREIGN KEY (cascade_audit_id) REFERENCES public.audit_log(id);


--
-- Name: cascade_revocation_queue cascade_revocation_queue_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cascade_revocation_queue
    ADD CONSTRAINT cascade_revocation_queue_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: cascade_revocation_queue cascade_revocation_queue_pairing_key_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cascade_revocation_queue
    ADD CONSTRAINT cascade_revocation_queue_pairing_key_id_fkey FOREIGN KEY (pairing_key_id) REFERENCES public.api_keys(id);


--
-- Name: catalog_categories catalog_categories_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_categories
    ADD CONSTRAINT catalog_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: catalog_categories catalog_categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_categories
    ADD CONSTRAINT catalog_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.catalog_categories(id) ON DELETE CASCADE;


--
-- Name: catalog_items catalog_items_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_items
    ADD CONSTRAINT catalog_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.catalog_categories(id);


--
-- Name: catalog_items catalog_items_fulfillment_team_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_items
    ADD CONSTRAINT catalog_items_fulfillment_team_fkey FOREIGN KEY (fulfillment_team) REFERENCES public.user_roles(id);


--
-- Name: catalog_items catalog_items_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.catalog_items
    ADD CONSTRAINT catalog_items_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: certificates certificates_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.certificates
    ADD CONSTRAINT certificates_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: certificates certificates_domain_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.certificates
    ADD CONSTRAINT certificates_domain_id_fkey FOREIGN KEY (domain_id) REFERENCES public.domains(id) ON DELETE SET NULL;


--
-- Name: certificates certificates_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.certificates
    ADD CONSTRAINT certificates_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: chat_ticket_conversions chat_ticket_conversions_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_ticket_conversions
    ADD CONSTRAINT chat_ticket_conversions_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.ai_chat_sessions(id) ON DELETE CASCADE;


--
-- Name: chat_ticket_conversions chat_ticket_conversions_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_ticket_conversions
    ADD CONSTRAINT chat_ticket_conversions_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: checklist_template_items checklist_template_items_default_assignee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_template_items
    ADD CONSTRAINT checklist_template_items_default_assignee_id_fkey FOREIGN KEY (default_assignee_id) REFERENCES public.users(id);


--
-- Name: checklist_template_items checklist_template_items_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_template_items
    ADD CONSTRAINT checklist_template_items_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: checklist_template_items checklist_template_items_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_template_items
    ADD CONSTRAINT checklist_template_items_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.checklist_templates(id) ON DELETE CASCADE;


--
-- Name: checklist_templates checklist_templates_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.ticket_categories(id);


--
-- Name: checklist_templates checklist_templates_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: checklist_templates checklist_templates_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_templates
    ADD CONSTRAINT checklist_templates_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: companies clients_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.companies
    ADD CONSTRAINT clients_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_deleted_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_deleted_by_user_id_fkey FOREIGN KEY (deleted_by_user_id) REFERENCES public.users(id);


--
-- Name: contacts contacts_department_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_department_id_fkey FOREIGN KEY (department_id) REFERENCES public.departments(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_employment_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_employment_type_id_fkey FOREIGN KEY (employment_type_id) REFERENCES public.employment_types(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_job_title_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_job_title_id_fkey FOREIGN KEY (job_title_id) REFERENCES public.job_titles(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_reports_to_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_reports_to_id_fkey FOREIGN KEY (reports_to_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: contacts contacts_restored_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_restored_by_user_id_fkey FOREIGN KEY (restored_by_user_id) REFERENCES public.users(id);


--
-- Name: credential_access_log credential_access_log_credential_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_access_log
    ADD CONSTRAINT credential_access_log_credential_id_fkey FOREIGN KEY (credential_id) REFERENCES public.credentials(id) ON DELETE CASCADE;


--
-- Name: credential_access_log credential_access_log_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_access_log
    ADD CONSTRAINT credential_access_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: credential_categories credential_categories_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_categories
    ADD CONSTRAINT credential_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: credential_reveal_log credential_reveal_log_credential_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_reveal_log
    ADD CONSTRAINT credential_reveal_log_credential_id_fkey FOREIGN KEY (credential_id) REFERENCES public.credentials(id) ON DELETE CASCADE;


--
-- Name: credential_reveal_log credential_reveal_log_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_reveal_log
    ADD CONSTRAINT credential_reveal_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: credential_reveal_log credential_reveal_log_revealed_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_reveal_log
    ADD CONSTRAINT credential_reveal_log_revealed_by_user_id_fkey FOREIGN KEY (revealed_by_user_id) REFERENCES public.users(id);


--
-- Name: credentials credentials_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE RESTRICT;


--
-- Name: credentials credentials_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: credentials credentials_deleted_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_deleted_by_user_id_fkey FOREIGN KEY (deleted_by_user_id) REFERENCES public.users(id);


--
-- Name: credentials credentials_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: credentials credentials_restored_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_restored_by_user_id_fkey FOREIGN KEY (restored_by_user_id) REFERENCES public.users(id);


--
-- Name: credentials credentials_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credentials
    ADD CONSTRAINT credentials_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: data_retention_policies data_retention_policies_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.data_retention_policies
    ADD CONSTRAINT data_retention_policies_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: delegation_rules delegation_rules_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_rules
    ADD CONSTRAINT delegation_rules_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: delegation_rules delegation_rules_target_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_rules
    ADD CONSTRAINT delegation_rules_target_group_id_fkey FOREIGN KEY (target_group_id) REFERENCES public.dynamic_groups(id) ON DELETE SET NULL;


--
-- Name: delegation_transfers delegation_transfers_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_transfers
    ADD CONSTRAINT delegation_transfers_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: delegation_transfers delegation_transfers_delegate_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_transfers
    ADD CONSTRAINT delegation_transfers_delegate_id_fkey FOREIGN KEY (delegate_id) REFERENCES public.users(id);


--
-- Name: delegation_transfers delegation_transfers_delegator_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_transfers
    ADD CONSTRAINT delegation_transfers_delegator_id_fkey FOREIGN KEY (delegator_id) REFERENCES public.users(id);


--
-- Name: delegation_transfers delegation_transfers_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delegation_transfers
    ADD CONSTRAINT delegation_transfers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: departments departments_head_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_head_contact_id_fkey FOREIGN KEY (head_contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: departments departments_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: departments departments_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.departments
    ADD CONSTRAINT departments_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.departments(id) ON DELETE SET NULL;


--
-- Name: dns_records dns_records_domain_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dns_records
    ADD CONSTRAINT dns_records_domain_id_fkey FOREIGN KEY (domain_id) REFERENCES public.domains(id) ON DELETE CASCADE;


--
-- Name: document_attachments document_attachments_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_attachments
    ADD CONSTRAINT document_attachments_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: document_attachments document_attachments_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_attachments
    ADD CONSTRAINT document_attachments_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: document_attachments document_attachments_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_attachments
    ADD CONSTRAINT document_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: document_templates document_templates_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_templates
    ADD CONSTRAINT document_templates_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: document_templates document_templates_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_templates
    ADD CONSTRAINT document_templates_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: document_versions document_versions_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: document_versions document_versions_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_versions
    ADD CONSTRAINT document_versions_document_id_fkey FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: documents documents_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: documents documents_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: documents documents_deleted_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_deleted_by_user_id_fkey FOREIGN KEY (deleted_by_user_id) REFERENCES public.users(id);


--
-- Name: documents documents_folder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_folder_id_fkey FOREIGN KEY (folder_id) REFERENCES public.folders(id) ON DELETE SET NULL;


--
-- Name: documents documents_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: documents documents_restored_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_restored_by_user_id_fkey FOREIGN KEY (restored_by_user_id) REFERENCES public.users(id);


--
-- Name: documents documents_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: domains domains_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domains
    ADD CONSTRAINT domains_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: domains domains_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domains
    ADD CONSTRAINT domains_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: dynamic_group_members dynamic_group_members_asset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES public.assets(id) ON DELETE CASCADE;


--
-- Name: dynamic_group_members dynamic_group_members_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: dynamic_group_members dynamic_group_members_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.dynamic_groups(id) ON DELETE CASCADE;


--
-- Name: dynamic_group_members dynamic_group_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_members
    ADD CONSTRAINT dynamic_group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: dynamic_group_rules dynamic_group_rules_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_group_rules
    ADD CONSTRAINT dynamic_group_rules_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.dynamic_groups(id) ON DELETE CASCADE;


--
-- Name: dynamic_groups dynamic_groups_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_groups
    ADD CONSTRAINT dynamic_groups_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: dynamic_groups dynamic_groups_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dynamic_groups
    ADD CONSTRAINT dynamic_groups_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: email_attempts email_attempts_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_attempts
    ADD CONSTRAINT email_attempts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: email_queue email_queue_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_queue
    ADD CONSTRAINT email_queue_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: email_settings email_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_settings
    ADD CONSTRAINT email_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: employment_types employment_types_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employment_types
    ADD CONSTRAINT employment_types_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: inbound_email_log fk_inbound_email_log_reply; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log
    ADD CONSTRAINT fk_inbound_email_log_reply FOREIGN KEY (reply_id) REFERENCES public.ticket_replies(id) ON DELETE SET NULL;


--
-- Name: ticket_replies fk_ticket_replies_source_mailbox; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_replies
    ADD CONSTRAINT fk_ticket_replies_source_mailbox FOREIGN KEY (source_mailbox_id) REFERENCES public.inbound_mailboxes(id) ON DELETE SET NULL;


--
-- Name: tickets fk_tickets_asset; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT fk_tickets_asset FOREIGN KEY (asset_id) REFERENCES public.assets(id) ON DELETE SET NULL;


--
-- Name: tickets fk_tickets_contact; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT fk_tickets_contact FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: tickets fk_tickets_location; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT fk_tickets_location FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE SET NULL;


--
-- Name: tickets fk_tickets_source_mailbox; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT fk_tickets_source_mailbox FOREIGN KEY (source_mailbox_id) REFERENCES public.inbound_mailboxes(id) ON DELETE SET NULL;


--
-- Name: folder_permissions folder_permissions_folder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_permissions
    ADD CONSTRAINT folder_permissions_folder_id_fkey FOREIGN KEY (folder_id) REFERENCES public.folders(id) ON DELETE CASCADE;


--
-- Name: folder_permissions folder_permissions_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folder_permissions
    ADD CONSTRAINT folder_permissions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: folders folders_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: folders folders_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: folders folders_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.folders(id) ON DELETE CASCADE;


--
-- Name: inbound_email_log inbound_email_log_mailbox_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log
    ADD CONSTRAINT inbound_email_log_mailbox_id_fkey FOREIGN KEY (mailbox_id) REFERENCES public.inbound_mailboxes(id) ON DELETE CASCADE;


--
-- Name: inbound_email_log inbound_email_log_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log
    ADD CONSTRAINT inbound_email_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: inbound_email_log inbound_email_log_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_email_log
    ADD CONSTRAINT inbound_email_log_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id);


--
-- Name: inbound_mailboxes inbound_mailboxes_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_mailboxes
    ADD CONSTRAINT inbound_mailboxes_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: inbound_mailboxes inbound_mailboxes_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbound_mailboxes
    ADD CONSTRAINT inbound_mailboxes_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: item_links item_links_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_links
    ADD CONSTRAINT item_links_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;


--
-- Name: item_links item_links_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_links
    ADD CONSTRAINT item_links_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: item_links item_links_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_links
    ADD CONSTRAINT item_links_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: job_title_entitlements job_title_entitlements_approval_workflow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_title_entitlements
    ADD CONSTRAINT job_title_entitlements_approval_workflow_id_fkey FOREIGN KEY (approval_workflow_id) REFERENCES public.approval_workflows(id);


--
-- Name: job_title_entitlements job_title_entitlements_default_assignee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_title_entitlements
    ADD CONSTRAINT job_title_entitlements_default_assignee_id_fkey FOREIGN KEY (default_assignee_id) REFERENCES public.users(id);


--
-- Name: job_title_entitlements job_title_entitlements_job_title_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_title_entitlements
    ADD CONSTRAINT job_title_entitlements_job_title_id_fkey FOREIGN KEY (job_title_id) REFERENCES public.job_titles(id) ON DELETE CASCADE;


--
-- Name: job_title_entitlements job_title_entitlements_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_title_entitlements
    ADD CONSTRAINT job_title_entitlements_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: job_titles job_titles_cloned_from_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_titles
    ADD CONSTRAINT job_titles_cloned_from_id_fkey FOREIGN KEY (cloned_from_id) REFERENCES public.job_titles(id) ON DELETE SET NULL;


--
-- Name: job_titles job_titles_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_titles
    ADD CONSTRAINT job_titles_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: job_titles job_titles_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_titles
    ADD CONSTRAINT job_titles_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_article_chunks kb_article_chunks_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_chunks
    ADD CONSTRAINT kb_article_chunks_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.kb_articles(id) ON DELETE CASCADE;


--
-- Name: kb_article_feedback kb_article_feedback_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_feedback
    ADD CONSTRAINT kb_article_feedback_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.kb_articles(id) ON DELETE CASCADE;


--
-- Name: kb_article_feedback kb_article_feedback_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_feedback
    ADD CONSTRAINT kb_article_feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: kb_article_sources kb_article_sources_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_sources
    ADD CONSTRAINT kb_article_sources_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.kb_articles(id) ON DELETE CASCADE;


--
-- Name: kb_article_sources kb_article_sources_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_article_sources
    ADD CONSTRAINT kb_article_sources_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_categories kb_categories_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_categories
    ADD CONSTRAINT kb_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_categories kb_categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_categories
    ADD CONSTRAINT kb_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.kb_categories(id) ON DELETE RESTRICT;


--
-- Name: kb_contributors kb_contributors_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: kb_contributors kb_contributors_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_contributors kb_contributors_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_contributors
    ADD CONSTRAINT kb_contributors_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: kb_gaps kb_gaps_draft_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_gaps
    ADD CONSTRAINT kb_gaps_draft_article_id_fkey FOREIGN KEY (draft_article_id) REFERENCES public.kb_articles(id) ON DELETE SET NULL;


--
-- Name: kb_gaps kb_gaps_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_gaps
    ADD CONSTRAINT kb_gaps_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_gaps kb_gaps_resolved_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_gaps
    ADD CONSTRAINT kb_gaps_resolved_ticket_id_fkey FOREIGN KEY (resolved_ticket_id) REFERENCES public.tickets(id) ON DELETE SET NULL;


--
-- Name: kb_images kb_images_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_images
    ADD CONSTRAINT kb_images_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: kb_images kb_images_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_images
    ADD CONSTRAINT kb_images_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;


--
-- Name: kb_import_items kb_import_items_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_items
    ADD CONSTRAINT kb_import_items_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;


--
-- Name: kb_import_items kb_import_items_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_items
    ADD CONSTRAINT kb_import_items_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.kb_import_runs(id) ON DELETE RESTRICT;


--
-- Name: kb_import_runs kb_import_runs_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_runs
    ADD CONSTRAINT kb_import_runs_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE RESTRICT;


--
-- Name: kb_import_runs kb_import_runs_started_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_import_runs
    ADD CONSTRAINT kb_import_runs_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: kb_permissions kb_permissions_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: kb_permissions kb_permissions_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES public.users(id);


--
-- Name: kb_permissions kb_permissions_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: kb_permissions kb_permissions_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.user_roles(id) ON DELETE CASCADE;


--
-- Name: kb_permissions kb_permissions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kb_permissions
    ADD CONSTRAINT kb_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: locations locations_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: locations locations_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.locations
    ADD CONSTRAINT locations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: master_data_settings master_data_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_data_settings
    ADD CONSTRAINT master_data_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: master_data_settings master_data_settings_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_data_settings
    ADD CONSTRAINT master_data_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: networks networks_company_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;


--
-- Name: networks networks_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.locations(id) ON DELETE SET NULL;


--
-- Name: networks networks_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: onboarding_requests onboarding_requests_buddy_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_buddy_id_fkey FOREIGN KEY (buddy_id) REFERENCES public.users(id);


--
-- Name: onboarding_requests onboarding_requests_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: onboarding_requests onboarding_requests_initiated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_initiated_by_fkey FOREIGN KEY (initiated_by) REFERENCES public.users(id);


--
-- Name: onboarding_requests onboarding_requests_job_title_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_job_title_id_fkey FOREIGN KEY (job_title_id) REFERENCES public.job_titles(id) ON DELETE SET NULL;


--
-- Name: onboarding_requests onboarding_requests_manager_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_manager_id_fkey FOREIGN KEY (manager_id) REFERENCES public.users(id);


--
-- Name: onboarding_requests onboarding_requests_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: onboarding_requests onboarding_requests_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id);


--
-- Name: onboarding_requests onboarding_requests_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.onboarding_requests
    ADD CONSTRAINT onboarding_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: operating_systems operating_systems_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.operating_systems
    ADD CONSTRAINT operating_systems_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: organization_domains organization_domains_auto_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_domains
    ADD CONSTRAINT organization_domains_auto_role_id_fkey FOREIGN KEY (auto_role_id) REFERENCES public.user_roles(id);


--
-- Name: organization_domains organization_domains_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_domains
    ADD CONSTRAINT organization_domains_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: organization_feature_flags organization_feature_flags_beta_acknowledged_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_beta_acknowledged_by_fkey FOREIGN KEY (beta_acknowledged_by) REFERENCES public.users(id);


--
-- Name: organization_feature_flags organization_feature_flags_enabled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_enabled_by_fkey FOREIGN KEY (enabled_by) REFERENCES public.users(id);


--
-- Name: organization_feature_flags organization_feature_flags_feature_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_feature_key_fkey FOREIGN KEY (feature_key) REFERENCES public.feature_registry(feature_key) ON DELETE CASCADE;


--
-- Name: organization_feature_flags organization_feature_flags_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.organization_feature_flags
    ADD CONSTRAINT organization_feature_flags_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: passkey passkey_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.passkey
    ADD CONSTRAINT "passkey_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id);


--
-- Name: projects projects_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: projects projects_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: projects projects_manager_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_manager_id_fkey FOREIGN KEY (manager_id) REFERENCES public.users(id);


--
-- Name: projects projects_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: projects projects_parent_project_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.projects
    ADD CONSTRAINT projects_parent_project_id_fkey FOREIGN KEY (parent_project_id) REFERENCES public.projects(id);


--
-- Name: provider_access_grants provider_access_grants_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_access_grants
    ADD CONSTRAINT provider_access_grants_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id);


--
-- Name: provider_access_grants provider_access_grants_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_access_grants
    ADD CONSTRAINT provider_access_grants_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: provider_access_grants provider_access_grants_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_access_grants
    ADD CONSTRAINT provider_access_grants_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.service_providers(id) ON DELETE CASCADE;


--
-- Name: provider_access_grants provider_access_grants_revoked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_access_grants
    ADD CONSTRAINT provider_access_grants_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES public.users(id);


--
-- Name: provider_action_log provider_action_log_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_action_log
    ADD CONSTRAINT provider_action_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: provider_users provider_users_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_users
    ADD CONSTRAINT provider_users_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.service_providers(id) ON DELETE CASCADE;


--
-- Name: public_assets public_assets_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.public_assets
    ADD CONSTRAINT public_assets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: public_assets public_assets_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.public_assets
    ADD CONSTRAINT public_assets_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: recurring_tickets recurring_tickets_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recurring_tickets
    ADD CONSTRAINT recurring_tickets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: request_approvals request_approvals_approver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_approver_id_fkey FOREIGN KEY (approver_id) REFERENCES public.users(id);


--
-- Name: request_approvals request_approvals_decided_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: request_approvals request_approvals_delegated_from_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_delegated_from_fkey FOREIGN KEY (delegated_from) REFERENCES public.users(id);


--
-- Name: request_approvals request_approvals_request_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.service_requests(id) ON DELETE CASCADE;


--
-- Name: request_approvals request_approvals_workflow_step_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.request_approvals
    ADD CONSTRAINT request_approvals_workflow_step_id_fkey FOREIGN KEY (workflow_step_id) REFERENCES public.approval_workflow_steps(id);


--
-- Name: service_categories service_categories_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_categories
    ADD CONSTRAINT service_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: service_licenses service_licenses_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_licenses
    ADD CONSTRAINT service_licenses_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: service_licenses service_licenses_service_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_licenses
    ADD CONSTRAINT service_licenses_service_fkey FOREIGN KEY (service_id, organization_id) REFERENCES public.services(id, organization_id) ON DELETE RESTRICT;


--
-- Name: service_providers service_providers_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: service_providers service_providers_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_providers
    ADD CONSTRAINT service_providers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: service_requests service_requests_assignment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.user_assignments(id);


--
-- Name: service_requests service_requests_catalog_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_catalog_item_id_fkey FOREIGN KEY (catalog_item_id) REFERENCES public.catalog_items(id);


--
-- Name: service_requests service_requests_fulfilled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_fulfilled_by_fkey FOREIGN KEY (fulfilled_by) REFERENCES public.users(id);


--
-- Name: service_requests service_requests_license_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_license_id_fkey FOREIGN KEY (license_id) REFERENCES public.service_licenses(id) ON DELETE RESTRICT;


--
-- Name: service_requests service_requests_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: service_requests service_requests_requested_for_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_requested_for_id_fkey FOREIGN KEY (requested_for_id) REFERENCES public.users(id);


--
-- Name: service_requests service_requests_requester_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_requester_id_fkey FOREIGN KEY (requester_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: service_requests service_requests_seat_given_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_seat_given_by_fkey FOREIGN KEY (seat_given_by) REFERENCES public.users(id) ON DELETE RESTRICT;


--
-- Name: service_requests service_requests_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id);


--
-- Name: service_requests service_requests_workflow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES public.approval_workflows(id);


--
-- Name: services services_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: services services_vendor_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.services
    ADD CONSTRAINT services_vendor_id_fkey FOREIGN KEY (vendor_id) REFERENCES public.companies(id) ON DELETE RESTRICT;


--
-- Name: session session_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id);


--
-- Name: site_settings site_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.site_settings
    ADD CONSTRAINT site_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: support_conversations support_conversations_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.support_conversations
    ADD CONSTRAINT support_conversations_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: support_messages support_messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.support_messages
    ADD CONSTRAINT support_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.support_conversations(id) ON DELETE CASCADE;


--
-- Name: team_backlog_items team_backlog_items_aborted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_aborted_by_fkey FOREIGN KEY (aborted_by) REFERENCES public.users(id);


--
-- Name: team_backlog_items team_backlog_items_converted_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_converted_ticket_id_fkey FOREIGN KEY (converted_ticket_id) REFERENCES public.tickets(id);


--
-- Name: team_backlog_items team_backlog_items_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: team_backlog_items team_backlog_items_submitted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_submitted_by_fkey FOREIGN KEY (submitted_by) REFERENCES public.users(id);


--
-- Name: team_backlog_items team_backlog_items_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_backlog_items
    ADD CONSTRAINT team_backlog_items_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id);


--
-- Name: team_members team_members_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: team_members team_members_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE CASCADE;


--
-- Name: team_members team_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: teams teams_escalation_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_escalation_team_id_fkey FOREIGN KEY (escalation_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;


--
-- Name: teams teams_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: teams teams_parent_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.teams
    ADD CONSTRAINT teams_parent_team_id_fkey FOREIGN KEY (parent_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;


--
-- Name: telemetry_consent_log telemetry_consent_log_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_consent_log
    ADD CONSTRAINT telemetry_consent_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: telemetry_consent_log telemetry_consent_log_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_consent_log
    ADD CONSTRAINT telemetry_consent_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: telemetry_log telemetry_log_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_log
    ADD CONSTRAINT telemetry_log_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: telemetry_settings telemetry_settings_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_settings
    ADD CONSTRAINT telemetry_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: telemetry_settings telemetry_settings_updated_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telemetry_settings
    ADD CONSTRAINT telemetry_settings_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ticket_attachments ticket_attachments_reply_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attachments
    ADD CONSTRAINT ticket_attachments_reply_id_fkey FOREIGN KEY (reply_id) REFERENCES public.ticket_replies(id) ON DELETE CASCADE;


--
-- Name: ticket_attachments ticket_attachments_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attachments
    ADD CONSTRAINT ticket_attachments_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_attachments ticket_attachments_uploaded_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_attachments
    ADD CONSTRAINT ticket_attachments_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ticket_categories ticket_categories_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_categories
    ADD CONSTRAINT ticket_categories_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ticket_categories ticket_categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_categories
    ADD CONSTRAINT ticket_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.ticket_categories(id) ON DELETE CASCADE;


--
-- Name: ticket_field_changes ticket_field_changes_changed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_field_changes
    ADD CONSTRAINT ticket_field_changes_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES public.users(id);


--
-- Name: ticket_field_changes ticket_field_changes_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_field_changes
    ADD CONSTRAINT ticket_field_changes_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_history ticket_history_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_history
    ADD CONSTRAINT ticket_history_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_history ticket_history_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_history
    ADD CONSTRAINT ticket_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ticket_queue_scores ticket_queue_scores_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_queue_scores
    ADD CONSTRAINT ticket_queue_scores_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ticket_queue_scores ticket_queue_scores_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_queue_scores
    ADD CONSTRAINT ticket_queue_scores_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_relations ticket_relations_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: ticket_relations ticket_relations_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: ticket_relations ticket_relations_source_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_source_ticket_id_fkey FOREIGN KEY (source_ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_relations ticket_relations_target_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_relations
    ADD CONSTRAINT ticket_relations_target_ticket_id_fkey FOREIGN KEY (target_ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_replies ticket_replies_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_replies
    ADD CONSTRAINT ticket_replies_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_replies ticket_replies_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_replies
    ADD CONSTRAINT ticket_replies_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ticket_replies ticket_replies_via_pairing_key_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_replies
    ADD CONSTRAINT ticket_replies_via_pairing_key_id_fkey FOREIGN KEY (via_pairing_key_id) REFERENCES public.api_keys(id) ON DELETE RESTRICT;


--
-- Name: ticket_status_history ticket_status_history_changed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_history
    ADD CONSTRAINT ticket_status_history_changed_by_fkey FOREIGN KEY (changed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: ticket_status_history ticket_status_history_from_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_history
    ADD CONSTRAINT ticket_status_history_from_status_id_fkey FOREIGN KEY (from_status_id) REFERENCES public.ticket_statuses(id) ON DELETE SET NULL;


--
-- Name: ticket_status_history ticket_status_history_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_history
    ADD CONSTRAINT ticket_status_history_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_status_history ticket_status_history_to_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_history
    ADD CONSTRAINT ticket_status_history_to_status_id_fkey FOREIGN KEY (to_status_id) REFERENCES public.ticket_statuses(id) ON DELETE CASCADE;


--
-- Name: ticket_status_transitions ticket_status_transitions_from_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_transitions
    ADD CONSTRAINT ticket_status_transitions_from_status_id_fkey FOREIGN KEY (from_status_id) REFERENCES public.ticket_statuses(id) ON DELETE CASCADE;


--
-- Name: ticket_status_transitions ticket_status_transitions_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_transitions
    ADD CONSTRAINT ticket_status_transitions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ticket_status_transitions ticket_status_transitions_to_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_status_transitions
    ADD CONSTRAINT ticket_status_transitions_to_status_id_fkey FOREIGN KEY (to_status_id) REFERENCES public.ticket_statuses(id) ON DELETE CASCADE;


--
-- Name: ticket_statuses ticket_statuses_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_statuses
    ADD CONSTRAINT ticket_statuses_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: ticket_tasks ticket_tasks_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id);


--
-- Name: ticket_tasks ticket_tasks_completed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_completed_by_fkey FOREIGN KEY (completed_by) REFERENCES public.users(id);


--
-- Name: ticket_tasks ticket_tasks_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id);


--
-- Name: ticket_tasks ticket_tasks_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: ticket_tasks ticket_tasks_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.checklist_templates(id);


--
-- Name: ticket_tasks ticket_tasks_template_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_template_item_id_fkey FOREIGN KEY (template_item_id) REFERENCES public.checklist_template_items(id);


--
-- Name: ticket_tasks ticket_tasks_ticket_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_tasks
    ADD CONSTRAINT ticket_tasks_ticket_id_fkey FOREIGN KEY (ticket_id) REFERENCES public.tickets(id) ON DELETE CASCADE;


--
-- Name: ticket_types ticket_types_approval_workflow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_types
    ADD CONSTRAINT ticket_types_approval_workflow_id_fkey FOREIGN KEY (approval_workflow_id) REFERENCES public.approval_workflows(id);


--
-- Name: ticket_types ticket_types_default_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_types
    ADD CONSTRAINT ticket_types_default_category_id_fkey FOREIGN KEY (default_category_id) REFERENCES public.ticket_categories(id);


--
-- Name: ticket_types ticket_types_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ticket_types
    ADD CONSTRAINT ticket_types_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: tickets tickets_ai_triage_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_ai_triage_id_fkey FOREIGN KEY (ai_triage_id) REFERENCES public.ai_triage_results(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_approved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id);


--
-- Name: tickets tickets_assigned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.ticket_categories(id);


--
-- Name: tickets tickets_closed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_deleted_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_deleted_by_user_id_fkey FOREIGN KEY (deleted_by_user_id) REFERENCES public.users(id);


--
-- Name: tickets tickets_first_viewed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_first_viewed_by_fkey FOREIGN KEY (first_viewed_by) REFERENCES public.users(id);


--
-- Name: tickets tickets_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: tickets tickets_restored_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_restored_by_user_id_fkey FOREIGN KEY (restored_by_user_id) REFERENCES public.users(id);


--
-- Name: tickets tickets_status_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_status_id_fkey FOREIGN KEY (status_id) REFERENCES public.ticket_statuses(id);


--
-- Name: tickets tickets_team_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_team_id_fkey FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;


--
-- Name: tickets tickets_type_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tickets
    ADD CONSTRAINT tickets_type_id_fkey FOREIGN KEY (type_id) REFERENCES public.ticket_types(id);


--
-- Name: twoFactor twoFactor_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."twoFactor"
    ADD CONSTRAINT "twoFactor_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."user"(id);


--
-- Name: user_assignments user_assignments_assigned_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES public.users(id);


--
-- Name: user_assignments user_assignments_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: user_assignments user_assignments_returned_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_returned_to_fkey FOREIGN KEY (returned_to) REFERENCES public.users(id);


--
-- Name: user_assignments user_assignments_transferred_to_user_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_transferred_to_user_fkey FOREIGN KEY (transferred_to_user) REFERENCES public.users(id);


--
-- Name: user_assignments user_assignments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_assignments
    ADD CONSTRAINT user_assignments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_notes user_notes_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: user_notes user_notes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_notes
    ADD CONSTRAINT user_notes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: user_roles user_roles_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: user_tasks user_tasks_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_tasks
    ADD CONSTRAINT user_tasks_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);


--
-- Name: user_tasks user_tasks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_tasks
    ADD CONSTRAINT user_tasks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id);


--
-- Name: users users_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: users users_msp_pairing_key_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_msp_pairing_key_id_fkey FOREIGN KEY (msp_pairing_key_id) REFERENCES public.api_keys(id) ON DELETE SET NULL;


--
-- Name: users users_organization_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;


--
-- Name: users users_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.user_roles(id);


--
-- PostgreSQL database dump complete
--

\unrestrict S4eb08iWBHNeDkLJUjYEsFCekbzkX8oLgK7zKOIxDHTF3wg3cXXpPBcrxHLMVOq

--
-- Seed data: ticket status templates (carried over from the previous
-- init.sql; a schema-only dump does not include them).
--

INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('43051d9c-b691-4845-9dcb-9288e23f892f', 'New', '#3b82f6', 'inbox', 'Newly created ticket, not yet triaged', 'open', false, true, true, 10) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('06d79835-3f91-4df8-8ead-86b8eb98dbcc', 'Open', '#8b5cf6', 'folder-open', 'Ticket triaged and ready for work', 'open', false, false, true, 15) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('6bffe3c0-a724-4822-aa1a-99d1db74c379', 'In Progress', '#eab308', 'play', 'Actively being worked on', 'open', false, false, true, 20) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('114672fe-3ebe-4aec-9043-cdece312dd41', 'Escalated', '#ef4444', 'arrow-up', 'Escalated to higher tier support', 'open', false, false, false, 25) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('e87c9a1f-4039-4ca6-a614-3737ce2ac35d', 'Pending User', '#8b5cf6', 'user-clock', 'Waiting for customer response', 'pending', true, false, true, 30) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('8129cf13-7973-4e5a-8b7a-4b02f9864238', 'Pending Approval', '#f97316', 'shield-check', 'Waiting for approval before work can begin', 'pending', true, false, false, 35) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('a958c48e-4832-4eeb-94d4-cc26dea8d3ef', 'Pending Vendor', '#f97316', 'building', 'Waiting for third-party vendor', 'pending', true, false, true, 40) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('32d857a4-b23a-4a41-b594-fb4182c2b86d', 'Pending Internal', '#78716c', 'users', 'Waiting for internal team or approval', 'pending', true, false, false, 45) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('684d3cec-0868-47c7-9b43-cc5f862f3cc4', 'Scheduled', '#06b6d4', 'calendar', 'Work scheduled for a future date', 'pending', true, false, true, 50) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('a374bb61-fd84-4c77-ae5e-b0b993e90ca0', 'Blocked', '#dc2626', 'ban', 'Cannot proceed due to blocker', 'pending', true, false, false, 55) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('01a49098-0f72-4b88-9475-def71d69465c', 'On Order', '#d97706', 'package', 'Waiting for parts or equipment', 'pending', true, false, false, 60) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('26fe7583-a277-456e-858a-48067dea1f53', 'On Hold', '#6b7280', 'pause', 'Temporarily on hold', 'pending', true, false, false, 65) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('1c9cd5a1-a31c-46ef-b184-73d3e1b18cb7', 'Resolved', '#22c55e', 'check-circle', 'Issue resolved, awaiting confirmation', 'closed', false, false, true, 70) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('de52cd7e-371d-4434-84a6-d485c5812e44', 'Closed', '#64748b', 'check', 'Ticket complete', 'closed', false, false, true, 80) ON CONFLICT (name) DO NOTHING;
INSERT INTO public.ticket_status_templates (id, name, color, icon, description, base_status, sla_paused, is_default, is_system, sort_order) VALUES ('1e774140-6f45-462b-bdb4-e0ea84b23715', 'Cancelled', '#374151', 'x-circle', 'Ticket cancelled or aborted', 'closed', false, false, false, 90) ON CONFLICT (name) DO NOTHING;

--
-- audit_log ACL (migration 099, section 5): UPDATE / DELETE / TRUNCATE are
-- revoked from PUBLIC and from the table owner, whoever that is on this
-- install. The triggers are the other layer; neither is relied on alone.
--

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM PUBLIC;

DO $$
BEGIN
  EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.audit_log FROM %I',
                 pg_catalog.pg_get_userbyid((SELECT relowner FROM pg_catalog.pg_class
                                              WHERE oid = 'public.audit_log'::pg_catalog.regclass)));
END $$;


--
-- Migration ledger: mark every migration folded into this file as applied so
-- the entrypoint's loop skips them on a fresh install (see header note 3).
--

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO public.schema_migrations (version) VALUES
    ('088_mtp_pairing_mode'),
    ('090_email_settings'),
    ('091_api_keys_typed_scoped'),
    ('092_api_keys_mtp_unification'),
    ('093_cascade_revocation'),
    ('094_telemetry_consent'),
    ('095_kb_render_and_sources'),
    ('096_kb_categories_sort_order'),
    ('097_mtp_write_provenance'),
    ('098_kb_article_feedback'),
    ('099_audit_log_append_only'),
    ('100_contact_request_erasure'),
    ('101_kb_category_nesting'),
    ('102_audit_log_hash_utf8'),
    ('103_kb_import'),
    ('104_ticket_status_derived_columns'),
    ('105_kb_feedback_per_user'),
    ('106_ai_prompt_versions'),
    ('107_item_links'),
    ('108_item_links_asset_tickets'),
    ('109_people_roles_and_asset_ownership'),
    ('110_owner_approves_requests'),
    ('111_services_model'),
    ('112_request_seats'),
    ('113_license_seat_kinds'),
    ('114_two_factor_and_passkeys'),
    ('115_approval_chain'),
    ('116_drop_unused_tables'),
    ('117_kb_staff_from_role_permissions')
ON CONFLICT (version) DO NOTHING;
