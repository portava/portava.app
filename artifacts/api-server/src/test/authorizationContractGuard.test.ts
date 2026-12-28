/**
 * authorizationContractGuard.test.ts — self-test for the authorization regression guard.
 *
 * Exercises the guard's PURE evaluator (evaluateContract) with a clean live state
 * derived from the committed contract, then perturbs it once per invariant to prove
 * each regression is caught:
 *   1. restored broad table-level client grant,
 *   2. a new client-writable column (server-derived column exposed),
 *   3. an unapproved RLS policy (and a removed approved policy).
 *
 * Pure and offline — part of the curated `npm test`, no live database. The live
 * comparison against the CI database is what check:authorization-contract runs.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contractForReceipts, usesShadowRetention, verifiedRevocations } from "../scripts/lib/ciGrantHistory.js";
import {
  evaluateContract,
  loadContract,
  type Contract,
  type GrantRow,
  type ColRow,
  type PolicyRow,
} from "../security/authorizationContract.js";

// Expand the committed contract into the exact live rows that would satisfy it.
function cleanState(contract: Contract): { grants: GrantRow[]; cols: ColRow[]; pols: PolicyRow[] } {
  const grants: GrantRow[] = [];
  const cols: ColRow[] = [];
  const pols: PolicyRow[] = [];
  for (const [table, c] of Object.entries(contract.tables)) {
    for (const [role, privs] of Object.entries(c.tableGrants)) {
      for (const p of privs) grants.push({ table_name: table, grantee: role, privilege_type: p });
    }
    for (const [role, list] of Object.entries(c.insertCols)) {
      for (const col of list) cols.push({ table_name: table, grantee: role, privilege_type: "INSERT", column_name: col });
    }
    for (const [role, list] of Object.entries(c.updateCols)) {
      for (const col of list) cols.push({ table_name: table, grantee: role, privilege_type: "UPDATE", column_name: col });
    }
    for (const p of c.policies) pols.push({ table_name: table, name: p.name, cmd: p.cmd, permissive: p.permissive, roles: p.roles });
  }
  return { grants, cols, pols };
}

describe("authorization contract guard (self-test)", () => {
  const contract = loadContract();

  it("the committed contract is well-formed", () => {
    assert.ok(Object.keys(contract.tables).length >= 10, "expected the 10 protected tables");
    for (const [t, c] of Object.entries(contract.tables)) {
      assert.ok(c.tableGrants, `${t}: tableGrants missing`);
      assert.ok(Array.isArray(c.policies), `${t}: policies missing`);
    }
  });

  it("recognizes only verified post_media receipts and rejects restored upload privileges", () => {
    const row = { filename: "4047_post_media_owner_descriptions.sql",
      checksum: "81acf3f0401c3fc4038fa369ee88ae8aaeb9659638c9e1bee8edfb8f2c8e89cd" };
    assert.equal(contractForReceipts(contract, []), contract);
    assert.throws(() => contractForReceipts(contract, [{ ...row, checksum: "wrong" }]));
    const restricted = contractForReceipts(contract, [row]);
    const { grants, cols, pols } = cleanState(restricted);
    assert.deepEqual(evaluateContract(restricted, grants, cols, pols), []);
    assert.deepEqual(restricted.tables.post_media.insertCols, {});
    assert.deepEqual(restricted.tables.post_media.updateCols, { authenticated: ["caption", "alt_text"] });
    for (const privilege_type of ["INSERT", "UPDATE"]) {
      const extra = { table_name: "post_media", column_name: "width", privilege_type, grantee: "authenticated" };
      assert.match(evaluateContract(restricted, grants, [...cols, extra], pols).join(" "), /NEWLY CLIENT-WRITABLE/);
    }
  });

  it("requires genuine receipts and effective denial of the exact superseded grants", () => {
    const row = { filename: "4075_discovery_shadow_event_retention.sql",
      checksum: "07b668988e727b9e26f1c9cffd08e3f8e2add0e1907735af002ec6739e2e67f3", permitted: false };
    const key = "discovery_shadow_serves.service_role.select";
    const scoped = { receipt: row.checksum, helper: true, view: true, control_view: true, raw_read: false, safe_view: true };
    const legacy = { receipt: null, helper: false, view: false, control_view: false, raw_read: true, safe_view: false };
    assert.equal(usesShadowRetention(legacy), false);
    assert.equal(usesShadowRetention(scoped), true);
    for (const change of [{ receipt: null }, { receipt: "wrong" }, { helper: false }, { view: false },
      { control_view: false }, { raw_read: true }, { safe_view: false }]) {
      assert.throws(() => usesShadowRetention({ ...scoped, ...change }), /unsafe/);
    }
    assert.throws(() => usesShadowRetention(undefined), /Missing/);
    assert.equal(verifiedRevocations([], new Set()).size, 0);
    assert.deepEqual([...verifiedRevocations([row], new Set())], [
      ["2092_discovery_shadow_serves.sql", "grant:" + key],
      ["2093_discovery_shadow_serves_grants.sql", "grant:" + key],
    ]);
    assert.throws(() => verifiedRevocations([row], new Set([key])), /revoked/);
    for (const permitted of [true, null]) {
      assert.throws(() => verifiedRevocations([{ ...row, permitted }], new Set()), /revoked/);
    }
    assert.throws(() => verifiedRevocations([{ ...row, checksum: "wrong" }], new Set()), /receipt/);
    assert.throws(() => verifiedRevocations([{ ...row, filename: "4075_other.sql" }], new Set()), /receipt/);
  });

  it("a live state that matches the contract yields ZERO violations", () => {
    const { grants, cols, pols } = cleanState(contract);
    const v = evaluateContract(contract, grants, cols, pols);
    assert.deepEqual(v, [], `expected no violations, got:\n${v.join("\n")}`);
  });

  it("INVARIANT 1: a restored broad table-level client grant is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    // simulate a migration re-granting authenticated INSERT on discovery_places
    grants.push({ table_name: "discovery_places", grantee: "authenticated", privilege_type: "INSERT" });
    const v = evaluateContract(contract, grants, cols, pols);
    assert.equal(v.length, 1, `expected exactly one violation, got:\n${v.join("\n")}`);
    assert.match(v[0], /discovery_places/);
    assert.match(v[0], /BROADENED: \+\[INSERT\]/);
  });

  it("INVARIANT 2: a newly client-writable (server-derived) column is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    // simulate exposing hidden_gems.status to authenticated UPDATE
    cols.push({ table_name: "hidden_gems", grantee: "authenticated", privilege_type: "UPDATE", column_name: "status" });
    const v = evaluateContract(contract, grants, cols, pols);
    assert.equal(v.length, 1, `expected exactly one violation, got:\n${v.join("\n")}`);
    assert.match(v[0], /hidden_gems/);
    assert.match(v[0], /NEWLY CLIENT-WRITABLE .*\+\[status\]/);
  });

  it("INVARIANT 2b: trust_level re-exposed on hidden_gem_visits INSERT is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    cols.push({ table_name: "hidden_gem_visits", grantee: "authenticated", privilege_type: "INSERT", column_name: "trust_level" });
    const v = evaluateContract(contract, grants, cols, pols);
    assert.equal(v.length, 1);
    assert.match(v[0], /hidden_gem_visits/);
    assert.match(v[0], /\+\[trust_level\]/);
  });

  it("INVARIANT 3: an unapproved new RLS policy is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    pols.push({ table_name: "posts", name: "posts_public_write", cmd: "UPDATE", permissive: true, roles: ["authenticated"] });
    const v = evaluateContract(contract, grants, cols, pols);
    assert.equal(v.length, 1);
    assert.match(v[0], /posts/);
    assert.match(v[0], /UNAPPROVED RLS policy present.*posts_public_write/);
  });

  it("INVARIANT 3b: a removed approved RLS policy is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    const filtered = pols.filter((p) => !(p.table_name === "posts" && p.name === "posts_update"));
    const v = evaluateContract(contract, grants, cols, filtered);
    assert.equal(v.length, 1);
    assert.match(v[0], /approved RLS policy missing.*posts_update/);
  });

  it("a policy whose roles change (e.g. authenticated -> public) is caught", () => {
    const { grants, cols, pols } = cleanState(contract);
    const p = pols.find((x) => x.table_name === "posts" && x.name === "posts_update");
    assert.ok(p);
    p!.roles = ["public"]; // was ['authenticated']
    const v = evaluateContract(contract, grants, cols, pols);
    // one removed (the authenticated version) + one added (the public version)
    assert.ok(v.some((m) => /posts_update.*public/.test(m)) || v.some((m) => /posts_update.*authenticated/.test(m)), v.join("\n"));
  });
});
