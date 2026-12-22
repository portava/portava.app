/**
 * acceptRecoverySchedules — every single-fault interruption of one accept, as
 * data. Not a test file. messagingAcceptInterruption.test.ts asserts over the
 * records; the lab's matrix tool prints the same records.
 *
 * One record is one world: an accept under the named fault, then the recipient
 * trying again at once through a NEW process, then again ten minutes later
 * through another. Time passes by moving the new process's clock.
 */
import {
  makeWorld, oldConversation, killAfter, killBefore, loseReply, nth, gate, PAST_LEASE_MS, BEN,
  type Op, type Picture, type Reply, type World, type Api,
} from "./acceptRecoveryWorld.ts";

export interface Schedule {
  id: string;
  kind: "crash" | "lost-reply";
  /** The people have an older conversation both of them left. */
  rejoin?: boolean;
  /** Did the named statement reach storage? */
  stored: boolean;
  label: string;
  n?: number;
  /** Make the conversation fail definitely first, so the handler restores the request. */
  refuseThread?: boolean;
}

export interface Record_ {
  schedule: Schedule;
  first: Reply; afterFirst: Picture;
  soon: Reply; afterSoon: Picture;
  later: Reply; afterLater: Picture;
  /** Did the accept ever issue the named statement? The frozen source has no request:hold. */
  fired: boolean;
  /** Is the request still offered to the recipient after the fault? */
  listed: boolean;
  store: string;
}

const both = (kind: Schedule["kind"], label: string, extra: Partial<Schedule> = {}): Schedule[] =>
  [false, true].map((stored) => ({
    id: `${kind} ${stored ? "after" : "before"} ${label}${extra.n ? `#${extra.n}` : ""}${extra.rejoin ? " (old conversation)" : ""}`,
    kind, stored, label, ...extra,
  }));

export const SCHEDULES: Schedule[] = [
  ...both("crash", "request:accept"),
  ...both("crash", "thread:create"),
  ...both("crash", "request:hold"),
  ...both("crash", "members:create"),
  ...both("crash", "preview:insert"),
  ...both("crash", "thread:activity"),
  ...both("crash", "trust:award", { n: 1 }),
  ...both("crash", "trust:award", { n: 2 }),
  ...both("crash", "request:restore", { refuseThread: true }),
  ...both("crash", "request:accept", { rejoin: true }),
  ...both("crash", "members:rejoin", { rejoin: true }),
  { id: "crash after the 200 reached the client", kind: "crash", stored: true, label: "reply:sent" },
  ...both("lost-reply", "request:accept"),
  ...both("lost-reply", "thread:create"),
  ...both("lost-reply", "request:hold"),
  ...both("lost-reply", "members:create"),
  ...both("lost-reply", "members:rejoin", { rejoin: true }),
  ...both("lost-reply", "request:restore", { refuseThread: true }),
  ...both("lost-reply", "preview:insert"),
  ...both("lost-reply", "thread:activity"),
  ...both("lost-reply", "trust:award", { n: 1 }),
];

export async function runSchedule(s: Schedule, open?: Parameters<typeof makeWorld>[0]): Promise<Record_> {
  const w: World = await makeWorld(open);
  try {
    if (s.rejoin) await oldConversation(w, { ana: "2026-11-01T00:00:00.000Z", ben: "2026-11-02T00:00:00.000Z" });
    const api: Api = await w.api();
    let first: Reply;
    let fired = false;
    if (s.label === "reply:sent") {
      // Two reads can be the first statement after the reply. Each waits to see
      // whether the reply comes; if it does, nothing from then on is stored, and
      // the process dies. If not, the read belongs before the reply and goes on.
      const hold = gate(), pause = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms));
      let replied = false;
      let reply: Promise<Reply>;
      w.gw.before = async (op) => {
        if (!replied && op.label !== "read:feature_flags" && op.label !== "read:message_threads") return undefined;
        if (!replied && !(await Promise.race([reply.then(() => true), pause(1000)]))) return undefined;
        fired = true;
        await hold.arrive();
        return { drop: true };
      };
      reply = api.accept().then((r) => { replied = true; return r; });
      first = await reply;
      await Promise.race([hold.reached, pause(5000)]);
      await api.kill();
      hold.open();
    } else {
      const named = nth(s.label, s.n ?? 1);
      const match = (op: Op) => named(op) && (fired = true);
      if (s.kind === "crash") (s.stored ? killAfter : killBefore)(w, api, match);
      else loseReply(w, match, s.stored);
      if (s.refuseThread) {
        const inner = w.gw.before;
        w.gw.before = async (op) => op.label === "thread:create" ? { error: { status: 400, code: "23514", message: "refused by the schedule" } } : inner?.(op);
      }
      first = await api.accept();
    }
    await w.settle();
    w.gw.before = null; w.gw.after = null;
    const afterFirst = await w.picture();
    const second = await w.api();
    const list = await second.call(BEN, "GET", "/me/message-requests");
    const listed = (list.body?.requests ?? []).length > 0;
    const soon = await second.accept();
    await w.settle();
    const afterSoon = await w.picture();
    const third = await w.api({ clockOffsetMs: PAST_LEASE_MS });
    const later = await third.accept();
    await w.settle();
    const afterLater = await w.picture();
    return { schedule: s, fired, first, afterFirst, listed, soon, afterSoon, later, afterLater, store: w.gw.store.kind };
  } finally { await w.close(); }
}
