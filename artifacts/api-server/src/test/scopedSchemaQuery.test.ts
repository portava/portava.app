import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateFlags, scanFlagReads } from "../lib/capability/prerequisitesCore.js";
import { scopedSchemaQuery } from "../lib/capability/scopedSchemaQuery.js";
import { peopleNameCandidates } from "../lib/peopleNameSearch.js";
import { postMediaDescriptionColumns } from "../lib/postMediaOverlay.js";

it("withholds partial rows and distinguishes a missing named rollout RPC from an outage", async () => {
  const error = { code: "PGRST202", message: "Could not find the function public.discovery_people_name_matches" };
  const service = { rpc() { throw error; } };
  const result = await peopleNameCandidates(service, "œ", "viewer", "id, name", q => q);
  assert.equal(result.data, null);
  assert.equal(result.error?.unavailableSchema, "peopleNames");
  for (const issue of [error, { ...error, message: "unknown other_function" }, { ...error, code: "42501" }]) {
    const read = await scopedSchemaQuery("peopleNames", async () => ({ data: ["ineligible"], error: issue }));
    assert.equal(read.data, null);
    assert.equal(read.error?.unavailableSchema, issue === error ? "peopleNames" : undefined);
  }
});

it("does not apply a media schema probe from one database client to another", async () => {
  const client = (error: unknown) => ({ from: () => ({ select: () => ({ limit: () => Promise.resolve({ error }) }) }) });
  const installed = client(null);
  const older = client({ code: "42703", message: "column post_media.caption does not exist" });
  assert.match(await postMediaDescriptionColumns(installed), /alt_text/);
  assert.equal(await postMediaDescriptionColumns(older), "");
  assert.match(await postMediaDescriptionColumns(installed), /caption/);
});

it("keeps new unguarded uses visible alongside an independently refused query", () => {
  const root = mkdtempSync(join(tmpdir(), "scoped-query-"));
  try {
    mkdirSync(join(root, "lib", "capability"), { recursive: true });
    const route = join(root, "route.ts");
    const prefix = 'import { scopedSchemaQuery as guard } from "./lib/capability/scopedSchemaQuery.js";\n';
    const guarded = 'await guard("peopleNames", () => sc.rpc("discovery_people_name_matches"));';
    const query = 'await sc.rpc("discovery_people_name_matches");';
    const db = { tables: new Map(), functions: new Set<string>(), enums: new Set<string>(), flags: new Map([["enabled", true]]), projectRef: "test", capturedAt: "" };
    function finding(imports: string, body: string) {
      writeFileSync(route, imports + 'async function test(sc) { if (await isFlagEnabled(sc, "enabled")) { ' + body + ' } }');
      return evaluateFlags(scanFlagReads(root), db, {})[0]!;
    }
    const safe = finding(prefix, guarded);
    assert.deepEqual(safe.queryGuarded.map(x => x.key), ["discovery_people_name_matches()"]);
    assert.deepEqual(safe.missing, []);
    for (const body of [guarded + query, query + guarded, guarded.replace("peopleNames", "tagBinding"), guarded.replace("() => sc.rpc", "() => { return sc.rpc").replace('"));', '"); });')]) {
      assert.equal(finding(prefix, body).classification, "unguarded");
    }
    assert.equal(finding(prefix.replace("./lib/capability/scopedSchemaQuery.js", "./unrelated.js"), guarded).classification, "unguarded");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
