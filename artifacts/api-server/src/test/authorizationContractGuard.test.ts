/**
 * authorizationContractGuard.test.ts — self-test for the authorization regression guard.
 *
 * Exercises the guard's PURE evaluator (evaluateContract) with a clean live state
 * derived from the committed contract, then perturbs it once per invariant to prove
 * each regression is caught:
 *   1. restored broad table-level client grant,
 *   2. a new client-writable column (server-derived column exposed),
 *   3. an unapproved RLS policy (and a removed approved policy).
 * A rule that a database MAY carry is accepted in its exact form only.
 *
 * Pure and offline — part of the curated `npm test`, no live database. The live
 * comparison against the CI database is what check:authorization-contract runs.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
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

  describe("a rule that may be there: rb_anonymous_review_read of an earlier review design", () => {
    const TABLE = "rent_buddy_reviews";
    const earlier: PolicyRow = {
      table_name: TABLE, name: "rb_anonymous_review_read", cmd: "SELECT", permissive: false, roles: ["anon", "authenticated"],
      using: "((anonymous_public_id IS NULL) OR (reviewer_id = ( SELECT auth.uid() AS uid)))", check: null,
    };
    const verdict = (rule: PolicyRow, by: Contract = contract): string[] => {
      const { grants, cols, pols } = cleanState(contract);
      return evaluateContract(by, grants, cols, [...pols, rule]);
    };

    it("is accepted in its exact form", () => assert.deepEqual(verdict(earlier), []));

    it("may be missing", () => {
      assert.equal(contract.tables[TABLE].optionalPolicies?.[0]?.name, earlier.name);
      const { grants, cols, pols } = cleanState(contract);
      assert.deepEqual(evaluateContract(contract, grants, cols, pols), []);
    });

    for (const [what, change] of Object.entries<Partial<PolicyRow>>({
      "a permissive rule of the same name": { permissive: true },
      "another expression": { using: "true" },
      "an expression that only begins like it": { using: String(earlier.using).replace("auth.uid() AS uid)", "auth.uid() AS uid) OR true") },
      "the expression in other letters": { using: String(earlier.using).toLowerCase() },
      "the expression in other blanks": { using: String(earlier.using).replaceAll("( ", "(") },
      "no expression": { using: null },
      "an expression that was not read": { using: undefined },
      "an additional WITH CHECK": { check: "true" },
      "a WITH CHECK that was not read": { check: undefined },
      "another command": { cmd: "ALL" },
      "other roles": { roles: ["authenticated"] },
      "every role": { roles: ["public"] },
      "one role more": { roles: [...earlier.roles, "service_role"] },
      "another name": { name: "rb_anonymous_review_read_2" },
      "another table": { table_name: "reviews" },
    })) {
      it(`${what} stays a violation`, () => {
        const v = verdict({ ...earlier, ...change });
        assert.equal(v.length, 1, v.join("\n"));
        assert.match(v[0], /UNAPPROVED RLS policy present: rb_anonymous_review_read/);
      });
    }

    const withRule = (...rules: object[]): string => {
      const c = structuredClone(contract) as unknown as { tables: Record<string, { optionalPolicies: object[] }> };
      c.tables[TABLE].optionalPolicies = rules;
      return JSON.stringify(c);
    };
    const entry = { name: earlier.name, cmd: earlier.cmd, permissive: false, roles: earlier.roles, using: earlier.using, check: null };

    it("the loader refuses an optional rule that is permissive or not exact, and takes the exact one", () => {
      assert.deepEqual(loadContract(withRule(entry)).tables[TABLE].optionalPolicies, [entry]);
      for (const wrong of [
        { ...entry, permissive: true }, { ...entry, permissive: undefined }, { ...entry, permissive: "false" },
        { ...entry, using: undefined }, { ...entry, using: null }, { ...entry, using: " " }, { ...entry, check: undefined },
        { ...entry, roles: [] }, { ...entry, cmd: undefined }, { ...entry, name: "rb_review_own" },
        { ...entry, roles: ["anon", ""] }, { ...entry, roles: ["anon", null] }, { ...entry, name: undefined }, { ...entry, name: " " },
      ]) for (const rules of [[wrong], [entry, wrong]]) assert.throws(() => loadContract(withRule(...rules)), /rent_buddy_reviews.*optional RLS policy/, JSON.stringify(rules));
    });

    it("a required rule that is missing beside it is still a violation", () => {
      const { grants, cols, pols } = cleanState(contract);
      for (const there of [[], [earlier]]) for (const gone of contract.tables[TABLE].policies) {
        const v = evaluateContract(contract, grants, cols, [...pols.filter((p) => p.table_name !== TABLE || p.name !== gone.name), ...there]);
        assert.equal(v.length, 1, v.join("\n"));
        assert.ok(v[0].includes(TABLE) && v[0].includes(gone.name), v[0]);
      }
    });

    it("no other table has an optional rule", () =>
      assert.deepEqual(Object.entries(contract.tables).flatMap(([t, c]) => (c.optionalPolicies ?? []).map((p) => `${t}.${p.name}`)), [`${TABLE}.${earlier.name}`]));

    it("a permissive rule is not accepted even when the loader was passed by", () => {
      const by = structuredClone(contract);
      by.tables[TABLE].optionalPolicies = [{ ...entry, permissive: true } as never];
      assert.equal(verdict({ ...earlier, permissive: true }, by).length, 1);
    });
  });
});
