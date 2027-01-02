/**
 * The Roam rollout window, carried out from its first step to its last as docs/qualification/roam/apply-4428-4432.md
 * writes it, and then its rollback, on one throwaway clone. The order, the waiting time, the settings, the ledger row, the
 * two checks before 4343 and the questions to the database are read from that page, so it cannot say something else than
 * what ran here. 4330 stays installed, so its own checks run before 4343 only.
 *
 * The clone has every migration, so it is taken back first. The rollbacks do not lead to the state before 4343: that one
 * and 4369 keep some of their protections. `before4343` removes those too, by turning 4343's own list of edits around.
 * What still differs from a real database before 4343: the files between and after those of the window are installed.
 * That does not matter for them. Each one checks the digest of what it changes, they install as if for the first time, and
 * afterwards the catalog is the one of the migrated chain. The paired stop needs one of the others, 4353: without it no
 * mixed service can be read, so no paired stop can exist.
 *
 * Not shown: a hosted database, the planner's connection, and the server's switch. A worker here is the production loop.
 * run-tests.sh: before any suite that rebuilds the database.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import { checksumOf, guardAgainstSecondPlanner, isSkipOverride, listMigrationFiles, planApply, readOrderOverrides, runPlan, type LedgerRow } from "../../../../../scripts/src/apply-migrations.ts";
import { HAVE_DB } from "./localDb.ts";
import { bookingOwnerWorld, type Session, type World } from "./bookingOwnerWorld.ts";
import { roamWorld, type RoamWorld, type Stop } from "./bookingOwnerRoamWorld.ts";
import { migratedCatalogAndRows } from "./migratedCatalogSnapshot.ts";
import { bare, migration, noticesOff, rollback } from "./proposalFixtures.ts";
import { pairWorld, pause, type Pair, type PairWorld } from "./trailPairWorld.ts";

type Json = Record<string, any>;
const DOCS = new URL("../../../../../docs/qualification/roam/", import.meta.url);
const page = readFileSync(new URL("apply-4428-4432.md", DOCS), "utf8"), recovery = readFileSync(new URL("coordinator-recovery.md", DOCS), "utf8");
const section = (title: string, text = page) => { const found = text.split(/^## /m).filter((s) => s.startsWith(`${title}\n`)); assert.equal(found.length, 1, title); return found[0]!.slice(title.length).trim(); };
const numbers = (text: string) => (text.match(/\b4\d{3}\b/g) ?? []).map(Number);
/** The one SQL block of a section that holds this text. */
const blocks = (text: string) => [...text.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]!);
const sqlWith = (title: string, text: string) => { const found = blocks(section(title)).filter((s) => s.includes(text)); assert.equal(found.length, 1, text); return found[0]!; };

const ORDER = numbers(section("Order").split("\n")[0]!);
const BACK = numbers(section("Rollback").split("\n").find((line) => line.startsWith("4474"))!);
const RECEIPT = sqlWith("The window", "INSERT INTO public.schema_migration_ledger");
const PAIRED = sqlWith("The window", "roam_approval_restarts");
const BY_HAND = sqlWith("Locks", "SET lock_timeout"), SETTINGS = BY_HAND.split("\n").filter((line) => line.startsWith("SET ")).join("\n");
const UNANSWERED = sqlWith("Rollback", "roam_dispatch_digest"), UNRECORDED = sqlWith("Rollback", "roam_coord_operations");
const WITHDRAWN = sqlWith("Rollback", "w.person"), HOLDS = sqlWith("Rollback", "p.state='reconfirm'");
const QUESTIONS = [UNANSWERED, UNRECORDED, WITHDRAWN, HOLDS];
/** What the first two files refuse on, which is not about Roam. */
const NOTICES = sqlWith("Rollback", "trip_departure_notices"), PAYMENTS = sqlWith("Rollback", "trail_fare_instructions");
/** Step 2, and the two checks before 4343: how many reviews it has to read, and who has been in a transaction for long. */
const WAIT = Number(/^2\. .*\*\*Wait (\d+) seconds\*\*/m.exec(section("The window"))![1]);
const [, REVIEWS, LIMIT] = /^1\. `(SELECT count[^`]+)` Up to about ([\d,]+),/m.exec(section("Locks"))!;
const OLD_TRANSACTIONS = sqlWith("Locks", "pg_stat_activity");
/** What a rollback file looks for before it refuses with this message. */
const lookedFor = (n: number, message: string) => { const found = [...rollback(n).matchAll(/IF EXISTS\(SELECT (FROM (?:(?!IF EXISTS)[\s\S])*?)\)\s*THEN RAISE EXCEPTION '([^']*)'/g)].filter((m) => m[2] === message); assert.equal(found.length, 1, message); return found[0]![1]!; };
const COUNTED = "A withdrawn guest would be counted again", RUNNING = "A withdrawal hold is still running";
const FILES = listMigrationFiles(), DISK = FILES.map((filename) => ({ filename, sql: readFileSync(new URL(`../../migrations/${filename}`, import.meta.url), "utf8") }));
const fileOf = (n: number) => FILES.find((f) => f.startsWith(`${n}_`))!, number = (file: string) => Number(file.slice(0, 4));

it("the page names one order for the way in and one for the way back", () => {
  assert.deepEqual(ORDER, [4343, 4363, 4369, 4391, 4428, 4429, 4430, 4431, 4432, 4433, 4434]);
  assert.deepEqual([...ORDER].reverse(), BACK.filter((n) => ORDER.includes(n)));
  // The table of the other page is about Roam only, and 4433 is not Roam.
  const table = [...section("Present rollback order", recovery).matchAll(/^\| \d+ \| \[(\d{4})\]/gm)].map((m) => Number(m[1]));
  assert.deepEqual(BACK.filter((n) => n !== 4433), table.slice(0, table.indexOf(4343) + 1));
  assert.match(SETTINGS, /^SET lock_timeout = '2s';\nSET statement_timeout = '30s';$/);
});

it("this suite runs every SQL block of the page, and two questions are what the 4391 rollback itself looks for", () => {
  assert.deepEqual(blocks(page), [RECEIPT, PAIRED, BY_HAND, OLD_TRANSACTIONS, ...QUESTIONS, NOTICES, PAYMENTS]);
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  assert.ok(flat(rollback(4440)).includes(flat(PAYMENTS).replace(/^SELECT .*? FROM /, "SELECT FROM ").replace(/;$/, "")), "what 4440 itself looks for");
  for (const [question, message] of [[WITHDRAWN, COUNTED], [HOLDS, RUNNING]] as const) assert.ok(flat(question).endsWith(`${flat(lookedFor(4391, message))};`), message);
});

/** 4343's own list of edits, turned around, and what the rollbacks of 4343 and 4369 leave on purpose. */
function before4343() {
  const list = /FOR change IN SELECT \* FROM \(VALUES([\s\S]*?)\) AS edits/.exec(migration(4343))![1]!.replace(/^\s*--.*$/gm, "");
  const texts = [...list.matchAll(/\$a\$([\s\S]*?)\$a\$|'((?:[^']|'')*)'/g)].map((m) => m[1] ?? m[2]!.replace(/''/g, "'"));
  assert.equal(texts.length % 3, 0);
  const edits = [];
  for (let i = 0; i < texts.length; i += 3) edits.push(texts.slice(i, i + 3) as [string, string, string]);
  assert.equal(edits.length, 9);
  return `BEGIN;
    DROP TABLE public.roam_approval_restarts;
    DROP TRIGGER roam_revoke_member ON public.trip_members;
    DROP FUNCTION public.roam_revoke_member(); DROP FUNCTION public.roam_forget_member_consent(uuid,uuid);
    ALTER TABLE public.roam_trip_links DROP COLUMN roster_revision;
    DROP TRIGGER trail_guard_retired_replacement ON public.trail_mixed_recoveries;
    DROP FUNCTION public.trail_guard_retired_replacement(); DROP TABLE public.trail_retired_replacements;
    ${edits.map(([fn, prior, now]) => `DO $undo$ DECLARE body text:=pg_get_functiondef('public.${fn}'::regprocedure); now_text text:=$now$${now}$now$; BEGIN
      IF length(body)-length(replace(body,now_text,''))<>length(now_text) THEN RAISE EXCEPTION 'fixture: 4343 text in ${fn}'; END IF;
      EXECUTE replace(body,now_text,$prior$${prior}$prior$); END $undo$;`).join("\n")}
    COMMIT;`;
}

describe("the Roam rollout window from its first step to its last", { skip: !HAVE_DB }, () => {
  let w: World, r: RoamWorld, x: PairWorld, editor: Session, forgotten: Session, chain: Json, early: Json;
  let p: Pair, other: ReturnType<typeof randomUUID>, now: Record<string, string>, paid: Json, sentRow: Json, lateLost: Stop;
  const s = {} as Record<"sent" | "old" | "revived" | "back" | "gone" | "withdrawn" | "claimed" | "over" | "closed", Stop>;
  const said: string[] = [];

  const run = async (at: { principal: string }) => (await r.worker(at)).run();
  /** Tables, columns, functions, triggers and grants. Not rows, not switches, and not what this harness adds. */
  const catalog = async (): Promise<Json> => Object.fromEntries(Object.entries(await migratedCatalogAndRows({ exec: (sql: string) => w.script(sql), query: (sql: string) => w.root.all(sql) } as never))
    .filter(([k, v]) => !/^(rows|flag):/.test(k) && !/test_(after_approval_written|trail_review)|trail_reviewed_job/.test(k + v)));
  const differ = (a: Json, b: Json) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
  const pending = async () => planApply(DISK, await w.root.all<LedgerRow>("SELECT filename,checksum,applied_by FROM public.schema_migration_ledger"), [], readOrderOverrides()).pending.map(number);
  /** Each review in words: approvals, handover, jobs, and whether it ended or was sent. */
  async function picture() {
    const links: Record<string, string> = { ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.link])), pair: p.link, other };
    const rows = await w.root.all<Json>(`SELECT l.id, concat_ws(', ', cardinality(l.consented)||' approved', CASE WHEN EXISTS(SELECT FROM public.roam_delegations d WHERE d.link=l.id) THEN 'handed over' END,
        (SELECT string_agg(j.state||CASE WHEN j.lease IS NOT NULL THEN ' and claimed' ELSE '' END,', ' ORDER BY j.state) FROM public.roam_core_jobs j WHERE j.link=l.id),
        CASE WHEN l.receipt IS NOT NULL THEN 'sent' END, CASE WHEN l.retired_by_request IS NOT NULL THEN 'ended' END) v FROM public.roam_trip_links l WHERE l.id=ANY($1)`, [Object.values(links)]);
    return Object.fromEntries(Object.entries(links).map(([k, id]) => [k, rows.find((row) => row.id === id)!.v as string]));
  }
  /** Only these reviews changed since the last look, and the paid Buddy half and the sent request never do. */
  async function changed(what: string, to: Record<string, string>) {
    now = { ...now, ...to };
    assert.deepEqual(await picture(), now, what);
    assert.deepEqual(await buddy(), paid, `${what}: the paired stop, its booking and its money`);
    assert.deepEqual(await w.root.one("SELECT jsonb_build_array(to_jsonb(p),l.receipt) FROM public.roam_parties p JOIN public.roam_trip_links l ON l.id=p.request_id WHERE l.id=$1", [s.sent.link]), sentRow, `${what}: the request that waits for its host`);
  }
  const buddy = () => w.root.one<Json>(`SELECT jsonb_build_array((SELECT to_jsonb(b) FROM public.rent_buddy_bookings b WHERE id=$1),(SELECT to_jsonb(a) FROM public.rab_owner_operations a WHERE id=$2),
    (SELECT jsonb_agg(to_jsonb(f)) FROM public.trail_party_funding f WHERE version=$3),(SELECT to_jsonb(m) FROM public.trail_mixed_recoveries m WHERE rab=$2))`, [p.booking, p.rab, p.version]);
  const told = (at: Stop) => w.root.all<Json>("SELECT user_id,metadata->>'reviewId' review FROM public.notifications WHERE event_type='roam.approval_ended' AND user_id=ANY($1)", [at.people]);
  const consents = async (at: Stop, link = at.link) => { for (const who of at.people) assert.equal((await at.action(who, "consent", { checkpoint: 1 }, link)).myConsent, true); };
  const held = () => w.root.one<number>("SELECT count(*)::int FROM public.roam_core_jobs WHERE state='queued' AND lease IS NOT NULL AND due>clock_timestamp()");

  before(async () => {
    w = await bookingOwnerWorld("rollout_window");
    chain = await catalog();
    r = await roamWorld(w); x = await pairWorld(w, r);
    w.root.client.on("notice", (n) => { said.push(String(n.message)); });
    editor = await w.session("owner", true);
    // The harness clones a schema, not the receipts of every file.
    const skipped = new Set(readOrderOverrides().filter(isSkipOverride).map((o) => o.skip));
    await w.root.all(`INSERT INTO public.schema_migration_ledger(filename,checksum,applied_by,notes) SELECT f,c,CASE c WHEN 'backfill' THEN 'backfill' ELSE 'ci' END,'synthetic' FROM unnest($1::text[],$2::text[]) t(f,c)
      ON CONFLICT(filename) DO UPDATE SET checksum=excluded.checksum,applied_by=excluded.applied_by`, [FILES, DISK.map((m) => skipped.has(m.filename) ? "backfill" : checksumOf(m.sql))]);
    assert.deepEqual(await pending(), []);
    await pause(w);
    for (const sql of [noticesOff(), rollback(4440), ...[...ORDER].reverse().map(rollback), before4343()]) await w.root.all(sql);
    await pause(w, false);
    early = await catalog();
  });
  after(async () => { await w?.close(); });

  it("the start: nothing of the window is installed, and old grants, a claimed job and a paired stop are waiting", async () => {
    assert.deepEqual(await pending(), [...ORDER, 4440, 4441, 4471, 4473, 4474]);
    // The body that 4334 left, which is the first digest 4343 looks for.
    assert.equal(await w.root.one("SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure"), "401ab5da1d7cd4a25397719bc8c5f7ba3bea56935fa2b21af268e6e3c13159a6");
    for (const n of ORDER) for (const [, kind, name] of migration(n).matchAll(/^CREATE (TABLE|FUNCTION|TRIGGER)(?: IF NOT EXISTS)? (?:public\.)?(\w+)/gm))
      assert.equal(await w.root.one(`SELECT ${kind === "TABLE" ? "to_regclass('public.'||$1) IS NOT NULL" : kind === "FUNCTION" ? "EXISTS(SELECT FROM pg_proc WHERE proname=$1)" : "EXISTS(SELECT FROM pg_trigger WHERE tgname=$1)"}`, [name]), false, `${n} ${name}`);

    for (const name of ["sent", "old", "revived", "back", "gone", "withdrawn", "claimed", "over", "closed"] as const) s[name] = await r.stop();
    assert.equal(await run(s.sent), "submitted");
    const member = (at: Stop, status: string) => w.root.all("UPDATE public.trip_members SET status=$3 WHERE trip_id=$1 AND user_id=$2", [at.trip, at.guest, status]);
    // Three old grants whose history nobody can see any more, and one that is visibly over.
    assert.equal((await s.revived.action(s.revived.guest, "revoke")).myConsent, false);
    assert.equal((await s.revived.action(s.revived.guest, "consent", { checkpoint: 1 })).myConsent, true);
    await member(s.back, "removed"); await member(s.back, "accepted");
    await member(s.gone, "removed");
    assert.equal((await s.withdrawn.action(s.withdrawn.guest, "revoke")).myConsent, false);
    // The host ended this outing after the handover.
    await x.seed(`UPDATE public.roam_occurrences SET active=false WHERE id='${s.over.outing}'`);
    // A second review for the same stop at another host's outing. The request it competes with was withdrawn while nobody watched.
    const rival = await s.closed.rival(); other = randomUUID();
    assert.equal((await s.closed.action(s.closed.booker, "propose", { ...s.closed.proposal(), outing: rival.outing }, other)).id, other);
    await consents(s.closed, other);
    assert.equal((await s.closed.enqueue(other)).state, "queued");
    assert.equal(await run(s.closed), "submitted");
    await w.root.all("ALTER TABLE public.roam_parties DISABLE TRIGGER roam_retire_alternates");
    assert.equal((await s.closed.command(s.closed.booker, { action: "withdraw", requestId: s.closed.link })).outcome, "withdrawn");
    await w.root.all("ALTER TABLE public.roam_parties ENABLE TRIGGER roam_retire_alternates");
    p = (await x.trail()).pairs[0]!;
    assert.equal((await x.enqueue(p)).registered, true);
    // Last, because its worker keeps the job for 30 seconds: it was stopped right after it had taken it.
    await r.killedAt(s.claimed, "roam_core_claim", "after");

    now = { sent: "2 approved, handed over, submitted, sent", old: "2 approved, handed over, queued", revived: "2 approved, handed over, queued", back: "2 approved, handed over, queued", gone: "2 approved, handed over, queued",
      withdrawn: "1 approved, handed over, queued", claimed: "2 approved, handed over, queued and claimed", over: "2 approved, handed over, queued", closed: "2 approved, handed over, submitted, sent", other: "2 approved, handed over, queued", pair: "2 approved, handed over, queued" };
    paid = await buddy();
    sentRow = await w.root.one("SELECT jsonb_build_array(to_jsonb(p),l.receipt) FROM public.roam_parties p JOIN public.roam_trip_links l ON l.id=p.request_id WHERE l.id=$1", [s.sent.link]);
    await changed("the start", {});
  });

  it("steps 1 and 2: Roam off, the workers stopped, and after the time on the page nobody holds a request", async () => {
    forgotten = await w.session("owner");
    await forgotten.all("BEGIN"); await forgotten.one("SELECT 1");
    await pause(w);
    assert.equal(await held(), 1);
    await delay(WAIT * 1000);
    assert.equal(await held(), 0);
    await changed("the pause", {});
  });

  it("before 4343: the first check counts the open reviews, the second finds the transaction somebody left open", async () => {
    // All of them but the one whose outing the host ended.
    assert.equal(Number(await w.root.one(REVIEWS!)), Object.keys(now).length - 1);
    assert.ok(Object.keys(now).length <= Number(LIMIT!.replace(",", "")));
    assert.deepEqual((await w.root.all<Json>(OLD_TRANSACTIONS)).map((q) => q.pid), [forgotten.pid]);
    await forgotten.all("ROLLBACK"); await forgotten.end();
    assert.deepEqual(await w.root.all(OLD_TRANSACTIONS), []);
  });

  it("step 3: 4343 and 4363 by hand with their settings and ledger rows, then the planner with the rest", async () => {
    for (const [n, states] of [[4343, { gone: "1 approved, queued" }], [4363, { withdrawn: "1 approved, queued" }]] as const) {
      await editor.client.query(`${SETTINGS}\n${migration(n)}`);
      assert.deepEqual([await editor.one("SHOW lock_timeout"), await editor.one("SHOW statement_timeout")], ["2s", "30s"]);
      const row = RECEIPT.replace(fileOf(4428), fileOf(n)).replace("<sha256 of the file>", checksumOf(migration(n)));
      assert.ok(row.includes(fileOf(n)) && row.includes(checksumOf(migration(n))));
      await editor.client.query(row);
      await changed(`${n}`, states);
    }
    assert.deepEqual(await pending(), [...ORDER.slice(2), 4440, 4441, 4471, 4473, 4474], "the planner takes the rows for a proof, and goes on after 4434 by itself");

    const after: Record<number, [Record<string, string>, RegExp | null]> = {
      4369: [{}, null],
      4391: [{}, null],
      4428: [{ other: "2 approved, handed over, queued, ended" }, /^closed linked requests: 1, reviews ended: 1, notices: 2$/m],
      4429: [{}, null],
      // Seven reviews. The one whose guest is off the trip cannot be opened, so its booker is not told.
      4430: [{ old: "0 approved, queued", revived: "0 approved, queued", back: "0 approved, queued", gone: "0 approved, queued", withdrawn: "0 approved, queued", claimed: "0 approved, queued and claimed", pair: "0 approved, queued" },
        /^unsent reviews: 7, approvals ended: 12, handovers ended: 5, notices: 11, paired stops to review: 1$/m],
      4431: [{}, null],
      4432: [{ over: "2 approved, queued" }, /^unsent handovers ended: 1$/m],
      4433: [{}, null],
      4434: [{ old: "0 approved, needs_review", revived: "0 approved, needs_review", back: "0 approved, needs_review", gone: "0 approved, needs_review", withdrawn: "0 approved, needs_review", claimed: "0 approved, needs_review",
        over: "2 approved, needs_review", other: "2 approved, needs_review, ended" }, null],
      4440: [{}, null], 4441: [{}, null], 4471: [{}, null], 4473: [{}, null], 4474: [{}, null],
    };
    const files = (await pending()).map(fileOf), sqlOf = (f: string) => DISK.find((m) => m.filename === f)!.sql;
    for (const file of files) {
      said.length = 0;
      const [outcome] = await runPlan([file], sqlOf, async (f, sql, phase) => { await w.root.client.query(phase === "apply" ? guardAgainstSecondPlanner(f, sql) : sql); }, { appliedBy: "ci", notes: "synthetic" });
      assert.deepEqual(outcome, { filename: file, status: "applied" });
      const [states, notice] = after[number(file)]!;
      await changed(file, states);
      if (notice) assert.match(said.join("\n"), notice, "step 4");
    }
    assert.deepEqual(await pending(), []);
    assert.deepEqual(differ(chain, await catalog()), [], "the window ends on the catalog of the migrated chain");
  });

  it("step 4: exactly the people whose approval ended were told", async () => {
    const reviews = async (at: Stop) => (await told(at)).map((n) => n.review).sort();
    for (const at of [s.old, s.revived, s.back, s.claimed]) assert.deepEqual(await reviews(at), [at.link, at.link]);
    assert.deepEqual(await told(s.withdrawn), [{ user_id: s.withdrawn.booker, review: s.withdrawn.link }]);
    assert.deepEqual(await reviews(s.closed), [other, other]);
    assert.deepEqual(await reviews(p.s), [p.link, p.link]);
    for (const at of [s.sent, s.gone, s.over]) assert.deepEqual(await told(at), []);
  });

  it("step 5: the question finds the paid stop without a Roam place", async () => {
    assert.deepEqual((await w.root.all<Json>(PAIRED)).map((q) => [q.trip, q.stop, q.rab, q.link]), [[p.s.trip, p.item, p.rab, p.link]]);
  });

  it("step 6: the workers start, nothing old is sent, and an ordinary request, an old one and the paired one go through", async () => {
    for (const at of [s.old, s.revived, s.back, s.gone, s.withdrawn, s.claimed, s.over]) { assert.equal(await run(at), "idle"); assert.equal(await at.request(), null); }
    await pause(w, false);
    for (const at of [s.old, s.revived, s.back, s.gone, s.withdrawn, s.claimed, s.over, s.sent]) assert.equal(await run(at), "idle");
    await changed("the start of the workers", {});
    // The paired worker takes the stop again under its old operation, before anybody approved again.
    const stale = await x.claim(p), old = await x.operation(p);
    assert.equal(stale.job.roam, old.operation);
    assert.deepEqual(await x.act(p, "reserve", { operation: old.operation, review: old.review, claim: stale.key }), { error: "forbidden" });
    assert.deepEqual([await x.party(p), await p.s.request(p.link)], [undefined, null], "no Roam request for the paid stop");
    const ordinary = await r.stop();
    assert.equal(await run(ordinary), "submitted");
    assert.equal((await ordinary.approve()).outcome, "approved");
    assert.deepEqual((await ordinary.durable()).parties.map((q) => q.state), ["approved"]);

    assert.equal((await s.claimed.enqueue()).error, "party_review_required");
    await consents(s.claimed);
    const fresh = await s.claimed.enqueue();
    assert.notEqual(fresh.operation, s.claimed.operation);
    assert.equal(await run(s.claimed), "submitted");
    assert.equal((await s.claimed.approve()).outcome, "approved");

    await consents(p.s);
    assert.equal((await x.enqueue(p, randomUUID())).registered, true);
    await x.submit(p);
  });

  it("before the way back: the first two questions find what only Roam in operation can finish, and the files refuse it", async () => {
    // The paired request waits for its host, and a worker was stopped before it wrote down the answer to a sent one.
    lateLost = await r.stop();
    await r.killedAt(lateLost, "roam_core_finish_outcome", "before");
    assert.deepEqual((await w.root.all<Json>(UNANSWERED)).map((q) => q.link), [p.link]);
    assert.deepEqual((await w.root.all<Json>(UNRECORDED)).map((q) => q.operation), [lateLost.operation]);
    await pause(w);
    await lateLost.leaseDue();
    await assert.rejects(w.root.all(rollback(4434)), /A sent request is not recorded on its job yet/);
    await w.root.all("ROLLBACK");
    await assert.rejects(w.root.all(rollback(4431)), /A paired request still waits for its host/);
    await w.root.all("ROLLBACK");
    await pause(w, false);
    assert.equal(await run(lateLost), "submitted");
    assert.equal((await x.approve(p)).outcome, "approved");
    for (const question of QUESTIONS) assert.deepEqual(await w.root.all(question), []);
  });

  it("before the way back: the other two find who withdrew, 4391 refuses both, and only Roam in operation settles them", async () => {
    // A guest who left a request that waits for its host, a guest who left an approved one, and a booker who did.
    const [waiting, guest, booker] = [await r.stop(), await r.stop(), await r.stop()];
    for (const at of [waiting, guest, booker]) assert.equal(await run(at), "submitted");
    for (const at of [guest, booker]) assert.equal((await at.approve()).outcome, "approved");
    for (const [at, who] of [[waiting, waiting.guest], [guest, guest.guest], [booker, booker.booker]] as const) assert.equal((await at.action(who, "revoke")).myConsent, false);
    const withdrawn = async () => (await w.root.all<Json>(WITHDRAWN)).map((q) => [q.link, q.person, q.state]).sort();
    const holds = async () => (await w.root.all<Json>(HOLDS)).map((q) => q.link).sort();
    assert.deepEqual([await w.root.all(UNANSWERED), await w.root.all(UNRECORDED)], [[], []], "neither of the first two finds them");
    assert.deepEqual(await withdrawn(), [[waiting.link, waiting.guest, "pending"], [guest.link, guest.guest, "reconfirm"]].sort());
    assert.deepEqual(await holds(), [guest.link, booker.link].sort());

    await pause(w);
    await w.root.all("BEGIN");
    try {
      for (const n of BACK.slice(0, BACK.indexOf(4391))) await w.script(bare(rollback(n)));
      await w.root.all("SAVEPOINT turn");
      await assert.rejects(w.script(bare(rollback(4391))), new RegExp(RUNNING));
      await w.root.all("ROLLBACK TO SAVEPOINT turn");
      // The ten minutes are over. The request that waits for its host is still open.
      await w.root.all("UPDATE public.roam_parties SET deadline=clock_timestamp() WHERE request_id=ANY($1)", [[guest.link, booker.link]]);
      assert.deepEqual([await holds(), await withdrawn()], [[], [[waiting.link, waiting.guest, "pending"]]]);
      await assert.rejects(w.script(bare(rollback(4391))), new RegExp(COUNTED));
    } finally { await w.root.all("ROLLBACK"); }
    await pause(w, false);

    assert.equal((await waiting.approve()).error, "party_review_required", "the host cannot settle it");
    assert.equal((await waiting.action(waiting.guest, "consent", { checkpoint: 1 })).myConsent, true);
    assert.equal((await guest.command(guest.booker, { action: "withdraw", requestId: guest.link })).outcome, "withdrawn");
    assert.equal((await booker.action(booker.booker, "consent", { checkpoint: 1 })).myConsent, true);
    for (const question of QUESTIONS) assert.deepEqual(await w.root.all(question), []);
  });

  it("before the way back: somebody left a trip, which only the check for 4441 finds, and a worker clears it", async () => {
    const at = await r.stop();
    const joined = await w.root.one<string>("SELECT created_at::text FROM public.trip_members WHERE trip_id=$1 AND user_id=$2", [at.trip, at.guest]);
    await w.root.all("SELECT public.trip_apply_departure($1,$2,$3::timestamptz)", [at.trip, at.guest, joined]);
    for (const question of [...QUESTIONS, PAYMENTS]) assert.deepEqual(await w.root.all(question), []);
    assert.equal(await w.root.one(NOTICES), "1");
    await assert.rejects(w.root.all(rollback(4441)), /Drain departure notices before rollback/);
    await w.root.all("ROLLBACK");
    // What the worker of a server with TRIP_DEPARTURE_NOTICE_WORKER=1 asks for.
    const taken = (await w.root.one<Json>("SELECT public.claim_trip_departure_notice(NULL,NULL,NULL)"))!;
    assert.equal(taken.person, at.guest);
    assert.equal(await w.root.one("SELECT public.finish_trip_departure_notice($1,$2,$3::timestamptz,$4)", [at.trip, at.guest, joined, taken.lease]), true);
    assert.equal(await w.root.one(NOTICES), "0");
  });

  it("the way back in the written order: every file goes through, and what ended stays ended", async () => {
    const late = await r.stop();
    paid = await buddy();
    now = await picture();
    assert.deepEqual([now.pair, now.claimed], ["2 approved, handed over, fenced, queued, sent", "2 approved, handed over, needs_review, submitted, sent"]);
    await pause(w);
    const receipts = async () => (await w.root.all<{ filename: string }>("SELECT filename FROM public.schema_migration_ledger")).length;
    const all = await receipts();
    for (const [i, n] of BACK.entries()) {
      await w.root.all(rollback(n));
      await changed(`after taking back ${n}`, {});
      assert.equal(await receipts(), all - i - 1, `${n} takes its receipt back`);
      assert.equal(await w.root.one("SELECT count(*)::int FROM public.roam_approval_restarts"), 7);
      if (n === 4434) assert.deepEqual((await late.durable()).jobs.map((j) => j.state), ["needs_review"], "the queued handover closed one last time");
      if (n === 4363) await assert.rejects(w.root.all(rollback(4333)), /Roll back 4348 before 4333/).then(() => w.root.all("ROLLBACK"));
    }
    assert.deepEqual(await pending(), [...BACK].reverse());
    // What stays of the window on purpose, as the page and the rollback files say. No other table, function, trigger or grant differs.
    assert.deepEqual(differ(early, await catalog()).filter((k) => /^(rel|fn|trg):|roster_revision/.test(k) && !/^rel:.*(_pkey|_key|_request)$/.test(k)), [
      "col:public.roam_trip_links.roster_revision",
      ...["roam_activity_rows(uuid, text, integer, uuid[])", "roam_admission_command(uuid, uuid, uuid, jsonb)", "roam_forget_member_consent(uuid, uuid)", "roam_people_peers(uuid)",
        "roam_replace_trip_draft(uuid, uuid, jsonb)", "roam_revoke_member()", "roam_trip_panel(uuid, uuid)", "roam_trip_scope(roam_trip_links)", "roam_viewer_trips(uuid)",
        "roam_watch_trip_choice(uuid, text, text, text, uuid)", "roam_watch_trips(uuid)", "trail_guard_retired_replacement()",
        // 4346, 4348, 4353 and 4368 were installed at the start and are taken back here.
        "trail_host_admission_current(roam_parties)", "trail_mixed_native(trail_mixed_recoveries)", "trail_save_dispatch_claim()"].map((f) => `fn:public.${f}`),
      "rel:public.roam_approval_restarts", "rel:public.trail_retired_replacements",
      "trg:public.trail_mixed_recoveries.trail_guard_retired_replacement", "trg:public.trail_mixed_recoveries.trail_save_dispatch_claim", "trg:public.trip_members.roam_revoke_member",
    ]);
  });
});
