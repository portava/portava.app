-- Takes back 4419_booking_records_without_person.sql: the line it put into each of fourteen functions, ten functions of
-- its own and nine triggers, and one trigger listens to every column again. Nothing else. The text of the fourteen is then
-- what it was.
--
-- It refuses for one reason. Once a deletion has kept a row without its person, the older functions would treat it wrongly:
-- some let anybody in where they compare with nobody, and others refuse every later change of such a booking. It names
-- the tables and takes back nothing. Only somebody who decides what happens to those rows can go further.
--
-- Afterwards an old booking stops the deletion of both people again: the server asks account_booking_records_ready before
-- it lets go of a hold, and gets no answer. The order with the rollback of 4420 does not matter.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $refuse$
DECLARE c record; there boolean; kept text[] := '{}';
BEGIN
  FOR c IN SELECT * FROM (VALUES ('rent_buddy_bookings','traveler_id'),('rent_buddy_tips','traveler_id'),('rent_buddy_reviews','reviewer_id'),('rent_buddy_profiles','user_id'),
      ('rab_finance_followups','owner_id'),('rab_staffing_cases','owner_id'),('rab_introductions','traveler'),('rab_introductions','sponsor'),('rab_introductions','recipient')) v(tab,col) LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE %I IS NULL)',c.tab,c.col) INTO there;
    IF there THEN kept := kept||format('%s.%s',c.tab,c.col); END IF;
  END LOOP;
  IF kept<>'{}' THEN RAISE EXCEPTION 'ROLLBACK REFUSED (booking_records_without_person): there are rows without their person in %',array_to_string(kept,', ')
    USING HINT='A deletion kept them. Nothing was taken back. Decide what happens to these rows first, or leave the migration in place.'; END IF;
END $refuse$;

DROP TRIGGER IF EXISTS refuse_claim_while_unsettled ON public.user_deletion_requests;
DROP TRIGGER IF EXISTS buddy_page_lost_person ON public.rent_buddy_profiles;
DROP TRIGGER IF EXISTS booking_lost_traveler ON public.rent_buddy_bookings;
DO $guards$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['rent_buddy_bookings','rent_buddy_tips','rent_buddy_reviews','rent_buddy_profiles','rab_finance_followups','rab_staffing_cases'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS person_leaves_only_by_deletion ON public.%I',tab);
  END LOOP;
END $guards$;

-- The same list as in the migration, read the other way round.
DO $patch$
DECLARE e record; body text;
BEGIN
  FOR e IN SELECT * FROM (VALUES
    ('rab_apply_quote_guard()','  IF OLD.rab_quote_version IS NULL THEN',
      E'  IF public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n  IF OLD.rab_quote_version IS NULL THEN'),
    ('rab_market_checkout()','  IF TG_OP=''UPDATE'' AND OLD.rab_market_offer_terms IS NOT NULL AND NEW.offer_id IS NULL THEN',
      E'  IF TG_OP=''UPDATE'' AND public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n  IF TG_OP=''UPDATE'' AND OLD.rab_market_offer_terms IS NOT NULL AND NEW.offer_id IS NULL THEN'),
    ('rab_gap_booking_guard()',' IF TG_OP=''UPDATE'' AND OLD.rab_gap_receipt IS DISTINCT FROM NEW.rab_gap_receipt THEN',
      E' IF TG_OP=''UPDATE'' AND public.booking_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n IF TG_OP=''UPDATE'' AND OLD.rab_gap_receipt IS DISTINCT FROM NEW.rab_gap_receipt THEN'),
    ('rab_save_experience_receipt()','NEW.package_id IS DISTINCT FROM OLD.package_id)','NEW.package_id IS DISTINCT FROM OLD.package_id AND NOT public.booking_loses_person(OLD,NEW))'),
    ('rab_check_settlement_quote()','IF NEW.package_id IS NULL AND NEW.offer_id IS NULL OR',
      'IF NEW.package_id IS NULL AND NEW.offer_id IS NULL AND EXISTS(SELECT FROM public.rent_buddy_profiles page WHERE page.id=NEW.buddy_id AND page.user_id IS NOT NULL) OR'),
    ('refuse_buddy_booking_during_deletion()','NEW.traveler_id=OLD.traveler_id AND','(NEW.traveler_id IS NULL OR NEW.traveler_id=OLD.traveler_id) AND'),
    ('refuse_buddy_booking_during_deletion()','WHERE id=NEW.buddy_id;',
      E'WHERE id=NEW.buddy_id;\n  IF NEW.traveler_id IS NULL OR buddy IS NULL THEN RAISE EXCEPTION ''booking_party_unavailable''; END IF;'),
    ('layover_buddy_booking_guard()','IF b.category=''layover'' THEN','IF b.category=''layover'' AND b.traveler_id IS NOT NULL THEN'),
    ('rab_intro_request_guard()',' IF TG_OP=''INSERT'' OR NEW.state IN (''requested'',''introduced'') THEN',
      E' IF TG_OP=''UPDATE'' AND public.introduction_loses_person(OLD,NEW) THEN RETURN NEW; END IF;\n IF TG_OP=''INSERT'' OR NEW.state IN (''requested'',''introduced'') THEN'),
    ('rab_protect_studio_package()',' IF EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id) THEN',
      E' IF TG_OP=''UPDATE'' AND public.row_only_loses_person(to_jsonb(OLD),to_jsonb(NEW),''{admin_reviewed_by}'') THEN RETURN NEW; END IF;\n IF EXISTS(SELECT FROM public.rab_experience_editions WHERE package_id=OLD.id) THEN'),
    ('rab_fence_estimate_write()','  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR SHARE;',
      E'  IF TG_OP=''UPDATE'' AND public.row_only_loses_person(to_jsonb(OLD),to_jsonb(NEW),''{traveler_id,buddy_user_id}'') THEN RETURN NEW; END IF;\n  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR SHARE;'),
    ('rab_finance_followup(uuid,uuid,timestamptz,uuid)','DO UPDATE SET next_update=','DO UPDATE SET owner_id=coalesce(rab_finance_followups.owner_id,excluded.owner_id),next_update='),
    ('rab_staffing_action(uuid,text,text,date,text,boolean)','AND owner_id=p_actor RETURNING','AND (owner_id=p_actor OR owner_id IS NULL) RETURNING'),
    ('rab_record_cash(uuid,uuid,uuid,integer,bigint,text,text)','p_actor NOT IN (peer,b.traveler_id)','(p_actor IS DISTINCT FROM peer AND p_actor IS DISTINCT FROM b.traveler_id)'),
    ('rab_appeal_review(uuid,uuid,text)','p_actor NOT IN (r.reviewer_id,r.reviewee_id)','(p_actor IS DISTINCT FROM r.reviewer_id AND p_actor IS DISTINCT FROM r.reviewee_id)')
  ) v(signature,old_text,new_text) LOOP
    body := pg_get_functiondef(('public.'||e.signature)::regprocedure);
    CONTINUE WHEN strpos(body,e.new_text)=0; -- a later migration wrote it without the line, or it was never there
    EXECUTE replace(body,e.new_text,e.old_text);
  END LOOP;
END $patch$;
CREATE OR REPLACE TRIGGER rab_show_followup AFTER INSERT OR UPDATE ON public.rab_finance_followups FOR EACH ROW EXECUTE FUNCTION public.rab_show_followup();

DROP FUNCTION IF EXISTS public.account_booking_records_ready();
DROP FUNCTION IF EXISTS public.refuse_deletion_while_buddy_unsettled();
DROP FUNCTION IF EXISTS public.buddy_page_lost_person();
DROP FUNCTION IF EXISTS public.booking_lost_traveler();
DROP FUNCTION IF EXISTS public.buddy_booking_unsettled(public.rent_buddy_bookings);
DROP FUNCTION IF EXISTS public.booking_loses_person(public.rent_buddy_bookings,public.rent_buddy_bookings);
DROP FUNCTION IF EXISTS public.introduction_loses_person(public.rab_introductions,public.rab_introductions);
DROP FUNCTION IF EXISTS public.row_only_loses_person(jsonb,jsonb,text[],text[]);
DROP FUNCTION IF EXISTS public.person_leaves_only_by_deletion();
DROP FUNCTION IF EXISTS public.account_person_leaving(uuid);
DELETE FROM public.schema_migration_ledger WHERE filename='4419_booking_records_without_person.sql';
COMMIT;
