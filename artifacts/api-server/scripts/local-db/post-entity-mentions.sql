-- Independent rehearsal on a new, empty local database only.
\set ON_ERROR_STOP on
DO $test$
BEGIN
  IF current_database() <> 'mention_fixture' OR inet_server_addr() IS NOT NULL OR
     to_regclass('public.posts') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected a new socket-only mention_fixture database';
  END IF;
END $test$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
CREATE TABLE public.posts (id uuid PRIMARY KEY, content text);
CREATE TABLE public.events (id uuid PRIMARY KEY);
CREATE TABLE public.discovery_places (id uuid PRIMARY KEY);
INSERT INTO public.posts VALUES
  ('00000000-0000-4000-8000-000000000001','🌅 @Harbor 1 by @Community 2'),
  ('00000000-0000-4000-8000-000000000002','@Harbor 1');
INSERT INTO public.events VALUES ('00000000-0000-4000-8000-000000000003');
INSERT INTO public.discovery_places VALUES ('00000000-0000-4000-8000-000000000004');
\ir ../../src/migrations/4375_post_entity_mentions.sql
SET ROLE service_role;
INSERT INTO public.post_entity_mentions VALUES
  ('00000000-0000-4000-8000-000000000001',3,12,'00000000-0000-4000-8000-000000000003',NULL),
  ('00000000-0000-4000-8000-000000000001',16,28,NULL,'00000000-0000-4000-8000-000000000004'),
  ('00000000-0000-4000-8000-000000000002',0,9,'00000000-0000-4000-8000-000000000003',NULL);
DO $test$
BEGIN
  BEGIN
    INSERT INTO public.post_entity_mentions VALUES
      ('00000000-0000-4000-8000-000000000002',1,9,'00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004');
    RAISE EXCEPTION 'Ambiguous target accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.post_entity_mentions SELECT * FROM public.post_entity_mentions LIMIT 1;
    RAISE EXCEPTION 'Duplicate occurrence accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT count(*) FROM public.post_entity_mentions) <> 3 THEN RAISE EXCEPTION 'Wrong count'; END IF;
END $test$;
RESET ROLE;
SET ROLE authenticated;
DO $test$
BEGIN
  BEGIN
    PERFORM event_id FROM public.post_entity_mentions;
    RAISE EXCEPTION 'Private reference readable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
\ir ../../../../db/rollback/2026-12-18-4375-post-entity-mentions-rollback.sql
SET ROLE service_role;
DO $test$
BEGIN
  BEGIN
    PERFORM place_id FROM public.post_entity_mentions;
    RAISE EXCEPTION 'Rollback left the place projection active';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    INSERT INTO public.post_entity_mentions DEFAULT VALUES;
    RAISE EXCEPTION 'Rollback left insert active';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
UPDATE public.posts SET content = 'Edited' WHERE id='00000000-0000-4000-8000-000000000002';
UPDATE public.posts SET content = '@Harbor 1' WHERE id='00000000-0000-4000-8000-000000000002';
RESET ROLE;
\ir ../../src/migrations/4375_post_entity_mentions.sql
DO $test$
BEGIN
  IF (SELECT count(*) FROM public.post_entity_mentions) <> 2 OR
     EXISTS (SELECT FROM public.post_entity_mentions WHERE post_id = '00000000-0000-4000-8000-000000000002')
     THEN RAISE EXCEPTION 'Edit retirement or rollback retention failed'; END IF;
  DELETE FROM public.events;
  IF (SELECT count(place_id) FROM public.post_entity_mentions) <> 1 OR
     EXISTS (SELECT FROM public.post_entity_mentions WHERE event_id IS NOT NULL)
     THEN RAISE EXCEPTION 'Event cleanup affected unrelated place'; END IF;
  DELETE FROM public.posts WHERE id = '00000000-0000-4000-8000-000000000001';
  IF EXISTS (SELECT FROM public.post_entity_mentions) THEN RAISE EXCEPTION 'Post cleanup failed'; END IF;
END $test$;
SELECT 'PASS: grants, target checks, unique spans, rollback, reapply, edit retirement and cascades' AS result;
