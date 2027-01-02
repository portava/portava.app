/**
 * Friend requests and friendships, decided in one place (migration 4469): over HTTP through the mounted routes, on a copy
 * of the database.
 *
 * Real: the routes (friends, follows, requests, blocks, posts), supabase-js, PostgREST and PostgreSQL. Synthetic: the
 * people, and a bearer token is a person's id. Two calls meet at one point because a lock is held there: each case waits
 * until both are waiting for it, and only then lets go.
 *
 * The second part looks at the file itself: the rows that are there, a second run, texts it does not know, the way back,
 * and the writes of the server that is running while it is applied.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { migrationContracts } from "../../lib/capability/v2MigrationContracts.js";
import { _clearTestClient, _setTestClient } from "../../lib/http.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import blocks from "../../routes/blocks.js";
import follows from "../../routes/follows.js";
import friends from "../../routes/friends.js";
import posts from "../../routes/posts.js";
import reports from "../../routes/reports.js";
import requests from "../../routes/requests.js";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { gatewayClient, localGateway, type Gateway } from "./roamLocalGateway.ts";

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const DECIDE = file("../../migrations/4469_friend_request_decisions.sql");
const BACK = file("../../../../../db/rollback/2026-12-28-4469-friend-request-decisions-rollback.sql");
/** 4479 and 4475 count on the lock of 4469, so they come off before it. */
const ABOVE = ["4479-circle-follow-trust-decisions", "4475-memory-highlight-story-decisions"].map((name) => file(`../../../../../db/rollback/2026-12-28-${name}-rollback.sql`));
const installed = (w: World) => w.root.one<boolean>("SELECT to_regprocedure('public.friend_request_decide(uuid,uuid,text,uuid,text,timestamptz)') IS NOT NULL");
const DOORS = ["profile", "inbox"] as const;

async function newPerson(w: World, isPrivate = false) {
  const id = randomUUID();
  await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
  await w.root.all(`INSERT INTO public.profiles(id,handle,name,date_of_birth,is_private) VALUES ($1,$2,'Person','1990-01-01',$3)
    ON CONFLICT(id) DO UPDATE SET date_of_birth=excluded.date_of_birth, is_private=excluded.is_private`, [id, `p_${id.slice(0, 8)}`, isPrivate]);
  return id;
}
/** What is stored about two people: each request as `who asked:status`, and whether they are friends. */
async function storedIn(w: World, a: string, b: string) {
  const asked = await w.root.all<{ requester_id: string; status: string }>("SELECT requester_id,status FROM public.friend_requests WHERE (requester_id,recipient_id) IN (($1,$2),($2,$1)) ORDER BY requester_id=$2, status", [a, b]);
  return { requests: asked.map((r) => `${r.requester_id === a ? "a" : "b"}:${r.status}`),
    friends: await w.root.one<number>("SELECT count(*)::int FROM public.user_friendships WHERE $1 IN (user_a,user_b) AND $2 IN (user_a,user_b)", [a, b]) };
}

describe("friend requests: one decision for two people", { skip: !HAVE_DB }, () => {
  let w: World, gateway: Gateway, server: Server, base = "", open = 0;
  let stop: { reached: () => void; go: Promise<void> } | null = null;
  /** What becomes of the replies about friend requests and friendships: the next `decisions` lose their reply, and with `reads` what is stored cannot be looked up either. */
  let lose: { decisions: number; when: "stored" | "under way" | "stored, and empty"; reads?: boolean } | null = null;
  const logged: string[] = [];
  const people = new Set<string>(), realFetch = globalThis.fetch;

  before(async () => {
    w = await bookingOwnerWorld("friend_requests");
    if (!(await installed(w))) await w.script(DECIDE);
    // The decision and the notice writer both require receipts on this isolated clone.
    for (const [filename, checksum] of migrationContracts) if (/^(4362|4387|4469)_/.test(filename)) await w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by)
      VALUES ($1,$2,'ci') ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum, applied_by='ci'`, [filename, checksum]);
    gateway = await localGateway(w.url);
    // Notices are written beside the answer. What the server still has open is counted, so that a case can wait for it.
    globalThis.fetch = async (input, init) => {
      if (!String(input).startsWith(gateway.origin)) return realFetch(input, init);
      open++;
      if (stop && String(input).endsWith("/rpc/friend_request_decide")) { const here = stop; stop = null; here.reached(); await here.go; }
      try {
        const decides = String(input).endsWith("/rpc/friend_request_decide");
        if (lose && decides && lose.decisions > 0) {
          lose.decisions--;
          const reply = realFetch(input, init);
          if (lose.when !== "under way") await reply; else void reply.catch(() => {});
          if (lose.when === "stored, and empty") return new Response("");
          throw new TypeError("fetch failed");
        }
        if (lose?.reads && /\/friend_requests\?.*responded_at/.test(String(input))) throw new TypeError("fetch failed");
        return await realFetch(input, init);
      } finally { open--; }
    };
    const client = gatewayClient(gateway.origin, gateway.service, (token) => people.has(token) ? token : null);
    _setTestClient(client, true);
    _setTestServiceClient(client);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { log: { warn() {}, error(_about: unknown, words: string) { logged.push(words); }, debug() {}, info() {} } }); next(); });
    app.use("/api", friends, follows, requests, blocks, posts, reports);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterEach(async () => { lose = null; logged.length = 0; await w?.sweep(); });
  after(async () => {
    globalThis.fetch = realFetch;
    server?.closeAllConnections();
    if (server) await new Promise((r) => server.close(r));
    _clearTestClient();
    _setTestServiceClient(null as never);
    await gateway?.stop();
    await w?.close();
  });

  const person = async (isPrivate = false) => { const id = await newPerson(w, isPrivate); people.add(id); return id; };
  async function call(who: string, method: string, path: string, body?: object) {
    const res = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${who}`, "Content-Type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) });
    const answer = await res.json().catch(() => null) as any;
    return { status: res.status, body: answer, said: [res.status, answer?.status ?? answer?.message] };
  }
  const ask = (who: string, whom: string) => call(who, "POST", `/users/${whom}/friend-request`);
  const follow = (who: string, whom: string) => call(who, "POST", `/users/${whom}/follow`);
  const block = (who: string, whom: string) => call(who, "POST", `/users/${whom}/block`);
  const unfriend = (who: string, whom: string) => call(who, "DELETE", `/me/friends/${whom}`);
  const answer = (who: string, action: "accept" | "decline" | "cancel", id: string, door: typeof DOORS[number] = "profile") =>
    call(who, "POST", door === "profile" ? `/friend-requests/${id}/${action}` : `/me/requests/friend_request/${id}/${action}`);
  const stored = (a: string, b: string) => storedIn(w, a, b);
  const requestOf = (a: string, b: string) => w.root.one<string>("SELECT id FROM public.friend_requests WHERE requester_id=$1 AND recipient_id=$2", [a, b]);
  async function asked(a: string, b: string) {
    assert.deepEqual((await ask(a, b)).said, [201, "outgoing_pending"]);
    return requestOf(a, b);
  }
  async function befriended(a: string, b: string) {
    const id = await asked(a, b);
    assert.deepEqual((await answer(b, "accept", id)).said, [200, "friends"]);
    return id;
  }
  /** Until `n` calls are waiting for a lock at once. */
  async function waiting(n: number) {
    for (let i = 0; i < 400; i++) {
      if (await w.root.one<number>("SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'") === n) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`${n} calls never waited together`);
  }
  /** Both calls are held at the same point, the first one ahead of the second. */
  async function meet<T>(hold: string, args: unknown[], first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
    const lock = await w.hold(hold, args);
    let one: Promise<T>, two: Promise<T>;
    try { one = first(); await waiting(1); two = second(); await waiting(2); } finally { await lock.release(); }
    return [await one, await two];
  }
  /** The next decision stops on its way to the database: what it was allowed to do has been read. */
  function stopNext() {
    let reached!: () => void, go!: () => void;
    const there = new Promise<void>((r) => { reached = r; });
    stop = { reached, go: new Promise<void>((r) => { go = r; }) };
    return { there, go };
  }
  const NOTHING_WRITTEN = "LOCK TABLE public.friend_requests IN SHARE MODE";
  const THIS_REQUEST = "SELECT 1 FROM public.friend_requests WHERE id=$1 FOR UPDATE";
  /** The notices about friend requests of one person, when the server has nothing open any more. */
  async function told(who: string) {
    for (let quiet = 0; quiet < 5;) { await new Promise((r) => setImmediate(r)); quiet = open === 0 ? quiet + 1 : 0; }
    return (await w.root.all<{ event_type: string }>("SELECT event_type FROM public.notifications WHERE user_id=$1 AND source_type='friend_request' ORDER BY created_at", [who])).map((r) => r.event_type.replace("trip_crew.", ""));
  }

  // ── asking ────────────────────────────────────────────────────────────────

  for (const [name, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`two taps ${name} store one request, tell the other person once, and it can be answered`, async () => {
      const a = await person(), b = await person(isPrivate);
      const answers = await meet(NOTHING_WRITTEN, [], () => tap(a, b), () => tap(a, b));
      assert.deepEqual(await stored(a, b), { requests: ["a:pending"], friends: 0 });
      assert.deepEqual(answers.map((r) => r.body.status), ["outgoing_pending", "outgoing_pending"], JSON.stringify(answers));
      assert.deepEqual(await told(b), ["friend_request"]);
      assert.deepEqual((await answer(b, "accept", await requestOf(a, b))).said, [200, "friends"]);
      assert.deepEqual(await stored(a, b), { requests: ["a:accepted"], friends: 1 });
    });
  }

  for (const [door, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`a request that is sent again ${door} after its answer was lost is confirmed, and nobody is told twice`, async () => {
      const a = await person(), b = await person(isPrivate);
      assert.deepEqual((await tap(a, b)).said, [201, "outgoing_pending"]);
      const id = await requestOf(a, b), again = await tap(a, b);
      assert.deepEqual([again.said, again.body.idempotent], [[200, "outgoing_pending"], true], JSON.stringify(again.body));
      if (tap === ask) assert.equal(again.body.requestId, id);
      else assert.deepEqual([again.body.userId, again.body.following, again.body.friendRequest], [b, false, true], "what the app needs to say that it was sent");
      assert.deepEqual([await stored(a, b), await requestOf(a, b), await told(b)], [{ requests: ["a:pending"], friends: 0 }, id, ["friend_request"]]);
    });
  }

  it("two people who ask each other at the same moment are friends, and the one who asked first is told", async () => {
    const a = await person(), b = await person();
    const [first, second] = await meet(NOTHING_WRITTEN, [], () => ask(a, b), () => ask(b, a));
    assert.deepEqual([first.body.status, second.body.status], ["outgoing_pending", "friends"], JSON.stringify([first, second]));
    assert.deepEqual(await stored(a, b), { requests: ["a:accepted"], friends: 1 });
    assert.deepEqual([await told(a), (await told(b)).filter((e) => e !== "friend_request")], [["friend_accepted"], []]);
  });

  it("two people who already wait for each other become friends when one of them answers, and nothing stays open", async () => {
    for (const how of ["accept", "ask"] as const) {
      const a = await person(), b = await person(), id = randomUUID();
      await w.root.all("INSERT INTO public.friend_requests(id,requester_id,recipient_id,status) VALUES ($1,$2,$3,'pending'),(gen_random_uuid(),$3,$2,'pending')", [id, a, b]);
      assert.deepEqual((await (how === "accept" ? answer(b, "accept", id) : ask(b, a))).said, [200, "friends"], how);
      assert.deepEqual(await stored(a, b), { requests: ["a:accepted", "b:accepted"], friends: 1 }, how);
    }
  });

  it("a second tap that was allowed before the refusal does not get around the pause", async () => {
    const a = await person(), b = await person(), late = stopNext(), tap = ask(a, b);
    await Promise.race([late.there, tap.then((r) => assert.fail(`the tap was answered without a decision: ${JSON.stringify(r.body)}`))]);
    const id = await asked(a, b);
    assert.deepEqual((await answer(b, "decline", id)).said, [200, "declined"]);
    late.go();
    assert.deepEqual((await tap).said, [400, "Request is already declined"]);
    assert.equal((await ask(a, b)).status, 400);
    assert.deepEqual(await stored(a, b), { requests: ["a:declined"], friends: 0 });
  });

  for (const [door, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`a request that is sent again ${door} after a refusal or a withdrawal is not announced again`, async () => {
      for (const how of ["decline", "cancel"] as const) {
        const a = await person(), b = await person(isPrivate), id = await asked(a, b);
        assert.deepEqual(await told(b), ["friend_request"]);
        assert.equal((await answer(how === "decline" ? b : a, how, id)).status, 200);
        // The pause after the refusal is over, and so is the half hour in which nothing is said twice.
        await w.root.all("DELETE FROM public.user_interaction_cooldowns WHERE user_id=$1", [a]);
        await w.root.all("UPDATE public.notifications SET created_at=created_at-interval '1 day' WHERE user_id=$1", [b]);
        const again = await tap(a, b);
        assert.deepEqual([again.said, again.body.reactivated], [[200, "outgoing_pending"], true], `${how}: ${JSON.stringify(again.body)}`);
        assert.deepEqual([await stored(a, b), await told(b)], [{ requests: ["a:pending"], friends: 0 }, ["friend_request"]], how);
      }
    });

    it(`a request ${door} that was allowed before a block that is lifted already waits for the pause of that block`, async () => {
      const a = await person(), b = await person(isPrivate), late = stopNext(), request = tap(a, b);
      await Promise.race([late.there, request.then((r) => assert.fail(`answered without a decision: ${JSON.stringify(r.body)}`))]);
      assert.equal((await block(b, a)).body.blocked, true);
      assert.equal((await call(b, "DELETE", `/users/${a}/block`)).status, 200);
      late.go();
      assert.deepEqual((await request).said, [400, "Friend request not allowed"]);
      assert.deepEqual([await stored(a, b), await told(b)], [{ requests: [], friends: 0 }, []]);
    });
  }

  // ── answering ─────────────────────────────────────────────────────────────

  for (const door of DOORS) {
    it(`an accept in the ${door} that cannot be stored whole stores nothing, and the next one works`, async () => {
      const a = await person(), b = await person(), id = await asked(a, b);
      await w.root.all(`CREATE FUNCTION public.friend_test_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF '${a}' IN (NEW.user_a::text,NEW.user_b::text) THEN RAISE EXCEPTION 'stopped'; END IF; RETURN NEW; END $$`);
      await w.root.all("CREATE TRIGGER friend_test_stop BEFORE INSERT OR UPDATE ON public.user_friendships FOR EACH ROW EXECUTE FUNCTION public.friend_test_stop()");
      try { assert.deepEqual([(await answer(b, "accept", id, door)).status, await stored(a, b)], [500, { requests: ["a:pending"], friends: 0 }]); }
      finally { await w.root.all("DROP TRIGGER friend_test_stop ON public.user_friendships"); await w.root.all("DROP FUNCTION public.friend_test_stop()"); }
      assert.deepEqual((await answer(b, "accept", id, door)).said, [200, "friends"]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, ["friend_accepted"]]);
    });

    it(`two accepts in the ${door} make one friendship and one notice`, async () => {
      const a = await person(), b = await person(), id = await asked(a, b);
      const [one, two] = await meet(THIS_REQUEST, [id], () => answer(b, "accept", id, door), () => answer(b, "accept", id, door));
      assert.deepEqual([one.said, two.said], [[200, "friends"], [200, "friends"]]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, ["friend_accepted"]]);
    });

    it(`accepting in the ${door} what an older server left open beside a friendship closes it, and tells nobody that they are friends`, async () => {
      const a = await person(), b = await person(), id = await asked(a, b);
      await w.root.all("INSERT INTO public.user_friendships(user_a,user_b) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid))", [a, b]);
      assert.deepEqual((await answer(b, "accept", id, door)).said, [200, "friends"]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, []]);
    });

    it(`a refusal in the ${door} is stored with the pause after it, and stands without it`, async () => {
      const pauses = (who: string) => w.root.one("SELECT count(*)::int FROM public.user_interaction_cooldowns WHERE user_id=$1 AND cooldown_type='friend_request' AND expires_at BETWEEN now()+interval '23 hours' AND now()+interval '25 hours'", [who]);
      const a = await person(), b = await person(), c = await person(), first = await asked(a, b), second = await asked(c, b);
      const refused = await answer(b, "decline", first, door);
      assert.deepEqual([refused.said, refused.body.cooldownApplied, await pauses(a)], [[200, "declined"], door === "profile" ? true : undefined, 1]);
      await w.root.all("ALTER TABLE public.user_interaction_cooldowns ADD CONSTRAINT friend_test_stop CHECK (cooldown_type<>'friend_request') NOT VALID");
      try {
        const alone = await answer(b, "decline", second, door);
        assert.deepEqual([alone.said, alone.body.cooldownApplied, await pauses(c)], [[200, "declined"], door === "profile" ? false : undefined, 0]);
      } finally { await w.root.all("ALTER TABLE public.user_interaction_cooldowns DROP CONSTRAINT friend_test_stop"); }
      assert.deepEqual(await stored(c, b), { requests: ["a:declined"], friends: 0 });
    });

    it(`in the ${door} a request of or to a private profile can be refused and withdrawn`, async () => {
      const a = await person(true), b = await person(), c = await person();
      assert.deepEqual((await answer(b, "decline", await asked(a, b), door)).said, [200, "declined"]);
      assert.deepEqual((await answer(c, "cancel", await asked(c, a), door)).said, [200, "cancelled"]);
    });
  }

  it("following a private profile back does not accept a request that was withdrawn meanwhile", async () => {
    const a = await person(), b = await person(true), id = await asked(b, a);
    const [withdrawn, followed] = await meet(THIS_REQUEST, [id], () => answer(b, "cancel", id), () => follow(a, b));
    assert.deepEqual(withdrawn.said, [200, "cancelled"]);
    assert.deepEqual([followed.status, followed.body.status, followed.body.friendRequest], [201, "outgoing_pending", true], JSON.stringify(followed.body));
    assert.deepEqual(await stored(a, b), { requests: ["a:pending", "b:cancelled"], friends: 0 });
  });

  it("following a private profile does not send a request again that was accepted meanwhile", async () => {
    const a = await person(), b = await person(true);
    const id = await w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status,updated_at) VALUES ($1,$2,'declined',now()-interval '3 days') RETURNING id", [a, b]);
    const other = await w.session("owner");
    await other.all("BEGIN");
    await other.all("UPDATE public.friend_requests SET status='accepted',responded_at=now(),updated_at=now() WHERE id=$1", [id]);
    await other.all("INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3)", [a, b, id]);
    const followed = follow(a, b);
    await waiting(1);
    await other.all("COMMIT");
    assert.equal((await followed).body.status, "friends", JSON.stringify((await followed).body));
    assert.deepEqual(await stored(a, b), { requests: ["a:accepted"], friends: 1 });
  });

  it("following back a private profile that asked makes friends and tells the person who asked", async () => {
    const a = await person(), b = await person(true);
    await asked(b, a);
    assert.deepEqual((await follow(a, b)).said, [200, "friends"]);
    assert.deepEqual([await stored(a, b), await told(b)], [{ requests: ["b:accepted"], friends: 1 }, ["friend_accepted"]]);
  });

  // ── parting and blocking ──────────────────────────────────────────────────

  for (const who of ["the person who had asked", "the other person"] as const) {
    it(`after a friendship ends, ${who} can ask again, is waiting for an answer, and it is announced`, async () => {
      const a = await person(), b = await person();
      await befriended(a, b);
      assert.deepEqual((await unfriend(b, a)).said, [200, "removed"]);
      assert.deepEqual(await stored(a, b), { requests: ["a:cancelled"], friends: 0 });
      // The notice of the first time is past the half hour in which the same thing is not said twice.
      await told(a); await told(b);
      await w.root.all("UPDATE public.notifications SET created_at=created_at-interval '1 day' WHERE user_id IN ($1,$2)", [a, b]);
      const [from, to] = who === "the person who had asked" ? [a, b] : [b, a];
      const again = await ask(from, to);
      assert.equal(again.body.status, "outgoing_pending", JSON.stringify(again.body));
      const id = await requestOf(from, to);
      assert.equal((await told(to)).filter((e) => e === "friend_request").length, from === a ? 2 : 1);
      assert.equal(await w.root.one("SELECT created_at>now()-interval '1 minute' AND responded_at IS NULL FROM public.friend_requests WHERE id=$1", [id]), true, "it is a new question");
      assert.deepEqual((await answer(to, "accept", id)).said, [200, "friends"]);
      assert.equal((await stored(a, b)).friends, 1);
    });
  }

  for (const [door, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`friends who part and befriend each other again ${door} within minutes hear of it both times`, async () => {
      const a = await person(), b = await person(isPrivate);
      for (const time of [1, 2]) {
        assert.equal((await tap(a, b)).body.status, "outgoing_pending");
        assert.deepEqual(await told(b), Array(time).fill("friend_request"));
        assert.deepEqual((await answer(b, "accept", await requestOf(a, b))).said, [200, "friends"]);
        assert.deepEqual(await told(a), Array(time).fill("friend_accepted"));
        assert.deepEqual((await unfriend(b, a)).said, [200, "removed"]);
      }
    });
  }

  for (const [door, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`after a friendship that the other person had asked for, an own older refusal or withdrawal does not silence asking ${door}`, async () => {
      for (const how of ["decline", "cancel"] as const) for (const between of ["nothing", "a request of the other person that was withdrawn"] as const) {
        const a = await person(), b = await person(isPrivate), first = await asked(a, b), which = `${how}, then ${between}`;
        assert.equal((await answer(how === "decline" ? b : a, how, first)).status, 200);
        await befriended(b, a);
        assert.deepEqual((await unfriend(b, a)).said, [200, "removed"]);
        if (between !== "nothing") {
          assert.equal((await ask(b, a)).body.status, "outgoing_pending");
          assert.deepEqual((await answer(b, "cancel", await requestOf(b, a))).said, [200, "cancelled"]);
        }
        // The pause after the refusal is over, and the first request is of another day.
        await w.root.all("DELETE FROM public.user_interaction_cooldowns WHERE user_id=$1", [a]);
        await w.root.all("UPDATE public.friend_requests SET created_at=created_at-interval '1 day' WHERE id=$1", [first]);
        const again = await tap(a, b);
        assert.equal(again.body.status, "outgoing_pending", `${which}: ${JSON.stringify(again.body)}`);
        assert.deepEqual((await told(b)).filter((e) => e === "friend_request"), ["friend_request", "friend_request"], which);
        assert.equal(await w.root.one("SELECT created_at>now()-interval '1 minute' AND responded_at IS NULL FROM public.friend_requests WHERE id=$1", [first]), true, `${which}: it is a new question`);
        // The new question is told once: withdrawn and sent again, it is not.
        assert.deepEqual((await answer(a, "cancel", first)).said, [200, "cancelled"]);
        assert.equal((await tap(a, b)).body.reactivated, true);
        assert.equal((await told(b)).filter((e) => e === "friend_request").length, 2, which);
      }
    });
  }

  it("an accept beside the end of the friendship: the one waits for the other, and the later one stands", async () => {
    // An older server can leave a request open beside a friendship.
    const a = await person(), b = await person(), id = await asked(a, b);
    await w.root.all("INSERT INTO public.user_friendships(user_a,user_b) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid))", [a, b]);
    const [accepted, parted] = await meet(THIS_REQUEST, [id], () => answer(b, "accept", id), () => unfriend(a, b));
    assert.deepEqual([accepted.said, parted.said], [[200, "friends"], [200, "removed"]], JSON.stringify([accepted.body, parted.body]));
    assert.deepEqual(await stored(a, b), { requests: ["a:cancelled"], friends: 0 });
  });

  it("after a friendship ends, a post for friends is closed to the other person", async () => {
    const a = await person(), b = await person();
    await befriended(a, b);
    const post = await w.root.one<string>("INSERT INTO public.posts(author_id,visibility,comments_setting) VALUES ($1,'public','friends') RETURNING id", [a]);
    assert.equal((await call(b, "POST", `/posts/${post}/comments`, { body: "Lovely" })).status, 201);
    await unfriend(a, b);
    const late = await call(b, "POST", `/posts/${post}/comments`, { body: "Again" });
    assert.deepEqual([late.status, late.body.error], [403, "comments_limited"], JSON.stringify(late.body));
  });

  it("a block that lands during an accept leaves neither a friendship nor a request", async () => {
    for (const [blocker, blocked] of [["a", "b"], ["b", "a"]]) {
      const p = { a: await person(), b: await person() } as Record<string, string>, id = await asked(p["a"]!, p["b"]!);
      const [, done] = await meet(THIS_REQUEST, [id], () => answer(p["b"]!, "accept", id), () => block(p[blocker!]!, p[blocked!]!));
      assert.equal(done.body.blocked, true, JSON.stringify(done.body));
      assert.deepEqual(await stored(p["a"]!, p["b"]!), { requests: [], friends: 0 }, `${blocker} blocks`);
    }
  });

  it("an accept, a request and a follow that were allowed before a block came in are refused after it", async () => {
    for (const what of ["accept", "ask", "follow"] as const) {
      const a = await person(), b = await person(what === "follow"), id = what === "accept" ? await asked(a, b) : await w.root.one<string>(
        "INSERT INTO public.friend_requests(requester_id,recipient_id,status,updated_at) VALUES ($1,$2,'cancelled',now()-interval '1 day') RETURNING id", [a, b]);
      const [done, late] = await meet(THIS_REQUEST, [id], () => block(what === "accept" ? a : b, what === "accept" ? b : a),
        () => what === "accept" ? answer(b, "accept", id) : what === "ask" ? ask(a, b) : follow(a, b));
      assert.equal(done.body.blocked, true);
      assert.deepEqual([late.status, late.body.error], [403, "forbidden"], `${what}: ${JSON.stringify(late.body)}`);
      assert.deepEqual(await stored(a, b), { requests: [], friends: 0 }, what);
    }
  });

  it("after a block is lifted both start from nothing, and the pause of the block still holds for the other person", async () => {
    const a = await person(), b = await person();
    await befriended(a, b);
    assert.equal((await block(a, b)).body.blocked, true);
    assert.deepEqual(await stored(a, b), { requests: [], friends: 0 });
    assert.equal((await call(a, "DELETE", `/users/${b}/block`)).status, 200);
    assert.equal((await ask(b, a)).status, 400);
    assert.deepEqual((await ask(a, b)).said, [201, "outgoing_pending"]);
  });

  // ── pauses ────────────────────────────────────────────────────────────────

  const report = (who: string, whom: string, target_type = "user") => call(who, "POST", "/reports", { target_type, target_id: whom, reason_code: "harassment", reason_detail: "Again and again" });
  /** The days until the end of each pause of `who` towards `whom`; null for one without an end. */
  const pausesOf = async (who: string, whom: string) => Object.fromEntries((await w.root.all<{ type: string; days: number | null }>(
    "SELECT cooldown_type AS type, round(extract(epoch FROM expires_at-now())/86400)::int AS days FROM public.user_interaction_cooldowns WHERE user_id=$1 AND target_user_id=$2 ORDER BY 1", [who, whom])).map((r) => [r.type, r.days]));
  const pause = (who: string, whom: string, type: string, days: number | null) => w.root.all(
    "INSERT INTO public.user_interaction_cooldowns(user_id,target_user_id,cooldown_type,expires_at) VALUES ($1,$2,$3,now()+$4*interval '1 day')", [who, whom, type, days]);

  it("a report gives its full pause where an earlier one has run out or ends sooner, and leaves a longer one", async () => {
    for (const target of ["user", "profile"]) {
      for (const [there, then] of [[-1, 90], [1, 90], [120, 120], [null, null]] as const) {
        const a = await person(), b = await person();
        for (const type of ["friend_request", "message_request"]) await pause(b, a, type, there);
        const said = await report(a, b, target);
        assert.deepEqual([said.status, said.body.protectionApplied], [201, true], JSON.stringify(said.body));
        assert.deepEqual(await pausesOf(b, a), { friend_request: then, message_request: then }, `${target}: ${there}`);
        assert.equal((await ask(b, a)).status, 400, `${target}: ${there}`);
      }
    }
  });

  it("a report whose pause cannot be written does not say that it protects", async () => {
    const a = await person(), b = await person();
    await w.root.all("ALTER TABLE public.user_interaction_cooldowns ADD CONSTRAINT friend_test_stop CHECK (cooldown_type<>'message_request') NOT VALID");
    try { assert.deepEqual([(await report(a, b)).body.protectionApplied, await pausesOf(b, a)], [false, {}]); }
    finally { await w.root.all("ALTER TABLE public.user_interaction_cooldowns DROP CONSTRAINT friend_test_stop"); }
  });

  it("a report of oneself in capitals is refused", async () => {
    const a = await person();
    assert.deepEqual((await report(a, a.toUpperCase())).said, [400, "Cannot report yourself"]);
  });

  for (const door of DOORS) {
    it(`a refusal in the ${door} does not shorten the pause of a report, and says that there is one`, async () => {
      for (const [there, then] of [[90, 90], [null, null], [-1, 1]] as const) {
        const a = await person(), b = await person(), id = await asked(a, b);
        if (there === 90) assert.equal((await report(b, a)).body.protectionApplied, true); else await pause(a, b, "friend_request", there);
        const refused = await answer(b, "decline", id, door);
        assert.deepEqual([refused.said, refused.body.cooldownApplied], [[200, "declined"], door === "profile" ? true : undefined]);
        assert.equal((await pausesOf(a, b))["friend_request"], then, String(there));
      }
    });
  }

  it("a block leaves longer pauses, and a pause can still be ended or taken away on purpose", async () => {
    const a = await person(), b = await person();
    await pause(b, a, "friend_request", 120); await pause(b, a, "follow", null); await pause(b, a, "message_request", -1);
    assert.equal((await block(a, b)).body.blocked, true);
    assert.deepEqual(await pausesOf(b, a), { friend_request: 120, follow: null, message_request: 90 });
    await w.root.all("UPDATE public.user_interaction_cooldowns SET expires_at=now() WHERE user_id=$1", [b]);
    assert.deepEqual(await pausesOf(b, a), { friend_request: 0, follow: 0, message_request: 0 });
    await w.root.all("DELETE FROM public.user_interaction_cooldowns WHERE user_id=$1", [b]);
    assert.deepEqual(await pausesOf(b, a), {});
  });

  it("no writer shortens a pause of any kind, also when two write at once", async () => {
    const a = await person(), b = await person(), one = await w.session(), two = await w.session();
    const until = "INSERT INTO public.user_interaction_cooldowns(user_id,target_user_id,cooldown_type,expires_at) VALUES ($1,$2,$3,now()+$4*interval '1 day') ON CONFLICT (user_id,target_user_id,cooldown_type) DO UPDATE SET expires_at=excluded.expires_at";
    for (const type of ["circle_invite", "trip_invite", "nudge"]) {
      await one.all("BEGIN"); await one.all(until, [a, b, type, 90]);
      const late = two.all(until, [a, b, type, 1]);
      await w.waitingOnLock(two.pid); await one.all("COMMIT"); await late;
      assert.equal((await pausesOf(a, b))[type], 90, type);
    }
  });

  // ── a reply that is lost ──────────────────────────────────────────────────

  for (const when of ["stored", "under way"] as const) for (const [door, isPrivate, tap] of [["on a profile", false, ask], ["by following a private profile", true, follow]] as const) {
    it(`asking ${door}: the reply is lost while the request is ${when}, and the other person is told once`, async () => {
      const a = await person(), b = await person(isPrivate);
      lose = { decisions: 1, when };
      assert.deepEqual((await tap(a, b)).said, [201, "outgoing_pending"]);
      assert.deepEqual([await stored(a, b), await told(b)], [{ requests: ["a:pending"], friends: 0 }, ["friend_request"]]);
      assert.equal((await tap(a, b)).body.idempotent, true);
      assert.deepEqual([await told(b), logged], [["friend_request"], []]);
      // They ask each other: the answer to a request can be lost as well.
      lose = { decisions: 1, when };
      const back = await ask(b, a);
      assert.deepEqual([back.said, back.body.autoAccepted], [[200, "friends"], true]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, ["friend_accepted"]]);
    });
  }

  it("a request that was withdrawn and is sent again with a lost reply is not announced again, and one after a friendship is", async () => {
    for (const before of ["withdrawn", "friends"] as const) {
      const a = await person(), b = await person();
      if (before === "withdrawn") await answer(a, "cancel", await asked(a, b));
      else { await befriended(a, b); await unfriend(a, b); }
      await told(b);
      lose = { decisions: 1, when: "stored" };
      const again = await ask(a, b);
      assert.deepEqual([again.said, again.body.reactivated], [[200, "outgoing_pending"], true], before);
      assert.equal((await told(b)).filter((e) => e === "friend_request").length, before === "withdrawn" ? 1 : 2, before);
    }
  });

  it("two taps at once of which one loses its reply store one request and tell once", async () => {
    for (const when of ["stored", "under way"] as const) for (let i = 0; i < 3; i++) {
      const a = await person(), b = await person(), lock = await w.hold(NOTHING_WRITTEN, []);
      lose = { decisions: 1, when };
      const taps = [ask(a, b), ask(a, b)];
      // Lost while it is stored: both wait here. Lost under way: it is asked again, and waits as well.
      try { await waiting(when === "stored" ? 2 : 3); } finally { await lock.release(); }
      const answers = await Promise.all(taps);
      assert.ok(answers.every((r) => r.body.status === "outgoing_pending"), JSON.stringify(answers));
      assert.deepEqual([await stored(a, b), await told(b)], [{ requests: ["a:pending"], friends: 0 }, ["friend_request"]], when);
    }
  });

  it("a late second tap that changes nothing and loses its reply does not tell again", async () => {
    const a = await person(), b = await person(), late = stopNext(), tap = ask(a, b);
    await Promise.race([late.there, tap.then((r) => assert.fail(`the tap was answered without a decision: ${JSON.stringify(r.body)}`))]);
    await asked(a, b);
    for (let i = 0; i < 400 && !(await w.root.one<number>("SELECT count(*)::int FROM public.notifications WHERE user_id=$1", [b])); i++) await new Promise((r) => setTimeout(r, 25));
    lose = { decisions: 1, when: "stored" };
    late.go();
    assert.equal((await tap).body.status, "outgoing_pending");
    assert.deepEqual([await stored(a, b), await told(b)], [{ requests: ["a:pending"], friends: 0 }, ["friend_request"]]);
  });

  for (const when of ["stored", "under way"] as const) for (const door of DOORS) {
    it(`answers in the ${door} whose reply is lost while they are ${when} are told as what they are`, async () => {
      const a = await person(), b = await person();
      let id = await asked(a, b);
      lose = { decisions: 1, when };
      assert.deepEqual((await answer(b, "accept", id, door)).said, [200, "friends"]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, ["friend_accepted"]]);
      await unfriend(a, b);
      id = await asked(b, a).catch(() => requestOf(b, a));
      lose = { decisions: 1, when };
      assert.deepEqual((await answer(b, "cancel", id, door)).said, [200, "cancelled"]);
      await ask(b, a);
      lose = { decisions: 1, when };
      const refused = await answer(a, "decline", id, door);
      assert.deepEqual([refused.said, refused.body.cooldownApplied, logged], [[200, "declined"], door === "profile" ? true : undefined, []]);
      assert.equal((await pausesOf(b, a))["friend_request"], 1);
    });

    it(`an accept in the ${door} beside an older friendship whose reply is lost while it is ${when} tells nobody that they are friends`, async () => {
      const a = await person(), b = await person(), id = await asked(a, b);
      await w.root.all("INSERT INTO public.user_friendships(user_a,user_b) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid))", [a, b]);
      lose = { decisions: 1, when };
      assert.deepEqual((await answer(b, "accept", id, door)).said, [200, "friends"]);
      assert.deepEqual([await stored(a, b), await told(a)], [{ requests: ["a:accepted"], friends: 1 }, []]);
    });
  }

  it("an empty reply is a lost one", async () => {
    const a = await person(), b = await person();
    lose = { decisions: 1, when: "stored, and empty" };
    assert.deepEqual((await ask(a, b)).said, [201, "outgoing_pending"]);
    assert.deepEqual([await told(b), logged], [["friend_request"], []]);
    lose = { decisions: 2, when: "stored, and empty", reads: true };
    const unknown = await answer(b, "accept", await requestOf(a, b));
    assert.deepEqual([unknown.status, logged.filter((words) => /nothing stored/.test(words))], [503, []]);
  });

  it("while nobody can say what is stored, neither the answer nor the log claims to know", async () => {
    const [a, b, c, d, e, secret] = [await person(), await person(), await person(), await person(), await person(), await person(true)];
    const [one, two, three] = [await asked(a, b), await asked(c, b), await asked(d, b)];
    lose = { decisions: 5, when: "stored", reads: true };
    const answers = await Promise.all([ask(e, a), follow(e, secret), answer(b, "accept", one), answer(b, "decline", two, "inbox"), answer(d, "cancel", three)]);
    for (const said of answers) {
      assert.deepEqual([said.status, said.body.error], [503, "degraded_unavailable"], JSON.stringify(said.body));
      assert.match(said.body.message, /may or may not/);
    }
    assert.deepEqual([logged.length, logged.filter((words) => /nothing stored/.test(words))], [5, []]);
  });

  // ── numbers in capitals ───────────────────────────────────────────────────

  it("a person's number in capitals is the same person, for the caller and for somebody else", async () => {
    const a = await person(), A = a.toUpperCase();
    for (const [method, path] of [["POST", "friend-request"], ["POST", "follow"], ["DELETE", "follow"], ["POST", "block"], ["DELETE", "block"]] as const) {
      assert.equal((await call(a, method, `/users/${A}/${path}`)).status, 400, `${method} ${path} of oneself`);
    }
    assert.equal((await call(a, "GET", `/users/${A}/friend-status`)).body.status, "self");
    assert.equal((await unfriend(a, A)).status, 400);
    const b = await person(), B = b.toUpperCase(), p = await person(true);
    assert.deepEqual((await ask(a, B)).said, [201, "outgoing_pending"]);
    const id = await requestOf(a, b);
    assert.deepEqual((await answer(b, "accept", id.toUpperCase())).said, [200, "friends"]);
    assert.deepEqual((await call(a, "GET", `/users/${B}/friend-status`)).body.status, "friends");
    assert.deepEqual(await told(a), ["friend_accepted"]);
    assert.equal((await unfriend(b, A)).status, 200);
    assert.equal((await ask(a, B)).body.requestId, id);
    lose = { decisions: 1, when: "stored" };
    assert.deepEqual((await answer(b, "accept", id.toUpperCase(), "inbox")).said, [200, "friends"]);
    assert.equal((await unfriend(b, A)).status, 200);
    assert.deepEqual((await follow(a, p.toUpperCase())).said, [201, "outgoing_pending"]);
    assert.equal((await follow(a, B)).status, 201);
    assert.equal((await call(a, "GET", `/users/${B}/follow-status`)).body.isFollowing, true);
    assert.equal((await call(a, "DELETE", `/users/${B}/follow`)).body.following, false);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.user_follows WHERE follower_id=$1", [a]), 0);
    const blocked = await block(b, A);
    assert.deepEqual([blocked.body.blocked, blocked.body.cleanup], [true, { complete: true }]);
    for (const go of [ask, follow]) assert.equal((await go(a, B)).status, 403);
    assert.equal((await call(b, "GET", `/users/${A}/block-status`)).body.iBlocked, true);
    assert.equal((await call(b, "DELETE", `/users/${A}/block`)).status, 200);
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.blocks WHERE blocker_id=$1", [b]), 0);
  });

  it("without the function nothing is stored, and the answer says to try again", async () => { // last: it takes 4469 away
    const a = await person(), b = await person(), c = await person(true), id = await asked(a, b);
    for (const sql of [...ABOVE, BACK]) await w.script(sql);
    for (const r of [await ask(b, c), await follow(b, c), await answer(b, "accept", id), await answer(b, "decline", id, "inbox"), await answer(a, "cancel", id)]) {
      assert.deepEqual([r.status, typeof r.body.message], [r.status === 503 ? 503 : 500, "string"], JSON.stringify(r.body));
    }
    assert.deepEqual([await stored(a, b), await stored(b, c)], [{ requests: ["a:pending"], friends: 0 }, { requests: [], friends: 0 }]);
  });
});

describe("4469 on a database with people in it", { skip: !HAVE_DB }, () => {
  let w: World;
  before(async () => {
    w = await bookingOwnerWorld("friend_rows");
    if (await installed(w)) for (const sql of [...ABOVE, BACK]) await w.script(sql);
  });
  afterEach(async () => { await w?.sweep(); }); // a case that fails leaves no transaction open for the next one
  after(async () => { await w?.close(); });
  const stored = (a: string, b: string) => storedIn(w, a, b);
  const pair = async () => [await newPerson(w), await newPerson(w)] as const;
  const row = (from: string, to: string, status: string, changed: string | null, made = "2026-01-01") =>
    w.root.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id,status,created_at,updated_at) VALUES ($1,$2,$3,$4,$5) RETURNING id", [from, to, status, made, changed]);
  const friendsBy = (a: string, b: string, request: string | null) =>
    w.root.all("INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id,created_at) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3,'2026-02-01')", [a, b, request]);
  const everything = async () => JSON.stringify([await w.root.all("SELECT * FROM public.friend_requests ORDER BY id"), await w.root.all("SELECT * FROM public.user_friendships ORDER BY user_a,user_b")]);
  let lost: readonly [string, string];

  it("rows in every state: nobody is made a friend, nobody loses a friend except across a block, and the later word stands", async () => {
    const twice = await pair(), friendsTwice = await pair(), refusedLast = await pair(), askedAgain = await pair(), crossed = await pair(), friendsOpen = await pair(),
      seeded = await pair(), blocked = await pair(), untouched = await pair(), undated = await pair(), both = await pair(),
      turned = await pair(), turnedTwice = await pair(), turnedBlocked = await pair();
    lost = await pair();
    await row(...twice, "pending", null, "2026-01-01"); const later = await row(...twice, "pending", null, "2026-01-02");
    const first = await row(...friendsTwice, "accepted", "2026-02-01"); await friendsBy(...friendsTwice, first); await row(...friendsTwice, "pending", "2026-03-01");
    await row(...refusedLast, "pending", null); await row(...refusedLast, "declined", "2026-02-01");
    await row(...askedAgain, "accepted", "2026-02-01"); const open = await row(...askedAgain, "pending", null, "2026-03-01");
    await row(...crossed, "pending", null); await row(crossed[1], crossed[0], "pending", null);
    const wrong = await row(...friendsOpen, "pending", "2026-03-01"); await friendsBy(...friendsOpen, wrong);
    await friendsBy(...seeded, null);
    await friendsBy(...blocked, await row(...blocked, "accepted", "2026-02-01")); await row(blocked[1], blocked[0], "pending", null);
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($2,$1)", [...blocked]);
    await row(...untouched, "declined", "2026-02-01");
    await row(...undated, "declined", null); await row(...undated, "declined", null);
    const named = await row(...both, "accepted", "2026-02-01"), twin = await row(...both, "accepted", "2026-03-01"); await friendsBy(...both, named);
    await row(...lost, "accepted", "2026-02-01");
    // The server sorted the two as text, so a number in capitals could store them the other way round.
    const otherWay = (a: string, b: string, request: string | null, since: string) =>
      w.root.all("INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id,created_at) VALUES (greatest($1::uuid,$2::uuid),least($1::uuid,$2::uuid),$3,$4)", [a, b, request, since]);
    await otherWay(...turned, await row(...turned, "accepted", "2026-02-01"), "2026-02-01");
    const older = await row(...turnedTwice, "accepted", "2026-01-15"); await friendsBy(...turnedTwice, null); await otherWay(...turnedTwice, older, "2026-01-15");
    await otherWay(...turnedBlocked, await row(...turnedBlocked, "accepted", "2026-02-01"), "2026-02-01");
    await w.root.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)", [...turnedBlocked]);
    const pairs = () => w.root.one<number>("SELECT count(DISTINCT (least(user_a,user_b),greatest(user_a,user_b)))::int FROM public.user_friendships");
    const kept = await pairs();

    await w.script(DECIDE);

    assert.deepEqual(await Promise.all([twice, friendsTwice, refusedLast, askedAgain, crossed, friendsOpen, seeded, blocked, untouched, undated, both, lost, turned, turnedTwice, turnedBlocked].map(([a, b]) => stored(a, b))), [
      { requests: ["a:pending"], friends: 0 }, { requests: ["a:accepted"], friends: 1 }, { requests: ["a:declined"], friends: 0 }, { requests: ["a:pending"], friends: 0 },
      { requests: ["a:pending", "b:pending"], friends: 0 }, { requests: ["a:accepted"], friends: 1 }, { requests: [], friends: 1 }, { requests: [], friends: 0 },
      { requests: ["a:declined"], friends: 0 }, { requests: ["a:declined"], friends: 0 }, { requests: ["a:accepted"], friends: 1 }, { requests: ["a:cancelled"], friends: 0 },
      { requests: ["a:accepted"], friends: 1 }, { requests: ["a:accepted"], friends: 1 }, { requests: [], friends: 0 }]);
    assert.equal(await pairs(), kept - 2, "only the two friendships across a block went");
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.user_friendships WHERE user_a>=user_b"), 0, "each is stored one way");
    assert.deepEqual(await w.root.all("SELECT accepted_request_id AS id, created_at='2026-01-15' AS since FROM public.user_friendships WHERE $1 IN (user_a,user_b)", [turnedTwice[0]]), [{ id: older, since: true }], "the request and the earlier date are kept");
    assert.deepEqual(await w.root.all("SELECT id FROM public.friend_requests WHERE id=ANY($1) ORDER BY id", [[later, first, open, named, twin]]), [later, first, open, named].sort().map((id) => ({ id })));
    assert.equal(await w.root.one("SELECT count(*)::int FROM public.user_friendships f WHERE accepted_request_id IS NOT NULL AND NOT EXISTS (SELECT FROM public.friend_requests r WHERE r.id=f.accepted_request_id)"), 0);
    await assert.rejects(row(...untouched, "pending", null), /friend_requests_one_per_direction/);
  });

  it("a second run changes nothing", async () => {
    const before = await everything();
    await w.script(DECIDE);
    assert.equal(await everything(), before);
  });

  it("whoever lost an accept can ask again, and it counts as a new question", async () => {
    const [a, b] = lost;
    const seen = (await w.root.all("SELECT status,updated_at::text AS at FROM public.friend_requests WHERE requester_id=$1", [a]))[0]!;
    const said = await w.root.one("SELECT public.friend_request_decide($1,$2,'ask',NULL,$3,$4::timestamptz)", [a, b, seen["status"], seen["at"]]);
    assert.deepEqual([said.result, said.how, said.changed], ["pending", "anew", true]);
  });

  it("a friendship that ended before the file: the other person's older request is over with it, a later one is not", async () => {
    // What the server from before left: b's request accepted, no friendship, and a request of a from before or after that.
    for (const status of ["declined", "cancelled"]) for (const [when, how] of [["2026-01-15", "anew"], ["2026-03-01", "again"]] as const) {
      const [a, b] = await pair();
      await w.root.all("UPDATE public.friend_requests SET responded_at=updated_at WHERE id=$1", [await row(a, b, status, when)]);
      const accepted = await row(b, a, "pending", null, "2026-02-01");
      await w.root.all("UPDATE public.friend_requests SET status='accepted',responded_at='2026-02-01',updated_at='2026-02-01' WHERE id=$1", [accepted]);
      await w.script(DECIDE);
      const seen = (await w.root.all("SELECT status,updated_at::text AS at FROM public.friend_requests WHERE requester_id=$1", [a]))[0]!;
      const said = await w.root.one("SELECT public.friend_request_decide($1,$2,'ask',NULL,$3,$4::timestamptz)", [a, b, seen["status"], seen["at"]]);
      assert.deepEqual([said.result, said.how, said.changed], ["pending", how, true], `${status} ${when}`);
    }
    const before = await everything();
    await w.script(DECIDE);
    assert.equal(await everything(), before);
  });

  it("the server that runs while it is applied: its writes work, its second tap is refused, and its unfriend leaves both free", async () => {
    const [a, b] = await pair(), old = await w.session(), id = randomUUID();
    await old.all("INSERT INTO public.friend_requests(id,requester_id,recipient_id) VALUES ($1,$2,$3)", [id, a, b]);
    await assert.rejects(old.all("INSERT INTO public.friend_requests(requester_id,recipient_id) VALUES ($1,$2)", [a, b]), /friend_requests_one_per_direction/);
    await old.all("UPDATE public.friend_requests SET status='accepted',responded_at=now(),updated_at=now() WHERE id=$1 AND status='pending'", [id]);
    await old.all("INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id,created_at) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3,now())", [a, b, id]);
    await old.all("DELETE FROM public.user_friendships WHERE user_a=least($1::uuid,$2::uuid) AND user_b=greatest($1::uuid,$2::uuid)", [a, b]);
    assert.deepEqual(await stored(a, b), { requests: ["a:cancelled"], friends: 0 });
    await old.all("INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [a, b]);
    assert.deepEqual(await stored(a, b), { requests: [], friends: 0 });
  });

  it("an accept of the server that runs, in its separate steps beside a block, makes nobody friends across it", async () => {
    const befriend = "INSERT INTO public.user_friendships(user_a,user_b,accepted_request_id,created_at) VALUES (least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$3,now()) ON CONFLICT (user_a,user_b) DO UPDATE SET user_a=excluded.user_a,user_b=excluded.user_b,accepted_request_id=excluded.accepted_request_id,created_at=excluded.created_at";
    const block = "INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ($1,$2)";
    for (const when of ["stored before the friendship", "open while the friendship comes", "waiting for the friendship"] as const) {
      const [a, b] = await pair(), old = await w.session(), other = await w.session();
      const id = await old.one<string>("INSERT INTO public.friend_requests(requester_id,recipient_id) VALUES ($1,$2) RETURNING id", [a, b]);
      await old.all("UPDATE public.friend_requests SET status='accepted',responded_at=now(),updated_at=now() WHERE id=$1 AND status='pending'", [id]);
      if (when === "waiting for the friendship") {
        await old.all("BEGIN"); await old.all(befriend, [a, b, id]);
        const blocked = other.all(block, [b, a]);
        await w.waitingOnLock(other.pid); await old.all("COMMIT"); await blocked;
      } else if (when === "open while the friendship comes") {
        await other.all("BEGIN"); await other.all(block, [b, a]);
        const refused = assert.rejects(old.all(befriend, [a, b, id]), /friendship cannot be stored/);
        await w.waitingOnLock(old.pid); await other.all("COMMIT"); await refused;
      } else {
        await other.all(block, [b, a]);
        await assert.rejects(old.all(befriend, [a, b, id]), /friendship cannot be stored/);
      }
      assert.deepEqual(await stored(a, b), { requests: [], friends: 0 }, when);
      await other.all("DELETE FROM public.blocks WHERE blocker_id=$1", [b]);
      assert.equal((await old.one("SELECT public.friend_request_decide($1,$2,'ask')", [b, a])).result, "pending", `${when}: they start from nothing after it`);
    }
  });

  it("whether two people are friends is read after an end of the friendship that came first", async () => {
    const [a, b] = await pair(), old = await w.session(), server = await w.session();
    await friendsBy(a, b, await row(a, b, "accepted", "2026-02-01"));
    await old.all("BEGIN");
    await old.all("DELETE FROM public.user_friendships WHERE $1 IN (user_a,user_b)", [a]);
    const asked = server.one("SELECT public.friend_request_decide($1,$2,'ask')", [b, a]);
    await w.waitingOnLock(server.pid);
    await old.all("COMMIT");
    assert.equal((await asked).result, "pending");
    assert.deepEqual(await stored(a, b), { requests: ["a:cancelled", "b:pending"], friends: 0 });
  });

  it("a friendship is stored one way, however it comes", async () => {
    const [a, b] = await pair(), old = await w.session();
    for (const since of ["2026-01-01", "2026-01-02"]) await old.all(`INSERT INTO public.user_friendships(user_a,user_b,created_at) VALUES (greatest($1::uuid,$2::uuid),least($1::uuid,$2::uuid),$3)
      ON CONFLICT (user_a,user_b) DO UPDATE SET created_at=excluded.created_at`, [a, b, since]);
    assert.deepEqual(await w.root.all("SELECT user_a<user_b AS sorted FROM public.user_friendships WHERE $1 IN (user_a,user_b)", [a]), [{ sorted: true }]);
  });

  it("only the server decides, and only about two people", async () => {
    const [a, b] = await pair(), server = await w.session();
    for (const role of ["anon", "authenticated"]) {
      const s = await w.session("owner");
      await s.all(`SET ROLE ${role}`);
      await assert.rejects(s.all("SELECT public.friend_request_decide($1,$2,'ask')", [a, b]), /permission denied/, role);
    }
    await assert.rejects(server.all("SELECT public.friend_request_decide($1,$1,'ask')", [a]), /two people/);
    await assert.rejects(server.all("SELECT public.friend_request_decide($1,$2,'befriend')", [a, b]), /two people/);
    const id = (await server.one("SELECT public.friend_request_decide($1,$2,'ask')", [a, b])).request, c = await newPerson(w);
    for (const [who, whom, what] of [[a, b, "accept"], [b, a, "cancel"], [c, a, "accept"], [a, c, "cancel"]]) {
      assert.equal((await server.one("SELECT public.friend_request_decide($1,$2,$3,$4)", [who, whom, what, id])).result, "not_found", `${what} by somebody else`);
    }
    for (const [who, whom, what] of [[b, a, "accept"], [b, a, "decline"], [a, b, "cancel"]]) {
      for (const number of [randomUUID(), null]) assert.equal((await server.one("SELECT public.friend_request_decide($1,$2,$3,$4)", [who, whom, what, number])).result, "not_found", `${what} with another number`);
    }
    assert.deepEqual(await stored(a, b), { requests: ["a:pending"], friends: 0 });
  });

  it("it refuses a text it does not know, and so does the way back", async () => {
    for (const name of ["friend_request_decide", "friend_pair_blocked", "friend_pair_joined", "friend_pair_parted", "interaction_pause_kept"]) {
      const text = await w.root.one<string>("SELECT pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname=$1", [name]);
      await w.root.all(text.replace("BEGIN", "BEGIN -- another text"));
      for (const sql of [DECIDE, BACK]) {
        const s = await w.session("owner");
        await assert.rejects(s.client.query(sql), /4469.*(not a text|not the text)/, name);
        await s.end();
      }
      await w.root.all(text);
    }
    await w.script(DECIDE);
  });

  it("the way back leaves the rows and is refused a second time; the file can be applied again", async () => {
    const before = await everything();
    await w.script(BACK);
    assert.deepEqual([await installed(w), await w.root.one("SELECT to_regclass('public.friend_requests_one_per_direction') IS NULL"), await everything()], [false, true, before]);
    assert.equal(await w.root.one("SELECT (SELECT count(*) FROM pg_proc WHERE proname ~ '^(friend_pair_|interaction_pause_)')+(SELECT count(*) FROM pg_trigger WHERE tgname ~ '^(friend_pair_|interaction_pause_)')"), "0", "nothing of it is left");
    const s = await w.session("owner");
    await assert.rejects(s.client.query(BACK), /not installed/);
    await w.script(DECIDE);
    assert.deepEqual([await installed(w), await everything()], [true, before]);
  });
});
