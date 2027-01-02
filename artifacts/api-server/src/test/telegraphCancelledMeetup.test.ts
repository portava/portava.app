/**
 * A cancelled meetup in a chat: whoever may open it reads that it was called off.
 *
 * Its card used to be answered as 'deleted', so the card and the cancellation
 * notice both became "This content was removed", and nobody read there that the
 * dinner was off. Whoever may not open the meetup is told what they are told of
 * one that takes place. It cannot be sent on to anybody new.
 *
 * Run: node --import tsx/esm --test src/test/telegraphCancelledMeetup.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { applySharedCardTruth, sharedCardIndexText } from "../services/telegraph/sharedCardTruth.js";
import { buildPortavaObjectBody, resolveShareProjections } from "../services/telegraph/shareables.js";
import { FORWARDING_FLAG } from "../services/telegraph/forwarding.js";
import telegraphShareRouter from "../routes/telegraphShare.js";
import telegraphForwardRouter from "../routes/telegraphForward.js";
import telegraphGroupsRouter from "../routes/telegraphGroups.js";
import { call, makeFakeClient, startRouter, type FakeClient, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const CAM = "aaaaaaaa-0000-4000-8000-000000000001"; // made the meetup
const BEN = "bbbbbbbb-0000-4000-8000-000000000002"; // invited
const OUT = "cccccccc-0000-4000-8000-000000000003"; // in the chat, not invited
const NEW = "dddddddd-0000-4000-8000-000000000004"; // in neither chat, invited
const CHAT = "10000000-0000-4000-8000-000000000001";
const DM = "20000000-0000-4000-8000-000000000002"; // Cam and Ben
const MEET = "eeeeeeee-0000-4000-8000-00000000000e";
const SHARED = "f0000000-0000-4000-8000-00000000000f"; // the meetup, shared as an object
const SENTENCE = "The meetup “Crew dinner” was cancelled.";

function use(status: string, opts: FakeDbOptions = {}): FakeClient {
  _resetRateLimit();
  const people = [CAM, BEN, OUT, NEW];
  const seat = (thread_id: string, user_id: string) => ({ thread_id, user_id, role: "member", joined_at: "2026-01-01T00:00:00.000Z", left_at: null });
  const c = makeFakeClient({
    feature_flags: [{ flag: "telegraph_dm_group_formation_enabled", enabled: true }, { flag: FORWARDING_FLAG, enabled: true }],
    profiles: people.map((id, i) => ({ id, handle: `u${i}`, name: `U${i}`, account_status: "active", is_private: false, tag_permission: "everyone" })),
    meetups: [{ id: MEET, creator_id: CAM, title: "Crew dinner", location_name: "Alfama", starts_at: null, status, visibility: "invitees", trip_id: null, circle_owner_id: null, updated_at: "2026-05-01T00:00:00.000Z" }],
    meetup_invites: [BEN, NEW].map((user_id) => ({ meetup_id: MEET, user_id, status: "going" })),
    message_threads: [
      { id: CHAT, thread_type: "group", status: "active", is_e2ee: false, created_by: CAM },
      { id: DM, thread_type: "direct", status: "active", is_e2ee: false, created_by: CAM },
    ],
    message_thread_members: [...[CAM, BEN, OUT].map((u) => seat(CHAT, u)), seat(DM, CAM), seat(DM, BEN)],
    messages: [{ id: SHARED, thread_id: CHAT, sender_id: BEN, msg_type: "portava_object", subtype: "meetup", deleted_at: null, created_at: "2026-05-02T00:00:00.000Z", body: JSON.stringify(buildPortavaObjectBody("MEETUP", MEET, null)) }],
    message_content_capabilities: [], message_forwards: [], message_requests: [], blocks: [], user_friendships: [], user_follows: [], circle_memberships: [],
    trips: [], trip_members: [], user_message_settings: [], trust_profiles: [], trust_restrictions: [], user_account_states: [],
  }, opts);
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  return c;
}

const row = (subtype: string) => ({
  id: subtype, thread_id: CHAT, sender_id: CAM, msg_type: "system", subtype,
  body: JSON.stringify({ type: subtype, meetupId: MEET, title: "Old title", creatorName: "Cam", locationName: "Old place" }),
});
const SUBTYPES = ["meetup", "meetup_confirmed", "meetup_cancelled"];
const served = (c: FakeClient, viewer: string) => applySharedCardTruth(c as never, viewer, SUBTYPES.map(row), { threadId: CHAT });
const object = async (c: FakeClient, viewer: string) => (await resolveShareProjections(c as never, viewer, CHAT, [{ objectType: "MEETUP", objectId: MEET }]))[0]!;

let harness: RouterHarness;
before(async () => {
  const all = express.Router();
  for (const r of [telegraphShareRouter, telegraphForwardRouter, telegraphGroupsRouter]) all.use(r);
  harness = await startRouter(all);
});
after(async () => {
  _setTestClient(null, false);
  _setTestServiceClient(null as never);
  await harness.close();
});

describe("a cancelled meetup in a chat", () => {
  for (const [who, viewer] of [["its creator", CAM], ["somebody invited", BEN]] as const) {
    it(`${who} reads that it was cancelled, on the card, its confirmation and the notice`, async () => {
      const { rows, truth } = await served(use("cancelled"), viewer);
      for (const r of rows) {
        // A sentence: an installed app would draw JSON as a card that says "Confirmed".
        assert.equal(r.body, SENTENCE, r.subtype);
        const t = truth.get(r.id)!;
        assert.ok(t.state === "live", r.subtype);
        assert.deepEqual([t.status, t.objectType, t.objectId, t.projection.title, t.actions], ["cancelled", "MEETUP", MEET, "Crew dinner", []]);
      }
      assert.match(sharedCardIndexText(truth.get("meetup"), row("meetup"))!, /Cancelled/);
    });

    it(`${who} reads it on the meetup shared as an object too, with nothing to do on it`, async () => {
      const got = await object(use("cancelled"), viewer);
      assert.ok(got.available);
      assert.deepEqual([got.status, got.projection.title, got.projection.subtitle, got.actions], ["cancelled", "Crew dinner", "Cancelled · Alfama", []]);
    });
  }

  it("whoever may not open it is told exactly what they are told of one that takes place", async () => {
    const [off, on] = [await served(use("cancelled"), OUT), await served(use("active"), OUT)];
    assert.deepEqual([off.rows, [...off.truth]], [on.rows, [...on.truth]]);
    assert.ok([...off.truth.values()].every((t) => t.state === "unavailable"));
    assert.ok(!JSON.stringify([...off.truth, off.rows]).includes("Crew dinner"));
    assert.deepEqual(await object(use("cancelled"), OUT), await object(use("active"), OUT));
  });

  it("when it cannot be read who may open it, the answer is 'unknown', not a cancellation", async () => {
    const { truth } = await served(use("cancelled", { errors: { meetup_invites: { code: "57014", message: "timeout" } } }), BEN);
    for (const t of truth.values()) assert.equal(t.state === "unavailable" && t.reason, "unknown");
  });

  it("one that takes place keeps the form installed apps draw as a card", async () => {
    const { rows } = await served(use("active"), BEN);
    assert.deepEqual(JSON.parse(rows[0]!.body), { type: "meetup", meetupId: MEET, cardSchemaVersion: 1, title: "Crew dinner", where: "Alfama" });
  });
});

describe("a cancelled meetup is not sent on to anybody new", () => {
  const doors = {
    share: () => call(harness.base, "POST", `/threads/${DM}/share`, BEN, { objectType: "MEETUP", objectId: MEET }),
    "share as a plan": () => call(harness.base, "POST", `/threads/${DM}/share`, BEN, { objectType: "PLAN", objectId: MEET }),
    "carry into a new group": () => call(harness.base, "POST", `/threads/${DM}/add-people`, CAM, { userIds: [NEW], carryForward: [{ kind: "PLAN", objectId: MEET }] }),
  };
  for (const [door, ask] of Object.entries(doors)) {
    it(door, async () => {
      const live = use("active");
      const ok = await ask();
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.equal(live._store.messages.length, 2);
      const c = use("cancelled");
      const no = await ask();
      assert.equal(no.status, 403, JSON.stringify(no.body));
      assert.equal(c._store.messages.length, 1);
      assert.equal(c._store.message_threads.length, 2);
    });
  }

  it("forward", async () => {
    const ask = () => call(harness.base, "POST", `/threads/${DM}/forward`, BEN, { sourceMessageId: SHARED });
    let recorded = 0;
    const world = (status: string) => {
      use(status).rpc = async (name) => {
        if (name === "telegraph_record_forward") recorded++;
        return { data: { outcome: "forwarded", messageId: SHARED, createdAt: "2026-05-03T00:00:00.000Z" }, error: null };
      };
    };
    world("active");
    const live = await ask();
    assert.deepEqual([live.status, recorded], [201, 1], JSON.stringify(live.body));
    world("cancelled");
    const off = await ask();
    assert.deepEqual([off.status, off.body?.reason, recorded], [404, "source_unavailable", 1], JSON.stringify(off.body));
  });
});
