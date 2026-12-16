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
 *      77aac9e50's router (routerDecisionGolden.main.json). Each unrelated
 *      type must reproduce that digest exactly.
 *   2. The explicit changes cover the three actionable layover warnings, the
 *      safety override and two consent-dependent tag notifications.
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

const TAG_NOTICES = new Set(["pulse|pulse.user_tagged", "telegraph|telegraph.mention"]);
const INTENDED = new Set([...TAG_NOTICES, "airport|layover.return.start_heading_back", "airport|layover.return.leave_now", "airport|layover.return.get_help", /* 2026-10-17, census-telegraph T254 (W5S.1): circle.need_help_host_alert is §19 P0 SAFETY (urgent) but its name matched "circle", so the Compass gate held it in quiet hours (quiet_hours_active) even with the recipient's safety_override ON. NotificationRouter now maps every attentionLadder P0_SAFETY event to emergency_safety; the other five P0 types (safe_return.* x4, telegraph.sos) already matched by name, so this is the ONLY type that re-routes, and only its quiet+override push changes (src/test/p0SafetyCompassRouting.test.ts). */ "safe_return|circle.need_help_host_alert"]);

let decisions: Decision[] = [];
before(async () => { decisions = await runRouterMatrix(NotificationRouter as any, _setTestFetch, TEMPLATES); });

describe("LAY-4a regression review: the shared router routes every unrelated type exactly as on main", () => {
  it("the matrix covers every template and every category the router maps", () => {
    const types = new Set(decisions.map((d) => typeOf(d.key)));
    for (const t of TEMPLATES) assert.ok(types.has(`${t.category}|${t.eventType}`), `${t.category}|${t.eventType} not exercised`);
    for (const c of ["safety", "moderation", "trip", "booking", "message", "social", "compass", "discovery", "airport", "admin"]) {
      assert.ok([...types].some((t) => t.startsWith(`${c}|`)), `category ${c} not exercised`);
    }
    assert.equal(Object.keys(golden.digests).length, types.size, "the golden and the branch matrix cover the same types");
  });

  it("every unrelated notification type reproduces the original routing decisions", () => {
    const now = digestByType(decisions);
    const changed = Object.keys(golden.digests).filter((t) => golden.digests[t] !== now[t]);
    const unintended = changed.filter((t) => !INTENDED.has(t));
    assert.deepEqual(unintended, [], `routing changed for unrelated types: ${unintended.join(", ")}`);
    assert.ok(Object.keys(golden.digests).length > 300);
  });

  it("the changed types match the approved layover, safety and tag decisions", () => {
    const now = digestByType(decisions);
    const changed = Object.keys(golden.digests).filter((t) => golden.digests[t] !== now[t]).sort();
    assert.deepEqual(changed, [...INTENDED].sort());
  });

  it("withholds tag pushes when the recipient's current consent cannot be verified", () => {
    const affected = decisions.filter(decision => TAG_NOTICES.has(typeOf(decision.key)));
    assert.equal(new Set(affected.map(decision => typeOf(decision.key))).size, 2);
    for (const decision of affected) assert.deepEqual(decision.sent, [], decision.key);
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
