/**
 * roamRestartWorld: a stop with a Buddy and a Roam outing, paid, released by both owners and replaced once, while the
 * API, PostgREST and PostgreSQL are stopped and started. Used by roamPairRestart.http.db.test.ts. Not a test file.
 *
 *   database   a clone, reached only over the routes once the day is set up. `restart` stops and starts the SERVER.
 *   gateway    the installed PostgREST (roamLocalGateway.ts).
 *   API        roamRestartProcess.ts in its own process; a new one after every restart.
 *   worker     one production round per process.
 *   processor  the local FakePaymentProvider, held HERE. It outlives every API process and remembers.
 *
 * Set up as facts, not through a route: the people, the trip and its fixed points, the measured fares, the Buddies'
 * live identity checks and the two source contracts. Everything afterwards is a command of its owner.
 */
import assert from "node:assert/strict";
import { fork, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createFakePaymentProvider } from "../../services/payments/FakePaymentProvider.ts";
import { LOCAL_DB_URL } from "./localDb.ts";
import { bookingOwnerWorld, type Session } from "./bookingOwnerWorld.ts";
import { pressedPostgresServer } from "./pressedPostgres.ts";
import { localGateway, stopped } from "./roamLocalGateway.ts";
import type { Start } from "./roamRestartProcess.ts";

type Json = Record<string, any>;
export type RestartWorld = Awaited<ReturnType<typeof roamRestartWorld>>;
const PROCESS = fileURLToPath(new URL("./roamRestartProcess.ts", import.meta.url));
const PEOPLE = ["organizer", "guest", "friend", "host", "stranger", "coordinator", "control", "admin", "author", "buddy", "secondBuddy", "payer"] as const;
export type Person = (typeof PEOPLE)[number];
export type Outing = { id: string; link: string };
/** The reservation covers service. The traveller sees the synthetic US tax at checkout. */
const PRICE = 4000;
export const CHARGE = PRICE + 400;
const FLAGS = ["roam_activity_enabled", "roam_assisted_offers_enabled", "roam_public_live_plans_enabled", "shared_moments_enabled", "external_places_enabled", "live_places_enabled",
  "place_days_enabled", "rent_buddy_enabled", "trip_operational_projections_enabled"];

/** Stop and start the disposable server itself: its service container in CI, its own binaries locally. */
async function restartServer(before: Session) {
  pressedPostgresServer(LOCAL_DB_URL);
  const cluster = process.env["PORTAVA_TEST_CLUSTER_ID"];
  assert.match(cluster ?? "", /^\d+$/, "Set PORTAVA_TEST_CLUSTER_ID: only a server named as disposable is restarted");
  assert.equal(await before.one("SELECT system_identifier::text FROM pg_control_system()"), cluster);
  const data = await before.one<string>("SHOW data_directory"), container = process.env["PORTAVA_FIXTURE_CONTAINER"], bin = process.env["PORTAVA_TEST_POSTGRES_BIN"];
  assert.ok(container || bin, "Set PORTAVA_TEST_POSTGRES_BIN to the server's own binaries");
  // The started server keeps the output it is given, so it is given none of ours.
  const done = container ? spawnSync("docker", ["restart", container], { stdio: "ignore", timeout: 120_000 })
    : spawnSync(join(bin!, "pg_ctl"), ["restart", "-D", data, "-m", "fast", "-w", "-t", "100", "-l", join(dirname(data), "server.log")], { stdio: "ignore", timeout: 120_000 });
  assert.equal(done.status, 0, "the database server did not restart");
}

export async function roamRestartWorld(label: string) {
  // Opt in only on a disposable server. Keep the release-schema run as the default.
  const combined = process.env["BOOKING_PAIR_CANDIDATE"] === "1";
  const w = await bookingOwnerWorld(combined ? "roam_notices" : label);
  if (combined) {
    try {
      const { candidate, manifest } = await import("../../../../../docs/qualification/booking-recovery/candidate/bundle.mjs");
      const pin = new URL("../../../../../docs/qualification/booking-recovery/candidate/manifest.csv", import.meta.url);
      assert.equal(manifest, readFileSync(pin, "utf8"));
      await w.script("INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',false) ON CONFLICT(flag) DO UPDATE SET enabled=false");
      for (const layer of candidate) await w.script(layer.forward);
      assert.equal(await w.root.one("SELECT to_regclass('public.trail_closed_pairs') IS NOT NULL AND to_regclass('public.rab_supplementary_charges') IS NOT NULL"), true);
      console.log("Paired restart rehearsal", label, candidate.map(layer => layer.name));
    } catch (error) {
      await w.close();
      throw error;
    }
  }
  let db = w.root;
  const who = Object.fromEntries(PEOPLE.map((p) => [p, randomUUID()])) as Record<Person, string>;
  const one = <T = any>(sql: string, args: unknown[] = []) => db.one<T>(sql, args), all = <T = Json>(sql: string, args: unknown[] = []) => db.all<T>(sql, args);
  const must = async <T = Json>(call: string, args: unknown[]) => {
    const v = await one<any>(`SELECT public.${call} v`, args.map((a) => (a !== null && typeof a === "object" && !Array.isArray(a) ? JSON.stringify(a) : a)));
    assert.ok(v !== null && v !== undefined && !v.error, `${call.split("(")[0]}: ${JSON.stringify(v)}`);
    return v as T;
  };

  // ── the processes ────────────────────────────────────────────────────────
  const gateway = await localGateway(w.url);
  const device = randomUUID(), secret = randomBytes(32).toString("hex");
  const token = Object.fromEntries(PEOPLE.map((p) => {
    const body = [{ alg: "HS256", typ: "JWT" }, { sub: who[p], role: "authenticated", exp: Math.floor(Date.now() / 1000) + 7200, ...(p === "organizer" ? { session_id: device } : {}) }]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    return [p, `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`];
  })) as Record<Person, string>;
  const tokens = Object.fromEntries(PEOPLE.map((p) => [token[p], who[p]]));

  const processor = createFakePaymentProvider();
  /** Every question a process asked the processor, with the process that asked. */
  const asked: Array<{ api: number; method: string; status: string }> = [];
  /** The process that asks this next dies after the processor has done it and before it hears so. */
  let loses: string | null = null, lost: Json | null = null;
  const children = new Set<ChildProcess>();
  type Child = { child: ChildProcess; next: (key: string) => Promise<any>; exited: Promise<void> };
  async function start(cfg: Omit<Start, "origin" | "service" | "tokens">): Promise<Child> {
    const child = fork(PROCESS, [], { execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, NODE_ENV: "test", NODE_TEST_CONTEXT: "child",
      PAYMENT_PROVIDER: "fake", TAX_PROVIDER: "fake", PAYMENTS_ENABLED_MARKETS: "US", IDENTITY_PROVIDER: "mock", EVENT_MENU_RANKING_MODE: "shadow" } });
    children.add(child);
    let stderr = "";
    child.stderr!.on("data", (d) => { stderr += String(d); });
    const said: Json[] = [], waits: Array<{ key: string; resolve: (v: any) => void; reject: (e: Error) => void }> = [];
    const exited = once(child, "exit").then(() => { children.delete(child); for (const x of waits) x.reject(new Error(`process ${child.pid} ended before "${x.key}"\n${stderr.slice(-3000)}`)); });
    const next = (key: string) => {
      const at = said.findIndex((m) => key in m);
      return at >= 0 ? Promise.resolve(said.splice(at, 1)[0]![key]) : new Promise<any>((resolve, reject) => { waits.push({ key, resolve, reject }); });
    };
    child.on("message", (m: Json) => {
      if (m.ask !== undefined) { void answer(child, m); return; }
      if (m.failed) { for (const x of waits.splice(0)) x.reject(new Error(m.failed)); return; }
      const at = waits.findIndex((x) => x.key in m);
      if (at >= 0) { const [x] = waits.splice(at, 1); x!.resolve(m[x!.key]); } else said.push(m);
    });
    await next("up");
    child.send({ ...cfg, origin: gateway.origin, service: gateway.service, tokens } satisfies Start);
    return { child, next, exited };
  }
  async function answer(child: ChildProcess, m: Json) {
    const record = { api: child.pid!, method: m.method as string, status: "error" };
    asked.push(record);
    try {
      const value = await (processor as any)[m.method](...m.args);
      record.status = value?.ok === true ? "ok" : value?.status ?? "ok";
      if (loses === m.method) { loses = null; lost = { api: child.pid, status: value.status, state: value.value?.state, captured: value.value?.amountCapturedMinor }; child.kill("SIGKILL"); return; }
      if (child.connected) child.send({ answer: m.ask, value: value ?? null });
    } catch (err) { if (child.connected) child.send({ answer: m.ask, error: String(err) }); }
  }
  let server!: Child, base = "";
  async function startApi() { server = await start({ mode: "api" }); base = await server.next("ready"); }
  await startApi();

  async function call(p: Person, method: string, path: string, body?: Json, headers: Record<string, string> = {}): Promise<{ status: number; data: any }> {
    const res = await fetch(`${base}/api${path}`, { method, headers: { Authorization: `Bearer ${token[p]}`, "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }
  /** A request that has to succeed. */
  async function ask(p: Person, method: string, path: string, body?: Json, headers?: Record<string, string>) {
    const r = await call(p, method, path, body, headers);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  }
  const post = (p: Person, path: string, body: Json, headers?: Record<string, string>) => ask(p, "POST", path, body, headers);
  const act = (p: Person, outing: string, body: Json, key: string = randomUUID()) => post(p, `/roam/outings/${outing}/actions`, { checkpoint: 1, key, ...body });
  /** The processor's own signed messages, posted to the webhook as it would. `drop` keeps them from arriving. */
  async function deliver(plan: Parameters<typeof processor.control.webhooks.deliver>[0] = {}, drop = false) {
    const out: Array<{ id: string; status: number; outcome: string }> = [];
    for (const d of processor.control.webhooks.deliver(plan)) out.push(await deliverOne(d, drop));
    return out;
  }
  async function deliverOne(d: ReturnType<typeof processor.control.webhooks.deliver>[number], drop = false) {
    const { id } = JSON.parse(d.rawBody) as { id: string };
    if (drop) return { id, status: 0, outcome: "dropped" };
    const res = await fetch(`${base}/api/payments/webhooks/${d.endpoint}`, { method: "POST", headers: { "Content-Type": "application/json", ...d.headers }, body: d.rawBody });
    return { id, status: res.status, outcome: ((await res.json()) as Json).outcome as string };
  }

  /** Every process that serves this app, and the server under it. The processor is this process. */
  const processes = async () => ({ api: server.child.pid!, gateway: gateway.pid(), database: await one<string>("SELECT extract(epoch FROM pg_postmaster_start_time())::text") });
  async function restart() {
    const was = await processes();
    await stopped(server.child, "SIGKILL");
    await gateway.stop();
    await restartServer(db);
    // A container answers a moment after its restart returns.
    const until = Date.now() + 60_000;
    for (;;) try { db = await w.session("owner", true); break; } catch (err) { if (Date.now() > until) throw err; await new Promise((r) => setTimeout(r, 250)); }
    await gateway.start();
    await startApi();
    const now = await processes();
    for (const part of ["api", "gateway", "database"] as const) assert.notEqual(now[part], was[part], `${part} is a new one`);
    return { was, now };
  }

  // ── the day ──────────────────────────────────────────────────────────────
  await all("INSERT INTO auth.users(id,email) SELECT unnest($1::uuid[]),unnest($2::text[])", [PEOPLE.map((p) => who[p]), PEOPLE.map((p) => `${p}.${who[p].slice(0, 8)}@example.invalid`)]);
  await all(`INSERT INTO public.profiles(id,handle,name,role) SELECT u,n||'_'||left(u::text,8),n,CASE WHEN n='admin' THEN 'admin' ELSE 'user' END FROM unnest($1::uuid[],$2::text[]) z(u,n)
    ON CONFLICT(id) DO UPDATE SET role=excluded.role`, [PEOPLE.map((p) => who[p]), PEOPLE.map((p) => p.toLowerCase())]);
  await all("INSERT INTO public.feature_flags(flag,enabled) SELECT unnest($1::text[]),true ON CONFLICT(flag) DO UPDATE SET enabled=true", [FLAGS]);
  const city = "Fixture City", id = () => randomUUID() as string;
  const place = { start: id(), museum: id(), garden: id() }, trip = id(), otherTrip = id(), trail = id(), plan = id(), stops = [id(), id(), id(), id()] as const;
  const layout = id(), context = id(), request = id(), item = id(), otherItem = id();
  // Appointments are booked in civil minutes, so the day starts on one.
  const t0 = Math.floor(Date.now() / 60_000) * 60, at = (s: number) => new Date(s * 1000).toISOString();
  await all(`INSERT INTO public.places(id,name,normalized_name,city,status,latitude,longitude) VALUES ($1,'Station plaza','station plaza',$4,'active',10,106),
    ($2,'Museum','museum',$4,'active',10.001,106.001),($3,'Garden','garden',$4,'active',10.002,106.002)`, [place.start, place.museum, place.garden, city]);
  await all(`INSERT INTO public.trips(id,owner_id,title,destination_city,start_date,end_date,timezone) SELECT x.id,x.owner,'Synthetic',$5,(now() AT TIME ZONE 'UTC')::date,(now() AT TIME ZONE 'UTC')::date+2,'UTC'
    FROM (VALUES ($1::uuid,$2::uuid),($3::uuid,$4::uuid)) x(id,owner)`, [trip, who.organizer, otherTrip, who.control, city]);
  // The trip's two fixed points. The hours between them are what a Buddy may be booked into.
  await all("INSERT INTO public.trip_commitments(trip_id,type,starts_at,place_id,flexibility,source_ref) VALUES ($1,'event',$2,$3,'fixed','anchor-start')", [trip, at(t0 + 60), place.start]);
  await all("INSERT INTO public.trip_commitments(trip_id,type,required_arrival_at,place_id,flexibility,source_ref) VALUES ($1,'event',$2,$3,'fixed','anchor-end')", [trip, at(t0 + 6 * 3600), place.start]);
  await all(`INSERT INTO public.trip_members(trip_id,user_id,status,role) VALUES ($1,$2,'accepted','owner'),($1,$3,'accepted','member'),($1,$4,'accepted','member'),($5,$6,'accepted','owner') ON CONFLICT DO NOTHING`,
    [trip, who.organizer, who.guest, who.friend, otherTrip, who.control]);
  await all("INSERT INTO public.trails(id,slug,title,created_by,review_state,lifecycle_status,destination) VALUES ($1,$2,'Synthetic trail',$3,'approved','active',$4)", [trail, `synthetic-${trail.slice(0, 8)}`, who.author, city]);
  await all("INSERT INTO public.route_plans(id,owner_user_id,trip_id,status,is_approximated) VALUES ($1,$2,$3,'draft',false)", [plan, who.organizer, trip]);
  for (const [i, [title, where, when]] of ([["Start", place.start, null], ["Museum", place.museum, t0 + 3600], ["Garden", place.garden, t0 + 3 * 3600], ["Return", place.start, null]] as const).entries())
    await all("INSERT INTO public.route_stops(id,route_plan_id,title,order_index,source_type,source_id,planned_arrival_time) VALUES ($1,$2,$3,$4,'place',$5,$6)", [stops[i], plan, title, i, where, when ? at(when) : null]);
  await all("INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,now()+interval '3 hours')", [trip, who.coordinator]);
  await all(`INSERT INTO public.rent_buddy_profiles(id,user_id,city,categories,hourly_rate_usd,status,admin_status,verified,verified_at,risk_hold,id_verified,policy_accepted,max_group_size,group_approved,new_buddy_max_hours)
    SELECT u,u,$2,ARRAY['walk'],$3::numeric/100,'active','active',true,now(),false,true,true,4,true,2 FROM unnest($1::uuid[]) u`, [[who.buddy, who.secondBuddy], city, PRICE]);
  const verified = [who.organizer, who.buddy, who.secondBuddy];
  await all(`INSERT INTO public.identity_verifications(user_id,provider,provider_verification_ref,status,is_over_18,selfie_match,document_country,verified_at,expires_at,provider_mode)
    SELECT u,'synthetic-idv','idv-'||u,'verified',true,true,'US',now()-interval '1 day',now()+interval '300 days','live' FROM unnest($1::uuid[]) u`, [verified]);
  await all(`UPDATE public.profiles SET verification_level='id_selfie_verified',verification_status='verified',verified=true,verified_at=now()-interval '1 day',id_verified_at=now()-interval '1 day',
    selfie_verified_at=now()-interval '1 day',dob_verified=true,date_of_birth='1990-01-01' WHERE id=ANY($1::uuid[])`, [verified]);
  await all("INSERT INTO public.rent_buddy_city_rollouts(city,status,country) VALUES ($1,'public_mvp','US')", [city]);
  await all(`INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES ('coordinator',$1,$2,$4,ARRAY['walk'],'synthetic-coordinator'),
    ('central_payer',$1,$3,$4,ARRAY['walk'],'synthetic-payer')`, [who.organizer, who.coordinator, who.payer, city]);

  // From here on the owners' own commands.
  for (const [target, minutes, cost] of [[place.museum, 60, PRICE], [place.garden, 30, 0]] as const) {
    const version = await one<string>("SELECT updated_at::text FROM public.places WHERE id=$1", [target]);
    await must("publish_discovery_menu_visit($1,'place',$2,$3,$4)", [who.admin, target, id(), { place: target, place_revision: version, object_revision: version, observed_s: Math.floor(Date.now() / 1000), until_s: t0 + 5 * 3600, revision: 1,
      receipt: `visit-${target.slice(0, 8)}`, duration_s: minutes * 60, available_from_s: t0, available_until_s: t0 + 6 * 3600, cost_minor: cost, capacity: 4, requirements: [], currency: "USD", party: 3, availability: "PASS", safety: "PASS" }]);
  }
  await must("publish_trail_layout($1,$2,$3)", [who.author, trail, { id: layout, trail_version: await one("SELECT updated_at::text FROM public.trails WHERE id=$1", [trail]), places: [place.museum, place.garden], replaces: null }]);
  await must("publish_event_menu('session',$1,$2,$3,$4)", [who.organizer, device, context, { surface: "trip_planning", trip, city, origin: place.start, starts_s: t0 + 600, ends_s: t0 + 6 * 3600, until_s: t0 + 5 * 3600,
    budget_minor: PRICE, currency: "USD", party: 3, menu_size: 4, interests: {}, requirements: [], hidden_ids: [], session: id(), replaces: null }]);
  const party = [who.organizer, who.guest, who.friend].sort();
  const s1 = Number(await one(`SELECT (public.trail_itinerary_binding($1,$2,$3,$4,$5::uuid[],$6::uuid[],floor(extract(epoch FROM statement_timestamp()))::bigint)->'stops'->0->>'start')::bigint`, [trip, context, plan, layout, party, [who.organizer]]));
  await all(`INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private,status) VALUES ($1,$2,$3,'Museum visit',$4,$5,$6,false,'confirmed'),
    ($7,$8,$9,'Museum, next day',$4,$10,$11,false,'confirmed')`, [item, trip, who.organizer, place.museum, at(s1), at(s1 + 3600), otherItem, otherTrip, who.control, at(s1 + 86_400), at(s1 + 90_000)]);
  await must("open_trail_itinerary($1,$2,$3,$4)", [who.organizer, device, trip, { id: request, context, layout, plan, attendees: party, payers: [who.organizer], replaces: null }]);
  const binding = await one<Json>("SELECT binding FROM public.trail_itinerary_requests WHERE id=$1", [request]);
  const s2 = Number(binding.stops[1].start), ready = Number(binding.ready), deadline = Number(binding.deadline);

  /** Measured fares for the three legs, all free. */
  async function fares(quote: string, replaces: string | null) {
    const t = Math.floor(Date.now() / 1000), route = [binding.origin_stop, binding.stops[0].stop, binding.stops[1].stop, binding.return_stop];
    const legs = ([[ready, s1 - 600], [s1 + 3600, s2 - 600], [s2 + 1800, deadline - 600]] as const).map(([from, until], i) => ({ from_stop: route[i], to_stop: route[i + 1], party: 3, currency: "USD", fare: 0, mode: "transit",
      provider: "synthetic-transit", receipt: `leg-${quote.slice(0, 8)}-${i}`, walking: 0, seconds: 600, access: {}, observed: t, until: t + 4 * 3600, depart_from: from, depart_until: until }));
    await must("publish_trail_fares($1,$2)", [plan, { id: quote, request, replaces, legs }]);
  }
  const allocations = [{ [who.organizer]: PRICE }, {}, {}, {}, {}];
  const group = ["organizer", "guest", "friend"] as const;
  /** One division of the day's cost: everyone shares their limits, everyone approves. */
  function version(quote: string) {
    const v = id();
    const revision = (p: Person) => one<number>("SELECT revision::int FROM public.trail_itinerary_contributions WHERE version=$1 AND person=$2", [v, who[p]]);
    const generation = () => one<number>("SELECT generation::int FROM public.trail_itinerary_versions WHERE id=$1", [v]);
    const respond = async (p: Person, body: Json) => post(p, `/trips/${trip}/plan/whole-trails/${request}/responses`, { version: v, expected: await revision(p), ...body });
    return { id: v, quote, generation,
      async share() {
        for (const p of group) await respond(p, { action: "share", facts: { ready_at: ready, deadline, budget_minor: PRICE, reserve_minor: 0, commitments: [], calendar_complete: true, recurrence_complete: true, origin_confirmed: true,
          endpoint_prep: 0, endpoint_access: {}, modes: ["transit"], requirements: [], goals: { museum: { target: 1, weight: 1 } }, walk_limit: 1000, use_group_route: true, stop_coverage: [{ museum: 1 }, {}] } });
      },
      async approve() {
        const g = await generation();
        await respond("organizer", { action: "approve_attendance", quote, generation: g });
        await respond("organizer", { action: "approve_payment", quote, generation: g, amount: PRICE, currency: "USD" });
        for (const p of ["guest", "friend"] as const) await respond(p, { action: "approve_attendance", quote, generation: g });
      } };
  }
  const firstQuote = id();
  await fares(firstQuote, null);
  const original = version(firstQuote);
  await must("trail_review_action($1,$2,$3,$4,'allocate',$5)", [who.organizer, device, trip, request, { id: original.id, quote: firstQuote, replaces: null, allocations }]);
  await original.share();
  await original.approve();
  /** A second quote and version of the same request, for the replacement. */
  async function reviseDay() {
    const quote = id();
    await fares(quote, firstQuote);
    const next = version(quote);
    await post("organizer", `/trips/${trip}/plan/whole-trails/${request}/allocations`, { id: next.id, replaces: null, quote, allocations });
    await next.share();
    await next.approve();
    return next;
  }

  // ── Roam ─────────────────────────────────────────────────────────────────
  /** The host's outing at the museum, and this party's review of it for its stop. */
  async function outing(people: readonly Person[], when: number, stop: string): Promise<Outing> {
    const o = { id: id(), link: id() }, source = id();
    await all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [source, who.host, place.museum]);
    await post("host", "/roam/publications", { id: o.id, postId: source, placeId: place.museum, publicMedia: true, activity: "walk", zone: "UTC", cohosts: [], capacity: 4, allowLate: true, waitlistEnabled: false, holdSeconds: 120,
      reconfirmSeconds: 120, meeting: "Museum entrance", startsAt: at(when), endsAt: at(when + 3600), requestUntil: at(when + 900), decisionUntil: at(when + 1800), meetUntil: at(when + 2400) });
    await post(people[0]!, `/roam/trip-links/${o.link}`, { action: "propose", stop, version: 0, outing: o.id, checkpoint: 1, people: people.map((p) => who[p]) });
    for (const p of people) await post(p, `/roam/trip-links/${o.link}`, { action: "consent", checkpoint: 1 });
    return o;
  }
  const admit = (o: Outing, booker: Person, size: number) => act("host", o.id, { action: "approve", requestId: o.link, bookerId: who[booker], party: size });
  const calendar = async (p: Person) => ((await ask(p, "GET", "/compass/roam-outings")).outings as Json[]).map((x) => x.id as string);
  // Somebody else's booking with the same host, a day later. Nothing here may touch it.
  const control = await outing(["control"], s1 + 86_400, otherItem);
  await post("control", `/roam/trip-links/${control.link}`, { action: "submit" });
  assert.equal((await admit(control, "control", 1)).outcome, "approved");

  // ── Buddy ────────────────────────────────────────────────────────────────
  let source = 0;
  const slot = { bookingDate: at(s1).slice(0, 10), startTime: at(s1).slice(11, 16), timeZone: "UTC", durationH: 1 };
  /** The Buddy's payout account. The processor's own review is played from here. */
  async function onboard(p: Person) {
    await post(p, "/rent-a-buddy/me/payouts/onboarding", { country: "US", settlementCurrency: "USD" });
    const ref = await one<string>("SELECT recipient_ref FROM public.rent_buddy_payment_recipients ORDER BY created_at DESC LIMIT 1");
    processor.control.setRecipientOnboarding(ref, "verified", []);
    await deliver();
    return ref;
  }
  /** A paid-in-app appointment for the three, accepted by the Buddy and reserved for the trip's coordinator. */
  async function appointment(p: Person) {
    const t = Math.floor(Date.now() / 1000), sourceVersion = ++source, operation = id(), effect = `confirm-${sourceVersion}`;
    await post("admin", "/rent-a-buddy/admin/provider-evidence", { buddyId: who[p], sourceVersion, issuedAt: t - 60, expiresAt: t + 6 * 3600,
      facts: { market: city, services: ["walk"], account_ok: true, verified: true, market_open: true, transport: { clearances: null, seats: {} } } });
    await post("admin", "/rent-a-buddy/admin/appointment-inventory", { viewerId: who.organizer, sourceVersion, issuedAt: t - 60, expiresAt: t + 6 * 3600,
      appointment: { market: city, service: "walk", place_id: place.museum, start: s1, end: s1 + 3600, party: 3, radius_m: 1000, currency: "USD" },
      candidates: [{ time_zone: "UTC", place_label: "Museum entrance", id: who[p], market: city, services: ["walk"], place_id: place.museum, market_open: true, account_ok: true, pair_ok: true, verified: true, covers_place: true,
        capacity: 3, distance_m: 0, availability_layers: [[[s1 - 3600, s1 + 7200]]], busy: [], quote_minor: PRICE, currency: "USD" }] });
    const offered = (await post("organizer", "/rent-a-buddy/appointment-options", { buddyId: who[p], market: city, service: "walk", meetingPlace: "Museum entrance", party: 3, totalMinor: PRICE, ...slot })).options?.[0];
    assert.ok(offered, "the appointment is offered");
    const booking = (await post("organizer", "/rent-a-buddy/bookings", { appointmentProtocol: 1, openKey: `open-${sourceVersion}`, buddyId: who[p], termsDigest: offered.termsDigest, sourceVersion: offered.sourceVersion, placeId: place.museum, ...slot,
      groupSize: 3, city, category: "walk", meetupLocation: "Museum entrance", reviewedTotalMinor: PRICE, paymentMode: "full_in_app", tripId: trip })).booking.id as string;
    const terms = async () => (await all<{ q: number; g: number }>("SELECT rab_quote_version q,rab_generation g FROM public.rent_buddy_bookings WHERE id=$1", [booking]))[0]!;
    const agreed = await terms();
    await post(p, `/rent-a-buddy/bookings/${booking}/appointment-actions`, { action: "accept", actionKey: id(), buddyId: who[p], quoteVersion: agreed.q, generation: agreed.g });
    const { review } = await post("coordinator", `/rent-a-buddy/coordination/${booking}`, { action: "review" });
    const reservation = { operation, effect, review, reservation: `reservation-${sourceVersion}`, approval: `approval-${sourceVersion}`, amountMinor: PRICE, currency: "USD", validUntil: at(t + 2 * 3600) };
    await post("payer", `/rent-a-buddy/coordination/${booking}/payer-reservation`, { ...reservation, coordinator: who.coordinator, payer: who.organizer, collectionOwner: "rab_booking_payments" });
    await post("coordinator", `/rent-a-buddy/coordination/${booking}`, { action: "reserve", ...reservation });
    return { booking, operation, review: review as string, person: p, terms };
  }
  type Appointment = Awaited<ReturnType<typeof appointment>>;
  const pay = async (a: Appointment) => {
    const path = `/rent-a-buddy/bookings/${a.booking}/payment`, key = `pay-${a.booking}`;
    await post("organizer", `${path}/checkout`, { expectedTotalMinor: CHARGE, tipMinor: 0 }, { "Idempotency-Key": key });
    return post("organizer", `${path}/confirm`, { paymentMethodRef: "pm_fake_visa" }, { "Idempotency-Key": `${key}-confirm` });
  };

  // ── the pair ─────────────────────────────────────────────────────────────
  type Pair = { id: string; outing: Outing; appointment: Appointment };
  async function register(o: Outing, a: Appointment, v: { id: string; generation: () => Promise<number> }, previous: Pair | null): Promise<Pair> {
    const pair = id();
    const { scope } = await post("organizer", `/roam/coordination/${o.link}`, { action: "proposal" });
    const r = await post("organizer", `/trips/roam/${o.link}/dispatch`, { scope, checkpoint: 1, mixed: { id: pair, trip, request, version: v.id, generation: await v.generation(), stop: binding.stops[0].stop,
      rab: a.operation, rabReview: a.review, previous: previous?.id ?? null } });
    assert.deepEqual([r.id, r.registered], [pair, true]);
    return { id: pair, outing: o, appointment: a };
  }
  /** One production round in a process of its own. Its waits between rounds are not under test. */
  async function round(hold?: string) {
    await all("UPDATE public.trail_mixed_recoveries SET due=clock_timestamp()");
    await all("UPDATE public.roam_core_jobs SET due=clock_timestamp()");
    const c = await start({ mode: "worker", base: `${base}/api`, token: token.coordinator, principal: who.coordinator, hold });
    if (!hold) { const r = await c.next("result"); await c.exited; return r as { mixed: string; core: string[] }; }
    assert.equal(await c.next("held"), hold);
    await stopped(c.child, "SIGKILL");
    return { mixed: "killed", core: [] };
  }

  return { who, trip, request, control, s1, item, processor, asked, one, all, call, ask, post, act, deliver, deliverOne, restart, processes, original, reviseDay, outing: () => outing(group, s1, item), admit, calendar,
    onboard, appointment, pay, register, round,
    /** The next process to ask the processor for this dies unanswered. What it was told is kept. */
    loseReply(method: string) { loses = method; lost = null; return async () => { await server.exited; return lost; }; },
    ownProcessor: async () => ((await (await fetch(`${base}/own-processor`)).json()) as { events: number }).events,
    async close() {
      for (const c of [...children]) await stopped(c, "SIGKILL");
      await gateway.stop();
      await w.close();
    } };
}
