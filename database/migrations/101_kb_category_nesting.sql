-- Migration 101: knowledge base categories nest up to three levels (D-098).
--
-- kb_categories.parent_id has existed since the first schema, but nothing in
-- the app set it. This makes nesting safe before anything starts using it:
--
-- 1. Deleting a parent no longer deletes its children. The link was
--    ON DELETE CASCADE, so removing one category would silently remove every
--    category under it. It becomes RESTRICT: the app must first move the
--    children (up a level, or under another category), as a person chose.
-- 2. A category cannot be its own parent.
-- 3. A trigger enforces the rest on every insert and every change of parent:
--    the parent is in the same organization, no loop is formed, and the tree
--    is never deeper than three levels (counting the whole subtree being
--    moved, not only the moved category).
-- 4. One ordering column. Settings writes sort_order; some seeders and the
--    knowledge base home page used display_order. sort_order becomes the one
--    the app reads; rows that only ever had display_order keep their position.
--    display_order stays (columns are never dropped).
--
-- Additive and idempotent. Existing rows are checked, not changed: if any
-- install already has a loop or a tree deeper than three levels (none is
-- expected, since nothing could create one), the migration reports it and
-- the trigger only applies to later changes.

BEGIN;

-- 1. Safe parent link.
ALTER TABLE public.kb_categories DROP CONSTRAINT IF EXISTS kb_categories_parent_id_fkey;
ALTER TABLE public.kb_categories
  ADD CONSTRAINT kb_categories_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES public.kb_categories(id) ON DELETE RESTRICT;

-- 2. Not its own parent.
ALTER TABLE public.kb_categories DROP CONSTRAINT IF EXISTS kb_categories_not_own_parent;
ALTER TABLE public.kb_categories
  ADD CONSTRAINT kb_categories_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id) NOT VALID;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.kb_categories WHERE parent_id = id) THEN
    RAISE NOTICE 'kb_categories: % row(s) are their own parent; left as they are',
      (SELECT count(*) FROM public.kb_categories WHERE parent_id = id);
  ELSE
    ALTER TABLE public.kb_categories VALIDATE CONSTRAINT kb_categories_not_own_parent;
  END IF;
END $$;

-- 3. Same organization, no loops, at most three levels.
CREATE OR REPLACE FUNCTION public.kb_category_tree_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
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

DROP TRIGGER IF EXISTS trg_kb_category_tree_guard ON public.kb_categories;
CREATE TRIGGER trg_kb_category_tree_guard
  BEFORE INSERT OR UPDATE OF parent_id, organization_id ON public.kb_categories
  FOR EACH ROW EXECUTE FUNCTION public.kb_category_tree_guard();

-- Report anything already deeper than three levels (not changed).
DO $$
DECLARE deep integer;
BEGIN
  WITH RECURSIVE t(id, depth) AS (
    SELECT id, 1 FROM public.kb_categories WHERE parent_id IS NULL
    UNION ALL
    SELECT c.id, t.depth + 1 FROM public.kb_categories c JOIN t ON c.parent_id = t.id WHERE t.depth < 50
  )
  SELECT count(*) INTO deep FROM t WHERE depth > 3;
  IF deep > 0 THEN
    RAISE NOTICE 'kb_categories: % categories are deeper than 3 levels; left as they are', deep;
  END IF;
END $$;

-- 4. One ordering column: keep the position of rows that only had display_order.
UPDATE public.kb_categories
   SET sort_order = display_order
 WHERE sort_order = 0 AND coalesce(display_order, 0) <> 0;

CREATE INDEX IF NOT EXISTS idx_kb_categories_parent_order
  ON public.kb_categories USING btree (organization_id, parent_id, sort_order);

COMMIT;
