/**
 * Somebody who hosts a group chat deletes their account: the group keeps a host.
 *
 * The deletion is the real one, on a PostgreSQL built from the migrations. Only the Auth and Storage providers are
 * stand-ins. Every account here is invented, and every assertion reads the tables and not the answer of the deletion.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { LIST_FILE } from "../../scripts/renderTableRulings.js";
import { executeAccountDeletion } from "../../services/accountDeletion/AccountDeletionService.js";
import { interruptionHarness, nth, type Row } from "../helpers/accountDeletionInterruption.js";
import { enableSyntheticDeletion } from "../helpers/permanentDeletionRollout.js";
import { openPressedLayoverDb, PRESSED_SKIP_REASON, type PressedDb } from "./pressedLayoverDb.js";
import { lit } from "./postgrestSqlBridge.js";

describe("a host of a group chat deletes their account", { skip: PRESSED_SKIP_REASON }, () => {
  enableSyntheticDeletion();
  let db: PressedDb, h: ReturnType<typeof interruptionHarness>;

  before(async () => {
    db = await openPressedLayoverDb();
    await db.exec(readFileSync(LIST_FILE, "utf8")); // what the owner approved for single tables, as the deletion asks for it
    const admin = (await db.seedUser("group-host-operator")).id;
    await db.exec(`UPDATE public.profiles SET role = 'admin' WHERE id = ${lit(admin)}`);
    h = interruptionHarness(db, admin);
  });
  after(async () => { await db?.close(); });

  const person = async () => (await db.seedUser("group-host")).id;
  /** A group with these people, who joined a day apart in this order, and one message of the last of them. */
  async function group(...members: Array<[who: string, role: "admin" | "member"]>): Promise<string> {
    const id = randomUUID();
    await db.exec(`INSERT INTO public.message_threads(id, thread_type, created_by, title) VALUES (${lit(id)}, 'group', ${lit(members[0]![0])}, 'Synthetic group');
      INSERT INTO public.message_thread_members(thread_id, user_id, role, joined_at) VALUES ${members.map(([who, role], day) => `(${lit(id)}, ${lit(who)}, ${lit(role)}, now() - interval '${30 - day} days')`).join(", ")};
      INSERT INTO public.messages(thread_id, sender_id, body) VALUES (${lit(id)}, ${lit(members.at(-1)![0])}, 'synthetic')`);
    return id;
  }
  const people = async (id: string) => (await db.query<Row>(`SELECT user_id, role FROM public.message_thread_members WHERE thread_id = ${lit(id)} AND left_at IS NULL ORDER BY joined_at`)).map((r) => [r.user_id, r.role]);
  const messages = async (id: string) => (await db.query<Row>(`SELECT count(*)::int AS n FROM public.messages WHERE thread_id = ${lit(id)}`))[0]!.n;
  type Leaving = Awaited<ReturnType<typeof h.requested>>;
  async function finish(leaving: Leaving) {
    const out = await executeAccountDeletion(h.worker(leaving.user).client, leaving.user, leaving.opts);
    assert.deepEqual([out.ok, out.steps.filter(({ ok }) => !ok)], [true, []]);
    assert.equal(await h.authPresent(leaving.user), false, "the account itself is gone");
    assert.equal((await h.receiptOf(leaving.generation)).status, "completed");
  }

  it("the last host: the member who is there longest follows, in every group of theirs, and nobody else changes", async () => {
    const leaving = await h.requested(), { user } = leaving, [first, second] = [await person(), await person()];
    const last = await group([user, "admin"], [first, "member"], [second, "member"]);
    const again = await group([second, "member"], [user, "admin"], [first, "member"]);
    const two = await group([user, "admin"], [first, "member"], [second, "admin"]);
    const guest = await group([first, "admin"], [user, "member"], [second, "member"]);

    await finish(leaving);

    assert.deepEqual(await people(last), [[first, "admin"], [second, "member"]]);
    assert.deepEqual(await people(again), [[second, "admin"], [first, "member"]]);
    assert.deepEqual(await people(two), [[first, "member"], [second, "admin"]], "it still had a host");
    assert.deepEqual(await people(guest), [[first, "admin"], [second, "member"]], "they were no host here");
    for (const id of [last, again, two, guest]) assert.equal(await messages(id), 1, "what the others wrote stays");
  });

  it("a deletion that stops right after the account is gone has already left one host", async () => {
    const leaving = await h.requested(), [first, second] = [await person(), await person()];
    const id = await group([leaving.user, "admin"], [first, "member"], [second, "member"]);
    const dying = h.worker(leaving.user, { mode: "stop-after", at: nth("auth.deleteUser") });
    await executeAccountDeletion(dying.client, leaving.user, leaving.opts).catch(() => {});
    assert.equal(dying.hit(), "auth.deleteUser", "the process stopped there");
    assert.notEqual((await h.receiptOf(leaving.generation)).status, "completed");
    assert.deepEqual(await people(id), [[first, "admin"], [second, "member"]]);
    assert.equal(await messages(id), 1);
  });

  it("CONTROL: without the trigger of 4476 the same deletion leaves the group without a host", async () => {
    const leaving = await h.requested(), first = await person(), id = await group([leaving.user, "admin"], [first, "member"]);
    const trigger = (state: "DISABLE" | "ENABLE") => db.exec(`ALTER TABLE public.message_thread_members ${state} TRIGGER telegraph_group_host_erased`);
    await trigger("DISABLE");
    try { await finish(leaving); } finally { await trigger("ENABLE"); }
    assert.deepEqual(await people(id), [[first, "member"]]);
  });
});
