-- One synthetic problem per row count in verify-target.sql, to show that each count
-- finds what it names. replay.mjs plants a block, runs the verifier, then runs the
-- part after "undo". A block fails the job if its count does not go up, or if
-- anything is left behind. The label must match the one in make-verifier.mjs.
-- "@base" blocks run on the shared history. The others run on the state shared CI is
-- in, before the pending files. The counts that fixture.sql already feeds are not repeated.

-- row: @base active bookings of one host that overlap, or last no time; 4200 refuses to apply while there are any
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,category,city,duration_h,status) VALUES
 ('00000000-0000-4000-c000-000000000001','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2027-03-01','food','Da Nang',2,'confirmed');
-- undo
DELETE FROM public.rent_buddy_bookings WHERE id = '00000000-0000-4000-c000-000000000001';
-- row: @base unsent payouts older than 23 hours, which PR 827 code will not send after 4082
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at) VALUES
 ('00000000-0000-4000-c100-000000000001','00000000-0000-4000-bb00-000000000001','fixture','2026-08','USD',1000,'planned','cw-rows-payout','cw',now() - interval '3 days');
-- undo
DELETE FROM public.rent_buddy_monthly_payouts WHERE id = '00000000-0000-4000-c100-000000000001';
-- row: repeated reviewer credits; 4380 refuses to apply while there are any
INSERT INTO public.trust_events(id,user_id,category,event_type,source_type,source_id) VALUES
 ('00000000-0000-4000-c200-000000000001','00000000-0000-4000-a000-00000000000a','host_quality','rent_buddy_positive_review','review','cw-review'),
 ('00000000-0000-4000-c200-000000000002','00000000-0000-4000-a000-00000000000a','host_quality','rent_buddy_positive_review','review','cw-review');
-- undo
DELETE FROM public.trust_events WHERE id IN ('00000000-0000-4000-c200-000000000001','00000000-0000-4000-c200-000000000002');
-- row: copies of a stamp that a person may hold only once; 4381 refuses to apply while there are any
INSERT INTO public.stamp_definitions(id,slug,name,category,stamp_type) VALUES ('00000000-0000-4000-c300-000000000001','cw-once','Fixture stamp','fixture','fixture');
INSERT INTO public.user_stamps(id,user_id,stamp_definition_id,source_type,source_id) VALUES
 ('00000000-0000-4000-c300-000000000002','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-c300-000000000001','fixture','00000000-0000-4000-c300-00000000000a'),
 ('00000000-0000-4000-c300-000000000003','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-c300-000000000001','fixture','00000000-0000-4000-c300-00000000000b');
-- undo
DELETE FROM public.user_stamps WHERE stamp_definition_id = '00000000-0000-4000-c300-000000000001';
DELETE FROM public.stamp_definitions WHERE id = '00000000-0000-4000-c300-000000000001';
-- row: refused Roam requests that also have an admission; 4384 refuses to apply while there are any
INSERT INTO public.roam_trip_links(id,stop_version,outing_id,booker,people,checkpoint,receipt) VALUES
 ('00000000-0000-4000-c400-000000000001',1,'00000000-0000-4000-c400-00000000000a','00000000-0000-4000-a000-00000000000b','{00000000-0000-4000-a000-00000000000b}',1,'{"outcome":"full"}');
INSERT INTO public.roam_parties(outing_id,booker_id,request_id,party,state,checkpoint,deadline) VALUES
 ('00000000-0000-4000-c400-00000000000a','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-c400-000000000001',1,'pending',1,now());
-- undo
DELETE FROM public.roam_parties WHERE request_id = '00000000-0000-4000-c400-000000000001';
DELETE FROM public.roam_trip_links WHERE id = '00000000-0000-4000-c400-000000000001';
-- row: open Roam requests; 4330, 4343 and 4363 may withdraw their consent or delegation
INSERT INTO public.roam_trip_links(id,stop_version,outing_id,booker,people,checkpoint) VALUES
 ('00000000-0000-4000-c400-000000000002',1,'00000000-0000-4000-c400-00000000000b','00000000-0000-4000-a000-00000000000b','{00000000-0000-4000-a000-00000000000b}',1);
-- undo
DELETE FROM public.roam_trip_links WHERE id = '00000000-0000-4000-c400-000000000002';
-- row: Trail payments claimed for capture with no outcome on record; 4385 refuses to apply while there are any
INSERT INTO public.trail_fare_instructions(id,issuer,booking,payer,trip_id,request_id,version_id,quote_id,line_index,material,native_receipt,valid_until,claimed_at) VALUES
 ('00000000-0000-4000-c500-000000000001','cw','cw','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-be00-000000000001','00000000-0000-4000-c500-00000000000a','00000000-0000-4000-c500-00000000000b','00000000-0000-4000-c500-00000000000c',0,'{}','cw',4102444800,now());
INSERT INTO public.trail_fare_intent_links(instruction,processor,intent,charge_model) VALUES ('00000000-0000-4000-c500-000000000001','fixture','cw-intent','platform');
-- undo
DELETE FROM public.trail_fare_intent_links WHERE instruction = '00000000-0000-4000-c500-000000000001';
DELETE FROM public.trail_fare_instructions WHERE id = '00000000-0000-4000-c500-000000000001';
-- row: booked chargebacks; 4344 compares each with its payment and may change that payment's state
INSERT INTO public.payment_transactions(id,kind,currency,livemode,original_amount_minor,original_currency,occurred_at,cause_kind,cause_id,subject_kind,subject_id,attribution_version,beneficiary_account_id,scope,idempotency_key,content_hash) VALUES
 ('00000000-0000-4000-c600-000000000001','chargeback','USD',false,2000,'USD',now(),'booking','cw-cause','booking','cw-subject','cw-1','00000000-0000-4000-c600-00000000000a','rab_payments','rabpay:00000000-0000-4000-bd00-000000000001:dispute:cw:lost',repeat('0',64));
-- undo
DELETE FROM public.payment_transactions WHERE id = '00000000-0000-4000-c600-000000000001';
-- row: refunds marked requested with no provider reference; check each with the provider before a server starts
INSERT INTO public.rent_buddy_payment_refunds(id,booking_payment_id,provider,currency,reason,refund_platform_fee,requested_by_role,state,idempotency_key) VALUES
 ('00000000-0000-4000-c700-000000000001','00000000-0000-4000-bd00-000000000001','fixture','USD','support_decision',false,'admin','requested','cw-rows-refund');
-- undo
DELETE FROM public.rent_buddy_payment_refunds WHERE id = '00000000-0000-4000-c700-000000000001';
-- row: disputed payments recorded before 4344 can hold their evidence
UPDATE public.rent_buddy_booking_payments SET state = 'disputed' WHERE id = '00000000-0000-4000-bd00-000000000001';
-- undo
UPDATE public.rent_buddy_booking_payments SET state = 'succeeded' WHERE id = '00000000-0000-4000-bd00-000000000001';
-- row: bookings carrying PR 827 rate, allocation or held-commission terms; a release-only server cannot charge or settle them
UPDATE public.rent_buddy_bookings SET hold_booking_commission = true WHERE id = '00000000-0000-4000-b800-000000000002';
-- undo
UPDATE public.rent_buddy_bookings SET hold_booking_commission = false WHERE id = '00000000-0000-4000-b800-000000000002';
-- row: pending host-trip requests; a release-only server approves them without the share checks
INSERT INTO public.trip_join_requests(id,trip_id,user_id,rent_buddy_host_id,status) VALUES
 ('00000000-0000-4000-c800-000000000001','00000000-0000-4000-be00-000000000001','00000000-0000-4000-a000-00000000000d','00000000-0000-4000-a000-00000000000a','pending');
-- undo
DELETE FROM public.trip_join_requests WHERE id = '00000000-0000-4000-c800-000000000001';
-- row: tour routes in PR 827's store
INSERT INTO public.rent_buddy_package_itineraries(package_id,stops) VALUES ('00000000-0000-4000-c900-000000000001','[]');
-- undo
DELETE FROM public.rent_buddy_package_itineraries WHERE package_id = '00000000-0000-4000-c900-000000000001';
-- row: tour photos that only PR 827's server removes
INSERT INTO public.rent_buddy_landmark_photos(id,owner_id,package_id) VALUES ('00000000-0000-4000-c900-000000000002','00000000-0000-4000-a000-00000000000a','00000000-0000-4000-b700-000000000001');
-- undo
DELETE FROM public.rent_buddy_landmark_photos WHERE id = '00000000-0000-4000-c900-000000000002';
