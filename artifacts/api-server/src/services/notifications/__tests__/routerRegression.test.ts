/**
 * OD-1012-LAY-4a (owner, 2026-10-12): "Review unrelated notification types for
 * regressions because #701 changes their shared router."
 *
 * Every notification type the router can see — each NotificationTemplateService
 * TEMPLATE (default priority and urgent) and synthetic rows for every category
 * x every branch of the router's type map x every priority — is routed under
 * four traveller settings (defaults, quiet hours with and without the safety
 * override, push off) with the time-sensitive rollout switch OFF and ON
 * (routerDecisionMatrix.ts). Each observable decision (every Expo message
 * field, every delivery-attempt row) is digested per category|eventType.
 *
 *   1. The golden digests were produced by the SAME matrix against origin/main
 *      77aac9e50's router (routerDecisionGolden.main.json). Every non-layover
 *      type must reproduce main's digest exactly.
 *   2. Only `layover.return.start_heading_back / leave_now / get_help` may
 *      differ — the change re-routes exactly those (and `explore`, which asks
 *      nothing of the traveller, routes exactly as on main).
 *   3. The rollout switch changes nothing for any non-layover type, whatever
 *      the device rows say about capability.
 *
 * Regenerating the golden (only ever from main's sources): check out main's
 * NotificationRouter.ts, lib/push.ts and LayoverReturnEscalation.ts over this
 * tree, run runRouterMatrix + digestByType, restore.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/services/notifications/__tests__/routerRegression.test.ts
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { NotificationRouter } from "../NotificationRouter.js";
import { TEMPLATES } from "../NotificationTemplateService.js";
import { _setTestFetch } from "../../../lib/push.js";
import { runRouterMatrix, digestByType, typeOf, type Decision } from "./routerDecisionMatrix.js";

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, "routerDecisionGolden.main.json"), "utf8")) as { digests: Record<string, string> };

const INTENDED = new Set(["airport|layover.return.start_heading_back", "airport|layover.return.leave_now", "airport|layover.return.get_help", /* 2026-10-17, census-telegraph T254 (W5S.1): circle.need_help_host_alert is §19 P0 SAFETY (urgent) but its name matched "circle", so the Compass gate held it in quiet hours (quiet_hours_active) even with the recipient's safety_override ON. NotificationRouter now maps every attentionLadder P0_SAFETY event to emergency_safety; the other five P0 types (safe_return.* x4, telegraph.sos) already matched by name, so this is the ONLY type that re-routes, and only its quiet+override push changes (src/test/p0SafetyCompassRouting.test.ts). */ "safe_return|circle.need_help_host_alert"]);

/** Templates added after main's golden was taken. The golden cannot know them, and a row of theirs would shift every later row's index, so they are kept out of the comparison and reviewed in src/test/p0SafetyCompassRouting.test.ts, trip.member_left in src/test/tripLeave.route.test.ts, what the Rent a Buddy pages promise in src/test/buddyNotices.test.ts, the Compass notices in src/test/compassNotices.test.ts, and a moderator's decision about a post in src/test/postDecisionNotices.test.ts. */ const SINCE_GOLDEN = ["rent_buddy.safety_alert_open", "rent_buddy.off_app_case_open", "trip.member_left", "rent_buddy.waitlist_match", "rent_buddy.waitlist_city_open", "rent_buddy.offer_received", "rent_buddy.application_approved", "rent_buddy.application_rejected", ...["new_recommendation", "nearby_traveler", "trending_city", "buddy_available", "event_match"].map((kind) => `compass.notice.${kind}`), "pulse.post_approved", "pulse.post_given_back", "pulse.post_not_approved", "pulse.post_taken_down"]; const ON_MAIN = TEMPLATES.filter((t) => !SINCE_GOLDEN.includes(t.eventType)); let decisions: Decision[] = [];
let comparable: Decision[] = [];
/** 4387 (2026-12-18) records the provider's ticket on an accepted push. Main's golden predates it: these two
 *  fields are removed for the comparison and checked on their own below. Nothing else is removed. */
const TICKET = { pushTicketAccepted: true, pushTicketIds: ["r", "r"] };
before(async () => {
  decisions = await runRouterMatrix(NotificationRouter as any, _setTestFetch, ON_MAIN);
  // The provider expiry (`ttl`, review repair 2 of 2026-12-19) is on every message now and main's golden predates it:
  // it is removed from the sent messages for the comparison and checked on its own below. Nothing else is removed.
  comparable = decisions.map((d) => ({ ...d, sent: (d.sent as any[]).map(({ ttl: _ttl, ...message }) => message), attempts: (d.attempts as any[]).map((a) => {
    if (!a.metadata) return a;
    const { pushTicketAccepted: _a, pushTicketIds: _i, ...metadata } = a.metadata;
    return { ...a, metadata };
  }) }));
});

describe("LAY-4a regression review: the shared router routes every unrelated type exactly as on main", () => {
  it("the matrix covers every template and every category the router maps", () => {
    const types = new Set(decisions.map((d) => typeOf(d.key)));
    assert.deepEqual(TEMPLATES.slice(-SINCE_GOLDEN.length).map((t) => t.eventType), SINCE_GOLDEN); for (const t of ON_MAIN) assert.ok(types.has(`${t.category}|${t.eventType}`), `${t.category}|${t.eventType} not exercised`);
    for (const c of ["safety", "moderation", "trip", "booking", "message", "social", "compass", "discovery", "airport", "admin"]) {
      assert.ok([...types].some((t) => t.startsWith(`${c}|`)), `category ${c} not exercised`);
    }
    assert.equal(Object.keys(golden.digests).length, types.size, "the golden and the branch matrix cover the same types");
  });

  it("every non-layover category|eventType reproduces main's decisions (golden digest)", () => {
    const now = digestByType(comparable);
    const changed = Object.keys(golden.digests).filter((t) => golden.digests[t] !== now[t]);
    const unintended = changed.filter((t) => !INTENDED.has(t));
    assert.deepEqual(unintended, [], `routing changed for unrelated types: ${unintended.join(", ")}`);
    assert.ok(Object.keys(golden.digests).length > 300);
  });

  it("…and the three actionable layover return warnings are the ONLY types that changed", () => {
    const now = digestByType(comparable);
    const changed = Object.keys(golden.digests).filter((t) => golden.digests[t] !== now[t]).sort();
    assert.deepEqual(changed, [...INTENDED].sort());
  });

  it("the provider's ticket is recorded on every accepted push, and nowhere else", () => {
    let accepted = 0;
    for (const d of decisions) for (const a of d.attempts as any[]) {
      const ticket = Object.fromEntries(Object.entries(a.metadata ?? {}).filter(([k]) => k in TICKET));
      const sent = a.channel === "push" && a.status === "sent";
      assert.deepEqual(ticket, sent ? { ...TICKET, pushTicketIds: d.sent.map(() => "r") } : {}, d.key);
      if (sent) accepted++;
    }
    assert.ok(accepted > 1000, `accepted ${accepted}`);
  });

  it("every sent message carries the provider expiry: whole seconds inside the type's own lifetime (a call 45 s, nothing over 30 minutes)", () => {
    let messages = 0;
    for (const d of decisions) for (const m of d.sent as Array<{ ttl?: unknown }>) {
      const limit = d.key.split("|")[3] === "call.incoming" ? 45 : 30 * 60;
      assert.ok(typeof m.ttl === "number" && Number.isInteger(m.ttl) && m.ttl >= 0 && m.ttl <= limit, `${d.key}: ttl ${String(m.ttl)}`);
      messages++;
    }
    assert.ok(messages > 1000, `messages ${messages}`);
  });

  it("the rollout switch changes nothing for any non-layover type, even with a capable device registered", () => {
    const by = new Map(decisions.map((d) => [d.key, d]));
    let compared = 0;
    for (const d of decisions) {
      if (!d.key.startsWith("off|") || d.key.includes("|layover.return.")) continue;
      const on = by.get(`on|${d.key.slice(4)}`)!;
      assert.deepEqual(on.sent, d.sent, d.key);
      assert.deepEqual(on.attempts, d.attempts, d.key);
      compared++;
    }
    assert.ok(compared > 4000, `compared ${compared}`);
  });

  it("no message for any type ever asks for an interruption level other than time-sensitive (never critical)", () => {
    for (const d of decisions) for (const m of d.sent as Array<Record<string, unknown>>) {
      if ("interruptionLevel" in m) {
        assert.equal(m.interruptionLevel, "time-sensitive", d.key);
        assert.ok(d.key.startsWith("on|") && d.key.includes("|layover.return."), `level on ${d.key}`);
        assert.equal(m.to, "ExponentPushToken[ios_capable]", "only the device that reported the capability");
      }
    }
  });
});
