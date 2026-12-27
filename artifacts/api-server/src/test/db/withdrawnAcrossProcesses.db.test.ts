/**
 * withdrawnAcrossProcesses: what is withdrawn through one API process, read through another one with the same database.
 *
 * Each API process remembers lists for a while, and nothing tells it what another one did. The promise: whatever was
 * withdrawn is not given out any more within five seconds, whichever process answers. The cases warm the memory of both,
 * withdraw through one (a moderator holds a place, an author closes the account, somebody blocks somebody) and ask the
 * other for the Compass list, Compass Home, what the app loads ahead, the profile, and the lists of Discovery with the
 * small question about the cards on a screen.
 *
 * Real: two operating-system processes, the mounted routes, supabase-js, PostgREST, the installed tables and functions.
 * Synthetic: who a token belongs to, and the clock of each process. It stands still, so a memory cannot end by itself
 * between two reads; it is moved one second at a time, and only to measure how long something is still served.
 *
 * It works on the database it is given and takes its own rows out again.
 */
import { after, before, describe, it, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { HAVE_DB, LOCAL_DB_URL } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { localGateway, stopped, type Gateway } from "./roamLocalGateway.ts";

/** Withdrawn means gone within this time. */
const PROMISED_S = 5;
/** Longer than any list is remembered that these routes keep. Only a failure waits for it. */
const LOOKED_FOR_S = 330;
const TOWN = "Withdrawhaven";
const POINT = { lat: -31.246813, lng: -98.135792 };
const FLAGS = { COMPASS_ENABLED: true, COMPASS_FEED_ENABLED: true, COMPASS_FALLBACK_MODE_ENABLED: false };

async function apiProcess(origin: string, service: string) {
  const child: ChildProcess = fork(fileURLToPath(new URL("./withdrawnApiProcess.ts", import.meta.url)), [], {
    execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], NODE_ENV: "test", LOG_LEVEL: "silent" },
  });
  child.send({ origin, service });
  const said = async () => {
    const ended = new AbortController();
    try {
      return (await Promise.race([once(child, "message", { signal: ended.signal }), once(child, "exit", { signal: ended.signal }).then(() => assert.fail("the API process ended"))]))[0] as { port?: number };
    } finally { ended.abort(); }
  };
  const { port } = await said();
  return {
    pid: child.pid!,
    async later(ms: number) { const heard = said(); child.send({ advanceMs: ms }); await heard; },
    async ask(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, body: await res.json().catch(() => null) as any };
    },
    stop: () => stopped(child, "SIGKILL"),
  };
}
type Api = Awaited<ReturnType<typeof apiProcess>>;

describe("what was withdrawn through one API process is not served by the other", { skip: !HAVE_DB }, () => {
  let w: World, gateway: Gateway, one: Api, two: Api, moderator: string;
  let flagsBefore: Array<{ flag: string; enabled: boolean }>;
  const people: string[] = [], places: string[] = [];
  const all = (sql: string, args: unknown[] = []) => w.root.all(sql, args);

  before(async () => {
    w = await bookingOwnerWorld("withdrawn", new URL(LOCAL_DB_URL).pathname.slice(1));
    flagsBefore = await w.root.all("SELECT flag, enabled FROM public.feature_flags WHERE flag=ANY($1)", [Object.keys(FLAGS)]);
    for (const [flag, on] of Object.entries(FLAGS)) await all("INSERT INTO public.feature_flags(flag,enabled) VALUES ($1,$2) ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled", [flag, on]);
    moderator = await person("Mod");
    await all("UPDATE public.profiles SET role='admin' WHERE id=$1", [moderator]);
    gateway = await localGateway(w.url);
    [one, two] = await Promise.all([apiProcess(gateway.origin, gateway.service), apiProcess(gateway.origin, gateway.service)]);
    assert.notEqual(one.pid, two.pid);
  });
  after(async () => {
    await one?.stop(); await two?.stop(); await gateway?.stop();
    if (!w) return;
    try {
      // The record of a moderator's act stays for good otherwise. These people and places were never real.
      await all("SET session_replication_role=replica");
      await all("DELETE FROM public.place_governance_actions WHERE place_id=ANY($1)", [places]);
      await all("DELETE FROM public.moderation_reports WHERE subject_id=ANY($1)", [places]);
      await all("SET session_replication_role=origin");
      await all("DELETE FROM public.posts WHERE author_id=ANY($1)", [people]);
      await all("DELETE FROM public.events WHERE host_id=ANY($1)", [people]);
      await all("DELETE FROM public.discovery_places WHERE submitted_by=ANY($1)", [people]);
      await all("DELETE FROM public.external_place_references WHERE place_id=ANY($1)", [places]);
      await all("DELETE FROM public.places WHERE id=ANY($1)", [places]);
      await all("DELETE FROM auth.users WHERE id=ANY($1)", [people]);
      if (flagsBefore) {
        await all("DELETE FROM public.feature_flags WHERE flag=ANY($1) AND flag<>ALL($2)", [Object.keys(FLAGS), flagsBefore.map((row) => row.flag)]);
        for (const { flag, enabled } of flagsBefore) await all("UPDATE public.feature_flags SET enabled=$2 WHERE flag=$1", [flag, enabled]);
      }
    } finally { await w.close(); }
  });

  async function person(name: string) {
    const id = randomUUID();
    people.push(id);
    await all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await all("INSERT INTO public.profiles(id,handle,name,date_of_birth) VALUES ($1,$2,$3,'1990-01-01') ON CONFLICT(id) DO UPDATE SET date_of_birth=excluded.date_of_birth", [id, `w_${id.slice(0, 8)}`, name]);
    return id;
  }

  /** A traveler in a town of their own, and somebody who published a place, an event and a post about it there. */
  async function townOf() {
    const town = `${TOWN} ${randomUUID().slice(0, 8)}`, viewer = await person("Ana"), author = await person("Ben");
    const place = randomUUID(), directory = randomUUID(), event = randomUUID(), post = randomUUID(), osm = `node/${Date.now()}${places.length}`;
    places.push(directory);
    await all("INSERT INTO public.user_location_state(user_id,city,country,source,manual_city,manual_country) VALUES ($1,$2,'Nowhere','manual_city',$2,'Nowhere') ON CONFLICT(user_id) DO UPDATE SET city=excluded.city,source=excluded.source,manual_city=excluded.manual_city", [viewer, town]);
    // The same spot in the shared directory, by its number on the map: that row is the one a moderator holds.
    await all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Quiet Yard','quiet yard',$2,'active')", [directory, town]);
    await all("INSERT INTO public.external_place_references(place_id,provider,provider_place_id) VALUES ($1,'osm',$2)", [directory, osm]);
    await all("INSERT INTO public.discovery_places(id,city,name,place_type,category,submitted_by,status,lat,lng,osm_id) VALUES ($1,$2,'Quiet Yard','hidden_gem','food',$3,'active',$4,$5,$6)", [place, town, author, POINT.lat, POINT.lng, osm]);
    await all("INSERT INTO public.events(id,host_id,title,category,state,visibility,starts_at,ends_at,city,location_lat,location_lng) VALUES ($1,$2,'Yard Supper','food','open','public',now()+interval '2 hours',now()+interval '4 hours',$3,$4,$5)", [event, author, town, POINT.lat, POINT.lng]);
    await all("INSERT INTO public.posts(id,author_id,content,visibility,status,post_status,location_city) VALUES ($1,$2,'supper in the yard','public','active','published',$3)", [post, author, town]);
    await all("INSERT INTO public.post_event_links(post_id,event_id) VALUES ($1,$2)", [post, event]);
    return { town, viewer, author, place, directory, event, post };
  }
  type Town = Awaited<ReturnType<typeof townOf>>;

  /** Each read of the viewer, and whether its answer still names one of these. A read that fails is no answer. */
  const reads = (t: Town, wanted: string[]) => {
    const names = (path: string, of = (body: any) => body) => async (api: Api) => {
      const { status, body } = await api.ask(t.viewer, "GET", path);
      assert.equal(status, 200, `${path}: ${JSON.stringify(body)}`);
      const text = JSON.stringify(of(body));
      return wanted.some((id) => text.includes(id));
    };
    const city = encodeURIComponent(t.town);
    return {
      "the Compass list": names("/compass/feed/section/for_you", (body) => { assert.equal(body.fallback, false); return body.sections; }),
      "Compass Home": names("/compass/home", (body) => { assert.deepEqual([body.fallback, body.degraded], [false, false], JSON.stringify(body.sources)); return body; }),
      "what the app loads ahead": names("/compass/frontload", (body) => [body.tier1, body.tier2]),
      "the community places": names(`/discovery/community?city=${city}`, (body) => body.items),
      "the question about community places": names(`/discovery/community?city=${city}&ids=${t.place}`, (body) => body.still),
      "the event posts": names(`/discovery/feed?city=${city}&lat=${POINT.lat}&lng=${POINT.lng}&includePlaces=0`, (body) => { assert.equal(body.refusal, undefined); return body.posts; }),
      "the question about event posts": names(`/discovery/feed?ids=${t.post}`, (body) => body.still),
      "the profile": async (api: Api) => {
        const { status, body } = await api.ask(t.viewer, "GET", `/users/${t.author}`);
        assert.ok(status < 500, JSON.stringify(body));
        return status === 200 && JSON.stringify(body).includes(t.author) && !body.unavailable && !body.blocked;
      },
    };
  };
  type Read = keyof ReturnType<typeof reads>;

  /** Both processes serve it twice, so the second answer may come from memory. */
  async function warm(t: Town, wanted: string[], which: Read[]) {
    const asked = reads(t, wanted);
    for (const api of [one, two]) for (const _again of [1, 2]) for (const name of which) assert.equal(await asked[name](api), true, `${name} shows it before`);
  }

  /** After how many seconds the other process stops serving each. */
  async function measured(c: TestContext, t: Town, wanted: string[], which: Read[]) {
    const asked = reads(t, wanted), gone: Partial<Record<Read, number>> = {};
    for (let second = 0; second <= LOOKED_FOR_S; second++) {
      for (const name of which) if (gone[name] === undefined && !(await asked[name](two))) gone[name] = second;
      if (which.every((name) => gone[name] !== undefined)) break;
      await two.later(1_000);
    }
    c.diagnostic(`seconds until the other process stops serving it: ${JSON.stringify(gone)}`);
    const late = which.filter((name) => (gone[name] ?? Infinity) > PROMISED_S);
    assert.deepEqual(late, [], `served for longer than ${PROMISED_S} seconds: ${JSON.stringify(gone)}`);
    for (const name of which) for (const api of [one, two]) assert.equal(await asked[name](api), false, `${name} stays without it`);
  }

  const COMPASS: Read[] = ["the Compass list", "Compass Home", "what the app loads ahead"];
  const COMMUNITY: Read[] = ["the community places", "the question about community places"];
  const POSTS: Read[] = ["the event posts", "the question about event posts"];

  it("a place that a moderator puts on hold", async (c) => {
    const t = await townOf();
    // Home shows one next move: here it can only be the place.
    await all("DELETE FROM public.posts WHERE id=$1", [t.post]);
    await all("DELETE FROM public.events WHERE id=$1", [t.event]);
    const which = [...COMPASS, ...COMMUNITY];
    await warm(t, [t.place], which);
    const reportId = await w.root.one<string>("INSERT INTO public.moderation_reports(reporter_id,subject_type,subject_id,category) VALUES ($1,'place',$2,'other') RETURNING id", [t.viewer, t.directory]);
    const path = `/admin/places/${t.directory}/governance`, context = await one.ask(moderator, "GET", `${path}?action=withhold&reportId=${reportId}`);
    assert.equal(context.status, 200, JSON.stringify(context.body));
    const held = await one.ask(moderator, "POST", path, { action: "withhold", reportId, reason: "synthetic", contextToken: context.body.contextToken }, { "Idempotency-Key": randomUUID() });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    await measured(c, t, [t.place], which);
  });

  it("everything of an author who closes the account", async (c) => {
    const t = await townOf(), theirs = [t.place, t.event, t.post, t.author];
    const which = [...COMPASS, ...COMMUNITY, ...POSTS, "the profile" as const];
    await warm(t, theirs, which);
    const closed = await one.ask(t.author, "POST", "/me/deactivate");
    assert.deepEqual([closed.status, closed.body?.deactivated], [200, true], JSON.stringify(closed.body));
    await measured(c, t, theirs, which);
  });

  for (const [who, by] of [["the viewer blocks", "viewer"], ["who blocks the viewer", "author"]] as const) {
    // Home alone too: the other reads refresh what a process remembers of the viewer, and a person need not make them.
    for (const [open, which] of [["", [...COMPASS, ...COMMUNITY, ...POSTS, "the profile"]], [", with only Home open", ["Compass Home"]]] as [string, Read[]][]) it(`everything of somebody ${who}${open}`, async (c) => {
      const t = await townOf(), theirs = [t.place, t.event, t.post, t.author];
      await warm(t, theirs, which);
      const blocked = await one.ask(t[by], "POST", `/users/${by === "viewer" ? t.author : t.viewer}/block`);
      assert.deepEqual([blocked.status, blocked.body?.blocked], [200, true], JSON.stringify(blocked.body));
      await measured(c, t, theirs, which);
    });
  }

  it("an event that its host cancels", async (c) => {
    const t = await townOf();
    await all("DELETE FROM public.posts WHERE id=$1", [t.post]);
    await all("DELETE FROM public.discovery_places WHERE id=$1", [t.place]);
    await warm(t, [t.event], COMPASS);
    await all("UPDATE public.events SET state='cancelled' WHERE id=$1", [t.event]);
    await measured(c, t, [t.event], COMPASS);
  });

  it("a post that its author takes off the event", async (c) => {
    const t = await townOf();
    await warm(t, [t.post], POSTS);
    await all("DELETE FROM public.post_event_links WHERE post_id=$1", [t.post]);
    await measured(c, t, [t.post], POSTS);
  });
});
