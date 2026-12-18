/**
 * Recovery of the Roam assisted-offer release: the host's one call that seats,
 * as approved parties, the early backup tickets travelers filed beforehand.
 * Real PostgreSQL sessions and the installed owner, roam_recovery_action.
 *
 * Every test ends on the same facts: at most one party per traveler, no more
 * seats than the release decided, and the release first recorded is the one
 * every later call returns. docs/qualification/booking-recovery/ holds the
 * interruption table these tests print.
 */
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { releaseWorld, type Backup, type ReleaseWorld } from "./bookingOwnerReleaseWorld.ts";

type Json = Record<string, any>;

describe("Roam assisted-offer release recovery", { skip: !HAVE_DB }, () => {
  let w: World, r: ReleaseWorld;
  before(async () => { w = await bookingOwnerWorld("release"); r = await releaseWorld(w); });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await w?.close(); });

  /** The key the release takes for each traveler, in filing order, before it decides their ticket. */
  const travelerKey = "SELECT pg_advisory_xact_lock(hashtextextended($1::text,4059))";
  const RELEASE = "SELECT public.roam_recovery_action($1,'release',$2)";
  const releaseArgs = (b: Backup) => [b.host, { outing: b.target, checkpoint: 1, grant: b.grant, accepted: b.filed, reviewed: b.filed }];
  const outcomes = (result: Json) => (result.release as Json[]).map((c) => c.outcome as string);

  /** The facts no interruption may change. `seated` names, per traveler, whether the release seated them. */
  async function settled(b: Backup, seated: boolean[] | null) {
    const d = await b.durable();
    const mine = d.parties.filter((p) => b.tokens.includes(p.request));
    assert.equal(new Set(d.parties.map((p) => p.booker)).size, d.parties.length, "one party per traveler");
    if (!seated) {
      assert.deepEqual([d.result, mine, d.seats], [null, [], 0], "no release is recorded and nobody is seated");
    } else {
      assert.deepEqual(outcomes(d.result!).map((o) => o === "approved"), seated.slice(0, b.filed.length), "the recorded release is the release");
      assert.deepEqual(mine.map((p) => p.request).sort(), b.tokens.filter((_t, i) => seated[i]).sort(), "exactly the tickets it approved hold a party");
      for (const p of mine) assert.equal(p.party, b.sizes[b.tokens.indexOf(p.request)], "at the size the traveler filed");
    }
    assert.ok(d.seats <= d.capacity);
    return d;
  }

  it("one release seats each accepted ticket once, and every replay returns that release", async () => {
    const b = await r.backup();
    await settled(b, null);
    const done = await b.release();
    assert.deepEqual(done, { release: b.tokens.map((token) => ({ token, outcome: "approved" })) });
    let d = await settled(b, [true, true]);
    assert.deepEqual([d.seats, d.tickets, d.parties.map((p) => p.state)], [3, ["approved", "approved"], ["approved", "approved"]]);

    // The same release again, from another session, with another selection, and from the travelers' side.
    assert.deepEqual(await b.release(await w.session()), done);
    assert.deepEqual(await b.release(r.service, { accepted: [] }), done, "a later selection cannot change a recorded release");
    for (const [i, t] of b.travelers.entries()) {
      assert.deepEqual(await b.status(i), { outcome: "filed", party: b.sizes[i], current: "approved", token: b.tokens[i] });
      assert.equal((await b.recovery(t, "file", { token: b.tokens[i] })).current, "approved");
    }
    d = await settled(b, [true, true]);
    assert.equal(d.seats, 3);

    // A traveler leaves by their own withdrawal. No replay of the release seats them again.
    const key = randomUUID();
    const withdraw = () => b.command(b.target, b.travelers[0]!, { action: "withdraw", requestId: b.tokens[0] }, key);
    const gone = await withdraw();
    assert.equal(gone.outcome, "withdrawn", JSON.stringify(gone));
    assert.deepEqual(await withdraw(), gone);
    assert.deepEqual(await b.release(), done);
    d = await b.durable();
    assert.deepEqual([d.seats, d.parties.map((p) => p.state).sort()], [1, ["approved", "withdrawn"]]);
  });

  it("only the host can release, and only the tickets the host reviewed", async () => {
    const b = await r.backup();
    for (const actor of [b.outsider, b.travelers[0]!, b.occupier])
      assert.deepEqual(await b.release(r.service, { actor }), { error: "not_found" });
    assert.deepEqual(await b.release(r.service, { reviewed: [b.tokens[0]!] }), { error: "queue_changed" }, "a filed ticket the host did not see");
    assert.deepEqual(await b.release(r.service, { reviewed: [...b.tokens, randomUUID()] }), { error: "queue_changed" }, "a reviewed ticket that is not filed");
    assert.deepEqual(await b.release(r.service, { accepted: [...b.tokens, randomUUID()] }), { error: "queue_changed" }, "an accepted ticket the host did not review");
    await settled(b, null);
    // The host may decline: a declined ticket is decided once, like an approved one.
    const done = await b.release(r.service, { accepted: [b.tokens[1]!] });
    assert.deepEqual(outcomes(done), ["declined", "approved"]);
    assert.deepEqual(await b.release(), done);
    const d = await settled(b, [false, true]);
    assert.deepEqual([d.seats, d.tickets], [1, ["declined", "approved"]]);
  });

  it("two releases at once: one decides, the other waits and returns the same release", async () => {
    const b = await r.backup();
    const x = await w.session(), y = await w.session();
    const second = await w.hold(travelerKey, [b.travelers[1]]);
    const one = b.release(x);
    await w.waitingOnLock(x.pid);
    const two = b.release(y);
    await w.waitingTogether(x.pid, y.pid);
    await settled(b, null);
    await second.release();
    const [first, other] = await Promise.all([one, two]);
    assert.deepEqual(outcomes(first), ["approved", "approved"]);
    assert.deepEqual(other, first);
    assert.equal((await settled(b, [true, true])).seats, 3);
  });

  it("a traveler withdraws consent while the release waits for them: they are not seated, and consenting again does not seat them", async () => {
    const b = await r.backup();
    const traveler = await w.session(), x = await w.session();
    await traveler.all("BEGIN");
    assert.deepEqual(await b.recovery(b.travelers[1]!, "consent", { lane: "early", enabled: false }, traveler), { enabled: false });
    const release = b.release(x);
    await w.waitingOnLock(x.pid);
    await traveler.all("COMMIT");
    const done = await release;
    assert.deepEqual(outcomes(done), ["approved", "unavailable"]);
    let d = await settled(b, [true, false]);
    assert.deepEqual([d.seats, d.tickets], [2, ["approved", "revoked"]]);
    // The withdrawn ticket stays withdrawn. A new consent is for future tickets only.
    assert.deepEqual(await b.recovery(b.travelers[1]!, "consent", { lane: "early", enabled: true }), { enabled: true });
    assert.deepEqual(await b.release(), done);
    assert.equal((await b.status(1)).current, "revoked");
    d = await settled(b, [true, false]);
    assert.equal(d.seats, 2);
  });

  it("consent withdrawn behind a running release: the seat the release gave stands until the traveler withdraws it", async () => {
    const b = await r.backup();
    const traveler = await w.session(), x = await w.session();
    const second = await w.hold(travelerKey, [b.travelers[1]]);
    const release = b.release(x);
    await w.waitingOnLock(x.pid);
    // The first traveler's ticket is decided inside the release. Their withdrawal queues behind it.
    const withdrawn = b.recovery(b.travelers[0]!, "consent", { lane: "early", enabled: false }, traveler);
    await w.waitingTogether(x.pid, traveler.pid);
    await second.release();
    assert.deepEqual(outcomes(await release), ["approved", "approved"]);
    assert.deepEqual(await withdrawn, { enabled: false });
    const d = await settled(b, [true, true]);
    assert.deepEqual([d.seats, d.tickets], [3, ["approved", "approved"]]);
    assert.equal((await b.status(0)).current, "approved");
    const gone = await b.command(b.target, b.travelers[0]!, { action: "withdraw", requestId: b.tokens[0] });
    assert.equal(gone.outcome, "withdrawn", JSON.stringify(gone));
    assert.equal((await b.durable()).seats, 1);
  });

  it("the reply to a committed release is lost to a dead connection: the host's retry returns the recorded release", async () => {
    const b = await r.backup();
    await w.replyLost(await w.session(), RELEASE, releaseArgs(b));
    const d = await settled(b, [true, true]);
    assert.equal(d.seats, 3);
    assert.deepEqual(await b.release(await w.session()), d.result);
    assert.equal((await settled(b, [true, true])).seats, 3);
  });

  it("the session is killed inside the release, after the first traveler was seated: nothing survives, and the retry seats each once", async () => {
    const b = await r.backup();
    const x = await w.session();
    const second = await w.hold(travelerKey, [b.travelers[1]]);
    const release = b.release(x); release.catch(() => {});
    await w.waitingOnLock(x.pid);
    await w.kill(x.pid);
    await second.release();
    await assert.rejects(release, /terminat|Connection/i);
    const d = await settled(b, null);
    assert.deepEqual(d.tickets, ["filed", "filed"]);
    assert.deepEqual(outcomes(await b.release()), ["approved", "approved"]);
    assert.equal((await settled(b, [true, true])).seats, 3);
  });

  it("every interruption leaves a durable state the host's retry finishes from", async () => {
    const points: Array<{ at: string; cut: (b: Backup) => Promise<void>; left: [recorded: boolean, tickets: string[], seats: number] }> = [
      { at: "R0 before the release is sent", cut: async () => {}, left: [false, ["filed", "filed"], 0] },
      { at: "R1 session killed inside the release, one traveler seated", left: [false, ["filed", "filed"], 0], cut: async (b) => {
        const x = await w.session(), second = await w.hold(travelerKey, [b.travelers[1]]);
        const run = b.release(x); run.catch(() => {});
        await w.waitingOnLock(x.pid); await w.kill(x.pid); await second.release(); await assert.rejects(run);
      } },
      { at: "R2 release committed, reply lost", cut: async (b) => { await w.replyLost(await w.session(), RELEASE, releaseArgs(b)); }, left: [true, ["approved", "approved"], 3] },
    ];
    for (const p of points) {
      const b = await r.backup();
      await p.cut(b);
      const d = await b.durable();
      assert.deepEqual([d.result !== null, d.tickets, d.seats], p.left, p.at);
      await settled(b, d.result ? [true, true] : null);
      console.log(`# release interruption | ${p.at} | release ${d.result ? "recorded on the grant" : "none"} | tickets ${d.tickets.join(",")} | parties ${d.parties.length} | seats ${d.seats}`);
      const done = await b.release(await w.session());
      assert.deepEqual(outcomes(done), ["approved", "approved"], p.at);
      if (d.result) assert.deepEqual(done, d.result, p.at);
      const end = await settled(b, [true, true]);
      assert.deepEqual([end.seats, end.parties.length], [3, 2], p.at);
    }
  });

  it("a ticket filed behind a running release is refused: no ticket is left filed without a decision", async () => {
    const b = await r.backup({ parties: [2, 1, 1], unfiled: 1 });
    const late = await w.session(), x = await w.session();
    const second = await w.hold(travelerKey, [b.travelers[1]]);
    const release = b.release(x);
    await w.waitingOnLock(x.pid);
    const file = b.recovery(b.travelers[2]!, "file", { token: b.tokens[2] }, late);
    await w.waitingTogether(x.pid, late.pid);
    await second.release();
    assert.deepEqual(outcomes(await release), ["approved", "approved"]);
    assert.deepEqual(await file, { error: "offer_unavailable" });
    const d = await settled(b, [true, true, false]);
    assert.deepEqual([d.seats, d.tickets], [3, ["approved", "approved", "shown"]]);
  });

  it("what the host reviewed has changed: a moved meeting, a withdrawn grant or a closed window releases nobody", async () => {
    const moved = await r.backup();
    const move = await moved.command(moved.target, moved.host, { action: "move", meeting: "Side door", meetUntil: new Date(Date.now() + 2900_000).toISOString() });
    assert.deepEqual([move.outcome, move.checkpoint], ["moved", 2], JSON.stringify(move));
    assert.deepEqual(await moved.release(), { error: "review_selection_again" });
    assert.deepEqual(await moved.release(r.service, { checkpoint: 2 }), { error: "not_found" }, "the grant was for the earlier meeting");
    await settled(moved, null);
    assert.equal((await moved.status(0)).current, "expired");

    const revoked = await r.backup();
    assert.deepEqual(await revoked.recovery(revoked.host, "revoke_grant", { outing: revoked.target, checkpoint: 1, grant: revoked.grant }), { outcome: "revoked" });
    assert.deepEqual(await revoked.release(), { error: "not_found" });
    await settled(revoked, null);
    assert.equal((await revoked.status(0)).current, "expired");

    const closed = await r.backup();
    await w.root.all("UPDATE public.roam_assistance_grants SET release_until=clock_timestamp()-interval '1 second' WHERE id=$1", [closed.grant]);
    assert.deepEqual(await closed.release(), { error: "outside_release" });
    await settled(closed, null);
  });

  it("a recorded release survives a later change: the seats stand, and the host's replay is refused rather than repeated", async () => {
    const b = await r.backup();
    const done = await b.release();
    assert.deepEqual(outcomes(done), ["approved", "approved"]);
    assert.deepEqual(await b.recovery(b.host, "revoke_grant", { outing: b.target, checkpoint: 1, grant: b.grant }), { outcome: "revoked" });
    assert.deepEqual(await b.release(), { error: "not_found" });
    const d = await b.durable();
    assert.deepEqual([d.result, d.seats, d.tickets, d.parties.map((p) => p.state)], [done, 3, ["approved", "approved"], ["approved", "approved"]]);
    assert.equal((await b.status(0)).current, "approved", "the traveler still reads the seat");
  });

  it("the release never seats past the room it protects, and never over a request the traveler made themself", async () => {
    // Two places stay free for the host's own queue: of four, the release may fill two.
    const tight = await r.backup({ capacity: 4 });
    assert.deepEqual(outcomes(await tight.release()), ["approved", "unavailable"]);
    let d = await settled(tight, [true, false]);
    assert.deepEqual([d.seats, d.tickets], [2, ["approved", "unavailable"]]);
    assert.deepEqual(outcomes(await tight.release()), ["approved", "unavailable"]);

    // A traveler who asks directly after filing supersedes their own ticket. The host's review is then
    // out of date, and the release they confirm afterwards leaves that traveler's own request alone.
    const b = await r.backup();
    const direct = await b.request(b.travelers[1]!, b.target, 1);
    assert.equal(direct.outcome, "pending", JSON.stringify(direct));
    assert.deepEqual(await b.release(), { error: "queue_changed" });
    assert.deepEqual((await b.durable()).tickets, ["filed", "superseded"]);
    const done = await b.release(r.service, { accepted: [b.tokens[0]!], reviewed: [b.tokens[0]!] });
    assert.deepEqual(done, { release: [{ token: b.tokens[0], outcome: "approved" }] });
    d = await b.durable();
    assert.equal(new Set(d.parties.map((p) => p.booker)).size, d.parties.length, "one party per traveler");
    assert.deepEqual(d.parties.find((p) => p.booker === b.travelers[1]), { booker: b.travelers[1], request: direct.requestId, state: "pending", party: 1 }, "their own request is the party that stands");
    assert.deepEqual([d.seats, d.tickets], [2, ["approved", "superseded"]]);
  });
});
