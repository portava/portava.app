/**
 * Whoever holds only the record of an ended trip is not one of its people, in the database's own rules too: posts for a
 * trip's people with their photos and postcards, trip_only highlights, and who is free. The change is SQL, a proposal
 * (proposals/trip_record_audience.sql) until the release gives it a number. The same rule on the server is
 * tripRetainedRecordAudience.test.ts.
 *
 * Every read below is a real SELECT as anon or authenticated, with the claims PostgREST sets, against the real policies of
 * the migrated schema. World, change and read share one transaction that is rolled back, so nothing is left behind.
 *
 * 4399 took the right to read these tables from every client. The rules can only be seen at work with that right, so it is
 * given inside the same transaction. A pass says what the rules answer, not what a client may do today
 * (clientDatabaseAccess.db.test.ts says that).
 *
 *   A  the gap, as it is without the change
 *   B  with it: who reads what, for each of the two, and what stays
 *   C  the files: twice is once, the way back is exact, a rule they do not know is refused
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/tripRecordAudience.db.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { HAVE_DB, exec, psql } from "./localDb.js";

/** A file without its own transaction: it runs inside the one of the test. */
const inside = (name: string): string => {
  const text = readFileSync(new URL(`./proposals/${name}`, import.meta.url), "utf8");
  assert.equal(text.match(/^BEGIN;$/gm)?.length, 1, name);
  assert.ok(text.endsWith("\nCOMMIT;\n"), name);
  return `${text.replace(/^BEGIN;$/m, "").replace(/\nCOMMIT;\n$/, "\n")}SET LOCAL search_path = public;\n`;
};
const APPLY = HAVE_DB ? inside("trip_record_audience.sql") : "";
const UNDO = HAVE_DB ? inside("trip_record_audience.rollback.sql") : "";

const PEOPLE = { organizer: randomUUID(), author: randomUUID(), onTrip: randomUUID(), onlyTheRecord: randomUUID(), stranger: randomUUID() };
type Person = keyof typeof PEOPLE;
type Reader = Person | "anon";
const [TRIP, OTHER] = [randomUUID(), randomUUID()];
const RECORD = `'{"access":"retained_record_only"}'`;

/** What there is to read. The key says whose it is. */
const THINGS = ["posts", "post_media", "passport_postcards", "highlights", "quick_availability_status", "user_availability"] as const;
const id: Record<string, string> = {};
const thing = (name: string) => (id[name] ??= randomUUID());
const by = (who: "author" | "onlyTheRecord") => [`${who}: post`, `${who}: photo`, `${who}: postcard`];
const now = (who: "author" | "onlyTheRecord") => [`${who}: highlight`, `${who}: free now`, `${who}: usual days`];
const PUBLIC = ["public: highlight", "public: photo", "public: post"];

function world(): string {
  const u = PEOPLE;
  const post = (name: string, who: Person, visibility: string) => `
    INSERT INTO public.posts (id, author_id, content, visibility, status, trip_id) VALUES ('${thing(`${name}: post`)}', '${u[who]}', 'x', '${visibility}', 'active', ${visibility === "trip_only" ? `'${TRIP}'` : "NULL"});
    INSERT INTO public.post_media (id, post_id, user_id, media_type, mime_type, storage_path, processing_status, moderation_status)
      VALUES ('${thing(`${name}: photo`)}', '${thing(`${name}: post`)}', '${u[who]}', 'image', 'image/jpeg', '${u[who]}/${thing(`${name}: photo`)}.jpg', 'ready', 'approved');`;
  const postcard = (name: string, who: Person) => `INSERT INTO public.passport_postcards (id, post_id, user_id, visibility, status) VALUES ('${thing(`${name}: postcard`)}', '${thing(`${name}: post`)}', '${u[who]}', 'trip_only', 'active');`;
  const highlight = (name: string, who: Person, visibility: string) => `INSERT INTO public.highlights (id, owner_id, media_url, media_type, visibility, expires_at, lifetime_class)
      VALUES ('${thing(`${name}: highlight`)}', '${u[who]}', 'https://example.invalid/x.jpg', 'image/jpeg', '${visibility}', now() + interval '2 hours', 'DAY');`;
  return `
    INSERT INTO auth.users (id, email) VALUES ${Object.entries(u).map(([n, x]) => `('${x}', '${n}_${x.slice(0, 8)}@local.test')`).join(", ")};
    INSERT INTO public.profiles (id, handle, name) VALUES ${Object.entries(u).map(([n, x]) => `('${x}', '${n.toLowerCase()}_${x.slice(0, 8)}', '${n}')`).join(", ")}
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.trips (id, title, owner_id, status, destination_city, destination_country) VALUES ('${TRIP}', 'ended', '${u.organizer}', 'completed', 'Lisbon', 'PT'), ('${OTHER}', 'other', '${u.stranger}', 'upcoming', 'Porto', 'PT');
    DELETE FROM public.trip_members WHERE trip_id IN ('${TRIP}', '${OTHER}'); -- the organizer holds no row, as after POST /trips
    INSERT INTO public.trip_members (trip_id, user_id, role, status, permissions) VALUES
      ('${TRIP}', '${u.author}', 'member', 'accepted', NULL), ('${TRIP}', '${u.onTrip}', 'member', 'accepted', '{}'),
      ('${TRIP}', '${u.onlyTheRecord}', 'member', 'accepted', ${RECORD});
    ${post("author", "author", "trip_only")} ${post("onlyTheRecord", "onlyTheRecord", "trip_only")} ${post("public", "author", "public")}
    ${postcard("author", "author")} ${postcard("onlyTheRecord", "onlyTheRecord")}
    ${highlight("author", "author", "trip_only")} ${highlight("onlyTheRecord", "onlyTheRecord", "trip_only")} ${highlight("public", "author", "public")}
    INSERT INTO public.quick_availability_status (user_id, status, expires_at) VALUES ('${u.author}', 'free_now', now() + interval '2 hours'), ('${u.onlyTheRecord}', 'free_now', now() + interval '2 hours');
    INSERT INTO public.user_availability (user_id, weekly_days) VALUES ('${u.author}', '{"mon":["evening"]}'), ('${u.onlyTheRecord}', '{"mon":["evening"]}');
    GRANT SELECT ON ${[...THINGS, "user_follows", "circle_memberships", "user_friendships"].map((t) => `public.${t}`).join(", ")} TO anon, authenticated;\n`;
}

const as = (who: Reader) => who === "anon"
  ? `DO $p$ BEGIN PERFORM set_config('request.jwt.claim.sub', '', true); PERFORM set_config('request.jwt.claim.role', 'anon', true); END $p$; SET LOCAL ROLE anon;\n`
  : `DO $p$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${PEOPLE[who]}', true); PERFORM set_config('request.jwt.claim.role', 'authenticated', true); END $p$; SET LOCAL ROLE authenticated;\n`;

/** One transaction that is taken back: the world, the change or not, something more, and then the questions of one person. */
function ask(who: Reader, questions: string, { change = true, more = "" }: { change?: boolean; more?: string } = {}): string[] {
  const out = exec(`BEGIN;\n${UNDO}${change ? APPLY : ""}${world()}${more}\n${as(who)}${questions}\nSELECT 'end';\nROLLBACK;`);
  assert.equal(out.at(-1), "end", out.join("\n"));
  return out.slice(0, -1);
}

/** What this person reads of the world, by name. */
function reads(who: Reader, options: { change?: boolean; more?: string } = {}): string[] {
  const rows = ask(who, THINGS.map((t) => t.endsWith("_status") || t === "user_availability"
    ? `SELECT '${t} ' || user_id FROM public.${t} WHERE user_id IN ('${PEOPLE.author}', '${PEOPLE.onlyTheRecord}');`
    : `SELECT id FROM public.${t} WHERE id IN (${Object.values(id).map((x) => `'${x}'`).join(", ") || "NULL"});`).join("\n"), options);
  const names = new Map(Object.entries(id).map(([name, x]) => [x, name]));
  for (const p of ["author", "onlyTheRecord"] as const) names.set(`quick_availability_status ${PEOPLE[p]}`, `${p}: free now`).set(`user_availability ${PEOPLE[p]}`, `${p}: usual days`);
  return rows.map((r) => names.get(r) ?? r).sort();
}
const all = (...lists: string[][]) => lists.flat().sort();
const yes = (who: Reader, question: string, options = {}) => ask(who, `SELECT (${question})::text;`, options)[0] === "true";

world(); // gives every thing its id

/** The two functions, the two rules and the new question, with their rights and remarks. */
const STATE = `SELECT jsonb_build_object(
  'functions', (SELECT jsonb_agg(jsonb_build_array(p.oid::regprocedure::text, pg_get_functiondef(p.oid), p.proacl::text, p.proowner::regrole::text, obj_description(p.oid)) ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.is_accepted_trip_member(uuid)'), to_regprocedure('authz.shares_accepted_trip(uuid)'), to_regprocedure('authz.holds_only_trip_record(uuid,uuid)'))),
  'rules', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.tablename, p.policyname) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename IN (${THINGS.map((t) => `'${t}'`).join(", ")})),
  'all other rules', (SELECT md5(string_agg(to_jsonb(p)::text, '' ORDER BY p.schemaname, p.tablename, p.policyname)) FROM pg_policies p WHERE p.schemaname || '.' || p.tablename NOT IN (${THINGS.map((t) => `'public.${t}'`).join(", ")})),
  'all other functions', (SELECT md5(string_agg(p.oid::text || md5(p.prosrc) || coalesce(p.proacl::text, ''), '' ORDER BY p.oid)) FROM pg_proc p
     WHERE p.pronamespace IN ('public'::regnamespace, 'authz'::regnamespace) AND p.proname NOT IN ('shares_accepted_trip', 'holds_only_trip_record') AND p.oid <> 'public.is_accepted_trip_member(uuid)'::regprocedure))::text;\n`;
const state = (script: string): string[] => { const out = exec(`BEGIN;\n${script}\nROLLBACK;`); assert.ok(out.every((l) => l.startsWith("{")), out.join("\n").slice(0, 400)); return out; };

describe("the record of an ended trip is no place among its people, in the database's rules", { skip: !HAVE_DB }, () => {
  // ── A: without the change ─────────────────────────────────────────────────

  it("A1 the gap: with only the record somebody reads everything that is for the trip's people, and they see theirs", () => {
    assert.deepEqual(reads("onlyTheRecord", { change: false }), all(by("author"), now("author"), by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC));
    assert.deepEqual(reads("onTrip", { change: false }), all(by("author"), now("author"), by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC));
    assert.equal(yes("onlyTheRecord", `public.can_post_to_trip('${TRIP}')`, { change: false }), true);
  });

  // ── B: with it ────────────────────────────────────────────────────────────

  it("B1 with only the record: their own and what is public, and nothing of the others", () => {
    assert.deepEqual(reads("onlyTheRecord"), all(by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC));
  });

  for (const who of ["onTrip", "organizer"] as const) it(`B2 ${who === "onTrip" ? "somebody on the trip" : "the organizer, who holds no row,"} reads what is for its people, and not what the other shares with people on the trip now`, () => {
    // A post stays when its author leaves the trip (routes/posts.ts), so it stays here too.
    assert.deepEqual(reads(who), all(by("author"), now("author"), by("onlyTheRecord"), PUBLIC));
  });

  it("B3 a stranger and a visitor read what is public, as before", () => {
    for (const change of [false, true]) for (const who of ["stranger", "anon"] as const) assert.deepEqual(reads(who, { change }), PUBLIC, `${who}, ${change}`);
  });

  for (const [what, permissions] of Object.entries({ "no permissions": "NULL", "none in them": "'{}'", "a full place given back": `'{"access":"membership"}'`, "the words as a name": `'{"retained_record_only":true}'`, "a list": `'["retained_record_only"]'`, "a bare word": `'"retained_record_only"'` }))
    it(`B4 the same person with a full place (${what}) reads everything, and is seen`, () => {
      const more = `UPDATE public.trip_members SET permissions = ${permissions} WHERE trip_id = '${TRIP}' AND user_id = '${PEOPLE.onlyTheRecord}';`;
      const everything = all(by("author"), now("author"), by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC);
      assert.deepEqual(reads("onlyTheRecord", { more }), everything);
      assert.deepEqual(reads("onTrip", { more }), everything);
    });

  it("B5 another trip that both are on still opens what goes by any shared trip, and not the posts of this one", () => {
    const more = `INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${OTHER}', '${PEOPLE.onlyTheRecord}', 'member', 'accepted'), ('${OTHER}', '${PEOPLE.author}', 'member', 'accepted');`;
    assert.deepEqual(reads("onlyTheRecord", { more }), all(now("author"), by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC));
    assert.deepEqual(reads("author", { more }), all(by("author"), now("author"), by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC));
  });

  it("B6 of the other trip too, the record of one of the two is not enough", () => {
    for (const holder of ["onlyTheRecord", "author"] as const) {
      const more = `INSERT INTO public.trip_members (trip_id, user_id, role, status, permissions) VALUES ${(["onlyTheRecord", "author"] as const).map((p) => `('${OTHER}', '${PEOPLE[p]}', 'member', 'accepted', ${p === holder ? RECORD : "NULL"})`).join(", ")};`;
      assert.deepEqual(reads("onlyTheRecord", { more }), all(by("onlyTheRecord"), now("onlyTheRecord"), PUBLIC), holder);
    }
  });

  it("B7 an organizer whose own row is only a record does not count through trips.owner_id", () => {
    const more = `INSERT INTO public.trip_members (trip_id, user_id, role, status, permissions) VALUES ('${TRIP}', '${PEOPLE.organizer}', 'owner', 'accepted', ${RECORD});`;
    assert.deepEqual(reads("organizer", { more }), PUBLIC);
  });

  it("B8 they cannot post to the trip; everybody on it can, and a post without a trip needs no place", () => {
    const may = (who: Person, trip = `'${TRIP}'`) => yes(who, `public.can_post_to_trip(${trip})`);
    assert.deepEqual([may("onlyTheRecord"), may("onTrip"), may("organizer"), may("stranger"), may("onlyTheRecord", "NULL")], [false, true, true, false, true]);
  });

  it("B9 the trip itself stays readable to them, and the questions of its own tables and commands answer as before", () => {
    for (const change of [false, true]) for (const question of [`public.can_see_trip('${TRIP}')`, `authz.is_trip_crew('${TRIP}')`, `authz.is_accepted_trip_member('${TRIP}', '${PEOPLE.onlyTheRecord}')`, `authz.accepted_trip_role('${TRIP}') = 'member'`]) {
      assert.equal(yes("onlyTheRecord", question, { change }), true, `${question}, ${change}`);
      assert.equal(yes("stranger", question.replace("is_accepted_trip_member('" + TRIP + "', '" + PEOPLE.onlyTheRecord, "is_accepted_trip_member('" + TRIP + "', '" + PEOPLE.stranger).replace(/ = 'member'$/, " IS NOT NULL"), { change }), false, `control: ${question}`);
    }
  });

  it("B10 the rule of the photos does not lean on that of the posts: with every post open to them, the photos stay closed", () => {
    const more = "CREATE POLICY every_post ON public.posts FOR SELECT TO authenticated USING (true);";
    const photo = (change: boolean) => reads("onlyTheRecord", { change, more }).filter((x) => x.startsWith("author: p"));
    assert.deepEqual(photo(false), ["author: photo", "author: post", "author: postcard"]);
    assert.deepEqual(photo(true), ["author: post"]);
  });

  // ── C: the files ──────────────────────────────────────────────────────────

  it("C1 applied twice is applied once, and the way back restores everything exactly", () => {
    const [was, undone, once, twice, back, backTwice] = state([STATE, UNDO, STATE, APPLY, STATE, APPLY, STATE, UNDO, STATE, UNDO, STATE].join("\n"));
    assert.ok([undone, once].includes(was!), "the schema is as before this change, or already has it");
    assert.equal(twice, once);
    assert.equal(back, undone);
    assert.equal(backTwice, undone);
    // Only the four that it names are different.
    const [a, b] = [JSON.parse(undone!), JSON.parse(once!)];
    for (const rest of ["all other rules", "all other functions"]) assert.equal(b[rest], a[rest], rest);
    assert.deepEqual(b.rules.filter((r: any, n: number) => JSON.stringify(r) !== JSON.stringify(a.rules[n])).map((r: any) => r.policyname), ["post_media_public_select", "posts_select_policy"]);
    for (const [n, r] of b.rules.entries()) assert.deepEqual({ ...r, qual: "" }, { ...a.rules[n], qual: "" }, "who and what a rule is for stays");
    assert.deepEqual(b.functions.map((f: any) => f[0]), ["authz.holds_only_trip_record(uuid,uuid)", "authz.shares_accepted_trip(uuid)", "is_accepted_trip_member(uuid)"]);
    for (const f of a.functions) assert.deepEqual(b.functions.find((g: any) => g[0] === f[0]).slice(2, 4), f.slice(2, 4), `${f[0]}: its rights and owner stay`);
  });

  it("C2 neither file touches a function or a rule that it does not know, whichever of the four it is", () => {
    const fn = (name: string, from: string, to: string) => `DO $x$ DECLARE t text := pg_get_functiondef('${name}'::regprocedure); BEGIN ASSERT strpos(t, $q$${from}$q$) > 0; EXECUTE replace(t, $q$${from}$q$, $q$${to}$q$); END $x$;\n`;
    const rule = (table: string, name: string, from: string, to: string) => `DO $x$ DECLARE t text := (SELECT qual FROM pg_policies WHERE policyname = '${name}'); BEGIN ASSERT strpos(t, $q$${from}$q$) > 0; EXECUTE 'ALTER POLICY ${name} ON public.${table} USING (' || replace(t, $q$${from}$q$, $q$${to}$q$) || ')'; END $x$;\n`;
    for (const changed of [
      fn("public.is_accepted_trip_member(uuid)", "authz.is_trip_crew(t_id)", "coalesce(authz.is_trip_crew(t_id), false)"),
      fn("authz.shares_accepted_trip(uuid)", "theirs ON theirs = mine", "theirs ON mine = theirs"),
      rule("posts", "posts_select_policy", "authz.is_trip_crew(trip_id)", "coalesce(authz.is_trip_crew(trip_id), false)"),
      rule("post_media", "post_media_public_select", "authz.is_trip_crew(p.trip_id)", "coalesce(authz.is_trip_crew(p.trip_id), false)"),
    ]) {
      const apply = psql(`BEGIN;\n${UNDO}${changed}${APPLY}SELECT 'went on';`);
      assert.match(apply.stderr, /PRECONDITION FAILED \(trip_record_audience\)/, changed);
      assert.doesNotMatch(apply.stdout, /went on/);
      const undo = psql(`BEGIN;\n${UNDO}${APPLY}${changed}${UNDO}SELECT 'went on';`);
      assert.match(undo.stderr, /ROLLBACK REFUSED \(trip_record_audience\)/, changed);
      assert.doesNotMatch(undo.stdout, /went on/);
    }
  });

  it("C3 the new question is asked with the rights of its owner, is not offered as an RPC, and answers no without a person or a trip", () => {
    const [fn] = JSON.parse(state([UNDO, APPLY, STATE].join("\n"))[0]!).functions;
    assert.match(fn[1], /STABLE SECURITY DEFINER\n SET search_path TO 'public', 'pg_catalog'/);
    assert.equal(fn[2], "{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}");
    assert.deepEqual(ask("anon", `SELECT authz.holds_only_trip_record(NULL, NULL), authz.holds_only_trip_record('${TRIP}', NULL), authz.holds_only_trip_record(NULL, '${PEOPLE.onlyTheRecord}');`), ["f|f|f"]);
  });
});
