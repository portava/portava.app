/**
 * Two server processes that look at one person at the same moment store one
 * Compass notice. What each process sends to the database is recorded from the
 * real producer; both are then sent to PostgreSQL over two connections at once.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { HAVE_DB, currentDatabaseUrl, exec, jsonLiteral, removeAtEnd, rows } from "./localDb.ts";
import { lisbon } from "../helpers/noticesWorld.ts";
import type { Row } from "../helpers/noticesDb.ts";
import { tellOnePerson } from "../../compass/CompassNoticeProducer.ts";
import { invalidateFlagsCache } from "../../compass/flags.ts";

const DAY = 86_400_000;

/** What one process would write, for a person who was told `before`. */
async function decision(me: string, before: Row[]): Promise<Row> {
  const db = lisbon(me);
  db.tables.notifications = structuredClone(before);
  let sent: Row | null = null;
  db.rpc = async (_name, args) => { sent = args; return { data: { outcome: "duplicate", reason: "recorded only" }, error: null }; };
  invalidateFlagsCache();
  await tellOnePerson(db as any, me);
  assert.ok(sent, "the process had something to tell");
  return sent;
}

/** One connection; it stays in its transaction for a moment after the write. */
function send({ p_row, p_fence }: Row): Promise<number> {
  const script = `BEGIN; SET LOCAL ROLE service_role; SELECT public.notification_insert_unless_duplicate(${jsonLiteral(p_row)}, ${jsonLiteral(p_fence)})->>'outcome'; SELECT pg_sleep(0.3); COMMIT;`;
  return new Promise((done, failed) => {
    const child = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", currentDatabaseUrl()], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", failed); child.on("close", (code) => done(code ?? -1));
    child.stdin.end(script);
  });
}

describe("two processes at one person", { skip: !HAVE_DB }, () => {
  it("store one notice, and the next one only when it is due", async () => {
    const me = randomUUID();
    removeAtEnd(me);
    exec(`INSERT INTO auth.users (id, email) VALUES ('${me}', '${me}@local.test'); INSERT INTO public.profiles (id, handle, name) VALUES ('${me}', 'n_${me.slice(0, 8)}', 'n') ON CONFLICT (id) DO NOTHING;`);
    const stored = () => rows<Row>(`SELECT id, user_id, event_type, source_type, source_id, created_at FROM public.notifications WHERE user_id = '${me}' ORDER BY created_at DESC`);
    try {
      // The other process may have picked another kind (a switch changed in between); it collides all the same.
      const one = await decision(me, []), other = await decision(me, []);
      other.p_row = { ...other.p_row, event_type: "compass.notice.trending_city", source_id: "trending:x" };
      await Promise.all([send(one), send(other)]);
      assert.equal(stored().length, 1);

      const earlier = stored().map((n) => ({ ...n, created_at: new Date(Date.parse(n.created_at) - 2 * DAY).toISOString() }));
      const [next, again] = [await decision(me, earlier), await decision(me, earlier)];
      await Promise.all([send(next), send(again)]);
      assert.equal(stored().length, 2, "two days later there is one more");
    } finally {
      exec(`DELETE FROM public.notifications WHERE user_id = '${me}'; DELETE FROM public.profiles WHERE id = '${me}'; DELETE FROM auth.users WHERE id = '${me}';`);
    }
  });
});
