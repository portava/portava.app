#!/usr/bin/env node
/**
 * Integrate the two review-release drafts into the numbered chain (#7).
 * The coordinator chooses the numbers; this does the rest mechanically:
 *
 *   node migration-drafts/integrate.mjs --receipt 4319 --stamp 4320 [--date 2026-12-16]
 *
 *  1. moves each draft to src/migrations/<N>_<name>.sql (header marks it numbered)
 *     and its rollback to db/rollback/<date>-<N>-<name>-rollback.sql;
 *  2. registers the receipt's PostgREST names in v2MigrationContracts (sha256 of
 *     the bytes), the rent_buddy_enabled prerequisites (v2SchemaCapability and
 *     checkFlagSchemaPrerequisites), and the class-B ledger
 *     (test/fixtures/unappliedSchemaReads.json);
 *  3. widens the capability probe's ledger window to include the receipt number;
 *  4. removes the DB suites' self-application of the drafts (the chain applies them).
 *
 * The stamp migration adds no PostgREST name, so it has no capability contract.
 * DEPLOY ORDER: apply both migrations to a target before the API that calls
 * them. Until the receipt's ledger row is present the capability gate refuses
 * the four RPCs (fail-closed: the sweeper logs and retries; approval succeeds and
 * its effects stay owed), so the reverse order loses nothing but is noisy.
 * Run from artifacts/api-server. Idempotence is not attempted: run once.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const receipt = arg("--receipt"), stamp = arg("--stamp");
const date = arg("--date") ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}$/.test(receipt ?? "") || !/^\d{4}$/.test(stamp ?? "") || receipt === stamp || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error("usage: integrate.mjs --receipt NNNN --stamp MMMM [--date YYYY-MM-DD]"); process.exit(2);
}
const MIG = "src/migrations", ROLL = "../../db/rollback";
for (const n of [receipt, stamp]) {
  const taken = (await import("node:fs")).readdirSync(MIG).filter((f) => f.startsWith(n + "_"));
  if (taken.length) { console.error(`number ${n} is taken: ${taken.join(", ")}`); process.exit(1); }
}

function edit(file, from, to) {
  const text = readFileSync(file, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file}: expected exactly one occurrence of ${JSON.stringify(from.slice(0, 80))}`);
  writeFileSync(file, text.replace(from, to));
}

// 1. Move the drafts.
const moves = [[receipt, "rab_review_release_effects"], [stamp, "stamp_non_repeatable_once"]];
mkdirSync(ROLL, { recursive: true });
for (const [n, name] of moves) {
  const target = join(MIG, `${n}_${name}.sql`);
  const body = readFileSync(`migration-drafts/${name}.sql`, "utf8")
    .replace(/^-- DRAFT — not in the numbered chain[^\n]*\n/, `-- ${n}_${name}.sql — rollback: db/rollback/${date}-${n}-${name.replace(/_/g, "-")}-rollback.sql\n`);
  writeFileSync(target, body);
  renameSync(`migration-drafts/${name}.rollback.sql`, join(ROLL, `${date}-${n}-${name.replace(/_/g, "-")}-rollback.sql`));
  (await import("node:fs")).rmSync(`migration-drafts/${name}.sql`);
}

// 2a. The probe reads ledger rows by filename range; include the receipt.
{
  const file = "src/lib/capability/v2SchemaCapability.ts";
  const m = /filename\.gte\.4200,filename\.lt\.(\d{4})\)&limit=(\d+)/.exec(readFileSync(file, "utf8"));
  if (!m) throw new Error("ledger window not found");
  const upper = Math.max(Number(m[1]), Number(receipt) + 1);
  const limit = Math.max(Number(m[2]), upper - 4200 + 1);
  if (Number(receipt) < 4200) throw new Error("the receipt number must be >= 4200 to fall inside the v2 ledger window");
  edit(file, m[0], `filename.gte.4200,filename.lt.${upper})&limit=${limit}`);
}

// Line insertions below move doc citations into these files: snapshot them so
// every cited line can be mapped old → new afterwards (insertions only).
const SHIFTED = ["src/lib/capability/v2MigrationContracts.ts", "src/lib/capability/v2SchemaCapability.ts", "src/scripts/checkFlagSchemaPrerequisites.ts"];
const before = new Map(SHIFTED.map((f) => [f, readFileSync(f, "utf8").split("\n")]));

// 2. Register the receipt's names.
const receiptFile = `${receipt}_rab_review_release_effects.sql`;
const digest = createHash("sha256").update(readFileSync(join(MIG, receiptFile))).digest("hex");
const names = ["rab_claim_review_effects()", "rab_review_effect_due()", "rab_review_effects_backlog()", "rab_settle_review_effect()"];
{
  const file = "src/lib/capability/v2MigrationContracts.ts";
  const text = readFileSync(file, "utf8");
  const line = `  [${JSON.stringify(receiptFile)}, ${JSON.stringify(digest)}, [${names.map((x) => JSON.stringify(x)).join(", ")}]],\n`;
  const close = text.lastIndexOf("];");
  if (close < 0) throw new Error("contracts array end not found");
  writeFileSync(file, text.slice(0, close) + line + text.slice(close));
}
for (const [file, indent] of [["src/lib/capability/v2SchemaCapability.ts", "    "], ["src/scripts/checkFlagSchemaPrerequisites.ts", "      "]]) {
  // Keep each list sorted: insert every name before the first entry that sorts after it.
  for (const name of names) {
    const lines = readFileSync(file, "utf8").split("\n");
    const anchor = lines.findIndex((l) => l === `${indent}"rab_release_due_reviews()",`);
    if (anchor < 0) throw new Error(`${file}: rent_buddy_enabled list anchor not found`);
    let start = anchor; while (lines[start - 1]?.startsWith(`${indent}"`)) start--;
    let end = anchor; while (lines[end + 1]?.startsWith(`${indent}"`)) end++;
    let at = start; while (at <= end && lines[at].trim().slice(1, -2) < name) at++;
    lines.splice(at, 0, `${indent}${JSON.stringify(name)},`);
    writeFileSync(file, lines.join("\n"));
  }
}
{
  const file = "src/test/fixtures/unappliedSchemaReads.json";
  const lines = readFileSync(file, "utf8").split("\n");
  const add = { "src/routes/rentABuddy.ts": ["function rab_claim_review_effects", "function rab_review_effect_due", "function rab_settle_review_effect"],
    "src/lib/rentBuddyRequestSweeper.ts": ["function rab_review_effects_backlog"] };
  for (const [src, extra] of Object.entries(add)) {
    const i = lines.findIndex((l) => l.includes(`"file": ${JSON.stringify(src)}`) && l.includes('"verdict": "gated"'));
    if (i < 0) throw new Error(`${file}: no gated entry for ${src}`);
    lines[i] = lines[i].replace(/"names": \[([^\]]*)\]/, (_, inner) => {
      const list = [...JSON.parse(`[${inner}]`), ...extra].sort();
      return `"names": [${list.map((x) => JSON.stringify(x)).join(", ")}]`;
    });
  }
  writeFileSync(file, lines.join("\n"));
}

// 3b. Repoint doc citations (file:line and file:a-b) to the lines' new positions.
{
  const { execFileSync } = await import("node:child_process");
  const maps = new Map();
  for (const f of SHIFTED) {
    const old = before.get(f), now = readFileSync(f, "utf8").split("\n");
    const map = []; let j = 0;
    for (let i = 0; i < old.length; i++) { while (j < now.length && now[j] !== old[i]) j++; map[i + 1] = j + 1; j++; }
    if (map.length - 1 !== old.length || map.some((v) => v > now.length)) throw new Error(`${f}: not a pure insertion`);
    maps.set(f.split("/").pop(), map);
  }
  const docs = execFileSync("git", ["ls-files", "*.md"], { cwd: "../..", encoding: "utf8" }).split("\n").filter(Boolean);
  const re = /([\w./-]*?(v2MigrationContracts|v2SchemaCapability|checkFlagSchemaPrerequisites)\.ts):(\d+)(?:-(\d+))?/g;
  let moved = 0;
  for (const doc of docs) {
    const path = join("../..", doc), text = readFileSync(path, "utf8");
    const next = text.replace(re, (all, file, base, a, b) => {
      const map = maps.get(`${base}.ts`), na = map[Number(a)], nb = b ? map[Number(b)] : undefined;
      if (!na || (b && !nb)) return all;
      const out = `${file}:${na}${b ? `-${nb}` : ""}`;
      if (out !== all) moved++;
      return out;
    });
    if (next !== text) writeFileSync(path, next);
  }
  console.log(`repointed ${moved} doc citation(s)`);
}

// 4. The chain applies the migrations now.
edit("src/test/db/rabReviewReleaseEffects.db.test.ts",
  `    if (scalar(\`SELECT to_regclass('public.rab_review_effects') IS NOT NULL\`) !== "t") exec(readFileSync(DRAFT, "utf8"));\n`, "");
edit("src/test/db/rabReviewReleaseEffects.db.test.ts",
  `const DRAFT = new URL("../../../migration-drafts/rab_review_release_effects.sql", import.meta.url);\n`, "");
edit("src/test/db/rabReviewReleaseEffects.db.test.ts", `import { readFileSync } from "node:fs";\n`, "");
edit("src/test/db/stampNonRepeatableOnce.db.test.ts",
  `    if (scalar(\`SELECT count(*) FROM pg_indexes WHERE indexname='user_stamps_live_once'\`) === "0") exec(readFileSync(DRAFT, "utf8"));\n`, "");
edit("src/test/db/stampNonRepeatableOnce.db.test.ts",
  `const DRAFT = new URL("../../../migration-drafts/stamp_non_repeatable_once.sql", import.meta.url);\n`, "");
edit("src/test/db/stampNonRepeatableOnce.db.test.ts", `import { readFileSync } from "node:fs";\n`, "");
if (existsSync("migration-drafts/integrate.mjs")) (await import("node:fs")).rmSync("migration-drafts", { recursive: true });

console.log(`integrated: ${receiptFile} (sha256 ${digest}), ${stamp}_stamp_non_repeatable_once.sql
next: pnpm -s run check:migration-prefixes && node --import tsx/esm --test src/test/capabilityRegistry.test.ts src/test/schemaColumnProductionScan.test.ts
      node scripts/check-test-registration.mjs && pnpm -s run check:doc-citations && pnpm -s run typecheck`);
