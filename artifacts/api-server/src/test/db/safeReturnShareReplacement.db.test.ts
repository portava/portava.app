/**
 * A second Safe Return share to the same contact replaces the first (4451), and a start has a receipt (4452),
 * in a throwaway clone. The suite takes both off first: the control starts two shares on 0167 alone and must see
 * both stand. Then it installs the numbered files themselves.
 */
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Pool, types } from "pg";

import { HAVE_DB, exec, scalar, seedUser } from "./localDb.ts";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.ts";
import { bodyOf, md5, migration, rollback } from "./proposalFixtures.ts";
import { lit, makeBridge } from "./postgrestSqlBridge.ts";
import { readCurrentGrant, startShare, startShareWithReceipt } from "../../services/safeReturn/SafeReturnLiveShareService.ts";

types.setTypeParser(1184, (v) => v);

const LAYER = migration(4451), UNDO = rollback(4451);
const RECEIPTS = migration(4452), DROP_RECEIPTS = rollback(4452);
const LEDGER = "SELECT coalesce(string_agg(left(filename,4),',' ORDER BY filename),'') FROM public.schema_migration_ledger WHERE filename ~ '^445[12]_'";
const COMMAND = "public.safe_return_start_live_share(uuid,uuid,uuid,integer,uuid,uuid,boolean)";
const CATALOG = `SELECT jsonb_build_object(
  'functions',(SELECT jsonb_agg(jsonb_build_array(proname,md5(prosrc),prosecdef,proconfig,proacl::text)) FROM pg_proc WHERE oid=to_regprocedure('public.start_safe_return_share()')),
  'triggers',(SELECT jsonb_agg(pg_get_triggerdef(oid)||tgenabled::text ORDER BY tgname) FROM pg_trigger
     WHERE tgrelid='public.safe_return_live_shares'::regclass AND NOT tgisinternal)) v`;

it("each rollback names the md5 of its function", () => {
  assert.ok(DROP_RECEIPTS.includes(`IS DISTINCT FROM '${md5(bodyOf(RECEIPTS, "safe_return_start_live_share"))}'`));
  assert.ok(UNDO.includes(`IS DISTINCT FROM '${md5(bodyOf(LAYER, "start_safe_return_share"))}'`));
});

it("a lost, ambiguous or mismatched receipt never triggers a legacy write", async () => {
  const input = { sessionId: randomUUID(), userId: randomUUID(), recipientContactId: randomUUID(),
    reviewedRecipientUserId: randomUUID(), requestId: randomUUID(), recoverOnly: false, durationMinutes: 30 };
  const row = { id: randomUUID(), session_id: input.sessionId, user_id: input.userId, status: "active",
    recipient_contact_id: input.recipientContactId, recipient_user_id: input.reviewedRecipientUserId,
    started_at: "2026-12-23T10:00:00Z", expires_at: "2026-12-23T10:30:00Z" };
  const ok = { outcome: "ok", share: row };
  let writes = 0;
  const call = (rpc: () => Promise<unknown>, recoverOnly = false) => startShareWithReceipt({
    rpc, from: () => { writes++; throw new Error("unexpected insert"); },
  } as unknown as Parameters<typeof startShareWithReceipt>[0], { ...input, recoverOnly });
  for (const data of [null, [], [ok, ok], [{ outcome: "unknown", share: row }],
    ...[{ recipient_user_id: null }, { session_id: randomUUID() }, { user_id: randomUUID() },
      { recipient_contact_id: randomUUID() }, { status: "stopped" }, { expires_at: row.started_at }]
      .map(change => [{ outcome: "replayed", share: { ...row, ...change } }])]) {
    assert.deepEqual(await call(async () => ({ data })), { outcome: "unknown" });
  }
  assert.deepEqual(await call(async () => { throw new Error("lost reply"); }), { outcome: "unknown" });
  // Without the command nothing ran. A first question started nothing for certain; a later one cannot tell about the first.
  for (const code of ["PGRST202", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"]) {
    const absent = async () => ({ data: [ok], error: { code } });
    assert.deepEqual(await call(absent), { outcome: "refused", reason: "not_started" }, code);
    assert.deepEqual(await call(absent, true), { outcome: "unknown" }, code);
    let asked = 0;
    assert.deepEqual(await call(async () => { if (!asked++) throw new Error("lost reply"); return absent(); }), { outcome: "unknown" }, code);
  }
  assert.equal((await call(async () => ({ data: [ok] }))).outcome, "ok");
  assert.equal((await call(async () => ({ data: [{ ...ok, outcome: "replayed" }] }))).outcome, "replayed");
  assert.deepEqual(await call(async () => ({ data: [ok] }), true), { outcome: "unknown" });
  assert.deepEqual(await call(async () => ({ data: [{ outcome: "receipt_missing", share: null }] }), true), { outcome: "refused", reason: "receipt_missing" });
  assert.equal(writes, 0);
});

describe("4451 and 4452: one live share per contact, and a receipt for its start", { skip: !HAVE_DB }, () => {
  let w: World;
  let pool: Pool;
  before(async () => {
    w = await bookingOwnerWorld("share_replace"); pool = new Pool({ connectionString: w.url, max: 4 });
    for (const undo of [DROP_RECEIPTS, UNDO]) await w.root.all(undo);
    assert.equal(await w.root.one(LEDGER), "", "the rollbacks take their receipts back");
  });
  afterEach(async () => { await w?.sweep(); });
  after(async () => { await pool?.end(); await w?.close(); });

  const refused = async (sql: string, why: RegExp) => { await assert.rejects(w.root.all(sql), why); await w.root.all("ROLLBACK"); };
  type Seat = { traveler: string; friend: string; session: string; contact: string };
  /** An open session that allows sharing, with one contact who may see the area. */
  function open(app = true): Seat {
    const traveler = seedUser("share_traveler"), friend = app ? seedUser("share_friend") : "";
    const session = scalar(`INSERT INTO public.safe_return_sessions(user_id,status,timer_start_at,timer_end_at,live_share_enabled)
      VALUES ('${traveler}','active',now(),now()+interval '2 hours',true) RETURNING id`)!;
    return { traveler, friend, session, contact: contact(session, friend) };
  }
  const contact = (session: string, person: string, may = true) => scalar(`INSERT INTO public.safe_return_contacts(session_id,contact_user_id,contact_name,can_receive_live_location)
    VALUES ('${session}',${person ? `'${person}'` : "NULL"},'Friend',${may}) RETURNING id`)!;
  const insert = (s: Seat, over: Partial<Seat & { status: string; minutes: number }> = {}) => {
    const v = { ...s, status: "active", minutes: 30, ...over };
    return `INSERT INTO public.safe_return_live_shares(session_id,user_id,recipient_user_id,recipient_contact_id,status,expires_at) VALUES ('${v.session}','${v.traveler}',
      ${v.friend ? `'${v.friend}'` : "NULL"},${v.contact ? `'${v.contact}'` : "NULL"},'${v.status}',clock_timestamp()+interval '${v.minutes} minutes') RETURNING id::text`;
  };
  const start = (s: Seat, over: Parameters<typeof insert>[1] = {}) => scalar(`SET ROLE service_role; ${insert(s, over)}`)!;
  const state = (id: string) => scalar(`SELECT status||'/'||(stopped_at IS NOT NULL) FROM public.safe_return_live_shares WHERE id='${id}'`);
  const active = (s: Seat) => scalar(`SELECT coalesce(string_agg(id::text,',' ORDER BY started_at),'') FROM public.safe_return_live_shares WHERE session_id='${s.session}' AND status='active'`);
  const events = (id: string) => JSON.parse(scalar(`SELECT coalesce(json_agg(json_build_array(event_type,metadata) ORDER BY created_at),'[]') FROM public.safe_return_events WHERE metadata->>'shareId'='${id}'`)!);
  const rows = (s: Seat) => scalar(`SELECT (SELECT count(*) FROM public.safe_return_live_shares WHERE session_id='${s.session}')||'/'||(SELECT count(*) FROM public.safe_return_events WHERE session_id='${s.session}')`);
  const no = (detail: string) => (e: any) => {
    assert.deepEqual([e.code, e.message, e.detail], ["PT409", "safe_return_share_refused", detail]);
    return true;
  };
  /** Runs `second` while `first` is still being saved, then ends `first`. */
  async function behind(first: string, second: string, end: "COMMIT" | "ROLLBACK" = "COMMIT") {
    const [a, b] = [await w.session(), await w.session()];
    await a.all("BEGIN");
    const got = await a.all(first);
    const waiting = b.all(second).then((r: any) => ({ r }), (e: any) => ({ e }));
    await w.waitingOnLock(b.pid);
    await a.all(end);
    return { first: got as any[], second: (await waiting) as { r?: any[]; e?: any } };
  }
  const bridge = () => makeBridge({
    async request(statements: string[], role: string, claims: Record<string, unknown>): Promise<string> {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims',${lit(JSON.stringify(claims))},true)`);
        let last: any;
        for (const s of statements) last = await c.query(s);
        await c.query("COMMIT");
        const row = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0], v = row ? Object.values(row)[0] : null;
        return typeof v === "string" ? v : JSON.stringify(v ?? null);
      } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    },
    query: async (text: string) => (await pool.query(text)).rows,
  } as any, { url: "http://safe-return-replacement.invalid", tokens: () => ({}) }).client;

  it("CONTROL: on 0167 alone two shares to one contact both stand, and a share lands on a session that closed meanwhile", async () => {
    const s = open(), one = start(s), two = start(s);
    assert.equal(active(s), `${one},${two}`);
    const t = open(), a = await w.session();
    await a.all("BEGIN");
    await a.all(`UPDATE public.safe_return_sessions SET status='safe',closed_at=now() WHERE id='${t.session}'`);
    const share = start(t);
    await a.all("COMMIT");
    assert.equal(active(t), share);
  });

  it("installs once, as one trigger that no client can call, and refuses a second time", async () => {
    const prior = await w.root.one<any>(CATALOG);
    await w.root.all(LAYER);
    const next = await w.root.one<any>(CATALOG);
    assert.equal(next.triggers.length, (prior.triggers ?? []).length + 1);
    assert.deepEqual([prior.functions, next.functions[0][0], next.functions[0][2], next.functions[0][3]], [null, "start_safe_return_share", false, ["search_path=pg_catalog"]]);
    for (const role of ["anon", "authenticated"]) assert.equal(await w.root.one("SELECT has_function_privilege($1::name,'public.start_safe_return_share()','EXECUTE')", [role]), false);
    await refused(LAYER, /already installed/);
    assert.deepEqual(await w.root.one(CATALOG), next);
  });

  it("the second share replaces the first, once and by name; other people and other sessions keep theirs", () => {
    const s = open(), other = open(), friend = seedUser("share_friend");
    const elsewhere = start(other), also = start(s, { friend, contact: contact(s.session, friend) });
    const one = start(s), two = start(s);
    assert.deepEqual([state(one), state(two), state(also), state(elsewhere)], ["stopped/true", "active/false", "active/false", "active/false"]);
    assert.deepEqual(events(one), [["live_share_stopped", { shareId: one, reason: "replaced", replacedBy: two }]]);
    assert.deepEqual([events(two), events(also), events(elsewhere)], [[], [], []]);
  });

  it("the same person under a second contact entry, and a contact without an account, are one contact each", () => {
    const s = open(), first = start(s), again = start(s, { contact: contact(s.session, s.friend) });
    assert.deepEqual([state(first), state(again)], ["stopped/true", "active/false"]);
    const plain = open(false), stranger = contact(plain.session, ""), one = start(plain), beside = start(plain, { contact: stranger }), two = start(plain);
    assert.deepEqual([state(one), state(beside), state(two)], ["stopped/true", "active/false", "active/false"], "two contacts without an account are two people");
  });

  it("an earlier share past its end becomes expired, not stopped", () => {
    const s = open(), one = start(s, { minutes: -1 }), two = start(s);
    assert.deepEqual([state(one), state(two)], ["expired/false", "active/false"]);
    assert.deepEqual(events(one), [["live_share_expired", { shareId: one }]]);
  });

  for (const end of ["COMMIT", "ROLLBACK"] as const) it(`two starts at once: the second waits, and one share is open (first ends with ${end})`, async () => {
    const s = open(), { first, second } = await behind(insert(s), insert(s), end);
    const one = first[0].id, two = second.r![0].id;
    assert.equal(active(s), two);
    assert.equal(events(one).length, end === "COMMIT" ? 1 : 0);
  });

  for (const [name, change, detail] of [
    ["confirmed safe", (s: Seat) => `UPDATE public.safe_return_sessions SET status='safe',closed_at=now() WHERE id='${s.session}'`, "session"],
    ["cancelled", (s: Seat) => `UPDATE public.safe_return_sessions SET status='cancelled',closed_at=now() WHERE id='${s.session}'`, "session"],
    ["sharing switched off", (s: Seat) => `UPDATE public.safe_return_sessions SET live_share_enabled=false WHERE id='${s.session}'`, "session"],
    ["permission withdrawn", (s: Seat) => `UPDATE public.safe_return_contacts SET can_receive_live_location=false WHERE id='${s.contact}'`, "contact"],
    ["contact reassigned", (s: Seat) => `UPDATE public.safe_return_contacts SET contact_user_id='${s.traveler}' WHERE id='${s.contact}'`, "contact"],
    ["contact deleted", (s: Seat) => `DELETE FROM public.safe_return_contacts WHERE id='${s.contact}'`, "contact"],
  ] as const) it(`${name} first, share second: the share waits, is refused, and stores nothing`, async () => {
    const s = open(), { second } = await behind(change(s), insert(s));
    no(detail)(second.e);
    assert.equal(rows(s), "0/0");
  });

  it("a refused start leaves the earlier share as it was", () => {
    const s = open(), one = start(s), before = rows(s);
    exec(`UPDATE public.safe_return_contacts SET can_receive_live_location=false WHERE id='${s.contact}'`);
    assert.throws(() => start(s), /safe_return_share_refused/);
    assert.deepEqual([state(one), rows(s)], ["active/false", before]);
  });

  it("share first, close second: the close waits, and the stored share can no longer be read", async () => {
    const s = open(), { first } = await behind(insert(s), `UPDATE public.safe_return_sessions SET status='safe',closed_at=now() WHERE id='${s.session}'`);
    const grant = await readCurrentGrant(bridge(), first[0].id, s.friend);
    assert.ok("error" in grant, JSON.stringify(grant));
  });

  it("refuses another traveler's session, a foreign or missing contact, and a person the contact does not name", async () => {
    const s = open(), other = open(), db = await w.session();
    for (const [over, detail] of [[{ traveler: other.traveler }, "session"], [{ contact: other.contact }, "contact"], [{ contact: "" }, "contact"], [{ friend: other.friend }, "contact"], [{ friend: "" }, "contact"]] as const)
      await assert.rejects(db.all(insert(s, over)), no(detail), JSON.stringify(over));
    assert.equal(rows(s), "0/0");
    start(s, { traveler: other.traveler, status: "stopped" });
    await db.all("BEGIN ISOLATION LEVEL REPEATABLE READ");
    await assert.rejects(db.all(insert(s)), (e: any) => e.code === "25000");
    await db.all("ROLLBACK");
  });

  it("an event that cannot be written keeps the first share and refuses the second", () => {
    const s = open(), one = start(s);
    exec(`CREATE FUNCTION public.rehearsal_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rehearsal'; END $$;
      CREATE TRIGGER rehearsal_refuse BEFORE INSERT ON public.safe_return_events FOR EACH ROW WHEN (NEW.event_type='live_share_stopped') EXECUTE FUNCTION public.rehearsal_refuse()`);
    try { assert.throws(() => start(s), /rehearsal/); } finally { exec("DROP TRIGGER rehearsal_refuse ON public.safe_return_events; DROP FUNCTION public.rehearsal_refuse()"); }
    assert.equal(active(s), one);
    assert.deepEqual(events(one), []);
  });

  it("a stop by hand that meets the replacement ends the share once", async () => {
    const s = open(), one = start(s);
    const { second } = await behind(insert(s), `UPDATE public.safe_return_live_shares SET status='stopped',stopped_at=now() WHERE id='${one}' AND status='active' RETURNING id`);
    assert.deepEqual(second.r, [], "nothing was active any more");
    assert.equal(events(one).length, 1);
  });

  it("through the server's own start: the second share alone is current, and a closed session is answered as refused", async () => {
    const s = open(), db = bridge();
    const go = () => startShare(db, s.session, s.traveler, s.friend, s.contact, 30);
    const one = await go() as any, two = await go() as any;
    assert.ok(one?.id && two?.id);
    assert.ok("error" in await readCurrentGrant(db, one.id, s.friend));
    assert.ok("share" in await readCurrentGrant(db, two.id, s.friend));
    exec(`UPDATE public.safe_return_sessions SET status='safe',closed_at=now() WHERE id='${s.session}'`);
    assert.equal(await go(), "refused");
  });

  it("rolls back, refuses a changed body or a second rollback, and installs again; the next share ends the doubles left in between", async () => {
    const full = await w.root.one<any>(CATALOG), s = open(), kept = start(s), before = rows(s);
    await w.root.all(`BEGIN; CREATE OR REPLACE FUNCTION public.start_safe_return_share() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS 'BEGIN RETURN NEW; END'`);
    await refused(UNDO.replace(/^BEGIN;$/m, ""), /not the 4451 one/);
    assert.deepEqual(await w.root.one(CATALOG), full);
    await w.root.all(UNDO);
    assert.equal((await w.root.one<any>(CATALOG)).functions, null);
    await refused(UNDO, /not the 4451 one/);
    assert.equal(rows(s), before);
    const beside = start(s);
    assert.equal(active(s), `${kept},${beside}`);
    await w.root.all(LAYER);
    assert.deepEqual(await w.root.one(CATALOG), full);
    assert.equal(active(s), `${kept},${beside}`, "installing changes no stored share");
    const last = start(s);
    assert.equal(active(s), last);
  });

  // Exercise the combined receipt + replacement path last in this disposable clone.
  const issue = (s: Seat, key: string, minutes = 30, recoverOnly = false) =>
    `SELECT outcome,(share).id::text id,(share).expires_at::text expiry FROM public.safe_return_start_live_share(
      '${s.session}','${s.traveler}','${s.contact}',${minutes},${s.friend ? `'${s.friend}'` : "NULL"},'${key}',${recoverOnly})`;
  type Result = { outcome: string; id: string | null; expiry: string | null };

  it("installs the receipt command for service callers only and keeps the original replacement trigger", async () => {
    const prior = await w.root.one(CATALOG);
    await w.root.all(RECEIPTS);
    assert.deepEqual(await w.root.one(CATALOG), prior);
    for (const role of ["anon", "authenticated", "service_role"]) {
      assert.equal(await w.root.one("SELECT has_function_privilege($1::name,$2::text,'EXECUTE')", [role, COMMAND]), role === "service_role");
    }
    exec("INSERT INTO public.feature_flags(flag,enabled) VALUES ('safe_return_enabled',true),('safe_return_live_share_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
  });

  it("the application reads the original receipt through the service client without another insert", async () => {
    const s = open(), db = bridge();
    const input = { sessionId: s.session, userId: s.traveler, recipientContactId: s.contact,
      reviewedRecipientUserId: s.friend, requestId: randomUUID(), recoverOnly: false, durationMinutes: 45 };
    const first = await startShareWithReceipt(db, input);
    assert.ok(first.outcome === "ok");
    assert.deepEqual(await startShareWithReceipt(db, { ...input, recoverOnly: true }), { outcome: "replayed", share: first.share });
    assert.deepEqual(await startShareWithReceipt(db, { ...input, durationMinutes: 60 }), { outcome: "refused", reason: "request_changed" });
    assert.equal(rows(s), "1/1");
  });

  it("the receipt does not keep the contact's account, and a retry after that account is gone is refused", async () => {
    const s = open(), db = await w.session(), sql = issue(s, randomUUID());
    assert.equal(await db.one(sql), "ok");
    const kept = scalar(`SELECT string_agg(metadata::text,' ') FROM public.safe_return_events WHERE session_id='${s.session}'`)!;
    assert.ok(!kept.includes(s.friend) && !kept.includes(s.contact), kept);
    // What the foreign keys of 0167 do when the contact deletes the account.
    exec(`UPDATE public.safe_return_contacts SET contact_user_id=NULL WHERE id='${s.contact}';
          UPDATE public.safe_return_live_shares SET recipient_user_id=NULL WHERE session_id='${s.session}'`);
    assert.equal(await db.one(sql), "not_permitted");
    assert.equal(rows(s), "1/1");
  });

  it("receipt recovery cannot start a share after a lost request or replace a newer share after event removal", async () => {
    const s = open(), db = await w.session(), key = randomUUID(), recover = issue(s, key, 30, true);
    assert.equal(await db.one(recover), "receipt_missing");
    assert.equal(rows(s), "0/0");
    assert.equal(await db.one(issue(s, key)), "ok");
    assert.equal(await db.one(recover), "replayed");
    const replacement = start(s);
    exec(`DELETE FROM public.safe_return_events WHERE session_id='${s.session}' AND metadata->>'requestId'='${key}'`);
    const before = rows(s);
    assert.equal(await db.one(recover), "receipt_missing");
    assert.equal(active(s), replacement);
    assert.equal(rows(s), before);
  });

  it("two simultaneous attempts with the same request produce one grant and exactly one start receipt", async () => {
    const s = open(), key = randomUUID(), sql = issue(s, key);
    const { first, second } = await behind(sql, sql);
    assert.equal(first[0].outcome, "ok");
    assert.ok(first[0].id && first[0].expiry);
    assert.deepEqual(second.r, [{ ...first[0], outcome: "replayed" }]);
    assert.equal(rows(s), "1/1");
    const db = await w.session();
    assert.equal(await db.one(issue(s, key, 60)), "request_changed");
    assert.equal(await db.one(issue({ ...s, contact: contact(s.session, s.friend) }, key)), "request_changed");
    assert.equal(active(s), first[0].id);
    assert.equal(rows(s), "1/1");
  });

  it("a new request through another contact for the same person replaces once and a late retry cannot undo it", async () => {
    const s = open(), db = await w.session(), previous = issue(s, randomUUID());
    const first = (await db.all<Result>(previous))[0]!;
    assert.equal(first.outcome, "ok");
    const next = issue({ ...s, contact: contact(s.session, s.friend) }, randomUUID());
    const [second] = await db.all<Result>(next);
    assert.equal(second!.outcome, "ok");
    assert.notEqual(first.id, second!.id);
    assert.equal(await db.one(previous), "ended");
    assert.deepEqual(await db.all(next), [{ ...second, outcome: "replayed" }]);
    assert.equal(active(s), second!.id);
    assert.equal(state(first.id!), "stopped/true");
    assert.equal(rows(s), "2/3");
  });

  it("an off-app retry cannot renew an expired grant or override revoked consent", async () => {
    const s = open(false), db = await w.session(), sql = issue(s, randomUUID());
    assert.equal(await db.one(sql), "ok");
    assert.equal(await db.one(sql), "replayed");
    exec(`UPDATE public.safe_return_contacts SET can_receive_live_location=false WHERE id='${s.contact}'`);
    assert.equal(await db.one(sql), "not_permitted");
    exec(`UPDATE public.safe_return_contacts SET can_receive_live_location=true WHERE id='${s.contact}';
          UPDATE public.safe_return_live_shares SET started_at=now()-interval '31 minutes', expires_at=now()-interval '1 minute' WHERE session_id='${s.session}'`);
    assert.equal(await db.one(sql), "ended");
    assert.equal(rows(s), "1/1");
  });

  it("a missing receipt rolls back the replacement and the original share stays current", async () => {
    const s = open(), db = await w.session(), first = issue(s, randomUUID()), next = issue(s, randomUUID());
    assert.equal(await db.one(first), "ok");
    const original = active(s);
    exec(`CREATE FUNCTION public.rehearsal_skip_receipt() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
      CREATE TRIGGER rehearsal_skip_receipt BEFORE INSERT ON public.safe_return_events
      FOR EACH ROW WHEN (NEW.event_type='live_share_started') EXECUTE FUNCTION public.rehearsal_skip_receipt()`);
    try {
      await assert.rejects(db.all(next), /Missing start receipt/);
    } finally {
      exec("DROP TRIGGER rehearsal_skip_receipt ON public.safe_return_events; DROP FUNCTION public.rehearsal_skip_receipt()");
    }
    assert.equal(active(s), original);
    assert.equal(rows(s), "1/1");
    assert.equal(await db.one(first), "replayed");
    assert.equal(await db.one(next), "ok");
    assert.equal(rows(s), "2/3");
  });

  it("rollback preserves receipts, and a legacy replacement survives reinstallation and a delayed retry", async () => {
    const s = open(), db = await w.session(), sql = issue(s, randomUUID());
    assert.equal(await db.one(sql), "ok");
    await refused(UNDO, /Roll back 4452 before 4451/);
    await refused(RECEIPTS, /already exists/);
    assert.equal(await db.one(sql), "replayed", "the refused rollback preserves the command and receipt");
    assert.equal(rows(s), "1/1");
    await w.root.all(`BEGIN; CREATE OR REPLACE FUNCTION public.safe_return_start_live_share(p_session_id uuid,p_user_id uuid,p_contact_id uuid,p_minutes integer,
      p_recipient uuid,p_request_id uuid,p_recover_only boolean) RETURNS TABLE (outcome text, share public.safe_return_live_shares) LANGUAGE sql AS 'SELECT NULL::text,NULL::public.safe_return_live_shares'`);
    await refused(DROP_RECEIPTS.replace(/^BEGIN;$/m, ""), /not the 4452 one/);
    await w.root.all(DROP_RECEIPTS);
    await refused(DROP_RECEIPTS, /not the 4452 one/);
    assert.equal(rows(s), "1/1");
    const legacy = start(s);
    await w.root.all(RECEIPTS);
    assert.equal(await db.one(sql), "ended");
    assert.equal(active(s), legacy);
    assert.equal(rows(s), "2/2");
    await w.root.all(DROP_RECEIPTS);
    await w.root.all(UNDO);
    await refused(RECEIPTS, /Apply 4451 before 4452/);
  });
});
