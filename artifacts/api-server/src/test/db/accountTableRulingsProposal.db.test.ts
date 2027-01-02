/**
 * PROPOSED: what the owner says yes to about a table is carried out inside the database
 * (4420_account_table_rulings.sql), here in a throwaway copy of the real schema.
 *
 * The list is made up. The tables, the rows, the claim and every trigger are real. After each call
 * the state is read over a connection of its own, and mostly the state of ALL tables: a digest of
 * every table says which ones changed, so a row that nobody thought of is noticed as well.
 */
import { after, before, describe, it as test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { groupDigest, PROPOSAL_GROUPS, stepsDigest, TABLE_PROPOSALS, type RulingStep, type TableProposal } from "../../lib/deletion/proposals/index.js";
import { effectiveRulings, renderTableRulings, rulingList, rulingProblems, RULINGS_FILE } from "../../scripts/renderTableRulings.js";
import { approvedWork } from "../../services/accountDeletion/approvedRulings.js";
import { HAVE_DB } from "./localDb.js";
import { proposal, refused, tableRulingsWorld, type Claim, type Json } from "./tableRulingsWorld.js";

const it = (name: string, run: () => Promise<void> | void, timeout = 60_000) => test(name, { timeout }, run);
const sql = (path: string) => readFileSync(new URL(`../../${path}.sql`, import.meta.url), "utf8");
const FILE = readFileSync(RULINGS_FILE, "utf8"), ROLLBACK = sql("../../../db/rollback/2026-12-24-4420-account-table-rulings-rollback"), DOORS = sql("migrations/4421_account_table_doors"), DOORS_ROLLBACK = sql("../../../db/rollback/2026-12-24-4421-account-table-doors-rollback");

const TRIPS_OF_THEIRS = { table: "trips", key: "id", by: "owner_id" }, POSTS_OF_THEIRS = { table: "posts", key: "id", by: "author_id" }, NOBODY_ELSE_ON_IT = { table: "trip_members", key: "trip_id", by: "user_id" };
const SAMPLE = [
  proposal("friend_requests", { act: "delete", column: "requester_id" }, { act: "delete", column: "recipient_id" }),
  proposal("entry_requirements", { act: "clear", column: "verified_by" }),
  proposal("trip_notes", { act: "clear", column: "author_id", empty: ["title", "content"] }),
  proposal("compass_abuse_flags", { act: "take out", column: "involved_users", only: { column: "status", in: ["dismissed", "confirmed"] }, empty: ["admin_notes", "evidence"] }),
  proposal("reviews", { act: "take out", column: "reported_by", only: { column: "state", in: ["published"] } }),
  proposal("user_suggestion_seen", { act: "take out", column: "seen_ids" }),
  proposal("trip_command_receipts", { act: "replace", column: "actor_user_id" }),
  proposal("compass_graph_edges", { act: "replace", column: "src_key", prefix: "person:" }, { act: "delete", column: "dst_key" }),
  proposal("buddy_availability_exceptions", { act: "delete", column: "buddy_id", through: { table: "rent_buddy_profiles", key: "id", by: "user_id" } }),
  proposal("intel_observations", { act: "delete", column: "actor_id" }),
  proposal("post_destination_references", { act: "delete", column: "owner_id" }),
  // These two need a person today, and their rows go with the account.
  proposal("admin_access_log", { act: "clear", column: "admin_id" }, { act: "replace", column: "reason", inside: true }),
  proposal("reports", { act: "clear", column: "reporter_id" }, { act: "clear", column: "moderation_notes", inside: true, empty: ["notes"] }),
  // The person stands somewhere in what is written about somebody else.
  proposal("event_activity_log", { act: "replace", column: "metadata", inside: true }), proposal("trip_activity_log", { act: "clear", column: "metadata", inside: true }), proposal("compass_analytics_events", { act: "delete", column: "metadata", inside: true }),
  // Evidence for a report: the address of a file stays, or nobody could find it any more.
  proposal("telegraph_report_evidence", { act: "clear", column: "author_id" }, { act: "replace", column: "context", inside: true, addresses: "stay" }),
  // What stands there is the id of something of theirs: a post in a document and after a prefix, a notice, a Buddy page in a list.
  proposal("place_living_cache", { act: "delete", column: "payload", inside: true, through: POSTS_OF_THEIRS }), proposal("external_place_references", { act: "delete", column: "provider_place_id", prefix: "post:", through: POSTS_OF_THEIRS }),
  proposal("push_retry_queue", { act: "replace", column: "payload", inside: true, through: { table: "notifications", key: "id", by: "actor_id" } }),
  proposal("rent_buddy_requests", { act: "take out", column: "notified_buddy_ids", through: { table: "rent_buddy_profiles", key: "id", by: "user_id" } }),
  // A plan of several travellers is switched off when one of them leaves.
  proposal("trail_itinerary_requests", { act: "delete", column: "viewer" }, { act: "replace", column: "attendees", number: "trail_plan", empty: ["active"] }, { act: "replace", column: "payers", number: "trail_plan", empty: ["active"] }, { act: "replace", column: "binding", inside: true, number: "trail_plan" }),
  proposal("trail_fare_instructions", { act: "replace", column: "payer", number: "trail_plan" }, { act: "replace", column: "material", inside: true, number: "trail_plan" }), proposal("trail_fare_bookings", { act: "replace", column: "invoice", inside: true, number: "trail_plan" }),
  // Two tables that are compared with each other.
  proposal("place_merge_log", { act: "replace", column: "admin_id", number: "operator" }), proposal("stamp_admin_audit_log", { act: "replace", column: "admin_id", number: "operator" }),
  // A conversation has no owner of its own here: it goes with a trip that nobody else is on.
  proposal("message_threads", { act: "delete", column: "trip_id", through: TRIPS_OF_THEIRS, alone: [{ ...NOBODY_ELSE_ON_IT, of: "trip_id" }] }),
  proposal("trips", { act: "delete", column: "owner_id", alone: [NOBODY_ELSE_ON_IT, { table: "trip_notes", key: "trip_id", by: "author_id" },
    { table: "admin_access_log", key: "record_id", by: "admin_id" }, { table: "stories", key: "trip_id", by: "allowed_user_ids" }] }),
];

describe("the list in the migration", () => {
  it("is exactly what is proposed today, and nothing else in the file is rendered", () => {
    assert.equal(effectiveRulings(), renderTableRulings(), "the list after 4420 and 4504 matches the worker");
    assert.throws(() => effectiveRulings(FILE + FILE), /one matching Buddy rule/);
    assert.throws(() => effectiveRulings(FILE.replace('"activity_events":', '"other_table":')), /function digest mismatch/);
    const delta = sql("migrations/4504_account_suggested_place_ruling");
    assert.throws(() => effectiveRulings(FILE, delta.replace('"meeting_place"', '"other_field"')), /function digest mismatch/);
    const [marked, plain] = [renderTableRulings(SAMPLE), renderTableRulings([])].map((sql) => sql.replace(/-- @@ rendered list: begin\n[\s\S]*-- @@ rendered list: end\n/, ""));
    assert.equal(marked, plain); assert.equal(marked, FILE.replace(/-- @@ rendered list: begin\n[\s\S]*-- @@ rendered list: end\n/, ""));
    assert.throws(() => renderTableRulings(SAMPLE, FILE.replace("-- @@ rendered list: end\n", "")), /two marks/);
  });

  it("has one line for each table with steps, in the order of their names, and no table without", () => {
    const quiet = [proposal("profiles"), ...SAMPLE], text = rulingList(quiet), lines = text.split("\n").filter((line) => line.startsWith('"'));
    assert.deepEqual(lines.map((line) => JSON.parse(`{${line.replace(/,$/, "")}}`)), [...SAMPLE].sort((a, b) => (a.table < b.table ? -1 : 1)).map(({ table, steps }) => ({ [table]: { digest: stepsDigest({ table, steps }), steps: JSON.parse(JSON.stringify(steps)) } })));
    assert.equal(rulingList([...quiet].reverse()), text);
  });

  it("refuses steps that no database could carry out", () => {
    assert.deepEqual(rulingProblems(SAMPLE), []); assert.deepEqual(rulingProblems(TABLE_PROPOSALS), []);
    const step = (more: object): RulingStep => ({ act: "clear", column: "a", ...more }) as RulingStep;
    for (const [why, wrong] of [
      ["is proposed twice", [proposal("t", step({})), proposal("t", step({}))]], ['"keep" changes nothing', [{ ...proposal("t", step({})), fate: "keep" as const }]],
      ["is no name", [proposal('t"; DROP TABLE x', step({}))]], ["is no name", [proposal("t", step({ empty: ["a b"] }))]], ["is no name", [proposal("t", step({ through: { table: "o", key: "id", by: "O.x" } }))]],
      ["is no name", [proposal("t", step({ alone: [{ table: "o", key: "id", by: "b", of: "" }] }))]], ["nobody knows how to", [proposal("t", step({ act: "burn" }))]],
      ["nothing left to empty", [proposal("t", step({ act: "delete", empty: ["b"] }))]], ["changed and emptied", [proposal("t", step({ empty: ["a"] }))]],
      ["is no prefix", [proposal("t", step({ prefix: "" }))]],
      ["by itself", [proposal("t", step({ inside: true, prefix: "user:" }))]], ["by itself", [proposal("t", step({ inside: true, act: "take out" }))]],
      ...[{ act: "clear", inside: true }, { act: "replace" }, { act: "replace", inside: true, through: { table: "o", key: "id", by: "b" } }].map((more) => ["an address can only stay", [proposal("t", step({ ...more, addresses: "stay" }))]]),
      ["a plain word", [proposal("t", step({ act: "replace", number: "a:b" }))]], ["a plain word", [proposal("t", step({ number: "word" }))]],
      ["nothing would be done", [proposal("t", step({ only: { column: "s", in: [] } }))]], ["who else could be concerned", [proposal("t", step({ alone: [] }))]], ["would end the list", [proposal("t", step({ prefix: "$list$" }))]],
    ] as Array<[string, TableProposal[]]>) {
      assert.match(rulingProblems(wrong).join("\n"), new RegExp(why)); assert.throws(() => rulingList(wrong), new RegExp(why));
    }
  });
});

describe("PROPOSED: rulings about single tables, installed in a copy", { skip: !HAVE_DB }, () => {
  const { operator, owner, server, witness, open, close, person, send, claim, request, leaving, apply, digestOf, changing, unchanged, naming, rowsOf, add, ready, trip, kernel, maker, catalog } = tableRulingsWorld(SAMPLE);
  let pristine: string[];
  before(async () => { pristine = await open(); await owner.query(renderTableRulings(SAMPLE)); }); after(close);


  // ── Installing and taking back ──────────────────────────────────────────────
  const OWN = ["account_table_ruling_numbers", "account_table_ruling_opened_columns", "account_table_ruling_now"], OPENED = ["admin_access_log.admin_id", "reports.reporter_id"];

  it("applies twice, is taken back to exactly what was there, and applies again, with an empty list too", async () => {
    const installed = await catalog(), foreign = (line: string) => !/account_table_ruling|while_number_held/.test(line), without = installed.filter(foreign);
    assert.deepEqual(without, pristine.map((line) => (OPENED.some((name) => line === `column ${name} uuid NOT NULL`) ? line.replace(" NOT NULL", "") : line)), "beside its own things it changes these two columns and nothing else");
    await owner.query(renderTableRulings(SAMPLE)); assert.deepEqual(await catalog(), installed, "the second time changes nothing");
    const { changed } = await changing(async () => { await owner.query(ROLLBACK); });
    assert.deepEqual([changed, await catalog()], [[...OWN].sort(), pristine], "no row of another table is touched, and everything is as it was");
    await owner.query(ROLLBACK); assert.deepEqual(await catalog(), pristine, "taking it back twice changes nothing");
    await owner.query(renderTableRulings([])); assert.deepEqual((await catalog()).filter(foreign), pristine, "an empty list opens no column");
    assert.deepEqual([await ready({}), await ready({ trips: digestOf("trips") })], [true, false]);
    await unchanged(() => refused(async () => apply(await leavingBefore, "trips"), /^account_table_ruling_unknown: trips$/));
    await owner.query(renderTableRulings(SAMPLE)); assert.deepEqual(await catalog(), installed);
    assert.equal(await ready({ trips: digestOf("trips") }), true);
  });

  it("can be applied with what is proposed today, and with the doors every table of it can be done", async () => {
    const today = Object.fromEntries(TABLE_PROPOSALS.filter(({ steps }) => steps.length > 0).map((each) => [each.table, stepsDigest(each)]));
    await owner.query(renderTableRulings()); await owner.query(DOORS);
    try { assert.equal(await ready(today), true); await owner.query(DOORS_ROLLBACK); } finally { await owner.query(ROLLBACK); assert.deepEqual(await catalog(), pristine); await owner.query(renderTableRulings(SAMPLE)); }
  });
  let leavingBefore: Promise<Claim>; before(async () => { leavingBefore = leaving("installer"); await leavingBefore; });

  it("does not take a list that this schema cannot carry out, and leaves nothing of it behind", async () => {
    const impossible: Array<[string, TableProposal]> = [
      ["refuses every DELETE", proposal("canonical_events", { act: "delete", column: "actor_id" })], ["refuses every UPDATE", proposal("trip_events", { act: "clear", column: "actor_user_id" })],
      ["opens for a DELETE only", proposal("intel_observations", { act: "clear", column: "actor_id" })], ["does not exist", proposal("a_table_of_nobody", { act: "delete", column: "user_id" })],
      ["is a view", proposal("blocks_view_of_nobody", { act: "delete", column: "user_id" })], ["has no such column", proposal("trip_notes", { act: "clear", column: "user_id" })],
      ["needs a value", proposal("trip_members", { act: "clear", column: "user_id" })], ["is a list with other people in it", proposal("reviews", { act: "clear", column: "reported_by" })],
      ["is no list", proposal("entry_requirements", { act: "take out", column: "verified_by" })], ["would point at nobody", proposal("trip_notes", { act: "replace", column: "author_id" })],
      ["holds no text", proposal("entry_requirements", { act: "clear", column: "verified_by", prefix: "user:" })], ["is a number", proposal("entry_requirements", { act: "clear", column: "allowed_stay_days" })],
      ["is an id and holds no text", proposal("entry_requirements", { act: "replace", column: "verified_by", inside: true })], ["is a list and no text", proposal("reviews", { act: "delete", column: "tags", inside: true })],
      ["looks for a key that is no id", proposal("push_retry_queue", { act: "delete", column: "payload", inside: true, through: { table: "admin_access_log", key: "record_id", by: "admin_id" } })],
      ["has no such state", proposal("reviews", { act: "take out", column: "reported_by", only: { column: "state", in: ["published", "gone"] } })],
      ["cannot be emptied", proposal("entry_requirements", { act: "clear", column: "verified_by", empty: ["last_verified_at"] })],
      ["goes through no table", proposal("buddy_availability_exceptions", { act: "delete", column: "buddy_id", through: { table: "rent_buddy_profiles", key: "id", by: "person" } })],
      ["asks a table that is not there", proposal("trips", { act: "delete", column: "owner_id", alone: [{ table: "trip_people", key: "trip_id", by: "user_id" }] })],
      ["asks a column that is not there", proposal("trips", { act: "delete", column: "owner_id", alone: [{ ...NOBODY_ELSE_ON_IT, of: "trip_id" }] })],
    ];
    const client = await owner.connect();
    try {
      await client.query("BEGIN; CREATE VIEW public.blocks_view_of_nobody AS SELECT id AS user_id FROM public.profiles");
      for (const [why, one] of impossible) {
        await client.query(rulingList([one]));
        const { rows } = await client.query("SELECT public.account_table_rulings_ready($1::jsonb) AS ok", [JSON.stringify({ [one.table]: stepsDigest(one) })]); assert.equal(rows[0].ok, false, `${one.table} ${why}`);
      }
      await client.query("ROLLBACK");
      await assert.rejects(client.query(renderTableRulings([...SAMPLE, impossible[4]![1], impossible[3]![1], impossible[1]![1]])), /^error: POSTCONDITION FAILED \(account_table_rulings\): this database cannot do what the list says for a_table_of_nobody, blocks_view_of_nobody$/);
    } finally { await client.query("ROLLBACK"); client.release(); }
    assert.equal(await ready(Object.fromEntries(SAMPLE.map(({ table }) => [table, digestOf(table)]))), true, "the list from before is still there");
  });

  it("takes a table that waits for account_table_doors.sql, says which one it is, and answers no for it", async () => {
    const waiting = [proposal("canonical_events", { act: "delete", column: "actor_id" }), proposal("message_threads", { act: "clear", column: "created_by" }, { act: "clear", column: "circle_owner_id" }), proposal("moderation_actions", { act: "clear", column: "target_user_id" }),
      proposal("trend_integrity_reviews", { act: "clear", column: "reviewed_by" }), proposal("trip_events", { act: "clear", column: "actor_user_id" }), proposal("trip_reservation_events", { act: "clear", column: "actor_user_id" })], list = [...SAMPLE.filter(({ table }) => table !== "message_threads"), ...waiting];
    const client = await owner.connect(), said: string[] = [], hear = ({ message }: { message?: string }) => { if (message) said.push(message); }; client.on("notice", hear);
    try {
      await client.query(renderTableRulings(list)); assert.deepEqual(said.filter((line) => /doors/.test(line)), [`account_table_rulings: ${waiting.map(({ table }) => table).join(", ")} cannot be changed before account_table_doors.sql is applied`]);
      for (const { table } of list) assert.equal(await ready({ [table]: digestOf(table, list) }), !waiting.some((each) => each.table === table), table);
      const c = await leaving(); await unchanged(async () => { for (const { table } of waiting) await refused(() => apply(c, table, { digest: digestOf(table, list) }), new RegExp(`^account_table_ruling_unfit: ${table}$`)); });
    } finally { client.off("notice", hear); client.release(); await owner.query(ROLLBACK); await owner.query(renderTableRulings(SAMPLE)); }
  });

  it("can be called by the server alone, and neither the list nor the numbers can be read", async () => {
    const c = await leaving(), forbidden = "42501"; await add("friend_requests", { requester_id: c.user, recipient_id: operator });
    await unchanged(async () => {
      for (const role of ["anon", "authenticated"]) {
        await refused(() => ready({}, role), /permission denied for function account_table_rulings_ready/, forbidden);
        await refused(() => apply(c, "friend_requests", {}, role), /permission denied for function apply_account_table_ruling/, forbidden);
      }
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of ["account_table_rulings()", "account_table_ruling_columns('trips')", `account_table_ruling_sql('trips','{"act":"delete","column":"owner_id"}')`]) await refused(() => send(`SELECT * FROM public.${sql}`, [], role), /permission denied for function/, forbidden);
        for (const table of OWN) for (const sql of ["SELECT * FROM", "DELETE FROM", "TRUNCATE"]) await refused(() => send(`${sql} public.${table}`, [], role), /permission denied for table/, forbidden);
        for (const row of [`numbers(user_id,used_for) VALUES('${c.user}','table trips')`, `now(user_id,table_name) VALUES('${c.user}','trips')`]) await refused(() => send(`INSERT INTO public.account_table_ruling_${row}`, [], role), /permission denied for table/, forbidden);
      }
    });
    const { rows } = await witness.query(`SELECT p.proname,p.prosecdef,p.proconfig FROM pg_proc p WHERE p.proname IN ('account_table_rulings_ready','apply_account_table_ruling') ORDER BY 1`);
    assert.deepEqual(rows.map((row: Json) => [row.prosecdef, row.proconfig[0]]), [[true, 'search_path=""'], [true, 'search_path=""']]);
  });

  // ── The four acts ───────────────────────────────────────────────────────────
  it("delete: the rows of both columns go, and nobody else's", async () => {
    const c = await leaving(), [ana, ben] = [await person("ana"), await person("ben")];
    const mine = [await add("friend_requests", { requester_id: c.user, recipient_id: ana }), await add("friend_requests", { requester_id: ben, recipient_id: c.user })], other = await add("friend_requests", { requester_id: ana, recipient_id: ben });
    const { answer, changed } = await changing(() => apply(c, "friend_requests"));
    assert.deepEqual([answer, changed], [{ touched: 2, done: true }, ["friend_requests"]]);
    assert.deepEqual((await rowsOf("friend_requests", [...mine, other])).map(({ id }) => id), [other]);
    assert.deepEqual(await changing(() => apply(c, "friend_requests")), { answer: { touched: 0, done: true }, changed: [] }, "again: nothing is left to do");
  });

  it("clear: the row stays without the person, and what they wrote is emptied with it", async () => {
    const c = await leaving(), [host, ana] = [await person("host"), await person("ana")], shared = await trip(host);
    const rules = [await add("entry_requirements", { passport_country: "PT", destination_country: "FR", status: "visa_free", official_source_url: "https://example.invalid", notes: "stays", verified_by: c.user }),
      await add("entry_requirements", { passport_country: "PT", destination_country: "DE", status: "visa_free", official_source_url: "https://example.invalid", verified_by: ana })];
    const notes = [await add("trip_notes", { trip_id: shared, author_id: c.user, title: "Mine", content: "What I wrote" }), await add("trip_notes", { trip_id: shared, author_id: ana, title: "Hers", content: "What she wrote" })];
    const was = [await rowsOf("entry_requirements", rules), await rowsOf("trip_notes", notes)] as const, stamp = (row: Json) => ({ ...row, updated_at: undefined });
    assert.deepEqual(await changing(async () => [await apply(c, "entry_requirements"), await apply(c, "trip_notes")]), { answer: [{ touched: 1, done: true }, { touched: 1, done: true }], changed: ["entry_requirements", "trip_notes"] });
    assert.deepEqual((await rowsOf("entry_requirements", rules)).map(stamp), [{ ...was[0][0], verified_by: null }, was[0][1]!].map(stamp));
    assert.deepEqual((await rowsOf("trip_notes", notes)).map(stamp), [{ ...was[1][0], author_id: null, title: null, content: "" }, was[1][1]!].map(stamp), "a column that needs a value gets an empty one");
  });

  it("take out: the list loses this person and keeps the others, and only in the states that were named", async () => {
    const c = await leaving(), [ana, ben] = [await person("ana"), await person("ben")], flag = (status: string, people: string[]) => add("compass_abuse_flags", { pattern_type: "synthetic", status, involved_users: people, admin_notes: "What was found", evidence: { of: "both" } });
    const flags = [await flag("dismissed", [ana, c.user, ben]), await flag("pending", [ana, c.user]), await flag("confirmed", [ana, ben])], was = await rowsOf("compass_abuse_flags", flags);
    const reviews = [await add("reviews", { reviewer_id: ana, entity_type: "place", entity_id: randomUUID(), rating: 3, reported_by: [c.user, ben, c.user] }), await add("reviews", { reviewer_id: ben, entity_type: "place", entity_id: randomUUID(), rating: 3, reported_by: [c.user], state: "removed" })], said = await rowsOf("reviews", reviews);
    await add("user_suggestion_seen", { user_id: ana, seen_ids: [c.user, ben, c.user.toUpperCase()], expires_at: "2027-01-01" }, "user_id"); await add("user_suggestion_seen", { user_id: ben, seen_ids: [ana], expires_at: "2027-01-01" }, "user_id"); const cam = await person("cam"); await add("user_suggestion_seen", { user_id: cam, seen_ids: [c.user.toUpperCase()], expires_at: "2027-01-01" }, "user_id");
    assert.deepEqual(await changing(async () => [await apply(c, "compass_abuse_flags"), await apply(c, "reviews"), await apply(c, "user_suggestion_seen")]),
      { answer: [{ touched: 1, done: true }, { touched: 1, done: true }, { touched: 2, done: true }], changed: ["compass_abuse_flags", "reviews", "user_suggestion_seen"] });
    assert.deepEqual(await rowsOf("compass_abuse_flags", flags), [{ ...was[0], involved_users: [ana, ben], admin_notes: null, evidence: {} }, was[1], was[2]]);
    assert.deepEqual((await rowsOf("reviews", reviews)).map(({ reported_by }) => reported_by), [[ben], said[1]!.reported_by], "both mentions, and not in a state that was not named");
    assert.deepEqual((await rowsOf("user_suggestion_seen", [ana, ben, cam], "user_id")).map(({ seen_ids }) => seen_ids), [[ben], [ana], []]);
  });

  it("replace, and addresses stay: the id goes from the authors and from the words, and every address of a stored file still leads to the file", async () => {
    const c = await leaving(), ana = await person("ana"), id = c.user, up = id.toUpperCase();
    const kept = [`post-media/${id}/1700.jpg`, `https://x.invalid/storage/v1/object/public/post-media/stories/${up}/a.jpg?token=1`, `https://x.invalid/object/sign/profile-media/avatars/${id}/me.png`, `/api/media/file/post-media/${id}/b.jpg`,
      `post-media%2Fmemories%2F${id}%2Fc.jpg`, `covers/${id}/d.webp`, JSON.stringify({ kind: "MEDIA_ALBUM", payload: { assets: [{ url: `post-media/${id}/1.jpg`, thumbnailUrl: `post-media/${id}/1.thumb.jpg` }, { url: `post-media/message-upload-parts/${id}/2.jpg` }] } })];
    const words = [`I am ${id}`, `see https://x.invalid/u/${up}/posts`, `my post-media/${id}`, `${id}/1.jpg`, `my-post-media-${id}/x`], message = (authorId: string, body: string) => ({ id: randomUUID(), authorId, body });
    const report = await add("reports", { reporter_id: ana, target_type: "thread", target_id: randomUUID(), reason_code: "spam" }), messages = [...kept, ...words].map((body) => message(id, body)), other = message(ana, `post-media/${ana}/x.jpg`);
    const row = await add("telegraph_report_evidence", { report_id: report, target_type: "thread", target_id: randomUUID(), author_id: id, context: { window: "most_recent", messages: [...messages, other] } });
    // In this one the id stands only in an address, so there is nothing to do, and it does not hold the table up.
    const only = await add("telegraph_report_evidence", { report_id: report, target_type: "thread", target_id: randomUUID(), author_id: null, context: { messages: [message(ana, kept[0]!)] } });
    assert.deepEqual(await changing(() => apply(c, "telegraph_report_evidence")), { answer: { touched: 2, done: true }, changed: ["account_table_ruling_numbers", "telegraph_report_evidence"] });
    const [after, untouched] = await rowsOf("telegraph_report_evidence", [row, only]), said = after!.context.messages as Json[], number = said[0]!.authorId as string;
    assert.equal(after!.author_id, null); assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/); assert.notEqual(number, id);
    assert.deepEqual(said, [...messages.map(({ body, ...rest }, at) => ({ ...rest, authorId: number, body: at < kept.length ? body : body.replace(new RegExp(id, "gi"), number) })), other]);
    assert.deepEqual(untouched!.context.messages.map(({ body }: Json) => body), [kept[0]]);
    assert.deepEqual(await changing(() => apply(c, "telegraph_report_evidence")), { answer: { touched: 0, done: true }, changed: [] }, "and a second time there is nothing left to do");
  });

  /** The last thing a deletion does. */
  const identityGoes = async (c: Claim) => { await owner.query("DELETE FROM auth.users WHERE id=$1", [c.user]); assert.deepEqual(await naming(c.user), {}, "nothing names them any more"); };

  it("replace: one number for all rows of the table, in every call and attempt, and in the end it is kept nowhere else", async () => {
    let c = await leaving(); const [ana, shared] = [await person("ana"), randomUUID()];
    await kernel(shared, ana, "CREATE_TRIP", { title: "SYNTHETIC", destination_city: "Porto", visibility: "private" });
    const event = (await witness.query("SELECT event_id FROM public.trip_events WHERE trip_id=$1", [shared])).rows[0].event_id;
    for (let n = 0; n < 5; n++) await add("trip_command_receipts", { trip_id: shared, idempotency_key: `SYNTHETIC ${n}`, command_id: randomUUID(), command_type: "UPDATE_TRIP", actor_user_id: c.user, event_id: event, result_version: n + 2, result_json: {} }, "trip_id");
    const actors = async () => (await witness.query("SELECT actor_user_id AS who,count(*)::int AS n FROM public.trip_command_receipts WHERE trip_id=$1 GROUP BY 1 ORDER BY 2,1", [shared])).rows as Json[];
    const { answer, changed } = await changing(() => apply(c, "trip_command_receipts", { limit: 2 }));
    assert.deepEqual([answer, changed], [{ touched: 2, done: false }, ["account_table_ruling_numbers", "trip_command_receipts"]]);
    const number = (await actors()).find(({ who }) => ![ana, c.user].includes(who))!.who;
    // The attempt ends here. Another one has another token, and goes on with the same number.
    assert.equal(await send("SELECT public.finish_account_deletion_attempt($1,$2,false)", [c.request, c.token]), true); c = await claim(c.user, c.generation);
    assert.deepEqual([await apply(c, "trip_command_receipts", { limit: 2 }), await apply(c, "trip_command_receipts", { limit: 2 })], [{ touched: 2, done: false }, { touched: 1, done: true }]);
    assert.deepEqual(await actors(), [{ who: ana, n: 1 }, { who: number, n: 5 }]);
    assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/); await identityGoes(c); assert.deepEqual(await naming(number), { trip_command_receipts: 5 });
  });

  it("replace: tables that are compared with each other get the same number, and another one than the rest", async () => {
    const c = await leaving(), other = await leaving("other"), merge = (admin_id: string) => add("place_merge_log", { action: "merge", survivor_place_id: randomUUID(), affected_place_id: randomUUID(), admin_id });
    const merges = [await merge(c.user), await merge(other.user), await merge(c.user)], stamps = [await add("stamp_admin_audit_log", { admin_id: c.user, action: "synthetic" }), await add("stamp_admin_audit_log", { admin_id: operator, action: "synthetic" })];
    const edge = await add("compass_graph_edges", { src_type: "person", src_key: `person:${c.user}`, dst_type: "place", dst_key: "x", edge_type: "synthetic" });
    for (const [who, table] of [[c, "place_merge_log"], [c, "stamp_admin_audit_log"], [c, "compass_graph_edges"], [other, "place_merge_log"]] as const) assert.equal((await apply(who, table)).done, true);
    const [first, second, third] = (await rowsOf("place_merge_log", merges)).map(({ admin_id }) => admin_id), own = (await rowsOf("compass_graph_edges", [edge]))[0]!.src_key.slice(7);
    assert.deepEqual((await rowsOf("stamp_admin_audit_log", stamps)).map(({ admin_id }) => admin_id), [first, operator]); assert.equal(third, first);
    assert.equal(new Set([first, second, own, c.user, other.user]).size, 5, "every person has numbers of their own");
    await identityGoes(c); await identityGoes(other); assert.deepEqual([await naming(first), await naming(second), await naming(own)], [{ place_merge_log: 2, stamp_admin_audit_log: 1 }, { place_merge_log: 1 }, { compass_graph_edges: 1 }], "nobody keeps which number was whose");
  });

  it("inside a text or a document: only the id changes, as often as it stands there", async () => {
    const c = await leaving(), ana = await person("ana"), event = await add("events", { title: "SYNTHETIC", host_id: ana }), shared = await trip(ana), log = (metadata: Json) => add("event_activity_log", { event_id: event, actor_id: ana, action: "synthetic", metadata });
    const document = (who: string, key = who) => ({ hostId: who, moved: { [key]: [1.50, "x", null, { by: who }], from: ana }, note: `${who}/${ana}/${who} "quoted" \\ and é`, list: [who, ana] });
    const logs = [await log(document(c.user)), await log(document(ana)), await log(document(c.user.toUpperCase()))];
    const opened = [await add("admin_access_log", { admin_id: ana, record_type: "profile", record_id: "x", reason: `Asked by ${c.user}, not by ${ana}. See /profile/${c.user.toUpperCase()}` }), await add("admin_access_log", { admin_id: ana, record_type: "profile", record_id: "x", reason: `Asked by ${ana}` })], was = await rowsOf("admin_access_log", opened);
    assert.deepEqual(await changing(async () => [await apply(c, "event_activity_log"), await apply(c, "admin_access_log")]), { answer: [{ touched: 2, done: true }, { touched: 1, done: true }], changed: [OWN[0], "admin_access_log", "event_activity_log"].sort() });
    const after = (await rowsOf("event_activity_log", logs)).map(({ metadata }) => metadata), number = after[0].hostId; assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    assert.deepEqual(after, [document(number), document(ana), document(number)], "a document of the same shape, with the key as well");
    const [text, untouched] = await rowsOf("admin_access_log", opened), found = /^Asked by ([0-9a-f-]{36}), not by/.exec(text!.reason)![1]!; assert.deepEqual([text!.reason, untouched], [`Asked by ${found}, not by ${ana}. See /profile/${found}`, was[1]]); assert.notEqual(found, number);
    // The other two acts: the row goes, or what stands there is emptied.
    const seen = [await add("compass_analytics_events", { user_id: ana, event_name: "synthetic", metadata: { shown: [{ author: c.user }] } }), await add("compass_analytics_events", { user_id: ana, event_name: "synthetic", metadata: { shown: [{ author: ana }] } })];
    const lines = [await add("trip_activity_log", { trip_id: shared, actor_id: ana, event_type: "synthetic", metadata: { member: c.user } }), await add("trip_activity_log", { trip_id: shared, actor_id: ana, event_type: "synthetic", metadata: { member: ana } })];
    const reports = [await add("reports", { reporter_id: ana, target_type: "profile", target_id: ana, reason_code: "other", moderation_notes: `Spoke to ${c.user}`, notes: "And this" }), await add("reports", { reporter_id: ana, target_type: "profile", target_id: ana, reason_code: "other", moderation_notes: "Spoke to nobody", notes: "And this" })];
    for (const table of ["compass_analytics_events", "trip_activity_log", "reports"]) assert.deepEqual(await apply(c, table), { touched: 1, done: true }, table);
    assert.deepEqual([(await rowsOf("compass_analytics_events", seen)).map(({ id }) => id), (await rowsOf("trip_activity_log", lines)).map(({ metadata }) => metadata), (await rowsOf("reports", reports)).map(({ moderation_notes, notes }) => [moderation_notes, notes])], [[seen[1]], [{}, { member: ana }], [[null, null], ["Spoke to nobody", "And this"]]]);
    await identityGoes(c);
  });

  it("a column that needs a person today: without a yes its rows go as before, with one they stay, and then the rollback says so", async () => {
    const [quiet, c] = [await person("quiet"), await leaving()], report = (reporter_id: string) => add("reports", { reporter_id, target_type: "profile", target_id: operator, reason_code: "other", reason_detail: "What happened" }), look = (admin_id: string) => add("admin_access_log", { admin_id, record_type: "profile", record_id: "x" });
    assert.deepEqual((await witness.query("SELECT table_name||'.'||column_name AS name FROM public.account_table_ruling_opened_columns ORDER BY 1")).rows.map((row: Json) => row.name), OPENED);
    const [reports, looks] = [[await report(quiet), await report(c.user)], [await look(quiet), await look(c.user)]];
    assert.deepEqual([await apply(c, "reports"), await apply(c, "admin_access_log")], [{ touched: 1, done: true }, { touched: 1, done: true }]);
    await owner.query("DELETE FROM auth.users WHERE id=$1", [quiet]); await identityGoes(c);
    const left = await rowsOf("reports", reports); assert.deepEqual(left.map(({ id, reporter_id, target_id, reason_detail }) => [id, reporter_id, target_id, reason_detail]), [[reports[1], null, operator, "What happened"]]);
    assert.deepEqual((await rowsOf("admin_access_log", looks)).map(({ id, admin_id }) => [id, admin_id]), [[looks[1], null]]);
    const installed = await catalog(), client = await owner.connect();
    try {
      await unchanged(async () => {
        const { hint } = await refused(() => client.query(ROLLBACK), /^ROLLBACK REFUSED \(account_table_rulings\): there are rows without their person in admin_access_log\.admin_id, reports\.reporter_id$/); assert.match(hint, /Nothing was taken back/); await client.query("ROLLBACK");
      });
      assert.deepEqual(await catalog(), installed);
      await client.query("DELETE FROM public.reports WHERE reporter_id IS NULL"); await refused(() => client.query(ROLLBACK), /in admin_access_log\.admin_id$/); await client.query("ROLLBACK");
      await client.query("DELETE FROM public.admin_access_log WHERE admin_id IS NULL"); await client.query(ROLLBACK); assert.deepEqual(await catalog(), pristine);
    } finally { await client.query("ROLLBACK"); client.release(); await owner.query(renderTableRulings(SAMPLE)); }
  });

  it("a prefix, a key that is text, and the two steps of one table", async () => {
    const c = await leaving(), ana = await person("ana"), edge = (src_key: string, dst_key: string) => add("compass_graph_edges", { src_type: "person", src_key, dst_type: "person", dst_key, edge_type: `synthetic ${randomUUID()}` });
    const loud = c.user.toUpperCase(), edges = [await edge(`person:${c.user}`, ana), await edge(`Person:${loud}`, ana), await edge(`person:${ana}`, c.user), await edge(`person:${ana}`, loud), await edge(c.user, ana), await edge(`person:${ana}`, `person:${c.user}`), await edge(`person:${c.user}0`, ana)], was = await rowsOf("compass_graph_edges", edges);
    assert.deepEqual((await changing(() => apply(c, "compass_graph_edges"))), { answer: { touched: 4, done: true }, changed: [OWN[0], "compass_graph_edges"] });
    const [first, second, ...rest] = await rowsOf("compass_graph_edges", edges); assert.match(first!.src_key, /^person:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/); assert.notEqual(first!.src_key, was[0]!.src_key);
    assert.equal(second!.src_key, `P${first!.src_key.slice(1)}`, "in capital letters it is the same person, and only the id is changed"); assert.deepEqual(rest, [was[4], was[5], was[6]], "any other text is not");
  });

  it("through another table, for a row that does not name the person itself", async () => {
    const c = await leaving(), ana = await person("ana"), of = async (user: string) => add("buddy_availability_exceptions", { buddy_id: await add("rent_buddy_profiles", { user_id: user, city: "Porto" }), exception_date: "2027-01-01" });
    const days = [await of(c.user), await of(ana)];
    assert.deepEqual(await changing(() => apply(c, "buddy_availability_exceptions")), { answer: { touched: 1, done: true }, changed: ["buddy_availability_exceptions"] });
    assert.deepEqual((await rowsOf("buddy_availability_exceptions", days)).map(({ id }) => id), [days[1]]);
  });

  it("the id of something of theirs: in a document, after a prefix, and in a list with the ids of others", async () => {
    const c = await leaving(), ana = await person("ana"), post = (author_id: string) => add("posts", { author_id, content: "SYNTHETIC", visibility: "public", status: "active" });
    const [mine, second, hers] = [await post(c.user), await post(c.user), await post(ana)];
    const place = () => add("places", { name: "SYNTHETIC", normalized_name: "synthetic", latitude: 41.1, longitude: -8.6 }), cache = async (payload: Json) => add("place_living_cache", { place_id: await place(), payload }, "place_id"), refer = async (id: string, provider = "rumazi") => add("external_place_references", { place_id: await place(), provider, provider_place_id: id });
    const places = [await cache({ top: [{ postId: hers }, { postId: second.toUpperCase() }] }), await cache({ top: [{ postId: hers }], by: c.user }), await cache({ top: [], of: `x${mine.slice(1)}` })], refers = [await refer(`post:${mine}`), await refer(`post:${hers}`), await refer(mine), await refer(`Post:${second.toUpperCase()}`, "other"), await refer(`post:${mine}0`)];
    assert.deepEqual(await changing(async () => [await apply(c, "place_living_cache"), await apply(c, "external_place_references")]), { answer: [{ touched: 1, done: true }, { touched: 2, done: true }], changed: ["external_place_references", "place_living_cache"] });
    assert.deepEqual([(await rowsOf("place_living_cache", places, "place_id")).map(({ place_id }) => place_id), (await rowsOf("external_place_references", refers)).map(({ id }) => id)], [places.slice(1), [refers[1], refers[2], refers[4]]], "a post of somebody else is not theirs, and the person's own id is not what is looked for");
    // Two notices of theirs in one document, each as often as it stands there, and one of somebody else.
    const notice = (actor_id: string) => add("notifications", { user_id: ana, actor_id, category: "social", event_type: "synthetic", title: "SYNTHETIC", body: "SYNTHETIC" }), [one, two, other] = [await notice(c.user), await notice(c.user), await notice(ana)];
    const queue = (payload: Json) => add("push_retry_queue", { user_id: ana, payload }), say = (a: string, b: string) => ({ data: { notice: a, [b]: [1.50, a, other] }, title: `/n/${b}/${other}` }), jobs = [await queue(say(one, two.toUpperCase())), await queue({ data: { notice: other }, title: c.user })];
    assert.deepEqual(await apply(c, "push_retry_queue"), { touched: 1, done: true });
    const [changed, left] = (await rowsOf("push_retry_queue", jobs)).map(({ payload }) => payload), number = changed.data.notice; assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/); assert.equal(new Set([number, one, two, other, c.user]).size, 5);
    assert.deepEqual([changed, left], [say(number, number), { data: { notice: other }, title: c.user }]);
    // A list holds the pages of other Buddies too.
    const page = (user_id: string) => add("rent_buddy_profiles", { user_id, city: "Porto" }), [own, others] = [await page(c.user), await page(ana)], asked = (notified_buddy_ids: string[]) => add("rent_buddy_requests", { traveler_id: ana, city: "Porto", category: "food", notified_buddy_ids });
    const requests = [await asked([others, own, randomUUID(), own]), await asked([own]), await asked([others, c.user])], was = await rowsOf("rent_buddy_requests", requests);
    assert.deepEqual(await apply(c, "rent_buddy_requests"), { touched: 2, done: true });
    assert.deepEqual((await rowsOf("rent_buddy_requests", requests)).map(({ notified_buddy_ids }) => notified_buddy_ids), [[others, was[0]!.notified_buddy_ids[2]], [], [others, c.user]]);
  });

  it("a plan of several travellers is off once one of them leaves, and the others are still in it", async () => {
    const c = await leaving(), [ana, ben] = [await person("ana"), await person("ben")], { make } = await maker();
    const plan = async (viewer: string, attendees: string[], payers: string[]): Promise<string> => (await make("public.trail_itinerary_requests", { viewer, attendees, payers, binding: { stop_attendees: [attendees, [viewer]], until: 1.50 }, active: true })).row.id;
    const plans = [await plan(ana, [ana, c.user], [c.user, ana]), await plan(ana, [ana, ben], [ben]), await plan(ana, [ana, ben], [c.user]), await plan(c.user, [c.user, ana], [ana])], was = await rowsOf("trail_itinerary_requests", plans); assert.ok(was.every(({ active }) => active));
    assert.deepEqual(await apply(c, "trail_itinerary_requests"), { touched: 5, done: true }, "a delete, and four changes of two rows"); const left = await rowsOf("trail_itinerary_requests", plans), number = left[0]!.attendees[1]; assert.match(number, /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    assert.deepEqual(left, [{ ...was[0], active: false, attendees: [ana, number], payers: [number, ana], binding: { stop_attendees: [[ana, number], [ana]], until: 1.50 } }, was[1], { ...was[2], active: false, payers: [number] }], "one number in all three places, and a plan without this person goes on");
    // With another list of the same steps, the plan would stay on and hold what the others have reserved.
    assert.deepEqual((await witness.query("SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='trail_itinerary_requests' AND column_name='active'")).rows, [{ is_nullable: "NO" }]);
  });

  it("the types that no table has today: varchar, lists of it, json, bytea, and a number in a list", async () => {
    const list = [proposal("synthetic_types", { act: "replace", column: "who", prefix: "user:", empty: ["note", "facts", "tags", "raw", "words", "remark", "shown", "known"] }, { act: "replace", column: "crowd" }, { act: "replace", column: "pals" }, { act: "take out", column: "names" },
      { act: "replace", column: "about", through: { table: "synthetic_keepers", key: "ref", by: "who" } }, { act: "replace", column: "story", inside: true }, { act: "clear", column: "saying", inside: true },
      { act: "clear", column: "letter", inside: true, through: { table: "synthetic_pages", key: "id", by: "who" } }, { act: "replace", column: "card", inside: true, through: { table: "synthetic_pages", key: "id", by: "who" } }, { act: "replace", column: "refs", prefix: "100% page:", through: { table: "synthetic_pages", key: "id", by: "who" } })];
    await owner.query(`CREATE TABLE public.synthetic_types(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),who varchar(60),crowd varchar(60)[] NOT NULL DEFAULT '{}',pals uuid[],names varchar(60)[] NOT NULL DEFAULT '{}',
      note json NOT NULL DEFAULT '["x"]',facts jsonb NOT NULL DEFAULT '{"x":1}',tags text[] NOT NULL DEFAULT '{x}',raw bytea NOT NULL DEFAULT 'x',words varchar(9) NOT NULL DEFAULT 'x',remark text DEFAULT 'x',shown boolean NOT NULL DEFAULT true,known boolean DEFAULT true,
      about varchar(60),story json,saying text NOT NULL DEFAULT '',letter text,card varchar(200),refs text[]); CREATE TABLE public.synthetic_keepers(ref text,who text); CREATE TABLE public.synthetic_pages(id uuid,who text)`);
    try {
      await owner.query(rulingList(list)); const c = await leaving(), ana = await person("ana"), use = { digest: digestOf("synthetic_types", list) };
      const loud = c.user.toUpperCase(); await owner.query("INSERT INTO public.synthetic_keepers VALUES('A-1',$1),('b-2',$2)", [loud, ana]); const [page, hersToo] = [randomUUID(), randomUUID()], refs = (id: string) => [`100% page:${id}`, null, id, `100% page:${hersToo}`]; await owner.query("INSERT INTO public.synthetic_pages VALUES($1,$2),($3,$4)", [page, loud, hersToo, ana]);
      const ids = [await add("synthetic_types", { who: `user:${loud}`, crowd: [ana, c.user, null, loud], pals: [c.user, ana], names: [loud, null, ana, c.user], about: "a-1", story: { of: loud }, saying: `By ${loud}`, letter: `On ${page.toUpperCase()}`, card: `${page} and ${hersToo}`, refs: refs(page) }),
        await add("synthetic_types", { who: `user:${ana}`, crowd: [ana], pals: null, names: [ana], about: "B-2", story: { of: ana }, saying: `By ${ana}`, letter: `On ${hersToo}`, card: hersToo, refs: refs(hersToo) })], [, other] = await rowsOf("synthetic_types", ids);
      assert.deepEqual(await apply(c, "synthetic_types", use), { touched: 10, done: true });
      const [mine, hers] = await rowsOf("synthetic_types", ids), number = mine!.crowd[1];
      assert.deepEqual(mine, { id: ids[0], who: `user:${number}`, crowd: [ana, number, null, number], pals: [number, ana], names: [null, ana], note: [], facts: {}, tags: [], raw: "\\x", words: "", remark: null, shown: false, known: null, about: number, story: { of: number }, saying: "", letter: null, card: `${number} and ${hersToo}`, refs: [`100% page:${number}`, null, page, `100% page:${hersToo}`] });
      assert.deepEqual(hers, other); assert.notEqual(number, c.user);
    } finally { await owner.query("DROP TABLE public.synthetic_types,public.synthetic_keepers,public.synthetic_pages"); await owner.query(rulingList(SAMPLE)); }
  });

  it("changes no more rows than asked in one call, over both steps, and says when nothing is left", async () => {
    const c = await leaving(), ana = await person("ana"), left = async () => (await witness.query("SELECT count(*)::int AS n FROM public.friend_requests WHERE $1 IN (requester_id,recipient_id)", [c.user])).rows[0].n;
    for (let n = 0; n < 5; n++) await add("friend_requests", n % 2 ? { requester_id: ana, recipient_id: c.user } : { requester_id: c.user, recipient_id: ana });
    const seen: unknown[] = [];
    for (let calls = 0; calls < 3; calls++) seen.push([await apply(c, "friend_requests", { limit: 2 }), await left()]);
    assert.deepEqual(seen, [[{ touched: 2, done: false }, 3], [{ touched: 2, done: false }, 1], [{ touched: 1, done: true }, 0]]);
    for (const limit of [0, -5, null]) { await add("friend_requests", { requester_id: c.user, recipient_id: ana }); await add("friend_requests", { requester_id: c.user, recipient_id: ana }); assert.deepEqual([await apply(c, "friend_requests", { limit }), await left()], [{ touched: 1, done: false }, 1], `${limit} counts as one`); await apply(c, "friend_requests"); }
  });

  // ── Whose deletion it is ────────────────────────────────────────────────────
  it("works only inside the claimed deletion of this person, with its token", async () => {
    const c = await leaving(), other = await leaving("other"), waiting = await person("waiting"), pending = await request(waiting), why = /^account_table_ruling_unclaimed$/;
    for (const user of [c.user, other.user, waiting]) await add("friend_requests", { requester_id: user, recipient_id: operator });
    const row = async (user: string) => (await witness.query("SELECT deletion_request_id AS id FROM public.user_deletion_requests WHERE user_id=$1", [user])).rows[0].id;
    await unchanged(async () => {
      for (const over of [{ token: randomUUID() }, { token: other.token }, { user: other.user }, { request: other.request }, { request: randomUUID() }]) await refused(() => apply(c, "friend_requests", over), why);
      await refused(async () => apply(c, "friend_requests", { user: waiting, request: await row(waiting) }), why); assert.ok(pending, "asked for, and not claimed");
    });
    // The identity deletion was sent. Nothing may be changed beside it any more.
    await owner.query("UPDATE public.user_deletion_requests SET execution_subject_id=user_id,failure_code='auth_delete_dispatched' WHERE deletion_request_id=$1", [other.request]);
    // This attempt ended without finishing.
    assert.equal(await send("SELECT public.finish_account_deletion_attempt($1,$2,false)", [c.request, c.token]), true);
    await unchanged(async () => { await refused(() => apply(other, "friend_requests"), why); await refused(() => apply(c, "friend_requests"), why); });
    // Finished in the way of an older server, which left the token and the person where they were.
    await owner.query("UPDATE public.user_deletion_requests SET status='executed',execution_subject_id=NULL,failure_code=NULL WHERE deletion_request_id=$1", [other.request]); await unchanged(() => refused(() => apply(other, "friend_requests"), why));
    await owner.query("UPDATE public.user_deletion_requests SET status='completed',user_id=NULL,execution_subject_id=NULL,failure_code='auth_delete_confirmed',completed_at=now() WHERE deletion_request_id=$1", [other.request]);
    await unchanged(() => refused(() => apply(other, "friend_requests"), why));
    const again = await claim(c.user, c.generation); assert.deepEqual(await apply(again, "friend_requests"), { touched: 1, done: true }, "and the next attempt goes on");
    await assert.rejects((async () => { const client = await server.connect(); try { await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE service_role"); await client.query("SELECT public.apply_account_table_ruling($1,$2,$3,'friend_requests',$4,1)", [again.request, again.token, again.user, digestOf("friend_requests")]); } finally { await client.query("ROLLBACK"); client.release(); } })(), /^error: account_table_ruling_needs_read_committed$/);
  });

  it("asks the last questions about Trail payments for the number that stands in for the payer as well", async () => {
    const [c, other] = [await leaving(), await leaving("other")], LAST = "SELECT public.prepare_account_auth_deletion($1,$2,$3,$4,'{}','{}','Synthetic','Synthetic')", last = (who: Claim) => [operator, who.request, who.token, who.generation];
    // The rows of a payment that was taken, as the provider's answers leave them. Their parents are of no concern here.
    const raw = (sql: string) => owner.query(`BEGIN; SET LOCAL session_replication_role=replica; ${sql}; COMMIT`), taken = (id: string) => `INSERT INTO public.trail_fare_observations(instruction,provider_time,refunded,captured,state_rank,capturable,state) VALUES('${id}',now(),0,100,1,0,'succeeded')`;
    const fare = async (payer: string) => { const id = randomUUID(); await raw(`INSERT INTO public.trail_fare_instructions(id,request_id,trip_id,version_id,quote_id,line_index,payer,issuer,booking,native_receipt,material,valid_until,claimed_at) VALUES('${id}',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),0,'${payer}','x','${id}','${id}','{"payer":"${payer}"}',0,now()); INSERT INTO public.trail_fare_bookings(issuer,booking,binding,quote_id,line_index,trip_id,invoice) SELECT issuer,booking,'[]',quote_id,line_index,trip_id,'{"shares":{"${payer}":100}}' FROM public.trail_fare_instructions WHERE id='${id}'; ${taken(id)}`); return id; };
    const bank = (id: string, state: string, rank: number) => raw(`INSERT INTO public.trail_fare_disputes(instruction,processor,dispute,provider_time,state_rank,state,amount_minor,currency) VALUES('${id}','stripe','dp_${id}',now()+interval '${rank} minutes',${rank},'${state}',100,'EUR')`);
    const [paid, others] = [await fare(c.user), await fare(other.user)]; for (const who of [c, other]) for (const table of ["trail_fare_instructions", "trail_fare_bookings"]) assert.equal((await apply(who, table)).done, true);
    const [{ payer, material }] = await rowsOf("trail_fare_instructions", [paid]) as [Json], [{ invoice }] = await rowsOf("trail_fare_bookings", [paid], "booking") as [Json]; assert.notEqual(payer, c.user); assert.deepEqual([material, invoice], [{ payer }, { shares: { [payer]: 100 } }], "the share that the fare has on record is still theirs");
    /** The last write, as the owner, in a world that is a little different and does not last. */
    const without = async (change: string, who = c) => { const client = await owner.connect(); try { await client.query(`BEGIN; ${change}`); return Object.values((await client.query(LAST, last(who))).rows[0])[0]; } finally { await client.query("ROLLBACK"); client.release(); } };
    const OFF = "DROP TRIGGER refuse_identity_deletion_while_number_held ON public.user_deletion_requests", OPERATORS_OFF = "ALTER TABLE public.user_deletion_requests DISABLE TRIGGER refuse_identity_deletion_while_operator_needed";
    assert.equal(await without(""), true, "it was taken and nothing is open");
    // Days later, before the identity provider has answered, their bank takes the money back.
    await bank(paid, "needs_response", 0); assert.deepEqual(await Promise.all([c.user, payer].map((who) => send("SELECT public.account_trail_payment_open($1)", [who]))), [false, true]);
    await unchanged(() => refused(() => send(LAST, last(c)), /^trail_payment_open$/, "P0001")); assert.equal(await without(OFF), true, "the older guards ask for the person, find nobody, and let the identity go");
    assert.equal(await without("", other), true, "whose own payment is settled is not held by it");
    await bank(paid, "won", 1); assert.equal(await without(""), true);
    // A refund that the processor refused: an operator has to settle it. No answer is no permission, and 4411 may not be there yet.
    await raw(`INSERT INTO public.trail_fare_credit_requests(instruction,credit,amount_minor,command_key,operation,no_effect_event) VALUES('${paid}','${paid}',50,'${paid}','re_${paid}','evt')`); await unchanged(() => refused(() => send(LAST, last(c)), /^trail_payment_needs_operator$/, "P0001")); assert.equal(await without(OFF), true);
    await refused(() => without(OPERATORS_OFF), /^trail_payment_operator_unknown$/, "P0001"); assert.equal(await without(`${OFF}; ${OPERATORS_OFF}`), true);
    assert.equal(await without("DROP FUNCTION public.refuse_deletion_while_operator_needed() CASCADE; DROP FUNCTION public.account_trail_payment_needs_operator(uuid)"), true);
    // While a number stands in for a payer, only this file knows whose it is.
    const client = await owner.connect(); try { await unchanged(async () => { await refused(() => client.query(ROLLBACK), /^ROLLBACK REFUSED \(account_table_rulings\): a deletion is not finished, and its person paid for a Trail fare$/); await client.query("ROLLBACK"); }); } finally { client.release(); }
    await raw(`DELETE FROM public.trail_fare_credit_requests WHERE instruction='${paid}'`);
    for (const who of [c, other]) { assert.equal(await send(LAST, last(who)), true, "once it is closed the identity can go"); await owner.query("DELETE FROM auth.users WHERE id=$1", [who.user]); }
    assert.deepEqual((await rowsOf("trail_fare_instructions", [paid, others])).map((row) => row.payer === payer), [true, false]);
  });

  it("does what was approved, or nothing: other steps and unknown tables are refused by name", async () => {
    const c = await leaving(); await add("friend_requests", { requester_id: c.user, recipient_id: operator }); await add("map_telemetry_events", { viewer_id: c.user, event_name: "map_opened", map_session_id: "SYNTHETIC", client_ts: "2026-12-24" });
    const others = [proposal("friend_requests", { act: "delete", column: "requester_id" }), proposal("map_telemetry_events", { act: "delete", column: "viewer_id" })];
    await unchanged(async () => {
      for (const digest of [digestOf("friend_requests", others), digestOf("trips"), ""]) await refused(() => apply(c, "friend_requests", { digest }), /^account_table_ruling_changed: friend_requests$/);
      await refused(() => apply(c, "map_telemetry_events", { digest: digestOf("map_telemetry_events", others) }), /^account_table_ruling_unknown: map_telemetry_events$/);
      await refused(() => apply(c, "friend_requests; DROP TABLE friend_requests", { digest: digestOf("friend_requests") }), /^account_table_ruling_unknown: /);
    });
    for (const [asked, answer] of [[{}, true], [{ trips: digestOf("trips"), reviews: digestOf("reviews") }, true], [{ trips: digestOf("reviews") }, false], [{ trips: digestOf("trips"), map_telemetry_events: digestOf("map_telemetry_events", others) }, false], [{ trips: null }, false], [{ a_table_of_nobody: null }, false], [[], false], ["trips", false], [null, false]] as const) assert.equal(await ready(asked), answer, JSON.stringify(asked));
  });

  it("says no before the claim once a table is no longer what the steps were written for", async () => {
    const all = JSON.stringify(Object.fromEntries(SAMPLE.map(({ table }) => [table, digestOf(table)]))), client = await owner.connect();
    try {
      const now = async () => (await client.query("SELECT public.account_table_rulings_ready($1::jsonb) AS ok", [all])).rows[0].ok; assert.equal(await now(), true);
      for (const change of ["DROP TABLE public.friend_requests CASCADE", "ALTER TABLE public.friend_requests RENAME COLUMN recipient_id TO receiver_id", "ALTER TABLE public.entry_requirements ALTER verified_by TYPE bytea USING NULL", "UPDATE public.entry_requirements SET verified_by=gen_random_uuid(); ALTER TABLE public.entry_requirements ALTER verified_by SET NOT NULL",
        "ALTER TABLE public.trip_notes DROP COLUMN title", "ALTER TABLE public.reviews ALTER reported_by DROP DEFAULT, ALTER reported_by TYPE uuid USING reviewer_id", "ALTER TABLE public.compass_abuse_flags RENAME COLUMN status TO stage", "ALTER TYPE public.review_state RENAME VALUE 'published' TO 'visible'",
        "ALTER TABLE public.rent_buddy_profiles RENAME COLUMN user_id TO person_id", "ALTER TABLE public.trip_members RENAME TO trip_people", "ALTER TABLE public.stories RENAME COLUMN allowed_user_ids TO seen_by", "ALTER TABLE public.trip_command_receipts ADD FOREIGN KEY(actor_user_id) REFERENCES public.profiles(id) NOT VALID",
        "DELETE FROM public.reports WHERE reporter_id IS NULL; ALTER TABLE public.reports ALTER reporter_id SET NOT NULL", "ALTER TABLE public.event_activity_log ALTER metadata DROP DEFAULT, ALTER metadata TYPE jsonb[] USING ARRAY[metadata]",
        "CREATE FUNCTION public.synthetic_no() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'never'; END $$; CREATE TRIGGER synthetic_no BEFORE DELETE ON public.friend_requests FOR EACH ROW EXECUTE FUNCTION public.synthetic_no()"]) {
        await client.query("BEGIN"); try { await client.query(change); assert.equal(await now(), false, change); } finally { await client.query("ROLLBACK"); }
      }
      // The same trigger on another event, or only for a column that no step writes, is in nobody's way.
      await client.query(`BEGIN; CREATE FUNCTION public.synthetic_no() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'never'; END $$;
        CREATE TRIGGER synthetic_no BEFORE UPDATE ON public.friend_requests FOR EACH ROW EXECUTE FUNCTION public.synthetic_no(); CREATE TRIGGER synthetic_no BEFORE UPDATE OF status ON public.entry_requirements FOR EACH ROW EXECUTE FUNCTION public.synthetic_no()`);
      try { assert.equal(await now(), true); } finally { await client.query("ROLLBACK"); } assert.equal(await now(), true);
    } finally { client.release(); }
  });

  // ── Tables with rules of their own ──────────────────────────────────────────
  it("opens the door that an append-only table has, for that one DELETE", async () => {
    const c = await leaving(), ana = await person("ana"), reports = [randomUUID(), randomUUID()];
    // As they were before 3002. Since then a trigger puts a contributor number in the place of the account.
    await owner.query(`BEGIN; SET LOCAL session_replication_role=replica; INSERT INTO public.intel_observations(id,actor_id,subject_kind,zone_id,claim_type,value,source_class,capture_surface,observed_at,idempotency_key)
      SELECT r.id,r.actor,'unknown','SYNTHETIC','crowd','{"level":1}','firsthand_unverified','quick_signal','2026-12-01','synthetic-'||r.id FROM (VALUES('${reports[0]}'::uuid,'${c.user}'::uuid),('${reports[1]}','${ana}')) r(id,actor); COMMIT`);
    await add("friend_requests", { requester_id: c.user, recipient_id: ana });
    // It does not spell the name of the setting, or it would count as a trigger that has the door itself.
    await owner.query(`CREATE TABLE public.synthetic_doors(at text,door text); CREATE FUNCTION public.synthetic_door() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.synthetic_doors VALUES(TG_TABLE_NAME,coalesce(current_setting('portava.'||'erasure_in_progress',true),'')); RETURN NULL; END $$;
      CREATE TRIGGER synthetic_door AFTER DELETE ON public.intel_observations FOR EACH ROW EXECUTE FUNCTION public.synthetic_door(); CREATE TRIGGER synthetic_door AFTER DELETE ON public.friend_requests FOR EACH ROW EXECUTE FUNCTION public.synthetic_door()`);
    const client = await server.connect();
    try {
      const run = async (table: string) => (await client.query("SELECT public.apply_account_table_ruling($1,$2,$3,$4,$5,9) AS answer,current_setting('portava.erasure_in_progress',true) AS during", [c.request, c.token, c.user, table, digestOf(table)])).rows[0], after = async () => (await client.query("SELECT coalesce(current_setting('portava.erasure_in_progress',true),'') AS door")).rows[0].door;
      await client.query("BEGIN; SET LOCAL ROLE service_role");
      assert.deepEqual([(await run("intel_observations")).answer, await after(), (await run("friend_requests")).answer], [{ touched: 1, done: true }, "", { touched: 1, done: true }]);
      await client.query("RESET ROLE; SAVEPOINT later"); await assert.rejects(client.query("DELETE FROM public.intel_observations WHERE id=$1", [reports[1]]), /append-only: DELETE requires an explicit erasure declaration/); await client.query("ROLLBACK TO later; COMMIT");
      assert.deepEqual((await witness.query("SELECT at,door FROM public.synthetic_doors ORDER BY at")).rows, [{ at: "friend_requests", door: "" }, { at: "intel_observations", door: "on" }]);
    } finally { await client.query("ROLLBACK"); client.release(); await owner.query("DROP TABLE public.synthetic_doors; DROP FUNCTION public.synthetic_door() CASCADE"); }
    assert.deepEqual((await rowsOf("intel_observations", reports)).map(({ id }) => id), [reports[1]]);
  });

  it("names the table and the rule when one refuses, says nothing of the row, and changes nothing", async () => {
    const c = await leaving(); for (const status of ["pending", "SYNTHETIC SECRET"]) await add("friend_requests", { requester_id: c.user, recipient_id: operator, status });
    await owner.query(`CREATE FUNCTION public.synthetic_rule() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.status='pending' THEN RETURN OLD; END IF; RAISE EXCEPTION 'no: %',OLD.status USING DETAIL=OLD.requester_id; END $$;
      CREATE TRIGGER synthetic_rule BEFORE DELETE ON public.friend_requests FOR EACH ROW EXECUTE FUNCTION public.synthetic_rule()`);
    try {
      await unchanged(async () => {
        const { message, detail, hint } = await refused(() => apply(c, "friend_requests"), /^account_table_ruling_refused: "delete" of friend_requests\.requester_id, code P0001, by (?:public\.)?synthetic_rule$/);
        assert.doesNotMatch(JSON.stringify([message, detail, hint]), new RegExp(`SECRET|${c.user}`));
      });
      // A trigger that keeps the row without a word would otherwise look like a finished table.
      await owner.query("CREATE OR REPLACE FUNCTION public.synthetic_rule() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$"); await unchanged(() => refused(() => apply(c, "friend_requests"), /^account_table_ruling_stuck: friend_requests$/));
    } finally { await owner.query("DROP FUNCTION public.synthetic_rule() CASCADE"); }
    assert.deepEqual(await apply(c, "friend_requests"), { touched: 2, done: true });
    // This key is checked at the end of the transaction, after the answer was given.
    const post = randomUUID();
    await owner.query(`BEGIN; INSERT INTO public.posts(id,author_id,content,visibility,status,post_reference_id) VALUES('${post}','${operator}','SYNTHETIC','private','active','${post}');
      INSERT INTO public.post_destination_references(id,owner_id,operation_id,intent_hash,profile_post_id) VALUES('${post}','${c.user}',gen_random_uuid(),'${"a".repeat(64)}','${post}'); COMMIT`);
    await unchanged(() => refused(() => apply(c, "post_destination_references"), /^account_table_ruling_refused: "delete" of post_destination_references\.owner_id, code 23503, by posts_post_reference_id_fkey$/));
    await owner.query("UPDATE public.posts SET post_reference_id=NULL WHERE id=$1", [post]); assert.deepEqual(await apply(c, "post_destination_references"), { touched: 1, done: true });
  });

  it("does not wait for good behind somebody else's row, and passes that error on as it is", async () => {
    const c = await leaving(), row = await add("friend_requests", { requester_id: c.user, recipient_id: operator }), client = await owner.connect();
    try {
      await client.query("BEGIN"); await client.query("SELECT 1 FROM public.friend_requests WHERE id=$1 FOR UPDATE", [row]);
      const { rows } = await witness.query("SELECT proconfig FROM pg_proc WHERE proname='apply_account_table_ruling'"); assert.ok(rows[0].proconfig.includes("lock_timeout=10s"));
      await owner.query("ALTER FUNCTION public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer) SET lock_timeout='100ms'"); await unchanged(() => refused(() => apply(c, "friend_requests"), /lock timeout/, "55P03"));
    } finally { await client.query("ROLLBACK"); client.release(); await owner.query("ALTER FUNCTION public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer) SET lock_timeout='10s'"); }
    assert.deepEqual(await apply(c, "friend_requests"), { touched: 1, done: true });
  });

  it("says so when it may not see the rows of a table, instead of finding none", async () => {
    const c = await leaving(), role = `synthetic_owner_${process.pid}`, client = await owner.connect(); await add("friend_requests", { requester_id: c.user, recipient_id: operator });
    try {
      // The owner of a table sees all of it, unless the table says that its rules are for the owner too.
      await client.query(`BEGIN; CREATE ROLE ${role} NOLOGIN; GRANT USAGE,CREATE ON SCHEMA public TO ${role}; GRANT EXECUTE ON FUNCTION public.account_table_rulings(),public.account_table_ruling_sql(text,jsonb),public.account_table_ruling_columns(text) TO ${role}; ALTER TABLE public.user_deletion_requests OWNER TO ${role};
        ALTER TABLE public.account_table_ruling_now OWNER TO ${role}; ALTER TABLE public.friend_requests OWNER TO ${role}; ALTER FUNCTION public.apply_account_table_ruling(uuid,uuid,uuid,text,text,integer) OWNER TO ${role}`);
      const run = async () => { await client.query("SAVEPOINT now"); try { return (await client.query("SELECT public.apply_account_table_ruling($1,$2,$3,'friend_requests',$4,9) AS answer", [c.request, c.token, c.user, digestOf("friend_requests")])).rows[0].answer; } finally { await client.query("ROLLBACK TO now"); } };
      assert.deepEqual(await run(), { touched: 1, done: true }); await client.query("ALTER TABLE public.friend_requests FORCE ROW LEVEL SECURITY"); await refused(run, /^account_table_ruling_refused: "delete" of friend_requests\.requester_id, code 42501, by /);
    } finally { await client.query("ROLLBACK"); client.release(); }
  });

  it("is not led astray by what the caller has in its search path", async () => {
    const c = await leaving(), ana = await person("ana"), row = await add("friend_requests", { requester_id: c.user, recipient_id: ana }), client = await server.connect();
    try {
      await client.query(`BEGIN; CREATE SCHEMA synthetic_path; CREATE TABLE synthetic_path.friend_requests(LIKE public.friend_requests); CREATE TEMP TABLE friend_requests(LIKE public.friend_requests); CREATE TEMP TABLE user_deletion_requests(LIKE public.user_deletion_requests); CREATE TYPE pg_temp.uuid AS ENUM('x'); CREATE TYPE pg_temp.jsonb AS ENUM('x');
        CREATE FUNCTION synthetic_path.format(text,text) RETURNS text LANGUAGE sql AS $$ SELECT 'SELECT NULL::tid[]' $$; GRANT ALL ON SCHEMA synthetic_path TO service_role; SET LOCAL search_path=pg_temp,synthetic_path,public,pg_catalog; SET LOCAL ROLE service_role`);
      const { rows } = await client.query("SELECT public.apply_account_table_ruling($1,$2,$3,'friend_requests',$4,9)::text AS answer", [c.request, c.token, c.user, digestOf("friend_requests")]); assert.deepEqual(JSON.parse(rows[0].answer), { touched: 1, done: true });
      await client.query("RESET ROLE; DROP SCHEMA synthetic_path CASCADE; DROP TABLE pg_temp.friend_requests,pg_temp.user_deletion_requests; DROP TYPE pg_temp.uuid,pg_temp.jsonb; COMMIT");
    } finally { await client.query("ROLLBACK"); client.release(true); }
    assert.deepEqual(await rowsOf("friend_requests", [row]), []);
  });

  // ── Only what concerns nobody else ──────────────────────────────────────────
  /** A trip made by the kernel, with what the app puts on one. */
  async function fullTrip(host: string): Promise<string> {
    const id = randomUUID();
    await kernel(id, host, "CREATE_TRIP", { title: "SYNTHETIC", destination_city: "Porto", visibility: "private" });
    await kernel(id, host, "ADD_PLAN", { title: "Museum", source_type: "manual", day_date: "2031-05-01", starts_at: "2031-05-01T14:00:00Z" });
    await add("trip_notes", { trip_id: id, author_id: host, content: "Mine" }); await add("trip_notes", { trip_id: id, author_id: null, content: "Of somebody who is gone" });
    const list = await add("trip_checklists", { trip_id: id, title: "To pack", created_by: host }); await add("trip_checklist_items", { checklist_id: list, trip_id: id, label: "Shoes", assigned_to: host });
    await add("trip_reservations", { trip_id: id, user_id: host, type: "stay", title: "Hotel" }); await add("trip_documents", { trip_id: id, creator_id: host, title: "Ticket" });
    await add("trip_saved_places", { trip_id: id, user_id: host, place_name: "Livraria" }); await add("trip_reminders", { trip_id: id, user_id: host, title: "Go", remind_at: "2031-05-01" });
    await add("trip_invite_links", { trip_id: id, token: randomUUID(), created_by: host }); await add("trip_stages", { trip_id: id, stage_type: "city", city_id: randomUUID(), timezone: "Europe/Lisbon", sequence: 7 });
    return id;
  }

  /** With the one function of account_table_doors.sql that a whole trip needs where the key from the trip to its history was made
   * before the one to its reservations. A database that was restored can have that order. */
  const withHistoryDoor = (run: () => Promise<void>) => async () => {
    const door = /CREATE OR REPLACE FUNCTION public\.trip_reservation_events_no_direct_delete\(\)[\s\S]*?\$fn\$;\n/.exec(sql("migrations/4421_account_table_doors"))![0];
    const before = (await witness.query("SELECT pg_get_functiondef('public.trip_reservation_events_no_direct_delete()'::regprocedure) AS body")).rows[0].body as string;
    await owner.query(door); try { await run(); } finally { await owner.query(before); }
  };

  it("a trip that only this person is on goes with everything on it, and one that concerns somebody else stays whole", withHistoryDoor(async () => {
    const c = await leaving(), ana = await person("ana"), [first, second] = [await fullTrip(c.user), await fullTrip(c.user)];
    const stays: Record<string, string> = { "a member": await fullTrip(c.user), "somebody who left": await fullTrip(c.user), "a note of somebody who is not on it": await fullTrip(c.user), "one that an administrator opened": await fullTrip(c.user), "a story that somebody may see": await fullTrip(c.user) };
    await add("trip_members", { trip_id: stays["a member"], user_id: ana, role: "member" }, "trip_id"); await add("trip_members", { trip_id: stays["somebody who left"], user_id: ana, role: "member", status: "left" }, "trip_id");
    await add("trip_notes", { trip_id: stays["a note of somebody who is not on it"], author_id: ana, content: "Hers" }); await add("admin_access_log", { admin_id: operator, record_type: "trip", record_id: stays["one that an administrator opened"]!.toUpperCase() });
    await add("stories", { owner_id: c.user, media_url: "SYNTHETIC", media_type: "image", trip_id: stays["a story that somebody may see"], allowed_user_ids: [c.user, ana] });
    stays["a trip of somebody else"] = await fullTrip(ana); await add("trip_members", { trip_id: stays["a trip of somebody else"], user_id: c.user, role: "member" }, "trip_id"); stays["a trip whose owner is gone"] = await trip(ana); await owner.query("UPDATE public.trips SET owner_id=NULL WHERE id=$1", [stays["a trip whose owner is gone"]]);
    const on = await naming(first), was = await Promise.all(Object.values(stays).map(naming));
    for (const table of ["trips", "trip_members", "trip_plan_items", "trip_events", "trip_command_receipts", "trip_notes", "trip_checklists", "trip_checklist_items", "trip_reservations", "trip_documents", "trip_saved_places", "trip_reminders", "trip_invite_links", "trip_stages"]) assert.ok(on[table]! > 0, `${table} is on the trip`);
    const { answer, changed } = await changing(() => apply(c, "trips"));
    assert.deepEqual(answer, { touched: 2, done: true }, "what stays is no unfinished work");
    assert.deepEqual([await naming(first), await naming(second)], [{}, {}], "nothing anywhere names a trip that went");
    assert.deepEqual(await Promise.all(Object.values(stays).map(naming)), was, Object.keys(stays).join(", "));
    assert.deepEqual(changed.filter((table) => !(table in on)), [], "only tables with something on that trip");
    assert.deepEqual(await changing(() => apply(c, "trips")), { answer: { touched: 0, done: true }, changed: [] });
  }));

  it("looks again once nobody can join: a trip that somebody joins in that moment stays", async () => {
    const c = await leaving(), ana = await person("ana"), id = await trip(c.user), client = await owner.connect();
    try {
      await client.query("BEGIN"); await client.query("INSERT INTO public.trip_members(trip_id,user_id,role) VALUES($1,$2,'member')", [id, ana]);
      const running = apply(c, "trips"); running.catch(() => {});
      for (let tries = 0; !(await witness.query("SELECT 1 FROM pg_stat_activity WHERE application_name='rulings-server' AND wait_event_type='Lock'")).rows.length; tries++) { assert.ok(tries < 500, "the deletion has to wait for somebody who is joining"); await new Promise((done) => setTimeout(done, 10)); }
      await client.query("COMMIT"); assert.deepEqual(await running, { touched: 0, done: true });
    } finally { await client.query("ROLLBACK"); client.release(); }
    assert.deepEqual([(await rowsOf("trips", [id])).length, (await rowsOf("trip_members", [id], "trip_id")).map(({ user_id }) => user_id).sort()], [1, [ana, c.user].sort()]);
  });

  it("a trip with its conversation is refused by the rule of that table, until the conversation has gone the same way", withHistoryDoor(async () => {
    const c = await leaving(), ana = await person("ana"), [lone, shared] = [await fullTrip(c.user), await fullTrip(c.user)]; await add("trip_members", { trip_id: shared, user_id: ana, role: "member" }, "trip_id");
    const threads = [await add("message_threads", { thread_type: "trip", trip_id: lone, created_by: c.user }), await add("message_threads", { thread_type: "trip", trip_id: shared, created_by: c.user })];
    await unchanged(() => refused(() => apply(c, "trips"), /^account_table_ruling_refused: "delete" of trips\.owner_id, code PT409, by (?:public\.)?trips_refuse_delete_with_thread$/));
    assert.deepEqual([await apply(c, "message_threads"), await apply(c, "trips")], [{ touched: 1, done: true }, { touched: 1, done: true }]);
    assert.deepEqual([await naming(lone), await naming(threads[0]!)], [{}, {}]); assert.deepEqual([(await rowsOf("trips", [shared])).length, (await rowsOf("message_threads", threads)).map(({ id }) => id)], [1, [threads[1]]]);
  }));

  // ── The order that keys ask for ─────────────────────────────────────────────
  interface Key { name: string; holder: string; column: string; held: string; to: string; on: string; late: boolean; nobody: string[] }
  /** Every key between two tables. `on` is what a DELETE does to the row that holds it, `late` that it is checked at the end
   * of the transaction, and `nobody` the columns of the holder that are never empty and never name a person. */
  const keysOf = async (): Promise<Key[]> => (await witness.query(`SELECT c.conname AS name,h.relname AS holder,t.relname AS held,c.confdeltype AS on,c.condeferred AS late,
      (SELECT string_agg(a.attname,',' ORDER BY k.at) FROM unnest(c.conkey) WITH ORDINALITY k(n,at) JOIN pg_attribute a ON a.attrelid=h.oid AND a.attnum=k.n) AS column,
      (SELECT string_agg(a.attname,',' ORDER BY k.at) FROM unnest(c.confkey) WITH ORDINALITY k(n,at) JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.n) AS to,
      ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=h.oid AND a.attnum>0 AND a.attnotnull AND (a.attname='id' OR EXISTS(SELECT 1 FROM pg_constraint o WHERE o.conrelid=h.oid AND o.contype='f' AND o.conkey=ARRAY[a.attnum] AND o.confrelid NOT IN ('public.profiles'::regclass,'auth.users'::regclass)))) AS nobody
    FROM pg_constraint c JOIN pg_class h ON h.oid=c.conrelid JOIN pg_class t ON t.oid=c.confrelid WHERE c.contype='f' AND h.relnamespace='public'::regnamespace AND t.relnamespace='public'::regnamespace ORDER BY 2,3,1`)).rows;
  /** Read by hand: keys that refuse, that no step answers, and why nothing is refused all the same. */
  const REVIEWED: Record<string, string> = {
    "trail_itinerary_contributions.carried_from,person": "An answer carried over from an earlier version of the same plan (4279). All versions of a plan go in one statement, and so do all answers of one person.",
    "intel_attributions.outcome_event_id": "What a report was worth. The deletion removes theirs before (erase_intel_for_actor), and `alone` leaves an event that somebody else's leads to.",
  };
  /** What a list leaves open about the keys that refuse its deletes. A row with one of these keys would stop the deletion halfway. */
  function unanswered(list: readonly TableProposal[], keys: readonly Key[], reviewed: Readonly<Record<string, string>> = REVIEWED): string[] {
    const problems: string[] = [];
    for (const one of list) {
      const deletes = one.steps.filter(({ act }) => act === "delete"); if (deletes.length === 0) continue;
      // The tables whose rows go along, each with the number of cascades until then. A key is checked one round after its row went,
      // so a cascade that takes the holder away is only in time when it is not a longer way.
      const along = new Map([[one.table, 0]]); for (const [table, round] of along) for (const key of keys) if (key.on === "c" && key.held === table && !along.has(key.holder)) along.set(key.holder, round + 1);
      for (const key of keys) {
        const goes = along.get(key.holder), checked = along.get(key.held), name = `${key.holder}.${key.column}`, holder = list.find(({ table }) => table === key.holder);
        if (!["a", "r"].includes(key.on) || checked === undefined || name in reviewed || (goes !== undefined && key.holder !== key.held && (key.late || goes <= checked))) continue;
        // `alone` that counts every row of the holder: what is held is not deleted at all.
        if (checked === 0 && deletes.every(({ alone = [] }) => alone.some((other) => other.table === key.holder && other.key === key.column && (other.of ?? "id") === key.to && [...key.nobody, key.column].includes(other.by)))) continue;
        const letsGo = (holder?.steps ?? []).some(({ act, column, inside, empty = [] }) => act === "delete" || [...(act === "clear" && !inside ? [column] : []), ...empty].some((each) => key.column.split(",").includes(each)));
        const before = one.after?.includes(key.holder) || holder?.steps.some(({ through }) => through?.table === one.table) || deletes.some(({ alone = [] }) => alone.some(({ table }) => table === key.holder));
        const why = !letsGo ? `and no step lets go of it` : holder!.group !== one.group ? `and ${key.holder} belongs to another question` : !before ? `and nothing says that ${key.holder} goes first` : null;
        if (why) problems.push(`${one.table}: ${name} refuses, ${why}`);
      }
    }
    return problems;
  }

  it("every key that refuses a proposed delete has an answer: what holds the row goes first, in the same question", async () => {
    const keys = await keysOf(); assert.ok(keys.some(({ on }) => on === "a") && keys.some(({ on }) => on === "r") && keys.some(({ late }) => late), "the schema has all three kinds");
    for (const [name, why] of Object.entries(REVIEWED)) assert.ok(why.length > 40 && keys.some((key) => ["a", "r"].includes(key.on) && `${key.holder}.${key.column}` === name), `${name} is no key that refuses any more`);
    assert.deepEqual(unanswered(TABLE_PROPOSALS, keys), []);
  });

  it("finds a key that refuses in the schema itself, and the database refuses exactly then", async () => {
    await owner.query(`CREATE TABLE public.synthetic_pages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid); CREATE TABLE public.synthetic_parts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),page_id uuid REFERENCES public.synthetic_pages(id) ON DELETE CASCADE);
      CREATE TABLE public.synthetic_notes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,page_id uuid CONSTRAINT synthetic_page_key REFERENCES public.synthetic_pages(id),part_id uuid CONSTRAINT synthetic_part_key REFERENCES public.synthetic_parts(id) ON DELETE RESTRICT)`);
    try {
      const pages = proposal("synthetic_pages", { act: "delete", column: "user_id" }), notes = proposal("synthetic_notes", { act: "delete", column: "user_id" }), held = { table: "synthetic_notes", key: "page_id" };
      const says = async (...list: TableProposal[]) => unanswered(list, await keysOf(), {}), open = (why: string) => [`synthetic_pages: synthetic_notes.page_id refuses, ${why}`, `synthetic_pages: synthetic_notes.part_id refuses, ${why}`];
      assert.deepEqual(await says(pages, notes), open("and nothing says that synthetic_notes goes first"), "the second key holds a part, which goes along with its page");
      assert.deepEqual(await says(pages), open("and no step lets go of it")); assert.deepEqual(await says(pages, proposal("synthetic_notes", { act: "clear", column: "user_id" })), open("and no step lets go of it"));
      assert.deepEqual(await says({ ...pages, after: ["synthetic_notes"] }, { ...notes, group: "another" }), open("and synthetic_notes belongs to another question"));
      // An order from each of the three places. Clearing the key lets go as well, of this one.
      assert.deepEqual(await says({ ...pages, after: ["synthetic_notes"] }, notes), []);
      assert.deepEqual(await says(pages, proposal("synthetic_notes", { act: "delete", column: "page_id", through: { table: "synthetic_pages", key: "id", by: "user_id" } })), []);
      assert.deepEqual(await says(proposal("synthetic_pages", { act: "delete", column: "user_id", alone: [{ ...held, by: "user_id" }] }), notes), []);
      assert.deepEqual(await says({ ...pages, after: ["synthetic_notes"] }, proposal("synthetic_notes", { act: "clear", column: "page_id" })), open("and no step lets go of it").slice(1));
      // Any row at all keeps the page: nothing refuses. The person is not anybody, and an empty name is nobody.
      for (const by of ["id", "page_id"]) assert.deepEqual(await says(proposal("synthetic_pages", { act: "delete", column: "user_id", alone: [{ ...held, by }] })), open("and no step lets go of it").slice(1), `${by} is never the person, so any row counts`);
      assert.deepEqual(unanswered([pages], await keysOf(), { "synthetic_notes.page_id": "read", "synthetic_notes.part_id": "read" }), []);

      const c = await leaving(), page = await add("synthetic_pages", { user_id: c.user }), part = await add("synthetic_parts", { page_id: page }), go = (table: string, list: TableProposal[]) => apply(c, table, { digest: digestOf(table, list) });
      const list = [pages, notes]; await owner.query(rulingList(list)); const note = await add("synthetic_notes", { user_id: c.user, page_id: page }), second = await add("synthetic_notes", { user_id: c.user, part_id: part });
      await refused(() => go("synthetic_pages", list), /^account_table_ruling_refused: "delete" of synthetic_pages\.user_id, code 23503, by synthetic_page_key$/);
      await owner.query("DELETE FROM public.synthetic_notes WHERE id=$1", [note]); await refused(() => go("synthetic_pages", list), /code 23503, by synthetic_part_key$/); assert.equal((await rowsOf("synthetic_notes", [second])).length, 1);
      // A page that anybody's row holds is left alone, and nothing refuses. The holder can be named by its key column too.
      const kept = proposal("synthetic_pages", { act: "delete", column: "user_id", alone: [{ ...held, by: "page_id" }] }), own = await add("synthetic_notes", { user_id: c.user, page_id: page }), empty = await add("synthetic_pages", { user_id: c.user });
      await owner.query(rulingList([kept])); assert.deepEqual([await go("synthetic_pages", [kept]), (await rowsOf("synthetic_pages", [page, empty])).map(({ id }) => id)], [{ touched: 1, done: true }, [page]]);
      await owner.query("DELETE FROM public.synthetic_notes WHERE id=$1", [own]); await owner.query(rulingList(list));
      assert.deepEqual([await go("synthetic_notes", list), await go("synthetic_pages", list)], [{ touched: 1, done: true }, { touched: 1, done: true }]);

      // The same DELETE takes the holder away. That is only in time when the way there is not longer than the key's own.
      for (const [way, inTime] of [["ALTER TABLE public.synthetic_notes ADD whole uuid REFERENCES public.synthetic_pages(id) ON DELETE CASCADE,DROP COLUMN page_id", true],
        ["ALTER TABLE public.synthetic_notes DROP COLUMN part_id,DROP COLUMN whole,ADD far uuid REFERENCES public.synthetic_parts(id) ON DELETE CASCADE,ADD page_id uuid CONSTRAINT synthetic_page_key REFERENCES public.synthetic_pages(id)", false]] as const) {
        await owner.query(`DELETE FROM public.synthetic_pages; ${way}`); const own = await add("synthetic_pages", { user_id: c.user }), its = await add("synthetic_parts", { page_id: own });
        await add("synthetic_notes", inTime ? { whole: own, part_id: its } : { far: its, page_id: own });
        assert.deepEqual(await says(pages), inTime ? [] : open("and no step lets go of it").slice(0, 1));
        if (inTime) assert.deepEqual([await go("synthetic_pages", list), (await witness.query("SELECT count(*)::int AS n FROM public.synthetic_notes")).rows[0].n], [{ touched: 1, done: true }, 0]);
        else await refused(() => go("synthetic_pages", list), /code 23503, by synthetic_page_key$/);
      }
    } finally { await owner.query("DROP TABLE public.synthetic_notes,public.synthetic_parts,public.synthetic_pages"); await owner.query(rulingList(SAMPLE)); }
  });

  // ── The real list ───────────────────────────────────────────────────────────
  /** What the rules of a table ask for and nobody can guess: the shape of a document, and what has to go with a value. */
  const SHAPES: Record<string, (id: string) => unknown> = { "event_trips_group_reviews.scenario": (id) => ({ participants: [id] }), "rab_inventory_batches.candidates": (id) => [{ page: id }] };
  const country = () => Array.from({ length: 2 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
  const BESIDE: Record<string, () => Json> = { recommendations: () => ({ served_count: 2, item_kinds: ["", ""] }), entry_requirements: () => ({ passport_country: country(), destination_country: country() }), price_baselines: () => ({ city: randomUUID() }) };
  const read = async (text: string, ...values: unknown[]) => (await witness.query(text, values)).rows as Json[];
  const there = async (table: string, column: string, value: string): Promise<Json | undefined> => (await read(`SELECT to_jsonb(t) AS row FROM public.${table} t WHERE t.${column}::text=$1 LIMIT 1`, value))[0]?.row;
  /** Made-up rows of this person that a step is for: one for each state it names, and with somebody else in a list. `id` is what
   * stands there: the person, or the key of something of theirs. What they have already is used again. */
  async function rowsFor(table: string, { act, column, prefix = "", inside, through, only }: RulingStep, user: string): Promise<Array<{ id: string; row: Json }>> {
    const { schema, make } = await maker(), of = (name: string) => schema.get(`public.${name}`)!, type = of(table).columns.get(column)!.type, rows: Array<{ id: string; row: Json }> = [];
    const alone = [of(table).primary, ...of(table).unique].some((key) => key.join() === column), again = async (value: unknown, error: unknown) => { const row = await there(table, column, String(value)); if (!row || only) throw error; return row; };
    for (const state of only?.in ?? [null]) {
      let id = user;
      if (through) {
        const found = (await there(through.table, through.by, user))?.[through.key], { columns, keys } = of(through.table);
        // Where the key may be empty, what it points at is made first.
        const points = columns.get(through.key)!.notNull ? undefined : keys.find((key) => key.columns.join() === through.key);
        const to = points && (await make(points.table, points.table === `public.${table}` && only ? { [only.column]: state } : {})).row[points.refers[0]!];
        id = found && !points ? found : (await make(`public.${through.table}`, { [through.by]: user, ...(to && { [through.key]: to }) })).row[through.key];
      }
      const said = SHAPES[`${table}.${column}`]?.(id) ?? (type.startsWith("json") ? { synthetic: id } : `SYNTHETIC ${id}`);
      const value = inside ? said : type.endsWith("[]") ? [...(act === "delete" ? [] : [prefix + randomUUID()]), prefix + id] : prefix + id;
      rows.push({ id, row: (alone ? await there(table, column, String(value)) : undefined) ?? await make(`public.${table}`, { ...BESIDE[table]?.(), ...(only && { [only.column]: state }), [column]: value }).then(({ row }) => row, (error) => again(value, error)) });
    }
    return rows;
  }
  /** Does every step of a list by itself, and says what did not work. The rules of a table are only met by a row, not by reading
   * the list. */
  async function tried(list: readonly TableProposal[]): Promise<string[]> {
    const { schema } = await maker(), problems: string[] = [];
    async function one(table: string, step: RulingStep): Promise<string | null> {
      const { act, column } = step, c = await leaving("tried"), rows = await rowsFor(table, step, c.user), { touched, done } = await apply(c, table, { digest: stepsDigest({ table, steps: [step] }) });
      // Found again by what the step does not change. Where the whole key is this column, only its value can be asked about.
      const key = schema.get(`public.${table}`)!.primary.filter((each) => each !== column), says = `strpos(lower(t.${column}::text),lower($1))>0`; let left = 0, named = 0;
      const where = key.length > 0 ? key.map((each, at) => `to_jsonb(t.${each})=$${at + 2}::jsonb`).join(" AND ") : says;
      for (const { id, row } of rows) for (const after of await read(`SELECT ${says} AS named FROM public.${table} t WHERE ${where}`, id, ...key.map((each) => JSON.stringify(row[each])))) { left++; if (after.named) named++; }
      const stay = act === "delete" || key.length === 0 ? 0 : rows.length;
      return done && touched === rows.length && left === stay && named === 0 ? null : JSON.stringify({ done, touched, rows: rows.length, left, named });
    }
    for (let round = 0; list.some(({ steps }) => steps.length > round); round++) {
      const work = list.filter(({ steps }) => steps.length > round).map(({ table, steps }) => proposal(table, steps[round]!)); await owner.query(rulingList(work));
      // Another table's rows are nobody's business here, except where a table is read through itself. Four at a time.
      await Promise.all(Array.from({ length: 4 }, async () => { for (let each = work.shift(); each; each = work.shift()) { const { table, steps: [step] } = each, wrong = await one(table, step!).catch((error) => error.message); if (wrong) problems.push(`${table}.${step!.column}: ${wrong}`); } }));
    }
    return problems.sort();
  }

  it("does every step to a made-up row of its table, and finds a rule that only a row can meet", async () => {
    try {
      assert.deepEqual(await tried(SAMPLE), []);
      // The question before the claim cannot see this one: a moment needs a day, a place or a trip that it belongs to.
      assert.deepEqual(await tried([proposal("shared_moments", { act: "clear", column: "trip_id", through: TRIPS_OF_THEIRS })]), ['shared_moments.trip_id: account_table_ruling_refused: "clear" of shared_moments.trip_id, code 23514, by shared_moments_check']);
    } finally { await owner.query(rulingList(SAMPLE)); }
  });

  // The last two, because they leave rows without a person in the columns that the real list opens.
  it("does every step that is proposed today", async () => { await owner.query(renderTableRulings()); await owner.query(DOORS); assert.deepEqual(await tried(TABLE_PROPOSALS), []); }, 240_000);

  it("one person with a row for every step at once: in the order of the service nothing refuses, and the identity can go", async () => {
    // Everything that the yes to all questions needs, on a database where the test before this one may not have run.
    await owner.query(renderTableRulings()); for (const file of [sql("migrations/4419_booking_records_without_person"), DOORS, sql("migrations/4418_event_manager_erasure")]) await owner.query(file);
    const { schema, make } = await maker(), listed = TABLE_PROPOSALS.filter(({ steps }) => steps.length > 0), user = await person("everything"), rows = new Map<string, Json[]>(listed.map(({ table }) => [table, []]));
    // A second row of theirs can be one too many for a unique key. The first one is there then.
    for (const { table, steps } of listed) for (const step of steps) rows.get(table)!.push(...(await rowsFor(table, step, user).catch(() => [])).map(({ row }) => row));
    assert.deepEqual([...rows].filter(([, made]) => made.length === 0).map(([table]) => table), [], "a row in every table");
    // And what hangs on them, by every key between two of these tables, theirs as well where the table has a column for it.
    let hanging = 0;
    for (const { table } of listed) for (const { table: holder, steps } of listed) for (const key of schema.get(`public.${holder}`)!.keys) {
      if (key.table !== `public.${table}` || key.columns.length !== 1) continue;
      const own = steps.find(({ column, through, inside, prefix }) => !through && !inside && !prefix && column !== key.columns[0] && !schema.get(`public.${holder}`)!.columns.get(column)!.type.endsWith("[]"))?.column, [first] = rows.get(table)!;
      await make(`public.${holder}`, { ...BESIDE[holder]?.(), ...(own && { [own]: user }), [key.columns[0]!]: first![key.refers[0]!] }).then(() => { hanging++; }, () => {});
    }
    assert.ok(hanging > 100, `only ${hanging} rows hang on another one`);

    const c = await claim(user, await request(user)), { work } = approvedWork({ proposals: TABLE_PROPOSALS, approvals: PROPOSAL_GROUPS.map(({ id }) => ({ group: id, digest: groupDigest(id, TABLE_PROPOSALS), on: "2026-12-24" })) }), refusals: string[] = [];
    assert.equal(work.length, listed.length);
    for (const { table } of [...work.filter(({ first }) => first), ...work]) await apply(c, table, { digest: digestOf(table, TABLE_PROPOSALS) }).then(({ done }) => { if (!done) refusals.push(`${table}: not done`); }, (error) => { refusals.push(error.message); });
    assert.deepEqual(refusals, []); await owner.query("DELETE FROM auth.users WHERE id=$1", [user]);
    // Where a step names states, a row in another one is left for whoever takes it.
    const waits = new Set(listed.filter(({ steps }) => steps.some(({ only }) => only)).map(({ table }) => table)); assert.deepEqual(Object.keys(await naming(user)).filter((table) => !waits.has(table)), []);
  }, 240_000);
});
