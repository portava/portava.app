-- Rows that the API's own rules would not have written, or whose record is missing.
--
-- People write only through the API (4399_client_database_access.sql). This counts, kind by kind, the
-- rows that do not fit what its routes write. A count is not proof: a person who has left a trip
-- since, a thing deleted since, rows from before a route kept its record, seeded rows and rows
-- written by hand count too. A low count is not proof of the opposite: a row can be made to fit, and
-- one changed or removed by hand leaves no trace at all. It names no person.
--
-- READ ONLY. One read-only snapshot; nothing is changed or deleted. What to do with such rows is the
-- owner's decision. Run it as the database owner, before or after 4399:
--
--   psql "$DATABASE" -X -v ON_ERROR_STOP=1 -f artifacts/api-server/sql/client-access-forged-rows.sql
--
-- First result, one line for each kind with rows. finding: the number in the review of 2026-12-18,
-- empty for what was added later. api_ignores: true only where a test shows that the API no longer
-- acts on such a row; false: the row is used as any other.
--   Circle membership: the owner no longer gets that person's position, availability, messages or
--   place in the circle chat, but the other uses are unchanged, so it says false.
--   Event invitation without a record: the route kept the record from its first version, but a failed
--   write was not noticed, so an honest old invitation can count here. It gives no seat until the host
--   invites again. Seats already taken stay.
--   Circle member removed, then written back by hand: until the removal ended the accepted invitation
--   too, such a row has one and is not counted. The API writes the same instant to the membership's
--   created_at and the invitation's responded_at, but a person could choose created_at, so neither
--   equal nor different times are proof.
--   Showcase: a stamp that was revoked after its owner chose it counts too.
--   Safe Return session: it marks a trip as disrupted only if its owner is on the trip or the server
--   recorded the trip when the session began. Sessions from before the server kept that record lack
--   it, so a traveller who was removed from the trip can count here, and must be alerted for. Any
--   session can still alert the crew. "open" is live.
-- Second result: the number of kinds looked for. Third: every table that had a rule for writing by
-- its own user, and whether a row that does not fit can be seen in it.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='60s';

WITH on_trip AS (
 SELECT id trip_id,owner_id user_id FROM public.trips UNION SELECT trip_id,user_id FROM public.trip_members WHERE status='accepted'
), runs_event AS (
 SELECT id event_id,host_id user_id FROM public.events UNION SELECT event_id,user_id FROM public.event_cohosts
), in_event AS (
 SELECT event_id,user_id FROM runs_event UNION SELECT event_id,user_id FROM public.event_attendees
 UNION SELECT event_id,user_id FROM public.event_rsvps
), booking_party AS (
 SELECT b.id booking_id,b.traveler_id user_id FROM public.rent_buddy_bookings b
 UNION SELECT b.id,p.user_id FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id
), blocked AS (
 SELECT blocker_id a,blocked_id b,created_at since FROM public.blocks UNION SELECT blocked_id,blocker_id,created_at FROM public.blocks
), files(place,user_id,url,at) AS (
 SELECT 'trip cover',owner_id,cover_url,created_at FROM public.trips
 UNION ALL SELECT 'profile cover',id,cover_photo_url,updated_at FROM public.profiles
 UNION ALL SELECT 'highlight',owner_id,media_url,created_at FROM public.highlights
 UNION ALL SELECT 'story',owner_id,media_url,created_at FROM public.stories
 UNION ALL SELECT 'memory',user_id,photo_url,created_at FROM public.passport_memories
 UNION ALL SELECT 'postcard',user_id,media_url,created_at FROM public.passport_postcards
 UNION ALL SELECT 'event photo',uploader_id,media_url,created_at FROM public.event_media
 UNION ALL SELECT 'buddy cover',user_id,cover_photo_url,updated_at FROM public.rent_buddy_profiles
), found(finding,kind,at,api_ignores) AS (
 SELECT 3,'circle membership without an accepted invitation',m.created_at,false FROM public.circle_memberships m
 WHERE NOT EXISTS(SELECT FROM public.circle_invites i WHERE i.owner_id=m.user_id AND i.recipient_id=m.other_id AND i.status='accepted')
 UNION ALL SELECT 4,'trip member with no link, request or action of their own',m.created_at,false FROM public.trip_members m JOIN public.trips t ON t.id=m.trip_id
 WHERE m.status='accepted' AND m.user_id<>t.owner_id AND m.invite_link_id IS NULL
   AND NOT EXISTS(SELECT FROM public.trip_join_requests r WHERE r.trip_id=m.trip_id AND r.user_id=m.user_id)
   AND NOT EXISTS(SELECT FROM public.trip_activity_log l WHERE l.trip_id=m.trip_id AND (l.actor_id=m.user_id OR l.metadata::text ILIKE '%'||m.user_id||'%'))
   AND NOT EXISTS(SELECT FROM public.trip_events e WHERE e.trip_id=m.trip_id AND (e.actor_user_id=m.user_id OR e.payload_json::text ILIKE '%'||m.user_id||'%'))
 UNION ALL SELECT 4,'trip join request approved by nobody, by somebody not on the trip, or without effect',r.created_at,false FROM public.trip_join_requests r
 WHERE r.status='approved' AND (NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=r.trip_id AND o.user_id=r.reviewed_by)
   OR NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=r.trip_id AND m.user_id=r.user_id))
 UNION ALL SELECT 6,'event invitation by somebody who does not run the event, without a record',i.created_at,true FROM public.event_invites i
 WHERE NOT EXISTS(SELECT FROM runs_event r WHERE r.event_id=i.event_id AND r.user_id=i.inviter_id)
   AND NOT EXISTS(SELECT FROM public.event_activity_log l WHERE l.event_id=i.event_id AND l.actor_id=i.inviter_id AND l.action='user_invited' AND lower(l.metadata->>'inviteeId')=i.invitee_id::text)
 UNION ALL SELECT 6,'event invitation in the name of somebody who runs it, without a record',i.created_at,true FROM public.event_invites i
 WHERE EXISTS(SELECT FROM runs_event r WHERE r.event_id=i.event_id AND r.user_id=i.inviter_id)
   AND NOT EXISTS(SELECT FROM public.event_activity_log l WHERE l.event_id=i.event_id AND l.actor_id=i.inviter_id AND l.action='user_invited' AND lower(l.metadata->>'inviteeId')=i.invitee_id::text)
 UNION ALL SELECT 18,'event share link by somebody who does not run the event',s.created_at,true FROM public.event_share_links s
 WHERE NOT EXISTS(SELECT FROM runs_event r WHERE r.event_id=s.event_id AND r.user_id=s.creator_id)
 UNION ALL SELECT 8,'follow across a block that was there',f.created_at,false FROM public.user_follows f
 WHERE EXISTS(SELECT FROM blocked b WHERE b.a=f.follower_id AND b.b=f.following_id AND f.created_at>=b.since)
 UNION ALL SELECT 8,'follow of a private account by somebody who is not a friend',f.created_at,false FROM public.user_follows f JOIN public.profiles p ON p.id=f.following_id AND p.is_private
 WHERE NOT EXISTS(SELECT FROM public.user_friendships u WHERE (u.user_a,u.user_b) IN ((f.follower_id,f.following_id),(f.following_id,f.follower_id)))
 UNION ALL SELECT 13,'photo consent asked or given by somebody outside the booking',c.created_at,false FROM public.rent_buddy_tag_consents c
 WHERE EXISTS(SELECT FROM unnest(ARRAY[c.requester_id,c.target_id]) u WHERE u IS NOT NULL AND NOT EXISTS(SELECT FROM booking_party p WHERE p.booking_id=c.booking_id AND p.user_id=u))
 UNION ALL SELECT 22,'booking safety check-in by somebody outside the booking',c.created_at,true FROM public.rent_buddy_safety_checkins c
 WHERE c.user_id IS NOT NULL AND NOT EXISTS(SELECT FROM booking_party p WHERE p.booking_id=c.booking_id AND p.user_id=c.user_id)
 UNION ALL SELECT 14,'trip reservation by somebody not on the trip',r.created_at,false FROM public.trip_reservations r
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=r.trip_id AND o.user_id=r.user_id)
 UNION ALL SELECT 14,'trip meetup by somebody not on the trip',m.created_at,false FROM public.meetups m
 WHERE m.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=m.trip_id AND o.user_id=m.creator_id)
 UNION ALL SELECT 14,'meetup in a circle its creator is not in',m.created_at,false FROM public.meetups m
 WHERE m.circle_owner_id IS NOT NULL AND m.creator_id<>m.circle_owner_id
   AND NOT EXISTS(SELECT FROM public.circle_memberships c WHERE c.user_id=m.circle_owner_id AND c.other_id=m.creator_id)
 UNION ALL SELECT 14,'trip route by somebody not on the trip',r.created_at,false FROM public.route_plans r
 WHERE r.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=r.trip_id AND o.user_id=r.owner_user_id)
 UNION ALL SELECT 14,'map pin on a trip its owner is not on',m.created_at,false FROM public.map_pins m
 WHERE m.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=m.trip_id AND o.user_id=m.owner_id)
 UNION ALL SELECT 15,'safe return session on a trip its owner is not on, without a record of its start there, '||CASE WHEN s.status IN ('pending','active','missed') THEN 'open' ELSE 'closed' END,s.created_at,false FROM public.safe_return_sessions s
 WHERE s.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=s.trip_id AND o.user_id=s.user_id)
  AND NOT EXISTS(SELECT FROM public.safe_return_events e WHERE e.session_id=s.id AND e.user_id=s.user_id
   AND e.event_type='session_created' AND lower(e.metadata->>'tripId')=s.trip_id::text)
 UNION ALL SELECT 24,'crew location session on a trip its owner is not on',s.created_at,false FROM public.trip_crew_location_sessions s
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=s.trip_id AND o.user_id=s.user_id)
 UNION ALL SELECT 15,'safe return session on a subgroup of another trip',s.created_at,true FROM public.safe_return_sessions s JOIN public.trip_subgroups g ON g.id=s.subgroup_id
 WHERE g.trip_id IS DISTINCT FROM s.trip_id
 UNION ALL SELECT 24,'crew location session on a subgroup of another trip',s.created_at,false FROM public.trip_crew_location_sessions s JOIN public.trip_subgroups g ON g.id=s.subgroup_id
 WHERE g.trip_id IS DISTINCT FROM s.trip_id
 UNION ALL SELECT 19,'event post by somebody who never joined',p.created_at,false FROM public.event_posts p
 WHERE NOT EXISTS(SELECT FROM in_event i WHERE i.event_id=p.event_id AND i.user_id=p.author_id)
 UNION ALL SELECT 19,'event photo by somebody who never joined',p.created_at,false FROM public.event_media p
 WHERE NOT EXISTS(SELECT FROM in_event i WHERE i.event_id=p.event_id AND i.user_id=p.uploader_id)
 UNION ALL SELECT 19,'event review by somebody who never joined, or before the end',r.created_at,false FROM public.event_reviews r JOIN public.events e ON e.id=r.event_id
 WHERE r.reviewer_id IS NOT NULL AND (e.state<>'completed' OR NOT EXISTS(SELECT FROM in_event i WHERE i.event_id=r.event_id AND i.user_id=r.reviewer_id))
 UNION ALL SELECT 12,'review of a trip by somebody not on it',r.created_at,false FROM public.reviews r
 WHERE r.entity_type='trip' AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=r.entity_id AND o.user_id=r.reviewer_id)
 UNION ALL SELECT 12,'review of a booking by somebody outside it',r.created_at,false FROM public.reviews r
 WHERE r.entity_type='rent_buddy_booking' AND NOT EXISTS(SELECT FROM booking_party p WHERE p.booking_id=r.entity_id AND p.user_id=r.reviewer_id)
 UNION ALL SELECT 12,'published review that people reported',r.created_at,false FROM public.reviews r
 WHERE r.state='published' AND cardinality(r.reported_by)>0
 UNION ALL SELECT 25,'place verified as admin or guide by somebody who is neither',v.created_at,false FROM public.hidden_gem_verifications v
 WHERE (v.method='admin' AND NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=v.user_id AND p.role='admin'))
   OR (v.method='guide' AND NOT EXISTS(SELECT FROM public.local_guide_profiles g WHERE g.user_id=v.user_id AND g.verified_at IS NOT NULL))
 UNION ALL SELECT 25,'place verified by position without a distance',v.created_at,false FROM public.hidden_gem_verifications v
 WHERE v.method='gps_proximity' AND v.result='approved' AND v.distance_m IS NULL
 UNION ALL SELECT 25,'guide contribution without a guide profile',c.created_at,false FROM public.local_guide_contributions c
 WHERE NOT EXISTS(SELECT FROM public.local_guide_profiles g WHERE g.user_id=c.guide_id)
 UNION ALL SELECT 25,'position stamp without a position',s.created_at,false FROM public.passport_stamps_gps s
 WHERE s.source='gps' AND (s.lat IS NULL OR s.lng IS NULL)
 UNION ALL SELECT 21,'comment across a block that was there',c.created_at,false FROM public.posts_comments c JOIN public.posts p ON p.id=c.post_id
 WHERE EXISTS(SELECT FROM blocked b WHERE b.a=c.user_id AND b.b=p.author_id AND c.created_at>=b.since)
 UNION ALL SELECT 21,'story reply across a block that was there',r.created_at,false FROM public.story_replies r JOIN public.stories s ON s.id=r.story_id
 WHERE EXISTS(SELECT FROM blocked b WHERE b.a=r.user_id AND b.b=s.owner_id AND r.created_at>=b.since)
 UNION ALL SELECT NULL,'trip without a record or chat',t.created_at,false FROM public.trips t
 WHERE NOT EXISTS(SELECT FROM public.trip_events e WHERE e.trip_id=t.id AND e.type='trip.created')
   AND NOT EXISTS(SELECT FROM public.message_threads h WHERE h.trip_id=t.id)
 UNION ALL SELECT NULL,f.place||' in the folder of somebody else',f.at,false FROM files f
 WHERE lower(substring(f.url from '(?:^|/)post-media/(?:(?:stories|memories|avatars|covers)/)?([0-9A-Fa-f]{8}-[0-9A-Fa-f-]{27})/'))<>f.user_id::text
 UNION ALL SELECT NULL,'trip invite link by somebody not on the trip',l.created_at,false FROM public.trip_invite_links l
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=l.trip_id AND o.user_id=l.created_by)
 UNION ALL SELECT NULL,'trip preference, proposal or passport by somebody not on the trip',x.at,false FROM (
   SELECT trip_id,user_id,created_at at FROM public.trip_crew_location_preferences UNION ALL SELECT trip_id,user_id,created_at FROM public.trip_autopilot_proposals
   UNION ALL SELECT trip_id,user_id,created_at FROM public.trip_traveler_passports UNION ALL SELECT trip_id,user_id,updated_at FROM public.trip_area_preferences
   UNION ALL SELECT trip_id,user_id,updated_at FROM public.trip_autopilot_settings) x
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=x.trip_id AND o.user_id=x.user_id)
 UNION ALL SELECT NULL,'meetup answer that came with the invitation',i.invited_at,false FROM public.meetup_invites i
 WHERE i.status IN ('going','maybe','declined') AND i.updated_at<=i.invited_at
 UNION ALL SELECT NULL,'meetup time vote by somebody who was not asked',v.voted_at,false FROM public.meetup_time_votes v
   JOIN public.meetup_time_options o ON o.id=v.option_id JOIN public.meetups m ON m.id=o.meetup_id
 WHERE v.user_id IS DISTINCT FROM m.creator_id AND v.user_id IS DISTINCT FROM m.circle_owner_id
   AND NOT EXISTS(SELECT FROM public.meetup_invites i WHERE i.meetup_id=m.id AND i.user_id=v.user_id)
   AND NOT EXISTS(SELECT FROM on_trip t WHERE t.trip_id=m.trip_id AND t.user_id=v.user_id)
   AND NOT EXISTS(SELECT FROM public.circle_memberships c WHERE c.user_id=m.circle_owner_id AND c.other_id=v.user_id)
 UNION ALL SELECT NULL,'highlight reply without a message in its chat',r.created_at,false FROM public.highlight_replies r
 WHERE r.replier_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.messages m WHERE m.thread_id=r.thread_id AND m.sender_id=r.replier_id)
 UNION ALL SELECT NULL,'like, stamp, reaction, view or highlight reply across a block that was there',x.at,false FROM (
   SELECT r.replier_id who,h.owner_id whose,r.created_at at FROM public.highlight_replies r JOIN public.highlights h ON h.id=r.highlight_id
   UNION ALL SELECT l.user_id,h.owner_id,l.created_at FROM public.highlight_likes l JOIN public.highlights h ON h.id=l.highlight_id
   UNION ALL SELECT l.user_id,p.author_id,l.created_at FROM public.posts_likes l JOIN public.posts p ON p.id=l.post_id
   UNION ALL SELECT r.user_id,s.owner_id,r.created_at FROM public.story_reactions r JOIN public.stories s ON s.id=r.story_id
   UNION ALL SELECT v.viewer_id,h.owner_id,v.viewed_at FROM public.highlight_views v JOIN public.highlights h ON h.id=v.highlight_id
   UNION ALL SELECT v.viewer_id,s.owner_id,v.viewed_at FROM public.story_views v JOIN public.stories s ON s.id=v.story_id
   UNION ALL SELECT a.admirer_id,s.user_id,a.created_at FROM public.stamp_admires a JOIN public.user_stamps s ON s.id=a.user_stamp_id
   UNION ALL SELECT c.user_id,coalesce(p.author_id,c.entity_id),c.created_at FROM public.content_stamps c LEFT JOIN public.posts p ON c.entity_type='post' AND p.id=c.entity_id
    WHERE c.entity_type IN ('post','profile') AND c.migrated_from IS NULL) x
 WHERE EXISTS(SELECT FROM blocked b WHERE b.a=x.who AND b.b=x.whose AND x.at>=b.since)
 UNION ALL SELECT NULL,'saved person across a block that was there',s.created_at,false FROM public.user_saves s
 WHERE EXISTS(SELECT FROM blocked b WHERE b.a=s.saver_id AND b.b=s.saved_id AND s.created_at>=b.since)
 UNION ALL SELECT NULL,'stamp of somebody else in a showcase',c.created_at,true FROM public.user_stamp_showcase c JOIN public.user_stamps s ON s.id=c.user_stamp_id
 WHERE s.user_id<>c.user_id
 UNION ALL SELECT NULL,'revoked stamp in a showcase',c.created_at,true FROM public.user_stamp_showcase c JOIN public.user_stamps s ON s.id=c.user_stamp_id
 WHERE s.user_id=c.user_id AND s.is_revoked
 UNION ALL SELECT NULL,'story tied to a trip its owner is not on',s.created_at,false FROM public.stories s
 WHERE s.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=s.trip_id AND o.user_id=s.owner_id)
 UNION ALL SELECT NULL,'plan check-in by somebody not on the trip',coalesce(c.checked_in_at,c.updated_at),false FROM public.plan_checkins c
   LEFT JOIN public.plan_geofences g ON g.id=coalesce(c.geofence_id,c.plan_geofence_id)
 WHERE coalesce(g.trip_id,c.trip_id) IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=coalesce(g.trip_id,c.trip_id) AND o.user_id=c.user_id)
 UNION ALL SELECT NULL,'plan check-in without an attendance record',coalesce(c.checked_in_at,c.updated_at),false FROM public.plan_checkins c
 WHERE NOT EXISTS(SELECT FROM public.plan_attendance_events e WHERE e.user_id=c.user_id AND coalesce(e.geofence_id,e.plan_geofence_id)=coalesce(c.geofence_id,c.plan_geofence_id))
 UNION ALL SELECT 14,'stop, leg or member of a trip route by somebody not on the trip',x.at,false FROM (
   SELECT r.trip_id,r.owner_user_id user_id,s.created_at at FROM public.route_stops s JOIN public.route_plans r ON r.id=s.route_plan_id
   UNION ALL SELECT r.trip_id,r.owner_user_id,l.created_at FROM public.route_legs l JOIN public.route_plans r ON r.id=l.route_plan_id
   UNION ALL SELECT r.trip_id,m.user_id,m.joined_at FROM public.route_plan_members m JOIN public.route_plans r ON r.id=m.route_plan_id) x
 WHERE x.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=x.trip_id AND o.user_id=x.user_id)
 UNION ALL SELECT NULL,'circle presence or check-in in a trip or event the person is not in',x.at,false FROM (
   SELECT user_id,context_type,context_id,created_at at FROM public.circle_presence UNION ALL SELECT user_id,context_type,context_id,created_at FROM public.circle_checkins) x
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE x.context_type='trip' AND o.trip_id=x.context_id AND o.user_id=x.user_id)
   AND NOT EXISTS(SELECT FROM in_event i WHERE x.context_type='event' AND i.event_id=x.context_id AND i.user_id=x.user_id)
 UNION ALL SELECT NULL,'co-host without a record of being added',c.added_at,false FROM public.event_cohosts c
 WHERE NOT EXISTS(SELECT FROM public.event_activity_log l WHERE l.event_id=c.event_id AND l.action='cohost_added' AND lower(l.metadata->>'targetUserId')=c.user_id::text)
 UNION ALL SELECT NULL,'support report by somebody outside the booking',r.created_at,false FROM public.rent_buddy_support_reports r
 WHERE r.reporter_id IS NOT NULL AND NOT EXISTS(SELECT FROM booking_party p WHERE p.booking_id=r.booking_id AND p.user_id=r.reporter_id)
 UNION ALL SELECT NULL,'place visit without a distance',v.visited_at,false FROM public.hidden_gem_visits v
 WHERE v.distance_m IS NULL
 UNION ALL SELECT NULL,'postcard on the post of somebody else, or verified without a time',c.created_at,false FROM public.passport_postcards c JOIN public.posts p ON p.id=c.post_id
 WHERE c.user_id<>p.author_id OR (c.location_verified AND c.verified_at IS NULL)
 UNION ALL SELECT NULL,'date of birth marked as verified: no route writes this',p.updated_at,false FROM public.profiles p WHERE p.dob_verified
 UNION ALL SELECT 23,'trip note by somebody not on the trip',n.created_at,false FROM public.trip_notes n
 WHERE n.author_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=n.trip_id AND o.user_id=n.author_id)
 UNION ALL SELECT 23,'trip document by somebody not on the trip',d.created_at,false FROM public.trip_documents d
 WHERE d.creator_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=d.trip_id AND o.user_id=d.creator_id)
 UNION ALL SELECT 23,'trip checklist by somebody not on the trip',c.created_at,false FROM public.trip_checklists c
 WHERE NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=c.trip_id AND o.user_id=c.created_by)
 UNION ALL SELECT 23,'checklist item in the checklist of another trip',i.created_at,false FROM public.trip_checklist_items i JOIN public.trip_checklists c ON c.id=i.checklist_id
 WHERE c.trip_id<>i.trip_id
 UNION ALL SELECT 23,'trip plan item by somebody not on the trip',i.created_at,false FROM public.trip_plan_items i
 WHERE i.creator_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=i.trip_id AND o.user_id=i.creator_id)
 UNION ALL SELECT NULL,'trip plan item tied to the stage, group or route of another trip',i.created_at,false FROM public.trip_plan_items i
 WHERE EXISTS(SELECT FROM public.trip_stages s WHERE s.id=i.stage_id AND s.trip_id<>i.trip_id) OR EXISTS(SELECT FROM public.trip_subgroups g WHERE g.id=i.subgroup_id AND g.trip_id<>i.trip_id)
   OR EXISTS(SELECT FROM public.route_stops s JOIN public.route_plans r ON r.id=s.route_plan_id WHERE s.id=i.route_stop_id AND r.trip_id<>i.trip_id)
 UNION ALL SELECT NULL,'trip destination without a record of being added',d.created_at,false FROM public.trip_destinations d
 WHERE NOT EXISTS(SELECT FROM public.trip_activity_log l WHERE l.trip_id=d.trip_id AND l.event_type='destination_added' AND l.created_at BETWEEN d.created_at AND d.created_at+interval '1 minute')
 UNION ALL SELECT NULL,'meeting point set by somebody who does not own the trip, or tied to a plan item',g.updated_at,false FROM public.plan_geofences g JOIN public.trips t ON t.id=g.trip_id
 WHERE g.created_by IS DISTINCT FROM t.owner_id OR g.plan_item_id IS NOT NULL
 UNION ALL SELECT NULL,'meetup time confirmed for a meetup without a start, or given twice',o.created_at,false FROM public.meetup_time_options o JOIN public.meetups m ON m.id=o.meetup_id
 WHERE (o.confirmed AND m.starts_at IS NULL) OR (o.proposed_time IS NOT NULL AND o.time_block IS NOT NULL)
 UNION ALL SELECT NULL,'saved message from a chat the person was never in',s.saved_at,false FROM public.saved_messages s JOIN public.messages m ON m.id=s.message_id
 WHERE NOT EXISTS(SELECT FROM public.message_thread_members t WHERE t.thread_id=m.thread_id AND t.user_id=s.user_id)
 UNION ALL SELECT NULL,'buddy training on the application of somebody else',c.created_at,false FROM public.rent_buddy_training_checklist c JOIN public.rent_buddy_applications a ON a.id=c.application_id
 WHERE a.user_id IS DISTINCT FROM c.user_id
 UNION ALL SELECT NULL,'appeal decided without an administrator',a.updated_at,false FROM public.appeals a
 WHERE a.state<>'submitted' AND NOT EXISTS(SELECT FROM public.profiles p WHERE p.id=a.moderator_id AND p.role='admin')
 UNION ALL SELECT NULL,'post photo whose address is not its own file',m.created_at,false FROM public.post_media m
 WHERE (m.public_url<>'' AND m.storage_path<>'' AND position(m.storage_path in m.public_url)=0)
   OR (m.thumbnail_url<>'' AND m.thumbnail_storage_path<>'' AND position(m.thumbnail_storage_path in m.thumbnail_url)=0)
 UNION ALL SELECT NULL,'Compass live session on a trip its owner is not on',s.started_at,false FROM public.compass_live_sessions s
 WHERE s.trip_id IS NOT NULL AND NOT EXISTS(SELECT FROM on_trip o WHERE o.trip_id=s.trip_id AND o.user_id=s.user_id)
 UNION ALL SELECT NULL,'Compass answer without the version of its prompt',m.created_at,false FROM public.compass_conversation_messages m
 WHERE m.role='assistant' AND m.prompt_version IS NULL
 UNION ALL SELECT NULL,'location session or snapshot with a field no route fills',x.at,false FROM (
   SELECT created_at at FROM public.location_sessions WHERE trip_id IS NOT NULL OR plan_item_id IS NOT NULL OR metadata IS NOT NULL OR resolved_city IS NOT NULL OR resolved_country IS NOT NULL
   UNION ALL SELECT captured_at FROM public.location_snapshots WHERE source<>'gps' OR accuracy_meters IS NOT NULL) x
 UNION ALL SELECT NULL,'passport stamp without a source',s.created_at,false FROM public.passport_stamps s
 WHERE s.source_type='system' AND s.verification_level='unverified'
 UNION ALL SELECT NULL,'passport credit without the thing it is for',c.created_at,false FROM public.passport_contribution_events c
 WHERE NOT CASE c.event_type
   WHEN 'trip_crew_participation' THEN EXISTS(SELECT FROM on_trip o WHERE o.trip_id::text=c.source_id::text AND o.user_id=c.user_id)
   WHEN 'safe_return_completed' THEN EXISTS(SELECT FROM public.safe_return_sessions s WHERE s.id::text=c.source_id::text AND s.user_id=c.user_id)
   WHEN 'hidden_gem_verified' THEN EXISTS(SELECT FROM public.hidden_gem_visits v WHERE v.gem_id::text=c.source_id::text AND v.user_id=c.user_id)
   WHEN 'plan_attendance_verified' THEN EXISTS(SELECT FROM public.plan_checkins k WHERE coalesce(k.geofence_id,k.plan_geofence_id)::text=c.source_id::text AND k.user_id=c.user_id)
   WHEN 'city_visit_verified' THEN (c.source_type='manual_memory' AND c.verification_level='unverified')
     OR EXISTS(SELECT FROM public.passport_stamps s WHERE s.id::text=c.source_id::text AND s.user_id=c.user_id)
   ELSE false END
 UNION ALL SELECT NULL,'row no route writes: '||x.t,x.at,false FROM (
   SELECT 'position in user_locations' t,updated_at at FROM public.user_locations UNION ALL SELECT 'stop of a buddy package',created_at FROM public.rent_buddy_package_stops
   UNION ALL SELECT 'Compass event of another name',created_at FROM public.compass_analytics_events WHERE event_name NOT IN ('compass_card_viewed','compass_card_tapped',
     'compass_feedback_submitted','compass_settings_changed','compass_onboarding_completed','compass_onboarding_skipped')
   UNION ALL SELECT 'waiting-list entry matched, expired or notified',created_at FROM public.rent_buddy_waitlist WHERE status IN ('matched','expired') OR notified_at IS NOT NULL) x
 UNION ALL SELECT NULL,'contribution to a place still in review by somebody who did not submit it',c.created_at,false FROM public.hidden_gem_contributions c JOIN public.hidden_gems g ON g.id=c.gem_id
 WHERE g.status='pending' AND g.submitted_by IS DISTINCT FROM c.user_id
 UNION ALL SELECT NULL,'event reminder for a time already past when it was made',r.created_at,false FROM public.event_reminders r WHERE r.remind_at<=r.created_at
 UNION ALL SELECT NULL,'buddy request whose text was not checked',r.created_at,false FROM public.rent_buddy_requests r
 WHERE NOT r.policy_flag AND r.notes ~* '\m(escort|sex|gfe)\M|\mprostitut|\mhappy.ending|\moff.app\M'
)
SELECT finding,kind,count(*) rows,min(at)::date first,max(at)::date last,api_ignores FROM found GROUP BY finding,kind,api_ignores ORDER BY finding,kind;

-- Kinds with no row do not appear above. The number of kinds looked for (a kind may have several names):
SELECT 74 AS kinds_checked;

-- Every table that had a rule for writing by its own user (the client database suite compares this
-- list). The buddy_* views over these tables are left out.
SELECT seen,why,table_name FROM (VALUES
 ('some kinds counted','',ARRAY['appeals','circle_checkins','circle_memberships','circle_presence','compass_analytics_events','compass_conversation_messages',
   'compass_live_sessions','content_stamps','event_cohosts','event_invites','event_media','event_posts','event_reminders','event_reviews','event_share_links',
   'hidden_gem_contributions','hidden_gem_verifications','hidden_gem_visits','highlight_likes','highlight_replies','highlight_views',
   'highlights','local_guide_contributions','location_sessions','location_snapshots','map_pins','meetup_invites','meetup_time_options',
   'meetup_time_votes','meetups','passport_contribution_events','passport_memories','passport_postcards','passport_stamps',
   'passport_stamps_gps','plan_checkins','plan_geofences','post_media','posts_comments','posts_likes','profiles','rent_buddy_package_stops',
   'rent_buddy_profiles','rent_buddy_requests','rent_buddy_safety_checkins','rent_buddy_support_reports','rent_buddy_tag_consents',
   'rent_buddy_training_checklist','rent_buddy_waitlist','reviews','route_legs','route_plan_members','route_plans','route_stops',
   'safe_return_sessions','saved_messages','stamp_admires','stories','story_reactions','story_replies','story_views','trip_area_preferences',
   'trip_autopilot_proposals','trip_autopilot_settings','trip_checklist_items','trip_checklists','trip_crew_location_preferences',
   'trip_crew_location_sessions','trip_destinations','trip_documents','trip_invite_links','trip_join_requests','trip_members','trip_notes',
   'trip_plan_items','trip_reservations','trip_traveler_passports','trips','user_follows','user_locations','user_saves','user_stamp_showcase']),
 ('cannot be told apart','the API takes the same values from the caller, for oneself, and keeps no other record',ARRAY['compass_conversations','compass_preload_events','user_location_state','user_preference_events',
   'user_preference_profiles']),
 ('cannot be told apart','crew or owner only, as in the API, which keeps no author or record of its own',ARRAY['trip_availability','trip_budget','trip_reminders','trip_saved_places']),
 ('cannot be told apart','only descriptive columns of a row the API made; a change leaves no trace',ARRAY['hidden_gems','local_guide_profiles']),
 ('cannot be told apart','a buddy''s own offer: the API sets no other limits and a change leaves no trace',ARRAY['buddy_availability_exceptions','rent_buddy_addons','rent_buddy_availability','rent_buddy_packages']),
 ('cannot be told apart','a price changed by hand stayed approved, while the API takes the approval away: review the prices of approved services',ARRAY['buddy_services']),
 ('cannot be told apart','one of the API''s two ways to save a post asks for no block, so a save across a block can be honest',ARRAY['post_saves']),
 ('nothing to forge','one''s own settings, saved items, opinions, reports and history, for oneself only',ARRAY['blocks','call_preferences','circle_age_settings','circle_context_settings','circle_member_visibility_overrides',
   'circle_visibility_settings','circles','close_friends','collection_items','collections','compass_feedback','compass_recent_context',
   'compass_sense_settings','compass_settings','compass_user_preferences','discovery_place_reports','discovery_place_saves','event_drafts',
   'event_reports','event_saves','hashtag_reports','hidden_gem_reports','hidden_gem_saves','highlight_reports','location_preferences',
   'notification_category_preferences','notification_preferences','passport_travel_dna_prefs','passport_visibility_preferences','place_votes',
   'post_hides','profile_emergency_contacts','profile_privacy_settings','rent_buddy_match_preferences','rent_buddy_saved',
   'saved_places','traveler_passports','user_hashtag_follows','user_location_preferences','user_location_privacy','user_message_settings',
   'user_mutes','user_privacy_settings','user_restrictions','wishlist_places'])
) v(seen,why,tables) CROSS JOIN LATERAL unnest(tables) table_name ORDER BY seen,why,table_name;
ROLLBACK;
