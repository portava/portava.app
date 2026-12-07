import { it } from "node:test";
import { randomUUID } from "node:crypto";
import { exec, HAVE_DB } from "./localDb.js";

it("counts the revision selected by the booked traveler once, separately from service receipts and earnings", { skip: !HAVE_DB }, () => {
  const ids = Array.from({ length: 7 }, () => randomUUID());
  const fixtures = ["traveler", "host", "buddy", "pkg", "accepted", "stale", "ordinary"]
    .map((name, index) => `${name} uuid:='${ids[index]}';`).join("\n");
  exec(`BEGIN;
    SET LOCAL plpgsql.check_asserts=on;
    DO $test$
    DECLARE
      ${fixtures}
    BEGIN
      INSERT INTO auth.users(id) VALUES (traveler),(host);
      INSERT INTO public.profiles(id,handle,name) SELECT u,'tour'||left(u::text,8),'Test' FROM unnest(ARRAY[traveler,host]) u ON CONFLICT(id) DO NOTHING;
      INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,admin_status) VALUES(buddy,host,'Sunrise','active','active');
      INSERT INTO public.rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,city,is_active,admin_review_status)
        VALUES(pkg,buddy,'Test tour','local_guide',1,15,'Sunrise',true,'approved');
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,package_id,booking_date,duration_h,city,category,status)
        SELECT u,buddy,traveler,pkg,current_date,1,'Sunrise','local_guide','in_progress' FROM unnest(ARRAY[accepted,stale,ordinary]) u;
      INSERT INTO public.rent_buddy_package_itineraries(package_id,revision,stops,author_user_id,author_revision)
        VALUES(pkg,1,'[{"landmark":"Market"}]',host,1);
    END $test$;
    -- A real editor save and a later traveler confirmation are separate statements.
    DO $test$ DECLARE
      ${fixtures}
      revision_key uuid; saved_at timestamptz; selected record; prior_uses numeric;
    BEGIN
      UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_confirmed_tour_use';
      ASSERT public.offer_booked_tour_use(accepted,traveler,1) IS NULL;
      ASSERT public.creator_type_coverage_snapshot() #> '{itinerary_creator,confirmedItineraryUses}' = '{"status":"disabled"}'::jsonb;
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_confirmed_tour_use';
      SET LOCAL ROLE service_role;
      SELECT coalesce(sum(confirmed_uses),0) INTO prior_uses FROM authz.tour_revision_use_totals;
      ASSERT public.offer_booked_tour_use(accepted,host,1) IS NULL;
      SELECT public.offer_booked_tour_use(accepted,traveler,1) INTO revision_key;
      ASSERT revision_key IS NOT NULL;
      SELECT author_saved_at INTO STRICT saved_at FROM public.rent_buddy_package_itineraries WHERE package_id=pkg;
      UPDATE public.rent_buddy_package_itineraries SET usage_revision_key=gen_random_uuid(),author_saved_at=now()-interval '1 day' WHERE package_id=pkg;
      ASSERT (SELECT usage_revision_key=revision_key AND author_saved_at=saved_at FROM public.rent_buddy_package_itineraries WHERE package_id=pkg);
      SELECT * INTO STRICT selected FROM public.confirm_booking_with_tour_use(accepted,traveler,'in_progress',1,revision_key);
      ASSERT selected.id=accepted AND selected.itinerary_counted;
      ASSERT NOT EXISTS(SELECT FROM public.confirm_booking_with_tour_use(accepted,traveler,'in_progress',1,revision_key));
      PERFORM * FROM public.confirm_traveler_booking_service(ordinary,traveler,'in_progress');
      UPDATE public.rent_buddy_package_itineraries SET revision=2,author_revision=2 WHERE package_id=pkg;
      SELECT * INTO STRICT selected FROM public.confirm_booking_with_tour_use(stale,traveler,'in_progress',1,revision_key);
      ASSERT selected.id=stale AND NOT selected.itinerary_counted;
      ASSERT (SELECT count(*)=3 FROM public.traveler_confirmed_booking_services WHERE booking_id=ANY(ARRAY[accepted,stale,ordinary]));
      ASSERT (SELECT count(*)=1 AND sum(confirmed_uses)=1 FROM authz.tour_revision_use_totals WHERE package_id=pkg AND author_id=host);
      ASSERT public.creator_type_coverage_snapshot() #> '{itinerary_creator,confirmedItineraryUses}'
        = jsonb_build_object('status','available','count',prior_uses+1);
      ASSERT NOT has_table_privilege('authenticated','authz.tour_revision_use_totals','SELECT');
      ASSERT NOT has_function_privilege('anon','public.confirm_booking_with_tour_use(uuid,uuid,text,integer,uuid)','EXECUTE');
      RESET ROLE;
      UPDATE public.profiles SET account_status='deleted' WHERE id=host;
      ASSERT NOT EXISTS(SELECT FROM authz.tour_revision_use_totals WHERE package_id=pkg);
      ASSERT public.creator_type_coverage_snapshot() #> '{itinerary_creator,confirmedItineraryUses}'
        = jsonb_build_object('status','available','count',prior_uses);
    END
    $test$;
    ROLLBACK;`);
});
