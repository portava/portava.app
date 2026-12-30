/**
 * A plan that the group votes into a trip is the group's: everybody on the trip reads what they voted for, and it belongs
 * to the person who proposed it, not to whoever tapped "accept". The change is SQL, so it is a migration
 * (4417_voted_plan_visible.sql); this suite applies it to the migrated schema and takes it back again, through the
 * real supabase-js client and the real routers. Every case reads the row back (CONTRIBUTING.md, "Testing rule").
 *
 *   A  the fault, as it is without the proposal
 *   B  with it: who reads the plan, whose it is, who can change it
 *   C  a proposal that asks for less keeps it, and nothing is stored that the proposal did not say
 *   D  the replacement of a plan when a day is replanned
 *   E  the files: twice is once, the way back is exact, a function they do not know is refused
 *   F  the report on plans that were accepted earlier
 *
 * Run (loopback; unsandboxed): LOCAL_DB_URL=... node --import tsx/esm --test src/test/db/votedPlanVisible.db.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PRESSED_SKIP_REASON, openPressedLayoverDb, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { productionBaseFlags, startPressedLayoverApp, type PressedApp } from "./pressedLayoverApp.js";
import { everyStep } from "../helpers/endOfSuite.js";

const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const WITHHELD = "Private plan";
const sql = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const [APPLY, UNDO, REPORT] = [sql("../../migrations/4417_voted_plan_visible.sql"), sql("../../../../../db/rollback/2026-12-24-4417-voted-plan-visible-rollback.sql"), sql("./proposals/voted_plan_visible.report.sql")];

interface World { host: PressedUser; ben: PressedUser; cy: PressedUser; dee: PressedUser; tripId: string }

describe("a plan the group voted for is the group's", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb;
  let app: PressedApp;
  let found = "";
  const t0 = Math.floor(Date.now() / 60_000) * 60_000 + 48 * H;
  const DINNER = { title: "Dinner in Ginza", starts_at: iso(t0), ends_at: iso(t0 + 2 * H) };

  const one = async (q: string) => (await db.query<any>(q))[0];
  const kernelText = async (): Promise<string> => (await one("SELECT pg_get_functiondef('public.trip_kernel_execute(jsonb)'::regprocedure) AS f")).f;

  before(async () => {
    db = await openPressedLayoverDb();
    found = await kernelText();
    await db.exec(UNDO); // changes nothing unless the release has already taken the proposal over
    await productionBaseFlags(db);
    await db.setFlags({ trip_kernel_enabled: true, trip_plan_selected_participants_enabled: true, trip_private_anchor_sharing_enabled: true });
    const routers = await Promise.all([import("../../routes/trips.js"), import("../../server/trips/commandRoute.js"), import("../../routes/tripDecisions.js"), import("../../routes/tripAnchorShares.js"), import("../../routes/discoverySearch.js")]);
    app = await startPressedLayoverApp(db, { extraRouters: routers.map((m) => (m as any).default) });
  });
  // The database is put back also when a step before it fails.
  after(() => everyStep(() => app?.close(), async () => {
    if (found) { await db.exec(found); assert.equal(await kernelText(), found, "the function is left as it was found"); }
  }, () => db?.close()));

  // ── the world ──────────────────────────────────────────────────────────────

  const row = (id: string) => one(`SELECT * FROM public.trip_plan_items WHERE id = '${id}'`);
  async function kernel(tripId: string, actor: PressedUser, type: string, payload: Record<string, unknown>): Promise<any> {
    const command = { trip_id: tripId, actor_user_id: actor.id, command_id: randomUUID(), idempotency_key: randomUUID(), type, payload };
    const r = (await one(`SELECT public.trip_kernel_execute($cmd$${JSON.stringify(command)}$cmd$::jsonb) AS r`)).r;
    assert.equal(r.ok, true, `${type}: ${JSON.stringify(r)}`);
    return r.result;
  }
  const command = (who: PressedUser, tripId: string, type: string, payload: Record<string, unknown>) =>
    app.call("POST", `/api/trips/${tripId}/commands`, who, { type, idempotency_key: randomUUID(), payload });
  const done = async (who: PressedUser, tripId: string, type: string, payload: Record<string, unknown>) => {
    const r = await command(who, tripId, type, payload);
    assert.equal(r.status, 200, `${type}: ${r.raw}`);
    return r.body.result;
  };
  /** A trip of the host's with Ben, Cy and Dee. */
  async function world(): Promise<World> {
    const [host, ben, cy, dee] = await Promise.all(["host", "ben", "cy", "dee"].map((n) => db.seedUser(n)));
    const tripId = randomUUID();
    await kernel(tripId, host!, "CREATE_TRIP", { title: "Tokyo", destination_city: "Tokyo", destination_country: "JP" });
    for (const who of [ben, cy, dee]) await db.exec(`INSERT INTO public.trip_members (trip_id, user_id, role, status) VALUES ('${tripId}', '${who!.id}', 'member', 'accepted')`);
    return { host: host!, ben: ben!, cy: cy!, dee: dee!, tripId };
  }
  const propose = async (w: World, payload_json: Record<string, unknown>, decision_rule = "majority"): Promise<string> =>
    (await done(w.ben, w.tripId, "CREATE_PROPOSAL", { proposal_type: "add_plan", decision_rule, payload_json })).id;
  const vote = async (w: World, proposal_id: string, who = [w.ben, w.cy, w.dee]) => {
    for (const person of who) await done(person, w.tripId, "VOTE_ON_PROPOSAL", { proposal_id, vote: "yes" });
  };
  /** Ben proposes it, three of the four vote for it, Cy accepts. The stored plan. */
  async function voted(w: World, plan: Record<string, unknown> = DINNER, more: Record<string, unknown> = {}): Promise<any> {
    const id = await propose(w, { plan, ...more });
    await vote(w, id);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    assert.equal(applied.effect, "plan_added");
    return row(applied.plan_id);
  }
  /** What this person's plan of the trip calls the item, from the server; null when it is not in it. */
  async function reads(who: PressedUser, tripId: string, id: string): Promise<string | null> {
    const r = await app.call("GET", `/api/trips/${tripId}/plan`, who);
    assert.equal(r.status, 200, r.raw);
    const list: any[] = Array.isArray(r.body) ? r.body : r.body.items;
    assert.ok(Array.isArray(list), r.raw);
    return list.find((i) => i.id === id)?.title ?? null;
  }
  const everybody = async (w: World, id: string) => ({ host: await reads(w.host, w.tripId, id), ben: await reads(w.ben, w.tripId, id), cy: await reads(w.cy, w.tripId, id), dee: await reads(w.dee, w.tripId, id) });
  const all = (title: string | null) => ({ host: title, ben: title, cy: title, dee: title });
  const change = (who: PressedUser, tripId: string, id: string, body: object) => app.call("PATCH", `/api/trips/${tripId}/plan/items/${id}`, who, body);
  /** Something wrong on purpose: refused, and nothing is left behind. */
  const refuses = async (text: string, why: RegExp) => { const was = await kernelText(); await assert.rejects(db.exec(text), why); await db.exec("ROLLBACK"); assert.equal(await kernelText(), was); };

  // ── A: without the proposal ────────────────────────────────────────────────

  it("A1 the fault: whoever accepted holds the plan, and the others who voted for it read \"Private plan\"", async () => {
    const w = await world();
    const id = await propose(w, { plan: DINNER });
    const board = await app.call("GET", `/api/trips/${w.tripId}/decisions`, w.dee);
    assert.equal(board.body.proposals.find((p: any) => p.id === id)?.payload.plan.title, DINNER.title, "Dee can read it while it is a proposal");
    await vote(w, id);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    const plan = await row(applied.plan_id);
    assert.deepEqual([plan.creator_id, plan.location_is_private, plan.privacy_scope], [w.cy.id, true, "crew"]);
    assert.deepEqual(await everybody(w, plan.id), { ...all(WITHHELD), cy: DINNER.title });
  });

  // ── F, first half: plans that were accepted before ─────────────────────────

  let old: { w: World; ids: Record<string, string> };
  it("F1 plans are accepted before the proposal is applied, and some are changed since", async () => {
    const w = await world();
    const ids: Record<string, string> = {};
    for (const [name, plan] of Object.entries({
      hidden: DINNER, renamed: DINNER, located: DINNER, moved: DINNER, "hidden again": DINNER, removed: DINNER, shown: DINNER, "shared with Dee": DINNER, settled: DINNER,
      "private on purpose": { ...DINNER, privacy_scope: "private" }, "place private on purpose": { ...DINNER, location_is_private: true }, "private in other words": { ...DINNER, locationIsPrivate: true },
    })) ids[name] = (await voted(w, plan)).id;
    for (const [name, body] of [["shown", { locationIsPrivate: false }], ["hidden again", { locationIsPrivate: false }], ["hidden again", { locationIsPrivate: true }]] as const) {
      const r = await change(w.cy, w.tripId, ids[name]!, body);
      assert.equal(r.status, 200, `${name}: ${r.raw}`);
    }
    // Written by a client that keeps no time of the change: the content alone has to tell it.
    for (const [name, set] of [["renamed", "title = 'Dinner with my sister'"], ["located", "location_name = 'my sister''s flat'"], ["moved", "starts_at = starts_at + interval '1 hour'"], ["settled", "status = 'confirmed'"]] as const) await db.exec(`UPDATE public.trip_plan_items SET ${set} WHERE id = '${ids[name]}'`);
    assert.equal((await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${ids["removed"]}`, w.cy)).status < 300, true);
    const shared = await app.call("POST", `/api/trips/${w.tripId}/anchors/${ids["shared with Dee"]}/shares`, w.cy, { memberId: w.dee.id });
    assert.equal(shared.status, 201, shared.raw);
    const solo = await replacement(w, {}, "plan_scope = 'solo'"); // Dee's, and Dee accepts what replaces it
    await vote(w, solo.id);
    ids["replaced Dee's own"] = (await done(w.dee, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: solo.id })).applied.plan_id;
    old = { w, ids };
  });

  // ── E: the files ───────────────────────────────────────────────────────────

  it("E1 applied twice is applied once, and the way back restores the function exactly", async () => {
    const rights = async () => (await one("SELECT proacl::text AS acl, proowner::text AS owner, prosecdef, proconfig::text AS config FROM pg_proc WHERE oid = 'public.trip_kernel_execute(jsonb)'::regprocedure"));
    const [was, may] = [await kernelText(), await rights()];
    await db.exec(UNDO);
    assert.equal(await kernelText(), was, "undone before it was applied: nothing");
    await db.exec(APPLY);
    const now = await kernelText();
    assert.notEqual(now, was);
    await db.exec(APPLY);
    assert.equal(await kernelText(), now);
    assert.deepEqual(await rights(), may);
    await db.exec(UNDO);
    assert.equal(await kernelText(), was);
    await db.exec(UNDO);
    assert.equal(await kernelText(), was);
  });

  it("E2 neither file changes a function whose add_plan branch it does not know, wherever it differs; another branch may differ", async () => {
    const was = await kernelText();
    const differently = async (from: string, to: string) => { const text = await kernelText(); assert.equal(text.split(from).length, 2, from); await db.exec(text.replace(from, () => to)); };
    for (const passage of ["VALUES (v_trip_id, v_actor, v_prop_payload->'plan'->>'title',", "DECLARE target uuid:=v_trip_id; actor uuid:=v_actor;", "ELSE actor END,privacy_scope=original.privacy_scope,"]) {
      await differently(passage, passage.replace(/[,;](?=[^,;]*$)/, (end) => ` /* later */${end}`));
      await refuses(APPLY, /PRECONDITION FAILED \(voted_plan_visible\)/);
      await refuses(UNDO, /ROLLBACK REFUSED \(voted_plan_visible\)/);
      await db.exec(was);
    }
    await differently("add_plan needs payload_json.plan.title", "add_plan needs a title");
    await db.exec(APPLY);
    await db.exec(UNDO);
    assert.equal(await kernelText(), was.replace("add_plan needs payload_json.plan.title", "add_plan needs a title"));
    await db.exec(was);
    await db.exec(APPLY); // for everything below
  });

  // ── B: with it ─────────────────────────────────────────────────────────────

  for (const kernelOn of [true, false]) it(`B1 everybody reads what they voted for, it is Ben's who proposed it, and he and the trip's owner can change it (kernel flag ${kernelOn ? "on" : "off"})`, async () => {
    await db.setFlag("trip_kernel_enabled", kernelOn);
    try {
      const w = await world();
      const plan = await voted(w);
      assert.deepEqual([plan.creator_id, plan.location_is_private, plan.privacy_scope, plan.visibility, plan.status], [w.ben.id, false, "crew", "members", "tentative"]);
      assert.deepEqual([Date.parse(plan.starts_at), Date.parse(plan.ends_at)], [t0, t0 + 2 * H]);
      assert.deepEqual(await everybody(w, plan.id), all(DINNER.title));
      for (const [who, title] of [[w.host, "Dinner at eight"], [w.ben, "Dinner at nine"]] as const) {
        const r = await change(who, w.tripId, plan.id, { title });
        assert.deepEqual([r.status, (await row(plan.id)).title], [200, title], r.raw);
      }
      for (const who of [w.cy, w.dee]) {
        const r = await change(who, w.tripId, plan.id, { title: "Mine" });
        assert.deepEqual([r.status, (await row(plan.id)).title], [403, "Dinner at nine"], r.raw);
      }
      assert.deepEqual(await everybody(w, plan.id), all("Dinner at nine"));
      const gone = await app.call("DELETE", `/api/trips/${w.tripId}/plan/items/${plan.id}`, w.host);
      assert.ok(gone.status < 300, gone.raw);
      assert.notEqual((await row(plan.id)).removed_at, null);
    } finally { await db.setFlag("trip_kernel_enabled", true); }
  });

  /** What search finds for this person, by the titles that begin with this word. */
  const finds = async (who: PressedUser, word: string) => {
    const r = await app.call("GET", `/api/discovery/search?type=plans&q=${word}`, who);
    assert.equal(r.status, 200, r.raw);
    return r.body.results.map((x: any) => x.title).sort();
  };

  it("B2 a stranger to a private trip cannot read or find it", async () => {
    const w = await world(), stranger = await db.seedUser("stranger");
    await voted(w, { ...DINNER, title: "Zanzibarplan" });
    const r = await app.call("GET", `/api/trips/${w.tripId}/plan`, stranger);
    assert.deepEqual([r.status >= 400, r.raw.includes("Zanzibarplan")], [true, false], r.raw);
    assert.deepEqual(await finds(stranger, "Zanzibarplan"), []);
  });

  it("B2 on a public trip that is shown in Discover, search treats it as a plan that somebody added: a stranger finds both until the trip's owner switches that off, and never a private one", async () => {
    const w = await world(), stranger = await db.seedUser("stranger");
    await db.exec(`UPDATE public.trips SET visibility = 'public', show_in_discovery = true, status = 'upcoming' WHERE id = '${w.tripId}'`);
    await voted(w, { ...DINNER, title: "Samarkandplan voted" });
    await voted(w, { ...DINNER, title: "Samarkandplan voted, private", privacy_scope: "private" });
    for (const [title, privacy_scope] of [["Samarkandplan added", "crew"], ["Samarkandplan added, private", "private"]]) await kernel(w.tripId, w.ben, "ADD_PLAN", { ...DINNER, title, privacy_scope, location_is_private: false, override_conflicts: true });
    const both = ["Samarkandplan added", "Samarkandplan voted"];
    assert.deepEqual(await finds(stranger, "Samarkandplan"), both);
    // The trip's owner decides whether strangers find them, with one switch in the trip's settings.
    const show = async (who: PressedUser, showInDiscovery: boolean) => {
      const { status } = await app.call("PATCH", `/api/trips/${w.tripId}`, who, { showInDiscovery });
      return [status, (await one(`SELECT show_in_discovery AS shown FROM public.trips WHERE id = '${w.tripId}'`)).shown];
    };
    assert.deepEqual([await show(w.host, false), await finds(stranger, "Samarkandplan")], [[200, false], []]);
    assert.deepEqual([await show(w.ben, true), await finds(stranger, "Samarkandplan")], [[403, false], []], "a member cannot");
    assert.deepEqual([await show(w.host, true), await finds(stranger, "Samarkandplan")], [[200, true], both]);
  });

  for (const [how, leave] of Object.entries({
    "has left the trip": (w: World) => db.exec(`UPDATE public.trip_members SET status = 'left' WHERE trip_id = '${w.tripId}' AND user_id = '${w.ben.id}'`),
    "is not a member any more": (w: World) => db.exec(`DELETE FROM public.trip_members WHERE trip_id = '${w.tripId}' AND user_id = '${w.ben.id}'`),
    "may only keep the record of the trip": (w: World) => db.exec(`UPDATE public.trip_members SET permissions = coalesce(permissions, '{}') || '{"access":"retained_record_only"}' WHERE trip_id = '${w.tripId}' AND user_id = '${w.ben.id}'`),
    "is not known (a deleted account)": (w: World) => db.exec(`UPDATE public.trip_proposals SET proposed_by = NULL WHERE trip_id = '${w.tripId}'`),
  })) it(`B3 when the person who proposed it ${how}, it belongs to whoever accepted, and the crew reads it`, async () => {
    const w = await world();
    const id = await propose(w, { plan: DINNER }, "anyone");
    await leave(w);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    assert.deepEqual([(await row(applied.plan_id)).creator_id, await reads(w.dee, w.tripId, applied.plan_id)], [w.cy.id, DINNER.title]);
  });

  // ── C: less, when the proposal asks for less ───────────────────────────────

  for (const [asks, plan, others] of [
    ["privacy_scope private", { privacy_scope: "private" }, null],
    ["privacy_scope selected_participants", { privacy_scope: "selected_participants" }, null],
    ["privacy_scope private with a place said to be open", { privacy_scope: "private", location_is_private: false }, null],
    ["a private place", { location_is_private: true }, WITHHELD],
    ["a private place, written as text", { location_is_private: "true" }, WITHHELD],
    ["a private place, written in a way nobody knows", { location_is_private: "yes" }, WITHHELD],
  ] as const) it(`C1 a proposal that asks for ${asks} keeps it, for Ben alone`, async () => {
    const w = await world();
    const stored = await voted(w, { ...DINNER, ...plan });
    assert.deepEqual([stored.creator_id, stored.location_is_private, stored.privacy_scope], [w.ben.id, true, (plan as any).privacy_scope ?? "crew"]);
    assert.deepEqual(await everybody(w, stored.id), { ...all(others), ben: DINNER.title });
  });

  for (const [where, plan, more] of [
    ["privacyScope", { privacyScope: "private" }, {}], ["locationIsPrivate", { locationIsPrivate: true }, {}],
    ["privacy_scope beside the plan", {}, { privacy_scope: "private" }], ["privacyScope beside the plan", {}, { privacyScope: "selected_participants" }],
    ["location_is_private beside the plan", {}, { location_is_private: true }], ["locationIsPrivate beside the plan", {}, { locationIsPrivate: true }],
  ] as const) it(`C1 a wish for privacy in another place or spelling (${where}) is not published`, async () => {
    const w = await world();
    const stored = await voted(w, { ...DINNER, ...plan }, more);
    assert.deepEqual([stored.creator_id, stored.location_is_private], [w.ben.id, true]);
    assert.deepEqual(await everybody(w, stored.id), { ...all(WITHHELD), ben: DINNER.title });
  });

  it("C2 the wider scopes, and a place said to be open, are readable; a scope nobody knows adds nothing", async () => {
    const w = await world();
    for (const plan of [{ privacy_scope: "trip" }, { privacy_scope: "friends_nearby" }, { privacy_scope: "public" }, { location_is_private: false }, { location_is_private: null }]) {
      const stored = await voted(w, { ...DINNER, ...plan });
      assert.deepEqual([stored.location_is_private, stored.visibility, await reads(w.dee, w.tripId, stored.id)], [false, stored.privacy_scope === "public" ? "public" : "members", DINNER.title], JSON.stringify(plan));
    }
    const id = await propose(w, { plan: { ...DINNER, title: "Nobody's", privacy_scope: "everyone" } });
    await vote(w, id);
    const r = await command(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    assert.deepEqual([r.status, r.body.reason], [400, "TRIP_PROPOSAL_PAYLOAD_INVALID"]);
    assert.equal((await one(`SELECT count(*)::int AS n FROM public.trip_plan_items WHERE trip_id = '${w.tripId}' AND title = 'Nobody''s'`)).n, 0);
  });

  it("C3 only the title, the state and the times are taken from the proposal: a place or a note in it is not published", async () => {
    const w = await world();
    const stored = await voted(w, { ...DINNER, location_name: "Ana's flat", notes: "door code 1234", lat: 35.6, lng: 139.7, description: "x", source_id: "y", creator_id: w.dee.id });
    assert.deepEqual([stored.location_name, stored.notes, stored.lat, stored.lng, stored.description, stored.source_id, stored.creator_id], [null, null, null, null, null, null, w.ben.id]);
  });

  // ── D: the replacement of a plan ───────────────────────────────────────────

  /** Dee's plan of this kind, and a proposal of Ben's to put another in its place, as POST /trips/:id/replan writes one. */
  async function replacement(w: World, over: Record<string, unknown> = {}, set = "", asks: Record<string, unknown> = {}): Promise<{ original: any; id: string }> {
    const { id } = await kernel(w.tripId, w.dee, "ADD_PLAN", { title: "Museum", starts_at: iso(t0), ends_at: iso(t0 + 2 * H), location_is_private: false, override_conflicts: true, ...over });
    if (set) await db.exec(`UPDATE public.trip_plan_items SET ${set} WHERE id = '${id}'`);
    const original = await row(id);
    const travelers = original.plan_scope === "solo" ? [w.dee.id] : [w.host, w.ben, w.cy, w.dee].map((p) => p.id).sort();
    return { original, id: await propose(w, { source: "replan", op: "add", replacement_for: id, travelers, plan: { ...DINNER, title: "Gallery", ...asks }, title: "Gallery" }) };
  }

  it("D1 it is read by whoever could read the plan it replaces, and is Ben's", async () => {
    const w = await world();
    const { original, id } = await replacement(w, { privacy_scope: "trip" });
    await vote(w, id);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    const stored = await row(applied.plan_id);
    assert.deepEqual([stored.creator_id, stored.location_is_private, stored.privacy_scope, stored.plan_scope], [w.ben.id, false, "trip", original.plan_scope]);
    assert.deepEqual(await everybody(w, stored.id), all("Gallery"));
  });

  it("D2 what replaces a plan that Dee does alone stays Dee's", async () => {
    const w = await world();
    const { id } = await replacement(w, {}, "plan_scope = 'solo'");
    await vote(w, id);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    const stored = await row(applied.plan_id);
    assert.deepEqual([stored.creator_id, stored.plan_scope, stored.location_is_private], [w.dee.id, "solo", false]);
  });

  for (const scope of ["private", "selected_participants"]) it(`D2 a replacement that asks for ${scope} keeps it: nobody else sees even its hour`, async () => {
    const w = await world();
    const { id } = await replacement(w, { privacy_scope: "public" }, "", { privacy_scope: scope });
    await vote(w, id);
    const { applied } = await done(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    const stored = await row(applied.plan_id);
    assert.deepEqual([stored.creator_id, stored.privacy_scope, stored.visibility, stored.location_is_private], [w.ben.id, scope, "members", true]);
    assert.deepEqual(await everybody(w, stored.id), { ...all(null), ben: "Gallery" });
  });

  for (const [what, set] of Object.entries({
    "a private place": "location_is_private = true", "a plan of Dee's own": "privacy_scope = 'private', visibility = 'members'", "a plan for chosen people": "privacy_scope = 'selected_participants', visibility = 'members'",
  })) it(`D3 when the plan to be replaced has become ${what}, nothing is added`, async () => {
    const w = await world();
    const { original, id } = await replacement(w);
    await vote(w, id);
    await db.exec(`UPDATE public.trip_plan_items SET ${set} WHERE id = '${original.id}'`);
    const r = await command(w.cy, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: id });
    assert.deepEqual([r.status, r.body.reason], [400, "TRIP_PROPOSAL_PAYLOAD_INVALID"], r.raw);
    assert.deepEqual(await one(`SELECT (SELECT count(*)::int FROM public.trip_plan_items WHERE trip_id = '${w.tripId}') AS plans, (SELECT status FROM public.trip_proposals WHERE id = '${id}') AS proposal`), { plans: 1, proposal: "pending" });
  });

  // ── F: the report ──────────────────────────────────────────────────────────

  it("F2 the report knows every plan that was accepted, says what became of it, and changes nothing", async () => {
    const { w, ids } = old;
    const after = (await voted(w)).id;
    const { id: replaces } = await replacement(w);
    await vote(w, replaces);
    const replaced = (await done(w.ben, w.tripId, "ACCEPT_PROPOSAL", { proposal_id: replaces })).applied.plan_id;
    const items = () => db.query(`SELECT * FROM public.trip_plan_items WHERE trip_id = '${w.tripId}' ORDER BY id`);
    const was = await items();
    const report = (await db.query<any>(REPORT)).filter((r) => r.trip_id === w.tripId);
    const said = (id: string) => { const [r, ...more] = report.filter((x) => x.plan_id === id); assert.equal(more.length, 0); return [r?.state, r?.replacement, r?.give_to]; };
    const ben = w.ben.id;
    assert.deepEqual(Object.fromEntries(Object.entries({ ...ids, after, replaced }).map(([name, id]) => [name, said(id)])), {
      hidden: ["hidden", false, ben], removed: ["gone", false, null], shown: ["readable", false, ben],
      ...Object.fromEntries(["renamed", "located", "moved", "settled", "hidden again", "shared with Dee"].map((name) => [name, ["hidden_since", false, ben]])),
      ...Object.fromEntries(["private on purpose", "place private on purpose", "private in other words"].map((name) => [name, ["as_proposed", false, ben]])),
      "replaced Dee's own": ["hidden", true, null], after: ["readable", false, null], replaced: ["readable", true, null],
    });
    assert.equal(report.length, 15, "and no other plan of the trip: Dee added the museums herself");
    assert.deepEqual(await items(), was);
    assert.equal(await reads(w.dee, w.tripId, ids["hidden"]!), WITHHELD, "applying the proposal corrects no earlier plan");
    await db.exec(`UPDATE public.trip_members SET status = 'left' WHERE trip_id = '${w.tripId}' AND user_id = '${ben}'`);
    assert.equal((await db.query<any>(REPORT)).find((r) => r.plan_id === ids["hidden"]).give_to, null, "not to somebody who has left");
  });
});
