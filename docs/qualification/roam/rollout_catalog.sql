-- Runs only in the verifier's generated local database, before migration 4075.
BEGIN;
CREATE TEMP TABLE travelers(id uuid PRIMARY KEY);
INSERT INTO travelers VALUES (:'a'),(:'b'),(:'first'),(:'recover');
INSERT INTO user_follows(follower_id,following_id) SELECT id,:'host' FROM travelers;
CREATE TEMP TABLE catalog AS
SELECT n,md5('rollout-post-'||n)::uuid AS post,md5('rollout-comment-'||n)::uuid AS reply
FROM generate_series(1,4000) n;
INSERT INTO posts(id,author_id,content,visibility,published_at,created_at)
SELECT post,:'host','Rehearsal stop '||n,'public',now()-n*interval '1 minute',now()-n*interval '1 minute' FROM catalog;
INSERT INTO post_media(post_id,user_id,media_type,mime_type,processing_status,moderation_status,public_url)
SELECT post,:'host','video','video/mp4','ready','approved','https://fixture.invalid/clip.mp4' FROM catalog;
UPDATE posts SET has_video=true,location_city='Rehearsal' WHERE id IN (SELECT post FROM catalog);
INSERT INTO posts_comments(id,post_id,user_id,body) SELECT reply,post,:'host','Rehearsal reply' FROM catalog;
INSERT INTO notifications(id,user_id,actor_id,event_type,category,title,body,source_type,source_id,created_at)
SELECT md5(t.id::text||c.reply::text)::uuid,t.id,:'host','pulse.post_comment','social','Fixture','Fixture','comment',c.reply::text,now()-c.n*interval '1 minute'
FROM catalog c CROSS JOIN travelers t;
INSERT INTO places(id,name,normalized_name) SELECT md5('rollout-place-'||n)::uuid,'Stop '||n,'stop '||n FROM catalog WHERE n<=100;
INSERT INTO hidden_gems(id,name,city,category,status,submitted_by,canonical_place_id,sensitivity_level,created_at)
SELECT md5('rollout-gem-'||n)::uuid,'Rehearsal gem '||n,'Rehearsal','art','active',:'host',case when n=1 then md5('rollout-place-'||n) else md5('rollout-place-'||n)::uuid::text end,'public',now()-n*interval '1 minute' FROM catalog WHERE n<=100;
INSERT INTO feature_flags(flag,enabled) VALUES ('MEDIA_FOLLOWING_ENABLED',true),('MEDIA_VIEW_MODE_GRID_ENABLED',true),('MEDIA_FOR_YOU_ENABLED',true),('MEDIA_VIEW_MODE_FULLSCREEN_ENABLED',true),('wall_enabled',true),('MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED',true)
ON CONFLICT(flag) DO UPDATE SET enabled=true;
-- A real pre-4075 session survives the function replacements and flag rollback.
INSERT INTO roam_watch_slates(id,viewer,scope,ids)
SELECT '40740000-0000-4000-8000-000000000001',:'a','{"surface":"home_following","city":null}',array_agg(post ORDER BY n)
FROM catalog WHERE n<=50;
COMMIT;
ANALYZE posts;
ANALYZE post_media;
ANALYZE notifications;
ANALYZE posts_comments;
