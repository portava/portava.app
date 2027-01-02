import { pr827Root } from "./replayHistory.js";
/**
 * Migration 4399: the direct database access that the app's public key and a signed-in person have.
 * Everything else goes through the API. Needs a throwaway database: LOCAL_DB_URL (scripts/local-db/up.sh).
 *
 * Part 1 compares with clientAccessList.ts every client right, every policy on an open table, every
 * function that runs with its owner's rights, and the sequences.
 * Part 2 runs one statement for each rule of the API: the API's own role can run it (or the case
 * would prove nothing), and nobody else can, whoever they are.
 * Part 3 runs the app's own reads as the people who may and may not see the rows.
 * Part 4 installs, reinstalls and rolls back on copies.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { Client } from "pg";
import { _setTestClient } from "../../lib/http.js";
import { HAVE_DB, LOCAL_DB_URL, asUser, currentDatabaseUrl, exec, psql, rows, scalar, seedUser, useDatabase } from "./localDb.js";
import { lit, makeBridge } from "./postgrestSqlBridge.js";
import { CLIENT_OWNER_RIGHTS_FUNCTIONS, CLIENT_POLICIES_OUTSIDE_PUBLIC, CLIENT_READS } from "./clientAccessList.js";

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const UP = file("../../migrations/4399_client_database_access.sql");
const DOWN = file("../../../../../db/rollback/2026-12-18-4399-client-database-access-rollback.sql");
const FORGED = file("../../../sql/client-access-forged-rows.sql");
const skip = HAVE_DB ? false : "LOCAL_DB_URL not set";

/** Tables and views in public that are not an extension's. site_waitlist is the launch page's. */
const OURS = `c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f') AND c.relname <> 'site_waitlist'
  AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`;
const RIGHTS = `SELECT c.relname || ' ' || r || ' ' || p || coalesce(' ' || a.attname, '') AS held
  FROM pg_class c CROSS JOIN unnest(ARRAY['anon','authenticated']) r
  CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES','DELETE','TRUNCATE','TRIGGER']) p
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND p IN ('SELECT','INSERT','UPDATE','REFERENCES')
  WHERE ${OURS} AND CASE WHEN a.attname IS NULL THEN has_table_privilege(r, c.oid, p) ELSE has_column_privilege(r, c.oid, a.attnum, p) END`;
const ALLOWED = Object.entries(CLIENT_READS).flatMap(([t, { columns }]) => columns.map((c) => `${t} authenticated SELECT ${c}`));
const POLICIES = `SELECT n.nspname || '.' || c.relname || '.' || p.polname AS policy FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace WHERE p.polroles && ARRAY[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid]
  AND (n.nspname IN ('storage', 'realtime') OR (n.nspname = 'public' AND c.relname IN (${Object.keys(CLIENT_READS).map((t) => `'${t}'`).join(",")})))`;
// The pinned PR 827 history adds two policy helpers and a restrictive bucket
// policy. Match both directions, so removing one or widening a role also fails.
const mixedHistory = Boolean(pr827Root);
const expectedFunctions = [...CLIENT_OWNER_RIGHTS_FUNCTIONS, ...(mixedHistory ? [
  "authenticated authz.memory_owner_can_read_tag_relation(p_relation_id bigint)",
  "authenticated authz.trail_member_source_visible(p_member_id uuid)",
] : [])];
const ALLOWED_POLICIES = [
  ...(mixedHistory ? ["storage.objects.rent_buddy_landmark_photos_private"] : []),
  ...CLIENT_POLICIES_OUTSIDE_PUBLIC, ...Object.entries(CLIENT_READS).flatMap(([t, { policies }]) => policies.map((p) => `public.${t}.${p}`))];

// With its owner's rights such a function reads past every right and policy. Trigger functions cannot be called.
const FUNCTIONS = `SELECT r || ' ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS fn
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN unnest(ARRAY['anon','authenticated']) r
  WHERE p.prosecdef AND n.nspname IN ('public', 'authz') AND p.prorettype <> 'trigger'::regtype AND has_function_privilege(r, p.oid, 'EXECUTE')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')`;
const SEQUENCES = `SELECT r || ' ' || p || ' sequence ' || c.relname AS seq FROM pg_class c CROSS JOIN unnest(ARRAY['anon','authenticated']) r
  CROSS JOIN unnest(ARRAY['USAGE','SELECT','UPDATE']) p WHERE c.relkind = 'S' AND c.relnamespace IN ('public'::regnamespace, 'authz'::regnamespace) AND has_sequence_privilege(r, c.oid, p)`;

/** What the catalog holds beside the list, after running some SQL that is undone again. */
function undecided(change = ""): string[] {
  const out = exec(`BEGIN; ${change}; SELECT 'x' || held FROM (${RIGHTS}) h; SELECT 'x' || policy FROM (${POLICIES}) q;
    SELECT 'x' || fn FROM (${FUNCTIONS}) f; SELECT 'x' || seq FROM (${SEQUENCES}) s; ROLLBACK;`);
  const allowed = new Set([...ALLOWED, ...ALLOWED_POLICIES, ...expectedFunctions]);
  return out.filter((l) => l.startsWith("x")).map((l) => l.slice(1)).filter((l) => !allowed.has(l)).sort();
}

describe("4399 — every client right and policy is on the list", { skip }, () => {
  it("nothing beside clientAccessList.ts, and nothing on it is missing", () => {
    assert.deepEqual(undecided(), []);
    const held = new Set(rows<{ held: string }>(RIGHTS).map((r) => r.held));
    assert.deepEqual(ALLOWED.filter((r) => !held.has(r)), []);
    const policies = new Set(rows<{ policy: string }>(POLICIES).map((r) => r.policy));
    assert.deepEqual(ALLOWED_POLICIES.filter((p) => !policies.has(p) && !p.endsWith(".trips_insert_test")), []);
    const functions = new Set(rows<{ fn: string }>(FUNCTIONS).map((r) => r.fn));
    assert.deepEqual(expectedFunctions.filter((f) => !functions.has(f)), []);
    if (mixedHistory) {
      assert.deepEqual(exec(`SELECT NOT polpermissive AND polcmd = '*' AND
        polroles @> ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid] AND
        pg_get_expr(polqual, polrelid) = '(bucket_id <> ''rent-buddy-landmarks''::text)' AND
        pg_get_expr(polwithcheck, polrelid) = pg_get_expr(polqual, polrelid)
        FROM pg_policy WHERE polrelid = 'storage.objects'::regclass AND polname = 'rent_buddy_landmark_photos_private'`), ["t"]);
    }
  });

  it("notices a new right or policy of every kind", () => {
    const table = "CREATE TABLE public.a_new_table (id uuid, secret text)";
    assert.deepEqual(undecided(table), [], "a new table starts closed");
    assert.deepEqual(undecided(`${table}; GRANT DELETE ON public.a_new_table TO authenticated`), ["a_new_table authenticated DELETE"]);
    assert.deepEqual(undecided(`${table}; GRANT SELECT (id) ON public.a_new_table TO anon`), ["a_new_table anon SELECT id"]);
    assert.equal(undecided(`${table}; GRANT SELECT ON public.a_new_table TO PUBLIC`).length, 4);
    assert.deepEqual(undecided("CREATE VIEW public.a_new_view AS SELECT id AS x FROM public.trips; GRANT SELECT ON public.a_new_view TO authenticated"), ["a_new_view authenticated SELECT x"]);
    assert.deepEqual(undecided("GRANT SELECT (bio) ON public.profiles TO authenticated"), ["profiles authenticated SELECT bio"]);
    assert.deepEqual(undecided("GRANT UPDATE (title) ON public.trips TO authenticated"), ["trips authenticated UPDATE title"]);
    assert.deepEqual(undecided("CREATE POLICY wider ON public.trips FOR SELECT USING (true)"), ["public.trips.wider"]);
    assert.deepEqual(undecided("CREATE POLICY wider ON storage.objects FOR SELECT TO anon USING (true)"), ["storage.objects.wider"]);
    const fn = "CREATE FUNCTION public.a_new_fn(who uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS 'SELECT NULL::text'";
    const both = ["anon public.a_new_fn(who uuid)", "authenticated public.a_new_fn(who uuid)"];
    assert.deepEqual(undecided(fn), both, "a new function starts open: the migration has to close it");
    assert.deepEqual(undecided(`${fn}; REVOKE ALL ON FUNCTION public.a_new_fn(uuid) FROM PUBLIC, anon, authenticated`), []);
    assert.deepEqual(undecided("CREATE SEQUENCE public.a_new_seq"), [], "a new sequence starts closed");
    assert.deepEqual(undecided("CREATE SEQUENCE public.a_new_seq; GRANT USAGE ON SEQUENCE public.a_new_seq TO authenticated"), ["authenticated USAGE sequence a_new_seq"]);
  });
});

const API = randomUUID(); // stands for the API's role, service_role
// One world for parts 2 and 3. Every script runs in a transaction that is undone.
const P = Object.fromEntries(["owner", "member", "stranger", "blocked", "suspended", "hidden", "buddy", "admin"].map((n) => [n, randomUUID()])) as
  Record<"owner" | "member" | "stranger" | "blocked" | "suspended" | "hidden" | "buddy" | "admin", string>;
const I = Object.fromEntries(["trip", "public", "inviteOnly", "open", "done", "privatePost", "followPost", "publicPost", "hiddenPost", "buddy", "booking", "meetup", "thread",
  "gem", "story", "package", "tag", "checklist", "route", "highlight", "mine", "asked", "option", "fence", "path", "invite"].map((n) => [n, randomUUID()])) as Record<string, string>;
const WORLD = `
CREATE FUNCTION pg_temp.attempt(who uuid, sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  IF who = '${API}' THEN SET LOCAL ROLE service_role; ELSE PERFORM set_config('request.jwt.claim.sub', coalesce(who::text, ''), true),
    set_config('request.jwt.claims', CASE WHEN who IS NULL THEN '' ELSE json_build_object('sub', who, 'role', 'authenticated')::text END, true),
    set_config('role', CASE WHEN who IS NULL THEN 'anon' ELSE 'authenticated' END, true); END IF;
  IF sql ~* '^select' THEN EXECUTE 'SELECT count(*) FROM (' || sql || ') q' INTO n; ELSE EXECUTE sql; GET DIAGNOSTICS n = ROW_COUNT; END IF;
  RAISE EXCEPTION 'rows %', n USING ERRCODE = 'P4399'; -- undo it, role and all
EXCEPTION WHEN SQLSTATE 'P4399' THEN RETURN SQLERRM;
  WHEN OTHERS THEN RETURN SQLSTATE || CASE WHEN SQLSTATE = '42501' AND SQLERRM NOT LIKE 'permission denied for%' THEN ' row rule' WHEN SQLSTATE = '42501' THEN '' ELSE ' ' || SQLERRM END;
END $f$;
INSERT INTO auth.users (id, email) SELECT id, id || '@local.test' FROM unnest(ARRAY[${Object.values(P).map((id) => `'${id}'`).join(",")}]::uuid[]) id;
INSERT INTO public.profiles (id, handle, name, is_private, role) VALUES ${Object.entries(P).map(([n, id]) =>
  `('${id}', '${n}_${id.slice(0, 6)}', '${n}', ${n === "hidden"}, '${n === "admin" ? "admin" : "user"}')`).join(", ")};
INSERT INTO public.user_account_states (user_id, state) VALUES ('${P.suspended}', 'suspended');
INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${P.owner}', '${P.blocked}');
INSERT INTO public.trips (id, owner_id, title, destination_city, visibility, status, start_date, trip_notes, show_exact_dates) VALUES
  ('${I.trip}', '${P.owner}', 'Private', 'Lisbon', 'private', 'planning', '2027-01-02', 'room 12', false),
  ('${I.public}', '${P.owner}', 'Public', 'Lisbon', 'public', 'planning', '2027-01-02', 'room 12', false);
INSERT INTO public.trip_members (trip_id, user_id, role, status) SELECT t, u, 'member', 'accepted'
  FROM unnest(ARRAY['${I.trip}', '${I.public}']::uuid[]) t, unnest(ARRAY['${P.member}', '${P.suspended}', '${P.blocked}']::uuid[]) u;
INSERT INTO public.trip_notes (trip_id, author_id, content) VALUES ('${I.public}', '${P.member}', 'hotel room 12'), ('${I.trip}', '${P.member}', 'mine');
INSERT INTO public.trip_documents (trip_id, title, is_private) VALUES ('${I.public}', 'visa', false);
INSERT INTO public.trip_saved_places (trip_id, user_id, place_name) VALUES ('${I.public}', '${P.member}', 'hotel');
INSERT INTO public.trip_checklists (id, trip_id, title, created_by) VALUES ('${I.checklist}', '${I.public}', 'pack', '${P.member}');
INSERT INTO public.trip_checklist_items (checklist_id, trip_id, label) VALUES ('${I.checklist}', '${I.public}', 'passport');
INSERT INTO public.trip_destinations (trip_id, city) VALUES ('${I.public}', 'Porto');
INSERT INTO public.trip_crew_location_sessions (user_id, trip_id, expires_at, allowed_member_ids) VALUES ('${P.owner}', '${I.trip}', now() + interval '1 hour', '{}');
INSERT INTO public.trip_crew_location_preferences (user_id, trip_id) VALUES ('${P.owner}', '${I.trip}');
INSERT INTO public.trip_crew_location_events (user_id, trip_id, event_type) VALUES ('${P.owner}', '${I.trip}', 'ghost_on');
INSERT INTO public.events (id, title, host_id, visibility, state, location_lat, location_lng, safety_notes, show_exact_location) VALUES
  ('${I.open}', 'Open', '${P.owner}', 'public', 'open', 1, 2, 'gate code', false),
  ('${I.inviteOnly}', 'Closed', '${P.owner}', 'invite_only', 'open', 1, 2, 'gate code', false),
  ('${I.done}', 'Done', '${P.owner}', 'public', 'completed', 1, 2, null, false);
INSERT INTO public.event_reviews (event_id, rating, reviewer_id, anonymous) VALUES ('${I.done}', 2, '${P.member}', true);
INSERT INTO public.posts (id, author_id, content, visibility) VALUES ('${I.privatePost}', '${P.owner}', 'x', 'private'),
  ('${I.followPost}', '${P.owner}', 'x', 'followers_only'), ('${I.publicPost}', '${P.owner}', 'x', 'public'), ('${I.hiddenPost}', '${P.hidden}', 'x', 'public');
INSERT INTO public.posts_comments (post_id, user_id, body) VALUES ('${I.privatePost}', '${P.member}', 'secret');
INSERT INTO public.posts_likes (post_id, user_id) VALUES ('${I.privatePost}', '${P.member}');
INSERT INTO public.highlights (owner_id, media_url, media_type, visibility, expires_at) VALUES
  ('${P.hidden}', 'https://x.invalid/a.jpg', 'image/jpeg', 'public', now() + interval '1 hour'), ('${P.hidden}', 'https://x.invalid/b.jpg', 'image/jpeg', 'trip_only', now() + interval '1 hour');
INSERT INTO public.passport_stamps (user_id, stamp_type, city, visibility) VALUES ('${P.hidden}', 'city', 'Hanoi', 'public');
INSERT INTO public.passport_memories (user_id, title, visibility, status) VALUES ('${P.hidden}', 'diary', 'public', 'active');
INSERT INTO public.hashtags (id, name, slug) VALUES ('${I.tag}', 't${I.tag.slice(0, 6)}', 't${I.tag.slice(0, 6)}');
INSERT INTO public.hashtag_usage (hashtag_id, source_type, source_id, author_id) VALUES ('${I.tag}', 'post', '${I.privatePost}', '${P.owner}');
INSERT INTO public.stories (id, owner_id, media_url, media_type) VALUES ('${I.story}', '${P.owner}', 'https://x.invalid/s.jpg', 'image/jpeg');
INSERT INTO public.rent_buddy_profiles (id, user_id, city, date_of_birth, risk_review_note, status) VALUES ('${I.buddy}', '${P.buddy}', 'Lisbon', '1990-01-01', 'watch', 'paused');
INSERT INTO public.rent_buddy_packages (id, buddy_id, title, category, duration_h, price_usd, admin_review_status) VALUES ('${I.package}', '${I.buddy}', 'Walk', 'city_tour', 2, 20, 'pending');
INSERT INTO public.rent_buddy_availability (buddy_id, date, notes) VALUES ('${I.buddy}', '2027-01-01', 'flat empty');
INSERT INTO public.buddy_availability_exceptions (buddy_id, exception_date, reason) VALUES ('${I.buddy}', '2027-01-01', 'hospital');
INSERT INTO public.rent_buddy_bookings (id, buddy_id, traveler_id, booking_date, duration_h, city, category) VALUES ('${I.booking}', '${I.buddy}', '${P.owner}', '2027-01-01', 2, 'Lisbon', 'city_tour');
INSERT INTO public.rent_buddy_safety_events (booking_id, event_type, actor_user_id, target_user_id, admin_notes) VALUES ('${I.booking}', 'feel_unsafe', '${P.owner}', '${P.buddy}', 'note');
SET LOCAL session_replication_role = replica; -- a review needs a finished, verified booking
INSERT INTO public.rent_buddy_reviews (booking_id, reviewer_id, reviewee_id, role, rating, private_admin_note, moderation_status, is_public, blind_until) VALUES ('${I.booking}', '${P.owner}', '${P.buddy}', 'traveler', 5, 'note', 'approved', true, now() - interval '1 day');
SET LOCAL session_replication_role = origin;
INSERT INTO public.reviews (reviewer_id, entity_type, entity_id, rating, state, visibility, reported_by) VALUES ('${P.member}', 'place', gen_random_uuid(), 1, 'published', 'public', ARRAY['${P.owner}']::uuid[]);
INSERT INTO public.reviews (reviewer_id, entity_type, entity_id, rating, state, visibility) VALUES ('${P.stranger}', 'place', gen_random_uuid(), 1, 'hidden', 'public');
INSERT INTO public.hidden_gems (id, name, category, city) VALUES ('${I.gem}', 'Gem', 'food', 'Lisbon');
INSERT INTO public.message_threads (id, thread_type, title) VALUES ('${I.thread}', 'group', 'g');
INSERT INTO public.message_thread_members (thread_id, user_id, visible_from_at) VALUES ('${I.thread}', '${P.owner}', null), ('${I.thread}', '${P.member}', now());
INSERT INTO public.messages (thread_id, sender_id, body, created_at) VALUES ('${I.thread}', '${P.owner}', 'before', now() - interval '9 days');
INSERT INTO public.circles (name, owner_id, visibility) VALUES ('Mine', '${P.stranger}', 'private'), ('Open', '${P.owner}', 'public');
INSERT INTO public.circle_memberships (user_id, other_id) VALUES ('${P.owner}', '${P.member}'), ('${P.owner}', '${P.blocked}'), ('${P.owner}', '${P.suspended}');
INSERT INTO public.highlights (id, owner_id, media_url, media_type, visibility, expires_at) VALUES ('${I.highlight}', '${P.owner}', 'https://x.invalid/c.jpg', 'image/jpeg', 'public', now() + interval '1 hour');
INSERT INTO public.meetups (id, title, creator_id, visibility) VALUES ('${I.mine}', 'Mine', '${P.stranger}', 'invitees'), ('${I.asked}', 'Asked', '${P.owner}', 'invitees');
INSERT INTO public.meetup_time_options (id, meetup_id, proposed_date) VALUES ('${I.option}', '${I.asked}', '2027-01-02');
INSERT INTO public.plan_geofences (id, trip_id, trigger_type, created_by) VALUES ('${I.fence}', '${I.trip}', 'enter', '${P.owner}');
INSERT INTO public.route_plans (id, owner_user_id, trip_id) VALUES ('${I.path}', '${P.stranger}', '${I.trip}');
INSERT INTO public.event_invites (id, event_id, inviter_id, invitee_id) VALUES ('${I.invite}', '${I.inviteOnly}', '${P.hidden}', '${P.hidden}');
INSERT INTO public.event_activity_log (event_id, actor_id, action, metadata) VALUES ('${I.inviteOnly}', '${P.hidden}', 'user_invited', '{"inviteeId": "${P.hidden}"}');
INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${P.member}', '${P.owner}'), ('${P.stranger}', '${P.member}'), ('${P.suspended}', '${P.member}');
SET LOCAL session_replication_role = replica; -- a follow across a block can no longer be made, but the row rules have to hide one that is there
INSERT INTO public.user_follows (follower_id, following_id) VALUES ('${P.blocked}', '${P.owner}');
SET LOCAL session_replication_role = origin;
`;

/** What only the API may read or write, one statement each. */
type Who = keyof typeof P | "anon" | "api";
const API_ONLY: ReadonlyArray<readonly [string, string]> = [
  ["buddy profiles", `SELECT date_of_birth, expo_push_token, meetup_base_lat, risk_review_note FROM rent_buddy_profiles WHERE id = '${I.buddy}'`],
  ["trip notes", `SELECT content FROM trip_notes WHERE trip_id = '${I.public}'`],
  ["trip documents", `SELECT title FROM trip_documents WHERE trip_id = '${I.public}'`],
  ["trip saved places", `SELECT place_name FROM trip_saved_places WHERE trip_id = '${I.public}'`],
  ["trip checklists", `SELECT title FROM trip_checklists WHERE trip_id = '${I.public}'`],
  ["trip checklist items", `SELECT label FROM trip_checklist_items WHERE trip_id = '${I.public}'`],
  ["trip destinations", `SELECT city FROM trip_destinations WHERE trip_id = '${I.public}'`],
  ["trip members", `SELECT user_id FROM trip_members WHERE trip_id = '${I.public}'`],
  ["trips", `SELECT trip_notes, start_date FROM trips WHERE id = '${I.public}'`],
  ["circle membership", `INSERT INTO circle_memberships (user_id, other_id) VALUES ('${P.stranger}', '${P.hidden}')`],
  ["trip member", `INSERT INTO trip_members (trip_id, user_id) VALUES ('${I.trip}', '${P.hidden}')`],
  ["events", `SELECT location_lat, safety_notes FROM events WHERE id = '${I.open}'`],
  ["event invitation", `INSERT INTO event_invites (event_id, inviter_id, invitee_id) VALUES ('${I.inviteOnly}', '${P.stranger}', '${P.stranger}')`],
  ["comments of a private post", `SELECT body FROM posts_comments WHERE post_id = '${I.privatePost}'`],
  ["follow", `INSERT INTO user_follows (follower_id, following_id) VALUES ('${P.blocked}', '${P.hidden}')`],
  ["followers-only post", `SELECT content FROM posts WHERE id = '${I.followPost}'`],
  ["safety events", `SELECT actor_user_id, admin_notes FROM rent_buddy_safety_events WHERE booking_id = '${I.booking}'`],
  ["buddy reviews", `SELECT private_admin_note FROM rent_buddy_reviews WHERE booking_id = '${I.booking}'`],
  ["anonymous event review", `SELECT reviewer_id FROM event_reviews WHERE event_id = '${I.done}'`],
  ["who reported a review", `SELECT reported_by FROM reviews WHERE reviewer_id = '${P.member}'`],
  ["state of a review", `UPDATE reviews SET state = 'published', reported_by = '{}' WHERE reviewer_id = '${P.stranger}'`],
  ["review", `INSERT INTO reviews (reviewer_id, entity_type, entity_id, rating) VALUES ('${P.stranger}', 'trip', '${I.trip}', 1)`],
  ["photo consent", `INSERT INTO rent_buddy_tag_consents (booking_id, requester_id, target_id, consent_status) VALUES ('${I.booking}', '${P.stranger}', '${P.owner}', 'approved')`],
  ["reservation", `INSERT INTO trip_reservations (trip_id, user_id, type, title, status) VALUES ('${I.trip}', '${P.stranger}', 'stay', 'pay here', 'confirmed')`],
  ["meetup", `INSERT INTO meetups (id, title, creator_id, trip_id, visibility, status) VALUES ('${I.meetup}', 'x', '${P.stranger}', '${I.trip}', 'trip', 'confirmed')`],
  ["route", `INSERT INTO route_plans (id, owner_user_id, trip_id) VALUES ('${I.route}', '${P.stranger}', '${I.trip}')`],
  ["safe return session", `INSERT INTO safe_return_sessions (user_id, trip_id, status, escalation_level, notify_trip_crew_enabled) VALUES ('${P.stranger}', '${I.trip}', 'active', 3, true)`],
  ["posts of a private profile", `SELECT content FROM posts WHERE id = '${I.hiddenPost}'`],
  ["highlights of a private profile", `SELECT media_url FROM highlights WHERE owner_id = '${P.hidden}'`],
  ["stamps of a private profile", `SELECT city FROM passport_stamps WHERE user_id = '${P.hidden}'`],
  ["buddy availability", `SELECT notes FROM rent_buddy_availability WHERE buddy_id = '${I.buddy}'`],
  ["absences", `SELECT reason FROM buddy_availability_exceptions WHERE buddy_id = '${I.buddy}'`],
  ["event share link", `INSERT INTO event_share_links (event_id, creator_id) VALUES ('${I.inviteOnly}', '${P.stranger}')`],
  ["event post", `INSERT INTO event_posts (event_id, author_id, body) VALUES ('${I.inviteOnly}', '${P.stranger}', 'x')`],
  ["event media", `INSERT INTO event_media (event_id, uploader_id, media_url) VALUES ('${I.inviteOnly}', '${P.stranger}', 'https://x.invalid/a.jpg')`],
  ["event review", `INSERT INTO event_reviews (event_id, rating, reviewer_id) VALUES ('${I.done}', 1, '${P.stranger}')`],
  ["messages", `SELECT body FROM messages WHERE thread_id = '${I.thread}'`],
  ["comment", `INSERT INTO posts_comments (post_id, user_id, body) VALUES ('${I.privatePost}', '${P.blocked}', 'x')`],
  ["safety check-in", `INSERT INTO rent_buddy_safety_checkins (booking_id, user_id, checkin_type) VALUES ('${I.booking}', '${P.stranger}', 'unsafe')`],
  ["change of a trip note", `UPDATE trip_notes SET content = 'changed' WHERE trip_id = '${I.trip}'`],
  ["crew location session", `SELECT allowed_member_ids FROM trip_crew_location_sessions WHERE trip_id = '${I.trip}'`],
  ["crew location preferences", `SELECT user_id FROM trip_crew_location_preferences WHERE trip_id = '${I.trip}'`],
  ["crew location events", `SELECT event_type FROM trip_crew_location_events WHERE trip_id = '${I.trip}'`],
  ["start of a crew location session", `INSERT INTO trip_crew_location_sessions (user_id, trip_id, expires_at) VALUES ('${P.stranger}', '${I.trip}', now() + interval '1 hour')`],
  ["place verification", `INSERT INTO hidden_gem_verifications (gem_id, user_id, method, result) VALUES ('${I.gem}', '${P.stranger}', 'admin', 'approved')`],
  ["comment on a public post", `INSERT INTO posts_comments (post_id, user_id, body) VALUES ('${I.publicPost}', '${P.suspended}', 'x')`],
  ["memories of a private profile", `SELECT title FROM passport_memories WHERE user_id = '${P.hidden}'`],
  ["hashtag use", `SELECT author_id FROM hashtag_usage WHERE hashtag_id = '${I.tag}'`],
  ["map pin", `INSERT INTO map_pins (owner_id, title, trip_id) VALUES ('${P.stranger}', 'x', '${I.trip}')`],
  ["story reply", `INSERT INTO story_replies (story_id, user_id, message) VALUES ('${I.story}', '${P.blocked}', 'x')`],
  ["likes of a private post", `SELECT user_id FROM posts_likes WHERE post_id = '${I.privatePost}'`],
  ["join request", `INSERT INTO trip_join_requests (trip_id, user_id, status, reviewed_by) VALUES ('${I.trip}', '${P.stranger}', 'approved', '${P.owner}')`],
  ["package", `SELECT title FROM rent_buddy_packages WHERE id = '${I.package}'`],
  ["role and account state", `SELECT role, account_status FROM profiles WHERE id = '${P.admin}'`],
  ["stamp by GPS", `INSERT INTO passport_stamps_gps (user_id, stamp_type, source) VALUES ('${P.stranger}', 'city', 'gps')`],
  ["trip", `INSERT INTO trips (owner_id, title, destination_city, visibility) VALUES ('${P.owner}', 'x', 'y', 'public')`],
  ["cover of a trip", `INSERT INTO trips (owner_id, title, destination_city, visibility, cover_url) VALUES ('${P.stranger}', 'x', 'y', 'public', 'post-media/${P.owner}/private.jpg')`],
  ["trip invite link", `INSERT INTO trip_invite_links (trip_id, token, created_by) VALUES ('${I.trip}', '${I.path}', '${P.stranger}')`],
  ["change of an event invitation", `UPDATE event_invites SET inviter_id = '${P.owner}' WHERE id = '${I.invite}'`],
  ["trip preference", `INSERT INTO trip_area_preferences (trip_id, user_id) VALUES ('${I.trip}', '${P.stranger}')`],
  ["meetup answer", `INSERT INTO meetup_invites (meetup_id, user_id, status) VALUES ('${I.mine}', '${P.owner}', 'going')`],
  ["highlight reply", `INSERT INTO highlight_replies (highlight_id, replier_id) VALUES ('${I.highlight}', '${P.blocked}')`],
  ["plan check-in", `INSERT INTO plan_checkins (geofence_id, trip_id, user_id, status, checked_in_at) VALUES ('${I.fence}', '${I.trip}', '${P.stranger}', 'arrived', now())`],
  ["route stop", `INSERT INTO route_stops (route_plan_id, title) VALUES ('${I.path}', 'pay here')`],
  ["circle presence", `INSERT INTO circle_presence (user_id, context_type, context_id) VALUES ('${P.stranger}', 'trip', '${I.trip}')`],
  ["co-host", `INSERT INTO event_cohosts (event_id, user_id) VALUES ('${I.open}', '${P.hidden}')`],
  ["support report", `INSERT INTO rent_buddy_support_reports (booking_id, reporter_id, category) VALUES ('${I.booking}', '${P.stranger}', 'other')`],
  ["place visit", `INSERT INTO hidden_gem_visits (gem_id, user_id) VALUES ('${I.gem}', '${P.stranger}')`],
  ["postcard", `INSERT INTO passport_postcards (post_id, user_id) VALUES ('${I.publicPost}', '${P.stranger}')`],
  ["date of birth verified", `UPDATE profiles SET dob_verified = true WHERE id = '${P.stranger}'`],
  ["bookings through a view", `SELECT * FROM buddy_bookings`],
];
const who = (w: Who) => (w === "anon" ? "NULL" : `'${w === "api" ? API : P[w]}'`);
function attempts(list: ReadonlyArray<readonly [Who, string]>, setup = ""): string[] {
  const out = exec(`BEGIN; ${WORLD} ${setup}\n${list.map(([w, sql]) => `SELECT 'x' || pg_temp.attempt(${who(w)}, $q$${sql}$q$);`).join("\n")}\nROLLBACK;`);
  return out.filter((l) => l.startsWith("x")).map((l) => l.slice(1));
}

/** Tables the map of safety reports wants closed as a whole, with the views over them. */
const SAFETY = ["rent_buddy_safety_events", "rent_buddy_safety_checkins", "rent_buddy_support_reports", "rent_buddy_disputes", "rent_buddy_bookings",
  "buddy_booking_events", "rent_buddy_profiles", "rent_buddy_user_limits", "rent_buddy_policy_flags", "rent_buddy_admin_access_logs", "rent_buddy_admin_actions",
  "rent_buddy_admin_response_templates", "rent_buddy_review_notes", "rent_buddy_reviews", "buddy_availability", "buddy_booking_checkins", "buddy_booking_requests",
  "buddy_bookings", "buddy_change_requests", "buddy_disputes", "buddy_favorites", "buddy_profiles", "buddy_reviews"];
/** Reports, moderation, measures against an account, and holds: who reported whom, and what was decided. */
const REPORTS = ["reports", "report_evidence", "message_reports", "thread_reports", "telegraph_report_evidence", "moderation_reports", "moderation_report_captures", "moderation_actions",
  "appeals", "event_reports", "hidden_gem_reports", "hashtag_reports", "highlight_reports", "place_image_reports", "place_mismatch_reports", "discovery_place_reports", "trail_reports",
  "trail_fare_disputes", "call_moderation_actions", "user_account_states", "trust_events", "trust_caps", "trust_restrictions", "trust_reviews", "trust_admin_actions", "compass_abuse_flags",
  "rab_review_appeals", "rab_internal_holds", "rab_cash_reports", "rab_intro_contact_reports", "rab_provider_evidence", "rent_buddy_emergency_contacts_snapshot", "safe_return_events", "safe_return_sessions",
  "admin_access_log", "notifications", "notification_delivery_attempts"];

describe("4399 — what only the API may do", { skip }, () => {
  it("the API's role can run each statement", () => {
    const got = attempts(API_ONLY.map(([, sql]) => ["api", sql]));
    assert.deepEqual(API_ONLY.map(([name], i) => [name, got[i]]).filter(([, r]) => !/^rows [1-9]/.test(r!)), []);
  });

  it("nobody else can: nobody signed in, stranger, member, blocked, suspended, the person themselves", () => {
    const everyone: Who[] = ["anon", "stranger", "member", "blocked", "suspended", "owner", "buddy", "hidden"];
    const list = API_ONLY.flatMap(([name, sql]) => everyone.map((w) => [name, w, sql] as const));
    const got = attempts(list.map(([, w, sql]) => [w, sql]));
    const open = list.map(([name, w], i) => `${name} as ${w}: ${got[i]}`).filter((_, i) => got[i] !== "42501")
      // The app reads these itself; part 3 says who sees a row.
      .filter((_, i, all) => !/^(trips|trip members|package|role and account state) as /.test(all[i]!));
    assert.deepEqual(open, []);
  });

  it("a safety alert: neither the person it is about nor its reporter reads it, whatever its row rules say", () => {
    const alert = `FROM rent_buddy_safety_events WHERE booking_id = '${I.booking}'`;
    const reads = ["id", "*", "actor_user_id, event_type", ...rows<{ c: string }>(`SELECT attname AS c FROM pg_attribute WHERE attrelid = 'public.rent_buddy_safety_events'::regclass AND attnum > 0 AND NOT attisdropped`).map((r) => r.c)]
      .map((c) => `SELECT ${c} ${alert}`);
    const people: Who[] = ["buddy", "owner", "member", "stranger", "admin", "anon"]; // the buddy is the person reported, the owner the reporter
    const tries = people.flatMap((w) => reads.map((sql) => [w, sql] as const));
    assert.ok(reads.length > 8);
    for (const rules of ["", "CREATE POLICY rb_safety_evt_wider ON public.rent_buddy_safety_events FOR SELECT USING (true);"]) {
      assert.deepEqual([...new Set(attempts(tries, rules))], ["42501"], rules);
      assert.equal(attempts([["api", `SELECT actor_user_id, admin_notes ${alert}`]], rules)[0], "rows 1", "administrators read it through the API");
    }
    for (const w of people) for (const change of [`UPDATE rent_buddy_safety_events SET admin_notes = 'x' WHERE booking_id = '${I.booking}'`, `DELETE ${alert}`]) {
      assert.equal(attempts([[w, change]])[0], "42501", `${w}: ${change}`);
    }
  });

  it("the safety tables and the views over them give a client nothing at all", () => {
    const held = rows<{ held: string }>(RIGHTS).map((r) => r.held);
    const exists = new Set(rows<{ n: string }>(`SELECT relname AS n FROM pg_class c WHERE ${OURS}`).map((r) => r.n));
    for (const t of [...SAFETY, ...REPORTS]) {
      assert.ok(exists.has(t), `${t} is gone: correct this list`);
      assert.deepEqual(held.filter((h) => h.startsWith(`${t} `)), [], t);
    }
    const others = [...exists].filter((t) => /^(rent_buddy_(admin|risk|safety|policy|support|dispute)|buddy_)|_reports$|moderation|_disputes$|_appeals$/.test(t));
    assert.deepEqual(held.filter((h) => others.includes(h.split(" ")[0]!)), []);
  });

  it("no function a client can call, and no realtime publication, hands out a safety row", () => {
    const area = [...SAFETY, ...REPORTS].join("|");
    const callable = rows<{ fn: string }>(`SELECT DISTINCT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prorettype <> 'trigger'::regtype
        AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')) AND p.prosrc ~ '\\m(${area})\\M' ORDER BY 1`).map((r) => r.fn);
    assert.deepEqual(callable, ["authz.caller_in_good_standing"]); // whether the CALLER is banned or suspended: true or false
    // Realtime sends a change only with the columns the person may SELECT, and here that is none. No migration publishes one of these tables either.
    assert.deepEqual(rows(`SELECT pubname, tablename FROM pg_publication_tables WHERE schemaname = 'public' AND tablename ~ '^(${area})$'`), []);
  });
});

describe("4399 — the app's own reads", { skip }, () => {
  const columns = (t: string) => CLIENT_READS[t]!.columns.join(", ");
  const seen = (w: Who, sql: string, setup = "") => attempts([[w, sql]], setup)[0];
  const each = (sql: string | ((w: Who) => string), want: Partial<Record<Who, string>>) => {
    const people = Object.keys(want) as Who[];
    const got = attempts(people.map((w) => [w, typeof sql === "string" ? sql : sql(w)]));
    assert.deepEqual(Object.fromEntries(people.map((w, i) => [w, got[i]])), want);
  };

  it("trips: owner and crew; a visitor to a public trip gets no row and the app asks the API", () => {
    for (const id of [I.trip, I.public]) {
      each(`SELECT ${columns("trips")} FROM trips WHERE id = '${id}'`,
        { owner: "rows 1", member: "rows 1", stranger: "rows 0", blocked: "rows 0", suspended: "rows 0", anon: "42501" });
    }
  });

  it("trip_members: one's own role, also with the trip embedded", () => {
    each((w) => `SELECT role FROM trip_members WHERE trip_id = '${I.trip}' AND user_id = '${w === "anon" || w === "api" ? P.member : P[w]}'`,
      { owner: "rows 1", member: "rows 1", blocked: "rows 1", suspended: "rows 0", stranger: "rows 0", anon: "42501" });
    each(`SELECT user_id FROM trip_members WHERE trip_id = '${I.trip}' AND user_id <> auth.uid()`, { owner: "rows 0", member: "rows 0" });
    each(`SELECT m.trip_id, t.title, t.end_date FROM trip_members m LEFT JOIN trips t ON t.id = m.trip_id WHERE m.user_id = auth.uid() AND m.role IN ('owner', 'co_host', 'member', 'viewer')`,
      { owner: "rows 2", member: "rows 2" });
  });

  it("profiles: one's own row, restricted or not, and nobody else's", () => {
    each((w) => `SELECT ${columns("profiles")} FROM profiles WHERE id = '${w === "anon" || w === "api" ? P.owner : P[w]}'`,
      { owner: "rows 1", hidden: "rows 1", suspended: "rows 1", admin: "rows 1", anon: "42501" });
    each("SELECT id FROM profiles WHERE id <> auth.uid()", { owner: "rows 0", stranger: "rows 0", admin: "rows 0" });
  });

  it("user_follows: whom one follows, without those who blocked one", () => {
    each("SELECT following_id, created_at FROM user_follows WHERE follower_id = auth.uid() ORDER BY created_at",
      { member: "rows 1", stranger: "rows 1", blocked: "rows 0", suspended: "rows 0", anon: "42501" });
    each("SELECT follower_id FROM user_follows WHERE following_id = auth.uid()", { owner: "rows 0", member: "rows 0" });
  });

  it("circles: one's own, and an open one whose owner let one in", () => {
    each("SELECT id, name, owner_id FROM circles", { stranger: "rows 1", member: "rows 1", owner: "rows 1", blocked: "rows 0", suspended: "rows 0", hidden: "rows 0", anon: "42501" });
  });

  it("the two admin screens: administrators only", () => {
    each(`SELECT ${columns("rent_buddy_packages")} FROM rent_buddy_packages WHERE id = '${I.package}' AND admin_review_status = 'pending'`,
      { admin: "rows 1", buddy: "rows 0", stranger: "rows 0", anon: "42501" });
    const fees = `SELECT ${columns("rent_buddy_fee_rules")} FROM rent_buddy_fee_rules ORDER BY buddy_level`;
    assert.match(seen("admin", fees)!, /^rows [1-9]/); assert.equal(seen("stranger", fees), "rows 0"); assert.equal(seen("anon", fees), "42501");
    assert.equal(seen("admin", fees, `INSERT INTO public.user_account_states (user_id, state) VALUES ('${P.admin}', 'banned');`), "rows 0");
  });

  it("a restriction that has ended no longer counts", () => {
    const mine = `SELECT id FROM trips WHERE id = '${I.trip}'`;
    assert.equal(seen("suspended", mine, "UPDATE public.user_account_states SET expires_at = now() - interval '1 minute';"), "rows 1");
    assert.equal(seen("suspended", mine, "UPDATE public.user_account_states SET expires_at = now() + interval '1 minute';"), "rows 0");
  });

  it("nothing is written: own rows neither added, changed nor removed", () => {
    each((w) => `UPDATE profiles SET name = 'x' WHERE id = '${P[w as "owner"]}'`, { owner: "42501", admin: "42501" });
    each(`INSERT INTO trips (owner_id, title, destination_city) VALUES (auth.uid(), 'x', 'y')`, { owner: "42501", stranger: "42501" });
    each(`DELETE FROM trips WHERE id = '${I.trip}'`, { owner: "42501" });
    each("DELETE FROM user_follows WHERE follower_id = auth.uid()", { member: "42501" });
  });

  it("files: one's own folder, and only for an account in good standing", () => {
    const put = (folder: string) => `INSERT INTO storage.objects (bucket_id, name) VALUES ('post-media', '${folder}/a.jpg')`;
    each((w) => put(P[w as "owner"]), { owner: "rows 1", member: "rows 1", suspended: "42501 row rule" });
    each(put(P.owner), { stranger: "42501 row rule" });
    const old = "DROP POLICY client_files_good_standing_insert ON storage.objects;";
    assert.equal(seen("suspended", put(P.suspended), old), "rows 1", "it worked without the new rule");
    assert.equal(seen("suspended", put(P.suspended), "UPDATE public.user_account_states SET expires_at = now() - interval '1 minute';"), "rows 1");
  });

  it("the API's table reads match the selected retention rules", () => {
    const lost = rows<{ n: string }>(`SELECT c.relname AS n FROM pg_class c WHERE ${OURS} AND c.relkind IN ('r','p') AND EXISTS (SELECT FROM information_schema.role_table_grants g
      WHERE g.table_schema = 'public' AND g.table_name = c.relname AND g.grantee = 'service_role') AND NOT has_table_privilege('service_role', c.oid, 'SELECT')`);
    // D1 leaves these raw tables closed. serviceGrantRepair also checks column grants.
    assert.deepEqual(lost.map(({ n }) => n).sort(), mixedHistory
      ? ["discovery_admin_audit_events", "discovery_shadow_serves", "recommendations"] : []);
  });
});

/** Rows the routes write, or could have written: the query must not count them. */
const J = Object.fromEntries(["stage", "group", "app", "stamp", "message", "conversation", "pending", "session", "userStamp", "definition", "otherStage", "otherGroup", "revoked"].map((n) => [n, randomUUID()])) as Record<string, string>;
const inReplica = (sql: string) => `BEGIN; SET LOCAL session_replication_role = replica;\n${sql}; COMMIT;`;
const FITTING_SETUP = `
INSERT INTO trip_stages (id, trip_id, stage_type, city_id, timezone, sequence) VALUES ('${J.stage}', '${I.trip}', 'city', gen_random_uuid(), 'UTC', 1), ('${J.otherStage}', '${I.public}', 'city', gen_random_uuid(), 'UTC', 1);
INSERT INTO trip_subgroups (id, trip_id, name, created_by) VALUES ('${J.group}', '${I.trip}', 'g', '${P.member}'), ('${J.otherGroup}', '${I.public}', 'g', '${P.member}');
INSERT INTO rent_buddy_applications (id, user_id, city) VALUES ('${J.app}', '${P.buddy}', 'Lisbon');
INSERT INTO messages (id, thread_id, sender_id, body) VALUES ('${J.message}', '${I.thread}', '${P.owner}', 'x');
INSERT INTO compass_conversations (id, user_id) VALUES ('${J.conversation}', '${P.member}');
INSERT INTO stamp_definitions (id, slug, name, stamp_type, category) VALUES ('${J.definition}', '${J.definition}', 'x', 'city', 'x');
INSERT INTO user_stamps (id, user_id, stamp_definition_id) VALUES ('${J.userStamp}', '${P.owner}', '${J.definition}');
INSERT INTO safe_return_sessions (id, user_id, trip_id, status) VALUES ('${J.session}', '${P.member}', '${I.trip}', 'safe');
INSERT INTO user_stamps (id, user_id, stamp_definition_id, is_revoked) VALUES ('${J.revoked}', '${P.owner}', '${J.definition}', true);
`;
const FITTING: readonly string[] = [
  `INSERT INTO trip_notes (trip_id, author_id, content) VALUES ('${I.trip}', '${P.member}', 'x'), ('${I.trip}', '${P.owner}', 'x'), ('${I.trip}', NULL, 'of a deleted account')`,
  `INSERT INTO trip_documents (trip_id, creator_id, title) VALUES ('${I.trip}', '${P.member}', 'x'), ('${I.trip}', NULL, 'x')`,
  `INSERT INTO trip_checklists (trip_id, title, created_by) VALUES ('${I.trip}', 'x', '${P.member}')`,
  `INSERT INTO trip_checklist_items (checklist_id, trip_id, label) VALUES ('${I.checklist}', '${I.public}', 'x')`,
  `INSERT INTO trip_plan_items (trip_id, creator_id, title, stage_id, subgroup_id) VALUES ('${I.trip}', '${P.member}', 'x', '${J.stage}', '${J.group}')`,
  `INSERT INTO trip_destinations (trip_id, city) VALUES ('${I.trip}', 'Porto'); INSERT INTO trip_activity_log (trip_id, actor_id, event_type, metadata) VALUES ('${I.trip}', '${P.owner}', 'destination_added', '{"city": "Porto"}')`,
  `INSERT INTO meetup_time_options (meetup_id, proposed_date, time_block) VALUES ('${I.asked}', '2027-01-02', 'morning')`,
  `INSERT INTO saved_messages (user_id, message_id) VALUES ('${P.member}', '${J.message}')`,
  `INSERT INTO rent_buddy_training_checklist (application_id, user_id, item_key) VALUES ('${J.app}', '${P.buddy}', 'a')`,
  `INSERT INTO appeals (appellant_id, target_type, target_id, reason) VALUES ('${P.member}', 'post', gen_random_uuid(), 'x')`,
  `INSERT INTO appeals (appellant_id, target_type, target_id, reason, state, moderator_id) VALUES ('${P.member}', 'post', gen_random_uuid(), 'x', 'denied', '${P.admin}')`,
  `INSERT INTO post_media (post_id, user_id, media_type, mime_type, storage_path, public_url) VALUES ('${I.publicPost}', '${P.owner}', 'image', 'image/jpeg', '${P.owner}/a.jpg', 'post-media/${P.owner}/a.jpg'), ('${I.publicPost}', '${P.owner}', 'image', 'image/jpeg', '', '')`,
  `INSERT INTO compass_live_sessions (user_id, trip_id) VALUES ('${P.member}', '${I.trip}')`,
  `INSERT INTO compass_conversation_messages (conversation_id, role, content, prompt_version) VALUES ('${J.conversation}', 'assistant', 'x', 'v1'), ('${J.conversation}', 'user', 'x', NULL)`,
  `INSERT INTO location_sessions (user_id, session_type, related_trip_id) VALUES ('${P.member}', 'live_share', '${I.trip}'); INSERT INTO location_snapshots (user_id, lat, lng) VALUES ('${P.member}', 1, 2)`,
  `INSERT INTO passport_stamps (user_id, stamp_type, city, source_type) VALUES ('${P.member}', 'city', 'Porto', 'posts')`,
  `INSERT INTO passport_contribution_events (user_id, event_type, source_type, source_id, verification_level) VALUES ('${P.member}', 'trip_crew_participation', 'trips', '${I.trip}', 'crew'),
    ('${P.member}', 'safe_return_completed', 'safe_return_confirm', '${J.session}', 'safe_return'), ('${P.member}', 'city_visit_verified', 'manual_memory', NULL, 'unverified')`,
  `INSERT INTO compass_analytics_events (user_id, event_name) VALUES ('${P.member}', 'compass_card_viewed')`,
  `INSERT INTO rent_buddy_waitlist (user_id, city) VALUES ('${P.member}', 'Porto')`,
  `INSERT INTO hidden_gems (id, name, category, city, submitted_by) VALUES ('${J.pending}', 'x', 'food', 'Porto', '${P.member}'); INSERT INTO hidden_gem_contributions (gem_id, user_id, contribution_type) VALUES ('${J.pending}', '${P.member}', 'closed')`,
  `INSERT INTO event_reminders (event_id, user_id, remind_at) VALUES ('${I.open}', '${P.member}', now() + interval '1 hour')`,
  `INSERT INTO rent_buddy_requests (traveler_id, city, category, notes) VALUES ('${P.member}', 'Porto', 'city_tour', 'a quiet walk')`,
  `INSERT INTO user_stamp_showcase (user_id, user_stamp_id, rank) VALUES ('${P.owner}', '${J.userStamp}', 0)`,
  `INSERT INTO stories (owner_id, media_url, media_type, trip_id) VALUES ('${P.member}', 'https://x.invalid/t.jpg', 'image/jpeg', '${I.trip}')`,
  `INSERT INTO user_saves (saver_id, saved_id, created_at) VALUES ('${P.member}', '${P.owner}', now()), ('${P.blocked}', '${P.owner}', now() - interval '10 years')`, // the second from before the block
  `INSERT INTO safe_return_sessions (user_id, trip_id, subgroup_id, status) VALUES ('${P.member}', '${I.trip}', '${J.group}', 'safe')`,
  `INSERT INTO trip_crew_location_sessions (user_id, trip_id, subgroup_id, expires_at) VALUES ('${P.member}', '${I.trip}', '${J.group}', now())`,
  `INSERT INTO highlight_views (highlight_id, viewer_id) VALUES ('${I.highlight}', '${P.member}'); INSERT INTO story_views (story_id, viewer_id) VALUES ('${I.story}', '${P.member}')`,
];
/** One row each that does not fit, and the kind that must count it. */
const credit = (type: string, level = "checkin") => `INSERT INTO passport_contribution_events (user_id, event_type, source_type, source_id, verification_level) VALUES ('${P.stranger}', '${type}', 'x', gen_random_uuid()::text, '${level}')`;
const ACROSS = "like, stamp, reaction, view or highlight reply across a block that was there", CREDIT = "passport credit without the thing it is for", TIED = "trip plan item tied to the stage, group or route of another trip";
const MEETING = "meeting point set by somebody who does not own the trip, or tied to a plan item", TIME = "meetup time confirmed for a meetup without a start, or given twice", PHOTO = "post photo whose address is not its own file";
const MISFITS: ReadonlyArray<readonly [string, string]> = [
  ["trip note by somebody not on the trip", `INSERT INTO trip_notes (trip_id, author_id, content) VALUES ('${I.trip}', '${P.stranger}', 'x')`],
  ["trip document by somebody not on the trip", `INSERT INTO trip_documents (trip_id, creator_id, title) VALUES ('${I.trip}', '${P.stranger}', 'x')`],
  ["trip checklist by somebody not on the trip", `INSERT INTO trip_checklists (trip_id, title, created_by) VALUES ('${I.trip}', 'x', '${P.stranger}')`],
  ["checklist item in the checklist of another trip", `INSERT INTO trip_checklist_items (checklist_id, trip_id, label) VALUES ('${I.checklist}', '${I.trip}', 'x')`],
  ["trip plan item by somebody not on the trip", `INSERT INTO trip_plan_items (trip_id, creator_id, title) VALUES ('${I.trip}', '${P.stranger}', 'x')`],
  [TIED, `INSERT INTO trip_plan_items (trip_id, creator_id, title, stage_id) VALUES ('${I.trip}', '${P.member}', 'x', '${J.otherStage}')`],
  [TIED, `INSERT INTO trip_plan_items (trip_id, creator_id, title, subgroup_id) VALUES ('${I.trip}', '${P.member}', 'x', '${J.otherGroup}')`],
  [TIED, `INSERT INTO trip_plan_items (trip_id, creator_id, title, route_stop_id) SELECT '${I.public}', '${P.member}', 'x', id FROM route_stops WHERE route_plan_id = '${I.path}' LIMIT 1`],
  ["trip destination without a record of being added", `INSERT INTO trip_destinations (trip_id, city, created_at) VALUES ('${I.trip}', 'Faro', now() - interval '1 hour')`],
  [MEETING, `UPDATE plan_geofences SET created_by = '${P.member}' WHERE id = '${I.fence}'`],
  [MEETING, `INSERT INTO plan_geofences (trip_id, trigger_type, created_by, plan_item_id) VALUES ('${I.public}', 'enter', '${P.owner}', gen_random_uuid())`],
  [TIME, `INSERT INTO meetup_time_options (meetup_id, proposed_date, confirmed) VALUES ('${I.asked}', '2027-01-02', true)`],
  [TIME, `INSERT INTO meetup_time_options (meetup_id, proposed_date, proposed_time, time_block) VALUES ('${I.asked}', '2027-01-02', '10:00', 'morning')`],
  ["saved message from a chat the person was never in", `INSERT INTO saved_messages (user_id, message_id) VALUES ('${P.stranger}', '${J.message}')`],
  ["buddy training on the application of somebody else", `INSERT INTO rent_buddy_training_checklist (application_id, user_id, item_key) VALUES ('${J.app}', '${P.stranger}', 'b')`],
  ["appeal decided without an administrator", `INSERT INTO appeals (appellant_id, target_type, target_id, reason, state) VALUES ('${P.stranger}', 'post', gen_random_uuid(), 'x', 'approved')`],
  ["appeal decided without an administrator", `INSERT INTO appeals (appellant_id, target_type, target_id, reason, state, moderator_id) VALUES ('${P.stranger}', 'post', gen_random_uuid(), 'x', 'approved', '${P.stranger}')`],
  [PHOTO, `INSERT INTO post_media (post_id, user_id, media_type, mime_type, storage_path, public_url) VALUES ('${I.publicPost}', '${P.owner}', 'image', 'image/jpeg', '${P.owner}/b.jpg', 'https://x.invalid/b.jpg')`],
  [PHOTO, `INSERT INTO post_media (post_id, user_id, media_type, mime_type, thumbnail_storage_path, thumbnail_url) VALUES ('${I.publicPost}', '${P.owner}', 'video', 'video/mp4', '${P.owner}/c.jpg', 'https://x.invalid/c.jpg')`],
  ["Compass live session on a trip its owner is not on", `INSERT INTO compass_live_sessions (user_id, trip_id) VALUES ('${P.stranger}', '${I.trip}')`],
  ["Compass answer without the version of its prompt", `INSERT INTO compass_conversation_messages (conversation_id, role, content) VALUES ('${J.conversation}', 'assistant', 'x')`],
  ["location session or snapshot with a field no route fills", `INSERT INTO location_sessions (user_id, session_type, trip_id) VALUES ('${P.stranger}', 'live_share', '${I.trip}')`],
  ["location session or snapshot with a field no route fills", `INSERT INTO location_snapshots (user_id, lat, lng, source) VALUES ('${P.stranger}', 1, 2, 'x')`],
  ["passport stamp without a source", `INSERT INTO passport_stamps (user_id, stamp_type, city) VALUES ('${P.stranger}', 'city', 'Rome')`],
  ...["trip_crew_participation", "safe_return_completed", "hidden_gem_verified", "plan_attendance_verified", "city_visit_verified", "report_accepted"].map((t) => [CREDIT, credit(t)] as const),
  ["row no route writes: position in user_locations", `INSERT INTO user_locations (user_id, city) VALUES ('${P.stranger}', 'x')`],
  ["row no route writes: stop of a buddy package", `INSERT INTO rent_buddy_package_stops (package_id, name) VALUES ('${I.package}', 'x')`],
  ["row no route writes: Compass event of another name", `INSERT INTO compass_analytics_events (user_id, event_name) VALUES ('${P.stranger}', 'x')`],
  ["row no route writes: waiting-list entry matched, expired or notified", `INSERT INTO rent_buddy_waitlist (user_id, city, status) VALUES ('${P.stranger}', 'Porto', 'matched')`],
  ["contribution to a place still in review by somebody who did not submit it", `INSERT INTO hidden_gem_contributions (gem_id, user_id, contribution_type) VALUES ('${J.pending}', '${P.stranger}', 'closed')`],
  ["event reminder for a time already past when it was made", `INSERT INTO event_reminders (event_id, user_id, remind_at) VALUES ('${I.open}', '${P.stranger}', now() - interval '1 hour')`],
  ["buddy request whose text was not checked", `INSERT INTO rent_buddy_requests (traveler_id, city, category, notes) VALUES ('${P.stranger}', 'Porto', 'city_tour', 'pay off app')`],
  [ACROSS, `INSERT INTO highlight_views (highlight_id, viewer_id) VALUES ('${I.highlight}', '${P.blocked}')`],
  [ACROSS, `INSERT INTO story_views (story_id, viewer_id) VALUES ('${I.story}', '${P.blocked}')`],
  [ACROSS, `INSERT INTO stamp_admires (user_stamp_id, admirer_id) VALUES ('${J.userStamp}', '${P.blocked}')`],
  [ACROSS, `INSERT INTO content_stamps (user_id, entity_type, entity_id) VALUES ('${P.blocked}', 'post', '${I.publicPost}')`],
  [ACROSS, `INSERT INTO content_stamps (user_id, entity_type, entity_id) VALUES ('${P.blocked}', 'profile', '${P.owner}')`],
  ["stamp of somebody else in a showcase", `INSERT INTO user_stamp_showcase (user_id, user_stamp_id, rank) VALUES ('${P.stranger}', '${J.userStamp}', 0)`],
  ["revoked stamp in a showcase", `INSERT INTO user_stamp_showcase (user_id, user_stamp_id, rank) VALUES ('${P.owner}', '${J.revoked}', 1)`],
  ["safe return session on a subgroup of another trip", `INSERT INTO safe_return_sessions (user_id, trip_id, subgroup_id, status) VALUES ('${P.member}', '${I.trip}', '${J.otherGroup}', 'safe')`],
  ["crew location session on a subgroup of another trip", `INSERT INTO trip_crew_location_sessions (user_id, trip_id, subgroup_id, expires_at) VALUES ('${P.member}', '${I.trip}', '${J.otherGroup}', now())`],
  ["saved person across a block that was there", `INSERT INTO user_saves (saver_id, saved_id) VALUES ('${P.owner}', '${P.blocked}')`],
  ["story tied to a trip its owner is not on", `INSERT INTO stories (owner_id, media_url, media_type, trip_id) VALUES ('${P.stranger}', 'https://x.invalid/u.jpg', 'image/jpeg', '${I.trip}')`],
];

describe("4399 — install, install again, roll back, install", { skip }, () => {
  const url = new URL(LOCAL_DB_URL || "postgresql://none/none"), home = url.pathname.slice(1);
  const copies: string[] = [];
  async function onCopy(run: () => void | Promise<void>): Promise<void> {
    const name = `${home}_4399_${randomUUID().slice(0, 8)}`;
    useDatabase(Object.assign(new URL(url), { pathname: "/postgres" }).href);
    exec(`CREATE DATABASE "${name}" TEMPLATE "${home}"`); copies.push(name);
    try { useDatabase(Object.assign(new URL(url), { pathname: `/${name}` }).href); await run(); } finally {
      useDatabase(Object.assign(new URL(url), { pathname: "/postgres" }).href); exec(`DROP DATABASE "${name}" WITH (FORCE)`); copies.pop(); useDatabase(null);
    }
  }
  after(() => { useDatabase(null); for (const c of copies) exec(`DROP DATABASE IF EXISTS "${c}" WITH (FORCE)`); });
  const LEDGER = "SELECT count(*)::int AS n FROM public.schema_migration_ledger WHERE filename = '4399_client_database_access.sql'";

  it("is the same after each, and the rollback keeps the tables closed", () => onCopy(() => {
    exec(UP); assert.deepEqual(undecided(), []);
    exec("INSERT INTO public.schema_migration_ledger (filename, checksum, applied_by) VALUES ('4399_client_database_access.sql', 'x', 'manual') ON CONFLICT DO NOTHING");
    assert.equal(rows<{ n: number }>(LEDGER)[0]!.n, 1);
    exec(DOWN); assert.deepEqual(undecided(), []); assert.equal(rows<{ n: number }>(LEDGER)[0]!.n, 0);
    exec("GRANT SELECT ON public.events TO anon");
    const refused = psql(DOWN); assert.notEqual(refused.status, 0); assert.match(refused.stderr, /ROLLBACK REFUSED \(4399\).*anon on events/);
    exec(UP); assert.deepEqual(undecided(), []);
  }));

  it("an object nobody decided on stops the install, is named, and nothing is changed", () => onCopy(() => {
    exec("CREATE TABLE public.made_by_hand (id uuid); GRANT SELECT ON public.made_by_hand TO anon; GRANT SELECT ON public.events TO anon");
    const r = psql(UP);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /undecided client rights.*anon SELECT on made_by_hand/);
    assert.ok(undecided().includes("events anon SELECT title"), "the whole file was undone");
  }));

  it("installs where 3601's fee column is missing, as in the last capture of production", () => onCopy(() => {
    exec("ALTER TABLE public.rent_buddy_fee_rules DROP COLUMN platform_fee_basis_points CASCADE"); exec(UP); assert.deepEqual(undecided(), []);
  }));

  it("a missing table is named and skipped; a missing app policy or a foreign grantor stops it", () => onCopy(() => {
    exec("DROP VIEW public.buddy_favorites"); const r = psql(UP);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /4399: buddy_favorites is not in this database/);
    exec("ALTER POLICY trips_select ON public.trips RENAME TO other"); assert.match(psql(UP).stderr, /PRECONDITION FAILED \(4399\).*trips\.trips_select/);
    exec("ALTER POLICY other ON public.trips RENAME TO trips_select; GRANT SELECT ON public.events TO service_role WITH GRANT OPTION; SET ROLE service_role; GRANT SELECT ON public.events TO anon; RESET ROLE");
    assert.match(psql(UP).stderr, /PRECONDITION FAILED \(4399\).*events by service_role/);
  }));

  it("sql/client-access-forged-rows.sql counts the rows that do not fit the API's rules, and writes nothing", () => onCopy(() => {
    const count = () => {
      const r = psql(FORGED); assert.equal(r.status, 0, r.stderr);
      return new Map([...r.stdout.matchAll(/^\d*\|(.+)\|(\d+)\|[^|]*\|[^|]*\|([tf])$/gm)].map((m) => [m[1]!, { n: Number(m[2]), ignored: m[3] === "t" }]));
    };
    exec(`BEGIN; ${WORLD} COMMIT;`);
    const before = count();
    const misfits = API_ONLY.map(([, sql]) => sql).filter((sql) => !sql.startsWith("SELECT") && !/reviews SET|UPDATE trip_notes/.test(sql));
    exec(`BEGIN; SET LOCAL session_replication_role = replica;\n${misfits.join(";\n")}; COMMIT;`);
    const found = count();
    const more = [...found].filter(([kind, { n }]) => n > (before.get(kind)?.n ?? 0)).map(([kind]) => kind);
    const want = ["circle membership without", "trip member with no link", "join request approved by nobody", "event invitation by somebody who does not", "event invitation in the name",
      "share link by somebody", "follow of a private account", "photo consent asked", "booking safety check-in by somebody", "reservation by", "trip meetup by", "trip route by", "map pin on",
      "safe return session on a trip its owner is not on, without a record of its start there, open", "crew location session on", "event post by", "event photo by", "event review by", "review of a trip", "place verified as admin",
      "position stamp without", "comment across", "story reply across", "trip without a record", "trip cover in the folder", "trip invite link by", "trip preference, proposal",
      "meetup answer that came", "highlight reply without", "like, stamp, reaction, view or highlight reply across", "plan check-in by", "plan check-in without", "stop, leg or member",
      "circle presence or check-in", "co-host without", "support report by", "place visit without", "postcard on the post", "date of birth marked"];
    assert.deepEqual(want.filter((k) => !more.some((m) => m.includes(k))), [], more.join("\n"));
    assert.deepEqual([...found].filter(([, v]) => v.ignored).map(([kind]) => kind).sort(), ["booking safety check-in by somebody outside the booking",
      "event invitation by somebody who does not run the event, without a record", "event invitation in the name of somebody who runs it, without a record", "event share link by somebody who does not run the event"]);

    // The other kinds: each row below adds one to its kind, and the rows that fit add nothing.
    const now = () => Object.fromEntries([...count()].map(([kind, { n }]) => [kind, n]));
    const start = now(); exec(inReplica(FITTING_SETUP + FITTING.join(";\n"))); assert.deepEqual(now(), start, "a row that fits is not counted");
    const expected: Record<string, number> = { ...start };
    for (const [kind, sql] of MISFITS) { expected[kind] = (expected[kind] ?? 0) + 1; assert.ok(FORGED.includes(kind.replace(/^row no route writes: /, "")), kind); exec(inReplica(sql)); }
    assert.deepEqual(now(), expected);
    const ignored = new Set([...count()].filter(([, v]) => v.ignored).map(([kind]) => kind)); // stampShowcaseAdmire.test.ts and safeReturn.test.ts show that the API passes these over
    for (const kind of ["stamp of somebody else in a showcase", "revoked stamp in a showcase", "safe return session on a subgroup of another trip"]) assert.ok(ignored.has(kind), kind);
    assert.equal(ignored.has("crew location session on a subgroup of another trip"), false);

    // What the routes record takes a row out again, whichever case the caller wrote the id in.
    exec(`BEGIN; SET LOCAL session_replication_role = replica;
      INSERT INTO event_activity_log (event_id, actor_id, action, metadata) SELECT event_id, inviter_id, 'user_invited', jsonb_build_object('inviteeId', upper(invitee_id::text)) FROM event_invites;
      INSERT INTO safe_return_events (session_id, user_id, event_type, metadata) SELECT id, user_id, 'session_created', jsonb_build_object('tripId', upper(trip_id::text)) FROM safe_return_sessions;
      INSERT INTO message_threads (thread_type, title, trip_id) SELECT 'trip', title, id FROM trips;
      INSERT INTO plan_attendance_events (geofence_id, user_id, event_type) SELECT geofence_id, user_id, 'checked_in_successfully' FROM plan_checkins; COMMIT;`);
    const left = [...count().keys()];
    assert.deepEqual(left.filter((k) => /event invitation|safe return session on a trip|trip without a record|plan check-in without/.test(k)), []);
  }));

  it("the same file names every table with a rule for writing by its user, and no other", () => {
    const writable = rows<{ t: string }>(`SELECT DISTINCT c.relname AS t FROM pg_class c JOIN pg_policy y ON y.polrelid = c.oid AND y.polpermissive AND y.polcmd <> 'r'
      AND y.polroles && ARRAY[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid] WHERE ${OURS}
      AND coalesce(pg_get_expr(y.polwithcheck, c.oid), pg_get_expr(y.polqual, c.oid), 'true') !~ '^\\(*false\\)*$|service_role'`).map((r) => r.t).sort();
    // A policy admitted a client here, but the right was already gone before 4399.
    const closedBefore = ["discovery_places", "geo_zones", "highlight_projection_policies", "highlight_resurfacing_preferences", "highlight_sources", "layover_plan_stops",
      "layover_sessions", "memories", "memory_items", "memory_likes", "memory_saves", "memory_tags", "posts", "pulse_geo_tags", "quick_availability_status", "rent_buddy_applications",
      "rent_buddy_offers", "rent_buddy_tips", "stamp_campaigns", "stamp_definitions", "tags", "user_availability"];
    const listed = [...FORGED.slice(FORGED.indexOf("AS kinds_checked")).matchAll(/ARRAY\[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((n) => n[1]!));
    assert.equal(new Set(listed).size, listed.length, "named twice");
    assert.deepEqual(writable.filter((t) => !listed.includes(t) && !closedBefore.includes(t)), []);
    assert.deepEqual(listed.filter((t) => !writable.includes(t) && !["rent_buddy_packages", "trip_invite_links"].includes(t)), [], "4399 and 4396 drop the policy of these two");
    const kinds = [...FORGED.matchAll(/^ (?:UNION ALL )?SELECT (?:\d+|NULL),/gm)].length;
    assert.equal(Number(/SELECT (\d+) AS kinds_checked/.exec(FORGED)![1]), kinds);
  });

  it("works with trips_insert_test already dropped, as 4396 leaves it", () => onCopy(() => {
    exec("DROP POLICY IF EXISTS trips_insert_test ON public.trips"); exec(UP); assert.deepEqual(undecided(), []);
  }));

  // A link admits people to a trip, so one that a client could write or read does not outlive the rules.
  for (const order of ["4396 first", "4399 first"]) it(`a trip invite link from before both migrations admits nobody, and one made since does: ${order}`, () => onCopy(async () => {
    const [owner, forger, guest] = ["link_owner", "link_forger", "link_guest"].map(seedUser) as [string, string, string];
    const trip = randomUUID(), forged = randomUUID(), real = randomUUID(), fresh = randomUUID();
    exec(`INSERT INTO public.trips (id, owner_id, title, destination_city, visibility, status) VALUES ('${trip}', '${owner}', 'Private', 'Lisbon', 'private', 'planning');
      UPDATE public.feature_flags SET enabled = false WHERE flag = 'trip_kernel_enabled'; COMMENT ON TABLE public.trip_invite_links IS NULL;
      GRANT SELECT, INSERT ON public.trip_invite_links TO authenticated; CREATE POLICY trip_invite_links_owner ON public.trip_invite_links USING (created_by = auth.uid())`);
    const write = (token: string, by: string) => `INSERT INTO public.trip_invite_links (trip_id, token, created_by) VALUES ('${trip}', '${token}', '${by}')`;
    asUser(forger, write(forged, forger)); asUser(owner, write(real, owner));
    const links = file("../../migrations/4396_trip_invite_access.sql");
    for (const sql of order === "4396 first" ? [links, UP] : [UP, links]) exec(sql);
    assert.deepEqual(undecided(), []);
    assert.equal(scalar(`SELECT count(*) FROM public.trip_invite_links WHERE trip_id = '${trip}' AND revoked_at IS NOT NULL`), "2");
    for (const who of [forger, owner]) assert.throws(() => asUser(who, write(randomUUID(), who)), /permission denied for table trip_invite_links/);

    const db = new Client({ connectionString: currentDatabaseUrl() }); await db.connect();
    const engine = {
      query: async (text: string) => (await db.query(text)).rows,
      async request(statements: string[], role: string, claims: Record<string, unknown>) {
        try {
          await db.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let last: any; for (const text of statements) last = await db.query(text);
          await db.query("COMMIT"); const v = Object.values(last.rows[0] ?? { v: null })[0]; return typeof v === "string" ? v : JSON.stringify(v ?? null);
        } catch (e) { await db.query("ROLLBACK"); throw e; }
      },
    };
    _setTestClient(makeBridge(engine as any, { url: "http://client-access.invalid", tokens: () => ({ [`t-${guest}`]: guest }) }).client, true);
    const app = express(); app.use(express.json());
    app.use((q: any, _a, next) => { q.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
    app.use("/api", (await import("../../routes/trips-expansion.js")).default);
    const server = app.listen(0, "127.0.0.1"); await new Promise((done) => server.once("listening", done));
    try {
      const ask = async (token: string, method: string, path: string) => (await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/trips/invite-link/${token}/${path}`,
        { method, headers: { authorization: `Bearer t-${guest}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) })).status;
      const onTrip = () => scalar(`SELECT count(*) FROM public.trip_members WHERE trip_id = '${trip}' AND user_id = '${guest}'`);
      for (const token of [forged, real]) assert.deepEqual([await ask(token, "GET", "preview"), await ask(token, "POST", "accept"), onTrip()], [410, 410, "0"]);
      // Even a link that is not cancelled admits nobody when the person who wrote it may not invite.
      exec(`UPDATE public.trip_invite_links SET revoked_at = NULL WHERE token = '${forged}'; ${write(fresh, owner)}`);
      assert.deepEqual([await ask(forged, "GET", "preview"), await ask(forged, "POST", "accept"), onTrip()], [403, 403, "0"]);
      assert.deepEqual([await ask(fresh, "GET", "preview"), await ask(fresh, "POST", "accept"), onTrip()], [200, 201, "1"], "CONTROL: the owner's new link");
    } finally { _setTestClient(null as any, false); server.closeAllConnections(); await new Promise((done) => server.close(done)); await db.end(); }
  }));
});
