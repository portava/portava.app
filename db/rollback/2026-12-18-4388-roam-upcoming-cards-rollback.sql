BEGIN;
-- Drain the upcoming endpoint first. Keep used cards and all admission receipts.
DROP FUNCTION public.roam_upcoming_panel(uuid,text,integer,uuid);
LOCK TABLE public.roam_reviewed_cards IN ACCESS EXCLUSIVE MODE;
DELETE FROM public.roam_reviewed_cards WHERE upcoming AND used_key IS NULL;

DO $guard$
DECLARE owner_oid oid:='public.roam_consume_review(public.roam_occurrences,uuid,jsonb,uuid,timestamptz)'::regprocedure;
BEGIN
 IF (SELECT prosrc FROM pg_proc WHERE oid=owner_oid) IS DISTINCT FROM $prior$
BEGIN
 UPDATE public.roam_reviewed_cards c SET used_key=action_key FROM public.places v WHERE c.token=(cmd->>'card')::uuid
 AND c.outing_id=o.id AND c.viewer=actor AND c.party=(cmd->>'party')::int AND c.checkpoint=o.checkpoint
 AND c.venue=o.venue AND v.id=o.venue AND c.city=v.city AND c.expires_at>t AND c.used_key IS NULL
 AND (c.lane IN ('trip','assisted') OR (NOT c.upcoming AND c.lane IN ('city','final') AND o.started AND o.starts_at<=t)
   OR (c.upcoming AND NOT o.started AND t<o.starts_at AND o.published AND public.roam_can_view(o,actor)
     AND NOT EXISTS (SELECT FROM public.user_mutes mu WHERE mu.muter_id=actor AND mu.muted_id=o.host_id AND mu.mute_types && ARRAY['all','posts'])
     AND NOT EXISTS (SELECT FROM public.roam_panel_window(o,t) w WHERE w.grant_id IS NOT NULL)));
 RETURN FOUND;
END $prior$ THEN
   RAISE EXCEPTION '4388 requires the reviewed card consumer. Inspect intervening changes';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.roam_consume_review(o public.roam_occurrences,actor uuid,cmd jsonb,action_key uuid,t timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.roam_reviewed_cards c SET used_key=action_key FROM public.places v WHERE c.token=(cmd->>'card')::uuid
 AND c.outing_id=o.id AND c.viewer=actor AND c.party=(cmd->>'party')::int AND c.checkpoint=o.checkpoint
 AND c.venue=o.venue AND v.id=o.venue AND c.city=v.city AND c.expires_at>t AND c.used_key IS NULL
 AND (c.lane IN ('trip','assisted') OR (c.lane IN ('city','final') AND o.started AND o.starts_at<=t));
 RETURN FOUND;
END $$;
ALTER TABLE public.roam_reviewed_cards DROP COLUMN upcoming;
DELETE FROM public.schema_migration_ledger WHERE filename='4388_roam_upcoming_cards.sql';
COMMIT;
