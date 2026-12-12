export const eventMenuOwnerSchema = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE TABLE profiles(id uuid PRIMARY KEY,role text,account_status text DEFAULT 'active');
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
