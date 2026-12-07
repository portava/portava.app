import assert from "node:assert/strict";
import { it } from "node:test";
import { _setTestClient, _setTestServiceClient } from "../lib/http.js";
import tagsRouter from "../routes/tags.js";
import { processTagging } from "../services/tagging/TaggingService.js";
import { tagPrivacyByRecipient } from "../services/tagging/tagRelationships.js";
import { call, makeFakeClient, startRouter } from "./telegraphCertificationHarness.js";

const actor = "00000000-0000-4000-8000-000000000001";
const profiles = ["capnear", "caplegacy", "captoggle", "capabsent"].map((handle, i) => ({
  id: `00000000-0000-4000-8000-00000000000${i + 2}`, handle, name: handle,
  tag_permission: "anyone", account_status: "active",
}));
const [neighbor, legacy, toggled, absent] = profiles;
const expected = [neighbor!.id, absent!.id].sort();
const content = profiles.map(p => `@${p.handle}`).join(" ");

function clients() {
  const standard = makeFakeClient({
    profiles, user_follows: [], blocks: [], tags: [], posts_comments: [{ id: "comment", post_id: "post" }],
    posts: [{ id: "post", author_id: actor, visibility: "public" }],
    messages: [{ id: "message", thread_id: "thread" }],
    message_thread_members: profiles.map(p => ({ thread_id: "thread", user_id: p.id })),
  });
  const preferences = makeFakeClient({
    user_privacy_settings: [{ user_id: neighbor!.id, who_can_tag: null }, { user_id: legacy!.id, who_can_tag: "nobody" }],
    profile_privacy_settings: [{ user_id: neighbor!.id, allow_tagging: true }, { user_id: toggled!.id, allow_tagging: false }],
  }, { maxRows: 1 });
  return { ...standard, from(table: string) {
    return (table === "user_privacy_settings" || table === "profile_privacy_settings" ? preferences : standard).from(table);
  } };
}

it("a capped optional privacy table cannot admit a later opted-out traveler to suggestions", async () => {
  const db = clients();
  _setTestClient(db as any, true);
  _setTestServiceClient(db as any);
  const app = await startRouter(tagsRouter);
  try {
    const result = await call(app.base, "GET", "/tags/suggestions?q=cap&surface=message", actor);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.suggestions.map((p: { id: string }) => p.id).sort(), expected);
  } finally {
    await app.close();
    _setTestClient(null, false);
    _setTestServiceClient(null);
  }
});

for (const sourceType of ["comment", "message"] as const) {
  it(`a capped optional privacy table cannot create ${sourceType} tags for either later opt-out`, async () => {
    const db = clients();
    const ids = await processTagging({ db: db as any, authorId: actor, sourceType, sourceId: sourceType, content });
    assert.deepEqual(ids.sort(), expected);
    assert.deepEqual(db._store.tags!.map(tag => tag.tagged_user_id).sort(), expected);
  });
}

it("malformed, incomplete and failed privacy reads cannot turn into missing optional settings", async () => {
  const first = neighbor!.id;
  const errors = [
    { data: [], count: 1 }, { data: [], count: null },
    { data: [{ user_id: first }], count: 1 },
    { data: [{ user_id: first, allow_tagging: "false" }], count: 1 },
    { data: [{ user_id: first, allow_tagging: true }, { user_id: first, allow_tagging: false }], count: 2 },
    { data: [{ user_id: "other", allow_tagging: false }], count: 1 },
    { data: null, count: null, error: { message: "unavailable" } },
  ];
  for (const result of errors) {
    const db = { from(table: string) { return { select() { return {
      in: () => Promise.resolve(table === "user_privacy_settings" ? { data: [], count: 0 } : result),
    }; } }; } };
    assert.equal(await tagPrivacyByRecipient(db, profiles), null);
  }
});
