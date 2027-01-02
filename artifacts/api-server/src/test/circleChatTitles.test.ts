/**
 * The title of a circle's chat, where the inbox (GET /me/threads) and the door of the chat (GET /circles/:id/chat) say it.
 *
 * Both follow the conversation header (conversationHeaderBelongsTo.test.ts): the owner as they are called now, and by the
 * handle where they hide their name. The stored title is written once and can hold an older or a hidden name.
 *
 * The real routes run over the certification harness.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { _setTestClient } from "../lib/http.js";
import messagingRouter from "../routes/messaging.js";
import telegraphSharedContextRouter from "../routes/telegraphSharedContext.js";
import { call, makeFakeClient, startRouter, type FakeClient, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ANA = "aaaaaaaa-0000-4000-8000-000000000001", BEN = "bbbbbbbb-0000-4000-8000-000000000002";
const CLEO = "cccccccc-0000-4000-8000-000000000003", DAN = "dddddddd-0000-4000-8000-000000000009";
const chat = (n: number) => `dddddddd-0000-4000-8000-00000000000${n}`;
const BENS = chat(1), CLEOS = chat(2), DANS = chat(3), GROUP = chat(4), TRIP_CHAT = chat(5);
const AT = "2026-12-01T00:00:00.000Z";

type Tables = Record<string, any[]>;
/** Ana is in the circles of Ben, Cleo and Dan. Only Cleo shows their name. */
function tables(change: (t: Tables) => void = () => {}): Tables {
  const thread = (id: string, thread_type: string, circle_owner_id: string | null, title: string | null) =>
    ({ id, thread_type, trip_id: null, circle_owner_id, title, status: "active", is_e2ee: false, created_at: AT, updated_at: AT, last_message_at: AT });
  const seats: Array<[string, string]> = [[BENS, BEN], [CLEOS, CLEO], [DANS, DAN], [GROUP, BEN], [TRIP_CHAT, BEN]];
  const t: Tables = {
    feature_flags: [], blocks: [], messages: [], message_translations: [], user_privacy_settings: [],
    trips: [{ id: chat(6), owner_id: BEN, title: "Hue in spring" }],
    trip_members: [{ trip_id: chat(6), user_id: ANA, status: "accepted", role: "member" }],
    message_threads: [
      thread(BENS, "circle", BEN, "Benjamin's Circle"), thread(CLEOS, "circle", CLEO, "Old Cleo's Circle"), thread(DANS, "circle", DAN, "Daniel's Trusted Circle"),
      thread(GROUP, "group", null, "Climbers"), { ...thread(TRIP_CHAT, "trip", null, "Hue in spring"), trip_id: chat(6) },
    ],
    message_thread_members: seats.flatMap(([thread_id, other]) => [ANA, other].map((user_id) =>
      ({ thread_id, user_id, role: "member", joined_at: AT, left_at: null, last_read_at: null, muted_at: null, archived_at: null, visible_from_at: null }))),
    circle_memberships: [BEN, CLEO, DAN].map((user_id) => ({ user_id, other_id: ANA })), circle_invites: [],
    profiles: [
      { id: ANA, name: "Ana", handle: "ana_h", account_status: "active" }, { id: BEN, name: "Benjamin", handle: "ben_h", account_status: "active" },
      { id: CLEO, name: "Cleo", handle: "cleo_h", account_status: "active" }, { id: DAN, name: "Daniel", handle: "dan_h", account_status: "active" },
    ],
    profile_privacy_settings: [{ user_id: CLEO, show_real_name: true }],
  };
  change(t);
  return t;
}

let h: RouterHarness, header: RouterHarness, db: FakeClient;
before(async () => { h = await startRouter(messagingRouter); header = await startRouter(telegraphSharedContextRouter); });
after(async () => { _setTestClient(null, false); await h.close(); await header.close(); });

function use(change?: (t: Tables) => void, opts?: FakeDbOptions) { db = makeFakeClient(tables(change), opts); _setTestClient(db, true); }
async function inbox(who = ANA, change?: (t: Tables) => void, opts?: FakeDbOptions) {
  use(change, opts);
  const r = await call(h.base, "GET", "/me/threads", who);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { titles: Object.fromEntries(r.body.threads.map((t: any) => [t.id, t.title])), text: JSON.stringify(r.body) };
}
async function door(who = ANA, change?: (t: Tables) => void, opts?: FakeDbOptions) {
  use(change, opts);
  const r = await call(h.base, "GET", `/circles/${BEN}/chat`, who);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const unreadableChoice: FakeDbOptions = { errors: { profile_privacy_settings: { message: "unreadable" } } };
const shows = (t: Tables) => { t.profile_privacy_settings!.push({ user_id: BEN, show_real_name: true }); };

describe("the inbox names a circle's chat after its owner as this person may see them", () => {
  it("by the handle where the owner hides their name, and by the present name where they show it", async () => {
    const { titles, text } = await inbox();
    assert.deepEqual(titles, { [BENS]: "@ben_h's Circle", [CLEOS]: "Cleo's Circle", [DANS]: "@dan_h's Circle", [GROUP]: "Climbers", [TRIP_CHAT]: "Hue in spring" });
    for (const hidden of ["Benjamin", "Daniel", "Old Cleo"]) assert.ok(!text.includes(hidden), hidden);
  });
  it("the owner sees their own name", async () => {
    assert.equal((await inbox(BEN)).titles[BENS], "Benjamin's Circle");
  });
  it("a choice that cannot be read counts as hidden", async () => {
    const { titles } = await inbox(ANA, undefined, unreadableChoice);
    assert.deepEqual([titles[BENS], titles[CLEOS]], ["@ben_h's Circle", "@cleo_h's Circle"]);
  });
  it("an owner who has no seat in the chat is still named, and one who is gone is not", async () => {
    const { titles } = await inbox(ANA, (t) => {
      t.message_thread_members = t.message_thread_members!.filter((m) => ![CLEO, DAN].includes(m.user_id));
      t.profiles = t.profiles!.filter((p) => p.id !== DAN);
    });
    assert.deepEqual([titles[CLEOS], titles[DANS]], ["Cleo's Circle", null]);
  });
  it("reads no more for three circles than for one", async () => {
    const reads = () => db._observed.selects.filter((s) => /^profile/.test(s.table)).length;
    await inbox(); const three = reads();
    await inbox(ANA, (t) => { t.message_threads = t.message_threads!.filter((x) => ![CLEOS, DANS].includes(x.id)); });
    assert.equal(three, reads());
  });
});

describe("GET /circles/:circleOwnerId/chat gives the same title", () => {
  it("without the name that the owner hides, for a member; with it, for the owner", async () => {
    const seen = await door();
    assert.deepEqual(seen, { threadId: BENS, threadType: "circle", title: "@ben_h's Circle", tripId: null, circleOwnerId: BEN });
    assert.equal((await door(BEN)).title, "Benjamin's Circle");
  });
  it("with the name that the owner shows, and without it while the choice cannot be read", async () => {
    assert.equal((await door(ANA, shows)).title, "Benjamin's Circle");
    assert.equal((await door(ANA, shows, unreadableChoice)).title, "@ben_h's Circle");
  });
  it("the inbox, the door and the header agree, whoever asks", async () => {
    for (const change of [undefined, shows]) for (const who of [ANA, BEN]) {
      const title = (await door(who, change)).title;
      assert.equal((await inbox(who, change)).titles[BENS], title);
      assert.equal((await call(header.base, "GET", `/threads/${BENS}/conversation-header`, who)).body.title, title);
    }
  });
});
