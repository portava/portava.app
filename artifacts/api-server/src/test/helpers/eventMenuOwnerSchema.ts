export const eventMenuOwnerSchema = `
-- Idempotent: the race/separate-store runs share one PostgreSQL server, where roles are cluster-wide.
DO $roles$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    BEGIN EXECUTE format('CREATE ROLE %I', r); EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
  END LOOP;
  ALTER ROLE service_role BYPASSRLS;
END $roles$;
CREATE TABLE profiles(id uuid PRIMARY KEY,role text,account_status text DEFAULT 'active',display_name text);
CREATE TABLE places(id uuid PRIMARY KEY,name text,city text,status text,merged_into_place_id uuid);
CREATE TABLE trips(id uuid PRIMARY KEY, destination_city text);
CREATE TABLE trip_members(trip_id uuid,user_id uuid,status text,role text,permissions jsonb);
CREATE TABLE events(id uuid PRIMARY KEY, host_id uuid, updated_at timestamptz, city text, starts_at timestamptz, ends_at timestamptz,
  state text, rsvp_closed boolean, visibility text, price_type text, max_attendees int, going_count int);
CREATE TABLE event_rsvps(event_id uuid,status text);
CREATE TABLE event_waitlist(event_id uuid,offer_expires_at timestamptz);
CREATE TABLE event_saves(event_id uuid,user_id uuid,saved_at timestamptz, PRIMARY KEY(event_id,user_id));
GRANT INSERT ON event_saves TO service_role;
CREATE TABLE event_roles(event_id uuid,user_id uuid,role text);
CREATE TABLE blocks(blocker_id uuid,blocked_id uuid);
CREATE TABLE user_friendships(user_a uuid,user_b uuid);
CREATE TABLE compass_settings(user_id uuid PRIMARY KEY,use_history boolean);
CREATE TABLE trip_plan_items(id uuid PRIMARY KEY,trip_id uuid,creator_id uuid,source_type text,source_id text,removed_at timestamptz);
ALTER TABLE trip_plan_items ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE trip_plan_items ADD COLUMN title text, ADD COLUMN category text, ADD COLUMN status text,
 ADD COLUMN starts_at timestamptz, ADD COLUMN ends_at timestamptz, ADD COLUMN location_name text, ADD COLUMN lat numeric, ADD COLUMN lng numeric, ADD COLUMN sort_order integer;
GRANT INSERT ON trip_plan_items TO service_role;
CREATE TABLE route_plans(id uuid PRIMARY KEY, owner_user_id uuid, trip_id uuid, status text,is_approximated boolean,updated_at timestamptz);
CREATE TABLE route_stops(id uuid PRIMARY KEY,route_plan_id uuid,source_type text,source_id text,updated_at timestamptz);
CREATE TABLE route_legs(id uuid PRIMARY KEY,route_plan_id uuid,from_stop_id uuid,to_stop_id uuid,duration_seconds integer,is_approximated boolean,provider text,mode text);
CREATE TABLE rank_events(user_id uuid,session_id uuid,item_id text,item_kind text);
CREATE TABLE event_attendee_states(user_id uuid,event_id uuid,confirmed_at timestamptz,no_show_at timestamptz);
GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
`;

// Additional native owner fields used by the mixed discovery catalog. Tests
// install the product's canonical-place and gem visibility functions separately.
export const discoveryMenuOwnerSchema = `
ALTER TABLE events ADD COLUMN age_min int, ADD COLUMN age_max int, ADD COLUMN trust_score_min int, ADD COLUMN verified_only boolean;
ALTER TABLE places ADD COLUMN updated_at timestamptz DEFAULT now(), ADD COLUMN moderation_status text DEFAULT 'visible';
CREATE TABLE trails(id uuid PRIMARY KEY,created_by uuid,place_scope uuid,review_state text,lifecycle_status text,updated_at timestamptz,destination text,title text);
CREATE TABLE hidden_gems(canonical_place_id text,sensitivity_level text);
ALTER TABLE profiles ADD COLUMN is_private boolean DEFAULT false;
CREATE TABLE posts(id uuid PRIMARY KEY,updated_at timestamptz,author_id uuid,canonical_place_id uuid,
 location_privacy_mode text DEFAULT 'none',trip_id uuid,post_reference_id uuid,status text DEFAULT 'active',
 post_status text DEFAULT 'published',visibility text DEFAULT 'public',deleted_at timestamptz,tombstoned_at timestamptz,
 published_at timestamptz,publish_at timestamptz,sharing_disabled boolean DEFAULT false,geo_restriction text,age_restriction_enabled boolean DEFAULT false);
CREATE TABLE post_media(post_id uuid,moderation_status text);
CREATE TABLE post_hides(user_id uuid,post_id uuid);
CREATE TABLE user_mutes(muter_id uuid,muted_id uuid,mute_types text[]);
CREATE TABLE feature_flags(flag text PRIMARY KEY, enabled boolean);
CREATE TABLE user_account_states(user_id uuid,state text,expires_at timestamptz);
CREATE SCHEMA authz;
CREATE FUNCTION authz.is_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS
 'SELECT EXISTS(SELECT FROM public.blocks WHERE (blocker_id,blocked_id) IN (($1,$2),($2,$1)))';
CREATE TABLE roam_occurrences(id uuid PRIMARY KEY,moment_id uuid,source_post uuid,host_id uuid,venue uuid,checkpoint int,
 capacity int,starts_at timestamptz,ends_at timestamptz,request_until timestamptz,meet_until timestamptz,
 published boolean,active boolean,admissions_open boolean,started boolean,allow_late boolean);
CREATE TABLE roam_parties(outing_id uuid,booker_id uuid,request_id uuid,party int,state text,deadline timestamptz,checkpoint int);
CREATE TABLE roam_assistance_grants(id uuid PRIMARY KEY,outing_id uuid,host_id uuid,checkpoint int,lane text,active boolean,
 opens timestamptz,cutoff timestamptz,public_close timestamptz,margin_until timestamptz,release_at timestamptz);
CREATE TABLE roam_final_applications(outing_id uuid,viewer uuid,request_key uuid,kind text);
GRANT SELECT ON trails,hidden_gems,user_account_states TO service_role;
`;

// Install the same place visibility and Roam readers for both mounted catalog
// tests and standalone evidence replays. The latter use unmodified owner clocks.
export async function installMenuSources(db:{exec:(sql:string)=>Promise<unknown>},migration:(name:string)=>string) {
    const visibility = migration('4009_canonical_place_governance');
    await db.exec(visibility.slice(visibility.indexOf('CREATE FUNCTION public.canonical_place_is_visible'),visibility.indexOf('DROP POLICY IF EXISTS places_read')));
    const gems = migration('4258_roam_gem_place_key');
    await db.exec(gems.slice(gems.indexOf('CREATE FUNCTION'),gems.indexOf('COMMIT;')));
    const seats=migration('4233_roam_occurrence_admission');
    await db.exec(seats.slice(seats.indexOf('CREATE FUNCTION public.roam_seats_used'),seats.indexOf('CREATE FUNCTION public.roam_party_view')));
    const assisted=migration('4236_roam_assisted_offers');
    await db.exec(assisted.slice(assisted.indexOf('CREATE FUNCTION public.roam_final_room'),assisted.indexOf('CREATE OR REPLACE FUNCTION public.roam_personal_window')));
}
