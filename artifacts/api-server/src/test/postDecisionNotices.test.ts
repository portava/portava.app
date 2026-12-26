/**
 * The notices about a moderator's decision on a post (postDecisionNotifier.ts): how they reach the author's phone.
 * What they say, and when there is one, is read from a real database in src/test/db/moderatedPosts.db.test.ts.
 *
 * None of them is an emergency. They are stored in any case, and pushed as the person's own settings and quiet hours
 * allow; a notice filed under `admin` would ring at night and with push switched off.
 *
 * Run: node --import tsx/esm --test src/test/postDecisionNotices.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeFakeClient } from "./telegraphCertificationHarness.js";
import { _setTestFetch } from "../lib/push.js";
import type { PostNews } from "../lib/moderatedPosts.js";
import { notifyPostDecision } from "../services/notifications/postDecisionNotifier.js";
import { SOCIAL_PREVIEW_MAX } from "../services/notifications/socialActivityNotifier.js";

const AUTHOR = "a0000000-0000-4000-8000-000000000001", POST = "b0000000-0000-4000-8000-000000000002", HOUR = 3_600_000;
const DECISIONS: PostNews["what"][] = ["out", "waits_for_leaving", "waits_for_its_time", "back", "not_approved", "taken_down"];
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
let pushed: { title: string; body: string }[] = [];
const phone = (preferences: object = {}) => makeFakeClient({
  feature_flags: [{ flag: "push_notifications_enabled", enabled: true }],
  profiles: [{ id: AUTHOR, handle: "sam_1a2b", username: "sam", expo_push_token: "ExponentPushToken[synthetic]" }],
  notification_devices: [], notifications: [], notification_delivery_attempts: [], notification_category_preferences: [],
  notification_preferences: [{ user_id: AUTHOR, push_enabled: true, in_app_enabled: true, email_enabled: false, quiet_hours_enabled: false, timezone: "UTC", safety_override: true, ...preferences }],
});
const tell = (sc: ReturnType<typeof phone>, what: PostNews["what"], content = "paper lantern drift") => notifyPostDecision(sc as any, POST, { authorId: AUTHOR, content, what });

describe("a moderator's decision on the author's phone", () => {
  before(() => _setTestFetch((async (_url: unknown, init: { body: string }) => {
    const messages = [JSON.parse(init.body)].flat();
    pushed.push(...messages);
    return new Response(JSON.stringify({ data: messages.map(() => ({ status: "ok", id: "r" })) }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any));
  after(() => _setTestFetch(null));
  beforeEach(() => { pushed = []; });

  for (const what of DECISIONS) {
    it(`${what}: pushed; in quiet hours or with push off only stored`, async () => {
      const open = phone();
      assert.equal(await tell(open, what), true);
      assert.deepEqual([open._store.notifications.length, pushed.length], [1, 1]);
      assert.equal(pushed[0]!.title, open._store.notifications[0].title);
      const now = Date.now();
      for (const closed of [{ quiet_hours_enabled: true, quiet_start: clock(now - HOUR), quiet_end: clock(now + HOUR) }, { push_enabled: false }]) {
        const sc = phone(closed);
        assert.equal(await tell(sc, what), true);
        assert.deepEqual([sc._store.notifications.length, pushed.length], [1, 1], JSON.stringify(closed));
      }
    });
  }

  it("a long post is named by its beginning", async () => {
    const sc = phone();
    await tell(sc, "not_approved", "lantern ".repeat(100));
    const body = sc._store.notifications[0].body as string;
    assert.match(body, /^“lantern lantern .*…” will not go out/);
    assert.ok(body.length < SOCIAL_PREVIEW_MAX + 80, body);
  });
});
