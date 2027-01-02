/**
 * Ana's trusted circle in a small database, for circleBlocks.test.ts and circleChatDoors.test.ts.
 *
 * The statements run one after the other, and other work can run before each of them. A query method that is not written
 * out here is ignored: a filter this fake does not know lets a row through, so a door is never closed by the fake.
 */
import { vocabulary } from "./enumAwareSupabase.js"; import { threadRoleRefusal } from "./failClosedSupabase.js";
import { orPredicate } from "./postgrestOrFilter.js";

export const [ANA, BEN, CAM, DAN] = ["a", "b", "c", "d"].map((c) => `${c.repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string, string];
export const INVITE = "eeeeeeee-1111-4111-8111-111111111111", UNKNOWN = "ffffffff-1111-4111-8111-111111111111";
export const JOINED = "2026-11-01T00:00:00.000Z", LEFT = "2026-12-01T00:00:00.000Z";
export type Row = Record<string, any>;
type Op = { table: string; kind: string; n: number };
export const DIRECTIONS = [["the owner blocked", ANA, BEN], ["the invited person blocked", BEN, ANA]] as const;

/**
 * The labels of event_visibility that the schema of the repository has, and the two that eventAudienceProposal.sql would
 * add. Without `eventAudiences: "proposed"` a filter or a write that names another label is refused, as Postgres does.
 */
const PROPOSED = ["circle", "trip"];
const unknownAudience = (proposed: boolean, values: unknown[]): Row | null => {
  const bad = values.flat().find((v) => typeof v === "string" && !vocabulary().values.get("events.visibility")!.has(v) && !(proposed && PROPOSED.includes(v)));
  return bad === undefined ? null : { code: "22P02", message: `invalid input value for enum event_visibility: "${bad}"` };
};

/** Ana's circle: Cam is in it and in its chat. Ben has a pending invitation. */
export function world(over: { fail?: (op: Op) => boolean; rpc?: (name: string, args: Row) => Row; eventAudiences?: "proposed" } = {}) {
  const tables: Record<string, Row[]> = {
    profiles: [ANA, BEN, CAM, DAN].map((id) => ({ id, name: "N", handle: "n", account_status: "active" })),
    message_threads: [{ id: "chat", thread_type: "circle", circle_owner_id: ANA }],
    circle_memberships: [{ user_id: ANA, other_id: CAM }],
    circle_invites: [
      { id: "cam", owner_id: ANA, recipient_id: CAM, status: "accepted", responded_at: JOINED, created_at: JOINED },
      { id: INVITE, owner_id: ANA, recipient_id: BEN, status: "pending", responded_at: null, created_at: JOINED },
    ],
    message_thread_members: [ANA, CAM].map((user_id) => ({ thread_id: "chat", user_id, role: "member", joined_at: JOINED, left_at: null })),
    blocks: [],
  };
  const counts = new Map<string, number>(), writes: string[] = [], rpcs: string[] = [];
  let meanwhile: ((n: number) => Promise<void>) | null = null, count = 0, inside = false, last: Promise<unknown> = Promise.resolve();
  const from = (table: string): any => {
    const tests: Array<(r: Row) => boolean> = [], audiences: unknown[] = [];
    const asks = (c: string, v: unknown) => { if (table === "events" && c === "visibility") audiences.push(v); };
    let kind = "select", payload: Row[] = [], ignore = false, head = false;
    const answer = (): { data: Row[] | null; error: Row | null } => {
      const key = `${table}:${kind}`, n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (kind !== "select") writes.push(key);
      if (over.fail?.({ table, kind, n })) return { data: null, error: { code: "57P01", message: "no answer" } };
      const stored = table === "events" && kind !== "select" ? payload.map((r) => r.visibility) : [];
      const refused = unknownAudience(over.eventAudiences === "proposed", [...audiences, ...stored]) ?? (kind === "select" || kind === "delete" ? null : threadRoleRefusal(table, payload));
      if (refused) return { data: null, error: refused };
      const all = (tables[table] ??= []), rows = all.filter((r) => tests.every((t) => t(r)));
      if (kind === "update") for (const r of rows) Object.assign(r, payload[0]);
      if (kind === "delete") tables[table] = all.filter((r) => !rows.includes(r));
      if (kind !== "insert" && kind !== "upsert") return { data: structuredClone(rows), error: null };
      const keys = ({ circle_memberships: ["user_id", "other_id"], blocks: ["blocker_id", "blocked_id"], message_thread_members: ["thread_id", "user_id"] } as Row)[table] ?? ["id"];
      const written = payload.flatMap((row) => { // as the database answers: the row that is stored now, with its id
        const there = kind === "upsert" ? all.find((r) => keys.every((k: string) => r[k] === row[k])) : undefined;
        if (there && ignore) return [];
        const now: Row = there ? Object.assign(there, row) : { id: `row-${all.length}`, ...row };
        if (!there) all.push(now);
        return [now];
      });
      return { data: structuredClone(written), error: null };
    };
    const run = async (): Promise<{ data: Row[] | null; error: Row | null; count?: number }> => {
      if (inside) return answer();
      const turn = last.then(async () => {
        if (meanwhile) { inside = true; try { await meanwhile(count++); } finally { inside = false; } }
        return answer();
      });
      last = turn;
      return turn;
    };
    const one = async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; };
    const list = async () => { const r = await run(); return { ...r, data: head ? null : r.data, ...(r.data ? { count: r.data.length } : {}) }; };
    const where = (t: (r: Row) => boolean) => { tests.push(t); return q; };
    const known: any = {
      select: (_c?: string, o?: Row) => { head = o?.head === true; return q; }, order: () => q, limit: () => q, range: () => q,
      eq: (c: string, v: unknown) => { asks(c, v); return where((r) => r[c] === v); }, neq: (c: string, v: unknown) => where((r) => r[c] !== v),
      is: (c: string, v: unknown) => where((r) => (r[c] ?? null) === v), in: (c: string, v: unknown[]) => { asks(c, v); return where((r) => v.includes(r[c])); },
      gt: (c: string, v: any) => where((r) => r[c] > v), gte: (c: string, v: any) => where((r) => r[c] >= v), lt: (c: string, v: any) => where((r) => r[c] < v), not: () => q,
      or: (e: string) => where(orPredicate(e) as (r: Row) => boolean),
      update: (p: Row) => { kind = "update"; payload = [p]; return q; },
      insert: (p: Row | Row[]) => { kind = "insert"; payload = [p].flat(); return q; },
      upsert: (p: Row | Row[], o?: Row) => { kind = "upsert"; payload = [p].flat(); ignore = o?.ignoreDuplicates === true; return q; },
      delete: () => { kind = "delete"; return q; },
      maybeSingle: one, single: one, then: (done: any, failed: any) => list().then(done, failed),
    };
    const q: any = new Proxy(known, { get: (t, k) => t[k] ?? (() => q) });
    return q;
  };
  const user = { id: BEN };
  const sc: any = { from, rpc: async (name: string, args: Row) => { rpcs.push(name); return over.rpc?.(name, args) ?? { data: null, error: { code: "PGRST202", message: "no function" } }; }, auth: { getUser: async () => ({ data: { user }, error: null }) } };
  return {
    sc, tables, writes, rpcs, counts, as: (id: string) => { user.id = id; },
    block: (by: string, whom: string) => { tables.blocks!.push({ id: `block-${tables.blocks!.length}`, blocker_id: by, blocked_id: whom }); },
    invite: (id = INVITE) => tables.circle_invites!.find((r) => r.id === id)!,
    inCircle: (id: string, owner = ANA) => tables.circle_memberships!.some((r) => r.user_id === owner && r.other_id === id),
    seat: (id: string) => tables.message_thread_members!.find((r) => r.user_id === id),
    open: (id: string) => tables.message_thread_members!.some((r) => r.user_id === id && r.left_at === null),
    join: (id: string, left_at: string | null = null) => {
      tables.circle_memberships!.push({ user_id: ANA, other_id: id });
      tables.message_thread_members!.push({ thread_id: "chat", user_id: id, role: "member", joined_at: JOINED, left_at });
      Object.assign(tables.circle_invites!.find((r) => r.recipient_id === id)!, { status: "accepted", responded_at: JOINED });
    },
    /** Runs `work` with `other` before each of its statements; answers how many there were. */
    async during(work: () => Promise<unknown>, other: (n: number) => Promise<void> = async () => {}) {
      count = 0; meanwhile = other;
      await work();
      for (let i = 0; i < 100; i += 1) await null; // an announcement is not awaited by the sync
      meanwhile = null;
      return count;
    },
  };
}
export type World = ReturnType<typeof world>;
