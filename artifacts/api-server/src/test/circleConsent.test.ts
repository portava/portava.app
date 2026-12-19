/**
 * A circle_memberships row does not show that the person in it agreed. What the owner gains from it
 * asks for the accepted invitation. Run: node --import tsx/esm --test src/test/circleConsent.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { confirmedCircleMembers } from "../lib/circleConsent.js";
import { canMessage, circleWithConsent } from "../lib/messagingPermissions.js";
import { syncCircleChatMembers as syncFromLib } from "../lib/chatSync.js";
import { syncCircleChatMembers as syncFromServices } from "../services/groupChatSync.js";
import { makeFailClosedClient } from "./helpers/failClosedSupabase.js";
import { orPredicate } from "./helpers/postgrestOrFilter.js";

const ME = "a", THEM = "b";
type Row = Record<string, string>;
function client(tables: Record<string, Row[] | "down">) {
  return { from(table: string) {
    const tests: Array<(r: Row) => boolean> = [];
    const rows = () => tables[table] === "down" ? { data: null, error: { message: "down" } }
      : { data: ((tables[table] ?? []) as Row[]).filter((r) => tests.every((t) => t(r))), error: null };
    const q: any = {
      select: () => q, eq: (c: string, v: string) => { tests.push((r) => r[c] === v); return q; },
      in: (c: string, v: string[]) => { tests.push((r) => v.includes(r[c]!)); return q; },
      or: (e: string) => { tests.push(orPredicate(e) as (r: Row) => boolean); return q; }, limit: () => q,
      maybeSingle: async () => { const r = rows(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (ok: any, no: any) => Promise.resolve(rows()).then(ok, no),
    };
    return q;
  } } as any;
}
const invite = (status: string, owner = ME, to = THEM) => ({ owner_id: owner, recipient_id: to, status });

describe("circle consent", () => {
  it("keeps only people whose invitation from this owner was accepted", async () => {
    const sc = client({ circle_invites: [invite("accepted"), invite("pending", ME, "c"), invite("accepted", "d", "e")] });
    assert.deepEqual(await confirmedCircleMembers(sc, ME, [THEM, "c", "e"]), { ok: true, ids: new Set([THEM]) });
    assert.deepEqual(await confirmedCircleMembers(client({ circle_invites: "down" }), ME, [THEM]), { ok: false, message: "down" });
  });

  it("messaging: the recipient's circle counts; the sender's only with the recipient's acceptance", async () => {
    const row = (user_id: string) => ({ data: { user_id }, error: null });
    assert.equal((await circleWithConsent(client({}), ME, THEM, row(THEM))).data, true);
    assert.equal((await circleWithConsent(client({}), ME, THEM, row(ME))).data, false);
    assert.equal((await circleWithConsent(client({ circle_invites: [invite("accepted")] }), ME, THEM, row(ME))).data, true);
    assert.equal((await circleWithConsent(client({ circle_memberships: [{ user_id: THEM, other_id: ME }] }), ME, THEM, row(ME))).data, true);
    assert.deepEqual(await circleWithConsent(client({ circle_invites: "down" }), ME, THEM, row(ME)), { data: false, error: { message: "down" } });
  });

  it("canMessage: the sender's own circle opens a direct message only with the recipient's acceptance", async () => {
    const from = "11111111-1111-4111-8111-111111111111", to = "22222222-2222-4222-8222-222222222222";
    // The recipient takes direct messages from friends, and from people in a shared circle.
    const ask = (tables: Record<string, Row[] | "down">) => canMessage(client({ user_message_settings: [{ user_id: to, message_privacy: "friends" }], ...tables }), from, to);
    const own = { circle_memberships: [{ user_id: from, other_id: to }] };
    for (const invites of [[], [invite("pending", from, to)], [invite("declined", from, to)], [invite("accepted", to, from)]]) {
      const v = await ask({ ...own, circle_invites: invites });
      assert.deepEqual([v.verdict, v.relationship_context.sharedCircle, v.degraded ?? false], ["requires_request", false, false], JSON.stringify(invites));
    }
    const agreed = await ask({ ...own, circle_invites: [invite("accepted", from, to)] });
    assert.deepEqual([agreed.verdict, agreed.relationship_context.sharedCircle], ["allowed", true]);
    const theirs = await ask({ circle_memberships: [{ user_id: to, other_id: from }], circle_invites: [] });
    assert.deepEqual([theirs.verdict, theirs.relationship_context.sharedCircle], ["allowed", true], "the recipient put the sender in their own circle");
  });

  it("canMessage: unreadable invitations open nothing and say that the answer is incomplete", async () => {
    const from = "11111111-1111-4111-8111-111111111111", to = "22222222-2222-4222-8222-222222222222";
    const v = await canMessage(client({ user_message_settings: [{ user_id: to, message_privacy: "friends" }], circle_memberships: [{ user_id: from, other_id: to }], circle_invites: "down" }), from, to);
    assert.deepEqual([v.verdict, v.relationship_context.sharedCircle, v.degraded], ["requires_request", false, true]);
  });

  const syncs: Array<[string, (sc: any) => Promise<unknown>]> = [
    ["lib/chatSync", (sc) => syncFromLib(ME, sc)], ["services/groupChatSync", (sc) => syncFromServices(sc, ME)],
  ];
  const chat = (inChat: string[], circle_invites: Row[]) => ({
    profiles: [{ id: ME, name: "Mai", handle: "mai" }],
    message_threads: [{ id: "t", thread_type: "circle", circle_owner_id: ME }],
    circle_memberships: [THEM, "c"].map((other_id) => ({ user_id: ME, other_id })),
    message_thread_members: inChat.map((user_id) => ({ thread_id: "t", user_id, role: user_id === ME ? "owner" : "member", left_at: null })),
    circle_invites,
  });
  for (const [name, sync] of syncs) {
    it(`${name}: a newcomer sits in the circle chat only after accepting; who is in it stays`, async () => {
      const added = async (inChat: string[], invites: Row[]) => {
        const spec = { rows: chat(inChat, invites), inserted: {} as Record<string, any[]>, updated: {} as Record<string, any[]> };
        assert.equal(await sync(makeFailClosedClient(spec)), "t");
        assert.deepEqual((spec.updated.message_thread_members ?? []).filter((u) => u.left_at), [], "nobody is taken out");
        return (spec.inserted.message_thread_members ?? []).flat().map((r) => r.user_id).filter((id) => !inChat.includes(id)).sort();
      };
      assert.deepEqual(await added([ME], [invite("accepted")]), [THEM], "c never accepted");
      assert.deepEqual(await added([ME, "c"], [invite("pending")]), []);
    });

    it(`${name}: unreadable invitations add nobody`, async () => {
      const spec = { rows: chat([ME], []), inserted: {} as Record<string, any[]>,
        failOn: (c: { table: string }) => c.table === "circle_invites" ? { message: "down" } : null };
      const result = await sync(makeFailClosedClient(spec)).catch((e: Error) => { assert.match(e.message, /invitation read failed/); return null; });
      assert.equal(result, null);
      assert.deepEqual(spec.inserted.message_thread_members ?? [], []);
    });
  }
});
