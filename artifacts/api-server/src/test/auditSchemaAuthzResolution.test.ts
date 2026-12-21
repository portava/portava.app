/**
 * audit:schema — a function claim resolves in `public` OR `authz`, and the
 * widening must not have bought that at the cost of the rule still biting.
 *
 * WHY THIS EXISTS. Until 2026-09-09 auditMigrationsVsLive resolved claimed
 * functions in `public` only. Seven live functions — authz.is_trip_crew (2334),
 * authz.accepted_trip_ids / shares_accepted_trip / accepted_trip_role /
 * geofence_trip_id (2337), authz.is_active_thread_member (2402),
 * authz.is_meetup_invitee (2460) — were therefore reported as missing on
 * portava-ci while every one of them existed, and two more (is_blocked,
 * viewer_in_call) had standing ALLOWLIST entries whose only job was to hide the
 * same blindness. An allowlist entry asserts "this object does not exist"; those
 * objects do, so the entries were false and are now deleted.
 *
 * The danger in widening a "does it exist" rule is a false pass. These cases
 * are the mutation: case 3 is the one that must stay red, and cases 1-2 are the
 * false positives that must go green. If someone later collapses the two sets
 * into one, or drops the authz lookup entirely, exactly one of these fails.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// Imports the PURE predicate, not the auditor. `isMissing` compares two
// in-memory structures and touches no database, so this test needs no Supabase
// credential, no guard front door and no env at all. See the header of
// schemaClaimResolution.ts for why it was extracted — check:guard-coverage
// caught the earlier version of this file naming credential env vars.
import { functionClaimKey, relationClaimKey, isMissing, migrationGapAdvice, type LiveSchema } from "../scripts/lib/schemaClaimResolution.js";
import { FOR_ALL_WITHOUT_WITH_CHECK_BASELINE } from "../scripts/rlsDispositions.js";
import { CLIENT_GRANTS_CLOSED_BY_4399 } from "../scripts/lib/clientGrantsClosedBy4399.js";

/** A LiveSchema with nothing in it but the function sets under test. */
function schema(pub: string[], authz: string[], extra: Partial<LiveSchema> = {}): LiveSchema {
  return {
    relations: new Set(),
    columns: new Set(),
    functions: new Set(pub),
    authzFunctions: new Set(authz),
    indexes: new Set(),
    policies: new Set(),
    enums: new Set(),
    enumValues: new Set(),
    triggers: new Set(),
    rlsEnabled: new Set(),
    tableGrants: new Set(),
    routineGrants: new Set(),
    authzRoutineGrants: new Set(),
    collidingFunctionNames: new Set(),
    qualifiedFunctions: new Set(),
    qualifiedRoutineGrants: new Set(),
    ...extra,
  };
}

const fnClaim = (name: string) =>
  ({ kind: "function", key: `function:${name}`, label: `function ${name}` }) as any;

describe("audit:schema — private relation namespace isolation", () => {
  it("keeps public compatibility keys and qualifies private tables", () => {
    assert.equal(relationClaimKey('"public"', 'Receipts'), 'receipts');
    assert.equal(relationClaimKey(undefined, 'receipts'), 'receipts');
    assert.equal(relationClaimKey('"telegraph_crypto_private"', 'receipts'), 'telegraph_crypto_private.receipts');
  });
  it("does not let same-named public and private tables satisfy one another", () => {
    for (const [claimed, actual] of [['vault.receipts', 'receipts'], ['receipts', 'vault.receipts']]) {
      const live = schema([], [], { relations: new Set([actual]) });
      assert.equal(isMissing({ kind: 'table', key: `table:${claimed}`, label: claimed }, live), true);
      live.relations.add(claimed);
      assert.equal(isMissing({ kind: 'table', key: `table:${claimed}`, label: claimed }, live), false);
    }
  });
  it("checks private columns, RLS and grants only in their own namespace", () => {
    const live = schema([], [], { relations: new Set(['vault.receipts']), columns: new Set(['receipts.id']),
      rlsEnabled: new Set(['receipts']), tableGrants: new Set(['receipts.service_role.select']) });
    assert.equal(isMissing({ kind: 'column', key: 'column:vault.receipts.id', label: '' }, live), true);
    assert.equal(isMissing({ kind: 'rls', key: 'rls:vault.receipts', label: '' }, live), true);
    assert.equal(isMissing({ kind: 'grant', key: 'grant:vault.receipts.service_role.select', label: '' }, live), true);
    live.columns.add('vault.receipts.id'); live.rlsEnabled.add('vault.receipts'); live.tableGrants.add('vault.receipts.service_role.select');
    assert.equal(isMissing({ kind: 'column', key: 'column:vault.receipts.id', label: '' }, live), false);
    assert.equal(isMissing({ kind: 'rls', key: 'rls:vault.receipts', label: '' }, live), false);
    assert.equal(isMissing({ kind: 'grant', key: 'grant:vault.receipts.service_role.select', label: '' }, live), false);
  });
});

describe("audit:schema — function claims resolve in public OR authz", () => {
  it("a function in public only is NOT missing", () => {
    assert.equal(isMissing(fnClaim("trip_kernel_execute"), schema(["trip_kernel_execute"], [])), false);
  });

  it("a function in authz only is NOT missing — the seven false positives", () => {
    for (const fn of [
      "is_trip_crew", "accepted_trip_ids", "shares_accepted_trip",
      "accepted_trip_role", "geofence_trip_id", "is_active_thread_member",
      "is_meetup_invitee",
    ]) {
      assert.equal(isMissing(fnClaim(fn), schema([], [fn])), false, `${fn} exists in authz`);
    }
  });

  it("THE MUTATION: a function in NEITHER schema is still MISSING", () => {
    // If this ever goes false the widening has become a blanket pass and
    // audit:schema stops being able to report a dropped function at all.
    assert.equal(isMissing(fnClaim("is_trip_crew"), schema([], [])), true);
    assert.equal(isMissing(fnClaim("trip_snapshot_fold"), schema(["something_else"], ["is_trip_crew"])), true);
  });

  it("a grantfn on an authz function is CHECKED, not skipped as absent", () => {
    // Before the widening, `!live.functions.has(fn)` was true for an authz
    // function, so the grant claim returned false — "not missing" — for the
    // wrong reason: the auditor thought the function did not exist. A missing
    // EXECUTE grant on a live authz predicate would have gone unreported.
    const live = schema([], ["is_trip_crew"], { routineGrants: new Set() });
    assert.equal(isMissing({ kind: "grantfn", key: "grantfn:is_trip_crew.authenticated", label: "x" } as any, live), true);

    const granted = schema([], ["is_trip_crew"], { routineGrants: new Set(["is_trip_crew.authenticated"]) });
    assert.equal(isMissing({ kind: "grantfn", key: "grantfn:is_trip_crew.authenticated", label: "x" } as any, granted), false);
  });

  it("a grantfn on a function in neither schema is still skipped (unchanged)", () => {
    assert.equal(isMissing({ kind: "grantfn", key: "grantfn:gone.authenticated", label: "x" } as any, schema([], [])), false);
  });
});

/**
 * THE SECOND HALF OF THE WIDENING, and the defect it cost to find.
 *
 * The case above — "a grantfn on an authz function is CHECKED, not skipped" —
 * was written as a feature and it was one. What it did not say is where the
 * GRANT is looked up. `routineGrants` was built from
 * `routine_schema = 'public'` only, so the moment an authz function stopped
 * short-circuiting, its grant was checked against a catalogue that could not
 * contain it. CI measured the result on 2026-09-09: eight grants reported
 * missing, and all eight are live — `has_function_privilege(anon, …)` is true
 * for every one of viewer_in_call, is_trip_crew, accepted_trip_ids,
 * shares_accepted_trip, accepted_trip_role, geofence_trip_id,
 * is_active_thread_member and is_meetup_invitee.
 *
 * These are the mutations for the fix. Each fails if `authzRoutineGrants` is
 * dropped, folded into `routineGrants`, or consulted in place of it.
 */
const grant = (fn: string, grantee = "anon") =>
  ({ kind: "grantfn", key: `grantfn:${fn}.${grantee}`, label: `grant execute on ${fn}() to ${grantee}` }) as any;

describe("audit:schema — a grant on an authz function is found where it actually lives", () => {
  it("THE DEFECT: an authz function whose grant is in authz is NOT missing", () => {
    // The eight from the CI run, each as its own assertion so a partial
    // regression names the function it broke.
    for (const fn of [
      "viewer_in_call", "is_trip_crew", "accepted_trip_ids", "shares_accepted_trip",
      "accepted_trip_role", "geofence_trip_id", "is_active_thread_member", "is_meetup_invitee",
    ]) {
      const live = schema([], [fn], { authzRoutineGrants: new Set([`${fn}.anon`]) });
      assert.equal(isMissing(grant(fn), live), false, `${fn}: the anon grant is live in authz`);
    }
  });

  it("THE MUTATION: an authz function with NO grant anywhere is still MISSING", () => {
    // The half that must stay red. If reading both catalogues ever becomes
    // "assume granted", a predicate that RLS calls and anon cannot execute
    // stops being reportable — which is the failure the grant claim exists for.
    const live = schema([], ["is_trip_crew"], { authzRoutineGrants: new Set(["is_trip_crew.authenticated"]) });
    assert.equal(isMissing(grant("is_trip_crew", "anon"), live), true);
  });

  it("a public function's grant is still read from the public catalogue", () => {
    // The regression direction: the fix must ADD a lookup, not move one.
    const live = schema(["pg_policies_snapshot"], [], { routineGrants: new Set(["pg_policies_snapshot.service_role"]) });
    assert.equal(isMissing(grant("pg_policies_snapshot", "service_role"), live), false);
    assert.equal(isMissing(grant("pg_policies_snapshot", "anon"), live), true);
  });

  it("the name-key really is a name-key — either schema satisfies the claim", () => {
    // Not an endorsement: this pins the LIMITATION so it cannot change by
    // accident. `is_accepted_trip_member` exists in both schemas on portava-ci
    // and is the one 2337 grant that did NOT report missing during the defect,
    // because the public twin carried anon. `collidingFunctionNames` is why the
    // auditor now prints that case instead of trusting it.
    const publicTwinOnly = schema(["is_accepted_trip_member"], ["is_accepted_trip_member"], {
      routineGrants: new Set(["is_accepted_trip_member.anon"]),
      authzRoutineGrants: new Set(),
    });
    assert.equal(isMissing(grant("is_accepted_trip_member"), publicTwinOnly), false,
      "a name-keyed claim is satisfied by the public twin — the case the NOTE reports");
  });
});

/**
 * An ALLOWLIST entry asserts "live deliberately differs from what this migration
 * claims". That assertion has a JUSTIFICATION living in another file, and nothing
 * made the two move together — the entry would survive its own reason being
 * deleted, silently hiding real drift from then on.
 *
 * This binds the trip_reservations_owner_delete entry to the migration that
 * earns it. 0172 creates the policy; 2784 drops it and revokes DELETE from
 * `authenticated` so that clients cancel and only the service deletes. If 2784
 * ever stops carrying either half, the entry stops being true and this fails.
 */
describe("audit:schema ALLOWLIST — trip_reservations_owner_delete is earned, not assumed", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8");

  it("0172 still CLAIMS the policy — otherwise the entry is dead and must be deleted", () => {
    assert.match(
      read("0172_trip_reservations.sql"),
      /CREATE POLICY\s+trip_reservations_owner_delete\s+ON\s+trip_reservations\s+FOR DELETE/,
      "0172 no longer claims trip_reservations_owner_delete; remove the ALLOWLIST entry rather than leaving it to hide a future policy of the same name",
    );
  });

  it("2784 still DROPS the policy and REVOKEs DELETE — the entry's whole justification", () => {
    const m2784 = read("2784_trip_reservation_history.sql");
    assert.match(
      m2784,
      /DROP POLICY IF EXISTS\s+trip_reservations_owner_delete\s+ON\s+public\.trip_reservations/,
      "2784 no longer drops the policy, so live may legitimately carry it — the ALLOWLIST entry would now hide real drift",
    );
    assert.match(
      m2784,
      /REVOKE DELETE ON public\.trip_reservations FROM authenticated/,
      "2784 no longer revokes DELETE; the drop alone does not make the tightening true",
    );
  });

  it("2784 refuses to record itself unless the revocation actually took", () => {
    assert.match(
      read("2784_trip_reservation_history.sql"),
      /has_table_privilege\('authenticated', 'public\.trip_reservations', 'DELETE'\)[\s\S]{0,120}RAISE EXCEPTION/,
      "2784's postcondition no longer proves authenticated lost DELETE, so applying it proves nothing about the live state the ALLOWLIST entry describes",
    );
  });

  it("the allowlisted key is spelled the way the auditor builds policy keys", () => {
    // auditMigrationsVsLive.ts:697 — add("policy", `${table}.${pol}`, …).
    // A typo here is invisible: a key that matches nothing simply never
    // suppresses anything, and the audit stays red for a reason no one reads.
    const auditor = readFileSync(
      new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");
    assert.ok(
      auditor.includes('"policy:trip_reservations.trip_reservations_owner_delete"'),
      "the ALLOWLIST entry is missing or misspelled; the auditor keys policies as policy:<table>.<policy>",
    );
  });
});

/**
 * Same binding for the routes_api_try_spend entry (main 2de186f820, live-DB run
 * 37737811561: audit:schema listed 3971's function as missing after 3971 and
 * 3973 had BOTH applied). 3971 creates the unscoped spend function; 3973 moves
 * its one caller to routes_api_try_spend_scoped() and drops it. The entry is
 * true exactly while 3971 still claims the function and 3973 still drops it.
 */
describe("audit:schema ALLOWLIST — routes_api_try_spend is earned, not assumed", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8");

  it("3971 still CLAIMS the function — otherwise the entry is dead and must be deleted", () => {
    assert.match(
      read("3971_trip_routes_api_spend_gate.sql"),
      /CREATE OR REPLACE FUNCTION public\.routes_api_try_spend\(/,
      "3971 no longer claims routes_api_try_spend; remove the ALLOWLIST entry rather than leaving it to hide a future function of the same name",
    );
  });

  it("3973 still DROPS it and still creates the scoped replacement — the entry's whole justification", () => {
    const m3973 = read("3973_trip_routes_api_user_trip_shares.sql");
    assert.match(
      m3973,
      /^DROP FUNCTION IF EXISTS public\.routes_api_try_spend\(integer, bigint, bigint\);$/m,
      "3973 no longer drops routes_api_try_spend, so live may legitimately carry it — the ALLOWLIST entry would now hide real drift",
    );
    assert.match(m3973, /CREATE OR REPLACE FUNCTION public\.routes_api_try_spend_scoped\(/);
  });

  it("the replacement is NOT allowlisted: its absence would still be reported", () => {
    const auditor = readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");
    assert.ok(!auditor.includes('"function:routes_api_try_spend_scoped"'));
  });

  it("the allowlisted key is spelled the way the auditor builds function keys", () => {
    // auditMigrationsVsLive.ts — add("function", name(m), …): a bare, unqualified
    // name with no argument list.
    const auditor = readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");
    assert.ok(
      auditor.includes('"function:routes_api_try_spend",'),
      "the ALLOWLIST entry is missing or misspelled; the auditor keys functions as function:<name>",
    );
  });
});

/**
 * Same binding for the trip_events entries (main be5cd6c25, live-DB run
 * 37767628457: certify stage 5's audit:schema listed 2420's crew policy and
 * its SELECT grant to authenticated as missing after 3976 applied). 2420 opens
 * the client door; 3976 (D-65) closes it on purpose. The entries are true
 * exactly while 2420 still claims both and 3976 still removes both.
 */
describe("audit:schema ALLOWLIST — trip_events' closed client door is earned, not assumed", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8");
  const auditor = () => readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");

  it("2420 still CLAIMS the policy and the grant — otherwise the entries are dead and must be deleted", () => {
    const m2420 = read("2420_trip_kernel_foundation.sql");
    assert.match(m2420, /^CREATE POLICY trip_events_crew_select ON public\.trip_events$/m,
      "2420 no longer creates trip_events_crew_select; remove its ALLOWLIST entry");
    assert.match(m2420, /^GRANT SELECT ON public\.trip_events TO authenticated;$/m,
      "2420 no longer grants SELECT on trip_events to authenticated; remove its ALLOWLIST entry");
  });

  it("3976 still DROPS the policy and REVOKES the client grants, and does not re-grant SELECT", () => {
    const m3976 = read("3976_trip_events_private_place_minimised.sql");
    assert.match(m3976, /^DROP POLICY IF EXISTS trip_events_crew_select ON public\.trip_events;$/m,
      "3976 no longer drops the crew policy, so live may legitimately carry it — the entry would hide real drift");
    assert.match(m3976, /^REVOKE ALL ON public\.trip_events FROM PUBLIC, anon, authenticated;$/m,
      "3976 no longer revokes the client grants on trip_events");
    assert.doesNotMatch(m3976, /GRANT\s+(SELECT|ALL)[^;]*ON\s+(TABLE\s+)?public\.trip_events\s+TO\s+[^;]*authenticated/i,
      "3976 re-grants a client role on trip_events; the entry would hide that grant going missing");
    // And its own postcondition still asserts the closed state.
    assert.match(m3976, /polname = 'trip_events_crew_select'\) THEN\s+RAISE EXCEPTION 'POSTCONDITION FAILED \(3976\)/);
    assert.match(m3976, /has_table_privilege\('authenticated', 'public\.trip_events', 'SELECT'\)/);
  });

  it("no later migration re-opens the door the entries assume closed", () => {
    // A file after 3976 that re-creates the policy or re-grants SELECT would
    // make the live object legitimate again; the entries must then go.
    const later = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f) && f > "3976_");
    for (const f of later) {
      const sql = read(f);
      assert.doesNotMatch(sql, /CREATE POLICY trip_events_crew_select/, `${f} re-creates trip_events_crew_select`);
      assert.doesNotMatch(sql, /GRANT\s+(SELECT|ALL)[^;]*ON\s+(TABLE\s+)?public\.trip_events\s+TO\s+[^;]*authenticated/i,
        `${f} re-grants SELECT on trip_events to authenticated`);
    }
  });

  it("the keys are spelled the way the auditor builds policy and grant keys", () => {
    const a = auditor();
    assert.ok(a.includes('"policy:trip_events.trip_events_crew_select",'),
      "policy keys are policy:<table>.<policy>");
    assert.ok(a.includes('"grant:trip_events.authenticated.select",'),
      "grant keys are grant:<table>.<role>.<privilege>");
    // anon never held the 2420 grant, so it must not be allowlisted.
    assert.ok(!a.includes('"grant:trip_events.anon.select"'));
  });
});

/**
 * Same binding for trip_invite_links. 0079 creates its two policies; 4396 drops
 * them and takes every client right on the table. The live policy-shape guard
 * (rlsPolicyShapeLive.test.ts) kept the owner policy in a shrink-only list, so
 * that entry has to go with the policy.
 */
describe("audit:schema ALLOWLIST — trip_invite_links' closed client door is earned, not assumed", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8");
  const auditor = () => readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");
  const OLD = ["trip_invite_links_owner", "trip_invite_links_public_read"] as const;
  const clientGrant = /GRANT\s[^;]*ON\s+(TABLE\s+)?(public\.)?trip_invite_links\s+TO\s+[^;]*\b(anon|authenticated|PUBLIC)\b/i;

  it("0079 still CLAIMS both policies — otherwise the entries are dead and must be deleted", () => {
    for (const policy of OLD) {
      assert.match(read("0079_trip_sub_tables.sql"), new RegExp(`^CREATE POLICY ${policy} ON trip_invite_links\\b`, "m"),
        `0079 no longer creates ${policy}; remove its ALLOWLIST entry`);
    }
  });

  it("4396 still DROPS both, REVOKES the client rights, and checks that they are gone", () => {
    const m4396 = read("4396_trip_invite_access.sql");
    for (const policy of OLD) {
      assert.match(m4396, new RegExp(`^DROP POLICY IF EXISTS ${policy} ON public\\.trip_invite_links;$`, "m"),
        `4396 no longer drops ${policy}, so live may legitimately carry it — the entry would hide real drift`);
    }
    assert.match(m4396, /^REVOKE ALL ON TABLE public\.trip_invite_links FROM PUBLIC, anon, authenticated;$/m);
    assert.match(m4396, /POSTCONDITION FAILED \(4396\): unexpected policy/);
    assert.doesNotMatch(m4396, clientGrant);
  });

  it("no other migration re-opens the door the entries assume closed", () => {
    for (const f of readdirSync(MIGRATIONS).filter((name) => /^\d{4}_.*\.sql$/.test(name) && !name.startsWith("0079_"))) {
      const sql = read(f);
      assert.doesNotMatch(sql, /CREATE\s+POLICY\s+"?trip_invite_links_(owner|public_read)"?/i, `${f} re-creates a dropped policy`);
      assert.doesNotMatch(sql, clientGrant, `${f} grants a client role on trip_invite_links`);
      // trips_insert_test exists in the baseline only. A migration that claimed it would need an entry too.
      assert.doesNotMatch(sql, /CREATE\s+POLICY\s+"?trips_insert_test"?/i, `${f} creates trips_insert_test`);
    }
  });

  it("the keys are spelled the way the auditor builds policy keys, and nothing else is let through", () => {
    const a = auditor();
    const allow = a.slice(a.indexOf("const ALLOWLIST = new Set(["), a.indexOf("]);", a.indexOf("const ALLOWLIST = new Set([")));
    const entries = [...allow.matchAll(/^\s*"([^"]*(?:trip_invite_link|trips_insert)[^"]*)",/gm)].map((m) => m[1]);
    assert.deepEqual(entries, OLD.map((policy) => `policy:trip_invite_links.${policy}`));
    assert.ok(!FOR_ALL_WITHOUT_WITH_CHECK_BASELINE.includes("trip_invite_links::trip_invite_links_owner"),
      "the live policy-shape guard would report this entry as stale once 4396 is applied");
  });
});

/**
 * 0067 / 0068 / 0103 → the 2026-08-19 baseline. Found by beta-db.yml
 * APPLY-PENDING run 38072653760 (certify stage 5: audit:schema listed exactly
 * these three policies missing on beta). Production replaced all three OUT OF
 * BAND before the structure snapshot, so the only record of the replacement is
 * baseline/20260819_baseline_structure.sql; no canonical migration drops the
 * old names. The entries are true exactly while the old files still claim the
 * old names, the baseline carries the stricter replacements and not the old
 * names, and nothing else in the chain re-creates an old name.
 */
describe("audit:schema ALLOWLIST — policies superseded in the baseline are earned, not assumed", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8");
  const baseline = () =>
    readFileSync(new URL("../../baseline/20260819_baseline_structure.sql", import.meta.url), "utf8");
  const auditor = () => readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");
  /** First file the baseline lacks — scripts/local-db/up.sh LOCAL_DB_FROM default. */
  const FIRST_POST_BASELINE = "2093";

  const OLD = [
    { file: "0067_reviews.sql", table: "reviews", policy: "Public read published reviews" },
    { file: "0068_stories.sql", table: "stories", policy: "Public read active non-expired stories" },
    { file: "0103_post_media.sql", table: "post_media", policy: "post_media_owner_write" },
  ] as const;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const createRe = (policy: string, table: string) =>
    new RegExp(String.raw`CREATE\s+POLICY\s+"?${esc(policy)}"?\s+ON\s+(?:public\.)?${table}\b`, "i");

  it("(a) 0067/0068/0103 still CREATE the old policies — otherwise the entries are dead", () => {
    for (const o of OLD) {
      assert.match(read(o.file), createRe(o.policy, o.table),
        `${o.file} no longer creates "${o.policy}"; remove its ALLOWLIST entry`);
    }
  });

  it("(b) the baseline carries the stricter replacements and none of the old names", () => {
    const b = baseline();
    for (const p of ["post_media_owner_insert", "post_media_owner_update", "post_media_owner_delete"]) {
      assert.match(b, new RegExp(String.raw`^CREATE POLICY ${p} ON public\.post_media FOR \w+ TO authenticated\b`, "m"),
        `baseline lacks ${p} TO authenticated; post_media_owner_write is no longer superseded`);
    }
    assert.match(b, /^CREATE POLICY post_media_service_role_all ON public\.post_media TO service_role USING \(true\)/m,
      "baseline lacks post_media_service_role_all");
    assert.match(b,
      /^CREATE POLICY "Public reads published public reviews" ON public\.reviews FOR SELECT USING \(\(\(state = 'published'::public\.review_state\) AND \(visibility = 'public'::public\.review_visibility\)\)\);$/m,
      "baseline lacks the visibility-scoped public review read");
    // stories: owner policy only; no SELECT (or ALL) policy that is not owner-scoped.
    const storyPolicies = b.match(/^CREATE POLICY .* ON public\.stories\b.*$/gm) ?? [];
    assert.ok(storyPolicies.length > 0, "baseline has no stories policy at all — cannot be the owner-only shape");
    for (const line of storyPolicies) {
      assert.match(line, /USING \(\(owner_id = auth\.uid\(\)\)\)/,
        `baseline stories policy is not owner-scoped, so a public read exists: ${line}`);
    }
    for (const o of OLD) {
      assert.doesNotMatch(b, createRe(o.policy, o.table), `baseline creates the old "${o.policy}"`);
    }
  });

  it("(c) no other migration (in particular none after the baseline) re-creates an old name", () => {
    const files = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
    assert.ok(files.some((f) => f >= FIRST_POST_BASELINE), "post-baseline migrations not found");
    for (const f of files) {
      const sql = read(f);
      for (const o of OLD) {
        if (f === o.file) continue;
        // Any other claimant would be silently exempted by the same key.
        assert.doesNotMatch(sql, createRe(o.policy, o.table),
          `${f} re-creates "${o.policy}" on ${o.table}; the ALLOWLIST entry would hide it going missing`);
      }
    }
  });

  it("(d) the keys are spelled exactly as the auditor builds policy keys", () => {
    const a = auditor();
    // The auditor's policy rule: add("policy", `${table}.${pol}`, …) with
    // name() lower-casing both identifiers (quoted names included).
    assert.ok(a.includes('add("policy", `${table}.${pol}`'), "policy key shape changed: policy:<table>.<policy>");
    assert.match(a, /function name\(m: RegExpMatchArray, i = 1\): string \{\s*return \(m\[i\] \?\? m\[i \+ 1\] \?\? ""\)\.toLowerCase\(\);/,
      "policy names are no longer lower-cased by name(); re-derive the keys");
    const allow = a.slice(a.indexOf("const ALLOWLIST = new Set(["), a.indexOf("]);", a.indexOf("const ALLOWLIST = new Set([")));
    for (const o of OLD) {
      const key = `policy:${o.table}.${o.policy.toLowerCase()}`;
      assert.ok(allow.includes(`"${key}",`), `ALLOWLIST lacks the exact key "${key}"`);
    }
    // The replacements are NOT allowlisted: their absence must still be reported.
    for (const k of ["post_media_owner_insert", "post_media_owner_update", "post_media_owner_delete",
      "post_media_service_role_all", "post_media_public_select"]) {
      assert.ok(!allow.includes(`"policy:post_media.${k}"`), `${k} must not be allowlisted`);
    }
    assert.ok(!allow.includes('"policy:reviews.public reads published public reviews"'));
    assert.ok(!allow.includes('"policy:stories.owner manages own stories"'));
    // And no whole-file skip: the other claims of 0067/0068/0103 stay audited.
    const skips = a.slice(a.indexOf("const SKIP_FILES = new Set(["), a.indexOf("]);", a.indexOf("const SKIP_FILES = new Set([")));
    for (const o of OLD) assert.ok(!skips.includes(`"${o.file}"`), `${o.file} must not be skipped whole`);
  });
});

/**
 * A function in ANOTHER schema is resolved in that schema, and only there.
 *
 * 3990, 3991 and 3993 are the first migrations to create functions outside
 * public and authz. The claim kept only the bare name, so live-DB run
 * 39458226185 reported all ten as missing from a database that had every one
 * (memory_snapshot_private ×6, memory_video_segments_private ×3,
 * memory_resurfacing_policy_private ×1). The false-positive cases must go green
 * and the mutation must stay red: a public or authz function of the same bare
 * name must NOT satisfy a claim on the private one.
 */
describe("audit:schema — a function in another schema resolves in THAT schema", () => {
  const PRIVATE = [
    "memory_snapshot_private.enabled", "memory_snapshot_private.capture_provenance",
    "memory_snapshot_private.canonical_json", "memory_snapshot_private.refuse_update",
    "memory_snapshot_private.prepare", "memory_snapshot_private.revoke_sources",
    "memory_video_segments_private.erase_with_source", "memory_video_segments_private.as_json",
    "memory_video_segments_private.execute", "memory_resurfacing_policy_private.lock_owner",
  ];
  const grantClaim = (key: string) =>
    ({ kind: "grantfn", key: `grantfn:${key}`, label: `grant execute on ${key}` }) as any;

  it("keys another schema's function with its schema; public, authz and unqualified stay bare", () => {
    assert.equal(functionClaimKey("memory_snapshot_private", "enabled"), "memory_snapshot_private.enabled");
    assert.equal(functionClaimKey('"Memory_Snapshot_Private"', "Enabled"), "memory_snapshot_private.enabled");
    for (const s of ["public", "PUBLIC", "authz", undefined, ""]) {
      assert.equal(functionClaimKey(s, "trip_kernel_execute"), "trip_kernel_execute", `schema ${s} keeps the bare key`);
    }
  });

  it("THE DEFECT: the ten private functions are NOT missing when live in their schemas", () => {
    const live = schema([], [], { qualifiedFunctions: new Set(PRIVATE) });
    for (const fn of PRIVATE) assert.equal(isMissing(fnClaim(fn), live), false, `${fn} exists`);
  });

  it("THE MUTATION: absent from its own schema it is MISSING, whatever public or authz holds", () => {
    const live = schema(["enabled", "execute", "prepare"], ["lock_owner"], {
      qualifiedFunctions: new Set(["memory_video_segments_private.as_json"]),
    });
    for (const fn of ["memory_snapshot_private.enabled", "memory_video_segments_private.execute",
      "memory_snapshot_private.prepare", "memory_resurfacing_policy_private.lock_owner"]) {
      assert.equal(isMissing(fnClaim(fn), live), true, `${fn} must not be satisfied by a bare-name twin`);
    }
  });

  it("a grant on a private function is checked against THAT schema's grants", () => {
    const key = "memory_resurfacing_policy_private.lock_owner.service_role";
    const fnLive = { qualifiedFunctions: new Set(["memory_resurfacing_policy_private.lock_owner"]) };
    assert.equal(isMissing(grantClaim(key), schema([], [], { ...fnLive, qualifiedRoutineGrants: new Set([key]) })), false);
    assert.equal(isMissing(grantClaim(key), schema([], [], fnLive)), true, "an absent grant is reported");
    assert.equal(
      isMissing(grantClaim(key), schema([], [], { ...fnLive, routineGrants: new Set(["lock_owner.service_role"]) })),
      true,
      "a public grant on a same-named function does not satisfy it",
    );
    assert.equal(isMissing(grantClaim(key), schema([], [])), false, "an absent function is its own finding, not the grant's");
  });

  it("the migrations still create these functions in these schemas", () => {
    const sql = (f: string) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8");
    const created = (text: string, schemaName: string) =>
      [...text.matchAll(new RegExp(String.raw`create\s+(?:or\s+replace\s+)?function\s+${schemaName}\.([a-z_0-9]+)`, "gi"))]
        .map((m) => `${schemaName}.${m[1].toLowerCase()}`);
    const found = new Set([
      ...created(sql("3990_memory_snapshots.sql"), "memory_snapshot_private"),
      ...created(sql("3991_memory_video_segments.sql"), "memory_video_segments_private"),
      ...created(sql("3993_owner_resurfacing_policy.sql"), "memory_resurfacing_policy_private"),
    ]);
    assert.deepEqual([...found].sort(), [...PRIVATE].sort());
  });
});


describe("audit:schema — private indexes and Realtime policies retain their namespace", () => {
  it("a same-named public index cannot satisfy a private monitor index", () => {
    const key = relationClaimKey("intelligence_monitor", "snapshots_system_time");
    const claim = { kind: "index" as const, key: `index:${key}`, label: key };
    assert.equal(isMissing(claim, schema([], [], { indexes: new Set(["snapshots_system_time"]) })), true);
    assert.equal(isMissing(claim, schema([], [], { indexes: new Set([key]) })), false);
    assert.equal(isMissing(claim, schema([], [])), true);
  });
  it("a public or storage policy twin cannot satisfy a Realtime message policy", () => {
    const key = `${relationClaimKey("realtime", "messages")}.media_generation_receive`;
    const claim = { kind: "policy" as const, key: `policy:${key}`, label: key };
    for (const other of ["messages.media_generation_receive", "storage.messages.media_generation_receive"])
      assert.equal(isMissing(claim, schema([], [], { policies: new Set([other]) })), true);
    assert.equal(isMissing(claim, schema([], [], { policies: new Set([key]) })), false);
    assert.equal(isMissing(claim, schema([], [])), true);
  });
});

/**
 * 4399 closed every table the app does not read itself, so each older "GRANT ... TO anon /
 * authenticated" on those tables is a claim the live database no longer meets. The entries are held
 * to both sides: an old file still grants it, and 4399 still closes it.
 */
describe("audit:schema ALLOWLIST — the grants 4399 took back are exactly the ones it lists", () => {
  const MIGRATIONS = new URL("../migrations/", import.meta.url);
  const FILE = "4399_client_database_access.sql";
  const read = (f: string) => readFileSync(new URL(f, MIGRATIONS), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
  const closed = new Set([...read(FILE).split("END LOOP;")[0]!.split("FOREACH t IN ARRAY ARRAY[")[1]!.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]!));
  closed.add("rent_buddy_packages"); // columns only, which a table grant does not show
  /** The auditor's own reading of a GRANT on a table. */
  const claims = (f: string) => [...read(f).matchAll(
    /grant\s+([a-z, ]+?)\s+on\s+(?!function|schema|sequence|all)(?:table\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s+to\s+([a-z_][a-z0-9_]*)/gi)]
    .filter((m) => closed.has(m[2]!.toLowerCase()) && /^(anon|authenticated)$/i.test(m[3]!) && !/\ball\b/i.test(m[1]!))
    .flatMap((m) => m[1]!.split(",").map((p) => `grant:${m[2]}.${m[3]}.${p.trim()}`.toLowerCase()));
  const files = readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.*\.sql$/.test(f));
  const auditor = readFileSync(new URL("../scripts/auditMigrationsVsLive.ts", import.meta.url), "utf8");

  it("every entry is still granted by an older file, and every such grant has an entry", () => {
    assert.ok(closed.size > 300, "4399's list was not read");
    assert.match(auditor, /^ {2}\.\.\.CLIENT_GRANTS_CLOSED_BY_4399,/m);
    const granted = new Set(files.filter((f) => f < FILE).flatMap(claims).filter((k) => !auditor.includes(`"${k}"`)));
    assert.deepEqual([...CLIENT_GRANTS_CLOSED_BY_4399].sort(), [...granted].sort());
  });

  it("no later file opens one of these tables again", () => {
    assert.deepEqual(files.filter((f) => f > FILE).flatMap((f) => claims(f).map((c) => `${f}: ${c}`)), []);
  });
});

describe("migration audit guidance", () => {
  it("counts repeated D1 claims once for advice and leaves every missing grant reportable", () => {
    const sql = readFileSync(new URL("../migrations/4383_restore_service_grants.sql", import.meta.url), "utf8");
    const keys = Array.from(sql.matchAll(/GRANT (SELECT|INSERT) ON TABLE public\.(\w+) TO service_role;/g),
      ([, privilege, table]) => `grant:${table}.service_role.${privilege.toLowerCase()}`);
    assert.equal(keys.length, 4);
    const missing = [...keys, ...keys, keys[0]!];
    assert.match(migrationGapAdvice(missing), /D1: 4.*Keep 4383 skipped/);
    const live = schema([], [], { relations: new Set(keys.map(key => key.slice("grant:".length).split(".")[0]!)) });
    for (const key of missing) {
      assert.ok(isMissing({ kind: "grant", key, label: key }, live));
    }
    assert.equal(missing.length, 9);
  });

  it("does not assume a mixed history for other privileges, roles or relations", () => {
    const advice = migrationGapAdvice([
      "grant:recommendations.service_role.insert",
      "grant:recommendations.authenticated.select",
      "grant:archive.recommendations.service_role.select",
      "column:recommendations.created_at",
    ]);
    assert.match(advice, /release holds/);
    assert.doesNotMatch(advice, /4383|D1/);
  });
});
