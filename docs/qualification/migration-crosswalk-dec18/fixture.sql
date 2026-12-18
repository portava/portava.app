-- Synthetic rows that exist before either history's own files run, so the files
-- that change or delete data have something to act on. No real person or record.
-- replay.mjs runs each "-- row:" block on its own, as history (replication role:
-- no triggers, no foreign-key checks), and fails the job if any block is refused.

-- row: users
INSERT INTO auth.users(id,email) VALUES
 ('00000000-0000-4000-a000-00000000000a','host@local.test'),('00000000-0000-4000-a000-00000000000b','traveler@local.test'),
 ('00000000-0000-4000-a000-00000000000c','optout@local.test'),('00000000-0000-4000-a000-00000000000d','staff@local.test'),
 ('00000000-0000-4000-a000-00000000000e','author@local.test');
INSERT INTO public.profiles(id,handle,name,tag_permission) VALUES
 ('00000000-0000-4000-a000-00000000000a','cw_host','Host','anyone'),('00000000-0000-4000-a000-00000000000b','cw_traveler','Traveler','anyone'),
 ('00000000-0000-4000-a000-00000000000c','cw_optout','Optout','nobody'),('00000000-0000-4000-a000-00000000000d','cw_staff','Staff','interacted'),
 ('00000000-0000-4000-a000-00000000000e','cw_author','Author','anyone');
-- row: rank events (4055 deletes trail_open)
INSERT INTO public.rank_events(id,user_id,item_id,surface,event_type,outcome) VALUES
 ('00000000-0000-4000-b000-000000000001','00000000-0000-4000-a000-00000000000b','trail/cw-1','discovery','trail_open','analytics'),
 ('00000000-0000-4000-b000-000000000002','00000000-0000-4000-a000-00000000000b','trail/cw-2','discovery','trail_open','analytics'),
 ('00000000-0000-4000-b000-000000000003','00000000-0000-4000-a000-00000000000b','post/cw-3','discovery',NULL,'impression');
-- row: Trail and place audit history (4053 reduces the Trail rows)
INSERT INTO public.discovery_admin_audit_events(id,action,subject_kind,subject_id,actor_user_id,reason,detail,idempotency_key) VALUES
 ('00000000-0000-4000-b100-000000000001','trail_lifecycle','trail','cw-trail','00000000-0000-4000-a000-00000000000d','fixture','{"request":{"to":"archived"},"from":"active","to":"archived"}','cw-audit-1'),
 ('00000000-0000-4000-b100-000000000002','trend_integrity_review','place','db/cw','00000000-0000-4000-a000-00000000000d','fixture','{"verdict":"kept","evidence":"fixture"}','cw-audit-2');
-- row: ranking debug sample (4054 cuts off service access)
INSERT INTO public.ranking_debug_samples(content_type,item_id,final_score,viewer_id) VALUES ('post','cw',1,'00000000-0000-4000-a000-00000000000b');
-- row: shadow comparison (4075 adds provenance)
INSERT INTO public.discovery_shadow_serves(id,user_id,destination,category,radius_km,page,page_size,serve_point,legacy_total,pde_total,overlap_count,displaced_count,top_changed,engine_mode,mode_reason)
VALUES ('00000000-0000-4000-b200-000000000001','00000000-0000-4000-a000-00000000000b','cw','cw',1,0,20,1,0,0,0,0,false,'shadow','resolved');
-- row: Memory, tags and imported relations (4067, 4070)
INSERT INTO public.memories(id,owner_id,state,visibility) VALUES ('00000000-0000-4000-b300-000000000001','00000000-0000-4000-a000-00000000000a','published','trip_crew');
INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES
 ('00000000-0000-4000-b300-000000000001','00000000-0000-4000-a000-00000000000b','approved'),('00000000-0000-4000-b300-000000000001','00000000-0000-4000-a000-00000000000c','pending');
INSERT INTO public.memory_relations(owner_id,source_type,source_id,target_type,target_id,relation_type,source_mode) VALUES
 ('00000000-0000-4000-a000-00000000000a','MEMORY','00000000-0000-4000-b300-000000000001','PERSON','00000000-0000-4000-a000-00000000000b','RELATED','LEGACY_IMPORTED'),
 ('00000000-0000-4000-a000-00000000000a','MEMORY','00000000-0000-4000-b300-000000000001','PERSON','00000000-0000-4000-a000-00000000000d','RELATED','LEGACY_IMPORTED');
-- row: mentions and the notices about them (4067, 4071)
INSERT INTO public.tags(source_type,source_id,tagger_id,tagged_user_id,status) VALUES
 ('post','00000000-0000-4000-b400-000000000001','00000000-0000-4000-a000-00000000000a','00000000-0000-4000-a000-00000000000b','approved');
INSERT INTO public.notifications(id,user_id,actor_id,category,event_type,title,body,source_type,source_id,metadata) VALUES
 ('00000000-0000-4000-b500-000000000001','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000a','trips','trip.memory_tagged','You were tagged in a Memory','allowed',NULL,NULL,'{"memoryId":"00000000-0000-4000-b300-000000000001"}'),
 ('00000000-0000-4000-b500-000000000002','00000000-0000-4000-a000-00000000000c','00000000-0000-4000-a000-00000000000a','trips','trip.memory_tagged','You were tagged in a Memory','opted out',NULL,NULL,'{"memoryId":"00000000-0000-4000-b300-000000000001"}'),
 ('00000000-0000-4000-b500-000000000003','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000a','pulse','pulse.user_tagged','Host mentioned you','allowed','post','00000000-0000-4000-b400-000000000001','{}'),
 ('00000000-0000-4000-b500-000000000004','00000000-0000-4000-a000-00000000000c','00000000-0000-4000-a000-00000000000a','pulse','pulse.user_tagged','Host mentioned you','no tag row','post','00000000-0000-4000-b400-000000000001','{}'),
 ('00000000-0000-4000-b500-000000000005','00000000-0000-4000-a000-00000000000b',NULL,'trips','digest.trips','Trips','You were tagged in a Memory',NULL,NULL,'{}'),
 ('00000000-0000-4000-b500-000000000006','00000000-0000-4000-a000-00000000000b',NULL,'pulse','digest.pulse','Pulse','Host mentioned you and 2 more',NULL,NULL,'{}');
-- row: a mention whose author later deletes their account (4071)
INSERT INTO public.tags(source_type,source_id,tagger_id,tagged_user_id,status) VALUES
 ('post','00000000-0000-4000-b400-000000000005','00000000-0000-4000-a000-00000000000e','00000000-0000-4000-a000-00000000000b','approved');
INSERT INTO public.notifications(id,user_id,actor_id,category,event_type,title,body,source_type,source_id,metadata) VALUES
 ('00000000-0000-4000-b500-000000000007','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000e','pulse','pulse.user_tagged','Author mentioned you','cw-del','post','00000000-0000-4000-b400-000000000005','{}');
-- row: host profile and package (4044, 4222)
INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,average_rating,review_count) VALUES ('00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000a','Da Nang','active',5,2);
INSERT INTO public.rent_buddy_packages(id,buddy_id,title,category,duration_h,price_usd,city,admin_review_status) VALUES ('00000000-0000-4000-b700-000000000001','00000000-0000-4000-b600-000000000001','Fixture walk','food',2,20,'Da Nang','approved');
-- row: bookings and a pending route change (4271)
INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,category,city,duration_h,status,package_id,route_plan) VALUES
 ('00000000-0000-4000-b800-000000000001','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2027-03-01','food','Da Nang',2,'confirmed','00000000-0000-4000-b700-000000000001','[{"name":"A"}]'),
 ('00000000-0000-4000-b800-000000000002','00000000-0000-4000-b600-000000000001','00000000-0000-4000-a000-00000000000b','2026-11-01','food','Da Nang',2,'completed','00000000-0000-4000-b700-000000000001','[]');
INSERT INTO public.rent_buddy_route_change_requests(id,booking_id,requested_by,old_stops_json,new_stops_json) VALUES
 ('00000000-0000-4000-b900-000000000001','00000000-0000-4000-b800-000000000001','00000000-0000-4000-a000-00000000000a','[{"name":"A"}]','[{"name":"B"}]');
-- row: reviews, one public before its blind period ended (4213, 4380)
INSERT INTO public.rent_buddy_reviews(id,booking_id,reviewer_id,reviewee_id,role,rating,is_public,blind_until,moderation_status) VALUES
 ('00000000-0000-4000-ba00-000000000001','00000000-0000-4000-b800-000000000001','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000a','traveler',5,true,'2099-01-01','approved'),
 ('00000000-0000-4000-ba00-000000000002','00000000-0000-4000-b800-000000000002','00000000-0000-4000-a000-00000000000b','00000000-0000-4000-a000-00000000000a','traveler',4,true,'2026-11-10','approved');
-- row: payment parties, payouts and one captured payment (4074, 4079, 4082)
INSERT INTO public.payment_parties(id,kind,profile_id) VALUES ('00000000-0000-4000-bb00-000000000001','user','00000000-0000-4000-a000-00000000000a');
INSERT INTO public.rent_buddy_monthly_payouts(id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,hold_reason,held_by,held_at) VALUES
 ('00000000-0000-4000-bc00-000000000001','00000000-0000-4000-bb00-000000000001','fixture','2026-11','USD',1000,'planned','cw-payout-1','cw',NULL,NULL,NULL),
 ('00000000-0000-4000-bc00-000000000002','00000000-0000-4000-bb00-000000000001','fixture','2026-10','USD',1000,'held','cw-payout-2','cw','fixture hold','00000000-0000-4000-a000-00000000000d','2026-11-02'),
 ('00000000-0000-4000-bc00-000000000003','00000000-0000-4000-bb00-000000000001','fixture','2026-09','USD',1000,'paid','cw-payout-3','cw',NULL,NULL,NULL);
INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
VALUES ('00000000-0000-4000-bd00-000000000001','00000000-0000-4000-b800-000000000002',1,'fixture','cw-pay-1','cw','00000000-0000-4000-bb00-000000000001','destination','succeeded','USD',2000,2000,0,0,0,200,0,0,1000,'fixture','none','VN','VN',2000);
-- row: a public joinable trip
INSERT INTO public.trips(id,owner_id,title,destination_city,visibility,status,show_on_profile,allow_join_requests,start_date,end_date) VALUES
 ('00000000-0000-4000-be00-000000000001','00000000-0000-4000-a000-00000000000a','Fixture trip','Da Nang','public','planning',true,true,'2099-03-01','2099-03-05');
INSERT INTO public.trip_members(trip_id,user_id,role,status) VALUES ('00000000-0000-4000-be00-000000000001','00000000-0000-4000-a000-00000000000a','owner','accepted');
