import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { it } from "node:test";
import { paymentLedgerAdapterWith } from "../../services/payments/bookingPayments/ledgerAdapter.js";
import { planPaymentPostings, type LedgerPosting } from "../../services/payments/bookingPayments/ledgerPostings.js";
import { command, HAVE_DB, jsonLiteral, psql } from "./localDb.ts";

// Use the payment adapter's normal transaction payload. Resolve its generated
// account IDs in the same rollback transaction as the two booked occurrences.
async function ledgerSql(postings: LedgerPosting[], profile: string) {
  const accounts = new Map<string,string>();
  const statements: string[]=[];
  const adapter=paymentLedgerAdapterWith({
    async rpc(name:string,{p}:{p:Record<string,unknown>}) {
      if(name==='payment_account_ensure'){
        const key=JSON.stringify(p);
        const id=accounts.get(key) ?? randomUUID();
        accounts.set(key,id);
        return {data:{account_id:id,party_id:id},error:null};
      }
      assert.equal(name,'payment_post_transaction');
      let expression=jsonLiteral(p)+'::text';
      for(const [request,id] of accounts){
        expression=`replace(${expression},'${id}',public.payment_account_ensure(${jsonLiteral(JSON.parse(request))})->>'account_id')`;
      }
      statements.push(`PERFORM public.payment_post_transaction((${expression})::jsonb);`);
      return {data:{transaction_id:randomUUID(),balances:[]},error:null};
    },
  },{
    userAccount:async()=>({ok:true,accountId:null}),profileForParty:async()=>({ok:true,profileId:profile}),
  });
  for(const posting of postings) assert.equal((await adapter.post(posting)).ok,true);
  return statements.join('\n');
}

it(
  "projects a real RAB receipt through the Trips kernel and reuses its plan item on recovery",
  {
    skip: !HAVE_DB && "requires a disposable schema from scripts/local-db",
  },
  async (test) => {
    const [viewer, provider, other, first, second, trip, booking, offer, retired, oldCatalogOffer] =
      Array.from({ length: 10 }, () => randomUUID());
    const key = "e".repeat(64);
    const policy = JSON.parse(readFileSync(new URL("../../../../../docs/qualification/rab/policy-fixtures.json", import.meta.url), "utf8"));
    assert.equal(policy.tier, "fixture-only");
    assert.equal(policy.approval, null);
    assert.equal(policy.review.releaseOnPair, false);
    const YEAR = new Date().getUTCFullYear() + 14, start = Date.UTC(YEAR + 1, 4, 1, 10) / 1000; // the clock that the SQL sets starts in YEAR, and the real one must not get there
    const ahead = (date: string) => date.replace(/^\d{4}/, (year) => String(Number(year) - 2040 + YEAR)); // the policy file names 2040 for YEAR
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
      predecessor = booking,
      market = "fixture-market", digest = key, providerVersion = 1,
    ) => `INSERT INTO public.rent_buddy_bookings(
    id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,
    deposit_usd,cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,
    rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_supersedes,rab_expected_quote,rab_expected_generation)
    VALUES ('${id}','${buddy}','${viewer}','${trip}','${market}','fixture-service',to_timestamp(${start})::date,'10:00',1,1,40,
      0,40,'requested',4000,to_timestamp(${start}),'UTC','Station','${digest}',1,1,${providerVersion},public.rab_read_party_fence('${viewer}','${buddy}'),${start},to_timestamp(${start}),
      ${prior ? "'" + predecessor + "'," + prior.join(",") : "NULL,NULL,NULL"});`;
    const act = (id: string, buddy: string, actor: string, kind: string, v: number, g: number, fenceBuddy = buddy, providerVersion = 1) =>
      `PERFORM public.rab_quote_action('${actor}','${id}','${buddy}',${v},${g},'${kind}','${id}-${kind}',1,${start},${providerVersion},public.rab_read_party_fence('${viewer}','${fenceBuddy}'));`;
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
      original = late, market = "fixture-market", providerVersion = 1,
    ) => `INSERT INTO rent_buddy_bookings
      (id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,
       reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,rab_quote_version,rab_source_version,rab_provider_version,
       rab_party_fence,rab_proof_expires,expires_at,rab_rescue_of,rab_rescue_revision)
      VALUES ('${id}','${buddy}','${viewer}','${trip}','${market}','fixture-service',to_timestamp(${t})::date,to_timestamp(${t})::time,${hours},1,${hours * 40},0,${hours * 40},'requested',
       ${hours * 4000},to_timestamp(${t}),'UTC','Station','${digest}',1,1,${providerVersion},public.rab_read_party_fence('${viewer}','${buddy}'),${start},to_timestamp(${expiry}),
       ${rescueRevision ? "'" + original + "'," + rescueRevision : "NULL,NULL"});`;
    const coordinated=randomUUID();
    const marketBooking=randomUUID(),teamA=randomUUID(),teamB=randomUUID(),team=randomUUID();
    const successor = randomUUID();
    const [handOld, handNew, handPlan, series, dayOne, dayTwo, dayThree, conflict] = Array.from(
      { length: 8 },
      () => randomUUID(),
    );
    const [sendingDevice, viewingDevice, replacementDevice] = Array.from({ length: 3 }, () => randomUUID());
    const approach = (actor: string, device: string, action: string, payload = "'{}'") =>
      `rab_approach('${actor}','${device}',repeat('a',64),'${handNew}','${action}',${payload})`;
    const handshake = (actor: string, device: string, code: string, prepare = false) =>
      `rab_device_meetup('${actor}','${device}',repeat('a',64),'${handNew}',1,0,3600,4000,${code},${prepare})`;
    const publishSlot = (digit: string, buddy: string, t: string, hours: number) =>
      `PERFORM rab_ingest_inventory('${viewer}','${digit.repeat(64).slice(0,64)}',1,1,${start},base||jsonb_build_object('start',${t},'end',${t}+${hours * 3600}),
        '[{"id":"${buddy}","time_zone":"UTC"}]');`;
    const proof = (buddy: string) =>
      `jsonb_build_object('version',1,'validUntil',${start},'provider',1,'party',rab_read_party_fence('${viewer}','${buddy}'))`;
    const capture = (
      id: string,
      price: number,
      key: string,
      tip = 0,
    ) => `INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,
          recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
          commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
          SELECT gen_random_uuid(),'${id}',1,'stripe','${key}','fixture',id,'direct','succeeded','USD',${price+tip},${price},0,${tip},0,
           ${price / 10},0,0,1000,'fixture','none','PT','PT',${price} FROM public.payment_parties WHERE profile_id='${provider}' LIMIT 1;`;
    const fixedSuccessor=randomUUID(), fixedHandoff=randomUUID();
    const milestones={currency:"USD",buddyId:first,serviceMinor:3700,tipMinor:225,
      milestones:[{id:"arrival",label:"Arrival briefing",amountMinor:1107},{id:"walk",label:"Guided walk",amountMinor:2593}]};
    const originalPayment=randomUUID(), replacementPayment=randomUUID();
    const stamp=`${YEAR}-08-01T10:40:00Z`;
    const originalCharge={id:originalPayment,bookingId:marketBooking,provider:'stripe',intentRef:null,recipientPartyId:provider,
      amount:{amountMinor:4225,currency:'USD'},components:{serviceMinor:3700,tipMinor:225,taxMinor:300,payerFeeMinor:0},
      platformFee:{commissionMinor:370,taxMinor:300,payerFeeMinor:0},refundAllocation:{commissionCreditMinor:260,taxCreditMinor:212}};
    const incomingCharge={...originalCharge,id:replacementPayment,bookingId:fixedSuccessor,recipientPartyId:other,
      amount:{amountMinor:2000,currency:'USD'},components:{serviceMinor:2000,tipMinor:0,taxMinor:0,payerFeeMinor:0},
      platformFee:{commissionMinor:200,taxMinor:0,payerFeeMinor:0},refundAllocation:undefined};
    const zero={capturedMinor:0,feeCollectedMinor:0,refundedMinor:0,feeRefundedMinor:0};
    const paid={...zero,capturedMinor:4225,feeCollectedMinor:670};
    const capturedOriginal=await ledgerSql(planPaymentPostings(originalCharge,zero,paid,stamp),provider);
    const capturedReplacement=await ledgerSql(planPaymentPostings(incomingCharge,zero,{...zero,capturedMinor:2000,feeCollectedMinor:200},stamp),other);
    const postedRefund=await ledgerSql(planPaymentPostings(originalCharge,paid,{...paid,refundedMinor:2805,feeRefundedMinor:472},stamp),provider);
    const fixedMeet=(actor:string,device:string,code:string,prepare=false)=>
      `rab_device_meetup('${actor}','${device}',repeat('a',64),'${fixedSuccessor}',1,0,1800,2000,${code},${prepare})`;
    const studioBooking=randomUUID(), gapBooking=randomUUID();
    const demandTravelers=Array.from({length:5},()=>randomUUID());
    const pilotCases = ["buddy_cancelled", "assignment_unavailable", "traveler_elected", "hosting_loss", "provider_revision", "missing_route", "stale_route", "expired_policy", "replacement"] as const;
    const exercisePilot = (cause: typeof pilotCases[number]) => {
      const pilotDigest="9".repeat(64), replacementDigest="8".repeat(64), replacement=randomUUID();
      const id=randomUUID(), election=cause==="traveler_elected", cancel=cause==="buddy_cancelled";
      const wait=cause==="missing_route" || cause==="stale_route" || cause==="expired_policy" ? 0 : election ? 600 : 1800;
      return `DECLARE opened timestamptz:=to_timestamp(${start}-600); cutoff_at timestamptz; plan jsonb; view jsonb;
        BEGIN
          PERFORM set_config('test.rab_clock',opened::text,true);
          INSERT INTO rab_rescue_policies(market,service,version,wait_seconds,effective_from,effective_to,approval_reference,policy_code)
          VALUES('Da Nang','fixture-service',11,1800,opened+${cause==="expired_policy" ? "interval '5 minutes'" : "interval '29 days'"}-interval '720 hours',opened+${cause==="expired_policy" ? "interval '5 minutes'" : "interval '29 days'"},'fixture-only','rab-rescue-v1.0');
          PERFORM rab_publish_provider('${first}',2,1,${start},'${JSON.stringify({...facts,market:"Da Nang"})}');
          PERFORM rab_publish_provider('${second}',2,1,${start},'${JSON.stringify({...facts,market:"Da Nang"})}');
          PERFORM rab_ingest_inventory('${viewer}','${pilotDigest}',1,1,${start},jsonb_build_object('market','Da Nang','service','fixture-service',
            'required','{}'::jsonb,'preferred','{}'::jsonb,'start',${start},'end',${start+3600}),
            '[{"id":"${first}","time_zone":"UTC"}]');
          ${insert(id,first,undefined,booking,"Da Nang",pilotDigest,2)}
          ${act(id,first,provider,"accept",1,0,first,2)}
          ${act(id,first,viewer,"confirm",1,0,first,2)}

          plan:=jsonb_build_object('quote',1,'generation',1,'digest','${pilotDigest}','party',1,'meeting','Station','origin','fixture-origin','returnPlace','fixture-return',
            'receipt','fixture-route','adultParty',true,'walkingOnly',true,'accessibilityVerified',true,'observedAt',opened,
            'validUntil',opened+${cause==="stale_route" ? "interval '5 minutes'" : "interval '2 hours'"},'returnBy',opened+make_interval(secs=>${election?4800:8400}),
            'outboundSeconds',240,'meetupSeconds',60,'returnSeconds',180,'bufferSeconds',120);
          BEGIN
            PERFORM rab_publish_rescue_route('${viewer}','${id}',plan);
            RAISE EXCEPTION 'unscoped route accepted';
          EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'source_not_authorized' THEN RAISE; END IF; END;
          BEGIN
            PERFORM rab_publish_rescue_route('${other}','${id}',plan||'{"outboundSeconds":0}');
            RAISE EXCEPTION 'zero travel between different places';
          EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
          BEGIN
            PERFORM rab_publish_rescue_route('${other}','${id}',plan||'{"party":2}');
            RAISE EXCEPTION 'wrong party used to calculate deadline';
          EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
          ${cause!=="missing_route" ? `PERFORM rab_publish_rescue_route('${other}','${id}',plan);` : ""}
        PERFORM public.payment_account_ensure('{"owner_kind":"user","profile_id":"${provider}","account_type":"user_payable","currency":"USD"}');
          ${cause==="replacement" ? "" : capture(id,4000,"pilot-capture-"+id)}
          IF ${cause!=="replacement"} AND NOT EXISTS(SELECT FROM rent_buddy_booking_payments pay WHERE pay.booking_id='${id}' AND pay.state='succeeded') THEN RAISE EXCEPTION 'capture missing'; END IF;
          ${cause==="stale_route" ? "PERFORM set_config('test.rab_clock',(opened+interval '5 minutes')::text,true); opened:=rab_rescue_now();" : ""}
          ${cause==="expired_policy" ? "PERFORM set_config('test.rab_clock',(opened+interval '5 minutes')::text,true); opened:=rab_rescue_now();" : ""}
          ${cancel ? act(id,first,provider,"release",1,1) : election ? `
            PERFORM rab_report_delay('${provider}','${id}',1,0,to_timestamp(${start}+900));
            PERFORM rab_report_delay('${provider}','${id}',1,0,to_timestamp(${start}));
            BEGIN
              PERFORM rab_elect_replacement('${viewer}','${id}',1,0);
              RAISE EXCEPTION 'elected after corrected arrival';
            EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
            PERFORM rab_report_delay('${provider}','${id}',1,0,to_timestamp(${start}+900));
            view:=rab_late_rescue_view('${viewer}','${id}');
            IF view->>'outcome'<>'unreported' OR view->>'delayEta' IS NULL OR EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${id}') THEN RAISE EXCEPTION 'browsing opened rescue'; END IF;
            BEGIN
              PERFORM rab_elect_replacement('${other}','${id}',1,0);
              RAISE EXCEPTION 'foreign replacement';
            EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'not_found' THEN RAISE; END IF; END;
            PERFORM rab_elect_replacement('${viewer}','${id}',1,0);
            PERFORM rab_elect_replacement('${viewer}','${id}',1,0);` : cause==="provider_revision" ? `PERFORM rab_publish_provider('${first}',3,1,${start},'${JSON.stringify({...facts,market:"Da Nang",account_ok:false})}');` : cause==="hosting_loss" ? `
            INSERT INTO trust_restrictions(user_id,restriction_type) VALUES('${provider}','hosting');` : `
            BEGIN
              PERFORM rab_assignment_unavailable('${viewer}','${id}',1);
              RAISE EXCEPTION 'foreign source';
            EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'source_not_authorized' THEN RAISE; END IF; END;
            PERFORM rab_assignment_unavailable('${provider}','${id}',1);
            PERFORM rab_assignment_unavailable('${provider}','${id}',1);`}
          SELECT cutoff INTO STRICT cutoff_at FROM rab_late_rescues WHERE offer_id='${id}' AND opened_at=opened AND
            pilot_trigger='${cancel||election?cause:"assignment_unavailable"}';
          IF EXISTS(SELECT FROM rab_cash_search_queue() WHERE offer='${id}' AND traveler='${viewer}') IS DISTINCT FROM (cutoff_at>opened)
            THEN RAISE EXCEPTION 'dispatch queue ignored effective window'; END IF;
          IF cutoff_at<>opened+make_interval(secs=>${wait}) THEN RAISE EXCEPTION 'incorrect cutoff % relative to %',cutoff_at,opened; END IF;
          ${cause==="replacement" ? `
            PERFORM rab_ingest_inventory('${viewer}','${replacementDigest}',1,1,${start},jsonb_build_object('market','Da Nang','service','fixture-service',
              'required','{}'::jsonb,'preferred','{}'::jsonb,'start',${start-60},'end',${start-60+3600}),
              '[{"id":"${second}","time_zone":"UTC","eta_s":20,"eta_as_of":${start-600}}]');
            PERFORM rab_publish_rescue_signals('${viewer}','${id}',1,jsonb_build_array(jsonb_build_object('buddyId','${second}',
              'termsDigest','${replacementDigest}','proof',repeat('b',64),'start',${start-60},'end',${start-60+3600},
              'sourceVersion',1,'providerVersion',2,'reviewBy',${start-60},'totalMinor',4000)));
            PERFORM rab_rescue_inbox('${other}','${id}',repeat('b',64),true);
            ${seedOffer(replacement,second,replacementDigest,String(start-60),1,1,String(start-60),id,"Da Nang",2)}
            BEGIN
              PERFORM set_config('test.rab_clock',cutoff_at::text,true);
              ${act(replacement,second,viewer,"confirm",1,2,second,2)}
              RAISE EXCEPTION 'confirmed at cutoff';
            EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'rescue_changed' THEN RAISE; END IF; END;
            ${act(replacement,second,viewer,"confirm",1,2,second,2)}
            PERFORM set_config('test.rab_clock',(cutoff_at+interval '1 second')::text,true);
            ${act(replacement,second,viewer,"confirm",1,2,second,2)}
            IF NOT EXISTS(SELECT FROM rab_late_rescues WHERE offer_id='${id}' AND outcome='replaced' AND successor='${replacement}')
              OR NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${replacement}' AND status='scheduled' AND duration_h=1 AND reviewed_total_minor=4000)
            THEN RAISE EXCEPTION 'exclusive confirmed replacement missing'; END IF;
            RAISE EXCEPTION USING ERRCODE='ZX001';` : ""}
          IF ${wait}>0 THEN
            IF NOT rab_pilot_slot_fits('${id}',opened+interval '300 seconds',interval '1 hour',4000,opened)
             OR rab_pilot_slot_fits('${id}',opened+interval '299 seconds',interval '1 hour',4000,opened)
             OR rab_pilot_slot_fits('${id}',opened+interval '300 seconds',interval '59 minutes',4000,opened)
             OR rab_pilot_slot_fits('${id}',opened+interval '300 seconds',interval '1 hour',4001,opened)
             OR rab_pilot_slot_fits('${id}',cutoff_at+interval '300 seconds',interval '1 hour',4000,cutoff_at) THEN RAISE EXCEPTION 'replacement feasibility boundary'; END IF;
            IF ${election} AND (NOT rab_pilot_slot_fits('${id}',opened+interval '900 seconds',interval '1 hour',4000,opened)
              OR rab_pilot_slot_fits('${id}',opened+interval '901 seconds',interval '1 hour',4000,opened)) THEN RAISE EXCEPTION 'return allowance omitted'; END IF;
            IF ${election} THEN
              BEGIN
                PERFORM rab_shorten_rescue('${viewer}','${id}',1,1,opened+interval '4740 seconds');
                IF (SELECT cutoff FROM rab_late_rescues WHERE offer_id='${id}') IS DISTINCT FROM cutoff_at-interval '60 seconds'
                  THEN RAISE EXCEPTION 'shortened firm return lost travel allowances'; END IF;
                RAISE EXCEPTION USING ERRCODE='ZX002';
              EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL; END;
            END IF;
            PERFORM set_config('test.rab_clock',(cutoff_at-interval '1 microsecond')::text,true);
            PERFORM rab_expire_late_rescues();
            IF (rab_late_rescue_view('${viewer}','${id}')->>'outcome') IS DISTINCT FROM 'waiting' THEN RAISE EXCEPTION 'closed too soon'; END IF;
          END IF;
          PERFORM set_config('test.rab_clock',cutoff_at::text,true);
          IF EXISTS(SELECT FROM rab_cash_search_queue() WHERE offer='${id}') THEN RAISE EXCEPTION 'expired case still dispatchable'; END IF;
          PERFORM rab_expire_late_rescues(); PERFORM rab_expire_late_rescues();
          view:=rab_late_rescue_view('${viewer}','${id}');
          IF view->>'outcome' IS DISTINCT FROM 'closed' OR view->>'financeState' IS DISTINCT FROM 'reconcile' THEN RAISE EXCEPTION 'fallback %',view; END IF;
          view:=rab_claim_rescue_finance();
          IF view->>'offerId' IS DISTINCT FROM '${id}' OR view->>'state' IS DISTINCT FROM 'reconcile' OR rab_claim_rescue_finance() IS NOT NULL THEN RAISE EXCEPTION 'duplicate or missing refund work %',view; END IF;
          INSERT INTO rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role)
            SELECT gen_random_uuid(),pay.id,'stripe','rab-rescue/${id}','pending','service_unavailable',pay.amount_captured_minor,pay.currency,true,'admin'
            FROM rent_buddy_booking_payments pay WHERE pay.booking_id='${id}';
          IF rab_late_rescue_view('${viewer}','${id}')->>'financeState' IS DISTINCT FROM 'requested' THEN RAISE EXCEPTION 'lost pending refund'; END IF;
          UPDATE rent_buddy_payment_refunds SET state='succeeded',refund_ref='re_rescue_${id}',last_snapshot='{"refundRef":"re_rescue_${id}","state":"succeeded"}' WHERE idempotency_key='rab-rescue/${id}';
          IF rab_late_rescue_view('${viewer}','${id}')->>'financeState' IS DISTINCT FROM 'requested' THEN RAISE EXCEPTION 'refund confirmed too early'; END IF;
          UPDATE rent_buddy_booking_payments SET state='refunded',amount_refunded_minor=4000 WHERE booking_id='${id}';
          IF rab_claim_rescue_finance()->>'state' IS DISTINCT FROM 'refunded' OR rab_claim_rescue_finance() IS NOT NULL
            OR (SELECT count(*) FROM rent_buddy_payment_refunds WHERE idempotency_key='rab-rescue/${id}')<>1 THEN RAISE EXCEPTION 'refund reconciliation'; END IF;
          RAISE EXCEPTION USING ERRCODE='ZX001';
        EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;`;
    };
    const result = psql(`BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    DO $$ DECLARE t timestamptz:='${YEAR}-01-01 15:23:12.25Z'; b rent_buddy_bookings; BEGIN
      BEGIN
        INSERT INTO rab_rescue_policies(market,service,version,wait_seconds,effective_from,effective_to,approval_reference,policy_code)
        VALUES('Da Nang','fixture-only-walk',1,1800,t,t+interval '720 hours','fixture-only','rab-rescue-v1.0');
        IF EXISTS(SELECT FROM rab_rescue_policy_at('Da Nang','fixture-only-walk',t)) THEN RAISE EXCEPTION 'pilot activated legacy trigger'; END IF;
        BEGIN
          UPDATE rab_rescue_policies SET effective_to=effective_to+interval '1 second' WHERE policy_code='rab-rescue-v1.0';
          RAISE EXCEPTION 'approved pilot interval extended';
        EXCEPTION WHEN check_violation THEN NULL; END;
        BEGIN
          UPDATE rab_rescue_policies SET wait_seconds=1801 WHERE policy_code='rab-rescue-v1.0';
          RAISE EXCEPTION 'approved cutoff extended';
        EXCEPTION WHEN check_violation THEN NULL; END;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
    END $$;
    INSERT INTO auth.users(id,email) VALUES ${[viewer, provider, other,...demandTravelers].map((id) => `('${id}','${id}@example.invalid')`).join(",")};
    INSERT INTO public.profiles(id,handle,name) VALUES ${[viewer, provider, other,...demandTravelers].map((id) => `('${id}','rab_${id.slice(0, 8)}','Local fixture')`).join(",")};
    INSERT INTO public.devices(id,user_id,platform) VALUES ('${sendingDevice}','${other}','ios'),
      ('${viewingDevice}','${viewer}','android'),('${replacementDevice}','${viewer}','android');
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
    SET LOCAL test.rab_clock='${YEAR}-05-01 10:00:00Z';
    CREATE OR REPLACE FUNCTION public.rab_rescue_policy_at(p_market text,p_service text,p_at timestamptz)
      RETURNS TABLE(version bigint,wait_seconds integer,approval_reference text) LANGUAGE sql STABLE AS
      'SELECT version,wait_seconds,NULL::text FROM pg_temp.rescue_fixture_policy WHERE market=p_market AND service=p_service';
          INSERT INTO rab_source_contracts VALUES ('coordinator','${viewer}','${other}','Da Nang',ARRAY['fixture-service'],'fixture-only',true),
            ('provider','${first}','${provider}','Da Nang',ARRAY['fixture-service'],'fixture-only',true);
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
      DECLARE watch uuid; again uuid; BEGIN
        watch:=public.rab_watch_slot('${viewer}','${key}','${first}',1,'watch');
        again:=public.rab_watch_slot('${viewer}','${key}','${first}',1,'watch');
        IF watch IS NULL OR watch<>again OR public.rab_watch_slot('${other}','${key}','${first}',1,'status') IS NOT NULL
          THEN RAISE EXCEPTION 'watch identity'; END IF;
        IF NOT EXISTS(SELECT FROM public.rab_due_slot_watches() WHERE id=watch) OR
          EXISTS(SELECT FROM public.rab_due_slot_watches() WHERE id=watch) THEN RAISE EXCEPTION 'watch claim'; END IF;
        IF public.rab_notify_slot(watch,1,1,0) OR public.rab_notify_slot(watch,2,1,${start}) OR public.rab_notify_slot(watch,1,2,${start})
          THEN RAISE EXCEPTION 'stale alert'; END IF;
        UPDATE public.feature_flags SET enabled=false WHERE flag='rent_buddy_enabled';
        IF public.rab_notify_slot(watch,1,1,${start}) THEN RAISE EXCEPTION 'disabled slot alert'; END IF;
        UPDATE public.feature_flags SET enabled=true WHERE flag='rent_buddy_enabled';
        IF NOT public.rab_notify_slot(watch,1,1,${start}) OR public.rab_notify_slot(watch,1,1,${start})
          THEN RAISE EXCEPTION 'alert delivery count'; END IF;
        IF NOT EXISTS(SELECT FROM notifications WHERE id=watch AND user_id='${viewer}' AND action_url LIKE '%alertId=%')
          OR EXISTS(SELECT FROM rent_buddy_bookings WHERE traveler_id='${viewer}') THEN RAISE EXCEPTION 'slot alert effects'; END IF;
        PERFORM public.rab_watch_slot('${viewer}','${key}','${first}',1,'cancel');
        IF public.rab_notify_slot(watch,1,1,${start}) OR EXISTS(SELECT FROM notifications WHERE id=watch AND dismissed_at IS NULL)
          THEN RAISE EXCEPTION 'cancelled alert'; END IF;
      END;
      ${pilotCases.map(exercisePilot).join("\n")}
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
      BEGIN
        ${act(booking, first, provider, "withdraw", 1, 0)}
        ${insert(offer, second, [1, 0])}
        ${act(offer, second, other, "accept", 1, 0)}
        ${insert(successor, first, [1, 0], offer)}
        BEGIN
          ${act(successor, first, provider, "accept", 1, 0)}
          RAISE EXCEPTION 'returning Buddy accepted their old revision';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'stale_appointment_quote' THEN RAISE; END IF; END;
        ${act(successor, first, provider, "accept", 2, 0)}
        IF public.rab_recovery_snapshot('${viewer}','${booking}')->>'currentOfferId' IS DISTINCT FROM '${successor}'
          THEN RAISE EXCEPTION 'recovery lost the reissued offer'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      IF public.rab_read_party_fence('${viewer}','${first}') IS NULL THEN RAISE EXCEPTION 'missing identity fence'; END IF;
      ${act(booking, first, provider, "accept", 1, 0)}
      ${act(booking, first, viewer, "confirm", 1, 0)}
      DECLARE draft jsonb; receipt jsonb; change_id uuid;
        choices jsonb:='[{"digest":"flex-a","terms":{"start":10}},{"digest":"flex-b","terms":{"start":20}}]';
      BEGIN
        PERFORM public.rab_request_flexible_times('${viewer}',choices,'UTC','Station');
        PERFORM public.rab_request_flexible_times('${viewer}',choices,'UTC','Station');
        IF (SELECT count(*) FROM rab_inventory_requests WHERE viewer_id='${viewer}' AND terms_digest IN ('flex-a','flex-b'))<>2
          THEN RAISE EXCEPTION 'flexible retry duplicated requests'; END IF;
        BEGIN
          PERFORM public.rab_request_flexible_times('${viewer}',jsonb_set(choices,'{0,digest}','"flex-0"'),'UTC','Other');
          RAISE EXCEPTION 'conflicting window accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'meeting_details_changed' THEN RAISE; END IF; END;
        IF EXISTS(SELECT FROM rab_inventory_requests WHERE terms_digest='flex-0') THEN RAISE EXCEPTION 'partial window'; END IF;
        DECLARE older uuid:=gen_random_uuid(); v jsonb; BEGIN
          INSERT INTO rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,
            deposit_usd,cash_balance_usd,status) VALUES(older,'${first}','${viewer}','fixture-market','city','${YEAR + 3}-01-01','09:00',1,1,40,0,40,'scheduled');
          v:=public.rab_session_agenda('${provider}',older,'propose',0,0,'[{"name":"Station"}]',NULL);
          v:=public.rab_session_agenda('${viewer}',older,'approve',0,0,NULL,(v->>'changeId')::uuid);
          IF v->>'revision'<>'1' THEN RAISE EXCEPTION 'older booking did not retain approved agenda'; END IF;
          BEGIN
            PERFORM public.rab_session_agenda('${provider}',older,'initial',1,0,'[{"name":"Silent edit"}]',NULL);
            RAISE EXCEPTION 'older booking accepted unilateral edit';
          EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'agenda_forbidden' THEN RAISE; END IF; END;
        END;
        draft:=public.rab_session_agenda('${provider}','${booking}','propose',0,1,'[{"name":"Gallery","eta":"11:00"},{"name":"Station"}]',NULL);
        change_id:=(draft->'proposals'->0->>'id')::uuid;
        IF jsonb_array_length(draft->'stops')<>0 OR change_id IS NULL THEN RAISE EXCEPTION 'unapproved edit applied'; END IF;
        BEGIN
          PERFORM public.rab_session_agenda('${other}','${booking}','read',NULL,NULL,NULL,NULL);
          RAISE EXCEPTION 'outside agenda read allowed';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'agenda_not_found' THEN RAISE; END IF; END;
        BEGIN
          PERFORM public.rab_session_agenda('${provider}','${booking}','approve',0,1,NULL,change_id);
          RAISE EXCEPTION 'provider approval allowed';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'agenda_forbidden' THEN RAISE; END IF; END;
        receipt:=public.rab_session_agenda('${viewer}','${booking}','approve',0,1,NULL,change_id);
        IF receipt->>'revision'<>'1' OR receipt->'stops'->1->>'name'<>'Station' OR
          (SELECT count(*) FROM rent_buddy_route_stops WHERE booking_id='${booking}')<>2 THEN RAISE EXCEPTION 'agenda diverged'; END IF;
        BEGIN
          PERFORM public.rab_session_agenda('${viewer}','${booking}','approve',0,1,NULL,change_id);
          RAISE EXCEPTION 'stale edit allowed';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'agenda_changed' THEN RAISE; END IF; END;
        draft:=public.rab_session_agenda('${provider}','${booking}','propose',1,1,'[{"name":"Museum"}]',NULL);
        receipt:=public.rab_session_agenda('${viewer}','${booking}','decline',1,1,NULL,(draft->'proposals'->0->>'id')::uuid);
        IF receipt->'stops' IS DISTINCT FROM (draft->'stops') OR jsonb_array_length(receipt->'proposals')<>0
          THEN RAISE EXCEPTION 'decline changed the agenda'; END IF;
      END;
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
      ${insert(offer, second, [1, 2])}
      BEGIN
        ${act(offer, second, other, "accept", 3, 2)}
        RAISE EXCEPTION 'replacement accepted the request-wide counter';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'stale_appointment_quote' THEN RAISE; END IF; END;
      BEGIN
        ${act(offer, first, viewer, "confirm", 1, 2, second)}
        RAISE EXCEPTION 'equal revisions allowed consent for the wrong Buddy';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'stale_appointment_quote' THEN RAISE; END IF; END;
      ${act(offer, second, other, "accept", 1, 2)}
      ${act(offer, second, viewer, "confirm", 1, 2)}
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
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-05-01 10:00:00Z'); later bigint:=t+600;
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
      INSERT INTO pg_temp.rescue_fixture_policy VALUES ('fixture-market','fixture-service',1,${policy.rescue.waitSeconds});
      PERFORM public.rab_report_delay('${provider}','${late}',1,0,NULL);
      IF public.rab_late_rescue_view('${other}','${late}') IS NOT NULL THEN RAISE EXCEPTION 'private rescue leaked'; END IF;
      r:=public.rab_late_rescue_view('${viewer}','${late}');
      IF r->>'outcome' IS DISTINCT FROM 'waiting' OR jsonb_array_length(r->'pools')<>1 OR r->>'eta' IS NOT NULL THEN RAISE EXCEPTION 'preview %',r; END IF;
      BEGIN
        ${seedOffer(stale, second, revisedDigest, "later", 1, 1, "t+60")}
        ${act(stale, second, other, "accept", 1, 2)}
        PERFORM set_config('test.rab_clock',to_timestamp(t+60)::text,true);
        BEGIN
          ${act(stale, second, viewer, "confirm", 1, 2)}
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
      ${act(stale, second, other, "accept", 1, 2)}
      PERFORM public.rab_report_delay('${provider}','${late}',1,1,to_timestamp(later));
      IF (rab_late_rescue_view('${viewer}','${late}')->>'openedAt')::timestamptz IS DISTINCT FROM to_timestamp(t) THEN
        RAISE EXCEPTION 'retry changed opening clock'; END IF;
      BEGIN
        UPDATE rab_late_rescues SET cutoff=cutoff+interval '1 second' WHERE offer_id='${late}';
        RAISE EXCEPTION 'extended durable cutoff';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'immutable_rescue_clock' THEN RAISE; END IF; END;
      BEGIN
        UPDATE rab_late_rescues SET policy_version=policy_version+1 WHERE offer_id='${late}';
        RAISE EXCEPTION 'repinned active rescue';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'immutable_rescue_clock' THEN RAISE; END IF; END;
      BEGIN
        ${act(stale, second, viewer, "confirm", 1, 2)}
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
        UPDATE rent_buddy_payment_refunds SET state='succeeded',refund_ref='re_fixture',last_snapshot='{"refundRef":"re_fixture","state":"succeeded"}' WHERE idempotency_key='fixture-refund';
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
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-07-01 10:00Z');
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
      ${seedOffer(handNew,second,"d".repeat(64),"t+1800",1).replace("rab_rescue_of,rab_rescue_revision)","rab_rescue_of,rab_rescue_revision,payment_mode)").replace("NULL,NULL);","NULL,NULL,'deposit_plus_cash');")}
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
      BEGIN
        PERFORM rab_plan_discard('${other}','${handPlan}',token);
        RAISE EXCEPTION 'incoming Buddy discarded traveler plan';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_unavailable' THEN RAISE; END IF; END;
      BEGIN
        PERFORM rab_plan_discard('${viewer}','${handPlan}',token);
        PERFORM rab_plan_discard('${viewer}','${handPlan}',token);
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handOld}' AND status='in_progress')
          OR NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND status='cancelled_by_traveler')
          THEN RAISE EXCEPTION 'discard did not preserve original or retire replacement'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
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
      v:=${approach(other,sendingDevice,"offer",`jsonb_build_object('viewer','${viewer}','purpose','meetup','expiresAt',to_timestamp(t+300),'staleSeconds',30)`)};
      IF v->>'state' IS DISTINCT FROM 'offered' THEN RAISE EXCEPTION 'grant not offered'; END IF;
      saved:=jsonb_build_object('grant',v->>'grant');
      v:=${approach(viewer,viewingDevice,"accept","saved")};
      IF v->>'state' IS DISTINCT FROM 'awaiting_position' THEN RAISE EXCEPTION 'grant not accepted'; END IF;
      v:=${approach(other,sendingDevice,"publish","saved||jsonb_build_object('latitude',10,'longitude',20,'accuracy',25,'measuredAt',to_timestamp(t))")};
      IF ${approach(viewer,viewingDevice,"read")}->>'latitude' IS DISTINCT FROM '10' THEN RAISE EXCEPTION 'wrong position'; END IF;
      IF ${approach(viewer,replacementDevice,"read")} ? 'latitude' THEN RAISE EXCEPTION 'precise location leaked to second device'; END IF;
      BEGIN
        PERFORM ${approach(provider,sendingDevice,"read")};
        RAISE EXCEPTION 'incumbent accessed replacement';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'plan_unavailable' THEN RAISE; END IF; END;
      PERFORM set_config('test.rab_clock',to_timestamp(t+30)::text,true);
      PERFORM rab_purge_approach();
      IF NOT EXISTS(SELECT FROM rab_approach_grants WHERE booking_id='${handNew}' AND latitude IS NULL AND longitude IS NULL AND accuracy IS NULL AND eta IS NULL)
        THEN RAISE EXCEPTION 'worker retained stale approach coordinates or removed current grant'; END IF;
      v:=${approach(viewer,viewingDevice,"read")};
      IF v->>'state' IS DISTINCT FROM 'stale' OR v->>'latitude' IS NOT NULL THEN RAISE EXCEPTION 'stale point exposed'; END IF;
      BEGIN
        DELETE FROM public.devices WHERE id='${sendingDevice}';
        IF EXISTS(SELECT FROM rab_approach_grants WHERE booking_id='${handNew}') THEN RAISE EXCEPTION 'removed device retained grant'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      PERFORM ${approach(viewer,viewingDevice,"stop","saved")};
      IF ${approach(other,sendingDevice,"read")}->>'state' IS DISTINCT FROM 'off' THEN RAISE EXCEPTION 'grant survived stop'; END IF;
      PERFORM set_config('test.rab_clock',to_timestamp(t+1800)::text,true);
      BEGIN
        UPDATE rent_buddy_bookings SET started_at=to_timestamp(t+1800),status='in_progress' WHERE id='${handNew}';
        RAISE EXCEPTION 'unverified transfer';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT IN ('handoff_meetup_required','meetup_review_required') THEN RAISE; END IF; END;
      -- The old credential belongs to the prior booking. Safety exit remains available even after all three agreements.
      PERFORM ${handshake(viewer,viewingDevice,"NULL",true)};
      BEGIN
        PERFORM ${handshake(viewer,viewingDevice,"NULL")};
        RAISE EXCEPTION 'issued code without both devices';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_meetup_devices_required' THEN RAISE; END IF; END;
      PERFORM ${handshake(other,sendingDevice,"NULL",true)};
      otp:=${handshake(viewer,viewingDevice,"NULL")};
      PERFORM ${handshake(viewer,replacementDevice,"NULL",true)};
      IF EXISTS(SELECT FROM rab_rescue_meetups WHERE offer_id='${handNew}') THEN RAISE EXCEPTION 'old credential survived device switch'; END IF;
      BEGIN
        PERFORM ${handshake(viewer,viewingDevice,"NULL")};
        RAISE EXCEPTION 'old device still prepared';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_meetup_devices_required' THEN RAISE; END IF; END;
      otp:=${handshake(viewer,replacementDevice,"NULL")};
      IF rab_meetup_terms('${other}','${handNew}',1,0,3600,4000,'not-the-code')->>'error' IS DISTINCT FROM 'invalid_meetup_code' THEN RAISE EXCEPTION 'wrong credential'; END IF;
      BEGIN
        UPDATE rent_buddy_bookings SET status='completed_pending_traveler_confirmation',safety_status='emergency',completed_at=to_timestamp(t+1800) WHERE id='${handOld}';
        IF (SELECT state FROM rab_service_plans WHERE id='${handPlan}')<>'void' OR
          NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND status='cancelled' AND started_at IS NULL) OR
          NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handOld}' AND reason='early_exit' AND agreed_minor IS NULL) THEN RAISE EXCEPTION 'unsafe exit lost or successor active'; END IF;
        IF NOT EXISTS(SELECT FROM message_thread_members WHERE thread_id='${handOld}' AND user_id='${provider}' AND left_at=to_timestamp(t+1800)) THEN RAISE EXCEPTION 'thread not revoked on exit'; END IF;
        BEGIN
          PERFORM ${handshake(other,sendingDevice,"otp->>'code'")};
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
      PERFORM ${handshake(other,sendingDevice,"otp->>'code'")};
      PERFORM ${handshake(other,sendingDevice,"otp->>'code'")};
      IF NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${handOld}' AND buddy_id='${first}' AND began_at=to_timestamp(t) AND ended_at=to_timestamp(t+1800) AND agreed_minor=2000) OR
        NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handNew}' AND buddy_id='${second}' AND status='in_progress' AND started_at=to_timestamp(t+1800) AND NOT rab_settlement_hold) OR
        NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${handOld}' AND status='completed' AND rab_settlement_hold AND reviewed_total_minor=8000) THEN RAISE EXCEPTION 'segment ownership, clock or money wrong'; END IF;
      IF NOT EXISTS(SELECT FROM message_thread_members WHERE thread_id='${handOld}' AND user_id='${provider}' AND left_at=to_timestamp(t+1800)) THEN RAISE EXCEPTION 'thread not revoked on transfer'; END IF;
      IF EXISTS(SELECT FROM rab_ending_notices WHERE booking_id='${handOld}') THEN RAISE EXCEPTION 'a handoff would be told as an ending'; END IF;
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
      BEGIN
        ${capture(dayThree,4000,"timed-allocation",600)}
        UPDATE rent_buddy_booking_payments SET amount_captured_minor=amount_minor WHERE booking_id='${dayThree}';
        UPDATE rent_buddy_bookings SET status='completed_pending_traveler_confirmation',safety_status='emergency',completed_at=rab_rescue_now() WHERE id='${dayThree}';
        v:=rab_payment_case_evidence('${dayThree}')->'allocation';
        IF v->>'basis' IS DISTINCT FROM 'verified_time' OR (v->>'deliveredServiceMinor')::int<>1200 OR
          (v->>'serviceEarningsMinor')::int<>1080 OR (v->>'undeliveredServiceMinor')::int<>2800 OR
          (v->>'commissionMinor')::int<>120 OR (v->>'tipDesignatedMinor')::int<>600 THEN
          RAISE EXCEPTION 'wrong timed pretax allocation %',v; END IF;
        BEGIN
          PERFORM rab_decide_segment('${other}','${dayThree}',1201,'wrong timed amount');
          RAISE EXCEPTION 'accepted one extra unit above timed allocation';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'segment_terms_changed' THEN RAISE; END IF; END;
        PERFORM rab_decide_segment('${other}','${dayThree}',1200,'verified timed outcome');
        IF NOT EXISTS(SELECT FROM rab_segment_decisions WHERE booking_id='${dayThree}' AND due_minor=1200)
          THEN RAISE EXCEPTION 'timed amount missing from settlement'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      UPDATE rent_buddy_bookings SET status='completed_pending_traveler_confirmation',safety_status='emergency',completed_at=rab_rescue_now() WHERE id='${dayThree}';
      v:=rab_plan_view('${viewer}','${series}');
      decision:=rab_plan_confirm('${viewer}','${series}',v->>'token',ARRAY['${dayThree}'::uuid],0,'{}');
      IF decision->'pendingSettlement'<>jsonb_build_array('${dayThree}'::text) OR NOT EXISTS(SELECT FROM rab_served_segments WHERE booking_id='${dayThree}' AND ended_at-began_at=interval '18 minutes' AND agreed_minor IS NULL) THEN RAISE EXCEPTION 'uncertain delivered amount treated as settled'; END IF;
      IF EXISTS(SELECT FROM rab_rescue_policies) THEN RAISE EXCEPTION 'live policy configured'; END IF;
    END $$;
    DO $$ DECLARE r uuid; a uuid; BEGIN
      IF EXISTS(SELECT FROM rab_review_right('${viewer}','${dayTwo}')) OR EXISTS(SELECT FROM rab_review_right('${other}','${handOld}')) THEN RAISE EXCEPTION 'unserved review right'; END IF;
      IF NOT EXISTS(SELECT FROM rab_review_right('${viewer}','${dayThree}') WHERE ended_at-began_at=interval '18 minutes') THEN RAISE EXCEPTION 'partial review right missing'; END IF;
      INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating) VALUES('${handOld}','${viewer}','${provider}','traveler',5) RETURNING id INTO r;
      UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE id=r;
      IF EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r AND is_public) THEN RAISE EXCEPTION 'unconfigured policy disclosed review'; END IF;
    END $$;
    RESET ROLE;
    DO $$ DECLARE review_id uuid; BEGIN
      BEGIN
        INSERT INTO rab_review_policies(market,service,version,approval_reference,effective_from,effective_until,release_on_pair,delay_seconds)
        VALUES ('fixture-market','fixture-service','${policy.review.version}','fixture only','${ahead(policy.effectiveFrom)}','${ahead(policy.effectiveUntil)}',false,${policy.review.delaySeconds});
        SELECT id INTO STRICT review_id FROM rent_buddy_reviews WHERE booking_id='${handOld}';
        PERFORM rab_release_due_reviews();
        IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=review_id AND blind_until=rab_served_until+interval '7 days'
          AND NOT is_public) THEN RAISE EXCEPTION 'incorrect review blind origin'; END IF;
        -- The transaction clock is stable. Move this one fixture deadline around it.
        UPDATE rent_buddy_reviews SET blind_until=now()+interval '1 second' WHERE id=review_id;
        PERFORM rab_release_due_reviews();
        IF EXISTS(SELECT FROM rent_buddy_reviews WHERE id=review_id AND is_public)
          OR (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>0 THEN RAISE EXCEPTION 'early timed release'; END IF;
        UPDATE rent_buddy_reviews SET blind_until=now() WHERE id=review_id;
        PERFORM rab_release_due_reviews();
        IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=review_id AND is_public) THEN RAISE EXCEPTION 'exact timed release missed'; END IF;
        UPDATE rent_buddy_reviews SET blind_until=now()-interval '1 second' WHERE id=review_id;
        PERFORM rab_release_due_reviews();
        IF NOT EXISTS(SELECT FROM rent_buddy_profiles WHERE user_id='${provider}' AND review_count=1 AND average_rating=5)
          OR (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>1 THEN RAISE EXCEPTION 'invalid released totals'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
    END $$;
    DO $$ DECLARE r uuid; counterpart uuid; hold uuid; complaint uuid; BEGIN
      BEGIN
        INSERT INTO rab_review_policies(market,service,version,approval_reference,effective_from,release_on_pair,delay_seconds)
          VALUES ('fixture-market','fixture-service','rab-review-v1.0','local exercise only','${YEAR}-01-01Z',true,604800);
        SELECT id INTO STRICT r FROM rent_buddy_reviews WHERE booking_id='${handOld}';
        PERFORM rab_release_due_reviews();
        IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r AND blind_until=rab_served_until+interval '168 hours' AND NOT is_public)
          THEN RAISE EXCEPTION 'wrong policy origin'; END IF;
        BEGIN
          -- Only this fixture deadline moves. The production clock remains server-owned.
          UPDATE rent_buddy_reviews SET blind_until=now() WHERE id=r;
          PERFORM rab_release_due_reviews();
          IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r AND is_public) THEN RAISE EXCEPTION 'one-sided review missed deadline'; END IF;
          SET LOCAL ROLE anon;
          IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r) OR NOT EXISTS(SELECT FROM buddy_reviews WHERE id=r AND rating=5)
            THEN RAISE EXCEPTION 'public reader missed exact release'; END IF;
          RESET ROLE;
          RAISE EXCEPTION USING ERRCODE='ZX002';
        EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL; END;
        INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating)
          VALUES('${handOld}','${provider}','${viewer}','buddy',4) RETURNING id INTO counterpart;
        IF EXISTS(SELECT FROM rent_buddy_reviews WHERE booking_id='${handOld}' AND is_public)
          OR EXISTS(SELECT FROM rent_buddy_profiles WHERE user_id='${provider}' AND review_count<>0)
          OR (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>0
          OR EXISTS(SELECT FROM rab_review_receipts('${provider}','${handOld}') WHERE NOT authored)
          THEN RAISE EXCEPTION 'uncleared pair disclosed'; END IF;
        SET LOCAL ROLE anon;
        IF EXISTS(SELECT FROM rent_buddy_reviews WHERE booking_id='${handOld}') OR EXISTS(SELECT FROM buddy_reviews WHERE booking_id='${handOld}')
          THEN RAISE EXCEPTION 'blind native public read'; END IF;
        RESET ROLE;
        PERFORM set_config('request.jwt.claim.sub','${other}',true);
        SET LOCAL ROLE authenticated;
        IF EXISTS(SELECT FROM buddy_reviews WHERE booking_id='${handOld}') THEN RAISE EXCEPTION 'blind review visible to unrelated member'; END IF;
        PERFORM set_config('request.jwt.claim.sub','${viewer}',true);
        IF NOT EXISTS(SELECT FROM buddy_reviews WHERE id=r) OR EXISTS(SELECT FROM buddy_reviews WHERE id=counterpart)
          THEN RAISE EXCEPTION 'author review visibility incorrect'; END IF;
        PERFORM set_config('request.jwt.claim.sub','',true);
        RESET ROLE;
        hold:=rab_hold_review('${other}',r,'attendance','fixture disputed attendance');
        UPDATE rent_buddy_reviews SET moderation_status='approved' WHERE id=counterpart;
        IF EXISTS(SELECT FROM rent_buddy_reviews WHERE booking_id='${handOld}' AND is_public) THEN RAISE EXCEPTION 'held pair disclosed early'; END IF;
        UPDATE rent_buddy_reviews SET blind_until=now() WHERE id=counterpart;
        PERFORM rab_release_due_reviews();
        IF NOT EXISTS(SELECT FROM rent_buddy_reviews WHERE id=counterpart AND is_public) OR EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r AND is_public)
          THEN RAISE EXCEPTION 'hold did not isolate affected contribution'; END IF;
        PERFORM rab_decide_review_appeal('${other}',hold,true,'fixture attendance verified');
        IF (SELECT count(*) FROM rent_buddy_reviews WHERE booking_id='${handOld}' AND is_public)<>2 THEN RAISE EXCEPTION 'cleared pair remained blind'; END IF;
        complaint:=rab_appeal_review('${provider}',r,'fixture payment disagreement');
        IF (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>1 THEN RAISE EXCEPTION 'payment disagreement suppressed rating'; END IF;
        PERFORM rab_decide_review_appeal('${other}',complaint,false,'fixture verified ineligible');
        PERFORM rab_decide_review_appeal('${other}',complaint,false,'fixture verified ineligible');
        IF (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>0 OR
          (rab_passport_service_reviews('${viewer}')->>'asTraveler')::int<>1 THEN RAISE EXCEPTION 'incorrect contribution after correction'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
    END $$;
    INSERT INTO rab_review_policies(market,service,version,approval_reference,effective_from,release_on_pair)
      VALUES('fixture-market','fixture-service','fixture-only','local synthetic policy','${YEAR}-01-01Z',true);
    SET LOCAL ROLE service_role;
    DO $$ DECLARE r uuid; a uuid; BEGIN
      SELECT id INTO STRICT r FROM rent_buddy_reviews WHERE booking_id='${handOld}';
      PERFORM rab_release_due_reviews();
      IF EXISTS(SELECT FROM rent_buddy_reviews WHERE id=r AND is_public) THEN RAISE EXCEPTION 'unpaired review leaked'; END IF;
      IF EXISTS(SELECT FROM rent_buddy_profiles WHERE user_id='${provider}' AND (review_count>0 OR average_rating>0))
        OR (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>0
        OR EXISTS(SELECT FROM rab_review_receipts('${provider}','${handOld}'))
      THEN RAISE EXCEPTION 'unpaired review changed public stars, counts, trust or recipient receipt'; END IF;
      INSERT INTO rent_buddy_reviews(booking_id,reviewer_id,reviewee_id,role,rating) VALUES('${handOld}','${provider}','${viewer}','buddy',4);
      IF (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>1 OR (rab_passport_service_reviews('${viewer}')->>'asTraveler')::int<>0 THEN RAISE EXCEPTION 'blind Passport exposure'; END IF;
      a:=rab_appeal_review('${provider}',r,'fixture challenge');
      IF (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>0 THEN RAISE EXCEPTION 'appeal retained public signal'; END IF;
      PERFORM rab_decide_review_appeal('${other}',a,true,'fixture upheld');
      IF (rab_passport_service_reviews('${provider}')->>'asBuddy')::int<>1 THEN RAISE EXCEPTION 'appeal resolution missing'; END IF;
    END $$;
    DO $$ DECLARE pay rent_buddy_booking_payments; payout uuid:=gen_random_uuid(); v jsonb; BEGIN
      BEGIN
        SELECT * INTO STRICT pay FROM rent_buddy_booking_payments WHERE booking_id='${handOld}';
        -- History, written by the database owner: the server may only plan a payout (4394).
        PERFORM set_config('role','none',true);
        INSERT INTO rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,
          idempotency_key,recipient_ref,booking_payment_ids) VALUES(payout,pay.recipient_party_id,'stripe','${YEAR}-01','USD',7200,
          'paid','fixture-prior-payout','fixture-recipient',ARRAY[pay.id]);
        PERFORM set_config('role','service_role',true);
        UPDATE rent_buddy_booking_payments SET payout_id=payout WHERE id=pay.id;
        v:=rab_decide_segment('${other}','${handOld}',2000,'fixture paid-out partial');
        IF v->>'state' IS DISTINCT FROM 'refund_due' OR (v->>'refundDueMinor')::int<>6000 OR
          v->>'priorPayoutReview' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'prior payout blocked authorized refund %',v; END IF;
        INSERT INTO rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role)
          VALUES(gen_random_uuid(),pay.id,'stripe','fixture-prior-payout-refund','pending','support_decision',6000,'USD',true,'admin');
        IF rab_segment_statement('${handOld}')->>'state' IS DISTINCT FROM 'refund_pending' THEN RAISE EXCEPTION 'pending refund obscured'; END IF;
        UPDATE rent_buddy_payment_refunds SET state='succeeded',refund_ref='re_prior',last_snapshot='{"refundRef":"re_prior","state":"succeeded"}' WHERE booking_payment_id=pay.id;
        IF rab_segment_statement('${handOld}')->>'state' IS DISTINCT FROM 'refund_pending' THEN
          RAISE EXCEPTION 'receipt ahead of payment reopened refund'; END IF;
        UPDATE rent_buddy_booking_payments SET state='partially_refunded',amount_refunded_minor=6000 WHERE id=pay.id;
        v:=rab_decide_segment('${other}','${handOld}',2000,'fixture paid-out partial');
        IF v->>'state' IS DISTINCT FROM 'finance_reconciliation' OR v->>'refundDueMinor' IS NOT NULL OR
          v IS DISTINCT FROM rab_decide_segment('${other}','${handOld}',2000,'fixture paid-out partial') OR
          NOT EXISTS(SELECT FROM rent_buddy_monthly_payouts WHERE id=payout AND state='paid' AND amount_minor=7200)
          OR (SELECT count(*) FROM rent_buddy_payment_refunds WHERE booking_payment_id=pay.id)<>1
          THEN RAISE EXCEPTION 'paid history modified or repeated refund authorized %',v; END IF;
        PERFORM rab_record_payout_responsibility('${other}','${handOld}',pay.id,payout,1,'unresolved','case opened');
        PERFORM rab_record_payout_responsibility('${other}','${handOld}',pay.id,payout,2,'platform_funded','reviewed incident');
        PERFORM rab_record_payout_responsibility('${other}','${handOld}',pay.id,payout,2,'platform_funded','reviewed incident');
        BEGIN
          PERFORM rab_record_payout_responsibility('${other}','${handOld}',pay.id,payout,2,'provider_responsibility','conflict');
          RAISE EXCEPTION 'overwrote original payout decision';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'decision_conflict' THEN RAISE; END IF; END;
        IF jsonb_array_length(rab_payment_case_evidence('${handOld}')->'payoutDecisions')<>2 OR
          EXISTS(SELECT FROM rab_payout_responsibility WHERE payment_id=pay.id AND disposition='provider_responsibility') OR
          NOT EXISTS(SELECT FROM rent_buddy_monthly_payouts WHERE id=payout AND state='paid' AND amount_minor=7200)
          THEN RAISE EXCEPTION 'platform-funded remedy changed original payout or assigned debt'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
    END $$;
    DO $$ DECLARE v jsonb; tx uuid:=gen_random_uuid(); BEGIN
      v:=rab_decide_segment('${other}','${handOld}',2000,'fixture finance decision');
      IF v->>'state'<>'refund_due' OR (v->>'refundDueMinor')::int<>6000 THEN RAISE EXCEPTION 'wrong refund %',v; END IF;
      INSERT INTO rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role)
        SELECT gen_random_uuid(),id,'stripe','fixture-segment','pending','support_decision',6000,'USD',true,'admin' FROM rent_buddy_booking_payments WHERE booking_id='${handOld}';
      IF rab_segment_statement('${handOld}')->>'state'<>'refund_pending' THEN RAISE EXCEPTION 'unconfirmed refund'; END IF;
      UPDATE rent_buddy_payment_refunds SET state='succeeded',refund_ref='re_segment',last_snapshot='{"refundRef":"re_segment","state":"succeeded"}' WHERE idempotency_key='fixture-segment';
      UPDATE rent_buddy_booking_payments SET state='partially_refunded',amount_refunded_minor=6000 WHERE booking_id='${handOld}';
      v:=rab_decide_segment('${other}','${handOld}',2000,'fixture finance decision');
      IF v->>'state'<>'reconciled' OR (SELECT rab_settlement_hold FROM rent_buddy_bookings WHERE id='${handOld}') OR
        v<>rab_decide_segment('${other}','${handOld}',2000,'fixture finance decision') THEN RAISE EXCEPTION 'card settlement not idempotent'; END IF;
      IF rab_payment_case_evidence('${handOld}')->'payments'->0->'refunds'->0->>'state' IS DISTINCT FROM 'succeeded' THEN RAISE EXCEPTION 'actual refund receipt not linked'; END IF;
      BEGIN
        -- 4344: a payment becomes disputed only together with the dispute that says so.
        UPDATE rent_buddy_booking_payments SET state='disputed', disputes=jsonb_build_object('dp_fixture',jsonb_build_object('reconcile',NULL,
          'accepted',jsonb_build_object('state','needs_response','amountMinor',amount_minor,'currency',currency,'updatedAt','2026-12-16T09:00:00Z'))) WHERE booking_id='${handOld}';
        IF rab_party_segment_status('${handOld}')->>'currentPaymentState' IS DISTINCT FROM 'issuer_dispute' OR
          rab_party_segment_status('${handOld}')->>'state'<>'reconciled' THEN RAISE EXCEPTION 'historical receipt hid new dispute'; END IF;
        PERFORM rab_finance_followup('${other}','${handOld}',rab_rescue_now()+interval '1 day',NULL);
        IF (rab_party_segment_status('${handOld}')->>'nextUpdate')::timestamptz IS DISTINCT FROM rab_rescue_now()+interval '1 day'
          OR NOT EXISTS(SELECT FROM rab_finance_queue() q WHERE q->>'id'='${handOld}') THEN RAISE EXCEPTION 'follow-up missing from active case'; END IF;
        BEGIN
          PERFORM rab_finance_followup('${viewer}','${handOld}',rab_rescue_now()+interval '2 days',NULL);
          RAISE EXCEPTION 'owner override accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'finance_case_changed' THEN RAISE; END IF; END;
        BEGIN
          PERFORM rab_finance_followup('${other}','${handOld}',NULL,gen_random_uuid());
          RAISE EXCEPTION 'unknown refund accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'unverified_correction' THEN RAISE; END IF; END;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        IF rab_party_segment_status('${handNew}')->>'state' IS DISTINCT FROM 'cash_reports_open' THEN RAISE EXCEPTION 'full service cash entry missing'; END IF;
        PERFORM rab_record_cash('${viewer}','${handNew}',tx,1,3000,'USD','to_buddy');
        PERFORM rab_record_cash('${other}','${handNew}',tx,1,2500,'USD','to_buddy');
        IF rab_decide_segment('${provider}','${handNew}',4000,'fixture full cash')->>'state' IS DISTINCT FROM 'cash_review' THEN RAISE EXCEPTION 'mismatched full-service cash settled'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      PERFORM rab_record_cash('${viewer}','${dayThree}',tx,1,1000,'USD','to_buddy');
      v:=rab_decide_segment('${other}','${dayThree}',1000,'fixture partial');
      IF v->>'state'<>'cash_review' THEN RAISE EXCEPTION 'one-sided cash confirmed'; END IF;
      PERFORM rab_record_cash('${provider}','${dayThree}',tx,1,900,'USD','to_buddy');
      IF rab_segment_statement('${dayThree}')->>'state'<>'cash_review' THEN RAISE EXCEPTION 'cash mismatch released'; END IF;
      PERFORM rab_record_cash('${provider}','${dayThree}',tx,2,1000,'USD','to_buddy');
      IF rab_decide_segment('${other}','${dayThree}',1000,'fixture partial')->>'state'<>'reconciled' THEN RAISE EXCEPTION 'cash agreement not recognized'; END IF;
    END $$;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-08-01 10:00Z'); req uuid:=gen_random_uuid();
      proposal uuid:=gen_random_uuid(); sibling uuid:=gen_random_uuid(); snapshot jsonb;
      base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
    BEGIN
      PERFORM set_config('test.rab_clock',to_timestamp(t-3600)::text,true);
      INSERT INTO rent_buddy_requests(id,traveler_id,city,category,status,expires_at) VALUES
        (req,'${viewer}','fixture-market','fixture-service','open',to_timestamp(t));
      INSERT INTO rent_buddy_offers(id,request_id,buddy_profile_id,buddy_user_id,proposed_price_usd,proposed_start,proposed_end,meetup_location,status,expires_at,payment_mode)
        VALUES(proposal,req,'${first}','${provider}',37,to_timestamp(t),to_timestamp(t+3600),'Station','pending',to_timestamp(t),'full_in_app'),
        (sibling,req,'${second}','${other}',40,to_timestamp(t),to_timestamp(t+3600),'Station','pending',to_timestamp(t),'full_in_app');
      IF rab_market_offer_terms('${other}',proposal) IS NOT NULL THEN RAISE EXCEPTION 'market proposal leaked'; END IF;
      snapshot:=rab_market_offer_terms('${viewer}',proposal);
      ${publishSlot("7",first,"t",1)}
      ${seedOffer(marketBooking,first,"7".repeat(64),"t",1).replace(",1,40,0,40,'requested'",",1,37,0,37,'requested'").replace("4000,to_timestamp","3700,to_timestamp").replace("rab_rescue_of,rab_rescue_revision)", "rab_rescue_of,rab_rescue_revision,offer_id,request_id,rab_market_offer_terms,payment_mode,rab_settlement_terms)").replace("NULL,NULL);",`NULL,NULL,proposal,req,snapshot,'full_in_app','${JSON.stringify(milestones)}'::jsonb);`)}
      ${act(marketBooking,first,provider,"accept",1,0)}
      IF (SELECT status FROM rent_buddy_offers WHERE id=proposal)<>'pending' THEN RAISE EXCEPTION 'Buddy alone closed request'; END IF;
      BEGIN
        UPDATE rent_buddy_offers SET proposed_price_usd=41 WHERE id=proposal;
        UPDATE rent_buddy_offers SET proposed_price_usd=37 WHERE id=proposal;
        IF NOT EXISTS(SELECT FROM rent_buddy_bookings WHERE id='${marketBooking}' AND rab_quote_retired AND rab_accepted_version IS NULL)
          THEN RAISE EXCEPTION 'edited offer retained consent'; END IF;
        BEGIN
          ${act(marketBooking,first,viewer,"confirm",1,0)}
          RAISE EXCEPTION 'changed marketplace terms confirmed';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT IN ('stale_appointment_quote','market_offer_changed') THEN RAISE; END IF; END;
        snapshot:=rab_market_offer_terms('${viewer}',proposal);
      ${seedOffer(randomUUID(),first,"7".repeat(64),"t",1).replace(",1,40,0,40,'requested'",",1,37,0,37,'requested'").replace("4000,to_timestamp","3700,to_timestamp").replace("rab_rescue_of,rab_rescue_revision)", "rab_rescue_of,rab_rescue_revision,offer_id,request_id,rab_market_offer_terms,payment_mode)").replace("NULL,NULL);","NULL,NULL,proposal,req,snapshot,'full_in_app');")}
        IF (SELECT count(*) FROM rent_buddy_bookings WHERE offer_id=proposal AND NOT rab_quote_retired)<>1
          THEN RAISE EXCEPTION 'updated quote could not be reopened'; END IF;
        UPDATE rent_buddy_requests SET group_size=2 WHERE id=req;
        IF EXISTS(SELECT FROM rent_buddy_bookings WHERE offer_id=proposal AND NOT rab_quote_retired)
          THEN RAISE EXCEPTION 'changed request retained a live quote'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        PERFORM set_config('test.rab_clock',to_timestamp(t)::text,true);
        ${act(marketBooking,first,viewer,"confirm",1,0)}
        RAISE EXCEPTION 'expired proposal confirmed';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'market_offer_changed' THEN RAISE; END IF; END;
      ${act(marketBooking,first,viewer,"confirm",1,0)}
      ${act(marketBooking,first,viewer,"confirm",1,0)}
      IF (SELECT accepted_booking_id FROM rent_buddy_offers WHERE id=proposal) IS DISTINCT FROM '${marketBooking}'::uuid
        OR (SELECT status FROM rent_buddy_requests WHERE id=req)<>'matched' OR (SELECT status FROM rent_buddy_offers WHERE id=sibling)<>'declined' THEN RAISE EXCEPTION 'market confirmation not atomic'; END IF;
      DECLARE v jsonb; otp jsonb; pay uuid; incoming_party uuid; report jsonb; old_party uuid; BEGIN
        IF (SELECT settlement_terms FROM rab_accepted_segment_terms WHERE booking_id='${marketBooking}') IS DISTINCT FROM '${JSON.stringify(milestones)}'::jsonb
          THEN RAISE EXCEPTION 'accepted milestone schedule missing'; END IF;
        BEGIN
          UPDATE rent_buddy_bookings SET rab_settlement_terms=jsonb_set(rab_settlement_terms,'{tipMinor}','300') WHERE id='${marketBooking}';
          RAISE EXCEPTION 'changed accepted tip';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_quote_required' THEN RAISE; END IF; END;
        SELECT id INTO STRICT old_party FROM payment_parties WHERE profile_id='${provider}';
        PERFORM payment_account_ensure('{"owner_kind":"user","profile_id":"${other}","account_type":"user_payable","currency":"USD"}');
        SELECT id INTO STRICT incoming_party FROM payment_parties WHERE profile_id='${other}';
        BEGIN
          ${capture(marketBooking,3700,'wrong-tip',200)}
          RAISE EXCEPTION 'changed payer designation accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_payer_approval_required' THEN RAISE; END IF; END;
        BEGIN
          ${capture(marketBooking,3700,'wrong-recipient',225).replace("profile_id='"+provider+"'","profile_id='"+other+"'")}
          RAISE EXCEPTION 'original tip redirected';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_payer_approval_required' THEN RAISE; END IF; END;
        INSERT INTO rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,
          currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,platform_payer_fee_minor,platform_tax_minor,
          commission_bps,commission_rule_version,tax_provider,tax_calculation_refs,buyer_market,seller_market,amount_captured_minor,platform_fee_collected_minor)
        VALUES('${originalPayment}','${marketBooking}',1,'stripe','fixed-capture','fixture',old_party,'direct','succeeded','USD',4225,3700,0,225,300,370,0,300,
          1000,'fixture','fixture',ARRAY['original-tax-fixture'],'PT','PT',4225,670) RETURNING id INTO pay;
        PERFORM set_config('test.rab_clock',to_timestamp(t)::text,true);
        ${capturedOriginal}
        otp:=rab_meetup_terms('${viewer}','${marketBooking}',1,0,3600,3700,NULL);
        PERFORM rab_meetup_terms('${provider}','${marketBooking}',1,0,3600,3700,otp->>'code');
        ${publishSlot("6c",second,"t+1800",0.5)}
        ${seedOffer(fixedSuccessor,second,"6c".repeat(32),"t+1800",0.5).replace("rab_rescue_of,rab_rescue_revision)","rab_rescue_of,rab_rescue_revision,payment_mode,rab_settlement_terms)").replace("NULL,NULL);",`NULL,NULL,'full_in_app','${JSON.stringify({currency:"USD",buddyId:second,serviceMinor:2000,tipMinor:0,milestones:[]})}'::jsonb);`)}
        PERFORM rab_plan_create('${viewer}','${fixedHandoff}','handoff','${marketBooking}',ARRAY['${fixedSuccessor}'::uuid],1107);
        v:=rab_plan_view('${provider}','${fixedHandoff}');
        PERFORM rab_plan_outgoing_agree('${provider}','${fixedHandoff}',v->>'token');
        v:=rab_plan_view('${other}','${fixedHandoff}');
        PERFORM rab_plan_accept('${other}','${fixedHandoff}',v->>'token',${proof(second)});
        v:=rab_plan_view('${viewer}','${fixedHandoff}');
        PERFORM rab_plan_confirm('${viewer}','${fixedHandoff}',v->>'token',ARRAY['${fixedSuccessor}'::uuid],3107,jsonb_build_object('${fixedSuccessor}',${proof(second)}));
        PERFORM set_config('test.rab_clock',to_timestamp(t+1800)::text,true);
        PERFORM ${fixedMeet(viewer,viewingDevice,"NULL",true)};
        PERFORM ${fixedMeet(other,sendingDevice,"NULL",true)};
        otp:=${fixedMeet(viewer,viewingDevice,"NULL")};
        PERFORM ${fixedMeet(other,sendingDevice,"otp->>'code'")};
        ${capture(fixedSuccessor,2000,'fixed-successor').replace('SELECT gen_random_uuid()', "SELECT '"+replacementPayment+"'::uuid").replace("profile_id='"+provider+"'","profile_id='"+other+"'")}
        UPDATE rent_buddy_booking_payments SET platform_fee_collected_minor=200 WHERE id='${replacementPayment}';
        ${capturedReplacement}
        IF (SELECT sum(e.amount_minor) FROM payment_transactions t JOIN payment_ledger_entries e ON e.transaction_id=t.id
          JOIN payment_accounts account ON account.id=e.account_id WHERE t.cause_id='${fixedSuccessor}' AND account.owner_id=incoming_party
          AND account.account_type='user_payable') IS DISTINCT FROM 1800::numeric THEN RAISE EXCEPTION 'replacement journal mismatch'; END IF;
        IF NOT EXISTS(SELECT FROM rent_buddy_booking_payments WHERE booking_id='${fixedSuccessor}' AND recipient_party_id=incoming_party AND commission_minor=200 AND tip_minor=0)
          THEN RAISE EXCEPTION 'incoming entitlement incorrect'; END IF;
        BEGIN
          PERFORM rab_review_segment_correction('${other}','${marketBooking}',pay,ARRAY['walk'],212,'credit-1','partial',1107);
          RAISE EXCEPTION 'wrong milestone selection settled';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'segment_terms_changed' THEN RAISE; END IF; END;
        BEGIN
          PERFORM rab_review_segment_correction('${other}','${marketBooking}',pay,ARRAY['arrival'],212,NULL,'partial',1107);
          RAISE EXCEPTION 'tax credit without source accepted';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'payment_evidence_required' THEN RAISE; END IF; END;
        report:=rab_review_segment_correction('${other}','${marketBooking}',pay,ARRAY['arrival'],212,'credit-1','partial',1107);
        IF report->>'state' IS DISTINCT FROM 'refund_due' OR (report->>'refundDueMinor')::int<>2805 OR
          report->'allocation'->>'commissionCreditMinor' IS DISTINCT FROM '260' OR report->'allocation'->>'taxRetainedMinor' IS DISTINCT FROM '88'
          OR report->'allocation'->>'serviceEarningsMinor' IS DISTINCT FROM '997' OR report->'allocation'->>'tipRecipient' IS DISTINCT FROM old_party::text
          THEN RAISE EXCEPTION 'incorrect correction %',report; END IF;
        IF rab_payment_case_evidence('${marketBooking}')->'reviewedCorrection' IS DISTINCT FROM jsonb_build_object(
          'paymentId',pay,'deliveredMilestones',jsonb_build_array('arrival'),'dueMinor',1107,'taxCreditMinor',212,'reference','partial','taxReference','credit-1')
          THEN RAISE EXCEPTION 'restart lost the Finance decision'; END IF;
        IF rab_review_segment_correction('${other}','${marketBooking}',pay,ARRAY['arrival'],212,'credit-1','partial',1107) IS DISTINCT FROM report THEN RAISE EXCEPTION 'correction replay changed'; END IF;
        DECLARE prior uuid:=gen_random_uuid(); BEGIN
          PERFORM set_config('role','none',true);
          INSERT INTO rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,booking_payment_ids)
            VALUES(prior,old_party,'stripe','${YEAR}-08','USD',3555,'paid','fixed-prior-payout','fixture',ARRAY[pay]);
          PERFORM set_config('role','service_role',true);
          UPDATE rent_buddy_booking_payments SET payout_id=prior WHERE id=pay;
          IF rab_segment_statement('${marketBooking}')->>'state' IS DISTINCT FROM 'refund_due' THEN RAISE EXCEPTION 'prior payout blocked traveler refund'; END IF;
          UPDATE rent_buddy_booking_payments SET amount_refunded_minor=2805,platform_fee_refunded_minor=472,state='partially_refunded' WHERE id=pay;
          ${postedRefund}
          IF rab_segment_statement('${marketBooking}')->>'state' IS DISTINCT FROM 'finance_reconciliation' OR
             NOT EXISTS(SELECT FROM rent_buddy_monthly_payouts WHERE id=prior AND state='paid' AND amount_minor=3555)
            THEN RAISE EXCEPTION 'payout rewritten or recovered automatically'; END IF;
          RAISE EXCEPTION USING ERRCODE='ZX002';
        EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL; END;
        INSERT INTO rent_buddy_payment_refunds(id,booking_payment_id,provider,idempotency_key,state,reason,amount_minor,currency,refund_platform_fee,requested_by_role)
          VALUES(gen_random_uuid(),pay,'stripe','fixed-refund','pending','support_decision',2805,'USD',true,'admin');
        IF rab_segment_statement('${marketBooking}')->>'state' IS DISTINCT FROM 'refund_pending' THEN RAISE EXCEPTION 'pending credit mistaken for settled'; END IF;
        UPDATE rent_buddy_payment_refunds SET state='succeeded',refund_ref='re_fixed',last_snapshot='{"refundRef":"re_fixed","state":"succeeded"}' WHERE booking_payment_id=pay;
        UPDATE rent_buddy_booking_payments SET amount_refunded_minor=2805,platform_fee_refunded_minor=471,state='partially_refunded' WHERE id=pay;
        IF rab_segment_statement('${marketBooking}')->>'state' IS DISTINCT FROM 'finance_reconciliation' THEN RAISE EXCEPTION 'missing commission cent reconciled'; END IF;
        UPDATE rent_buddy_booking_payments SET platform_fee_refunded_minor=472 WHERE id=pay;
        IF rab_segment_statement('${marketBooking}')->>'state' IS DISTINCT FROM 'finance_reconciliation' THEN RAISE EXCEPTION 'unposted refund closed'; END IF;
        ${postedRefund}
        ${postedRefund}
        IF (SELECT count(*) FROM payment_transactions WHERE cause_id='${marketBooking}' AND kind='refund')<>1 THEN RAISE EXCEPTION 'duplicate refund posting'; END IF;
        report:=rab_review_segment_correction('${other}','${marketBooking}',pay,ARRAY['arrival'],212,'credit-1','partial',1107);
        IF report->>'state' IS DISTINCT FROM 'reconciled' OR report IS DISTINCT FROM rab_decide_segment('${other}','${marketBooking}',1107,'partial')
          THEN RAISE EXCEPTION 'final receipt missing or duplicated %',report; END IF;
      END;
    END $$;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-09-01 10:00Z'); rules jsonb; v jsonb; token text; d jsonb;
      base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
    BEGIN
      PERFORM set_config('test.rab_clock',to_timestamp(t-3600)::text,true);
      ${publishSlot("8",first,"t",1)}
      ${publishSlot("9",second,"t",1)}
      ${seedOffer(teamA,first,"8".repeat(64),"t",1)}
      ${seedOffer(teamB,second,"9".repeat(64),"t",1)}
      rules:=jsonb_build_object('${teamA}',jsonb_build_object('name','Guide','essential',true),'${teamB}',jsonb_build_object('name','Interpreter','essential',true));
      PERFORM rab_plan_create_roles('${viewer}','${team}','team','${teamA}',ARRAY['${teamB}'::uuid],NULL,rules);
      ${act(teamA,first,provider,"accept",1,0)}
      ${act(teamB,second,other,"accept",1,0)}
      token:=rab_plan_view('${viewer}','${team}')->>'token';
      BEGIN
        PERFORM rab_plan_confirm('${viewer}','${team}',token,ARRAY['${teamA}'::uuid,'${teamB}'::uuid],8000,'{}');
        RAISE EXCEPTION 'team confirmed before named roles accepted';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'team_role_acceptance_required' THEN RAISE; END IF; END;
      v:=rab_plan_view('${provider}','${team}');
      IF jsonb_array_length(v->'occurrences')<>1 OR v->>'originalMinor' IS NOT NULL THEN RAISE EXCEPTION 'other provider details disclosed'; END IF;
      PERFORM rab_accept_team_role('${provider}','${team}','${teamA}',v->>'token');
      PERFORM rab_accept_team_role('${other}','${team}','${teamB}',rab_plan_view('${other}','${team}')->>'token');
      token:=rab_plan_view('${viewer}','${team}')->>'token';
      BEGIN
        PERFORM rab_plan_confirm('${viewer}','${team}',token,ARRAY['${teamA}'::uuid],4000,jsonb_build_object('${teamA}',${proof(first)}));
        RAISE EXCEPTION 'required role silently omitted';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'required_role_missing' THEN RAISE; END IF; END;
      BEGIN
        d:=rab_plan_confirm_selection('${viewer}','${team}',token,ARRAY['${teamA}'::uuid],4000,jsonb_build_object('${teamA}',${proof(first)}),true);
        IF d->'omittedRequired' IS DISTINCT FROM jsonb_build_array('${teamB}'::text) OR d->'partialConsent'<>'true'::jsonb THEN RAISE EXCEPTION 'partial terms not recorded'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      d:=rab_plan_confirm('${viewer}','${team}',token,ARRAY['${teamA}'::uuid,'${teamB}'::uuid],8000,jsonb_build_object('${teamA}',${proof(first)},'${teamB}',${proof(second)}));
      IF (SELECT count(*) FROM rent_buddy_bookings WHERE id IN ('${teamA}','${teamB}') AND status='scheduled')<>2 THEN RAISE EXCEPTION 'team not committed together'; END IF;
    END $$;
    RESET ROLE;
    INSERT INTO rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES
      ('provider','${first}','${other}','fixture-market',ARRAY['fixture-service'],'transactional test only'),
      ('inventory','${viewer}','${other}','fixture-market',ARRAY['fixture-service'],'transactional test only'),
      ('central_payer','${viewer}','${provider}','fixture-market',ARRAY['fixture-service'],'fixture treasury only'),
      ('coordinator','${viewer}','${other}','fixture-market',ARRAY['fixture-service'],'transactional test only');
    SET LOCAL ROLE service_role;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-10-01 10:00Z'); op uuid:=gen_random_uuid(); late uuid:=gen_random_uuid();
      base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
      doc jsonb; v jsonb; replay jsonb; hold_view jsonb; material text;
    BEGIN
      PERFORM set_config('test.rab_clock',to_timestamp(t-100)::text,true);
      doc:=jsonb_build_object('sourceVersion',1,'issuedAt',1,'expiresAt',${start},'viewerId','${viewer}',
        'appointment',base||jsonb_build_object('start',t,'end',t+3600),'candidates',jsonb_build_array(jsonb_build_object('id','${first}','time_zone','UTC')));
      BEGIN
        PERFORM rab_publish_from_source('${viewer}','inventory',doc,repeat('6',64));
        RAISE EXCEPTION 'self asserted inventory';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'source_not_authorized' THEN RAISE; END IF; END;
      v:=rab_publish_from_source('${other}','inventory',doc,repeat('6',64));
      IF v IS DISTINCT FROM rab_publish_from_source('${other}','inventory',doc,repeat('6',64)) THEN RAISE EXCEPTION 'source replay changed'; END IF;
      BEGIN
        PERFORM rab_publish_from_source('${other}','inventory',doc||'{"candidates":[]}'::jsonb,repeat('6',64));
        RAISE EXCEPTION 'changed content reused source stamp';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'inventory_revision_conflict' THEN RAISE; END IF; END;
      ${seedOffer(coordinated,first,"6".repeat(64),"t",1)}
      ${act(coordinated,first,provider,"accept",1,0)}
      v:=rab_owner_review('${other}','${coordinated}');material:=v->>'review';
      IF v->>'accepted' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'actual acceptance unreadable'; END IF;
      IF rab_owner_action('${other}','${coordinated}',late,'read',NULL)->>'state'<>'unknown' THEN RAISE EXCEPTION 'timeout treated as absence'; END IF;
      IF rab_owner_action('${other}','${coordinated}',late,'fence',NULL)->>'state'<>'no_effect'
        OR rab_owner_reserve('${other}',late,'${coordinated}','late',material,'late-hold','fixture-only',4000,'USD',to_timestamp(t))<>'no_effect' THEN RAISE EXCEPTION 'late execution was not fenced'; END IF;
      BEGIN
        PERFORM rab_owner_reserve('${other}',op,'${coordinated}','logical-effect',material,'made-up','made-up',4000,'USD',to_timestamp(t));
        RAISE EXCEPTION 'owner accepted an unverified allowance';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'payer_evidence_required' THEN RAISE; END IF; END;
      BEGIN
        PERFORM rab_attest_payer_reservation('${other}','${coordinated}',op,'${other}','${viewer}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t));
        RAISE EXCEPTION 'coordinator attested its own exclusive funds';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'payer_source_not_authorized' THEN RAISE; END IF; END;
      PERFORM rab_attest_payer_reservation('${provider}','${coordinated}',op,'${other}','${viewer}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t));
      PERFORM rab_attest_payer_reservation('${provider}','${coordinated}',op,'${other}','${viewer}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t));
      BEGIN
        PERFORM rab_attest_payer_reservation('${provider}','${coordinated}',op,'${other}','${viewer}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',3999,'USD',to_timestamp(t));
        RAISE EXCEPTION 'payer receipt replayed with different amount';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'operation_key_conflict' THEN RAISE; END IF; END;
      BEGIN
        BEGIN
          PERFORM rab_withdraw_unsubmitted('${other}','${coordinated}',op,'fixture-approval',material);
          RAISE EXCEPTION 'coordinator withdrew payer funds';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'payer_source_not_authorized' THEN RAISE; END IF; END;
        v:=rab_withdraw_unsubmitted('${provider}','${coordinated}',op,'fixture-approval',material);
        IF v->>'state'<>'no_effect' OR v->>'operation'<>op::text OR v->'amountMinor'<>'4000' OR
          v IS DISTINCT FROM rab_withdraw_unsubmitted('${provider}','${coordinated}',op,'fixture-approval',material)
          THEN RAISE EXCEPTION 'unsubmitted receipt changed: %',v; END IF;
        IF rab_owner_reserve('${other}',op,'${coordinated}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t))<>'no_effect' OR
          rab_attest_payer_reservation('${provider}','${coordinated}',op,'${other}','${viewer}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t))<>'no_effect'
          THEN RAISE EXCEPTION 'old consent reopened fenced reservation'; END IF;
        BEGIN
          PERFORM rab_attest_payer_reservation('${provider}','${coordinated}',gen_random_uuid(),'${other}','${viewer}','other',material,'other-hold','new',4000,'USD',to_timestamp(t));
          RAISE EXCEPTION 'new key reopened original effect';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'original_effect_abandoned' THEN RAISE; END IF; END;
        BEGIN
          ${act(coordinated,first,viewer,"confirm",1,0)}
          RAISE EXCEPTION 'direct confirmation bypassed fence';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'original_effect_abandoned' THEN RAISE; END IF; END;
        BEGIN
          ${capture(coordinated,4000,'fixture-fenced')}
          RAISE EXCEPTION 'checkout bypassed fence';
        EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'original_effect_abandoned' THEN RAISE; END IF; END;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      PERFORM rab_owner_reserve('${other}',op,'${coordinated}','logical-effect',material,'exclusive-fixture-hold','fixture-approval',4000,'USD',to_timestamp(t));
      BEGIN
        PERFORM rab_withdraw_unsubmitted('${provider}','${coordinated}',op,'fixture-approval',material);
        RAISE EXCEPTION 'accepted work incorrectly abandoned';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'unsubmitted_absence_not_proved' THEN RAISE; END IF; END;
      BEGIN
        ${act(coordinated,first,viewer,"confirm",1,0)}
        RAISE EXCEPTION 'independent booking bypassed central reservation';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'coordinator_reservation_active' THEN RAISE; END IF; END;
      v:=rab_owner_action('${other}','${coordinated}',op,'execute',${proof(first)});
      replay:=rab_owner_action('${other}','${coordinated}',op,'execute',NULL);
      IF replay IS DISTINCT FROM v OR v->>'state' IS DISTINCT FROM 'confirmed' OR v->>'currentlyActive' IS DISTINCT FROM 'true'
        OR v->'receipt'->>'offerId' IS DISTINCT FROM '${coordinated}' THEN RAISE EXCEPTION 'owner replay not bound to RAB receipt: %',v; END IF;
      v:=rab_reconcile_owner_operation('${other}','${coordinated}',op);
      IF v->'receipt' IS DISTINCT FROM replay->'receipt' OR v->'attempts' IS DISTINCT FROM '[]'::jsonb OR v->>'paymentStatus'='paid'
      THEN RAISE EXCEPTION 'booking confirmation fabricated collection'; END IF;
      BEGIN
        ${capture(coordinated,4000,'fixture-unapproved-change',500)}
        RAISE EXCEPTION 'centrally approved payer charged extra';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'fresh_payer_approval_required' THEN RAISE; END IF; END;
      BEGIN
        ${capture(coordinated,4000,'fixture-reconciled')}
        v:=rab_reconcile_owner_operation('${other}','${coordinated}',op);
        IF v->'attempts'->0->>'capturedMinor' IS DISTINCT FROM '4000' OR v->'receipt' IS DISTINCT FROM replay->'receipt'
        THEN RAISE EXCEPTION 'reconciliation lost the booking or collection'; END IF;
        IF ${process.env.TRIPS_VERIFY_INDEPENDENT_COPY==='1'?'true':'false'} THEN
          DECLARE venue uuid:=gen_random_uuid(); copy_command uuid:=gen_random_uuid(); old_receipt jsonb:=v;
            item uuid; copied_item uuid; copied_trip uuid; source_version bigint; result jsonb;
          BEGIN
            INSERT INTO places(id,name,normalized_name,city,status) VALUES(venue,'Public square','public square','fixture-market','active');
            SELECT version INTO source_version FROM trips WHERE id='${trip}';
            result:=trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'trip_id','${trip}','actor_user_id','${viewer}',
              'type','ADD_PLAN','expected_trip_version',source_version,'idempotency_key',gen_random_uuid()::text,
              'payload',jsonb_build_object('source_type','place','source_id',venue,'title','My personal note','location_is_private',false)));
            IF result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'independent copy source %',result; END IF;
            item:=(result#>>'{result,id}')::uuid;
            SELECT version INTO source_version FROM trips WHERE id='${trip}';
            result:=trip_place_snapshot('${viewer}','${trip}',source_version,ARRAY[item],copy_command);
            copied_trip:=(result->>'trip')::uuid;
            IF copied_trip IS NULL OR copied_trip='${trip}' THEN RAISE EXCEPTION 'independent copy failed %',result; END IF;
            SELECT id INTO STRICT copied_item FROM trip_plan_items WHERE trip_id=copied_trip AND status='tentative' AND notes IS NULL AND starts_at IS NULL;
            BEGIN
              PERFORM rab_owner_action('${other}',copied_item,op,'reconcile',NULL);
              RAISE EXCEPTION 'original payer operation accepted against copied item';
            EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'source_not_authorized' THEN RAISE; END IF; END;
            IF copied_item=item OR EXISTS(SELECT FROM rent_buddy_bookings WHERE trip_id=copied_trip)
              OR EXISTS(SELECT FROM trip_reservations WHERE trip_id=copied_trip)
              OR EXISTS(SELECT FROM rab_owner_operations WHERE booking_id=copied_item)
              OR trip_place_snapshot('${viewer}','${trip}',source_version,ARRAY[item],copy_command)->>'trip' IS DISTINCT FROM copied_trip::text
              OR rab_reconcile_owner_operation('${other}','${coordinated}',op) IS DISTINCT FROM old_receipt
            THEN RAISE EXCEPTION 'independent copy reused approval or changed the original receipt'; END IF;
          END;
        END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      ${act(coordinated,first,provider,"release",1,1)}
      v:=rab_owner_action('${other}','${coordinated}',op,'fence',NULL);
      IF v->>'state'<>'confirmed' OR v->>'currentlyActive'<>'false' OR v->'receipt' IS DISTINCT FROM replay->'receipt' THEN RAISE EXCEPTION 'history or current assignment lost'; END IF;
    END $$;
    RESET ROLE;
    INSERT INTO rab_pilot_markets VALUES('00000000-0000-4000-8000-000000000555','fixture-market','fixture-service',40.1,-73.2,10,'${YEAR}-10-01','${YEAR}-12-01','fixture only');
    INSERT INTO rab_trial_participants(market_id,traveler,experiment,arm) VALUES('00000000-0000-4000-8000-000000000555','${viewer}','gap','invitation');
    UPDATE trips SET destination_city='fixture-market',destination_lat=40.1,destination_lng=-73.2 WHERE id='${trip}';
    SET LOCAL ROLE service_role;
    DO $$ DECLARE t bigint:=extract(epoch FROM timestamptz '${YEAR}-11-01 10:00Z'); req uuid:=gen_random_uuid(); proposal uuid:=gen_random_uuid();
      series uuid:=gen_random_uuid(); intro uuid:=gen_random_uuid(); edition jsonb; pkg uuid; th uuid; result jsonb; v bigint; seed_id uuid;
      base jsonb:='{"market":"fixture-market","service":"fixture-service","required":{},"preferred":{}}';
      shared jsonb:='{"city":"fixture-market","service":"fixture-service","startArea":"Station","finishArea":"Station","areaLat":40.1,"areaLng":-73.2,"zone":"UTC","party":1,"minutes":60,"budgetMinor":5000,"language":"en","goal":"walk","transport":"walk","accessibility":"step-free"}';
      content jsonb:='{"title":"Walk","market":"fixture-market","service":"fixture-service","audience":"Travelers","hours":1,"feeMinor":4000,"capacity":2,"itinerary":["Square"],"meeting":"Station","includes":["Guide"],"excludes":["Snacks"],"addons":[],"transport":"Walk","accessibility":"Step-free","fallback":"Covered arcade"}';
      plan jsonb:='{"finishArea":"Station","expensesMinor":500,"fallback":"Covered arcade","stops":[{"area":"Square and return","minutes":60,"required":true}]}';
      snapshot jsonb;
    BEGIN
      PERFORM set_config('test.rab_clock',to_timestamp(t-3600)::text,true);
      UPDATE rent_buddy_profiles SET categories=ARRAY['fixture-service'],languages=ARRAY['en'],meetup_base_lat=40.1,meetup_base_lng=-73.2,min_notice_hours=0 WHERE id='${first}';
      PERFORM rab_studio_edit('${provider}',series,0,'save',content);
      BEGIN
        PERFORM rab_studio_edit('${other}',series,1,'submit','{}'); RAISE EXCEPTION 'wrong author submitted edition';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'studio_unavailable' THEN RAISE; END IF; END;
      PERFORM rab_studio_edit('${provider}',series,1,'submit','{}');
      edition:=rab_studio_edit('${viewer}',series,1,'approve','{}');pkg:=(edition->>'packageId')::uuid;
      IF (SELECT rab_studio_content FROM rent_buddy_packages WHERE id=pkg) IS DISTINCT FROM content THEN RAISE EXCEPTION 'Studio projection lost terms'; END IF;
      ${publishSlot("c4",first,"t+86400",1)}
      ${seedOffer(studioBooking,first,"c4".repeat(32),"t+86400",1).replace("rab_rescue_of,rab_rescue_revision)","rab_rescue_of,rab_rescue_revision,package_id)").replace("NULL,NULL);","NULL,NULL,pkg);")}
      ${act(studioBooking,first,provider,"accept",1,0)}
      ${act(studioBooking,first,viewer,"confirm",1,0)}
      PERFORM rab_studio_edit('${provider}',series,1,'save',content||'{"title":"Revised walk"}');
      PERFORM rab_studio_edit('${provider}',series,2,'submit','{}');
      PERFORM rab_studio_edit('${viewer}',series,2,'approve','{}');
      IF (SELECT is_active FROM rent_buddy_packages WHERE id=pkg) OR
        (SELECT rab_experience_receipt->'content' FROM rent_buddy_bookings WHERE id='${studioBooking}') IS DISTINCT FROM content THEN RAISE EXCEPTION 'purchased edition was rewritten'; END IF;
      BEGIN UPDATE rent_buddy_packages SET price_usd=1 WHERE id=pkg; RAISE EXCEPTION 'legacy update overwrote purchased edition';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'purchased_edition_immutable' THEN RAISE; END IF; END;
      PERFORM rab_studio_edit('${provider}',series,2,'pause','{}');
      INSERT INTO rab_radar_preferences VALUES('${first}',true,true,10,'UTC','09:00','18:00',ARRAY['fixture-service'],1);
      result:=rab_trial_assign('${viewer}','${trip}','fixture-window','gap',to_timestamp(t),to_timestamp(t+3600));req:=(result->>'id')::uuid;
      IF result IS DISTINCT FROM rab_trial_assign('${viewer}','${trip}','fixture-window','gap',to_timestamp(t),to_timestamp(t+3600)) THEN RAISE EXCEPTION 'assignment changed'; END IF;
      UPDATE rab_radar_preferences SET enabled=false WHERE buddy_id='${first}';
      SELECT version INTO v FROM trips WHERE id='${trip}';
      PERFORM rab_open_gap('${viewer}',req,'${trip}',v,'fixture-window',to_timestamp(t),to_timestamp(t+3600),shared);
      IF EXISTS(SELECT FROM rab_radar_visible('${first}',req)) THEN RAISE EXCEPTION 'Radar opted in a new Buddy'; END IF;
      UPDATE rab_radar_preferences SET enabled=true WHERE buddy_id='${first}';
      IF NOT EXISTS(SELECT FROM rab_radar_visible('${first}',req)) THEN RAISE EXCEPTION 'eligible local request missing'; END IF;
      IF (SELECT count(*) FROM rab_radar_claim(req))<>1 OR EXISTS(SELECT FROM rab_radar_claim(req)) THEN RAISE EXCEPTION 'Radar delivery was lost or repeated'; END IF;
      BEGIN
        UPDATE rent_buddy_requests SET lat=45 WHERE id=req;
        IF EXISTS(SELECT FROM rab_radar_visible('${first}',req)) THEN RAISE EXCEPTION 'radius bypass'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      BEGIN
        INSERT INTO blocks(blocker_id,blocked_id) VALUES('${provider}','${viewer}');
        IF EXISTS(SELECT FROM rab_radar_visible('${first}',req)) THEN RAISE EXCEPTION 'blocked brief shown'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      INSERT INTO rent_buddy_offers(id,request_id,buddy_profile_id,buddy_user_id,proposed_price_usd,proposed_start,proposed_end,meetup_location,status,expires_at,payment_mode,rab_gap_plan)
        VALUES(proposal,req,'${first}','${provider}',40,to_timestamp(t),to_timestamp(t+3600),'Station','pending',to_timestamp(t),'full_in_app',plan);
      BEGIN UPDATE rent_buddy_offers SET proposed_end=to_timestamp(t+3601) WHERE id=proposal; RAISE EXCEPTION 'firm return exceeded';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'gap_plan_changed' THEN RAISE; END IF; END;
      snapshot:=rab_market_offer_terms('${viewer}',proposal);
      ${publishSlot("c3",first,"t",1)}
      ${seedOffer(gapBooking,first,"c3".repeat(32),"t",1).replace("rab_rescue_of,rab_rescue_revision)","rab_rescue_of,rab_rescue_revision,offer_id,request_id,rab_market_offer_terms,payment_mode)").replace("NULL,NULL);","NULL,NULL,proposal,req,snapshot,'full_in_app');")}
      ${act(gapBooking,first,provider,"accept",1,0)}
      BEGIN
        UPDATE trips SET version=version+1 WHERE id='${trip}';
        ${act(gapBooking,first,viewer,"confirm",1,0)}
        RAISE EXCEPTION 'confirmation survived a changed trip';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'gap_changed' THEN RAISE; END IF; END;
      ${act(gapBooking,first,viewer,"confirm",1,0)}
      IF (SELECT rab_gap_receipt->'plan' FROM rent_buddy_bookings WHERE id='${gapBooking}') IS DISTINCT FROM plan THEN RAISE EXCEPTION 'accepted plan lost'; END IF;
      IF NOT EXISTS(SELECT FROM rab_trip_projections WHERE request_id='${gapBooking}' AND active) THEN RAISE EXCEPTION 'no pending writeback'; END IF;
      IF NOT EXISTS(SELECT FROM rab_trial_report() r WHERE r->>'experiment'='gap' AND r->>'assigned'='1') THEN RAISE EXCEPTION 'pilot denominator lost'; END IF;
      BEGIN
        INSERT INTO rab_proposal_effort VALUES(gen_random_uuid(),req,'${first}',300,'abandoned',now());
        IF NOT EXISTS(SELECT FROM rab_trial_operations() r WHERE r->>'abandonedEffortSeconds'='300' AND r->>'paidUsdMinorPerDeliveredHour' IS NULL) THEN RAISE EXCEPTION 'unknown payout or abandoned effort wrong'; END IF;
        ${act(gapBooking,first,provider,"release",1,1)}
        IF EXISTS(SELECT FROM rab_gap_recovery_consents WHERE booking_id='${gapBooking}') THEN RAISE EXCEPTION 'cancellation silently shared another brief'; END IF;
        seed_id:=rab_reopen_gap('${viewer}','${gapBooking}',v,'renewed-window',to_timestamp(t+60),to_timestamp(t+3660),shared||'{"goal":"Revised public goal"}');
        IF seed_id IS DISTINCT FROM rab_reopen_gap('${viewer}','${gapBooking}',v,'renewed-window',to_timestamp(t+60),to_timestamp(t+3660),shared||'{"goal":"Revised public goal"}')
          OR (SELECT request_id FROM rab_pilot_enrollments WHERE id=req)<>req OR (SELECT rab_gap_receipt->'plan' FROM rent_buddy_bookings WHERE id='${gapBooking}') IS DISTINCT FROM plan THEN RAISE EXCEPTION 'replacement replay changed history'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      FOR i IN 1..5 LOOP
        seed_id:=(ARRAY[${demandTravelers.map(id=>`'${id}'::uuid`).join(",")}])[i];
        INSERT INTO rent_buddy_waitlist(user_id,city,category,created_at,status) VALUES(seed_id,'fixture-market','fixture-service','${YEAR}-10-10','active');
        IF i<5 AND EXISTS(SELECT FROM rab_unmet_demand('${YEAR}-10-01')) THEN RAISE EXCEPTION 'small cohort leaked'; END IF;
      END LOOP;
      result:=rab_private_insights('${first}','${YEAR}-10-01');
      IF result->'unmetDemand'->0->>'travelers' IS DISTINCT FROM '5' THEN RAISE EXCEPTION 'insights missing aggregate %',result; END IF;
      PERFORM rab_staffing_action('${provider}','fixture-market','fixture-service','${YEAR}-10-01','Recruit another guide',false);
      PERFORM rab_staffing_action('${provider}','fixture-market','fixture-service','${YEAR}-10-01','Recruit another guide',true);
      IF NOT EXISTS(SELECT FROM rab_staffing_cases WHERE state='completed' AND demand_count=5) THEN RAISE EXCEPTION 'staffing case missing'; END IF;
      BEGIN
        PERFORM rab_referral_request('${viewer}','${gapBooking}','fixture-market','fixture-service','referral',true);
        PERFORM rab_intro_action('${provider}',intro,'${gapBooking}','${second}','fixture-market','fixture-service','suggest',NULL);
        PERFORM rab_intro_action('${viewer}',intro,NULL,NULL,NULL,NULL,'approve','{"name":"T","goal":"Walk","language":"en"}');
        PERFORM rab_referral_request('${viewer}','${gapBooking}','fixture-market','fixture-service','referral',false);
        IF NOT EXISTS(SELECT FROM rab_introductions ri WHERE ri.id=intro AND ri.state='withdrawn' AND ri.shared IS NULL AND thread_id IS NULL) THEN RAISE EXCEPTION 'withdrawal failed'; END IF;
        RAISE EXCEPTION USING ERRCODE='ZX001';
      EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
      UPDATE rent_buddy_profiles SET city='next-fixture' WHERE id='${second}';
      UPDATE rab_provider_evidence SET facts=facts||'{"market":"next-fixture"}' WHERE buddy_id='${second}';
      BEGIN
        PERFORM rab_intro_action('${provider}',intro,'${handOld}','${second}','next-fixture','fixture-service','suggest',NULL);
        RAISE EXCEPTION 'unsolicited recommendation succeeded';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'intro_unavailable' THEN RAISE; END IF; END;
      PERFORM rab_referral_request('${viewer}','${handOld}','next-fixture','fixture-service','next_city',true);
      PERFORM rab_intro_action('${provider}',intro,'${handOld}','${second}','next-fixture','fixture-service','suggest',NULL);
      BEGIN PERFORM rab_intro_action('${other}',intro,NULL,NULL,NULL,NULL,'accept',NULL); RAISE EXCEPTION 'recipient bypassed traveler approval';
      EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'intro_changed' THEN RAISE; END IF; END;
      PERFORM rab_intro_action('${viewer}',intro,NULL,NULL,NULL,NULL,'approve','{"name":"T","goal":"Walk","language":"en"}');
      IF EXISTS(SELECT FROM rab_introductions WHERE id=intro AND thread_id IS NOT NULL) THEN RAISE EXCEPTION 'premature introduction'; END IF;
      result:=rab_intro_action('${other}',intro,NULL,NULL,NULL,NULL,'accept',NULL);th:=(result->>'threadId')::uuid;
      IF result IS DISTINCT FROM rab_intro_action('${other}',intro,NULL,NULL,NULL,NULL,'accept',NULL) OR
        (SELECT count(*) FROM message_thread_members WHERE thread_id=th)<>2 OR EXISTS(SELECT FROM message_thread_members WHERE thread_id=th AND user_id='${provider}') THEN RAISE EXCEPTION 'incorrect introduction audience or replay'; END IF;
    END $$;
    ROLLBACK;`);
    assert.equal(result.status, 0, result.stderr);
    test.diagnostic("Fixed-price handoff in USD minor units: 4225 captured, 1107 service delivered, 225 tip retained by original Buddy, 2805 refunded once, 110 commission and 88 tax retained, 2000 captured for the successor.");
    test.diagnostic("Verified pilot scenarios on disposable PostgreSQL: " + pilotCases.join(", "));
  },
);

// 4399 closed these to clients; the row policies and older files proved above are still there.
import { clientRightsAsBefore4399 } from "./clientRights.js";
clientRightsAsBefore4399("rent_buddy_reviews", "buddy_reviews");
