/**
 * A generated header replaces a cover only when the person accepts it.
 *
 * The host screen says "Accepting a new AI image will replace it", so the end of
 * a generation may fill an empty cover and nothing else, and acceptance is what
 * puts the picture on the item. The database here is an in-memory one behind
 * the real supabase client: a condition missing from a write is missing here.
 *
 * Run: node --import tsx/esm --test src/test/generatedCoverAcceptance.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import express from "express";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { authorizeMediaAccess, _clearMediaAccessCache } from "../lib/mediaAccess.js";
import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { processJob } from "../lib/visuals/service.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const HOST  = "a2000000-0000-4000-a000-000000000001";
const NEXT  = "a2000000-0000-4000-a000-000000000002";
const ADMIN = "a2000000-0000-4000-a000-000000000003";
const GUEST = "a2000000-0000-4000-a000-000000000004";
const OWN = `post-media/${HOST}/cover.jpg`;
const DOWN = { code: "57P01", message: "terminating connection" };
type Kind = "event" | "trip" | "place";
const TABLE = { event: "events", trip: "trips", place: "discovery_places" } as const;

let w: OwnedFilesWorld;
let server: http.Server;
let base = "";
let commands: any[] = [];
/** What the kernel answers; null: it carries the command out. */
let kernelReply: any = null;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { info() {}, debug() {}, warn() {}, error() {} }; next(); });
  for (const name of ["visuals", "events"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  app.use(globalErrorHandler as any);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { _clearTestClient(); server.closeAllConnections(); server.close(); });

beforeEach(() => {
  _clearMediaAccessCache();
  w = ownedFilesWorld();
  Object.assign(w.tokens, { host: HOST, next: NEXT, admin: ADMIN });
  w.tables.profiles = [HOST, NEXT, ADMIN, GUEST].map((id) => ({
    id, account_status: "active", role: id === ADMIN ? "admin" : "user", is_private: false, user_account_states: [], created_at: "2026-01-01T00:00:00Z",
  }));
  commands = []; kernelReply = null;
  const rest = w.client.rpc.bind(w.client);
  (w.client as any).rpc = (name: string, args: any) => {
    if (name === "trip_kernel_execute") {
      commands.push(args.p_command);
      if (kernelReply) return Promise.resolve({ data: kernelReply, error: null });
      const row = w.tables.trips!.find((t) => t.id === args.p_command.trip_id)!;
      Object.assign(row, args.p_command.payload, { version: row.version + 1 });
      return Promise.resolve({ data: { ok: true, version: row.version, result: row, contract_version: 2 }, error: null });
    }
    if (name !== "accept_generated_visual") return rest(name as any, args);
    // Migration 4379: the caller must be an administrator, the host or the owner at this moment, and the picture ready.
    const may = args.p_actor === ADMIN
      || (args.p_entity_type === "event" && w.tables.events!.some((e) => e.id === args.p_entity_id && e.host_id === args.p_actor))
      || (args.p_entity_type === "trip" && w.tables.trips!.some((t) => t.id === args.p_entity_id && t.owner_id === args.p_actor));
    if (!may) return Promise.resolve({ data: { denied: true }, error: null });
    const v = w.tables.generated_visuals!.find((r) => r.id === args.p_visual && r.status === "ready");
    if (v) v.accepted_at = args.p_at;
    return Promise.resolve({ data: v ? { id: v.id, accepted_at: v.accepted_at } : null, error: null });
  };
  _setTestClient(w.client, true);
});

const flag = (name: string) => { (w.tables.feature_flags ??= []).push({ flag: name, enabled: true }); };
const item = (kind: Kind, over: Record<string, unknown> = {}) => {
  const row = kind === "event" ? { id: randomUUID(), host_id: HOST, title: "Picnic", state: "open", visibility: "invite_only", cover_url: null, cover_media_type: null, header_image_source: null, header_image_updated_at: null, ...over }
    : kind === "trip" ? { id: randomUUID(), owner_id: HOST, title: "Lisbon", cover_url: null, version: 7, ...over }
    : { id: randomUUID(), osm_id: `node/${++nodes}`, name: "Old bridge", header_image_url: null, image_url: null, header_image_source: null, header_image_updated_at: null, ...over };
  (w.tables[TABLE[kind]] ??= []).push(row);
  return row as Record<string, any> & { id: string };
};
let nodes = 0;
/** A place is named as Discovery sends it, by its map id; its row has a uuid. */
const visual = (kind: Kind, of: { id: string; osm_id?: string }, over: Record<string, unknown> = {}) => {
  const row = { id: randomUUID(), entity_type: kind, entity_id: of.osm_id ?? of.id, purpose: `${kind}_header`, owner_user_id: kind === "place" ? ADMIN : HOST, provider: "category_fallback",
    status: "generating", style: "portava_editorial", attempt_count: 0, input_snapshot: { entityType: kind }, final_prompt: "p", negative_prompt: "", aspect_ratio: "16:9", source_image_url: null, ...over };
  (w.tables.generated_visuals ??= []).push(row);
  return row as Record<string, any> & { id: string };
};
const coverOf = (kind: Kind, row: Record<string, any>) => (kind === "place" ? row.header_image_url : row.cover_url);
/** Runs `land` just before the nth write to `table`. */
const justBefore = (table: string, nth: number, land: () => void) => { let n = 0; w.beforeWrite = (t) => { if (t === table && ++n === nth) land(); }; };
async function call(method: string, path: string, body?: unknown, token = "host"): Promise<{ status: number; body: any }> {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

describe("the end of a generation", () => {
  for (const kind of ["event", "trip", "place"] as const) {
    it(`fills an empty ${kind} cover by itself`, async () => {
      const row = item(kind), v = visual(kind, row);
      await processJob(v.id);
      assert.equal(v.status, "ready");
      assert.ok(v.source_image_url);
      assert.equal(coverOf(kind, row), v.source_image_url);
    });

    it(`leaves a ${kind} cover that is already there, even one saved without a mark`, async () => {
      const row = item(kind, kind === "place" ? { header_image_url: OWN } : { cover_url: OWN });
      const was = { ...row }, v = visual(kind, row);
      await processJob(v.id);
      assert.equal(v.status, "ready", "the picture is there to look at");
      assert.deepEqual(row, was, "and the item is as it was");
    });
  }

  it("leaves a place that shows its own photo, and what is recorded about that photo", async () => {
    const place = item("place", { image_url: "https://images.example.test/bridge.jpg" }), was = { ...place };
    await processJob(visual("place", place).id);
    assert.deepEqual(place, was);
  });

  it("leaves a cover that arrives between the last look and the write", async () => {
    const event = item("event"), v = visual("event", event);
    justBefore("events", 1, () => { event.cover_url = OWN; });
    await processJob(v.id);
    assert.equal(event.cover_url, OWN);
    assert.equal(event.header_image_source, null);
  });

  it("does not fill a cover the host took away while it ran", async () => {
    const event = item("event"), v = visual("event", event);
    justBefore("generated_visuals", 2, () => { event.header_image_updated_at = new Date(Date.now() + 1000).toISOString(); });
    await processJob(v.id);
    assert.equal(event.cover_url, null);
  });

  it("changes nothing on an item that cannot be read", async () => {
    for (const kind of ["event", "trip", "place"] as const) {
      const row = item(kind, kind === "place" ? { header_image_url: OWN } : { cover_url: OWN }), v = visual(kind, row);
      w.readErrors[TABLE[kind]] = DOWN;
      await processJob(v.id);
      assert.equal(coverOf(kind, row), OWN, kind);
    }
  });

  it("goes nowhere when the person who asked no longer has the item", async () => {
    const event = item("event"), trip = item("trip"), place = item("place"), orphan = item("event", { host_id: null });
    const jobs = [visual("event", event), visual("trip", trip), visual("place", place), visual("event", orphan, { owner_user_id: null })];
    event.host_id = NEXT; trip.owner_id = NEXT; w.tables.profiles!.find((p) => p.id === ADMIN)!.role = "user";
    for (const v of jobs) await processJob(v.id);
    assert.deepEqual([event.cover_url, trip.cover_url, place.header_image_url, orphan.cover_url], [null, null, null, null]);
  });

  it("goes nowhere when the item changes hands at the write", async () => {
    const event = item("event"), v = visual("event", event);
    justBefore("events", 1, () => { event.host_id = NEXT; });
    await processJob(v.id);
    assert.equal(event.cover_url, null);
  });

  it("still fills the empty cover an administrator asked for", async () => {
    const event = item("event"), v = visual("event", event, { owner_user_id: ADMIN });
    await processJob(v.id);
    assert.equal(event.cover_url, v.source_image_url);
  });
});

describe("a header withdrawn while it was generated", () => {
  for (const status of ["replaced", "blocked"]) {
    it(`stays ${status} and is not used`, async () => {
      const event = item("event"), v = visual("event", event);
      justBefore("generated_visuals", 2, () => { v.status = status; });
      await processJob(v.id);
      assert.deepEqual([v.status, event.cover_url], [status, null]);
    });

    it(`stays ${status} when that happens just before it starts`, async () => {
      const event = item("event"), v = visual("event", event);
      justBefore("generated_visuals", 1, () => { v.status = status; });
      await processJob(v.id);
      assert.deepEqual([v.status, event.cover_url], [status, null]);
    });
  }

  it("is not turned into a failure that the worker would queue again", async () => {
    flag("ai_visual_provider_enabled");
    const v = visual("event", item("event"), { provider: "openai" });
    const { openai } = await import("../lib/openai.js");
    const generate = openai.images.generate;
    (openai.images as any).generate = async () => { throw new Error("synthetic provider failure"); };
    try {
      justBefore("generated_visuals", 2, () => { v.status = "replaced"; });
      await processJob(v.id);
    } finally { (openai.images as any).generate = generate; }
    assert.equal(v.status, "replaced");
  });
});

describe("accepting a generated header", () => {
  const picture = (kind: Kind, id: string) => `https://files.example.test/storage/v1/object/public/post-media/generated-visuals/${kind}/${id}/1/hero.webp`;
  const ready = (kind: Kind, row: { id: string }, over = {}) => visual(kind, row, { status: "ready", provider: "openai", source_image_url: picture(kind, row.id), ...over });

  it("puts it in place of the host's own cover, and records what it is", async () => {
    const event = item("event", { cover_url: OWN, cover_media_type: "video", cover_image_width: 10, cover_image_height: 20, header_image_source: "user_upload" });
    const v = ready("event", event);
    const r = await call("POST", `/visuals/${v.id}/accept`);
    assert.deepEqual([r.status, r.body], [200, { ok: true }]);
    assert.equal(event.cover_url, v.source_image_url);
    assert.deepEqual([event.cover_media_type, event.cover_image_width, event.cover_image_height], ["image", null, null]);
    assert.deepEqual([event.header_image_source, event.header_image_generated_id], ["generic_ai_illustration", v.id]);
  });

  it("puts it on a trip and on a place", async () => {
    const trip = item("trip", { cover_url: OWN }), place = item("place", { header_image_url: "old" });
    const t = ready("trip", trip), p = ready("place", place);
    assert.equal((await call("POST", `/visuals/${t.id}/accept`)).status, 200);
    assert.equal((await call("POST", `/visuals/${p.id}/accept`, undefined, "admin")).status, 200);
    assert.deepEqual([trip.cover_url, place.header_image_url], [t.source_image_url, p.source_image_url]);
  });

  it("is not reported as done when the cover cannot be read, and works on the next try", async () => {
    const event = item("event", { cover_url: OWN }), v = ready("event", event);
    // The permission read passes; the read of the cover fails.
    let reads = 0;
    const from = w.client.from.bind(w.client);
    (w.client as any).from = (t: string) => { if (t === "events" && ++reads === 2) w.readErrors.events = DOWN; return from(t as any); };
    const r = await call("POST", `/visuals/${v.id}/accept`);
    assert.deepEqual([r.status, r.body.error, r.body.retryable, event.cover_url], [503, "degraded_unavailable", true, OWN]);
    delete w.readErrors.events; (w.client as any).from = from;
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 200);
    assert.equal(event.cover_url, v.source_image_url);
  });

  it("does not reach an event that changed hands at the write", async () => {
    const event = item("event", { cover_url: OWN }), v = ready("event", event);
    justBefore("events", 1, () => { event.host_id = NEXT; });
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 403);
    assert.equal(event.cover_url, OWN);
  });

  it("is kept when another one is generated and not accepted, and stays open to the guests", async () => {
    const event = item("event");
    const path = `generated-visuals/event/${event.id}/1/hero.webp`, v = ready("event", event, { hero_path: path, source_image_url: `post-media/${path}` });
    w.tables.event_rsvps = [{ event_id: event.id, user_id: GUEST, status: "going" }];
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 200);
    v.status = "replaced";
    await processJob(visual("event", event).id);
    assert.equal(event.cover_url, v.source_image_url);
    const opens = (who: string) => { _clearMediaAccessCache(); return authorizeMediaAccess(w.client, who, "post-media", path); };
    assert.equal(await opens(GUEST), true, "it is still the cover");
    assert.equal(await opens(NEXT), false, "to nobody who may not see the event");
    event.cover_url = OWN;
    assert.equal(await opens(GUEST), false, "and closed once it is not");
    event.cover_url = v.source_image_url; v.status = "blocked";
    assert.equal(await opens(GUEST), false, "one an administrator disabled stays closed");
  });

  it("stays open as the header of a place that the visual names by its map id", async () => {
    const place = item("place"), path = `generated-visuals/place/${place.osm_id}/1/hero.webp`;
    const v = ready("place", place, { hero_path: path, source_image_url: `post-media/${path}` });
    assert.equal((await call("POST", `/visuals/${v.id}/accept`, undefined, "admin")).status, 200);
    assert.equal(place.header_image_url, v.source_image_url);
    v.status = "replaced";
    const opens = () => { _clearMediaAccessCache(); return authorizeMediaAccess(w.client, GUEST, "post-media", path); };
    assert.equal(await opens(), true, "it is still the header");
    place.header_image_url = OWN;
    assert.equal(await opens(), false, "and closed once it is not");
  });
});

describe("removing a generated header", () => {
  const remove = (v: { id: string }, token = "host") => call("DELETE", `/visuals/${v.id}`, undefined, token);

  it("takes the picture off the event that the generation put it on, and closes the file", async () => {
    const event = item("event"), v = visual("event", event);
    await processJob(v.id);
    const path = `generated-visuals/event/${event.id}/1/hero.webp`;
    v.source_image_url = event.cover_url = `post-media/${path}`; v.hero_path = path;
    w.tables.event_rsvps = [{ event_id: event.id, user_id: GUEST, status: "going" }];
    const opens = () => { _clearMediaAccessCache(); return authorizeMediaAccess(w.client, GUEST, "post-media", path); };
    assert.equal(await opens(), true);
    assert.equal((await remove(v)).status, 200);
    assert.deepEqual([v.status, event.cover_url, event.cover_media_type, event.header_image_source, event.header_image_generated_id], ["replaced", null, null, null, null]);
    assert.equal(await opens(), false);
    const next = visual("event", event);
    await processJob(next.id);
    assert.equal(event.cover_url, next.source_image_url, "the next one fills the empty cover again");
  });

  it("takes off an accepted one, and one that is the header of a place", async () => {
    const event = item("event", { cover_url: OWN }), place = item("place");
    const e = visual("event", event, { status: "ready", source_image_url: "https://files.example.test/e.webp" });
    const p = visual("place", place, { status: "ready", source_image_url: "https://files.example.test/p.webp" });
    assert.equal((await call("POST", `/visuals/${e.id}/accept`)).status, 200);
    assert.equal((await call("POST", `/visuals/${p.id}/accept`, undefined, "admin")).status, 200);
    assert.equal((await remove(e)).status, 200);
    assert.equal((await remove(p, "admin")).status, 200);
    assert.deepEqual([event.cover_url, place.header_image_url, place.header_image_generated_id], [null, null, null]);
  });

  it("leaves every other cover: the host's own, another generated one, and one chosen since", async () => {
    const url = "https://files.example.test/x.webp";
    const own = item("event", { cover_url: OWN, header_image_source: "user_upload" }), other = item("event", { cover_url: url, header_image_generated_id: randomUUID() });
    const since = item("event", { cover_url: OWN });
    for (const event of [own, other, since]) {
      const v = visual("event", event, { status: "ready", source_image_url: url });
      if (event === since) event.header_image_generated_id = v.id; // saved before a chosen cover cleared this mark
      const was = { ...event };
      assert.equal((await remove(v)).status, 200);
      assert.deepEqual(event, was);
    }
  });

  it("is not reported as done while the picture is still on the event, and works on the next try", async () => {
    const event = item("event"), v = visual("event", event);
    await processJob(v.id);
    justBefore("events", 1, () => { throw new Error("the connection was lost"); });
    const r = await remove(v);
    assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true]);
    assert.ok(event.cover_url);
    assert.equal((await remove(v)).status, 200);
    assert.equal(event.cover_url, null);
  });
});

describe("what the host is told about a ready picture", () => {
  it("says whether it is the cover, and says nothing when that cannot be read", async () => {
    const event = item("event"), a = visual("event", event);
    await processJob(a.id);
    const b = visual("event", event, { status: "ready", source_image_url: "https://files.example.test/b.webp" });
    const one = async (v: { id: string }) => (await call("GET", `/visuals/${v.id}`)).body.visual.is_cover;
    assert.deepEqual([await one(a), await one(b)], [true, false]);
    const list = (await call("GET", `/visuals/entity/event/${event.id}`)).body.visuals as any[];
    assert.deepEqual(Object.fromEntries(list.map((v) => [v.id, v.is_cover])), { [a.id]: true, [b.id]: false });
    const from = w.client.from.bind(w.client);
    let asked = 0;
    (w.client as any).from = (t: string) => { if (t === "events" && ++asked === 2) w.readErrors.events = DOWN; return from(t as any); };
    const r = await call("GET", `/visuals/${a.id}`);
    assert.deepEqual([r.status, "is_cover" in r.body.visual], [200, false]);
  });
});

describe("a trip whose changes go through the trip kernel", () => {
  beforeEach(() => flag("trip_kernel_enabled"));

  it("gets the automatic cover only at the version that had none", async () => {
    const trip = item("trip"), v = visual("trip", trip);
    await processJob(v.id);
    assert.equal(trip.cover_url, v.source_image_url);
    assert.deepEqual([commands[0].type, commands[0].expected_trip_version, commands[0].idempotency_key], ["SET_TRIP_COVER", 7, `visual:${v.id}`]);
    const own = item("trip", { cover_url: OWN });
    await processJob(visual("trip", own).id);
    assert.deepEqual([own.cover_url, commands.length], [OWN, 1]);
  });

  it("gets an accepted one again after another cover, and a refusal is not a success", async () => {
    const trip = item("trip", { cover_url: OWN }), v = visual("trip", trip, { status: "ready", source_image_url: "https://files.example.test/1.webp" });
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 200);
    assert.equal(trip.cover_url, v.source_image_url);
    trip.cover_url = OWN;
    await new Promise((done) => setTimeout(done, 5));
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 200);
    assert.equal(trip.cover_url, v.source_image_url);
    assert.equal(new Set(commands.map((c) => c.idempotency_key)).size, 2, "a repeated key would only replay the first receipt");
    trip.cover_url = OWN;
    kernelReply = { ok: false, reason: "TRIP_VERSION_CONFLICT", contract_version: 2 };
    assert.equal((await call("POST", `/visuals/${v.id}/accept`)).status, 503);
  });
});

describe("saving a cover records that a person chose it", () => {
  const soon = () => new Date(Date.now() + 3_600_000).toISOString();
  beforeEach(() => flag("events_enabled"));

  it("on a new event and on a published draft; an event without one is not marked", async () => {
    assert.equal((await call("POST", "/events", { title: "Picnic", coverUrl: OWN, coverMediaType: "image" })).status, 201);
    const draft = randomUUID();
    w.tables.event_drafts = [{ id: draft, host_id: HOST, data: { title: "Walk", startsAt: soon(), locationName: "Park", coverUrl: OWN, coverMediaType: "image" } }];
    assert.equal((await call("POST", `/events/drafts/${draft}/publish`, {})).status, 201);
    assert.equal((await call("POST", "/events", { title: "Bare" })).status, 201);
    const [made, published, bare] = w.tables.events!;
    for (const e of [made!, published!]) { assert.equal(e.header_image_source, "user_upload"); assert.ok(Date.parse(e.header_image_updated_at)); }
    assert.equal(bare!.header_image_source ?? null, null);
  });

  it("on an edit, but not when the edit sends back the cover that is there", async () => {
    const drawn = { header_image_source: "generic_ai_illustration", header_image_generated_id: randomUUID(), header_image_updated_at: "2026-01-01T00:00:00Z" };
    const event = item("event", { cover_url: "https://files.example.test/drawn.webp", ...drawn });
    assert.equal((await call("PATCH", `/events/${event.id}`, { title: "Walk", coverUrl: event.cover_url })).status, 200);
    assert.deepEqual([event.header_image_source, event.header_image_updated_at], [drawn.header_image_source, drawn.header_image_updated_at]);
    assert.equal((await call("PATCH", `/events/${event.id}`, { coverUrl: OWN })).status, 200);
    assert.deepEqual([event.cover_url, event.header_image_source, event.header_image_generated_id], [OWN, "user_upload", null]);
    assert.notEqual(event.header_image_updated_at, drawn.header_image_updated_at);
    assert.equal((await call("PATCH", `/events/${event.id}`, { coverUrl: null })).status, 200);
    assert.deepEqual([event.cover_url, event.header_image_source], [null, null], "without a cover there is nothing to protect");
  });
});

describe("who may generate for an item", () => {
  const ask = (kind: Kind, id: string, token = "host") =>
    call("POST", "/visuals/generate", { entityType: kind, entityId: id, purpose: kind === "trip" ? "trip_cover" : `${kind}_header` }, token);

  it("an item that cannot be read is a retryable answer, not a refusal", async () => {
    for (const kind of ["event", "trip"] as const) {
      const row = item(kind);
      w.readErrors[TABLE[kind]] = DOWN;
      const r = await ask(kind, row.id);
      assert.deepEqual([r.status, r.body.error, r.body.retryable], [503, "degraded_unavailable", true], kind);
      assert.ok(!JSON.stringify(r.body).includes(DOWN.message));
    }
  });

  it("somebody else's item, a missing one and an id that names nothing stay refused", async () => {
    const event = item("event"), trip = item("trip");
    assert.equal((await ask("event", event.id, "next")).status, 403);
    assert.equal((await ask("trip", trip.id, "next")).status, 403);
    assert.equal((await ask("event", randomUUID())).status, 403);
    w.readErrors["events not-an-id"] = { code: "22P02", message: "invalid input syntax for type uuid" };
    assert.equal((await ask("event", "not-an-id")).status, 403);
  });
});