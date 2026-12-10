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
    const start = Math.floor(Date.now() / 86400000 + 10) * 86400 + 36000;
    const facts = {
      market: "Lisbon",
      services: ["city"],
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
        destination_city: "Lisbon",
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
    VALUES ('${id}','${buddy}','${viewer}','${trip}','Lisbon','city',to_timestamp(${start})::date,'10:00',1,1,40,
      0,40,'requested',4000,to_timestamp(${start}),'UTC','Station','${key}',1,1,1,public.rab_read_party_fence('${viewer}','${buddy}'),${start},to_timestamp(${start}),
      ${prior ? "'" + booking + "'," + prior.join(",") : "NULL,NULL,NULL"});`;
    const act = (id: string, buddy: string, actor: string, kind: string, v: number, g: number) =>
      `PERFORM public.rab_quote_action('${actor}','${id}','${buddy}',${v},${g},'${kind}','${id}-${kind}',1,${start},1,public.rab_read_party_fence('${viewer}','${buddy}'));`;
    const repair = `state:=public.rab_repair_trip_projection('${booking}'); IF state<>'applied' THEN
    RAISE EXCEPTION 'projection returned %, error %',state,(SELECT last_error FROM rab_trip_projections WHERE request_id='${booking}'); END IF;`;
    const result = psql(`BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    INSERT INTO auth.users(id,email) VALUES ${[viewer, provider, other].map((id) => `('${id}','${id}@example.invalid')`).join(",")};
    INSERT INTO public.profiles(id,handle,name) VALUES ${[viewer, provider, other].map((id) => `('${id}','rab_${id.slice(0, 8)}','Local fixture')`).join(",")};
    UPDATE public.profiles SET verification_level='id_verified' WHERE id IN ('${provider}','${other}');
    INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18)
      VALUES ('${provider}','stripe','live','verified',true),('${other}','stripe','live','verified',true);
    UPDATE public.feature_flags SET enabled=true WHERE flag='trip_kernel_enabled';
    SET LOCAL ROLE service_role;
    DO $$ DECLARE r jsonb; original_fence jsonb; state text; plan uuid; BEGIN
      r:=public.trip_kernel_execute('${JSON.stringify(tripCommand)}'); IF (r->>'ok') IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'create trip %',r; END IF;
      INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
        VALUES ('${first}','${provider}','Lisbon','active',true,'active',40,false),('${second}','${other}','Lisbon','active',true,'active',40,false);
      PERFORM public.rab_publish_provider('${first}',1,1,${start},'${JSON.stringify(facts)}');
      PERFORM public.rab_publish_provider('${second}',1,1,${start},'${JSON.stringify(facts)}');
      PERFORM public.rab_ingest_inventory('${viewer}','${key}',1,1,${start},
        '{"market":"Lisbon","service":"city","start":${start},"end":${start + 3600},"required":{},"preferred":{"lang:en":1}}',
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
    ROLLBACK;`);
    assert.equal(result.status, 0, result.stderr);
  },
);
