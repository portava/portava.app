-- Keep selected spans off public post rows. Only the post service reads
-- these references, and it rechecks each current audience on every page.
-- 4374 is reserved by the independent RAB plan work.
BEGIN;

CREATE TABLE IF NOT EXISTS public.post_entity_mentions (
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  start_char integer NOT NULL,
  end_char integer NOT NULL,
  event_id uuid REFERENCES public.events(id) ON DELETE CASCADE,
  place_id uuid REFERENCES public.discovery_places(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, start_char),
  CONSTRAINT post_entity_mentions_one_target CHECK (num_nonnulls(event_id, place_id) = 1),
  CONSTRAINT post_entity_mentions_bounds CHECK (start_char >= 0 AND end_char > start_char + 1 AND end_char <= 5000)
);

ALTER TABLE public.post_entity_mentions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.post_entity_mentions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.post_entity_mentions TO service_role;

-- Support cleanup when the source owner retires an event or listing.
CREATE INDEX IF NOT EXISTS post_entity_mentions_event ON public.post_entity_mentions (event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS post_entity_mentions_place ON public.post_entity_mentions (place_id) WHERE place_id IS NOT NULL;

-- Character offsets belong to one caption only. Keep location, counters
-- and unrelated edits independent. A later edit back cannot revive a link.
CREATE OR REPLACE FUNCTION public.retire_post_entity_mentions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  DELETE FROM public.post_entity_mentions WHERE post_id = OLD.id;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.retire_post_entity_mentions() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER retire_post_entity_mentions
  AFTER UPDATE OF content ON public.posts
  FOR EACH ROW WHEN (NEW.content IS DISTINCT FROM OLD.content)
  EXECUTE FUNCTION public.retire_post_entity_mentions();

DO $check$
BEGIN
  IF EXISTS (
    SELECT FROM (VALUES ('anon'),('authenticated')) AS r(name)
    WHERE has_any_column_privilege(r.name, 'public.post_entity_mentions', 'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_table_privilege(r.name, 'public.post_entity_mentions', 'DELETE,TRUNCATE,TRIGGER')
  ) THEN RAISE EXCEPTION 'Post mention rows must stay private'; END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint
     WHERE conrelid = 'public.post_entity_mentions'::regclass AND contype = 'f' AND confdeltype = 'c'
       AND confrelid IN ('public.posts'::regclass,'public.events'::regclass,'public.discovery_places'::regclass)
     GROUP BY conrelid HAVING count(DISTINCT confrelid) = 3)
    THEN RAISE EXCEPTION 'Post mention references are incomplete'; END IF;
END
$check$;
COMMIT;
