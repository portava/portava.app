/**
 * The chargeback recovery shell (src/scripts/recoverTrailChargebacks.ts) refuses before it builds a client.
 *
 * The shell can construct a service client and, with --apply, post to the journal. This runs the REAL shell
 * in a child process, as an operator would, against synthetic targets, and proves both gates in order:
 *
 *   1. the strict front door (src/lib/ciSupabaseGuard.mjs, its first import): production, an unsanctioned
 *      project, a missing allowlist and the loopback URL the test script pins are each refused, exit 2;
 *   2. the intended target (src/scripts/lib/trailChargebackRecoveryCore.ts): with the sanctioned project
 *      configured, a run that names no target, or names another, is refused, exit 2.
 *
 * Every case is a refusal; no case is allowed to proceed, so no case can dial anything. The child is also
 * given a `fetch` that throws, so a regressed gate surfaces here as "tried the network", never as a request.
 * Its PATH is node's own directory and /usr/bin:/bin, so no Supabase CLI is visible to the policy script.
 * The refs are synthetic. In-process refusal cases, and the confirmed path over a fixture ledger, are in
 * src/test/trailFundingSnapshot.test.ts.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, "../..");
const SHELL = resolve(HERE, "../scripts/recoverTrailChargebacks.ts");
const NO_NETWORK = "data:text/javascript,globalThis.fetch=async()=>{throw new Error('this run tried the network')};";

/** The shell, as an operator runs it, with only the environment given here. */
function shell(env: Record<string, string>, args: readonly string[]) {
  const r = spawnSync(process.execPath, ["--import", "tsx/esm", "--import", NO_NETWORK, SHELL, ...args], {
    cwd: PACKAGE,
    encoding: "utf8",
    timeout: 120_000,
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: process.env["TMPDIR"] ?? "/tmp", ...env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const KEY = { SUPABASE_SERVICE_ROLE_KEY: "fixture" };
const ALLOWLIST = { CI_SUPABASE_PROJECT_REF: "cifixture", KNOWN_PROD_PROJECT_REF: "prodfixture" };

describe("the chargeback recovery shell refuses before it builds a client", () => {
  const refusedByFrontDoor: Array<[string, Record<string, string>]> = [
    ["the declared production project", { ...KEY, SUPABASE_URL: "https://prodfixture.supabase.co", CI_SUPABASE_PROJECT_REF: "prodfixture", KNOWN_PROD_PROJECT_REF: "prodfixture" }],
    ["a project that is not the sanctioned one", { ...KEY, ...ALLOWLIST, SUPABASE_URL: "https://otherfixture.supabase.co" }],
    ["no allowlist configured", { ...KEY, SUPABASE_URL: "https://cifixture.supabase.co" }],
    ["the loopback URL the unit-test script pins", { ...KEY, ...ALLOWLIST, SUPABASE_URL: "http://127.0.0.1:9" }],
  ];
  for (const [name, env] of refusedByFrontDoor) {
    it(`front door: ${name}, even with --target naming it and --apply`, () => {
      const ref = /^https:\/\/([a-z0-9]+)\.supabase\.co$/.exec(env["SUPABASE_URL"] ?? "")?.[1] ?? "cifixture";
      const r = shell(env, [`--target=${ref}`, "--apply"]);
      assert.equal(r.status, 2, r.err);
      assert.match(r.err, /\[ciSupabaseGuard\] REFUSED\. This process can reach a live Supabase project/);
      assert.doesNotMatch(r.err + r.out, /tried the network|"mode"/);
      assert.equal(r.out.includes("Nothing was read or posted"), false, "the shell's own code never ran");
    });
  }

  const refusedByTarget: Array<[string, readonly string[], RegExp]> = [
    ["no --target", ["--apply"], /No --target/],
    ["a --target that is not the configured project", ["--target=prodfixture", "--apply"], /not the one named/],
    ["a --target given as a URL", ["--target=https://cifixture.supabase.co"], /bare project ref/],
  ];
  for (const [name, args, why] of refusedByTarget) {
    it(`intended target: the sanctioned project is configured, but ${name}`, () => {
      const r = shell({ ...KEY, ...ALLOWLIST, SUPABASE_URL: "https://cifixture.supabase.co" }, args);
      assert.equal(r.status, 2, r.err + r.out);
      assert.match(r.out, why);
      assert.match(r.out, /Nothing was read or posted/);
      assert.match(r.err + r.out, /Supabase allowlist asserted in-process/, "the front door ran first, and passed");
      assert.doesNotMatch(r.err + r.out, /tried the network|"mode"/);
    });
  }
});
