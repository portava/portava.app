/**
 * bookingOwnerRoamWorld — one reviewed Trips stop linked to one Roam outing,
 * delegated to a Core coordinator, and the workers that dispatch it.
 * Used by bookingOwnerRoam.db.test.ts. Not a test file.
 *
 * This is the STANDALONE Roam owner: a Core job with no row in
 * trail_mixed_recoveries. The paired Buddy and Roam replacement and the P5
 * release cases have their own suites and are not repeated here.
 *
 * A worker that lives runs in this process. A worker that dies is a separate
 * operating-system process ended with SIGKILL.
 */
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { runRoamCoordinator } from "../../server/trips/roamCoordinator.ts";
import { roamTripsOwner } from "../../services/roam/TripsCoordination.ts";
import type { World } from "./bookingOwnerWorld.ts";
import { migration, rollback } from "./proposalFixtures.ts";

type Json = Record<string, any>;
type Store = Parameters<typeof runRoamCoordinator>[0];
export type RoamWorld = Awaited<ReturnType<typeof roamWorld>>;
export type Stop = Awaited<ReturnType<RoamWorld["stop"]>>;
/** What a worker needs to know of a stop. Named apart from Stop, whose type is inferred from this module's own return. */
type Dispatch = { principal: string; link: string };

/**
 * A stopping point inside a host's approval, in the test database only: reached
 * once the approval's receipt is written, which is its last write.
 */
export const AFTER_APPROVAL_WRITTEN = "SELECT pg_advisory_xact_lock(4999,169)";

/** Thirty seconds pass: the lease of whoever claimed this job is due. */
const LEASE_DUE = "UPDATE public.roam_core_jobs SET due=clock_timestamp()-interval '1 second' WHERE operation=$1 AND state='queued'";

export async function roamWorld(w: World) {
  const service = await w.session("service_role", true);
  await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_activity_enabled',true),('roam_public_live_plans_enabled',true),
    ('shared_moments_enabled',true),('external_places_enabled',true),('live_places_enabled',true),('place_days_enabled',true)
    ON CONFLICT(flag) DO UPDATE SET enabled=true`);

  // The admission owner has no late lock to stop at. This trigger exists only in the throwaway copy:
  // every approval passes it freely unless a test holds the key.
  await w.script(`
    CREATE FUNCTION public.test_after_approval_written() RETURNS trigger LANGUAGE plpgsql AS $seam$
    BEGIN PERFORM pg_advisory_xact_lock_shared(4999,169); RETURN NEW; END $seam$;
    CREATE TRIGGER test_after_approval_written AFTER INSERT ON public.roam_admission_receipts
      FOR EACH ROW WHEN (NEW.command->>'action'='approve') EXECUTE FUNCTION public.test_after_approval_written();`);

  /** The owner the worker reaches over HTTP: the one call routes/roamOutings.ts makes, as the authenticated principal. */
  const pids = new Map<string, number[]>();
  const endpoint = await w.ownerEndpoint(async (path, body, bearer) => {
    const link = path.replace("/roam/coordination/", "");
    const { action, ...args } = body;
    const s = await w.session();
    pids.set(`${action}:${link}`, [...(pids.get(`${action}:${link}`) ?? []), s.pid]);
    try { return await s.rpc("roam_coordinate", { actor: bearer, link_key: link, op: action, args }); }
    finally { await s.end(); }
  });

  async function person(label: string) {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all(`INSERT INTO public.profiles(id,handle,name,is_private) VALUES ($1,$2,$3,false)
      ON CONFLICT(id) DO UPDATE SET is_private=false`, [id, `${label}_${id.slice(0, 8)}`, label]);
    return id;
  }

  /** A stop with a whole-party approval, a coordinator grant and (unless told otherwise) a queued Core job. */
  async function stop(opts: { grantSeconds?: number; extra?: number; capacity?: number; enqueue?: boolean; on?: { trip: string; booker: string; guest: string; principal: string; from: number } } = {}) {
    // `on`: a trip that is there with both people on it, its coordinator, and the minutes from now until the outing starts.
    const { on } = opts, from = on?.from ?? 60;
    const host = await person("host"), booker = on?.booker ?? await person("booker"), guest = on?.guest ?? await person("guest");
    const principal = on?.principal ?? await person("coordinator"), outsider = await person("outsider");
    const others = [] as string[];
    for (let i = 0; i < (opts.extra ?? 0); i++) others.push(await person("extra"));
    const place = randomUUID(), post = randomUUID(), trip = on?.trip ?? randomUUID(), item = randomUUID(), outing = randomUUID(), link = randomUUID();
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const terms = { meeting: "Gate", activity: "Walk", zone: "UTC", capacity: opts.capacity ?? 4, cohosts: [], holdSeconds: 60, reconfirmSeconds: 60,
      waitlistEnabled: true, allowLate: false, startsAt: at(from), endsAt: at(from + 60), requestUntil: at(25), decisionUntil: at(45), meetUntil: at(from + 5) };
    await w.root.all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Park','park','Lisbon','active')", [place]);
    await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [post, host, place]);
    assert.equal((await service.one<Json>("SELECT public.roam_publish_plan($1,$2,$3,$4,$5) v", [host, outing, post, place, JSON.stringify(terms)])).outcome, "published");
    if (!on) await w.root.all("INSERT INTO public.trips(id,owner_id,title,destination_city) VALUES ($1,$2,'Walk','Lisbon')", [trip, booker]);
    for (const member of on ? others : [guest, ...others]) await w.root.all("INSERT INTO public.trip_members(trip_id,user_id,status) VALUES ($1,$2,'accepted')", [trip, member]);
    await w.root.all(`INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      VALUES ($1,$2,$3,'Park',$4,$5,$6,false)`, [item, trip, booker, place, at(from - 30), at(from + 90)]);
    await w.root.all("INSERT INTO public.roam_trip_coordinators(trip,principal,expires_at) VALUES ($1,$2,clock_timestamp()+make_interval(secs=>$3)) ON CONFLICT(trip) DO NOTHING",
      [trip, principal, opts.grantSeconds ?? 1200]);

    const people = [booker, guest];
    const action = (actor: string, op: string, body: Json = {}, key = link) =>
      service.one<Json>("SELECT public.roam_trip_action($1,$2,$3,$4) v", [actor, key, op, JSON.stringify(body)]);
    const proposal = (party = people, key = link) => ({ stop: item, version: 0, outing, checkpoint: 1, people: party });
    assert.equal((await action(booker, "propose", proposal())).id, link);
    for (const p of people) assert.equal((await action(p, "consent", { checkpoint: 1 })).myConsent, true);

    /** The booker reviews the current scope and hands it to the coordinator. */
    async function enqueue(key: string = link) {
      const scope = await service.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [booker, key]);
      if (scope.error) return scope;
      return service.one<Json>("SELECT public.roam_core_enqueue($1,$2,$3) v", [booker, key, JSON.stringify({ checkpoint: scope.checkpoint, scope: scope.scope })]);
    }
    const job = opts.enqueue === false ? null : await enqueue();
    if (job) assert.equal(job.state, "queued");
    const operation = job?.operation as string;

    const host_ = (op: string, body: Json = {}, key = randomUUID()) =>
      service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [outing, host, key, JSON.stringify({ action: op, checkpoint: 1, ...body })]);

    /** Everything durable about this link, in one row: what a restarted worker would find. */
    async function durable(key: string = link) {
      const row = (await w.root.all<Json>(`SELECT
        (SELECT jsonb_agg(jsonb_build_object('operation',j.operation,'review',j.review,'state',j.state,'leased',j.lease IS NOT NULL,'receipt',j.receipt) ORDER BY j.operation) FROM public.roam_core_jobs j WHERE j.link=l.id) jobs,
        (SELECT jsonb_agg(jsonb_build_object('operation',z.operation,'state',z.state,'receipt',z.receipt) ORDER BY z.operation) FROM public.roam_coord_operations z WHERE z.link=l.id) native,
        (SELECT count(*)::int FROM public.roam_delegations d WHERE d.link=l.id) delegations,
        l.receipt link_receipt, l.consented, l.people,
        (SELECT jsonb_agg(jsonb_build_object('key',r.action_key,'action',r.command->>'action','outcome',r.outcome,'at',r.recorded_at) ORDER BY r.recorded_at,r.action_key)
           FROM public.roam_admission_receipts r WHERE r.outing_id=l.outing_id AND r.actor_id=l.booker) requests,
        (SELECT jsonb_agg(jsonb_build_object('request',p.request_id,'state',p.state,'party',p.party) ORDER BY p.booker_id) FROM public.roam_parties p WHERE p.outing_id=l.outing_id AND p.request_id=l.id) parties,
        public.roam_seats_used(l.outing_id,clock_timestamp())::int seats
        FROM public.roam_trip_links l WHERE l.id=$1`, [key]))[0]!;
      const calendars: Record<string, number> = {};
      for (const [who, id] of Object.entries({ booker, guest, outsider, principal }))
        calendars[who] = ((await service.one<Json>("SELECT public.roam_compass_outings($1) v", [id])).outings as Json[]).filter((o) => o.id === key).length;
      return { jobs: (row.jobs ?? []) as Json[], native: (row.native ?? []) as Json[], delegations: row.delegations as number, linkReceipt: row.link_receipt as Json | null,
        consented: row.consented as string[], requests: (row.requests ?? []) as Json[], parties: (row.parties ?? []) as Json[], seats: row.seats as number, calendars };
    }
    /** The one request this link may ever have made, or null. Fails on a second. */
    async function request(key: string = link) {
      const d = await durable(key);
      const made = d.requests.filter((r) => r.action === "request" && r.key === key);
      assert.ok(made.length <= 1, "one admission request per link");
      assert.ok(d.parties.length <= 1, "one party per link");
      return made[0] ?? null;
    }

    /** Another host's outing at the same place and hours, and a person's own request to join it. */
    async function rival() {
      const other = await person("host"), id = randomUUID(), about = randomUUID();
      await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [about, other, place]);
      assert.equal((await service.one<Json>("SELECT public.roam_publish_plan($1,$2,$3,$4,$5) v", [other, id, about, place, JSON.stringify(terms)])).outcome, "published");
      return { outing: id, request: (actor: string) => service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v",
        [id, actor, randomUUID(), JSON.stringify({ action: "request", checkpoint: 1, party: 1 })]) };
    }
    /** A member's or the host's own command on this outing, under a new key. */
    const command = (actor: string, body: Json) =>
      service.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [outing, actor, randomUUID(), JSON.stringify(body)]);

    return { host, booker, guest, principal, outsider, others, place, trip, item, outing, link, operation, people, proposal, action, enqueue, hostAction: host_, durable, request, rival, command,
      leaseDue: (op = operation) => w.root.all(LEASE_DUE, [op]),
      approve: (key = randomUUID(), requestId = link, party = people.length) => host_("approve", { bookerId: booker, requestId, party }, key) };
  }

  /**
   * A coordinator inside this process: the production loop body, its own
   * database session for Core, and the production transport to the owner.
   * Used where the worker lives. A worker that dies is `killed`, below.
   */
  async function worker(s: { principal: string }, opts: { claimOpen?: { reached: () => void; until: Promise<void> } } = {}) {
    const core = await w.session();
    const calls: Array<{ fn: string; args: Record<string, any>; data: any }> = [];
    const store = { rpc: async (fn: string, args: Record<string, unknown>) => {
      // With `claimOpen` the claim's transaction stays open until the test lets it commit.
      const open = fn === "roam_core_claim" ? opts.claimOpen : undefined;
      if (open) await core.all("BEGIN");
      const data = await core.rpc(fn, args);
      if (open) { open.reached(); await open.until; await core.all("COMMIT"); }
      calls.push({ fn, args, data });
      return { data, error: null };
    } };
    const owner = roamTripsOwner(endpoint.base, async () => s.principal);
    return { calls, core, run: () => runRoamCoordinator(store as unknown as Store, s.principal, owner) };
  }

  type Call = { fn: string; args: Record<string, any>; data: any };
  /** The same worker as a separate operating-system process (bookingOwnerRoamWorkerProcess.ts). */
  function workerProcess(s: Dispatch, stop = "") {
    const child = fork(fileURLToPath(new URL("./bookingOwnerRoamWorkerProcess.ts", import.meta.url)), [], { execArgv: ["--import", "tsx/esm"],
      env: { ...process.env, BOOKING_OWNER_DB: w.url, BOOKING_OWNER_BASE: endpoint.base, BOOKING_OWNER_PRINCIPAL: s.principal, BOOKING_OWNER_STOP: stop } });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => child.on("exit", (code, signal) => done({ code, signal })));
    const told = new Promise<{ stopped?: string; result?: string; error?: string; calls: Call[] }>((done, fail) => {
      child.once("message", (m) => done(m as any));
      void exited.then((e) => fail(new Error(`the worker process ended without reporting: ${JSON.stringify(e)}`)));
    });
    told.catch(() => {});
    return { told, exited,
      /** SIGKILL: no handler runs, no reply is read, its database session is cut where it stands. */
      async kill() { child.kill("SIGKILL"); assert.deepEqual(await exited, { code: null, signal: "SIGKILL" }); } };
  }
  /** A worker process killed at a Core call: `before` it was sent, or `after` it committed and before the next line ran. */
  async function killedAt(s: Dispatch, fn: string, when: "before" | "after") {
    const p = workerProcess(s, `${fn}:${when}`);
    const at = await p.told;
    assert.equal(at.stopped, `${when} ${fn}`, JSON.stringify(at));
    await p.kill();
    return at.calls;
  }
  /**
   * A worker process killed while its call to the owner is in flight. The
   * owner has the request and has not started it; it then runs to its commit
   * and answers a socket nobody holds.
   */
  async function killedDuring(s: Dispatch, action: "reserve" | "execute") {
    let open!: () => void;
    const held = ownerFault(s.link, action, { hold: new Promise<void>((r) => { open = r; }) });
    const before = ownerCalls(s.link, action).length;
    const p = workerProcess(s);
    await held.arrived();
    await p.kill();
    open();
    for (let n = 0; ownerCalls(s.link, action).length === before; n++) { assert.ok(n < 400, `the owner never finished ${action}`); await new Promise((r) => setTimeout(r, 25)); }
    return ownerCalls(s.link, action).at(-1)!;
  }

  /**
   * Stop the owner's reply to the next `action` on this link: undelivered, lost
   * after commit, or held at a gate. `arrived` resolves once the worker's call is at that point.
   */
  function ownerFault(link: string, action: string, fault: { drop?: "before" | "after"; hold?: Promise<void> }, times = 1) {
    let left = times, seen = 0;
    const waiting: Array<() => void> = [];
    const earlier = endpoint.state.fault;
    endpoint.state.fault = (path, body) => {
      if (left > 0 && path.endsWith(link) && body.action === action) { left--; seen++; waiting.splice(0).forEach((f) => f()); return fault; }
      return earlier(path, body);
    };
    return { async arrived(n = 1) { while (seen < n) await new Promise<void>((r) => waiting.push(r)); } };
  }
  const ownerCalls = (link: string, action?: string) => endpoint.state.calls.filter((c) => c.path.endsWith(link) && (!action || c.body.action === action));
  /** The sessions the owner has opened for this action so far (to wait on, or to kill). */
  const ownerPids = async (link: string, action: string, n = 1) => {
    for (let tries = 0; tries < 400; tries++) { const got = pids.get(`${action}:${link}`) ?? []; if (got.length >= n) return got; await new Promise((r) => setTimeout(r, 25)); }
    return assert.fail(`the owner never received ${n} ${action}`);
  };

  return { service, endpoint, person, stop, worker, workerProcess, killedAt, killedDuring, ownerFault, ownerCalls, ownerPids };
}

/** Run `run` on this database as it was before 4434, with Roam on, and install 4434 again after it. */
export async function before4434(w: World, run: () => Promise<void>) {
  const paused = async (sql: string) => {
    // The 30 seconds that a worker may hold a job have passed.
    await w.root.all("UPDATE public.roam_core_jobs SET due=clock_timestamp() WHERE lease IS NOT NULL AND due>clock_timestamp()");
    await w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag='shared_moments_enabled'");
    try { await w.root.all(sql); } finally { await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='shared_moments_enabled'"); }
  };
  await paused(rollback(4434));
  try { await run(); } finally { await w.sweep(); await paused(migration(4434)); }
}
