-- 116_drop_unused_tables.sql
--
-- Remove the tables no application code uses, and what hangs off them.
--
-- Most of these came in with the early bulk schema loads and were never wired
-- to a screen or an API; the rest were replaced by newer tables (named in the
-- pull request that added this file). Nothing before v1.0.0 is carried over,
-- so nothing is copied anywhere first: the *_legacy_backup tables left by
-- migrations 091, 092, 107 and 111 go too.
--
-- A fresh install never runs this: init.sql is rebuilt from the result and
-- marks it applied. It is here for existing development databases, and it is
-- safe to run twice (every statement is IF EXISTS / OR REPLACE).
--
-- Order: views over the tables, then the functions the application calls,
-- rewritten without them, then foreign keys and columns in kept tables that
-- point at them, then the tables, then the functions that only served them.
-- The tables are dropped WITHOUT CASCADE, so anything that still depends on
-- one stops the migration instead of disappearing quietly.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Views over dropped tables or columns (none is read by the application).
-- ---------------------------------------------------------------------------
DROP VIEW IF EXISTS public.ai_triage_performance;  -- grouped by the workspaces column
DROP VIEW IF EXISTS public.accessory_model_performance;
DROP VIEW IF EXISTS public.accessory_spending_analytics;
DROP VIEW IF EXISTS public.asset_tier_inventory;
DROP VIEW IF EXISTS public.dns_alerts_by_domain;
DROP VIEW IF EXISTS public.maintenance_due_soon;
DROP VIEW IF EXISTS public.my_project_tasks;
DROP VIEW IF EXISTS public.overdue_project_tasks;
DROP VIEW IF EXISTS public.pending_category_requests;
DROP VIEW IF EXISTS public.pending_credential_acknowledgments;
DROP VIEW IF EXISTS public.provider_access_summary;
DROP VIEW IF EXISTS public.provider_contribution_summary;
DROP VIEW IF EXISTS public.recent_credential_reveals;
DROP VIEW IF EXISTS public.recent_provider_activity;
DROP VIEW IF EXISTS public.recent_provider_contributions;
DROP VIEW IF EXISTS public.user_accessory_return_rates;

-- ---------------------------------------------------------------------------
-- 2. Functions the application calls, rewritten without dropped tables.
--
--    search_kb_articles_for_user / kb_article_owes: no contact group audience
--      (nothing ever created a contact group, so that rule never matched).
--    evaluate_dynamic_group: "is under" a location reads `locations`, which
--      is flat, so it means "at" that location (it read office_locations).
--    contact_deletion_impact: no access or offboarding requests; group
--      memberships are dynamic group memberships; asset assignments are read
--      from item_links (the asset_contacts table it read was removed by
--      migration 107, so the delete dialog's impact check failed).
--    enable_feature / disable_feature: no feature_usage_log row.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_kb_articles_for_user(p_organization_id uuid, p_query text, p_user_id uuid DEFAULT NULL::uuid, p_contact_id uuid DEFAULT NULL::uuid, p_category_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 10)
 RETURNS TABLE(id uuid, title character varying, summary text, slug character varying, category_id uuid, category_name character varying, category_slug character varying, visibility character varying, relevance_score real, view_count integer, helpful_ratio numeric, requires_acknowledgment boolean, is_acknowledged boolean, updated_at timestamp with time zone)
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_user_role VARCHAR(50);
    v_user_role_id UUID;
    v_contact_company_id UUID;
    v_contact_location_id UUID;
    v_contact_department_id UUID;
    v_contact_job_title_id UUID;
    v_contact_employment_type_id UUID;
BEGIN
    -- Get user attributes for filtering (join user_roles to get role name)
    IF p_user_id IS NOT NULL THEN
        SELECT ur.name, u.role_id
        INTO v_user_role, v_user_role_id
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
          OR (a.visibility = 'internal' AND p_user_id IS NOT NULL AND v_user_role IN ('System Admin', 'Helpdesk Admin', 'Technician', 'Manager', 'admin', 'technician', 'manager'))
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
$function$;

CREATE OR REPLACE FUNCTION public.kb_article_owes(p_article_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.evaluate_dynamic_group(p_group_id uuid)
 RETURNS TABLE(added integer, removed integer, unchanged integer)
 LANGUAGE plpgsql
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.contact_deletion_impact(p_contact_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.enable_feature(p_organization_id uuid, p_feature_key character varying, p_user_id uuid, p_acknowledge_beta boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.disable_feature(p_organization_id uuid, p_feature_key character varying, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
$function$;

-- ---------------------------------------------------------------------------
-- 3. Kept tables that pointed at dropped ones.
-- ---------------------------------------------------------------------------

-- Delegation rules aimed at a group pointed at user_groups, which nothing
-- fills; the groups Aegis has are dynamic_groups.
ALTER TABLE public.delegation_rules DROP CONSTRAINT IF EXISTS delegation_rules_target_group_id_fkey;
ALTER TABLE public.delegation_rules
  ADD CONSTRAINT delegation_rules_target_group_id_fkey
  FOREIGN KEY (target_group_id) REFERENCES public.dynamic_groups(id) ON DELETE SET NULL;

-- Columns that only held a reference to a dropped table; nothing reads them.
ALTER TABLE public.ai_chat_sessions DROP COLUMN IF EXISTS preset_id;
ALTER TABLE public.ai_triage_results DROP COLUMN IF EXISTS workspace_id;
ALTER TABLE public.assets DROP COLUMN IF EXISTS request_tier_id;
ALTER TABLE public.credential_reveal_log DROP COLUMN IF EXISTS access_request_id;
ALTER TABLE public.email_queue DROP COLUMN IF EXISTS template_id;
ALTER TABLE public.projects DROP COLUMN IF EXISTS template_id;
ALTER TABLE public.recurring_tickets DROP COLUMN IF EXISTS template_id;
-- team_workload showed teams.workspace_id; it is rebuilt without it below.
DROP VIEW IF EXISTS public.team_workload;
ALTER TABLE public.teams DROP COLUMN IF EXISTS workspace_id;
CREATE VIEW public.team_workload AS
 SELECT t.id AS team_id,
    t.name AS team_name,
    t.tier_level,
    count(DISTINCT tm.id) AS member_count,
    sum(tm.current_ticket_count) AS total_tickets,
    sum(tm.max_open_tickets) AS total_capacity,
    round(sum(tm.current_ticket_count)::numeric / NULLIF(sum(tm.max_open_tickets), 0)::numeric * 100::numeric, 1) AS utilization_percentage,
    count(DISTINCT tm.id) FILTER (WHERE tm.is_available = true) AS available_agents
   FROM public.teams t
     LEFT JOIN public.team_members tm ON t.id = tm.team_id
  WHERE t.is_active = true
  GROUP BY t.id;
ALTER TABLE public.tickets DROP COLUMN IF EXISTS workspace_id;
ALTER TABLE public.tickets DROP COLUMN IF EXISTS subcategory_id;
ALTER TABLE public.tickets DROP COLUMN IF EXISTS ai_category_match_id;

-- The contact group audience on KB articles (see 2).
ALTER TABLE public.kb_articles DROP COLUMN IF EXISTS visible_to_contact_groups;
ALTER TABLE public.kb_articles DROP COLUMN IF EXISTS required_for_contact_groups;

-- Provider attribution columns stay (contact restore clears one of them); only
-- their foreign keys to provider_api_keys go with that table.
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_created_by_provider_id_fkey;
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_deleted_by_provider_id_fkey;
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_last_modified_by_provider_id_fkey;
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_created_by_provider_id_fkey;
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_deleted_by_provider_id_fkey;
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_last_modified_by_provider_id_fkey;
ALTER TABLE public.credentials DROP CONSTRAINT IF EXISTS credentials_created_by_provider_id_fkey;
ALTER TABLE public.credentials DROP CONSTRAINT IF EXISTS credentials_deleted_by_provider_id_fkey;
ALTER TABLE public.credentials DROP CONSTRAINT IF EXISTS credentials_last_modified_by_provider_id_fkey;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_created_by_provider_id_fkey;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_deleted_by_provider_id_fkey;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_last_modified_by_provider_id_fkey;
ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_created_by_provider_id_fkey;
ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_deleted_by_provider_id_fkey;
ALTER TABLE public.tickets DROP CONSTRAINT IF EXISTS tickets_last_modified_by_provider_id_fkey;
ALTER TABLE public.credential_reveal_log DROP CONSTRAINT IF EXISTS credential_reveal_log_revealed_by_api_key_id_fkey;
ALTER TABLE public.provider_action_log DROP CONSTRAINT IF EXISTS provider_action_log_api_key_id_fkey;

-- ---------------------------------------------------------------------------
-- 4. The tables. One statement, so references among them need no ordering.
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS
  public.access_profiles,
  public.access_request_comments,
  public.access_requests,
  public.accessories,
  public.accessory_disposals,
  public.accessory_inventory_transactions,
  public.accessory_models,
  public.accessory_purchase_order_items,
  public.accessory_purchase_orders,
  public.ai_action_executions,
  public.ai_actions,
  public.ai_category_matches,
  public.ai_presets,
  public.ai_triage_config,
  public.alert_correlation_rules,
  public.alert_integrations,
  public.alert_notification_rules,
  public.alert_suppression_rules,
  public.alerts,
  public.api_keys_legacy_permissions_backup,
  public.api_scopes,
  public.approval_steps,
  public.asset_files,
  public.asset_history,
  public.asset_import_items,
  public.asset_import_jobs,
  public.asset_interfaces,
  public.asset_naming_templates,
  public.asset_request_tiers,
  public.asset_requests,
  public.asset_retrieval_assignments,
  public.asset_status_requestability,
  public.asset_tags,
  public.badge_retrieval_assignments,
  public.break_glass_incidents,
  public.catalog_bundles,
  public.category_requests,
  public.certificate_alerts,
  public.certificate_history,
  public.chat_handoffs,
  public.chat_quick_replies,
  public.company_tag_assignments,
  public.company_tags,
  public.contact_files,
  public.contact_group_members,
  public.contact_groups,
  public.contact_tags,
  public.contextual_help,
  public.contracts,
  public.credential_access,
  public.credential_access_checkins,
  public.credential_access_requests,
  public.credential_contributions,
  public.credential_sharing_policies,
  public.credential_tags,
  public.dashboard_configs,
  public.dashboard_widgets,
  public.dns_change_alerts,
  public.dns_change_windows,
  public.dns_monitoring_schedules,
  public.dns_monitoring_snapshots,
  public.document_shares,
  public.domain_history,
  public.email_delivery_logs,
  public.email_events,
  public.email_preferences,
  public.email_templates,
  public.feature_usage_log,
  public.files,
  public.group_permissions,
  public.incident_timeline,
  public.incidents,
  public.interface_links,
  public.maintenance_history,
  public.maintenance_schedules,
  public.manager_relationships,
  public.master_data_requests,
  public.mcp_tools,
  public.mtp_pairings_legacy_backup,
  public.notification_preferences,
  public.notification_templates,
  public.offboarding_requests,
  public.offboarding_task_items,
  public.offboarding_tasks,
  public.offboarding_templates,
  public.office_locations,
  public.onboarding_tasks,
  public.onboarding_wizard,
  public.organization_features,
  public.permission_definitions,
  public.permission_sets,
  public.permissions,
  public.project_activity,
  public.project_milestones,
  public.project_tasks,
  public.project_templates,
  public.project_tickets,
  public.provider_api_keys,
  public.provider_contract_acknowledgments,
  public.provider_contracts,
  public.provider_contributions,
  public.provider_sessions,
  public.recurring_ticket_instances,
  public.request_activity,
  public.request_subcategories,
  public.role_permissions,
  public.role_templates,
  public.roles,
  public.routing_rules,
  public.smtp_settings,
  public.tags,
  public.task_checklist_items,
  public.task_comments,
  public.task_time_entries,
  public.ticket_approvals,
  public.ticket_closure_rules,
  public.ticket_tags,
  public.ticket_templates,
  public.ticket_time_entries,
  public.ticket_watchers,
  public.user_assignment_history,
  public.user_group_memberships,
  public.user_groups,
  public.user_help_dismissals,
  public.user_sessions,
  public.workspace_members,
  public.workspaces
;

-- 5. Safety copies left by migrations 091, 092, 107 and 111, whatever their name.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables
            WHERE schemaname = 'public' AND tablename LIKE '%\_legacy\_backup' ESCAPE '\'
  LOOP
    EXECUTE format('DROP TABLE public.%I', r.tablename);
    RAISE NOTICE '116: dropped %', r.tablename;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Functions that only served dropped tables, called by nothing in the
--    application, no trigger on a kept table and no kept function. After
--    the tables, because some are the trigger functions of those tables.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.acknowledge_dns_alert(p_alert_id uuid, p_user_id uuid, p_is_expected boolean, p_notes text);
DROP FUNCTION IF EXISTS public.add_contribution_columns(p_table_name text);
DROP FUNCTION IF EXISTS public.approve_category_request(p_request_id uuid, p_reviewed_by uuid, p_final_name character varying, p_notes text);
DROP FUNCTION IF EXISTS public.can_delegate_action(actor_uuid uuid, target_uuid uuid, action_name character varying, org_uuid uuid);
DROP FUNCTION IF EXISTS public.can_request_tier(p_contact_id uuid, p_tier_id uuid);
DROP FUNCTION IF EXISTS public.check_certificate_expiry();
DROP FUNCTION IF EXISTS public.complete_maintenance(p_schedule_id uuid, p_performed_by uuid, p_work_performed text, p_ticket_id uuid);
DROP FUNCTION IF EXISTS public.create_project_from_template(p_template_id uuid, p_name character varying, p_contact_id uuid, p_manager_id uuid, p_start_date date);
DROP FUNCTION IF EXISTS public.detect_dns_changes(p_domain_id uuid, p_new_snapshot_id uuid);
DROP FUNCTION IF EXISTS public.evaluate_routing_rules(p_ticket_id uuid, p_workspace_id uuid);
DROP FUNCTION IF EXISTS public.expire_stale_credential_access();
DROP FUNCTION IF EXISTS public.generate_asset_name(p_organization_id uuid, p_asset_type_id uuid, p_location character varying, p_department character varying);
DROP FUNCTION IF EXISTS public.generate_due_recurring_tickets();
DROP FUNCTION IF EXISTS public.generate_task_number();
DROP FUNCTION IF EXISTS public.get_available_tiers_for_contact(p_contact_id uuid);
DROP FUNCTION IF EXISTS public.get_contextual_help(p_feature_key character varying, p_context character varying, p_user_id uuid);
DROP FUNCTION IF EXISTS public.get_location_map_data(p_organization_id uuid);
DROP FUNCTION IF EXISTS public.get_location_tree(p_organization_id uuid, p_parent_id uuid);
DROP FUNCTION IF EXISTS public.get_org_chart(p_organization_id uuid, p_root_contact_id uuid);
DROP FUNCTION IF EXISTS public.is_feature_enabled(p_organization_id uuid, p_feature character varying);
DROP FUNCTION IF EXISTS public.renew_certificate(p_certificate_id uuid, p_new_expires_at date, p_new_serial_number character varying, p_new_public_key text, p_user_id uuid);
DROP FUNCTION IF EXISTS public.request_chat_handoff(p_session_id uuid, p_reason character varying, p_reason_details text);
DROP FUNCTION IF EXISTS public.request_new_category(p_workspace_id uuid, p_suggested_name character varying, p_suggested_parent_id uuid, p_requested_by_type character varying, p_requested_by_user_id uuid, p_sample_ticket_id uuid, p_ai_confidence numeric, p_ai_reasoning text);
DROP FUNCTION IF EXISTS public.resolve_dns_alert(p_alert_id uuid, p_ticket_id uuid, p_user_id uuid, p_resolution_notes text);
DROP FUNCTION IF EXISTS public.revoke_api_key(p_api_key_id uuid, p_revoked_by uuid, p_reason text);
DROP FUNCTION IF EXISTS public.seed_default_categories(p_workspace_id uuid, p_workspace_type character varying);
DROP FUNCTION IF EXISTS public.send_notification(p_user_id uuid, p_title character varying, p_body text, p_notification_type character varying, p_event_type character varying, p_entity_type character varying, p_entity_id uuid, p_link character varying, p_actions jsonb, p_send_email boolean);
DROP FUNCTION IF EXISTS public.set_domain_history_severity();
DROP FUNCTION IF EXISTS public.trigger_update_project_progress();
DROP FUNCTION IF EXISTS public.update_accessory_quantities();
DROP FUNCTION IF EXISTS public.update_group_path();
DROP FUNCTION IF EXISTS public.update_location_path();
DROP FUNCTION IF EXISTS public.update_project_progress(p_project_id uuid);
DROP FUNCTION IF EXISTS public.validate_ticket_closure(p_ticket_id uuid, p_user_id uuid);

COMMIT;
