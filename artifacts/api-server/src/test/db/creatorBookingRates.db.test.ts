import { pr827Root } from "./replayHistory.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { HAVE_DB, psql } from "./localDb.js";

// A transaction-local fixture exercises catalog privileges, roles, publication,
// and the same booking insert used by both direct and accepted-offer writers.
test("two designated signers publish effective rates; admitted bookings retain their edition", { skip: !HAVE_DB || !pr827Root }, () => {
  const outcome = psql(`
    BEGIN;
    SET LOCAL plpgsql.check_asserts = on;
    -- Different service days keep the release overlap constraint in force.
    CREATE TEMP SEQUENCE booking_days START 7 INCREMENT 2;
    CREATE FUNCTION pg_temp.assert_launch_booking(booking uuid,buddy uuid,traveler uuid) RETURNS void LANGUAGE plpgsql AS $check$
    DECLARE terms jsonb;
    BEGIN
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,group_size,city,category,payment_mode,total_usd,deposit_usd,cash_balance_usd,status,country_code,booking_rate_terms)
        VALUES(booking,buddy,traveler,current_date+nextval('pg_temp.booking_days')::int,1,1,'Miami','local_tour','full_in_app',40,40,0,'confirmed','US','{"version":"unapproved"}') RETURNING booking_rate_terms INTO terms;
      ASSERT terms = public.published_creator_booking_rates()->'launchBaseline';
      ASSERT terms->>'kind'='owner_launch' AND terms->>'version'='owner-launch/v1' AND terms->>'buddyCommissionBps'='1000'
        AND terms->>'launchCashShareBps'='0' AND terms->>'referralNetCommissionBps'='0' AND terms->'effectiveFrom'='null'::jsonb;
    END $check$;
    DO $fixture$
    DECLARE
      approver uuid:=gen_random_uuid(); publisher uuid:=gen_random_uuid(); other_admin uuid:=gen_random_uuid();
      traveler uuid:=gen_random_uuid(); buddy uuid:=gen_random_uuid(); pilot uuid:=gen_random_uuid(); launch uuid:=gen_random_uuid();
      old_id uuid:=gen_random_uuid(); next_id uuid:=gen_random_uuid(); early_id uuid:=gen_random_uuid();
      later timestamptz:=clock_timestamp()+interval '1 hour'; first timestamptz; uid uuid;
    BEGIN
      FOREACH uid IN ARRAY ARRAY[approver,publisher,other_admin,traveler] LOOP
        INSERT INTO auth.users(id) VALUES(uid);
        INSERT INTO public.profiles(id,handle,name,role,account_status) VALUES(uid,'qa'||left(uid::text,8),'Synthetic rates',
          CASE WHEN uid=traveler THEN 'user' ELSE 'admin' END,'active');
      END LOOP;
      INSERT INTO public.creator_rate_authorities VALUES(approver,'approve'),(publisher,'publish'),(publisher,'approve');
      INSERT INTO public.rent_buddy_profiles(id,user_id,city) VALUES(buddy,other_admin,'Miami');
      ASSERT NOT has_table_privilege('service_role','public.creator_rule_versions','INSERT');
      ASSERT NOT has_table_privilege('authenticated','public.creator_rate_authorities','INSERT');
      ASSERT NOT has_table_privilege('service_role','public.creator_booking_rate_editions','UPDATE');
      ASSERT NOT has_function_privilege('authenticated','public.manage_creator_booking_rate(uuid,text,uuid,timestamptz,text)','EXECUTE');
      ASSERT NOT has_table_privilege('authenticated','public.verified_booking_referral_rate_terms','SELECT');
      UPDATE public.feature_flags SET enabled=false WHERE flag='creator_booking_rate_publication';
      ASSERT public.published_creator_booking_rates() IS NULL;
      ASSERT public.manage_creator_booking_rate(approver,'approve',pilot,later,'referral_pilot')->>'status'='disabled';
      UPDATE public.feature_flags SET enabled=true WHERE flag='creator_booking_rate_publication';
      PERFORM pg_temp.assert_launch_booking(gen_random_uuid(),buddy,traveler);
      ASSERT public.manage_creator_booking_rate(other_admin,'approve',pilot,later,'referral_pilot')->>'status'='forbidden';
      ASSERT public.manage_creator_booking_rate(approver,'approve',pilot,clock_timestamp()-interval '1 hour','referral_pilot')->>'status'='effective_date_passed';
      ASSERT public.manage_creator_booking_rate(publisher,'approve',launch,later,'launch')->>'status'='ok';
      ASSERT public.manage_creator_booking_rate(publisher,'publish',launch,NULL,NULL)->>'status'='different_signer_required';
      first:=clock_timestamp()+interval '2 seconds';
      ASSERT public.manage_creator_booking_rate(approver,'approve',pilot,first,'referral_pilot')->>'status'='ok';
      ASSERT public.manage_creator_booking_rate(approver,'approve',pilot,first,'launch')->>'status'='conflict';
      ASSERT public.published_creator_booking_rates()->'rates'='[]'::jsonb;
      PERFORM pg_temp.assert_launch_booking(gen_random_uuid(),buddy,traveler);
      DELETE FROM public.creator_rate_authorities WHERE user_id=approver AND authority='approve';
      ASSERT public.manage_creator_booking_rate(publisher,'publish',pilot,NULL,NULL)->>'status'='approval_revoked';
      INSERT INTO public.creator_rate_authorities VALUES(approver,'approve');
      ASSERT public.manage_creator_booking_rate(publisher,'publish',pilot,NULL,NULL)->>'status'='ok';
      ASSERT public.manage_creator_booking_rate(publisher,'publish',pilot,NULL,NULL)->>'status'='ok';
      ASSERT public.published_creator_booking_rates()->'rates'->0->>'version'=pilot::text;
      ASSERT (SELECT count(*) FROM public.creator_rule_versions WHERE params->>'booking_rate_id'=pilot::text AND params->>'creator_share_ppm'='0')=4;
      early_id:=gen_random_uuid();
      PERFORM pg_temp.assert_launch_booking(early_id,buddy,traveler);
      -- Separate SQL statements below distinguish admission time from any
      -- caller-supplied historical created_at value.
      PERFORM set_config('qa.rate_fixture',jsonb_build_object('buddy',buddy,'traveler',traveler,'pilot',pilot,'old',old_id,'next',next_id)::text,true);
    END $fixture$;
    SELECT pg_sleep(2.01);
    DO $book$
    DECLARE f jsonb:=current_setting('qa.rate_fixture')::jsonb; t jsonb; denied boolean:=false; party uuid; payment uuid:=gen_random_uuid();
    BEGIN
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,group_size,city,category,payment_mode,total_usd,deposit_usd,cash_balance_usd,status,country_code,created_at)
        VALUES((f->>'old')::uuid,(f->>'buddy')::uuid,(f->>'traveler')::uuid,current_date+13,1,1,'Miami','local_tour','full_in_app',40,40,0,'confirmed','US',now()-interval '1 day') RETURNING booking_rate_terms INTO t;
      ASSERT t->>'version'=f->>'pilot' AND t->>'buddyCommissionBps'='1000' AND t->>'referralNetCommissionBps'='2000';
      ASSERT NOT EXISTS(SELECT FROM public.verified_booking_referral_rate_terms WHERE booking_id=(f->>'old')::uuid);
      INSERT INTO public.payment_parties(kind,profile_id) VALUES('user',(f->>'traveler')::uuid) RETURNING id INTO party;
      BEGIN
        INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,
          charge_model,state,intent_state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,
          platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market)
          VALUES(payment,(f->>'old')::uuid,1,'fake',payment::text,'synthetic',party,'destination','processing','processing','USD',
            1000,1000,0,0,0,100,0,0,1000,'legacy-quote','none','US','US');
      EXCEPTION WHEN check_violation THEN denied:=true; END;
      ASSERT denied AND NOT EXISTS(SELECT FROM public.rent_buddy_booking_payments WHERE id=payment);
      denied:=false;
      UPDATE public.feature_flags SET enabled=false WHERE flag='creator_booking_rate_publication';
      BEGIN UPDATE public.rent_buddy_bookings SET booking_rate_terms=NULL WHERE id=(f->>'old')::uuid;
      EXCEPTION WHEN check_violation THEN denied:=true; END;
      ASSERT denied;
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,group_size,city,category,payment_mode,total_usd,deposit_usd,cash_balance_usd,status,country_code)
        VALUES((f->>'next')::uuid,(f->>'buddy')::uuid,(f->>'traveler')::uuid,current_date+15,1,1,'Miami','local_tour','full_in_app',40,40,0,'confirmed','US');
      ASSERT (SELECT booking_rate_terms IS NULL FROM public.rent_buddy_bookings WHERE id=(f->>'next')::uuid);
    END $book$;
    ROLLBACK;
  `);
  assert.equal(outcome.status, 0, outcome.stderr);
});
