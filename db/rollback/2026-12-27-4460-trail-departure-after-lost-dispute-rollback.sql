-- Undoes 4460_trail_departure_after_lost_dispute.sql: a Buddy payment lost in a bank dispute stops the departure again.
-- It puts back the text of 4305 and changes no row, so nothing is lost, and 4460 can be installed again at any time.
-- The server that requires 4460 refuses every departure read until then, so put the older server back first.
-- Safe to run again. It refuses when the function is neither the one of 4460 nor the one of 4305.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  target regprocedure := to_regprocedure('public.trail_departure_facts(uuid,uuid,uuid,uuid)');
  needle text := $new$
     -- Owner, 27 Dec 2026: a payment lost in a bank dispute stops nobody. Every dispute on it has to be closed.
     AND (b.state='succeeded' OR b.state='reversed' AND (SELECT count(*) FILTER(WHERE d.e#>>'{accepted,state}'='lost')>0
       AND bool_and(coalesce(d.e->'reconcile'='null' AND d.e#>>'{accepted,state}' IN ('won','lost'),false)) FROM jsonb_each(b.disputes) d(ref,e)))
$new$;
  replacement text := $old$ AND b.state='succeeded'
$old$;
  installed text;
  body text;
BEGIN
  SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=target;
  IF installed IS DISTINCT FROM '375420eac0f468e69641fd76b84aec2b' THEN
    IF installed IS DISTINCT FROM 'b203dbc0e3f4b68271434375dd421954' THEN
      RAISE EXCEPTION 'ROLLBACK REFUSED (4460): trail_departure_facts is not the function of 4460 (found %)',coalesce(installed,'none');
    END IF;
    body := pg_get_functiondef(target);
    IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
      RAISE EXCEPTION 'ROLLBACK REFUSED (4460): the payment test is not there exactly once';
    END IF;
    EXECUTE replace(body,needle,replacement);
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=target) IS DISTINCT FROM '375420eac0f468e69641fd76b84aec2b' THEN
    RAISE EXCEPTION 'ROLLBACK POSTCONDITION FAILED (4460): the function of 4305 is not back';
  END IF;
  -- Only this receipt, in the same transaction, so that a later run installs the file again.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4460_trail_departure_after_lost_dispute.sql';
  END IF;
END $patch$;
COMMIT;
