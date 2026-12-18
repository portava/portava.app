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

let decisions: Decision[] = [];
let comparable: Decision[] = []; before(async () => { decisions = await runRouterMatrix(NotificationRouter as any, _setTestFetch, TEMPLATES); comparable = decisions.map(withoutTicketEvidence); });

describe("LAY-4a regression review: the shared router routes every unrelated type exactly as on main", () => {
  it("the matrix covers every template and every category the router maps", () => {
    const types = new Set(decisions.map((d) => typeOf(d.key)));
    for (const t of TEMPLATES) assert.ok(types.has(`${t.category}|${t.eventType}`), `${t.category}|${t.eventType} not exercised`);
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

// At the end of the file: census-layover.md cites lines of this file by number.
/**
 * 20a200819 made the router record the provider's ticket on every push it logs as sent
 * (`pushTicketAccepted`, `pushTicketIds` in the attempt's metadata). That is evidence about a
 * delivery, not a routing decision: who is sent what, and with which status, is unchanged. The
 * golden file is still main's, so the two keys are set aside for the comparison and pinned by
 * their own test at the end of this file. Nothing else is set aside.
 */
const TICKET_EVIDENCE = ["pushTicketAccepted", "pushTicketIds"] as const;
type Attempt = { channel: string; status: string; error: string | null; metadata: Record<string, unknown> | null };
function withoutTicketEvidence(d: Decision): Decision {
  return {
    ...d,
    attempts: (d.attempts as Attempt[]).map((a) => {
      if (!a.metadata) return a;
      const metadata = { ...a.metadata };
      for (const key of TICKET_EVIDENCE) delete metadata[key];
      return { ...a, metadata };
    }),
  };
}

describe("LAY-4a regression review: the one allowance in the comparison with main", () => {
  it("the ticket evidence set aside for the comparison is on every push logged as sent, on nothing else, and is the whole difference", () => {
    let sentPushes = 0;
    for (const d of decisions) for (const a of d.attempts as Attempt[]) {
      const has = TICKET_EVIDENCE.filter((key) => a.metadata && key in a.metadata);
      if (a.channel === "push" && a.status === "sent") {
        sentPushes++;
        assert.deepEqual(has, [...TICKET_EVIDENCE], d.key);
        assert.equal(a.metadata!.pushTicketAccepted, true, d.key);
        assert.deepEqual(a.metadata!.pushTicketIds, (d.sent as unknown[]).map(() => "r"), `${d.key}: one ticket per message sent`);
      } else {
        assert.deepEqual(has, [], `${d.key}: ${a.channel}/${a.status} carries no ticket evidence`);
      }
    }
    assert.ok(sentPushes > 2000, `checked ${sentPushes}`);
    // Without setting the two keys aside, the digests do differ from main's: the allowance is not vacuous.
    const raw = digestByType(decisions);
    assert.ok(Object.keys(golden.digests).filter((t) => golden.digests[t] !== raw[t]).length > INTENDED.size);
  });
});
