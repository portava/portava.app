/**
 * The notice that a moderator approved a post (postDecisionNotifier.ts): how it reaches the author's phone, and what it says.
 * When there is one is read from a real database in src/test/db/moderatorDecidesPost.db.test.ts.
 *
 * It is no emergency. It is stored in any case, and pushed as the person's own settings and quiet hours allow; a notice
 * filed under `admin` would ring at night and with push switched off.
 *
 * Run: node --import tsx/esm --test src/test/postDecisionNotices.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import { _setTestFetch } from "../lib/push.js";
import type { PostState } from "../lib/postRejection.js";
import { notifyPostApproved } from "../services/notifications/postDecisionNotifier.js";
import { SOCIAL_PREVIEW_MAX } from "../services/notifications/socialActivityNotifier.js";

const AUTHOR = "a0000000-0000-4000-8000-000000000001", POST = "b0000000-0000-4000-8000-000000000002", HOUR = 3_600_000;
const SAYS: Partial<Record<PostState, [string, string]>> = {
  published: ["is out now.", `/post/${POST}`], pending_location_exit: ["goes out once you have left the place.", "/pending-posts"], pending_delay: ["goes out at its time.", "/pending-posts"],
  draft: ["is your draft again.", `/post/${POST}`], canceled: ["stays cancelled. You can post it again.", "/pending-posts"],
};
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
let pushed: { title: string; body: string }[] = [];
const phone = (preferences: object = {}, content: string | null = "paper lantern drift", post: object = {}) => makeFakeClient({
  posts: [{ id: POST, author_id: AUTHOR, content, visibility: "public", status: "active", ...post }],
  feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
  profiles: [{ id: AUTHOR, handle: "sam_1a2b", username: "sam", expo_push_token: "ExponentPushToken[synthetic]" }],
  notification_devices: [], notifications: [], notification_delivery_attempts: [], notification_category_preferences: [],
  notification_preferences: [{ user_id: AUTHOR, push_enabled: true, in_app_enabled: true, email_enabled: false, quiet_hours_enabled: false, timezone: "UTC", safety_override: true, ...preferences }],
});
const tell = (sc: ReturnType<typeof phone>, is: PostState) => notifyPostApproved(sc as any, { id: POST, authorId: AUTHOR }, is);

describe("the approval of a post on its author's phone", () => {
  before(() => _setTestFetch((async (_url: unknown, init: { body: string }) => {
    const messages = [JSON.parse(init.body)].flat();
    pushed.push(...messages);
    return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: "r" })) }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any));
  after(() => _setTestFetch(null));
  beforeEach(() => { pushed = []; });

  for (const [is, [text, link]] of Object.entries(SAYS) as [PostState, [string, string]][]) {
    it(`${is}: pushed; in quiet hours or with push off only stored`, async () => {
      const open = phone();
      assert.equal(await tell(open, is), true);
      assert.deepEqual([open._store.notifications.length, pushed.length], [1, 1]);
      const { title, body, action_url } = open._store.notifications[0];
      assert.deepEqual([title, body, action_url, pushed[0]!.title], ["Your post was approved", `“paper lantern drift” ${text}`, link, title]);
      const now = Date.now();
      for (const closed of [{ quiet_hours_enabled: true, quiet_start: clock(now - HOUR), quiet_end: clock(now + HOUR) }, { push_enabled: false }]) {
        const sc = phone(closed);
        assert.equal(await tell(sc, is), true);
        assert.deepEqual([sc._store.notifications.length, pushed.length], [1, 1], JSON.stringify(closed));
      }
    });
  }

  it("nobody is told that a post is out which others do not see: private, archived, or not to be read", async () => {
    const APPROVED = ["“paper lantern drift” was approved.", `/post/${POST}`];
    for (const [post, is, expected] of [
      [{ visibility: "private" }, "published", APPROVED], [{ status: "hidden" }, "published", APPROVED], [{ status: "hidden" }, "pending_delay", APPROVED],
      [{ id: "another" }, "published", ["Your post was approved.", `/post/${POST}`]],
      [{ visibility: "trip_only" }, "published", ["“paper lantern drift” is out now.", `/post/${POST}`]], [{ visibility: "private" }, "draft", ["“paper lantern drift” is your draft again.", `/post/${POST}`]],
    ] as [object, PostState, string[]][]) {
      const sc = phone({}, "paper lantern drift", post);
      await tell(sc, is);
      const { body, action_url } = sc._store.notifications[0];
      assert.deepEqual([body, action_url], expected, JSON.stringify([post, is]));
    }
  });

  it("a long post is named by its beginning, and one without words is not", async () => {
    const wordless = phone({}, null);
    await tell(wordless, "published");
    assert.equal(wordless._store.notifications[0].body, "Your post is out now.");
    const sc = phone({}, "lantern ".repeat(100));
    await tell(sc, "published");
    const body = sc._store.notifications[0].body as string;
    assert.match(body, /^“lantern lantern .*…” is out now/);
    assert.ok(body.length < SOCIAL_PREVIEW_MAX + 80, body);
  });
});
