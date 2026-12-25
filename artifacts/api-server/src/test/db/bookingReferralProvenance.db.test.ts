import { pr827Root } from "./replayHistory.js";
import { it } from "node:test";
import { exec, HAVE_DB } from "./localDb.js";

it("only a qualifying independent listing tap becomes one verified referral after capture and completion", { skip: !HAVE_DB || !pr827Root }, () => {
  exec(`BEGIN;
    SET LOCAL plpgsql.check_asserts = on;
    DO $qa$
    DECLARE
      host uuid:=gen_random_uuid(); traveler uuid:=gen_random_uuid(); first_recipient uuid:=gen_random_uuid();
      winner uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); profile uuid:=gen_random_uuid(); trail uuid:=gen_random_uuid();
      first_code text:=left(replace(gen_random_uuid()::text,'-',''),22); winning_code text:=left(replace(gen_random_uuid()::text,'-',''),22);
      first_link uuid; winning_link uuid; click uuid:=gen_random_uuid(); receipt uuid; party uuid;
      booking uuid:=gen_random_uuid(); boundary uuid:=gen_random_uuid(); within_window uuid:=gen_random_uuid(); second_booking uuid:=gen_random_uuid();
      package uuid:=gen_random_uuid(); created timestamptz:=statement_timestamp(); sealed timestamptz;
    BEGIN
      INSERT INTO auth.users(id,created_at) SELECT u,created-interval '31 days' FROM unnest(ARRAY[host,traveler,first_recipient,winner,outsider]) u;
      INSERT INTO public.profiles(id,handle,name) SELECT u,'s'||left(u::text,8),'Synthetic' FROM unnest(ARRAY[host,traveler,first_recipient,winner,outsider]) u;
      INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,admin_status,display_name) VALUES (profile,host,'Synthetic','active','active','Test host');
      INSERT INTO public.trails(id,slug,title,lifecycle_status,review_state) VALUES (trail,'qa-'||trail,'Synthetic Trail','active','approved');
      INSERT INTO public.rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,is_active,admin_review_status)
        VALUES (package,profile,'Synthetic','city_tour',1,10,true,'approved');
      INSERT INTO public.discovery_booking_referral_approvals(recipient_id,buddy_id,trail_id,expires_at)
        VALUES(first_recipient,profile,NULL,created+interval '20 days'),(winner,profile,trail,created+interval '20 days');
      INSERT INTO public.rank_events(user_id,item_id,surface,item_kind,outcome,served_at,features,recommendation_id)
        VALUES(first_recipient,host::text,'discovery','buddy','impression',created-interval '8 days','{"servePoint":8,"type":"buddies"}',first_code),
              (winner,'trail/'||trail,'discovery',NULL,'impression',created-interval '8 days','{"servePoint":13,"type":"trails"}',winning_code);
      UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_booking_referral_pilot';
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_booking_referral_pilot';
      -- Neither serving a card nor a timestamp outside its exposure can qualify.
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.rank_events SET first_visible_at=served_at-interval '1 second' WHERE recommendation_id=winning_code;
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.rank_events SET first_visible_at=created+interval '1 second' WHERE recommendation_id=winning_code;
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.rank_events SET first_visible_at=served_at+interval '1 second'
        WHERE recommendation_id IN(first_code,winning_code);
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(outsider,winning_code,NULL,trail));
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,first_code,NULL,trail));
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,profile,NULL));
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,gen_random_uuid()));
      UPDATE public.trails SET review_state='rejected',review_reason='Synthetic review' WHERE id=trail;
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.trails SET review_state='approved' WHERE id=trail;
      UPDATE auth.users SET created_at=created-interval '29 days' WHERE id=winner;
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE auth.users SET created_at=created-interval '31 days' WHERE id=winner;
      UPDATE public.rank_events SET served_at=created-interval '720 hours' WHERE recommendation_id=winning_code;
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      UPDATE public.rank_events SET served_at=created-interval '8 days' WHERE recommendation_id=winning_code;
      SELECT link_id INTO STRICT first_link FROM public.issue_discovery_booking_links(first_recipient,first_code,profile,NULL);
      SELECT link_id INTO STRICT winning_link FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail);
      ASSERT (SELECT link_id FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail))=winning_link;
      PERFORM public.record_booking_referral_tap(winner,winning_link,profile,NULL,gen_random_uuid()::text);
      PERFORM public.record_booking_referral_tap(host,winning_link,profile,NULL,gen_random_uuid()::text);
      PERFORM public.record_booking_referral_tap(traveler,winning_link,gen_random_uuid(),NULL,gen_random_uuid()::text);
      PERFORM public.record_booking_referral_tap(traveler,winning_link,profile,gen_random_uuid(),gen_random_uuid()::text);
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_taps WHERE link_id IN(first_link,winning_link));
      PERFORM public.record_booking_referral_tap(traveler,first_link,profile,NULL,click::text);
      PERFORM public.record_booking_referral_tap(traveler,winning_link,profile,NULL,gen_random_uuid()::text);
      PERFORM public.record_booking_referral_tap(traveler,first_link,profile,NULL,click::text);
      ASSERT (SELECT count(*) FROM public.discovery_booking_referral_taps WHERE traveler_id=traveler)=2;
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,total_usd,created_at)
        VALUES (booking,profile,traveler,current_date,1,'Synthetic','city_tour',10,created);
      ASSERT EXISTS(SELECT FROM public.discovery_booking_referral_attributions a WHERE a.booking_id=booking AND a.recipient_id=winner
        AND a.trail_id=trail AND a.recommendation_id=winning_code AND a.verified_at IS NULL);
      UPDATE public.rent_buddy_bookings SET status='completed' WHERE id=booking;
      ASSERT (SELECT verified_at IS NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=booking);
      INSERT INTO public.payment_parties(kind,profile_id) VALUES('user',host) RETURNING id INTO party;
      INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,
        charge_model,state,intent_state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
        platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market)
        VALUES (gen_random_uuid(),booking,1,'fake',booking::text,'test',party,'destination','processing','processing','USD',
          1000,1000,0,0,0,100,0,0,1000,'test','none','US','US') RETURNING id INTO receipt;
      ASSERT (SELECT verified_at IS NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=booking);
      -- The qualifying window ended at booking. Service may occur after the invitation expires.
      UPDATE public.discovery_booking_referral_approvals SET approved_at=created-interval '2 days',expires_at=created-interval '1 day'
        WHERE recipient_id=winner;
      UPDATE public.rent_buddy_booking_payments SET intent_state='succeeded',state='succeeded',amount_captured_minor=1000,intent_ref='local-capture-'||receipt WHERE id=receipt;
      ASSERT (SELECT verified_at IS NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=booking);
      INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES
        (booking,traveler,'auto_completed','completed_pending_traveler_confirmation','completed'),
        (booking,traveler,'ended_early','in_progress','completed'),(booking,traveler,'admin_settled','disputed','completed'),
        (booking,host,'completed','in_progress','completed'),(booking,outsider,'traveler_confirmed','completed_pending_traveler_confirmation','completed'),
        (booking,traveler,'traveler_confirmed','disputed','completed');
      ASSERT NOT EXISTS(SELECT FROM public.traveler_confirmed_booking_services WHERE booking_id=booking);
      ASSERT (SELECT verified_at IS NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=booking);
      SET LOCAL ROLE authenticated;
      BEGIN
        INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status)
        VALUES (booking,traveler,'completed','in_progress','completed');
        RAISE EXCEPTION 'client manufactured own completion';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      RESET ROLE;
      INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status)
        VALUES (booking,traveler,'traveler_confirmed','completed_pending_traveler_confirmation','completed');
      SET LOCAL ROLE service_role;
      BEGIN
        UPDATE public.buddy_booking_events SET from_status='ignored' WHERE booking_id=booking AND event='traveler_confirmed';
        RAISE EXCEPTION 'completion audit mutable';
      EXCEPTION WHEN insufficient_privilege THEN NULL; END;
      RESET ROLE;
      SELECT verified_at INTO STRICT sealed FROM public.discovery_booking_referral_attributions WHERE booking_id=booking AND recipient_id=winner;
      ASSERT sealed IS NOT NULL;
      UPDATE public.rent_buddy_booking_payments SET intent_state='succeeded' WHERE id=receipt;
      UPDATE public.rent_buddy_bookings SET status='completed' WHERE id=booking;
      ASSERT (SELECT verified_at=sealed FROM public.discovery_booking_referral_attributions WHERE booking_id=booking);
      INSERT INTO public.creator_attributions(creator_type,subject_kind,subject_id,value_event,value_event_id,
        attribution_basis,beneficiary_user_id,rule_version,idempotency_key)
      VALUES ('travel_partner','booking',booking,'verified_booking',booking,'recorded_value_event',host,
              'creator-rules/travel-partner/v1','test-host-' || booking::text);
      SET LOCAL ROLE service_role;
      ASSERT EXISTS(SELECT FROM public.verified_booking_referral_trace t WHERE t.booking_id=booking AND t.host_id=host
        AND t.referral_recipient_id=winner AND t.recommendation_id=winning_code), 'service reads the verified referral';
      RESET ROLE;
      ASSERT NOT has_table_privilege('authenticated','public.verified_booking_referral_trace','SELECT');
      ASSERT NOT has_table_privilege('anon','authz.current_verified_booking_referrals','SELECT');
      ASSERT NOT has_function_privilege('authenticated','authz.verified_referral_host_attributions(uuid)','EXECUTE');
      -- The private projection may read the referral ledger, never the booking for a caller.
      REVOKE SELECT ON public.rent_buddy_bookings FROM service_role;
      SET LOCAL ROLE service_role;
      BEGIN
        PERFORM FROM public.verified_booking_referral_trace t WHERE t.booking_id=booking;
        RAISE EXCEPTION 'private referral trace bypassed the caller booking grant';
      EXCEPTION WHEN insufficient_privilege THEN
        ASSERT SQLERRM LIKE '%rent_buddy_bookings%', 'expected the booking-read refusal';
      END;
      RESET ROLE;
      GRANT SELECT ON public.rent_buddy_bookings TO service_role;
      UPDATE public.discovery_booking_referral_approvals SET expires_at=created+interval '1 day' WHERE recipient_id=winner;
      UPDATE public.discovery_booking_referral_links SET issued_at=created-interval '8 days' WHERE id=winning_link;
      UPDATE public.discovery_booking_referral_taps SET tapped_at=created-interval '168 hours' WHERE link_id=winning_link;
      UPDATE public.discovery_booking_referral_approvals SET revoked_at=created WHERE recipient_id=first_recipient;
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,created_at)
        VALUES (boundary,profile,traveler,current_date,1,'Synthetic','city_tour',created);
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id=boundary);
      UPDATE public.discovery_booking_referral_taps SET tapped_at=tapped_at+interval '1 microsecond' WHERE link_id=winning_link;
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,total_usd,created_at)
        VALUES (within_window,profile,traveler,current_date,1,'Synthetic','city_tour',10,created);
      ASSERT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id=within_window AND recipient_id=winner);
      INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status)
        VALUES (within_window,traveler,'completed','in_progress','completed');
      UPDATE public.rent_buddy_bookings SET status='completed' WHERE id=within_window;
      ASSERT EXISTS(SELECT FROM public.traveler_confirmed_booking_services WHERE booking_id=within_window);
      ASSERT (SELECT verified_at IS NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=within_window);
      INSERT INTO public.rent_buddy_booking_payments
        SELECT (jsonb_populate_record(NULL::public.rent_buddy_booking_payments,to_jsonb(p) ||
          jsonb_build_object('id',gen_random_uuid(),'booking_id',within_window,'intent_ref','local-capture-'||within_window,'idempotency_key',within_window))).*
        FROM public.rent_buddy_booking_payments p WHERE p.id=receipt;
      ASSERT (SELECT verified_at IS NOT NULL FROM public.discovery_booking_referral_attributions WHERE booking_id=within_window);
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,package_id,booking_date,duration_h,city,category,created_at)
        VALUES (second_booking,profile,traveler,package,current_date,1,'Synthetic','city_tour',created);
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id=second_booking);
      ASSERT NOT has_table_privilege('authenticated','public.discovery_booking_referral_approvals','INSERT');
      ASSERT NOT has_table_privilege('service_role','public.discovery_booking_referral_approvals','INSERT');
      ASSERT NOT has_table_privilege('authenticated','public.discovery_booking_referral_taps','SELECT');
      ASSERT NOT has_table_privilege('authenticated','public.rank_events','INSERT');
      ASSERT NOT has_function_privilege('authenticated','public.issue_discovery_booking_links(uuid,text,uuid,uuid)','EXECUTE');
      ASSERT NOT has_table_privilege('service_role','public.discovery_booking_referral_attributions','UPDATE');
      -- An existing issued link cannot revive after its source deadline, even while
      -- the original impression remains in storage and a cleanup pass is late.
      ASSERT NOT has_table_privilege('service_role','public.discovery_booking_referral_attributions','SELECT');
      UPDATE public.discovery_booking_referral_links SET activity_expires_at=created WHERE id=winning_link;
      UPDATE public.discovery_booking_referral_attributions SET activity_expires_at=created WHERE booking_id IN (booking,within_window);
      ASSERT NOT EXISTS(SELECT FROM public.issue_discovery_booking_links(winner,winning_code,NULL,trail));
      PERFORM public.record_booking_referral_tap(traveler,winning_link,profile,NULL,'expired-link');
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_taps WHERE click_id='expired-link');
      SET LOCAL ROLE service_role;
      ASSERT NOT EXISTS(SELECT FROM public.verified_booking_referral_trace t WHERE t.booking_id=booking), 'physical retention cannot reopen an expired referral';
      RESET ROLE;
      UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_booking_referral_pilot';
      FOR party IN SELECT unnest(ARRAY[host,traveler,first_recipient,winner,outsider]) LOOP
        ASSERT public.purge_expired_booking_referral_activity(1) BETWEEN 0 AND 1;
      END LOOP;
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_links WHERE id=winning_link);
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_taps WHERE link_id=winning_link);
      ASSERT NOT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id IN (booking,within_window));
      ASSERT EXISTS(SELECT FROM public.discovery_booking_referral_links WHERE id=first_link);
    END $qa$; ROLLBACK;`);
});
