import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { command, HAVE_DB, psql } from "./localDb.ts";

it(
  "projects a real RAB receipt through the Trips kernel and reuses its plan item on recovery",
  {
    skip: !HAVE_DB && "requires a disposable schema from scripts/local-db",
  },
  () => {
    const [viewer, provider, other, first, second, trip, booking, offer, retired, oldCatalogOffer] =
      Array.from({ length: 10 }, () => randomUUID());
    const key = "e".repeat(64);
    const start = Date.parse("2041-05-01T10:00:00Z") / 1000;
    const facts = {
      market: "fixture-market",
      services: ["fixture-service"],
      account_ok: true,
      market_open: true,
      verified: true,
      transport: { clearances: [], seats: {} },
    };
    const tripCommand = command({
      trip_id: trip,
      actor_user_id: viewer,
      type: "CREATE_TRIP",
      payload: {
        title: "Appointment integration",
        destination_city: "fixture-market",
        destination_country: "Portugal",
        visibility: "private",
      },
    });
    const insert = (
      id: string,
      buddy: string,
      prior?: readonly [number, number],
    ) => `INSERT INTO public.rent_buddy_bookings(
    id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,
    deposit_usd,cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,
    rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_supersedes,rab_expected_quote,rab_expected_generation)
    VALUES ('${id}','${buddy}','${viewer}','${trip}','fixture-market','fixture-service',to_timestamp(${start})::date,'10:00',1,1,40,
      0,40,'requested',4000,to_timestamp(${start}),'UTC','Station','${key}',1,1,1,public.rab_read_party_fence('${viewer}','${buddy}'),${start},to_timestamp(${start}),
      ${prior ? "'" + booking + "'," + prior.join(",") : "NULL,NULL,NULL"});`;
    const act = (id: string, buddy: string, actor: string, kind: string, v: number, g: number) =>
      `PERFORM public.rab_quote_action('${actor}','${id}','${buddy}',${v},${g},'${kind}','${id}-${kind}',1,${start},1,public.rab_read_party_fence('${viewer}','${buddy}'));`;
    const repair = `state:=public.rab_repair_trip_projection('${booking}'); IF state<>'applied' THEN
    RAISE EXCEPTION 'projection returned %, error %',state,(SELECT last_error FROM rab_trip_projections WHERE request_id='${booking}'); END IF;`;
    const [late, revised, stale] = Array.from({ length: 3 }, () => randomUUID());
    const lateDigest = "a".repeat(64),
      revisedDigest = "b".repeat(64);
    const seedOffer = (
      id: string,
      buddy: string,
      digest: string,
      t: string,
      hours: number,
      rescueRevision?: number,
      expiry = String(start),
    ) => `INSERT INTO rent_buddy_bookings
      (id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,
       reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,rab_quote_version,rab_source_version,rab_provider_version,
       rab_party_fence,rab_proof_expires,expires_at,rab_rescue_of,rab_rescue_revision)
      VALUES ('${id}','${buddy}','${viewer}','${trip}','fixture-market','fixture-service',to_timestamp(${t})::date,to_timestamp(${t})::time,${hours},1,${hours * 40},0,${hours * 40},'requested',
       ${hours * 4000},to_timestamp(${t}),'UTC','Station','${digest}',1,1,1,public.rab_read_party_fence('${viewer}','${buddy}'),${start},to_timestamp(${expiry}),
       ${rescueRevision ? "'" + late + "'," + rescueRevision : "NULL,NULL"});`;
    const successor = randomUUID();
    const [handOld, handNew, handPlan, series, dayOne, dayTwo, dayThree, conflict] = Array.from(
      { length: 8 },
      () => randomUUID(),
    );
    const publishSlot = (digit: string, buddy: string, t: string, hours: number) =>
      `PERFORM rab_ingest_inventory('${viewer}','${digit.repeat(64)}',1,1,${start},base||jsonb_build_object('start',${t},'end',${t}+${hours * 3600}),
        '[{"id":"${buddy}","time_zone":"UTC"}]');`;
    const proof = (buddy: string) =>
      `jsonb_build_object('version',1,'validUntil',${start},'provider',1,'party',rab_read_party_fence('${viewer}','${buddy}'))`;
    const capture = (
      id: string,
      price: number,
      key: string,
    ) => `INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,
          recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
          commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
          SELECT gen_random_uuid(),'${id}',1,'stripe','${key}','fixture',id,'direct','succeeded','USD',${price},${price},0,0,0,
           ${price / 10},0,0,1000,'fixture','none','PT','PT',${price} FROM public.payment_parties WHERE profile_id='${provider}' LIMIT 1;`;
    const result = psql(`BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    INSERT INTO auth.users(id,email) VALUES ${[viewer, provider, other].map((id) => `('${id}','${id}@example.invalid')`).join(",")};
    INSERT INTO public.profiles(id,handle,name) VALUES ${[viewer, provider, other].map((id) => `('${id}','rab_${id.slice(0, 8)}','Local fixture')`).join(",")};
    UPDATE public.profiles SET verification_level='id_verified' WHERE id IN ('${provider}','${other}');
    INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18)
      VALUES ('${provider}','stripe','live','verified',true),('${other}','stripe','live','verified',true);
    UPDATE public.feature_flags SET enabled=true WHERE flag='trip_kernel_enabled';
    -- Test-only replacements are transactional. Production reads the database clock
    -- and the approved policy table and has no test-clock or fixture lookup.
    CREATE TEMP TABLE rescue_fixture_policy(market text,service text,version bigint,wait_seconds integer);
    GRANT SELECT,INSERT,DELETE ON rescue_fixture_policy TO service_role;
    CREATE OR REPLACE FUNCTION public.rab_rescue_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS
      'SELECT current_setting(''test.rab_clock'')::timestamptz';
    SET LOCAL test.rab_clock='2040-05-01 10:00:00Z';
    CREATE OR REPLACE FUNCTION public.rab_rescue_policy_at(p_market text,p_service text,p_at timestamptz)
      RETURNS TABLE(version bigint,wait_seconds integer,approval_reference text) LANGUAGE sql STABLE AS
      'SELECT version,wait_seconds,NULL::text FROM pg_temp.rescue_fixture_policy WHERE market=p_market AND service=p_service';
    SET LOCAL ROLE service_role;
    DO $$ DECLARE r jsonb; original_fence jsonb; state text; plan uuid; BEGIN
      r:=public.trip_kernel_execute('${JSON.stringify(tripCommand)}'); IF (r->>'ok') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'create trip %',r; END IF;
      INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
        VALUES ('${first}','${provider}','fixture-market','active',true,'active',40,false),('${second}','${other}','fixture-market','active',true,'active',40,false);
      PERFORM public.rab_publish_provider('${first}',1,1,${start},'${JSON.stringify(facts)}');
      PERFORM public.rab_publish_provider('${second}',1,1,${start},'${JSON.stringify(facts)}');
      PERFORM public.rab_ingest_inventory('${viewer}','${key}',1,1,${start},
        '{"market":"fixture-market","service":"fixture-service","start":${start},"end":${start + 3600},"required":{},"preferred":{"lang:en":1}}',
        '${JSON.stringify([first, second].map((id) => ({ id, time_zone: "UTC" })))}');
      ${insert(retired, first)}
      ${act(retired, first, provider, "accept", 1, 0)}
      original_fence:=public.rab_read_party_fence('${viewer}','${first}');
      INSERT INTO public.trust_restrictions(user_id,restriction_type) VALUES ('${provider}','hosting');
      IF EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory('${viewer}','${key}')->'candidates') c WHERE c->>'id'='${first}')
        THEN RAISE EXCEPTION 'restricted host appeared in search'; END IF;
      BEGIN
        PERFORM public.rab_assert_party_fence('${viewer}','${first}',original_fence);
        RAISE EXCEPTION 'stale identity evidence accepted';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'party_eligibility_changed' THEN RAISE; END IF;
      END;
      UPDATE public.trust_restrictions SET lifted_at=now() WHERE user_id='${provider}' AND restriction_type='hosting';
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${retired}' AND rab_quote_retired AND rab_accepted_version IS NULL)
        THEN RAISE EXCEPTION 'hosting restoration resurrected old consent'; END IF;
      BEGIN
        ${act(retired, first, viewer, "confirm", 1, 0)}
        RAISE EXCEPTION 'retired quote confirmed';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'stale_appointment_quote' THEN RAISE; END IF;
      END;
      ${insert(oldCatalogOffer, first)}
      ${act(oldCatalogOffer, first, provider, "accept", 1, 0)}
      UPDATE public.rab_criteria_catalog SET active=false WHERE key='lang:en';
      IF public.rab_read_inventory('${viewer}','${key}') IS NOT NULL THEN RAISE EXCEPTION 'retired criterion remained searchable'; END IF;
      UPDATE public.rab_criteria_catalog SET active=true WHERE key='lang:en';
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${oldCatalogOffer}' AND rab_quote_retired AND rab_accepted_version IS NULL)
        THEN RAISE EXCEPTION 'catalog restoration revived retired consent'; END IF;
      ${insert(booking, first)}
      IF public.rab_read_party_fence('${viewer}','${first}') IS NULL THEN RAISE EXCEPTION 'missing identity fence'; END IF;
      ${act(booking, first, provider, "accept", 1, 0)}
      ${act(booking, first, viewer, "confirm", 1, 0)}
      ${repair}
      SELECT id INTO STRICT plan FROM trip_plan_items WHERE trip_id='${trip}' AND source_id='${booking}' AND status='confirmed'
        AND privacy_scope='private' AND location_name IS NULL;
      IF public.rab_repair_trip_projection('${booking}')<>'idle' THEN RAISE EXCEPTION 'duplicate plan'; END IF;
      IF public.rab_recovery_snapshot('${other}','${booking}') IS NOT NULL THEN RAISE EXCEPTION 'traveler-only preview exposed'; END IF;
      r:=public.rab_recovery_snapshot('${viewer}','${booking}');
      IF (r->>'mode') IS DISTINCT FROM 'preview' OR
        (SELECT jsonb_agg(c->>'id') FROM jsonb_array_elements(r->'inventory'->'candidates') c) IS DISTINCT FROM '["${second}"]'::jsonb
        THEN RAISE EXCEPTION 'incorrect active preview %',r; END IF;
      BEGIN
        ${insert(offer, second, [1, 1])}
        RAISE EXCEPTION 'active assignment replaced before release';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'cannot_reissue_quote' THEN RAISE; END IF;
      END;
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${booking}' AND buddy_id='${first}'
        AND status='scheduled' AND rab_generation=1 AND reviewed_total_minor=4000)
        OR NOT EXISTS(SELECT FROM trip_plan_items WHERE id=plan AND status='confirmed' AND starts_at=to_timestamp(${start}))
        THEN RAISE EXCEPTION 'preview changed the assignment, price or itinerary'; END IF;
      BEGIN
        INSERT INTO pg_temp.rescue_fixture_policy VALUES ('fixture-market','fixture-service',1,600);
        ${act(booking, first, provider, "release", 1, 1)}
        IF NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${booking}' AND withdrawn AND generation=2 AND outcome='waiting') THEN
          RAISE EXCEPTION 'prestart release lost rescue'; END IF;
        PERFORM set_config('test.rab_clock',to_timestamp(${start}+600)::text,true);
        IF rab_expire_late_rescues()<>1 THEN RAISE EXCEPTION 'offline released appointment was not closed'; END IF;
        IF NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${booking}' AND outcome='closed' AND close_reason='cutoff_elapsed') THEN
          RAISE EXCEPTION 'offline closure lacked a reason'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      ${act(booking, first, provider, "release", 1, 1)}
      ${repair}
      IF NOT EXISTS(SELECT FROM trip_plan_items WHERE id=plan AND status='tentative' AND starts_at IS NULL)
        THEN RAISE EXCEPTION 'old assignment still on plan'; END IF;
      IF NOT EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory('${viewer}','${key}')->'candidates') c
        WHERE c->>'id'='${first}') THEN RAISE EXCEPTION 'former Buddy missing from general inventory'; END IF;
      r:=public.rab_recovery_snapshot('${viewer}','${booking}');
      IF (r->>'mode') IS DISTINCT FROM 'review' OR
        (SELECT jsonb_agg(c->>'id') FROM jsonb_array_elements(r->'inventory'->'candidates') c) IS DISTINCT FROM '["${second}"]'::jsonb
        THEN RAISE EXCEPTION 'incorrect release review %',r; END IF;
      ${insert(offer, second, [2, 2])}
      ${act(offer, second, other, "accept", 3, 2)}
      ${act(offer, second, viewer, "confirm", 3, 2)}
      ${repair}
      IF public.rab_recovery_snapshot('${viewer}','${booking}') IS DISTINCT FROM jsonb_build_object('currentOfferId','${offer}'::uuid)
        THEN RAISE EXCEPTION 'historical offer did not return current booking'; END IF;
      r:=public.rab_recovery_snapshot('${viewer}','${offer}');
      IF (r->>'mode') IS DISTINCT FROM 'preview' OR r->'inventory'->'candidates' IS DISTINCT FROM '[]'::jsonb
        THEN RAISE EXCEPTION 'assignment history lost on replacement %',r; END IF;
      IF NOT EXISTS(SELECT FROM trip_plan_items WHERE id=plan AND status='confirmed' AND starts_at=to_timestamp(${start}))
        OR (SELECT count(*) FROM trip_plan_items WHERE trip_id='${trip}' AND source_id='${booking}')<>1 THEN
        RAISE EXCEPTION 'replacement did not reuse plan item'; END IF;
    END $$;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '2040-05-01 10:00:00Z'); later bigint:=t+600;
      r jsonb; plan uuid; base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
    BEGIN
      PERFORM public.rab_ingest_inventory('${viewer}','${lateDigest}',1,1,${start},base||jsonb_build_object('start',t,'end',t+7200),
        '[{"id":"${first}","time_zone":"UTC"}]');
      PERFORM public.rab_ingest_inventory('${viewer}','${revisedDigest}',1,1,${start},base||jsonb_build_object('start',later,'end',later+3600),
        '[{"id":"${second}","time_zone":"UTC"}]');
      ${seedOffer(late, first, lateDigest, "t", 2)}
      ${act(late, first, provider, "accept", 1, 0)}
      ${act(late, first, viewer, "confirm", 1, 0)}
      PERFORM public.rab_repair_trip_projection('${late}');
      SELECT id INTO STRICT plan FROM trip_plan_items WHERE trip_id='${trip}' AND source_id='${late}';

      BEGIN
        PERFORM public.rab_report_delay('${provider}','${late}',1,0,NULL);
        RAISE EXCEPTION 'unconfigured market opened case';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_policy_unavailable' THEN RAISE; END IF; END;
      IF EXISTS(SELECT FROM rab_rescue_policies) THEN RAISE EXCEPTION 'unexpected configured policy in disposable schema'; END IF;
      INSERT INTO pg_temp.rescue_fixture_policy VALUES ('fixture-market','fixture-service',1,1800);
      PERFORM public.rab_report_delay('${provider}','${late}',1,0,NULL);
      IF public.rab_late_rescue_view('${other}','${late}') IS NOT NULL THEN RAISE EXCEPTION 'private rescue leaked'; END IF;
      r:=public.rab_late_rescue_view('${viewer}','${late}');
      IF r->>'outcome' IS DISTINCT FROM 'waiting' OR jsonb_array_length(r->'pools')<>1 OR r->>'eta' IS NOT NULL THEN RAISE EXCEPTION 'preview %',r; END IF;
      BEGIN
        ${seedOffer(stale, second, revisedDigest, "later", 1, 1, "t+60")}
        ${act(stale, second, other, "accept", 2, 2)}
        PERFORM set_config('test.rab_clock',to_timestamp(t+60)::text,true);
        BEGIN
          ${act(stale, second, viewer, "confirm", 2, 2)}
          RAISE EXCEPTION 'expired individual offer confirmed';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
        IF rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'offer closed case'; END IF;
        IF rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'offer retry closed case'; END IF;
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${stale}' AND status='expired') OR
          NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${late}' AND outcome='waiting')
          THEN RAISE EXCEPTION 'individual expiry lost'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      ${seedOffer(stale, second, revisedDigest, "later", 1, 1)}
      ${act(stale, second, other, "accept", 2, 2)}
      PERFORM public.rab_report_delay('${provider}','${late}',1,1,to_timestamp(later));
      BEGIN
        ${act(stale, second, viewer, "confirm", 2, 2)}
        RAISE EXCEPTION 'old report used';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
      BEGIN
        UPDATE rent_buddy_bookings SET status='in_progress',started_at=now() WHERE id='${late}';
        RAISE EXCEPTION 'unilateral service start';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_review_required' THEN RAISE; END IF; END;
      BEGIN
        PERFORM set_config('test.rab_clock',to_timestamp(t+1800)::text,true);
        BEGIN
          PERFORM rab_withdraw_unserved('${provider}','${late}',1,2);
          RAISE EXCEPTION 'late withdrawal changed the case';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
        PERFORM rab_close_late_rescue('${viewer}','${late}',1,2);
        IF (SELECT close_reason FROM rab_late_rescues WHERE offer_id='${late}') IS DISTINCT FROM 'cutoff_elapsed'
          THEN RAISE EXCEPTION 'cutoff misattributed to traveler'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      -- Exercise expiry and its retry in a savepoint, then test replacement on the same fixture.
      BEGIN
        PERFORM set_config('test.rab_clock',to_timestamp(t+1799)::text,true);
        IF rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'closed before cutoff'; END IF;
        PERFORM set_config('test.rab_clock',to_timestamp(t+1800)::text,true);
        IF rab_expire_late_rescues()<>1 OR rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'duplicate cutoff'; END IF;
        PERFORM set_config('test.rab_clock',to_timestamp(t+1801)::text,true);
        IF rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'repeated offline closure'; END IF;
        IF NOT EXISTS(SELECT FROM trip_plan_items WHERE source_id='${booking}' AND status='confirmed' AND starts_at=to_timestamp(${start})) OR
          NOT EXISTS(SELECT FROM rab_action_receipts WHERE booking_id='${booking}' AND action='confirm' AND buddy_id='${first}') OR
          NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${offer}' AND status='scheduled' AND buddy_id='${second}')
          THEN RAISE EXCEPTION 'cutoff changed another date or historical receipt'; END IF;
        IF (SELECT finance_state FROM rab_late_rescues WHERE offer_id='${late}') IS DISTINCT FROM 'released' THEN RAISE EXCEPTION 'unpaid refund'; END IF;
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${late}' AND status='cancelled' AND started_at IS NULL) THEN RAISE EXCEPTION 'cutoff failed'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        UPDATE rent_buddy_bookings SET cash_balance_confirmed_by_traveler=true WHERE id='${late}';
        PERFORM rab_close_late_rescue('${viewer}','${late}',1,2);
        PERFORM rab_close_late_rescue('${viewer}','${late}',1,2);
        IF (SELECT finance_state FROM rab_late_rescues WHERE offer_id='${late}') IS DISTINCT FROM 'cash_review' THEN RAISE EXCEPTION 'cash agreement inferred'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        PERFORM public.payment_account_ensure('{"owner_kind":"user","profile_id":"${provider}","account_type":"user_payable","currency":"USD"}');
        INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,
          recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
          commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
          SELECT gen_random_uuid(),'${late}',1,'stripe','rescue-test','fixture',id,'direct','succeeded','USD',8000,8000,0,0,0,
          800,0,0,1000,'fixture','none','PT','PT',8000 FROM public.payment_parties WHERE profile_id='${provider}' LIMIT 1;
        IF NOT FOUND THEN RAISE EXCEPTION 'missing payment party fixture'; END IF;
        BEGIN
          UPDATE rent_buddy_booking_payments SET state='failed',provider_cancel_owed=true WHERE booking_id='${late}';
          PERFORM rab_close_late_rescue('${viewer}','${late}',1,2);
          IF rab_claim_rescue_finance()->>'state' IS DISTINCT FROM 'reconcile' THEN RAISE EXCEPTION 'unconfirmed release reported'; END IF;
          UPDATE rent_buddy_booking_payments SET state='canceled',provider_cancel_owed=false WHERE booking_id='${late}';
          IF rab_claim_rescue_finance()->>'state' IS DISTINCT FROM 'released' THEN RAISE EXCEPTION 'confirmed release lost'; END IF;
          RAISE EXCEPTION USING ERRCODE='ZX002';
        EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL; END;
        PERFORM rab_close_late_rescue('${viewer}','${late}',1,2);
        r:=rab_claim_rescue_finance();
        IF r->>'state' IS DISTINCT FROM 'reconcile' THEN RAISE EXCEPTION 'capture failed to enter finance queue %',r; END IF;
        INSERT INTO rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role)
          SELECT gen_random_uuid(),id,'stripe','fixture-refund','pending','service_unavailable',8000,'USD',true,'admin'
          FROM rent_buddy_booking_payments WHERE booking_id='${late}';
        IF rab_late_rescue_view('${viewer}','${late}')->>'financeState' IS DISTINCT FROM 'requested' THEN RAISE EXCEPTION 'pending refund lost'; END IF;
        UPDATE rent_buddy_payment_refunds SET state='succeeded' WHERE idempotency_key='fixture-refund';
        IF rab_late_rescue_view('${viewer}','${late}')->>'financeState' IS DISTINCT FROM 'requested' THEN RAISE EXCEPTION 'refund bypassed settlement'; END IF;
        UPDATE rent_buddy_booking_payments SET state='refunded',amount_refunded_minor=8000 WHERE booking_id='${late}';
        r:=rab_claim_rescue_finance();
        IF r->>'state' IS DISTINCT FROM 'refunded' OR rab_claim_rescue_finance() IS NOT NULL THEN RAISE EXCEPTION 'refund settlement %',r; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        PERFORM rab_shorten_rescue('${viewer}','${late}',1,2,to_timestamp(t+500));
        r:=rab_late_rescue_view('${viewer}','${late}');
        IF (r->>'cutoff')::timestamptz<>to_timestamp(t+500) OR jsonb_array_length(r->'pools')<>0 THEN RAISE EXCEPTION 'hard return failed'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        PERFORM rab_withdraw_unserved('${provider}','${late}',1,2);
        PERFORM rab_withdraw_unserved('${provider}','${late}',1,2);
        IF NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${late}' AND withdrawn AND generation=2 AND revision=3 AND outcome='waiting') THEN RAISE EXCEPTION 'withdrawal lost rescue'; END IF;
        PERFORM rab_close_late_rescue('${viewer}','${late}',2,3);
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        r:=public.rab_meetup_terms('${viewer}','${late}',1,2,7200,8000,NULL);
        PERFORM set_config('test.rab_clock',to_timestamp(t+1)::text,true);
        BEGIN
          PERFORM public.rab_meetup_terms('${provider}','${late}',1,2,7200,8000,r->>'code');
          RAISE EXCEPTION 'full service overflowed firm return';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'duration_no_longer_fits' THEN RAISE; END IF; END;
        r:=public.rab_meetup_terms('${viewer}','${late}',1,2,3600,8000,NULL);
        IF r->>'code' IS NULL THEN RAISE EXCEPTION 'no private code'; END IF;
        IF public.rab_meetup_summary('${provider}','${late}') ? 'code' THEN RAISE EXCEPTION 'code leaked'; END IF;
        IF public.rab_meetup_terms('${provider}','${late}',1,2,3600,8000,'XXXXXXXXXXXX')->>'error' IS DISTINCT FROM 'invalid_meetup_code' THEN RAISE EXCEPTION 'invalid code accepted'; END IF;
        PERFORM public.rab_meetup_terms('${provider}','${late}',1,2,3600,8000,r->>'code');
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${late}' AND status='in_progress' AND started_at=public.rab_rescue_now()) THEN RAISE EXCEPTION 'paid clock missing'; END IF;
        PERFORM set_config('test.rab_clock',to_timestamp(t+1801)::text,true);
        IF public.rab_expire_late_rescues()<>0 THEN RAISE EXCEPTION 'served work expired'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      ${seedOffer(revised, second, revisedDigest, "later", 1, 2)}
      ${act(revised, second, other, "accept", 2, 2)}
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${late}' AND status='scheduled' AND rab_generation=1) THEN RAISE EXCEPTION 'early replacement'; END IF;
      ${act(revised, second, viewer, "confirm", 2, 2)}
      ${act(revised, second, viewer, "confirm", 2, 2)}
      IF NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${late}' AND outcome='replaced' AND successor='${revised}') THEN RAISE EXCEPTION 'replacement missing'; END IF;
      IF (SELECT count(*) FROM rent_buddy_bookings WHERE rab_request_id='${late}' AND status='scheduled')<>1 THEN RAISE EXCEPTION 'duplicate assignment'; END IF;
      PERFORM public.rab_repair_trip_projection('${late}');
      IF NOT EXISTS(SELECT FROM trip_plan_items WHERE id=plan AND starts_at=to_timestamp(later) AND ends_at=to_timestamp(later+3600))
        THEN RAISE EXCEPTION 'changed itinerary identity or duration'; END IF;
    END $$;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '2040-07-01 10:00Z');
      base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
      v jsonb; decision jsonb; otp jsonb; saved jsonb; token text; item uuid; checks integer;
    BEGIN
      PERFORM set_config('test.rab_clock',to_timestamp(t)::text,true);
      ${publishSlot("c",first,"t",2)}
      ${publishSlot("d",second,"t+1800",1)}
      ${seedOffer(handOld,first,"c".repeat(64),"t",2)}
      ${act(handOld,first,provider,"accept",1,0)}
      ${act(handOld,first,viewer,"confirm",1,0)}
      PERFORM rab_repair_trip_projection('${handOld}');
      SELECT plan_item_id INTO STRICT item FROM rab_trip_projections WHERE request_id='${handOld}';
      DELETE FROM pg_temp.rescue_fixture_policy;
      otp:=rab_meetup_terms('${viewer}','${handOld}',1,0,7200,8000,NULL);
      PERFORM rab_meetup_terms('${provider}','${handOld}',1,0,7200,8000,otp->>'code');
      INSERT INTO message_threads(id,created_by) VALUES('${handOld}','${viewer}');
      INSERT INTO message_thread_members(thread_id,user_id) VALUES('${handOld}','${provider}');
      UPDATE rent_buddy_bookings SET telegraph_thread_id='${handOld}' WHERE id='${handOld}';
      ${seedOffer(handNew,second,"d".repeat(64),"t+1800",1)}
      PERFORM rab_plan_create('${viewer}','${handPlan}','handoff','${handOld}',ARRAY['${handNew}'::uuid],2000);
      PERFORM rab_plan_create('${viewer}','${handPlan}','handoff','${handOld}',ARRAY['${handNew}'::uuid],2000);
      IF (SELECT count(*) FROM rab_appointment_notices WHERE action='handoff/${handPlan}/review')<>2 THEN RAISE EXCEPTION 'participants did not each get one review link'; END IF;
      IF NOT EXISTS(SELECT FROM rab_claim_appointment_notices('${handOld}') n WHERE n.action='handoff_review' AND n.current AND n.recipient='${provider}') THEN RAISE EXCEPTION 'missing outgoing notice'; END IF;
      IF rab_plan_view(gen_random_uuid(),'${handPlan}') IS NOT NULL THEN RAISE EXCEPTION 'plan leaked'; END IF;
      BEGIN
        ${act(handNew,second,other,"accept",1,0)}
        RAISE EXCEPTION 'generic incoming consent';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'handoff_review_required' THEN RAISE; END IF; END;
      v:=rab_plan_view('${provider}','${handPlan}');
      PERFORM rab_plan_outgoing_agree('${provider}','${handPlan}',v->>'token');
      v:=rab_plan_view('${other}','${handPlan}');
      PERFORM rab_plan_accept('${other}','${handPlan}',v->>'token',${proof(second)});
      IF (rab_plan_accept('${other}','${handPlan}',v->>'token','{}')->>'replayed') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'incoming duplicate lost receipt'; END IF;
      BEGIN
        ${act(handNew,second,viewer,"confirm",1,0)}
        RAISE EXCEPTION 'generic handoff confirm';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_consent_required' THEN RAISE; END IF; END;
      IF NOT EXISTS(SELECT FROM rab_claim_appointment_notices('${handNew}') n WHERE n.action='handoff_review' AND n.current AND n.recipient='${viewer}')
        THEN RAISE EXCEPTION 'missing decision notice'; END IF;
      token:=rab_plan_view('${viewer}','${handPlan}')->>'token';
      decision:=rab_plan_confirm('${viewer}','${handPlan}',token,ARRAY['${handNew}'::uuid],6000,jsonb_build_object('${handNew}',${proof(second)}));
      IF decision<>rab_plan_confirm('${viewer}','${handPlan}',token,ARRAY['${handNew}'::uuid],6000,'{}') THEN RAISE EXCEPTION 'handoff replay changed'; END IF;
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handOld}' AND status='in_progress') THEN RAISE EXCEPTION 'outgoing ended early'; END IF;
      IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND rab_settlement_hold AND status='scheduled') THEN RAISE EXCEPTION 'incoming not reserved'; END IF;
      PERFORM public.payment_account_ensure('{"owner_kind":"user","profile_id":"${provider}","account_type":"user_payable","currency":"USD"}');
      ${capture(handOld,8000,"original-capture")}
      BEGIN
        ${capture(handNew,4000,"reserved-capture")}
        RAISE EXCEPTION 'charged unverified incoming';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'segment_payment_review_required' THEN RAISE; END IF; END;
      PERFORM set_config('test.rab_clock',to_timestamp(t+1800)::text,true);
      BEGIN
        UPDATE rent_buddy_bookings SET started_at=to_timestamp(t+1800),status='in_progress' WHERE id='${handNew}';
        RAISE EXCEPTION 'unverified transfer';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT IN ('handoff_meetup_required','meetup_review_required') THEN RAISE; END IF; END;
      -- The old credential belongs to the prior booking. Safety exit remains available even after all three agreements.
      otp:=rab_meetup_terms('${viewer}','${handNew}',1,0,3600,4000,NULL);
      IF rab_meetup_terms('${other}','${handNew}',1,0,3600,4000,'not-the-code')->>'error' IS DISTINCT FROM 'invalid_meetup_code' THEN RAISE EXCEPTION 'wrong credential'; END IF;
      BEGIN
        UPDATE rent_buddy_bookings SET status='completed_pending_traveler_confirmation',safety_status='emergency',completed_at=to_timestamp(t+1800) WHERE id='${handOld}';
        IF (SELECT state FROM rab_service_plans WHERE id='${handPlan}')<>'void' OR
          NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND status='cancelled' AND started_at IS NULL) OR
          NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handOld}' AND reason='early_exit' AND agreed_minor IS NULL) THEN RAISE EXCEPTION 'unsafe exit lost or successor active'; END IF;
        IF NOT EXISTS(SELECT FROM message_thread_members WHERE thread_id='${handOld}' AND user_id='${provider}' AND left_at=to_timestamp(t+1800)) THEN RAISE EXCEPTION 'thread not revoked on exit'; END IF;
        BEGIN
          PERFORM rab_meetup_terms('${other}','${handNew}',1,0,3600,4000,otp->>'code');
          RAISE EXCEPTION 'exit credential replay started work';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        PERFORM set_config('test.rab_clock',to_timestamp(t+5400)::text,true);
        IF rab_expire_service_plans()<>1 THEN RAISE EXCEPTION 'missed handoff did not close'; END IF;
        IF rab_expire_service_plans()<>0 THEN RAISE EXCEPTION 'missed handoff repeated'; END IF;
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handOld}' AND status='in_progress') THEN RAISE EXCEPTION 'missed handoff ended incumbent'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      PERFORM rab_meetup_terms('${other}','${handNew}',1,0,3600,4000,otp->>'code');
      PERFORM rab_meetup_terms('${other}','${handNew}',1,0,3600,4000,otp->>'code');
      IF NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handOld}' AND buddy_id='${first}' AND began_at=to_timestamp(t) AND ended_at=to_timestamp(t+1800) AND agreed_minor=2000) OR
        NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND buddy_id='${second}' AND status='in_progress' AND started_at=to_timestamp(t+1800) AND NOT rab_settlement_hold) OR
        NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handOld}' AND status='completed' AND rab_settlement_hold AND reviewed_total_minor=8000) THEN RAISE EXCEPTION 'segment ownership, clock or money wrong'; END IF;
      IF NOT EXISTS(SELECT FROM message_thread_members WHERE thread_id='${handOld}' AND user_id='${provider}' AND left_at=to_timestamp(t+1800)) THEN RAISE EXCEPTION 'thread not revoked on transfer'; END IF;
      BEGIN
        UPDATE rent_buddy_bookings SET cash_balance_confirmed_by_buddy=true WHERE id='${handOld}';
        RAISE EXCEPTION 'cash assumed after transfer';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'segment_payment_review_required' THEN RAISE; END IF; END;
      IF NOT EXISTS(SELECT FROM rent_buddy_booking_payments WHERE booking_id='${handOld}' AND state='succeeded' AND amount_captured_minor=8000)
        OR EXISTS(SELECT FROM rent_buddy_booking_payments WHERE booking_id='${handNew}') THEN RAISE EXCEPTION 'settlement history corrupted'; END IF;
      IF jsonb_array_length(rab_plan_view('${provider}','${handPlan}')->'occurrences')<>1 THEN RAISE EXCEPTION 'outgoing still sees successor activity'; END IF;
      PERFORM rab_repair_trip_projection('${handOld}');
      IF NOT EXISTS(SELECT FROM trip_plan_items WHERE id=item AND ends_at=to_timestamp(t+1800)) THEN RAISE EXCEPTION 'old Trips item still includes remaining service'; END IF;
      BEGIN
        PERFORM set_config('test.rab_clock',to_timestamp(t+2700)::text,true);
        UPDATE rent_buddy_bookings SET status='completed',completed_at=rab_rescue_now() WHERE id='${handNew}';
        IF NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handNew}' AND reason='early_exit' AND agreed_minor IS NULL AND ended_at-began_at=interval '15 minutes')
          OR NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND rab_settlement_hold) THEN RAISE EXCEPTION 'short service settled at full price'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      PERFORM set_config('test.rab_clock',to_timestamp(t+5400)::text,true);
      UPDATE rent_buddy_bookings SET status='completed',completed_at=rab_rescue_now() WHERE id='${handNew}';
      IF NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handNew}' AND buddy_id='${second}' AND agreed_minor=4000) THEN RAISE EXCEPTION 'incoming segment missing'; END IF;

      -- Three exact dates. The middle date becomes unavailable after review.
      ${publishSlot("1",first,"t+86400",1)}
      ${publishSlot("2",second,"t+172800",1)}
      ${publishSlot("3",first,"t+259200",1)}
      ${seedOffer(dayOne,first,"1".repeat(64),"t+86400",1)}
      ${seedOffer(dayTwo,second,"2".repeat(64),"t+172800",1)}
      ${seedOffer(dayThree,first,"3".repeat(64),"t+259200",1)}
      ${act(dayOne,first,provider,"accept",1,0)}
      ${act(dayTwo,second,other,"accept",1,0)}
      ${act(dayThree,first,provider,"accept",1,0)}
      ${act(dayThree,first,viewer,"confirm",1,0)}
      PERFORM rab_repair_trip_projection('${dayThree}');
      SELECT plan_item_id INTO STRICT item FROM rab_trip_projections WHERE request_id='${dayThree}';
      PERFORM rab_plan_create('${viewer}','${series}','series','${dayOne}',ARRAY['${dayTwo}'::uuid,'${dayThree}'::uuid],NULL);
      token:=rab_plan_view('${viewer}','${series}')->>'token';
      IF rab_plan_view('${other}','${series}') IS NOT NULL THEN RAISE EXCEPTION 'provider saw multi-date itinerary'; END IF;
      BEGIN
        ${seedOffer(successor,first,"1".repeat(64),"t+86400",1).replace("rab_rescue_of,rab_rescue_revision","rab_supersedes,rab_expected_quote,rab_expected_generation").replace("NULL,NULL);", "'"+dayOne+"',1,0);")}
        ${act(successor,first,provider,"accept",2,0)}
        BEGIN
          ${act(successor,first,viewer,"confirm",2,0)}
          RAISE EXCEPTION 'reissued date escaped plan';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_consent_required' THEN RAISE; END IF; END;
        v:=rab_plan_view('${viewer}','${series}');
        PERFORM rab_plan_confirm('${viewer}','${series}',v->>'token',ARRAY['${successor}'::uuid,'${dayThree}'::uuid],8000,jsonb_build_object('${successor}',${proof(first)}));
        IF (SELECT status FROM rent_buddy_bookings WHERE id='${successor}')<>'scheduled' THEN RAISE EXCEPTION 'reissued date could not be approved'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      ${seedOffer(conflict,second,"2".repeat(64),"t+172800",1)}
      ${act(conflict,second,other,"accept",1,0)}
      ${act(conflict,second,viewer,"confirm",1,0)}
      v:=rab_plan_view('${viewer}','${series}');
      IF v->>'token'=token OR NOT EXISTS(SELECT FROM jsonb_array_elements(v->'occurrences') r WHERE r->>'id'='${dayTwo}' AND r->>'reason'='schedule_or_inventory_changed') THEN RAISE EXCEPTION 'conflict absent %',v; END IF;
      BEGIN
        PERFORM rab_plan_confirm('${viewer}','${series}',token,ARRAY['${dayOne}'::uuid,'${dayThree}'::uuid],8000,'{}');
        RAISE EXCEPTION 'stale series accepted';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_changed' THEN RAISE; END IF; END;
      token:=v->>'token';
      BEGIN
        PERFORM rab_plan_confirm('${viewer}','${series}',token,ARRAY['${dayOne}'::uuid,'${dayThree}'::uuid],12000,'{}');
        RAISE EXCEPTION 'wrong partial price';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_price_changed' THEN RAISE; END IF; END;
      BEGIN
        PERFORM rab_plan_confirm('${viewer}','${series}',token,ARRAY['${dayOne}'::uuid,'${dayThree}'::uuid],8000,'{}');
        RAISE EXCEPTION 'partial without proof';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'inventory_refresh_required' THEN RAISE; END IF; END;
      IF EXISTS(SELECT FROM rab_plan_receipts WHERE plan_id='${series}') OR (SELECT status FROM rent_buddy_bookings WHERE id='${dayTwo}')<>'requested' THEN RAISE EXCEPTION 'partial failure mutated other date'; END IF;
      saved:=rab_plan_confirm('${viewer}','${series}',token,ARRAY['${dayOne}'::uuid,'${dayThree}'::uuid],8000,jsonb_build_object('${dayOne}',${proof(first)}));
      IF EXISTS(SELECT FROM rab_action_receipts WHERE booking_id='${dayTwo}' AND action='confirm') OR
        NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${dayTwo}' AND status='cancelled_by_traveler') OR
        NOT EXISTS(SELECT FROM trip_plan_items WHERE id=item AND starts_at=to_timestamp(t+259200)) THEN RAISE EXCEPTION 'unaccepted date billed or third date altered'; END IF;
      BEGIN
        ${capture(dayTwo,4000,"omitted-date")}
        RAISE EXCEPTION 'charged omitted date';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'appointment_payment_review_required' THEN RAISE; END IF; END;
      ${act(dayOne,first,provider,"release",1,1)}
      v:=rab_plan_view('${viewer}','${series}');
      PERFORM rab_plan_confirm('${viewer}','${series}',v->>'token',ARRAY['${dayThree}'::uuid],4000,'{}');
      IF saved<>rab_plan_confirm('${viewer}','${series}',token,ARRAY['${dayOne}'::uuid,'${dayThree}'::uuid],8000,'{}')
        OR (SELECT count(*) FROM rab_plan_receipts WHERE plan_id='${series}')<>2 THEN RAISE EXCEPTION 'historical partial receipt overwritten'; END IF;
      IF jsonb_array_length(rab_plan_view('${viewer}','${series}')->'history')<>2 THEN RAISE EXCEPTION 'decision history unavailable'; END IF;
      PERFORM set_config('test.rab_clock',to_timestamp(t+259200)::text,true);
      otp:=rab_meetup_terms('${viewer}','${dayThree}',1,0,3600,4000,NULL);
      PERFORM rab_meetup_terms('${provider}','${dayThree}',1,0,3600,4000,otp->>'code');
      PERFORM set_config('test.rab_clock',to_timestamp(t+260280)::text,true);
      UPDATE rent_buddy_bookings SET status='completed_pending_traveler_confirmation',safety_status='emergency',completed_at=rab_rescue_now() WHERE id='${dayThree}';
      v:=rab_plan_view('${viewer}','${series}');
      decision:=rab_plan_confirm('${viewer}','${series}',v->>'token',ARRAY['${dayThree}'::uuid],0,'{}');
      IF decision->'pendingSettlement'<>jsonb_build_array('${dayThree}'::text) OR NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${dayThree}' AND ended_at-began_at=interval '18 minutes' AND agreed_minor IS NULL) THEN RAISE EXCEPTION 'uncertain delivered amount treated as settled'; END IF;
      IF EXISTS(SELECT FROM rab_rescue_policies) THEN RAISE EXCEPTION 'live policy configured'; END IF;
    END $$;
    ROLLBACK;`);
    assert.equal(result.status, 0, result.stderr);
  },
);
