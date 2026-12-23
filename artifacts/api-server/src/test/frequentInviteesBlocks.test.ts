/**
 * Nobody across a block is proposed for an invitation (CB149).
 *
 * The app selects the people of GET /me/frequent-invitees by itself, before the
 * person opens the invite section. The list was remembered for an hour and never
 * asked about blocks, so the app invited somebody the person had blocked.
 *
 * Run: node --import tsx/esm --test src/test/frequentInviteesBlocks.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import meetupsRouter from "../routes/meetups.js";
import { call, makeFakeClient, startRouter, type FakeClient, type RouterHarness } from "./telegraphCertificationHarness.js";

const PEOPLE = ["b", "c", "d", "e"].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000001`);
const [BEN, CARA, DAN, EVE] = PEOPLE as [string, string, string, string];
const DOWN = { code: "57014", message: "canceling statement due to statement timeout" };
const block = (blocker_id: string, blocked_id: string) => ({ id: `${blocker_id}:${blocked_id}`, blocker_id, blocked_id });

let harness: RouterHarness;
before(async () => { harness = await startRouter(meetupsRouter); });
after(async () => { _setTestClient(null, false); _setTestServiceClient(null as never); await harness.close(); });

/** Ben was invited most often, then Cara, Dan and Eve. Each case has its own creator: the ranking is remembered per person. */
function use(creator: string, opts: Parameters<typeof makeFakeClient>[1] = {}, blocks: object[] = []): FakeClient {
  const meetups = [1, 2, 3, 4].map((n) => ({ id: `aaaaaaaa-0000-4000-8000-00000000000${n}`, creator_id: creator, trip_id: null }));
  const c = makeFakeClient({
    meetups, trips: [], trip_members: [], blocks: [...blocks],
    meetup_invites: PEOPLE.flatMap((user_id, i) => meetups.slice(i).map((m) => ({ id: `${m.id}:${user_id}`, meetup_id: m.id, user_id }))),
    profiles: [creator, ...PEOPLE].map((id) => ({ id, handle: id.slice(0, 1), name: null, avatar_url: null, show_name_publicly: false, account_status: "active" })),
  }, opts);
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  return c;
}
const ask = (creator: string) => call(harness.base, "GET", "/me/frequent-invitees", creator);
async function proposed(creator: string): Promise<string[]> {
  const r = await ask(creator);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.invitees.map((i: { id: string }) => i.id);
}
const creatorNo = (n: number) => `99999999-0000-4000-8000-00000000000${n}`;

describe("GET /me/frequent-invitees across a block", () => {
  it("leaves out whom the person blocked and who blocked them, and proposes the next ones instead", async () => {
    const cam = creatorNo(1);
    use(cam, {}, [block(cam, BEN), block(CARA, cam)]);
    assert.deepEqual(await proposed(cam), [DAN, EVE]);
  });

  it("control: a block between two other people changes nothing", async () => {
    const cam = creatorNo(2);
    use(cam, {}, [block(BEN, CARA)]);
    assert.deepEqual(await proposed(cam), [BEN, CARA, DAN]);
  });

  for (const [n, way, row] of [[3, "by the person", (me: string) => block(me, BEN)], [4, "by the other", (me: string) => block(BEN, me)]] as const) {
    it(`a block made ${way} counts at the next request although the ranking is remembered, and so does its end`, async () => {
      const cam = creatorNo(n);
      const c = use(cam);
      assert.deepEqual(await proposed(cam), [BEN, CARA, DAN]);
      const reads = () => c._observed.selects.filter((s) => s.table === "meetup_invites").length;
      const before = reads();
      c._store.blocks.push(row(cam));
      assert.deepEqual(await proposed(cam), [CARA, DAN, EVE]);
      c._store.blocks.length = 0;
      assert.deepEqual(await proposed(cam), [BEN, CARA, DAN]);
      assert.equal(reads(), before, "these answers came from the remembered ranking");
    });
  }

  it("blocks that cannot be read are 'try again', with nobody named, for a new and for a remembered ranking", async () => {
    const cam = creatorNo(5);
    use(cam, { errors: { blocks: DOWN } });
    for (const when of ["new", "remembered"]) {
      const r = await ask(cam);
      assert.equal(r.status, 503, when);
      assert.equal(r.body.error, "degraded_unavailable");
      assert.equal(r.body.invitees, undefined);
    }
    use(cam);
    assert.deepEqual(await proposed(cam), [BEN, CARA, DAN], "a failed check is not remembered");
  });

  it("everybody blocked is an empty list", async () => {
    const cam = creatorNo(6);
    use(cam, {}, PEOPLE.map((id) => block(cam, id)));
    assert.deepEqual(await proposed(cam), []);
  });
});
