-- Behaviour checks run on the finished database of every order. Each block runs
-- alone and is rolled back. The printed value, or the SQLSTATE and message, is the
-- result; compare.mjs lists the checks whose result depends on the history.
-- Everything above the first check runs before each check.
-- Money helpers for the checks below: post one ledger transaction the way both servers do, open
-- a booking with PR 827's cumulative allocation, accept a lost dispute with release's evidence.
CREATE FUNCTION pg_temp.cw_post(key text, kind text, booking text, lines jsonb) RETURNS text LANGUAGE plpgsql AS $$
DECLARE l record; entries jsonb := '[]'; credit bigint := 0; best text; top bigint := 0; account text;
BEGIN
  FOR l IN SELECT k, v::bigint AS amount FROM jsonb_each_text(lines) AS x(k, v) ORDER BY k LOOP
    account := public.payment_account_ensure(jsonb_build_object('account_type',l.k,'currency','USD') || CASE l.k
      WHEN 'user_payable' THEN '{"owner_kind":"user","profile_id":"00000000-0000-4000-a000-00000000000a"}'::jsonb
      WHEN 'processor_clearing' THEN '{"owner_kind":"processor","owner_label":"fixture"}'::jsonb
      ELSE '{"owner_kind":"platform","owner_label":"portava"}'::jsonb END)->>'account_id';
    entries := entries || jsonb_build_object('account_id',account,'amount_minor',l.amount,'entry_reason',
      CASE WHEN cw_post.kind<>'capture' THEN cw_post.kind WHEN l.k IN ('platform_revenue','hold_reserve') THEN 'platform_fee' ELSE 'principal' END);
    IF l.amount > 0 THEN credit := credit + l.amount; END IF;
    IF l.amount > top THEN top := l.amount; best := account; END IF;
  END LOOP;
  PERFORM public.payment_post_transaction(jsonb_build_object('scope','rab_payments','idempotency_key',key,'kind',kind,'currency','USD',
    'original_currency','USD','original_amount_minor',credit,'cause_kind','booking','cause_id',booking,'subject_kind','booking','subject_id',booking,
    'attribution_version','cw','beneficiary_account_id',best,'occurred_at','2026-12-01T00:00:00Z','entries',entries));
  SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
  RETURN kind || ' booked';
END $$;
CREATE FUNCTION pg_temp.cw_cumulative_booking() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.feature_flags SET enabled=true WHERE flag='rab_cumulative_booking_allocation';
  INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,category,city,duration_h,status)
    VALUES ('00000000-0000-4000-b800-000000000041','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2027-06-01','food','Da Nang',2,'scheduled');
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    VALUES ('00000000-0000-4000-bd00-000000000041','00000000-0000-4000-b800-000000000041',1,'fixture','cw-pay-41','cw','00000000-0000-4000-bb00-000000000001','destination','succeeded','USD',2000,2000,0,0,0,200,0,0,1000,'fixture','none','VN','VN',2000);
  SET LOCAL session_replication_role = origin;
END $$;
CREATE FUNCTION pg_temp.cw_lose_dispute(payment text, booking text, amount bigint) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.rent_buddy_booking_payments SET state='reversed', disputes=jsonb_build_object('cw-dispute',jsonb_build_object('reconcile',null,
    'accepted',jsonb_build_object('state','lost','amountMinor',amount,'currency','USD','updatedAt','2026-12-01T00:00:00.000Z'))) WHERE id=payment::uuid;
  RETURN pg_temp.cw_post('rabpay:'||payment||':dispute:cw-dispute:lost','chargeback',booking,jsonb_build_object('user_payable',-amount,'processor_clearing',amount));
END $$;
CREATE FUNCTION pg_temp.cw_balance(booking text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(kind || '=' || total, ' ' ORDER BY kind) FROM (SELECT a.account_type AS kind, sum(e.amount_minor) AS total FROM public.payment_ledger_entries e
    JOIN public.payment_transactions t ON t.id=e.transaction_id JOIN public.payment_accounts a ON a.id=e.account_id WHERE t.subject_id=booking GROUP BY 1) x
$$;
CREATE FUNCTION pg_temp.cw_allocated() RETURNS text LANGUAGE plpgsql AS $$
DECLARE answer text;
BEGIN
  IF to_regclass('public.rent_buddy_ledger_allocation_cursors') IS NULL THEN RETURN 'no allocation table'; END IF;
  EXECUTE $q$SELECT string_agg(kind||' '||amount_minor||'/'||fee_minor,', ' ORDER BY kind) FROM public.rent_buddy_ledger_allocation_cursors$q$ INTO answer;
  RETURN answer;
END $$;
-- A booking whose commission PR 827 holds until the traveler confirms: its verified capture, and a dispute proof if asked.
CREATE FUNCTION pg_temp.cw_held_commission(disputed boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,category,city,duration_h,status,ledger_allocation_version,hold_booking_commission,booking_rate_terms)
    VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2026-11-01','food','Da Nang',2,'completed',2,true,
      '{"version":"cw","buddyCommissionBps":1000,"launchCashShareBps":0,"referralNetCommissionBps":0}');
  INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,intent_ref,intent_state,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
    VALUES ('00000000-0000-4000-bd00-000000000042','00000000-0000-4000-b800-000000000042',1,'fixture','cw-pay-42','cw-intent-42','succeeded','cw','00000000-0000-4000-bb00-000000000001','destination','succeeded','USD',2000,2000,0,0,0,200,0,0,1000,'rab-booking/cw','none','VN','VN',2000);
  INSERT INTO public.rent_buddy_commission_proofs(booking_id,payment_id,provider,event_id,kind,reference,currency,amount_minor,booked_commission_minor,collected_fee_minor,rate_version,occurred_at)
    VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-bd00-000000000042','fixture','cw-ev-1','capture','cw-intent-42','USD',2000,200,200,'rab-booking/cw','2026-11-01');
  IF disputed THEN INSERT INTO public.rent_buddy_commission_proofs(booking_id,payment_id,provider,event_id,kind,reference,currency,amount_minor,occurred_at)
    VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-bd00-000000000042','fixture','cw-ev-2','dispute','cw-dispute','USD',0,'2026-11-02'); END IF;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.cw_post('rabpay:00000000-0000-4000-bd00-000000000042:v2:capture:0:0:2000:200:'||repeat('c',64),'capture','00000000-0000-4000-b800-000000000042','{"processor_clearing":-2000,"user_payable":1800,"hold_reserve":200}');
END $$;

-- check: service role access to ranking_debug_samples (select, insert) and its purge flag
SELECT has_table_privilege('service_role','public.ranking_debug_samples','SELECT'), has_table_privilege('service_role','public.ranking_debug_samples','INSERT'), EXISTS(SELECT FROM public.feature_flags WHERE flag='ranking_debug_samples_purge_enabled');
-- check: the four privileges 4383 grants (audit select, recommendations select, shadow select, rate insert)
SELECT has_table_privilege('service_role','public.discovery_admin_audit_events','SELECT'), has_table_privilege('service_role','public.recommendations','SELECT'), has_table_privilege('service_role','public.discovery_shadow_serves','SELECT'), has_table_privilege('service_role','public.creator_rule_versions','INSERT');
-- check: a direct read of Trail audit history as the service role (the release admin console before 59b39c6f3)
SET LOCAL ROLE service_role;
SELECT detail FROM public.discovery_admin_audit_events WHERE subject_id='cw-trail';
-- check: a new Trail audit row keeps its detail and key
INSERT INTO public.discovery_admin_audit_events(action,subject_kind,subject_id,reason,detail,idempotency_key) VALUES ('trail_lifecycle','trail','cw-new','check','{"request":{"to":"archived"},"from":"active","to":"archived"}','cw-new-key') RETURNING detail, idempotency_key;
-- check: release shadow insert without observed_at has a source time
INSERT INTO public.discovery_shadow_serves AS s (user_id,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,displaced_count,top_changed,engine_mode,mode_reason)
VALUES ('00000000-0000-4000-a000-00000000000b','x','x',1,0,20,1,0,0,0,0,false,'shadow','resolved') RETURNING observed_at IS NOT NULL, coalesce(to_jsonb(s)->>'has_source_time','(no column)');
-- check: rows kept from a release shadow insert once the observed_at clock is selected
UPDATE public.feature_flags SET enabled=true, metadata=coalesce(metadata,'{}')||'{"clock":"observed_at"}' WHERE flag='discovery_shadow_retention_enabled';
WITH i AS (INSERT INTO public.discovery_shadow_serves(user_id,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,displaced_count,top_changed,engine_mode,mode_reason)
VALUES ('00000000-0000-4000-a000-00000000000b','y','y',1,0,20,1,0,0,0,0,false,'shadow','resolved') RETURNING 1) SELECT count(*) FROM i;
-- check: release trail_open write to rank_events
INSERT INTO public.rank_events(user_id,item_id,surface,event_type,outcome) VALUES ('00000000-0000-4000-a000-00000000000b','trail/cw-9','discovery','trail_open','analytics') RETURNING 'stored';
-- check: trail_open history still present
SELECT count(*) FROM public.rank_events WHERE event_type='trail_open';
-- check: clearing the wishlist leaves a separate community save (saved_count, rows)
INSERT INTO public.discovery_places(id,osm_id,name,city,place_type,category,source,status,saved_count) VALUES ('00000000-0000-4000-bf00-000000000001','node/900000002','x','','place','places','osm','active',1);
INSERT INTO public.discovery_place_saves(user_id,place_id) VALUES ('00000000-0000-4000-a000-00000000000b','00000000-0000-4000-bf00-000000000001');
INSERT INTO public.wishlist_places(user_id,place_id,place_data) VALUES ('00000000-0000-4000-a000-00000000000b','node/900000002','{}');
DELETE FROM public.wishlist_places WHERE user_id='00000000-0000-4000-a000-00000000000b';
SELECT saved_count,(SELECT count(*) FROM public.discovery_place_saves s WHERE s.place_id=p.id) FROM public.discovery_places p WHERE id='00000000-0000-4000-bf00-000000000001';
-- check: PR 827 bookmark sync for a hidden place
INSERT INTO public.discovery_places(osm_id,name,city,place_type,category,source,status,saved_count) VALUES ('node/900000001','x','','place','places','osm','hidden',0);
INSERT INTO public.wishlist_places(user_id,place_id,place_data) VALUES ('00000000-0000-4000-a000-00000000000b','node/900000001','{}');
SELECT public.sync_discovery_osm_bookmark('00000000-0000-4000-a000-00000000000b','node/900000001','{"name":"x"}',NULL);
-- check: late serve request once the served_at clock is selected
UPDATE public.feature_flags SET metadata=coalesce(metadata,'{}')||'{"clock":"served_at"}' WHERE flag='discovery_serve_log_retention_enabled';
SELECT public.record_discovery_serve_request(jsonb_build_object('id','AAAAAAAAAAAAAAAAAA4059','viewer_class','anonymous','session_id',gen_random_uuid(),'surface','discovery','serve_point',1,'model_version','probe','served_count',0,'served_at',now()-interval '31 days'));
-- check: 4362 delivery of a mention notice the recipient never consented to (outcome, id, stored rows)
WITH r AS MATERIALIZED (SELECT public.notification_insert_unless_duplicate(jsonb_build_object('user_id','00000000-0000-4000-a000-00000000000c','actor_id','00000000-0000-4000-a000-00000000000a','category','pulse','event_type','pulse.user_tagged','title','cw-t','body','b','source_type','post','source_id','00000000-0000-4000-b400-000000000009'),'[]'::jsonb) AS v)
SELECT v->>'outcome', (v->'row'->>'id') IS NOT NULL FROM r;
SELECT count(*) FROM public.notifications WHERE title='cw-t';
-- check: the same notice through the dispatching overload
SELECT public.notification_insert_unless_duplicate(jsonb_build_object('user_id','00000000-0000-4000-a000-00000000000c','actor_id','00000000-0000-4000-a000-00000000000a','category','pulse','event_type','pulse.user_tagged','title','cw-t','body','b','source_type','post','source_id','00000000-0000-4000-b400-000000000009'),'[]'::jsonb,'{}'::jsonb)->>'outcome';
-- check: a permitted mention notice through the dispatching overload
DELETE FROM public.notifications WHERE id='00000000-0000-4000-b500-000000000003';
SELECT public.notification_insert_unless_duplicate(jsonb_build_object('user_id','00000000-0000-4000-a000-00000000000b','actor_id','00000000-0000-4000-a000-00000000000a','category','pulse','event_type','pulse.user_tagged','title','cw-t','body','b','source_type','post','source_id','00000000-0000-4000-b400-000000000001'),'[]'::jsonb,'{}'::jsonb)->>'outcome';
-- check: a server that inserts a notice directly, as PR 827's and main's do
SET LOCAL request.path='/notifications';
SET LOCAL ROLE service_role;
INSERT INTO public.notifications(user_id,category,event_type,priority,title,body) VALUES ('00000000-0000-4000-a000-00000000000b','system','system.notice','normal','cw-d','b') RETURNING 'stored';
-- check: a push retry worker that claims without a nonce, as PR 827's and main's do
INSERT INTO public.push_retry_queue(user_id,tokens,payload,status,next_retry_at) VALUES ('00000000-0000-4000-a000-00000000000b','{}','{}','queued',now());
UPDATE public.push_retry_queue SET status='processing',updated_at=now() WHERE status='queued' AND user_id='00000000-0000-4000-a000-00000000000b' RETURNING 'claimed';
-- check: release mention of someone who allows 'interacted' when only the tagger follows
INSERT INTO public.user_follows(follower_id,following_id) VALUES ('00000000-0000-4000-a000-00000000000a','00000000-0000-4000-a000-00000000000d');
INSERT INTO public.tags(source_type,source_id,tagger_id,tagged_user_id,status) VALUES ('post','00000000-0000-4000-b400-000000000002','00000000-0000-4000-a000-00000000000a','00000000-0000-4000-a000-00000000000d','approved') RETURNING 'stored';
-- check: pending Memory tag inserted directly for someone who turned tagging off
DELETE FROM public.memory_tags WHERE tagged_user_id='00000000-0000-4000-a000-00000000000c';
INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES ('00000000-0000-4000-b300-000000000001','00000000-0000-4000-a000-00000000000c','pending') RETURNING 'stored';
-- check: studio approval leaves the tour route on the old package (old route, new route)
CREATE OR REPLACE FUNCTION public.rab_provider_scope(p_buddy uuid,p_market text,p_service text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
INSERT INTO public.rent_buddy_package_itineraries(package_id,stops) VALUES ('00000000-0000-4000-b700-000000000001','[{"name":"A"}]');
SELECT public.rab_studio_edit('00000000-0000-4000-a000-00000000000a','00000000-0000-4000-b700-000000000001',0,'save','{"title":"t","audience":"a","market":"Da Nang","service":"food","hours":2,"feeMinor":2000,"capacity":2,"itinerary":[{"name":"N"}],"includes":["x"]}')->>'state';
SELECT public.rab_studio_edit('00000000-0000-4000-a000-00000000000a','00000000-0000-4000-b700-000000000001',1,'submit','{}')->>'state';
SELECT public.rab_studio_edit('00000000-0000-4000-a000-00000000000d','00000000-0000-4000-b700-000000000001',1,'approve','{}')->>'state';
SELECT p.is_active, EXISTS(SELECT FROM public.rent_buddy_package_itineraries i WHERE i.package_id=p.id) FROM public.rent_buddy_packages p WHERE buddy_id='00000000-0000-4000-b600-000000000001' ORDER BY p.is_active;
-- check: a host-trip join request survives an organizer change (share rows, request, approval)
SELECT public.set_rent_buddy_trip_sharing('00000000-0000-4000-a000-00000000000a','00000000-0000-4000-be00-000000000001','request_to_join',NULL,false);
SELECT public.request_rent_buddy_shared_trip('00000000-0000-4000-a000-00000000000b','00000000-0000-4000-b600-000000000001','00000000-0000-4000-be00-000000000001',NULL)->>'status';
UPDATE public.trips SET owner_id='00000000-0000-4000-a000-00000000000d' WHERE id='00000000-0000-4000-be00-000000000001';
SELECT (SELECT count(*) FROM public.rent_buddy_trip_shares), r.status, public.approve_rent_buddy_shared_trip('00000000-0000-4000-a000-00000000000d',r.trip_id,r.id,NULL,'cw-k')->>'status' FROM public.trip_join_requests r WHERE trip_id='00000000-0000-4000-be00-000000000001';
-- check: a traveler who left can file a host-trip request that cannot be approved
INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('00000000-0000-4000-be00-000000000001','00000000-0000-4000-a000-00000000000b','member','left');
SELECT public.set_rent_buddy_trip_sharing('00000000-0000-4000-a000-00000000000a','00000000-0000-4000-be00-000000000001','request_to_join',NULL,false);
SELECT public.request_rent_buddy_shared_trip('00000000-0000-4000-a000-00000000000b','00000000-0000-4000-b600-000000000001','00000000-0000-4000-be00-000000000001',NULL)->>'status';
SELECT public.approve_rent_buddy_shared_trip('00000000-0000-4000-a000-00000000000a',r.trip_id,r.id,NULL,'cw-k')->>'status' FROM public.trip_join_requests r WHERE trip_id='00000000-0000-4000-be00-000000000001';
-- check: an event chat counts as a private conversation for tagging
INSERT INTO public.message_threads(id,thread_type) VALUES ('00000000-0000-4000-c000-000000000001','direct');
INSERT INTO public.events(title,host_id,chat_thread_id) VALUES ('cw','00000000-0000-4000-a000-00000000000a','00000000-0000-4000-c000-000000000001');
INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('00000000-0000-4000-c000-000000000001','00000000-0000-4000-a000-00000000000a'),('00000000-0000-4000-c000-000000000001','00000000-0000-4000-a000-00000000000d');
INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('00000000-0000-4000-c000-000000000001','00000000-0000-4000-a000-00000000000a','a'),('00000000-0000-4000-c000-000000000001','00000000-0000-4000-a000-00000000000d','b');
SELECT count(*) FROM public.reciprocal_tag_dm_peers('00000000-0000-4000-a000-00000000000a',ARRAY['00000000-0000-4000-a000-00000000000d'::uuid]);
-- check: PR 827 counts a confirmed tour once when the host's bookings are on separate days (first, repeat, later revision, uses)
UPDATE public.feature_flags SET enabled=true WHERE flag='discovery_confirmed_tour_use';
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,package_id,booking_date,duration_h,city,category,status)
SELECT ('00000000-0000-4000-b800-00000000002'||n)::uuid,'00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-b700-000000000001',current_date+n,1,'Da Nang','food','in_progress' FROM generate_series(1,2) n;
INSERT INTO public.rent_buddy_package_itineraries(package_id,revision,stops,author_user_id,author_revision) VALUES ('00000000-0000-4000-b700-000000000001',1,'[{"landmark":"Market"}]','00000000-0000-4000-a000-00000000000a',1);
SELECT set_config('cw.k',coalesce(public.offer_booked_tour_use('00000000-0000-4000-b800-000000000021','00000000-0000-4000-a000-00000000000b',1)::text,''),true) IS NOT NULL;
SELECT itinerary_counted FROM public.confirm_booking_with_tour_use('00000000-0000-4000-b800-000000000021','00000000-0000-4000-a000-00000000000b','in_progress',1,nullif(current_setting('cw.k'),'')::uuid);
SELECT count(*) FROM public.confirm_booking_with_tour_use('00000000-0000-4000-b800-000000000021','00000000-0000-4000-a000-00000000000b','in_progress',1,nullif(current_setting('cw.k'),'')::uuid);
UPDATE public.rent_buddy_package_itineraries SET revision=2,author_revision=2 WHERE package_id='00000000-0000-4000-b700-000000000001';
SELECT itinerary_counted FROM public.confirm_booking_with_tour_use('00000000-0000-4000-b800-000000000022','00000000-0000-4000-a000-00000000000b','in_progress',1,nullif(current_setting('cw.k'),'')::uuid);
SELECT coalesce(sum(confirmed_uses),0) FROM authz.tour_revision_use_totals WHERE package_id='00000000-0000-4000-b700-000000000001';
-- check: PR 827's server accepts a second booking of one host for the same hours
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,category,city,duration_h,status) VALUES ('00000000-0000-4000-b800-000000000031','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2027-05-01','10:00','food','Da Nang',2,'scheduled');
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,start_time,category,city,duration_h,status) VALUES ('00000000-0000-4000-b800-000000000032','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000d','2027-05-01','11:00','food','Da Nang',2,'requested');
UPDATE public.rent_buddy_bookings SET status='scheduled',confirmed_at=now(),updated_at=now() WHERE id='00000000-0000-4000-b800-000000000032' RETURNING 'accepted';
-- check: ordinary booking insert, confirmation and completion under every trigger
SET LOCAL ROLE service_role;
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,category,city,duration_h,status) VALUES ('00000000-0000-4000-b800-000000000009','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2027-04-01','food','Da Nang',2,'pending') RETURNING status;
UPDATE public.rent_buddy_bookings SET status='confirmed' WHERE id='00000000-0000-4000-b800-000000000009' RETURNING status;
UPDATE public.rent_buddy_bookings SET status='completed',completed_at=now() WHERE id='00000000-0000-4000-b800-000000000009' RETURNING status;
-- check: blocking a person under every trigger
SET LOCAL ROLE service_role;
INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000a') RETURNING 'stored';
-- check: deleting an account's profile under every trigger
DELETE FROM public.profiles WHERE id='00000000-0000-4000-a000-00000000000c' RETURNING 'deleted';
-- check: PR 827's webhook write of a dispute (state without evidence)
UPDATE public.rent_buddy_booking_payments SET state='disputed', failure_reason='dispute opened' WHERE id='00000000-0000-4000-bd00-000000000001' RETURNING state;
-- check: PR 827 claims a payout the release worker already marked as sent without an answer
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,failure_code,created_at,updated_at)
VALUES ('00000000-0000-4000-bc00-000000000009','00000000-0000-4000-bb00-000000000001','fixture','2026-08','USD',500,'planned','cw-payout-9','cw','no_answer_recorded',now()-interval '3 days','2026-12-15');
SELECT public.claim_rent_buddy_payout_dispatch('00000000-0000-4000-bc00-000000000009','2026-12-15');
-- check: PR 827 claims a payout release asked for three days ago (answer, both clocks restarted)
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at)
VALUES ('00000000-0000-4000-bc00-000000000010','00000000-0000-4000-bb00-000000000001','fixture','2026-06','USD',500,'planned','cw-payout-10','cw',now()-interval '4 days',now()-interval '4 days');
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at='2026-12-15' WHERE id='00000000-0000-4000-bc00-000000000010' AND state='planned' AND failure_code IS NULL;
SET LOCAL session_replication_role = replica;
UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=first_dispatch_attempted_at-interval '3 days' WHERE id='00000000-0000-4000-bc00-000000000010';
SET LOCAL session_replication_role = origin;
SELECT public.claim_rent_buddy_payout_dispatch('00000000-0000-4000-bc00-000000000010','2026-12-15');
SELECT updated_at>now()-interval '1 hour',first_dispatch_attempted_at>now()-interval '1 hour' FROM public.rent_buddy_monthly_payouts WHERE id='00000000-0000-4000-bc00-000000000010';
-- check: release marks for sending a payout PR 827 sent three days ago without an answer
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at,first_dispatch_attempted_at)
VALUES ('00000000-0000-4000-bc00-000000000011','00000000-0000-4000-bb00-000000000001','fixture','2026-05','USD',500,'planned','cw-payout-11','cw',now()-interval '4 days',now()-interval '3 days',now()-interval '3 days');
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now() WHERE id='00000000-0000-4000-bc00-000000000011' AND state='planned' AND failure_code IS NULL RETURNING 'marked, so it is sent again';
-- check: release may hold a payout PR 827 has just sent without an answer
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,updated_at)
VALUES ('00000000-0000-4000-bc00-000000000012','00000000-0000-4000-bb00-000000000001','fixture','2026-04','USD',500,'planned','cw-payout-12','cw','2026-12-15');
SELECT public.claim_rent_buddy_payout_dispatch('00000000-0000-4000-bc00-000000000012','2026-12-15');
SELECT CASE WHEN failure_code='no_answer_recorded' THEN 'no: it reads as possibly sent' ELSE 'yes: it reads as never sent' END FROM public.rent_buddy_monthly_payouts WHERE id='00000000-0000-4000-bc00-000000000012';
-- check: release corrects the amount of a payout whose 23 hours have started, as it does since 4386 just before sending
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at)
VALUES ('00000000-0000-4000-bc00-000000000013','00000000-0000-4000-bb00-000000000001','fixture','2026-03','USD',1500,'planned','cw-payout-13','cw',now()-interval '1 hour','2026-12-15');
DO $$ BEGIN IF to_regprocedure('public.claim_rent_buddy_payout_dispatch(uuid,timestamptz)') IS NOT NULL THEN PERFORM public.claim_rent_buddy_payout_dispatch('00000000-0000-4000-bc00-000000000013','2026-12-15'); END IF; END $$;
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now(),adjustment_minor=public.rab_payout_balance(recipient_party_id,currency,id),amount_minor=amount_minor+public.rab_payout_balance(recipient_party_id,currency,id)
 WHERE id='00000000-0000-4000-bc00-000000000013' AND state='planned' AND failure_code IS NULL RETURNING 'marked to send ' || amount_minor;
-- check: the release payout planner meets a booking whose commission PR 827 holds
SET LOCAL session_replication_role = replica;
UPDATE public.rent_buddy_bookings SET hold_booking_commission=true WHERE id='00000000-0000-4000-b800-000000000002';
SET LOCAL session_replication_role = origin;
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,booking_payment_ids)
VALUES ('00000000-0000-4000-bc00-000000000008','00000000-0000-4000-bb00-000000000001','fixture','2026-07','USD',500,'planned','cw-payout-8','cw',ARRAY['00000000-0000-4000-bd00-000000000001'::uuid]) RETURNING state;
-- check: commission recognition reads Finance's settlement hold
SELECT prosrc LIKE '%rab_settlement_hold%' FROM pg_proc WHERE oid='public.reconcile_verified_booking_commission(uuid)'::regprocedure;
-- check: a mention notice keeps a deleted author's id (id kept, still shown)
DELETE FROM public.profiles WHERE id='00000000-0000-4000-a000-00000000000e';
SELECT actor_id IS NOT NULL, dismissed_at IS NULL FROM public.notifications WHERE id='00000000-0000-4000-b500-000000000007';
-- check: a payout is linked to a booking under Finance settlement hold
SET LOCAL session_replication_role = replica;
UPDATE public.rent_buddy_bookings SET rab_settlement_hold=true WHERE id='00000000-0000-4000-b800-000000000002';
SET LOCAL session_replication_role = origin;
UPDATE public.rent_buddy_booking_payments SET payout_id='00000000-0000-4000-bc00-000000000001' WHERE id='00000000-0000-4000-bd00-000000000001' RETURNING 'linked';
-- check: signed-in clients may insert post_media rows directly
SELECT has_column_privilege('authenticated','public.post_media','storage_path','INSERT');
-- check: clients may use what D1 is about (audit, recommendations and shadow select, rate insert; then PR 827's old purge), signed out then signed in
SELECT string_agg(has_table_privilege(r,'public.discovery_admin_audit_events','SELECT')||' '||has_table_privilege(r,'public.recommendations','SELECT')||' '||has_table_privilege(r,'public.discovery_shadow_serves','SELECT')||' '||has_table_privilege(r,'public.creator_rule_versions','INSERT')||' '||coalesce(has_function_privilege(r,to_regprocedure('public.purge_discovery_requests_by_creation_time(integer)'),'EXECUTE')::text,'no function'),' / ' ORDER BY r) FROM unnest(ARRAY['anon','authenticated']) r;
-- check: a deleted host's tour photo receipt still names them (rows left)
INSERT INTO public.rent_buddy_landmark_photos(id,owner_id,package_id,ready) VALUES ('00000000-0000-4000-c100-000000000001','00000000-0000-4000-a000-00000000000c','00000000-0000-4000-b700-000000000001',true);
DELETE FROM auth.users WHERE id='00000000-0000-4000-a000-00000000000c';
SELECT count(*) FROM public.rent_buddy_landmark_photos WHERE owner_id='00000000-0000-4000-a000-00000000000c';
-- check: release books a capture for a booking on PR 827's cumulative allocation
SELECT pg_temp.cw_cumulative_booking();
SELECT pg_temp.cw_post('rabpay:00000000-0000-4000-bd00-000000000041:captured:2000:fee:200','capture','00000000-0000-4000-b800-000000000041','{"processor_clearing":-2000,"user_payable":1800,"platform_revenue":200}');
-- check: a fully lost dispute after a cumulative capture (booked, balances, allocated so far, open dispute findings)
SELECT pg_temp.cw_cumulative_booking();
SELECT pg_temp.cw_post('rabpay:00000000-0000-4000-bd00-000000000041:v2:capture:0:0:2000:200:'||repeat('a',64),'capture','00000000-0000-4000-b800-000000000041','{"processor_clearing":-2000,"user_payable":1800,"platform_revenue":200}');
SELECT pg_temp.cw_lose_dispute('00000000-0000-4000-bd00-000000000041','00000000-0000-4000-b800-000000000041',2000);
SELECT pg_temp.cw_balance('00000000-0000-4000-b800-000000000041');
SELECT pg_temp.cw_allocated();
SELECT count(*) FROM public.rab_dispute_findings() WHERE payment_id='00000000-0000-4000-bd00-000000000041';
-- check: a partly lost dispute, then a cumulative refund (booked, balances, allocated so far)
SELECT pg_temp.cw_cumulative_booking();
SELECT pg_temp.cw_post('rabpay:00000000-0000-4000-bd00-000000000041:v2:capture:0:0:2000:200:'||repeat('a',64),'capture','00000000-0000-4000-b800-000000000041','{"processor_clearing":-2000,"user_payable":1800,"platform_revenue":200}');
SELECT pg_temp.cw_lose_dispute('00000000-0000-4000-bd00-000000000041','00000000-0000-4000-b800-000000000041',500);
SELECT pg_temp.cw_post('rabpay:00000000-0000-4000-bd00-000000000041:v2:refund:0:0:1000:100:'||repeat('b',64),'refund','00000000-0000-4000-b800-000000000041','{"processor_clearing":1000,"user_payable":-900,"platform_revenue":-100}');
SELECT pg_temp.cw_balance('00000000-0000-4000-b800-000000000041');
SELECT pg_temp.cw_allocated();
-- check: held commission is earned, then the dispute is lost (balances before, booked, balances after, commission entries)
SELECT pg_temp.cw_held_commission(false);
INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-a000-00000000000b','traveler_confirmed','completed_pending_traveler_confirmation','completed');
SELECT pg_temp.cw_balance('00000000-0000-4000-b800-000000000042');
SELECT pg_temp.cw_lose_dispute('00000000-0000-4000-bd00-000000000042','00000000-0000-4000-b800-000000000042',2000);
SELECT pg_temp.cw_balance('00000000-0000-4000-b800-000000000042');
SELECT string_agg(amount_minor::text,',') FROM public.rent_buddy_commission_entries WHERE booking_id='00000000-0000-4000-b800-000000000042';
-- check: the dispute is lost, then the traveler confirms the service (booked, balances after confirming, commission entries)
SELECT pg_temp.cw_held_commission(false);
SELECT pg_temp.cw_lose_dispute('00000000-0000-4000-bd00-000000000042','00000000-0000-4000-b800-000000000042',2000);
INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-a000-00000000000b','traveler_confirmed','completed_pending_traveler_confirmation','completed');
SELECT pg_temp.cw_balance('00000000-0000-4000-b800-000000000042');
SELECT count(*) FROM public.rent_buddy_commission_entries WHERE booking_id='00000000-0000-4000-b800-000000000042';
-- check: commission entries after a won dispute when release's worker handled it
SELECT pg_temp.cw_held_commission(false);
UPDATE public.rent_buddy_booking_payments SET disputes='{"cw-dispute":{"accepted":{"state":"won","amountMinor":2000,"currency":"USD","updatedAt":"2026-12-01T00:00:00.000Z"},"reconcile":null}}' WHERE id='00000000-0000-4000-bd00-000000000042';
INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-a000-00000000000b','traveler_confirmed','completed_pending_traveler_confirmation','completed');
SELECT count(*) FROM public.rent_buddy_commission_entries WHERE booking_id='00000000-0000-4000-b800-000000000042';
-- check: commission entries after a won dispute when PR 827's worker left its dispute proof
SELECT pg_temp.cw_held_commission(true);
UPDATE public.rent_buddy_booking_payments SET disputes='{"cw-dispute":{"accepted":{"state":"won","amountMinor":2000,"currency":"USD","updatedAt":"2026-12-01T00:00:00.000Z"},"reconcile":null}}' WHERE id='00000000-0000-4000-bd00-000000000042';
INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status) VALUES ('00000000-0000-4000-b800-000000000042','00000000-0000-4000-a000-00000000000b','traveler_confirmed','completed_pending_traveler_confirmation','completed');
SELECT count(*) FROM public.rent_buddy_commission_entries WHERE booking_id='00000000-0000-4000-b800-000000000042';
