/**
 * Dead-literal contract — `check:enum-literals`.
 *
 * THE CLASS THIS EXISTS FOR
 * -------------------------
 * Thirty-two live production call sites filtered a column on a value that
 * column cannot hold. `trips.status = 'in_progress'` (the enum has `active`),
 * `events.state <> 'banned'` (no such label), `hidden_gems.status IN
 * ('approved','active')`, `posts.status = 'published'`, `trips.visibility IN
 * ('public','friends')` (the label is `buddies`). Postgres rejects an unknown
 * ENUM literal outright — 22P02 — so PostgREST fails the WHOLE request;
 * supabase-js RETURNS that error rather than throwing, so `try/catch` never
 * fires and `{ data }` is quietly `undefined`. The CHECK-constrained TEXT
 * variant is quieter still: no error, the predicate just matches nothing.
 *
 * WHY 668 TEST FILES COULD NOT SEE IT
 * -----------------------------------
 * Every fake Supabase client here implements a filter as
 * `filters.push(r => r[col] === val)`. It asks "does my fixture's value appear
 * in what you passed?", never "is what you passed a real label?". The mechanism
 * was isolated by a pair of mutations: replacing BOTH literals of an
 * `.in('status', […])` with nonsense turned the suite RED (the double does
 * filter), while replacing only the ALREADY-DEAD literal left it GREEN 33/33.
 * So a fixture written from a fiction PINS the fiction — three suites were
 * found green AND load-bearing on values the database rejects outright.
 *
 * That is the whole reason this contract compares literals to the SCHEMA and
 * not to a double. It is the durable fix; the individual repairs were the
 * backlog.
 *
 * WHAT WOULD MAKE THIS TEST VACUOUS, AND THE POSITIVE CONTROLS AGAINST IT
 * -----------------------------------------------------------------------
 * Two ways: the vocabulary model could silently collapse (then nothing is
 * judged), or the extractor could stop finding sites (then nothing is checked).
 * Both are asserted directly below, on named real columns and a fixture that
 * plants a dead literal in each supported filter form.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCanonicalVocabulary,
  vocabularyFromCheck,
  type CanonicalVocabulary,
} from "../scripts/lib/canonicalVocabulary.js";
import {
  extractFilterLiterals,
  parseInList,
  parseLogicalTree,
} from "../scripts/lib/filterLiteralExtract.js";
import {
  findDeadLiterals,
  partition,
  ratchetKey,
  KNOWN_DEAD_LITERALS,
  API_ROOT,
  SCAN_DIRS,
  BASELINE,
  MIGRATION_DIRS,
  KNOWN_DEAD_WRITE_LITERALS,
} from "../scripts/checkEnumLiterals.js";
import { NON_ACTIVE_ACCOUNT_STATUSES } from "../lib/mediaEligibility.js";

let cachedVocab: CanonicalVocabulary | null = null;
const vocab = (): CanonicalVocabulary =>
  (cachedVocab ??= buildCanonicalVocabulary(BASELINE, MIGRATION_DIRS));

let cachedSites: ReturnType<typeof extractFilterLiterals> | null = null;
const sites = () => (cachedSites ??= extractFilterLiterals(SCAN_DIRS, API_ROOT));

describe("canonical vocabulary — the model the check judges against", () => {
  it("models a plausible number of columns", () => {
    // A collapsed parse would make every literal unjudged and the check vacuous.
    assert.ok(
      vocab().values.size > 200,
      `only ${vocab().values.size} columns carry a vocabulary — the parse broke`,
    );
  });

  it("derives enum labels from the baseline, not from database.types.ts", () => {
    for (const [key, expected] of [
      ["trips.status", ["active", "archived", "cancelled", "completed", "draft", "planning", "upcoming"]],
      ["events.state", ["archived", "cancelled", "completed", "draft", "full", "open", "started", "waitlist"]],
      ["posts.status", ["active", "deleted", "hidden", "reported"]],
      ["hidden_gems.status", ["active", "hidden", "merged", "pending"]],
      ["trips.visibility", ["buddies", "invite", "private", "public"]],
      ["events.visibility", ["friends_only", "invite_only", "public"]],
    ] as const) {
      const got = vocab().values.get(key);
      assert.ok(got, `${key} should carry an enum vocabulary`);
      assert.deepEqual([...got].sort(), [...expected].sort(), `${key} labels`);
    }
  });

  it("distinguishes the two confusable columns on posts", () => {
    // posts.status is `post_status`; posts.post_status is `delayed_post_status`.
    // Conflating them is how `.eq("post_status","published")` and
    // `.eq("status","published")` both looked plausible while one was dead.
    assert.ok(vocab().values.get("posts.status")!.has("active"));
    assert.ok(!vocab().values.get("posts.status")!.has("published"));
    assert.ok(vocab().values.get("posts.post_status")!.has("published"));
    assert.ok(!vocab().values.get("posts.post_status")!.has("active"));
  });

  it("derives CHECK vocabularies for TEXT columns, and honours later widening", () => {
    for (const [key, must] of [
      ["plan_attendance_events.event_type", "suspicious"],
      ["stamp_generation_queue.status", "generating"],
      ["post_media.processing_status", "ready"],
      ["profiles.account_status", "deactivated"],
      // Widened by 2178 long after the baseline — proves migrations are replayed.
      ["user_deletion_requests.status", "executing"],
      // Widened by 2298, this batch's own migration.
      ["rank_events.surface", "wall"],
      ["circle_presence.status", "paused"],
    ] as const) {
      const got = vocab().values.get(key);
      assert.ok(got, `${key} should carry a CHECK vocabulary`);
      assert.ok(got.has(must), `${key} should permit "${must}" — got ${[...got].sort().join(" | ")}`);
    }
  });

  it("absorbs a widening written inside a `DO $$ … $$` block", () => {
    // THE BLIND SPOT THIS CLOSES. `splitStatements` keeps a `$$` body intact so
    // its inner semicolons do not split the outer statement — which left every
    // ALTER inside the repo's own idempotency idiom invisible, because the
    // statement begins `DO`, not `ALTER TABLE`. The model then kept reporting
    // the PRE-migration vocabulary and called a live, schema-legal literal dead.
    // That is a FALSE FAILURE, the one direction this check must never fail in:
    // it demands a correct literal be "repaired" into one nothing writes.
    //
    // Migration 2302 widens plan_attendance_events_event_type_check that way.
    const pae = vocab().values.get("plan_attendance_events.event_type");
    assert.ok(pae, "plan_attendance_events.event_type must carry a CHECK vocabulary");
    for (const label of [
      "suspicious_check_in",
      "checked_in_successfully",
      "late_check_in",
      "host_manual_override",
    ]) {
      assert.ok(
        pae.has(label),
        `2302 admits "${label}" inside a DO block — got ${[...pae].sort().join(" | ")}`,
      );
    }
    // The four legacy labels are RETAINED by 2302, not replaced.
    assert.ok(pae.has("suspicious") && pae.has("excused"));
  });

  it("absorbs a DO-wrapped DROP+ADD on a fixture, and still honours the DROP", () => {
    // A synthetic control, so this survives 2302 being superseded one day.
    const dir = mkdtempSync(join(tmpdir(), "vocab-do-"));
    try {
      const baseline = join(dir, "baseline.sql");
      writeFileSync(
        baseline,
        "CREATE TABLE public.widgets (\n" +
          "    state text NOT NULL,\n" +
          "    CONSTRAINT widgets_state_check CHECK ((state = ANY (ARRAY['old'::text])))\n" +
          ");\n",
      );
      const migrations = join(dir, "migrations");
      mkdirSync(migrations);
      writeFileSync(
        join(migrations, "9001_widen.sql"),
        "DO $$\nBEGIN\n" +
          "  ALTER TABLE public.widgets DROP CONSTRAINT IF EXISTS widgets_state_check;\n" +
          "  ALTER TABLE public.widgets ADD CONSTRAINT widgets_state_check\n" +
          "    CHECK (state IN ('old', 'new'));\n" +
          "END $$;\n",
      );
      const built = buildCanonicalVocabulary(baseline, [migrations]);
      assert.deepEqual(
        [...(built.values.get("widgets.state") ?? [])].sort(),
        ["new", "old"],
        "a DO-wrapped DROP+ADD must replace the old vocabulary, not be ignored",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("absorbs a widening whose list is computed from the old constraint, and only what it writes out", () => {
    const real = vocab().values.get("layover_events.event_type");
    for (const label of ["session_created", "airport_observation_reported", "crew_created", "crew_location_stopped"]) // 0127, 2983, 2985, 3996
      assert.ok(real?.has(label), `layover_events.event_type must hold "${label}" — got ${[...(real ?? [])].sort().join(" | ")}`);
    assert.ok(!real!.has("crew_location_stoped"), "a misspelled label is still dead");

    const dir = mkdtempSync(join(tmpdir(), "vocab-computed-"));
    try {
      const baseline = join(dir, "baseline.sql");
      const table = (name: string) => `CREATE TABLE public.${name} (\n    state text NOT NULL,\n    CONSTRAINT ${name}_state_check CHECK ((state = ANY (ARRAY['old'::text])))\n);\n`;
      writeFileSync(baseline, table("widgets") + table("gadgets") + table("others"));
      const migrations = join(dir, "migrations");
      mkdirSync(migrations);
      const widen = (name: string, from: string) =>
        `DO $vocab$\nBEGIN\n  IF def LIKE '%unrelated%' THEN RETURN; END IF;\n  SELECT string_agg(quote_literal(v), ', ') INTO vals FROM (${from} UNION SELECT 'new') s;\n` +
        `  EXECUTE format('ALTER TABLE public.${name} ADD CONSTRAINT ${name}_state_check CHECK (state IN (%s))', vals);\nEND\n$vocab$;\n`;
      writeFileSync(
        join(migrations, "9001_widen.sql"),
        widen("widgets", "SELECT (regexp_matches(def, '''([a-z_]+)''', 'g'))[1] AS v") + widen("gadgets", "SELECT x AS v FROM elsewhere"),
      );
      const { values } = buildCanonicalVocabulary(baseline, [migrations]);
      assert.deepEqual([...(values.get("widgets.state") ?? [])].sort(), ["new", "old"]);
      assert.deepEqual([...(values.get("gadgets.state") ?? [])], ["old"], "a list that does not keep the old labels is not guessed at");
      assert.deepEqual([...(values.get("others.state") ?? [])], ["old"], "another table is not widened by it");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not invent a vocabulary for a plain unconstrained TEXT column", () => {
    // Declining to judge is the whole reason a false failure is unlikely here.
    assert.equal(vocab().values.get("user_account_states.state"), undefined);
  });

  it("parses both CHECK spellings the repo uses", () => {
    const anyForm = vocabularyFromCheck(
      "(status = ANY (ARRAY['a'::text, 'b'::text]))",
    );
    assert.deepEqual([...(anyForm.get("status") ?? [])].sort(), ["a", "b"]);
    const inForm = vocabularyFromCheck("status IN ('a', 'b', 'c')");
    assert.deepEqual([...(inForm.get("status") ?? [])].sort(), ["a", "b", "c"]);
    // A predicate this parser does not understand yields nothing, so the column
    // stays unmodelled rather than getting a vocabulary that was guessed.
    assert.equal(vocabularyFromCheck("(char_length(bio) <= 500)").size, 0);
  });

  it("a compound CHECK with a top-level OR confines nothing — its in-list is one branch, not a vocabulary", () => {
    // 2320's memory_episodes_eligibility_check: `state IN ('candidate','rejected',
    // 'deleted') OR (significance IS NOT NULL …)`. Read as a vocabulary it
    // rejected 'confirmed', a state the column's OWN check admits.
    const disjunction = vocabularyFromCheck(
      "(state IN ('candidate', 'rejected', 'deleted')) OR (significance IS NOT NULL AND significance_basis IS NOT NULL)",
    );
    assert.equal(disjunction.size, 0, "a disjunction must not be read as a vocabulary");
    // A conjunction still confines the column.
    const conjunction = vocabularyFromCheck("status IN ('a', 'b') AND other IS NOT NULL");
    assert.deepEqual([...(conjunction.get("status") ?? [])].sort(), ["a", "b"]);
    // An OR inside a string literal or a nested parenthesis is not top level.
    const nested = vocabularyFromCheck("status IN ('a', 'b or c') AND (x IS NULL OR y IS NULL)");
    assert.deepEqual([...(nested.get("status") ?? [])].sort(), ["a", "b or c"]);
  });

  it("a CHECK written inside the column definition is the column's vocabulary, across lines", () => {
    // memory_episodes.state (2320:167-168) — `state text NOT NULL DEFAULT 'candidate'`
    // on one line, `CHECK (state IN (…))` on the next. Until 2026-10-06 only a
    // table-level `CONSTRAINT … CHECK` was recorded, so this column was modelled
    // from the eligibility check alone and 'confirmed' read as dead.
    const dir = mkdtempSync(join(tmpdir(), "vocab-inline-"));
    try {
      const baseline = join(dir, "baseline.sql");
      writeFileSync(baseline, "CREATE TABLE public.unrelated (\n    id uuid NOT NULL\n);\n");
      const migrations = join(dir, "migrations");
      mkdirSync(migrations);
      writeFileSync(
        join(migrations, "2320_spine.sql"),
        "CREATE TABLE IF NOT EXISTS public.episodes (\n" +
          "  id uuid PRIMARY KEY,\n" +
          "  significance numeric,\n" +
          "  state text NOT NULL DEFAULT 'candidate'\n" +
          "    CHECK (state IN ('candidate','confirmed','rejected','deleted')),\n" +
          "  CONSTRAINT episodes_eligibility_check CHECK (\n" +
          "    state IN ('candidate','rejected','deleted')\n" +
          "    OR significance IS NOT NULL\n" +
          "  )\n" +
          ");\n",
      );
      const built = buildCanonicalVocabulary(baseline, [migrations]);
      assert.deepEqual(
        [...(built.values.get("episodes.state") ?? [])].sort(),
        ["candidate", "confirmed", "deleted", "rejected"],
        "the column's own CHECK is the vocabulary; the compound rule adds nothing",
      );
      assert.equal(built.origin.get("episodes.state"), "check episodes_state_check");
      // The real column, on the real tree.
      const live = vocab().values.get("memory_episodes.state");
      assert.ok(live && live.has("confirmed"), `memory_episodes.state must admit "confirmed" — got ${[...(live ?? [])].sort().join(" | ")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("absorbs files in the chain's byte-wise order, and never re-creates a table it already knows", () => {
    // Two defects with one fixture. (a) Order: `20260730_…` sorts BEFORE `2290_…`
    // in the chain (apply-migrations.ts, "THE ORDER"); a numeric sort put every
    // dated file LAST, so a dated CREATE TABLE re-registered the original narrow
    // CHECK after a later `2xxx_` migration had widened it (that is how
    // compass_conversation_messages.role "lost" 'system-event'). (b) Re-creation:
    // `CREATE TABLE IF NOT EXISTS` of a table the baseline already holds is a
    // no-op in Postgres, so its column CHECK is history, not the live shape
    // (0041 creates trip_crew_location_events with the labels later renamed).
    const dir = mkdtempSync(join(tmpdir(), "vocab-order-"));
    try {
      const baseline = join(dir, "baseline.sql");
      writeFileSync(
        baseline,
        "CREATE TABLE public.messages (\n" +
          "    role text NOT NULL,\n" +
          "    CONSTRAINT messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))\n" +
          ");\n" +
          "CREATE TABLE public.crew_events (\n" +
          "    event_type text NOT NULL,\n" +
          "    CONSTRAINT crew_events_event_type_check CHECK ((event_type = ANY (ARRAY['ghost_on'::text])))\n" +
          ");\n",
      );
      const migrations = join(dir, "migrations");
      mkdirSync(migrations);
      // The pre-baseline creation, with the OLD label: must not override the baseline.
      writeFileSync(
        join(migrations, "0041_crew.sql"),
        "CREATE TABLE IF NOT EXISTS crew_events (\n  event_type text NOT NULL CHECK (event_type IN ('ghost_mode_on'))\n);\n",
      );
      // The dated creation (pre-baseline, narrow) and the later widening.
      writeFileSync(
        join(migrations, "20260723_messages.sql"),
        "CREATE TABLE IF NOT EXISTS public.messages (\n  role text NOT NULL CHECK (role IN ('user','assistant'))\n);\n",
      );
      writeFileSync(
        join(migrations, "2996_widen.sql"),
        "ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_role_check;\n" +
          "ALTER TABLE public.messages ADD CONSTRAINT messages_role_check CHECK (role IN ('user','assistant','system-event'));\n",
      );
      const built = buildCanonicalVocabulary(baseline, [migrations]);
      assert.deepEqual(
        [...(built.values.get("messages.role") ?? [])].sort(),
        ["assistant", "system-event", "user"],
        "the 2996 widening is the last word; the dated file sorts before it",
      );
      assert.deepEqual(
        [...(built.values.get("crew_events.event_type") ?? [])].sort(),
        ["ghost_on"],
        "a re-creation of a known table must not resurrect its old labels",
      );
      // On the real tree: the two live cases this fixture stands for.
      assert.ok(vocab().values.get("compass_conversation_messages.role")?.has("system-event"), "2996 admits system-event");
      assert.ok(!vocab().values.get("trip_crew_location_events.event_type")?.has("ghost_mode_on"), "0041's old label stays dead");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("filter-literal extraction", () => {
  it("finds a plausible number of judged sites", () => {
    const judged = sites().sites.filter((s) => vocab().values.has(`${s.table}.${s.column}`));
    assert.ok(
      judged.length > 500,
      `only ${judged.length} literals sit on a modelled column — the extractor broke`,
    );
  });

  it("resolves a chain that spans statements through its identifier", () => {
    // routes/compassHome.ts builds `let q = sc.from("events")…` then reassigns
    // `q`, so the filter call is not syntactically under the `.from()`.
    const hit = sites().sites.find(
      (s) => s.file.endsWith("routes/compassHome.ts") && s.table === "events",
    );
    assert.ok(hit, "compassHome's events chain must resolve to the events table");
  });

  it("reads .not(col, op, val) and .or(...) forms, not just .eq/.neq/.in", () => {
    const ops = new Set(sites().sites.map((s) => s.op));
    for (const op of ["eq", "neq", "in", "not.in", "or.eq"]) {
      assert.ok(ops.has(op), `no site extracted for the "${op}" form`);
    }
  });

  it("splits PostgREST in-lists and logical trees", () => {
    assert.deepEqual(parseInList('("draft","cancelled","archived")'), [
      "draft", "cancelled", "archived",
    ]);
    assert.deepEqual(parseInList("(a,b)"), ["a", "b"]);
    assert.deepEqual(parseLogicalTree("state.eq.deleted,state.neq.banned"), [
      { column: "state", op: "eq", value: "deleted" },
      { column: "state", op: "neq", value: "banned" },
    ]);
    assert.deepEqual(parseLogicalTree("and(a.eq.x,b.eq.y)"), [
      { column: "a", op: "eq", value: "x" },
      { column: "b", op: "eq", value: "y" },
    ]);
  });
});

describe("the guard catches a newly-introduced dead literal", () => {
  /**
   * MUTATION PROOF, run in-process rather than by hand.
   *
   * A fixture module is written to a temp directory carrying one dead literal
   * in EACH supported form, and the real vocabulary is used to judge it. If the
   * extractor or the model ever stops working, this goes red — which is the
   * property the thirty-two production sites needed and did not have.
   */
  const forms: Array<{ name: string; code: string; op: string; literal: string }> = [
    { name: "eq", code: `.eq("status", "in_progress")`, op: "eq", literal: "in_progress" },
    { name: "neq", code: `.neq("status", "banned")`, op: "neq", literal: "banned" },
    { name: "in", code: `.in("status", ["active", "totally_bogus"])`, op: "in", literal: "totally_bogus" },
    { name: "not.eq", code: `.not("status", "eq", "deleted_by_ghost")`, op: "not.eq", literal: "deleted_by_ghost" },
    { name: "not.in", code: `.not("status", "in", '("cancelled","banned")')`, op: "not.in", literal: "banned" },
    { name: "or.eq", code: `.or("status.eq.in_progress")`, op: "or.eq", literal: "in_progress" },
  ];

  for (const form of forms) {
    it(`flags a dead trips.status literal in the ${form.name} form`, () => {
      const dir = mkdtempSync(join(tmpdir(), "enum-literal-guard-"));
      try {
        mkdirSync(join(dir, "routes"), { recursive: true });
        writeFileSync(
          join(dir, "routes", "fixture.ts"),
          `export async function f(sc: any) {\n` +
            `  // .eq("status", "in_progress") in a COMMENT must NOT be flagged.\n` +
            `  const { data } = await sc.from("trips").select("id")${form.code};\n` +
            `  return data;\n}\n`,
        );
        const found = findDeadLiterals(
          extractFilterLiterals([dir], dir).sites,
          vocab(),
        );
        assert.equal(found.length, 1, `expected exactly one finding, got ${JSON.stringify(found)}`);
        assert.equal(found[0]!.table, "trips");
        assert.equal(found[0]!.column, "status");
        assert.equal(found[0]!.literal, form.literal);
        assert.equal(found[0]!.op, form.op);
        assert.ok(found[0]!.allowed.includes("active"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it("does NOT flag a real label, and does not flag a near-miss on another table", () => {
    const dir = mkdtempSync(join(tmpdir(), "enum-literal-guard-ok-"));
    try {
      mkdirSync(join(dir, "routes"), { recursive: true });
      writeFileSync(
        join(dir, "routes", "ok.ts"),
        `export async function f(sc: any) {\n` +
          `  await sc.from("trips").select("id").eq("status", "active");\n` +
          // reviews.state genuinely IS published | hidden | removed. A check that
          // flagged this would be worse than no check.
          `  await sc.from("reviews").select("id").eq("state", "published");\n` +
          // events.visibility genuinely IS friends_only — a different enum from
          // trips.visibility, where "friends" is dead. Table-awareness is the
          // whole point.
          `  await sc.from("events").select("id").in("visibility", ["public", "friends_only"]);\n` +
          `}\n`,
      );
      const found = findDeadLiterals(extractFilterLiterals([dir], dir).sites, vocab());
      assert.deepEqual(found, [], `false positives: ${JSON.stringify(found)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the repository is clean, and the ratchet is honest", () => {
  it("no filter literal in src/ names a value its column cannot hold", () => {
    const { fresh } = partition(findDeadLiterals(sites().sites, vocab()), KNOWN_DEAD_LITERALS);
    assert.deepEqual(
      fresh.map((f) => `${f.file}:${f.line} ${f.table}.${f.column} "${f.literal}"`),
      [],
    );
  });

  it("every ratchet entry still corresponds to a real site, at the recorded count", () => {
    // Fails in BOTH directions: a fixed entry left on the list fails just as a
    // new dead literal does, so the list cannot quietly stop meaning anything.
    const { staleRatchetKeys, miscounted } = partition(
      findDeadLiterals(sites().sites, vocab()),
      KNOWN_DEAD_LITERALS,
    );
    assert.deepEqual(staleRatchetKeys, [], "ratchet entries with no matching site");
    assert.deepEqual(miscounted, [], "ratchet entries whose count is wrong");
  });

  it("the ratchet never grows past what this batch recorded", () => {
    // EXACT, not `<= 4`. The ceiling was written when the list held 4; it has
    // since shrunk to 1, and a stale ceiling is slack — it silently permitted
    // growing back to 4 without going red, which is the one direction a
    // shrink-only ratchet forbids. An exact count fails in BOTH directions: add
    // an entry and it fails, fix one without striking it off and it fails (that
    // second half is also caught by staleRatchetKeys above).
    //
    // When an entry is genuinely repaired, lower this number in the same commit.
    // That is not busywork — it is the only place the list's progress is asserted
    // rather than described.
    assert.equal(
      Object.keys(KNOWN_DEAD_LITERALS).length, 1,
      "KNOWN_DEAD_LITERALS must shrink toward zero, never grow — a new dead " +
        "literal is a defect to fix, not an entry to add. If you repaired one, " +
        "strike the entry AND lower this count.",
    );
  });

  it("the WRITE ratchet is exact too, and every entry is a live defect", () => {
    // Kept separate from KNOWN_DEAD_LITERALS deliberately: merging them would
    // bury the filter list's progress (2, heading for 0) inside a combined 15.
    assert.equal(
      Object.keys(KNOWN_DEAD_WRITE_LITERALS).length, 0, // A Circle pause is written as presence_paused. The route that wrote rent_buddy_profiles.status:draft is gone. An approved appeal no longer writes event_rsvps.status:attending. Removing a gem no longer writes hidden_gems.status:deleted. 4405 made the Buddy booking chat a legal thread type. Report-linked removal writes posts.status; the invalid posts.post_status:removed entry is retired.
      "KNOWN_DEAD_WRITE_LITERALS is shrink-only. Every entry is a row the " +
        "database REJECTS — 22P02 on an enum, 23514 on a text CHECK — so unlike " +
        "the read side these are not quiet misses, they are writes that never " +
        "landed. Fix one, strike it, and lower this count.",
    );
    for (const [key, entry] of Object.entries(KNOWN_DEAD_WRITE_LITERALS)) {
      assert.match(key, /^src\/.+\.ts:[a-z0-9_]+\.[a-z0-9_]+:.+$/, `malformed key ${key}`);
      assert.ok(entry.count >= 1, `${key} count must be >= 1`);
      assert.ok(entry.note.length > 40, `${key} needs a real reason, not a label`);
    }
  });

  it("the two ratchets never name the same key", () => {
    // A key in both maps would be counted once by the merged partition and
    // twice by the two ceilings above, so one of them could then be wrong
    // without failing.
    const overlap = Object.keys(KNOWN_DEAD_WRITE_LITERALS)
      .filter((k) => k in KNOWN_DEAD_LITERALS);
    assert.deepEqual(overlap, [], "a key may live on exactly one ratchet");
  });

  it("every ratchet key is well-formed and carries a reason", () => {
    for (const [key, entry] of Object.entries(KNOWN_DEAD_LITERALS)) {
      assert.match(key, /^src\/.+\.ts:[a-z0-9_]+\.[a-z0-9_]+:.+$/, `malformed key ${key}`);
      assert.ok(entry.count >= 1, `${key} count must be >= 1`);
      assert.ok(entry.note.length > 40, `${key} needs a real reason, not a label`);
    }
  });

  it("NON_ACTIVE_ACCOUNT_STATUSES is exactly the CHECK vocabulary minus 'active'", () => {
    // lib/circleLocationsRead.ts:245-250 objects to denylisting account status
    // because it "would silently start serving any status added later". The
    // media-eligibility gate keeps the denylist shape (its callers' doubles
    // model `.in`, not `.neq`) and answers that objection here instead: widen
    // profiles_account_status_check without widening the constant and this
    // goes red.
    const declared = vocab().values.get("profiles.account_status");
    assert.ok(declared, "profiles.account_status must carry a CHECK vocabulary");
    const expected = [...declared].filter((v) => v !== "active").sort();
    assert.deepEqual([...NON_ACTIVE_ACCOUNT_STATUSES].sort(), expected);
  });

  it("ratchetKey is stable against the shape findDeadLiterals emits", () => {
    const f = { file: "src/x.ts", table: "t", column: "c", literal: "v" };
    assert.equal(ratchetKey(f), "src/x.ts:t.c:v");
  });
});
