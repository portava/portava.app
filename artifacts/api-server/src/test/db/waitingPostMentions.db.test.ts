/**
 * An event whose name begins with somebody's handle, in a post that is not out yet:
 * "@harbor night" is the event, and the person @harbor is not told that they are
 * mentioned — also when the link to the event could not be saved, or was retired
 * by an edit of the caption (4375). Through the real routes, on PostgreSQL.
 *
 * Each case that says "nobody is told" has a control in which the person is.
 * All names are invented and the point is in open ocean.
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import express from "express";
import { logger } from "../../lib/logger.js";
import { _setTestClient } from "../../lib/http.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { runDelayedPostPublisher } from "../../lib/delayedPostPublisher.js";
import { afterRelease } from "../../lib/postReleaseEffects.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, watchRequests, type PressedDb, type PressedUser } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";
import postsRouter from "../../routes/posts.js";

describe("an event named like a person, in a post that is not out yet", { skip: PRESSED_SKIP_REASON }, () => {
  let db: PressedDb, quiet: ReturnType<typeof watchRequests>, server: Server, base: string;
  let author: PressedUser, person: PressedUser;
  let event: string, name: string, content: string;
  /** Writes to these tables are refused. */
  const refused = new Set<string>();

  before(async () => {
    db = await openPressedLayoverDb();
    author = await db.seedUser("named-author");
    person = await db.seedUser("named-harbor");
    event = randomUUID(); name = `@${person.handle} night`; content = `At ${name}`;
    await db.exec(`INSERT INTO public.events(id, host_id, title, city, state, visibility, starts_at, ends_at)
      VALUES (${lit(event)}, ${lit(author.id)}, ${lit(name.slice(1))}, 'Testhaven', 'open', 'public', now() + interval '1 day', now() + interval '2 days')`);
    _setTestClient(db.client, true);
    const app = express();
    app.use((req, _res, next) => { (req as any).log = logger; next(); });
    app.use(express.json());
    app.use(postsRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const rest = (db.client as any).rest, engine = { request: rest.fetch };
    quiet = watchRequests(engine as any);
    rest.fetch = async (input: any, init: any = {}) => {
      const table = /\/rest\/v1\/(\w+)/.exec(String(input?.url ?? input))?.[1] ?? "";
      if (String(init.method).toUpperCase() === "POST" && refused.has(table)) {
        return new Response(JSON.stringify({ code: "XX000", message: "synthetic failure" }), { status: 500, headers: { "content-type": "application/json" } });
      }
      return (engine.request as any)(input, init);
    };
  });
  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    _setTestClient(null, false);
    await db?.close();
  });
  beforeEach(async () => { refused.clear(); await quiet(); _resetRateLimit(); await db.exec("DELETE FROM public.posts"); });

  async function ask(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(base + path, {
      method, headers: { "content-type": "application/json", authorization: `Bearer ${author.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    await quiet();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }
  const WAITS = () => ({ locationPrivacyMode: "delayed_until_time", publishAfterTime: new Date(Date.now() + 86_400_000).toISOString() });
  const send = (over: Record<string, unknown> = {}) => ask("POST", "/posts", {
    content, visibility: "public", entityMentions: [{ type: "event", id: event, startChar: 3, endChar: content.length }], addToPassport: false,
    locationName: "Kiosk", locationCity: "Testhaven", locationCountry: "Nowhere", locationLat: -31.2, locationLng: -98.1, locationSource: "manual", ...WAITS(), ...over,
  });
  async function posted(over: Record<string, unknown> = {}): Promise<string> {
    const made = await send(over);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return made.body.id;
  }
  const edits = (id: string, text: string) => ask("PATCH", `/posts/${id}`, { content: text });
  const count = async (sql: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`))[0]!.n;
  /** It goes out by the background job, and this is how often the person was told. */
  async function toldWhenOut(id: string): Promise<number> {
    await db.exec("UPDATE public.posts SET publish_eligible_at = now() - interval '1 minute' WHERE publish_eligible_at IS NOT NULL");
    await runDelayedPostPublisher({ client: db.client });
    await quiet();
    assert.equal(await count(`public.posts WHERE id = ${lit(id)} AND post_status = 'published'`), 1, "it is out");
    return told(id);
  }
  const told = (id: string) => count(`public.notifications WHERE user_id = ${lit(person.id)} AND source_id = ${lit(id)} AND event_type = 'pulse.user_tagged'`);

  it("CONTROL: the person hears of a post that mentions them, and not of one whose link is stored", async () => {
    assert.equal(await toldWhenOut(await posted({ content: `With @${person.handle}`, entityMentions: undefined })), 1);
    assert.equal(await toldWhenOut(await posted()), 0);
  });

  it("nobody is told when the link could not be saved", async () => {
    refused.add("post_entity_mentions");
    const made = await send();
    refused.clear();
    assert.deepEqual([made.status, made.body.entityMentionsSaved], [201, false]);
    assert.equal(await toldWhenOut(made.body.id), 0);
  });

  it("nor when its author adds a word while it waits, and then another", async () => {
    const id = await posted();
    for (const text of [`${content} soon`, `Tonight: ${content} soon`]) {
      assert.equal((await edits(id, text)).status, 200);
      assert.equal(await count(`public.post_entity_mentions WHERE post_id = ${lit(id)}`), 0, "fixture check: the edit has retired the link");
    }
    assert.equal(await toldWhenOut(id), 0);
  });

  it("a person who is mentioned next to the event, or instead of it, is told", async () => {
    const beside = await posted(), instead = await posted();
    assert.equal((await edits(beside, `${content} with @${person.handle}`)).status, 200);
    assert.equal((await edits(instead, `With @${person.handle}`)).status, 200);
    assert.deepEqual([await toldWhenOut(beside), await toldWhenOut(instead)], [1, 1]);
  });

  it("nobody is told when a private post without its link is opened, or one that was out is let out of a review", async () => {
    refused.add("post_entity_mentions");
    const closed = await posted({ visibility: "private", locationPrivacyMode: "none", publishAfterTime: undefined, showPlaceNow: true });
    const out = await posted({ locationPrivacyMode: "none", publishAfterTime: undefined, showPlaceNow: true });
    refused.clear();
    assert.equal((await ask("PATCH", `/posts/${closed}`, { visibility: "public" })).status, 200);
    await afterRelease(db.client, out, logger as never); // as the moderator's approval ends (routes/adminMedia.ts)
    await quiet();
    assert.deepEqual([await told(closed), await told(out)], [0, 0]);
  });

  it("a post does not wait if neither the link nor its name could be stored; sent again, it does", async () => {
    const composerPublicationOperationId = randomUUID();
    for (const table of ["post_entity_mentions", "delayed_post_location_events"]) refused.add(table);
    const failed = await send({ composerPublicationOperationId });
    assert.deepEqual([failed.status, failed.body.error], [503, "degraded_unavailable"]);
    assert.equal(await count(`public.posts WHERE author_id = ${lit(author.id)}`), 0);
    refused.clear();
    const again = await send({ composerPublicationOperationId });
    assert.deepEqual([again.status, again.body.entityMentionsSaved], [201, true]);
    assert.equal(await toldWhenOut(again.body.id), 0);
  });

  it("a request that stopped before the link was saved is finished when the post is sent again", async () => {
    const composerPublicationOperationId = randomUUID();
    const id = await posted({ composerPublicationOperationId });
    await db.exec("DELETE FROM public.post_entity_mentions"); // all that a request that stopped there leaves
    refused.add("delayed_post_location_events");
    assert.equal((await send({ composerPublicationOperationId })).status, 503);
    refused.clear();
    const again = await send({ composerPublicationOperationId });
    assert.deepEqual([again.status, again.body.id, again.body.entityMentionsSaved], [201, id, false]);
    assert.equal(await toldWhenOut(id), 0);
  });

  it("a caption does not change if what it has linked cannot be noted", async () => {
    const id = await posted();
    refused.add("delayed_post_location_events");
    const answer = await edits(id, `${content} soon`);
    refused.clear();
    assert.deepEqual([answer.status, answer.body.error], [503, "degraded_unavailable"]);
    assert.equal(await count(`public.posts WHERE id = ${lit(id)} AND content = ${lit(content)}`), 1);
    assert.equal(await toldWhenOut(id), 0);
  });
});
