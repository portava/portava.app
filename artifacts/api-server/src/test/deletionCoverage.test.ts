/**
 * check:deletion-coverage — proves the guard actually bites.
 *
 * The property that matters is not "the manifest parses". It is that a NEW
 * user-keyed table cannot be added without someone stating what happens to it on
 * account deletion — and that the pre-existing backlog is never a hiding place
 * for one.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { BASELINE_PATH } from "../scripts/parseBaselineSchema.js";
import {
  userKeyedTablesFromBaseline,
  computeProblems,
  openDecisionProblems, generalProblems, leftoverProblems, personColumnsOf, personIdProblems,
} from "../scripts/checkDeletionCoverage.js"; import { GENERAL_NAMES, LEFTOVER_IDS, RULINGS } from "../lib/deletion/leftoverIds.js"; import { replayTables, unkeyedPersonColumns } from "../lib/deletion/personColumns.js";
import {
  ERASED_BY_CASCADE,
  ANONYMISED_FK_NULLED,
  DELETION_FLOW_TABLES,
  RETAINED_WITH_REASON,
  AWAITING_OWNER_DECISION,
  UNCLASSIFIED_BACKLOG,
  DENOMINATOR_CORRECTION_BACKLOG,
  POST_BASELINE_TABLES,
} from "../lib/deletionDispositions.js";

const BASELINE = readFileSync(BASELINE_PATH, "utf8");

describe("deletion coverage — the manifest matches the baseline", () => {
  it("parses a non-empty set of user-keyed tables", () => {
    const t = userKeyedTablesFromBaseline(BASELINE);
    assert.ok(t.size > 200, `expected the baseline to carry many user-keyed tables, got ${t.size}`);
  });

  it("is currently clean — every baseline table is classified exactly once", () => {
    const problems = computeProblems(userKeyedTablesFromBaseline(BASELINE));
    assert.deepEqual(problems, [], `manifest is out of sync:\n${problems.map((p) => `${p.kind}: ${p.table}`).join("\n")}`);
  });

  it("no table appears in two buckets", () => {
    const seen = new Map<string, string>();
    const add = (name: string, bucket: string) => {
      assert.ok(!seen.has(name), `${name} is in both ${seen.get(name)} and ${bucket}`);
      seen.set(name, bucket);
    };
    for (const t of ERASED_BY_CASCADE) add(t, "ERASED_BY_CASCADE");
    for (const t of ANONYMISED_FK_NULLED) add(t, "ANONYMISED_FK_NULLED");
    for (const t of DELETION_FLOW_TABLES) add(t, "DELETION_FLOW_TABLES");
    for (const r of RETAINED_WITH_REASON) add(r.table, "RETAINED_WITH_REASON");
    for (const r of AWAITING_OWNER_DECISION) add(r.table, "AWAITING_OWNER_DECISION");
    for (const t of UNCLASSIFIED_BACKLOG) add(t, "UNCLASSIFIED_BACKLOG");
    for (const t of DENOMINATOR_CORRECTION_BACKLOG) add(t, "DENOMINATOR_CORRECTION_BACKLOG");
  });
});

describe("deletion coverage — the guard bites", () => {
  it("FAILS when a new user-keyed table is added and left unclassified", () => {
    const withNew = new Map(userKeyedTablesFromBaseline(BASELINE));
    // A name that is deliberately in NO bucket. (intel_observations was used
    // here until IG-02 classified it — which is the guard working, not failing.)
    withNew.set("future_unclassified_table", ["actor_id"]);
    const problems = computeProblems(withNew);
    const hit = problems.find((p) => p.table === "future_unclassified_table");
    assert.ok(hit, "a new user-keyed table passed unclassified — the guard does not bite");
    assert.equal(hit!.kind, "UNCLASSIFIED NEW TABLE");
    assert.match(hit!.detail, /Do NOT add it to UNCLASSIFIED_BACKLOG/,
      "the failure must steer a new table away from the pre-existing-debt list");
  });

  it("FLAGS a stale entry when a listed table leaves the baseline", () => {
    const shrunk = new Map(userKeyedTablesFromBaseline(BASELINE));
    // Must be an entry that IS in the baseline — post-baseline tables are
    // deliberately exempt from the stale check until recapture.
    const victim = ERASED_BY_CASCADE.find((t) => !POST_BASELINE_TABLES.includes(t))!;
    assert.ok(victim, "expected at least one baseline-resident erased table");
    shrunk.delete(victim);
    const problems = computeProblems(shrunk);
    assert.ok(problems.some((p) => p.table === victim && p.kind === "STALE ENTRY"),
      "a manifest entry for a table that no longer exists went unreported");
  });

  it("the backlog is a dated record of debt, not a decision", () => {
    // If this ever reaches zero the program is done with D6; until then the
    // number is the honest measure of how much survives account deletion.
    assert.ok(UNCLASSIFIED_BACKLOG.length > 0);
    // Updated deliberately, TWICE now, and the pattern is the same both times:
    // a decided retention here is a table that carries no person at all.
    //   * IG unit I1, migration 2273: the append-only projection history, which
    //     has no actor column — retained because nothing in it is a person's
    //     row, not because a person's row was ruled kept;
    //   * migration 2920's creator_rule_versions: the creator rule catalogue,
    //     seeded before any account exists, with no beneficiary and no actor;
    //   * migration 3931's payment_webhook_events (lane B, 2026-10-05): the
    //     provider webhook dedup log — event id, type, endpoint, timestamps,
    //     outcome; no party, no profile, no payload, no amount.
    // The ledger tables that cite those rules are NOT here — their fate is the
    // open C-11 decision, asserted separately below. Any further entry must come
    // with the same kind of written reason.
    //   * the four 3931 payment money tables (2026-10-06, lead ruling matching
    //     lane P's #592): OD-PAY-8 / C-11 answer B decided pseudonymised
    //     retention; the period is the owner's default pending legal confirmation.
    // Updated deliberately again, and this one is different in kind: a
    // person's row, kept by an OWNER DECISION. layover_events (census-layover
    // L163, lead ruling 2026-10-07) is retained under OD-MAP-4 only as a
    // pseudonymised record (no user, no session, a per-deletion pseudonym) and
    // only until retain_until, at most 12 months — migration 3621's CHECK and
    // lib/layoverAuditRetentionScheduler.ts are what keep that true.
    //   * migration 3705's moderation_report_captures was here for one wave
    //     (7 -> 8) and moved to AWAITING_OWNER_DECISION on 2026-10-08 (V-L6d F4):
    //     its erasure fate is its report's, which is the open D-38b / D-39, so a
    //     decided bucket overstated it. Back to 7 on that branch; with layover_events
    //     (above, from main) the merged count is 8, re-derived from the merged list.
    //   * migration 3874's airport_curated_facts (Layover 165 lane B2-CURATE, 2026-10-18; 8 -> 9): a
    //     curated AIRPORT fact whose only person-shaped columns are the staff curators who proposed,
    //     validated and published it — the audit trail the owner's "a human curator validates" asks for.
    //     PROPOSED by the lane; the lead confirms it or moves it (see the entry's reason).
    //   * two more from the Layover 165 continuation (ee52da82, 9 -> 11), each with the entry's written
    //     reason and each checked against its migration, not just its prose:
    //       - migration 3908's layover_route_dispatches (census-layover L259, route fanout): one row per
    //         SHARED external event (event_id -> layover_external_events ON DELETE CASCADE) holding a scan
    //         cursor, a completion marker and a timestamp. Its one person-adjacent column, after_session_id,
    //         is ON DELETE SET NULL, so once the owner's session goes the row names no one — the same "no
    //         person at all" pattern as the projection history and the webhook log above;
    //       - migration 3890's layover_service_write_audit (census-layover L205): a person's row kept for at
    //         most 30 days (CHECK retain_until <= created_at + 30 days; layoverServiceAudit.ts expires it),
    //         whose actor and session ids a profiles trigger scrubs atomically with the account tombstone.
    //     Both PROPOSED by the lane that wrote them (docs/ops/layover-165-remediation-progress.md L205, L259);
    //     the lead confirms each or moves it, like airport_curated_facts.
    assert.equal(RETAINED_WITH_REASON.length, 12, // 4422 ban_return_signs: decided by the owner on 2026-12-25
      "once retentions are decided, update this expectation deliberately");
    assert.deepEqual(
      RETAINED_WITH_REASON.map((r) => r.table).sort(),
      ["airport_curated_facts", "ban_return_signs", "creator_rule_versions", "intel_state_snapshot_versions", "layover_events", "layover_route_dispatches",
       "layover_service_write_audit", "payment_webhook_events",
       "rent_buddy_booking_payments", "rent_buddy_monthly_payouts", "rent_buddy_payment_recipients", "rent_buddy_payment_refunds"],
    );
    // Asserted for EVERY entry, not just the first: indexing by [0] let a second
    // entry arrive with no reason at all and still pass.
    for (const r of RETAINED_WITH_REASON) {
      assert.ok(r.reason.length > 40, `${r.table}: a retention needs a reason a user could be shown`);
    }
    const byTable = new Map(RETAINED_WITH_REASON.map((r) => [r.table, r.reason]));
    assert.match(byTable.get("intel_state_snapshot_versions")!, /no actor column/);
    assert.match(byTable.get("creator_rule_versions")!, /No beneficiary, no actor and no personal data/);
    assert.match(byTable.get("layover_events")!, /OD-MAP-4/);
    assert.match(byTable.get("layover_events")!, /pseudonymised/);
    assert.match(byTable.get("layover_events")!, /at most 12 months/);
    assert.match(byTable.get("payment_webhook_events")!, /No person, no account and no amount/);
    assert.match(byTable.get("layover_route_dispatches")!, /ON DELETE SET NULL/);
    assert.match(byTable.get("layover_route_dispatches")!, /No owner, location or recommendation payload is retained/);
    assert.match(byTable.get("layover_service_write_audit")!, /created_at plus 30 days/);
    assert.match(byTable.get("layover_service_write_audit")!, /removes actor\/session identifiers on account tombstoning/);
  });
});

describe("an open owner decision is recorded, not resolved (C-11)", () => {
  it("the four creator / Rent-a-Buddy ledger tables await C-11 and nothing else claims them", () => {
    // The point of the bucket: these five tables were in NO bucket at all, and
    // the two buckets that could have held the four ledgers would each have
    // ANSWERED C-11 — ERASED_BY_CASCADE is answer A (3511), RETAINED_WITH_REASON
    // is answer B (3512). If a later change moves one of them, it has to come
    // here and say which answer the owner gave.
    // 2026-10-08 (V-L6d F4, lane L): moderation_report_captures (3705) joined,
    // awaiting D-38b / D-39 rather than C-11 — asserted separately below.
    assert.deepEqual(
      AWAITING_OWNER_DECISION.map((r) => r.table).sort(),
      [
        "creator_attributions",
        "creator_earning_entries",
        "creator_ledger_audit_events",
        "moderation_report_captures",
        "rent_buddy_earnings_entries",
      ],
    );
    const erased = new Set(ERASED_BY_CASCADE);
    const retained = new Set(RETAINED_WITH_REASON.map((r) => r.table));
    for (const r of AWAITING_OWNER_DECISION) {
      assert.ok(!erased.has(r.table), `${r.table} is in ERASED_BY_CASCADE, which answers C-11 with "delete"`);
      assert.ok(!retained.has(r.table), `${r.table} is in RETAINED_WITH_REASON, which answers C-11 with "retain"`);
    }
  });

  it("every entry names the decision, where it is written, and what holds it open", () => {
    for (const r of AWAITING_OWNER_DECISION.filter((x) => CREATOR_LEDGER_TABLES.includes(x.table))) {
      assert.match(r.decision, /C-11/, `${r.decision ? r.table : r.table}: the decision must carry its identifier`);
      assert.match(r.decision, /22\(a\)/, `${r.table}: the decision must say where it is written down`);
      assert.match(r.decision, /3511/, `${r.table}: the decision must name the held answer A`);
      assert.match(r.decision, /3512/, `${r.table}: the decision must name the held answer B`);
      // A bucket whose rows are governed only by whatever the cascades already
      // do has recorded nothing: the default IS an answer.
      assert.match(r.heldOpenBy, /3510/, `${r.table}: name the migration that refuses the DELETE meanwhile`);
      assert.match(r.heldOpenBy, /CL451/, `${r.table}: name the SQLSTATE the refusal raises`);
    }
    // The one non-ledger entry: the report captures (3705) await D-38b / D-39, and
    // what holds them open is the FALSE flag (no row exists), not a DELETE refusal.
    const others = AWAITING_OWNER_DECISION.filter((x) => !CREATOR_LEDGER_TABLES.includes(x.table));
    assert.deepEqual(others.map((x) => x.table), ["moderation_report_captures"],
      "every other entry is a creator-ledger table: the 3931 payment tables are RETAINED_WITH_REASON (OD-PAY-8), asserted below");
    assert.match(others[0].decision, /D-38b/);
    assert.match(others[0].decision, /D-39/);
    assert.match(others[0].heldOpenBy, /3705/);
    assert.match(others[0].heldOpenBy, /moderation_report_capture_enabled FALSE/);
  });

  it("REJECTS an entry that names no decision, and one that nothing holds open", () => {
    const vague = openDecisionProblems([
      { table: "fx_ledger", decision: "someone should decide", heldOpenBy: "migration 9999 refuses every DELETE with SQLSTATE XX999, by every path" },
    ]);
    assert.deepEqual(vague.map((p) => p.kind), ["UNNAMED DECISION"]);

    const unheld = openDecisionProblems([
      { table: "fx_ledger", decision: "C-11 / W10D-B0 (question 22(a); census §107): delete the earning records on erasure, or retain them pseudonymised?", heldOpenBy: "" },
    ]);
    assert.deepEqual(unheld.map((p) => p.kind), ["NOTHING HOLDS IT OPEN"]);

    // And the well-formed live manifest produces neither.
    assert.deepEqual(openDecisionProblems(AWAITING_OWNER_DECISION), []);
  });

  it("FLAGS a stale entry in the new bucket as it does in every other", () => {
    // AWAITING_OWNER_DECISION must not be the one bucket the staleness check
    // skips — that is how an entry outlives the table it describes.
    const tables = new Map(userKeyedTablesFromBaseline(BASELINE));
    const victim = AWAITING_OWNER_DECISION[0].table;
    assert.ok(POST_BASELINE_TABLES.includes(victim),
      `${victim} is post-baseline, so the stale check only reaches it through POST_BASELINE_TABLES`);
    // Drop it from BOTH the denominator and the post-baseline exemption, which is
    // the state a deleted table would really leave behind — it is in the
    // denominator ONLY because POST_BASELINE_TABLES carries it there.
    tables.delete(victim);
    const problems = computeProblems(tables, POST_BASELINE_TABLES.filter((t) => t !== victim));
    assert.ok(problems.some((p) => p.table === victim && p.kind === "STALE ENTRY"),
      `a stale AWAITING_OWNER_DECISION entry for ${victim} went unreported`);
  });
});

/** The four tables whose C-11 answers are held at reconciliation-staging/3511 and 3512 and whose DELETE 3510 refuses. */
const CREATOR_LEDGER_TABLES: readonly string[] = ["rent_buddy_earnings_entries", "creator_attributions", "creator_earning_entries", "creator_ledger_audit_events"];

// ── The 3931 payment money tables: retained under OD-PAY-8 / C-11 answer B (lead ruling 2026-10-06, matching #592) ──
describe("the four 3931 payment tables are RETAINED_WITH_REASON with the decided basis and the unconfirmed period", () => {
  const PAYMENT_MONEY_TABLES = ["rent_buddy_booking_payments", "rent_buddy_monthly_payouts", "rent_buddy_payment_recipients", "rent_buddy_payment_refunds"];
  it("each is retained, none awaits a decision, none is erased", () => {
    const retained = new Map(RETAINED_WITH_REASON.map((r) => [r.table, r.reason]));
    const awaiting = new Set(AWAITING_OWNER_DECISION.map((r) => r.table));
    const erased = new Set(ERASED_BY_CASCADE);
    for (const t of PAYMENT_MONEY_TABLES) {
      assert.ok(retained.has(t), `${t} retained`);
      assert.ok(!awaiting.has(t), `${t} no longer awaits C-11`);
      assert.ok(!erased.has(t), `${t} is not erased`);
    }
  });
  it("each reason states the ruling, the lawful basis, the pseudonym, the DEFAULT period as unconfirmed, no purge, and the unwired deletion step", () => {
    const retained = new Map(RETAINED_WITH_REASON.map((r) => [r.table, r.reason]));
    for (const t of PAYMENT_MONEY_TABLES) {
      const r = retained.get(t)!;
      assert.match(r, /OD-PAY-8/, `${t}: the owner ruling`);
      assert.match(r, /C-11 answer B/, `${t}: the answer`);
      assert.match(r, /17\(3\)\(b\)/, `${t}: legal obligation`);
      assert.match(r, /17\(3\)\(e\)/, `${t}: legal claims`);
      assert.match(r, /payment party id/, `${t}: named by pseudonym, never profile`);
      assert.match(r, /seven years after fiscal year-end/, `${t}: the owner's default period`);
      assert.match(r, /jurisdiction-specific/, `${t}: overridden by jurisdiction`);
      assert.match(r, /PENDING LEGAL CONFIRMATION/, `${t}: not approved`);
      assert.doesNotMatch(r, /legally confirmed|approved period/i, `${t}: never claims legal approval`);
      assert.match(r, /No purge/, `${t}: nothing erases early`);
      assert.match(r, /NOT DELETE/, `${t}: the grant that refuses DELETE`);
      assert.match(r, /does not call removePaymentIdentity/, `${t}: account deletion does not yet pseudonymise`);
    }
  });
});

// ── Media derivatives (3980-3995): fifteen tables registered with their fate, one deliberately not ──
describe("the fifteen 3980-3995 Media derivative tables are registered once, as erased, and counted", () => {
  // Registration only: this proves each table is in the denominator and carries
  // exactly one stated fate. It does not prove the erasure runs. The cascade
  // evidence is each table's ON DELETE CASCADE FK to media_assets (or to
  // media_derivative_jobs); the two receipt ledgers have no FK and are erased
  // by accountMediaDeletion.ts, which keeps the request pending while a receipt
  // is unsettled.
  const MEDIA_DERIVATIVE_TABLES = [
    "media_derivative_jobs", "media_derivative_job_events",
    "media_image_understanding_consents", "media_image_understanding_artifacts",
    "media_visual_index_consents", "media_visual_embeddings",
    "media_caption_manifests", "media_caption_asr_epochs", "media_caption_asr_consents",
    "media_dubbing_epochs", "media_dubbing_consents",
    "media_caption_translation_consents", "media_caption_translation_epochs",
    "media_dubbing_artifacts", "media_caption_translation_artifacts",
  ];
  const count = (list: readonly string[], t: string) => list.filter((x) => x === t).length;

  it("each is in ERASED_BY_CASCADE exactly once and in no competing bucket", () => {
    assert.equal(new Set(MEDIA_DERIVATIVE_TABLES).size, 15);
    for (const t of MEDIA_DERIVATIVE_TABLES) {
      assert.equal(count(ERASED_BY_CASCADE, t), 1, `${t}: exactly one ERASED_BY_CASCADE entry`);
      assert.equal(count(ANONYMISED_FK_NULLED, t), 0, `${t}: not ANONYMISED_FK_NULLED`);
      assert.equal(count(DELETION_FLOW_TABLES, t), 0, `${t}: not DELETION_FLOW_TABLES`);
      assert.equal(count(RETAINED_WITH_REASON.map((r) => r.table), t), 0, `${t}: not RETAINED_WITH_REASON`);
      assert.equal(count(AWAITING_OWNER_DECISION.map((r) => r.table), t), 0, `${t}: not AWAITING_OWNER_DECISION`);
      assert.equal(count(UNCLASSIFIED_BACKLOG, t), 0, `${t}: never parked in UNCLASSIFIED_BACKLOG`);
      assert.equal(count(DENOMINATOR_CORRECTION_BACKLOG, t), 0, `${t}: never parked in DENOMINATOR_CORRECTION_BACKLOG`);
    }
  });

  it("each is in POST_BASELINE_TABLES exactly once, which is what puts it in the denominator", () => {
    const universe = userKeyedTablesFromBaseline(BASELINE);
    for (const t of MEDIA_DERIVATIVE_TABLES) {
      assert.equal(count(POST_BASELINE_TABLES, t), 1, `${t}: exactly one POST_BASELINE_TABLES entry`);
      assert.ok(universe.has(t), `${t}: missing from the deletion-coverage denominator`);
    }
  });

  it("FLAGS a stale entry if one of them leaves the schema but keeps its erased registration", () => {
    // Same shape as the AWAITING_OWNER_DECISION stale check above: drop the table
    // from the denominator AND from the post-baseline exemption, which is what a
    // deleted table would leave behind.
    const victim = "media_visual_embeddings";
    const tables = new Map(userKeyedTablesFromBaseline(BASELINE));
    tables.delete(victim);
    const problems = computeProblems(tables, POST_BASELINE_TABLES.filter((t) => t !== victim));
    assert.ok(problems.some((p) => p.table === victim && p.kind === "STALE ENTRY"),
      `a stale ERASED_BY_CASCADE entry for ${victim} went unreported`);
  });

  it("the visual-index tombstone and the two singleton configs are NOT registered as erased", () => {
    // media_visual_index_tombstones (3982) survives completed erasure; its fate
    // is undecided. Absence here is not a retention decision either.
    for (const t of ["media_visual_index_tombstones", "media_caption_asr_config", "media_caption_translation_config"]) {
      assert.equal(count(ERASED_BY_CASCADE, t), 0, `${t} must not be claimed as erased`);
      assert.equal(count(RETAINED_WITH_REASON.map((r) => r.table), t), 0, `${t} has no decided retention`);
    }
  });
});

describe("deletion coverage — ids without a key, in the migrations as well", () => {
  const columnsAfter = (...migrations: string[]) => unkeyedPersonColumns(replayTables(migrations)).map(({ table, column, type }) => `${table}.${column} ${type}`);

  it("tracks the circle owner on events even though the column does not name a person", () => {
    const links = GENERAL_NAMES.filter(r => r.table === "events" && r.columns.includes("circle_id"));
    assert.equal(links.length, 1);
    assert.equal(links[0]!.ruling, "remove name");
    assert.match(links[0]!.holds, /owner/);
  });

  it("is clean today, over every migration the dump lacks", () => {
    const { columns, problems } = personIdProblems(BASELINE_PATH); assert.deepEqual(problems, []);
    assert.ok(GENERAL_NAMES.length > 0 && GENERAL_NAMES.every(({ ruling, holds, columns: names }) => RULINGS.includes(ruling) && holds && names.length > 0));
    assert.ok(columns.some(({ table }) => table === "trail_party_funding") && columns.some(({ table }) => table === "friend_requests"), "from a migration, and from the dump");
  });

  it("FAILS for a new column until somebody rules on it, whichever way it was written", () => {
    const { columns, tables } = personColumnsOf(BASELINE_PATH);
    for (const migration of ["CREATE TABLE public.zz_new (id uuid PRIMARY KEY, traveler uuid NOT NULL);", "CREATE TABLE zz_new (id uuid);\nALTER TABLE zz_new ADD COLUMN IF NOT EXISTS note text, ADD COLUMN invited_by uuid;",
      "DO $mig$ BEGIN IF true THEN CREATE TABLE IF NOT EXISTS zz_new (id uuid, member_ids uuid[]); END IF; END $mig$;", "CREATE TABLE \"zz_new\" (id uuid, \"viewer_key\" text, CHECK (viewer_key <> ''));",
      "CREATE TABLE zz_new (id uuid, owner_id uuid CONSTRAINT zz REFERENCES public.profiles(id) ON DELETE CASCADE);\nALTER TABLE public.zz_new DROP CONSTRAINT zz;", "CREATE TABLE zz_old (id uuid, doer uuid);\nALTER TABLE zz_old RENAME COLUMN doer TO actor_id;\nALTER TABLE zz_old RENAME TO zz_new;"]) {
      const added = unkeyedPersonColumns(replayTables([migration])); assert.equal(added.length, 1, migration);
      const problems = leftoverProblems([...columns, ...added], LEFTOVER_IDS, tables);
      assert.deepEqual(problems.map(({ kind, table }) => [kind, table]), [["ID WITHOUT A RULING", `zz_new.${added[0]!.column}`]], migration);
    }
  });

  it("FAILS as a whole without the migrations, and for one more migration", () => {
    const own = new URL("../migrations/", import.meta.url).pathname, folder = mkdtempSync(join(tmpdir(), "person-ids-"));
    try {
      assert.ok(personIdProblems(BASELINE_PATH, folder).problems.some(({ kind }) => kind === "DENOMINATOR SHRANK"), "an empty folder is no clean result");
      for (const file of readdirSync(own)) symlinkSync(join(own, file), join(folder, file));
      assert.deepEqual(personIdProblems(BASELINE_PATH, folder).problems, []);
      writeFileSync(join(folder, "9999_next.sql"), "CREATE TABLE zz_next (id uuid, actor_id uuid);\nALTER TABLE compass_graph_nodes DROP COLUMN node_key;");
      assert.deepEqual(personIdProblems(BASELINE_PATH, folder).problems.map(({ kind, table }) => [kind, table]), [["ID WITHOUT A RULING", "zz_next.actor_id"], ["STALE RULING", "compass_graph_nodes.node_key"]]);
    } finally { rmSync(folder, { recursive: true }); }
  });

  it("asks nothing about a column that a key covers, or that went away", () => {
    assert.deepEqual(columnsAfter("CREATE TABLE a (owner_id uuid REFERENCES auth.users(id) ON DELETE CASCADE, actor_id uuid, FOREIGN KEY (actor_id) REFERENCES profiles(id) ON DELETE SET NULL);",
      "CREATE TABLE b (user_id uuid NOT NULL);\nALTER TABLE ONLY public.b ADD CONSTRAINT b_user FOREIGN KEY (user_id) REFERENCES public.profiles(id);", "CREATE TABLE c (user_id uuid);\nDROP TABLE IF EXISTS c CASCADE;",
      "CREATE TABLE d (user_id uuid, sender_name text, host text);\nALTER TABLE d DROP COLUMN user_id;", "-- CREATE TABLE e (user_id uuid);\nCREATE TEMP TABLE f (user_id uuid);"), []);
    assert.deepEqual(columnsAfter("CREATE TABLE a (amount numeric(10,2) DEFAULT 0, note text DEFAULT 'x, y (z', viewer uuid);"), ["a.viewer uuid"], "commas and brackets inside a value split nothing");
  });

  it("FAILS for a ruling without its column, a doubled one, an empty one, and a reader that lost its subject", () => {
    const { columns, tables } = personColumnsOf(BASELINE_PATH), entry = LEFTOVER_IDS[0]!;
    const kinds = (rulings: typeof LEFTOVER_IDS, seen = columns, count = tables) => leftoverProblems(seen, rulings, count).map(({ kind }) => kind);
    assert.deepEqual(kinds([...LEFTOVER_IDS, { table: "zz", columns: ["user_id"], ruling: "keep", holds: "x" }]), ["STALE RULING"]);
    assert.deepEqual(kinds([...LEFTOVER_IDS, entry]), ["RULED TWICE"]);
    assert.deepEqual(kinds([{ ...entry, holds: " " }, ...LEFTOVER_IDS.slice(1)]), ["UNREADABLE RULING"]);
    assert.deepEqual(kinds([{ ...entry, ruling: "later" as never }, ...LEFTOVER_IDS.slice(1)]), ["UNREADABLE RULING"]);
    assert.deepEqual(kinds(LEFTOVER_IDS, columns, 507), ["DENOMINATOR SHRANK"], "the dump alone is not enough");
    const general = [{ ruling: "clear" as const, table: "a", columns: ["record_id"], holds: "x" }];
    assert.deepEqual([[["a.record_id", false]], [["a.record_id", true]], []].map((every) => generalProblems(new Map(every as Array<[string, boolean]>), general).length), [0, 1, 1]);
    assert.equal(generalProblems(new Map([["friend_requests.requester_id", false]]), [{ ...general[0]!, table: "friend_requests", columns: ["requester_id"] }]).length, 1, "in both lists");
  });
});
