/**
 * `check:guard-coverage` must classify reachability from CODE, not from prose.
 *
 * ── THE DEFECT ───────────────────────────────────────────────────────────────
 * The Supabase guard is opt-in: every file under src/ that can reach the
 * database must either import a front door or carry a written exemption. The
 * question "can this file reach Supabase" was answered by matching the raw file
 * text for a credential env var name or `createClient(`.
 *
 * Raw text includes COMMENTS. Every fail-closed unit test in this suite carries
 * its own run instruction in its header —
 *
 *     * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *
 * — so 32 pure unit tests, which construct no client and issue no request, were
 * classified as able to reach the database and reported as unguarded. That took
 * check:guard-coverage — the FIRST check in check:all — permanently red on
 * nothing at all, and this repo has written down twice what happens next: "a
 * permanently-red check is one `|| true` away from being no check at all", which
 * is exactly how `living_page` spent months silently dropping rows.
 *
 * The script's own header had already recorded the over-count and deferred the
 * narrowing ("it needs its own review"). This is that review, pinned.
 *
 * ── WHY THE STRING-LITERAL CASE IS HERE TOO ──────────────────────────────────
 * The narrowing is scoped to comments and MUST NOT go further. The precedent is
 * in the script: routes/trips.ts was once classified reachable by
 * `"Server not configured: SUPABASE_SERVICE_ROLE_KEY is missing"` — a string
 * literal in an error message. A string holding a credential name is code that
 * ran; only a comment is guaranteed not to be. So the string case must still be
 * REACHABLE, and it is asserted here so a later "cleanup" cannot quietly widen
 * the narrowing into a blind spot.
 *
 * ── AND THE DIRECTION THAT MATTERS MOST ──────────────────────────────────────
 * Comments are stripped before the GUARD-IMPORT question as well, so a
 * commented-out `import "…/ciSupabaseGuard.mjs";` does not count as opting in.
 * Without that half, making the scan comment-aware would have handed the tree a
 * one-line way to look guarded while being unguarded.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/guardCoverageReachability.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCAL_TARGET_SCRIPTS } from "./helpers/localTargetScripts.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_ROOT = resolve(HERE, "..", "..");
const CHECKER = join(API_ROOT, "scripts", "check-guard-coverage.mjs");

/**
 * Every case that changes a file changes it in a COPY of the package, which the
 * checker judges when `--package-root` names it. Never in the real src/:
 * node:test runs files side by side, many suites list src/ and then read each
 * file they listed, and a probe that is gone in between is an ENOENT in a suite
 * that has nothing to do with this one. The second case proves that the checker
 * says the same about the copy as about the real tree.
 */
const ROOT = mkdtempSync(join(tmpdir(), "guard-coverage-"));
const COPY = join(ROOT, "artifacts", "api-server");
const PROBE = join(COPY, "src", "lib", "__guardCoverageProbe.ts");
before(() => {
  mkdirSync(COPY, { recursive: true });
  symlinkSync(resolve(API_ROOT, "..", "..", ".github"), join(ROOT, ".github"));
  for (const name of ["src", "scripts", "package.json"]) {
    cpSync(join(API_ROOT, name), join(COPY, name), { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
});
after(() => { rmSync(ROOT, { recursive: true, force: true }); });

function check(...args: string[]) {
  const r = spawnSync(process.execPath, [CHECKER, ...args], {
    cwd: API_ROOT, encoding: "utf8", timeout: 300_000, maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const m = out.match(/\| can reach Supabase directly \| (\d+) \|/);
  return {
    code: r.status,
    out,
    reach: m ? Number(m[1]) : NaN,
    flagged: out.includes("__guardCoverageProbe.ts can reach Supabase"),
  };
}

/** Judge the copy, with a probe file of this content in its src/lib, or with none. */
function runWith(content: string | null) {
  if (content === null) rmSync(PROBE, { force: true });
  else writeFileSync(PROBE, content);
  return check("--package-root", COPY);
}

/** What the checker says about the real tree, and how many files it counts there. */
let realTree = { code: null as number | null, out: "" };
let baseline = NaN;

describe("check:guard-coverage — reachability is judged on code", () => {
  it("CONTROL — the real tree passes, and every reacher is accounted for", () => {
    const r = check();
    // A green here is load-bearing: this check gates check:all, and a check that
    // fails on correct code is a check somebody eventually suppresses.
    assert.equal(r.code, 0, r.out.slice(-3000));
    assert.match(r.out, /Supabase-reaching file\(s\) accounted for/);
    assert.ok(Number.isFinite(r.reach), "the reachability count must be printed");
    realTree = r;
    baseline = r.reach;
  });

  it("CONTROL — the copy is judged exactly as the real tree, and says that it is a copy", () => {
    const copy = runWith(null);
    const notice = `\nNOTE: NOT THIS CHECKOUT: --package-root named ${COPY}, and only that was judged.\n`;
    assert.ok(copy.out.includes(notice), copy.out.slice(-3000));
    assert.equal(copy.out.replace(notice, ""), realTree.out);
    assert.equal(copy.code, realTree.code);
  });

  it("CONTROL — the package script judges the checkout, and no other argument is taken for a folder", () => {
    const { scripts } = JSON.parse(readFileSync(join(API_ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    assert.equal(scripts["check:guard-coverage"], "node scripts/check-guard-coverage.mjs");
    for (const args of [["--package-rot", COPY], ["--package-root"], ["--package-root", ""], [COPY], ["--package-root", COPY, "src"]]) {
      const r = check(...args);
      assert.equal(r.code, 1, args.join(" "));
      assert.match(r.out, /takes no argument, or --package-root <dir>/);
      assert.ok(Number.isNaN(r.reach), "nothing is judged");
    }
    const missing = check("--package-root", join(ROOT, "nowhere"));
    assert.equal(missing.code, 1);
    assert.match(missing.out, /src does not exist/);
  });

  it("FLAGS a real credential read in code", () => {
    const r = runWith(`export const k = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";\n`);
    assert.equal(r.flagged, true, "a genuine unguarded reacher must still be reported");
    assert.equal(r.reach, baseline + 1);
    assert.notEqual(r.code, 0);
  });

  it("FLAGS a real createClient( call", () => {
    const r = runWith(
      `import { createClient } from "@supabase/supabase-js";\n` +
        `export const c = createClient("https://x.supabase.co", "k");\n`,
    );
    assert.equal(r.flagged, true);
    assert.equal(r.reach, baseline + 1);
  });

  it("does NOT flag a credential name that appears only in a LINE comment", () => {
    const r = runWith(
      `// export const k = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";\n` + `export const k = "";\n`,
    );
    assert.equal(r.flagged, false);
    assert.equal(r.reach, baseline, "a commented-out credential read is not a credential read");
  });

  it("does NOT flag the run instruction in a BLOCK comment — the actual 32-file case", () => {
    const r = runWith(
      `/**\n * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node x\n */\n` +
        `export const k = "";\n`,
    );
    assert.equal(r.flagged, false);
    assert.equal(r.reach, baseline);
  });

  it("STILL flags a credential name inside a STRING LITERAL", () => {
    // The narrowing is scoped to comments and must not creep. routes/trips.ts
    // was classified by exactly this shape, and a string is code that ran.
    const r = runWith(
      `export const msg = "Server not configured: SUPABASE_SERVICE_ROLE_KEY is missing";\n`,
    );
    assert.equal(r.flagged, true, "a credential name in a string literal must remain REACHABLE");
    assert.equal(r.reach, baseline + 1);
  });

  it("does NOT accept a COMMENTED-OUT guard import as opting in", () => {
    // The half that keeps the narrowing honest: without it, `// import "…";`
    // would be a one-line way to look guarded while being unguarded.
    const r = runWith(
      `// import "../lib/ciSupabaseGuard.mjs";\n` +
        `export const k = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";\n`,
    );
    assert.equal(r.flagged, true, "a commented-out guard import is not a guard import");
  });

  it("a probe is seen in the copy and never in the real tree", () => {
    const copy = runWith(`export const k = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";\n`);
    assert.equal(copy.flagged, true);
    assert.equal(existsSync(join(API_ROOT, "src", "lib", "__guardCoverageProbe.ts")), false);
    const real = check();
    assert.deepEqual([real.code, real.flagged, real.reach], [0, false, baseline]);
    const clean = runWith(null);
    assert.deepEqual([clean.code, clean.flagged, clean.reach], [0, false, baseline]);
  });
});

/**
 * The database suites marked pinnedTestEnv rest on the loopback pin in
 * scripts/local-db/run-tests.sh. These cases change that runner in the copy.
 */
describe("check:guard-coverage — the database runner must pin every test command", () => {
  const RUNNER = join("scripts", "local-db", "run-tests.sh");
  const real = readFileSync(join(API_ROOT, RUNNER), "utf8");
  function judge(runner: string) {
    writeFileSync(join(COPY, RUNNER), runner);
    try { return runWith(null); } finally { writeFileSync(join(COPY, RUNNER), real); }
  }

  it("CONTROL — accepts the runner as it is", () => {
    const r = judge(real);
    assert.equal(r.code, 0, r.out.slice(-3000));
  });

  for (const [what, runner] of [
    ["a pin taken off one command", real.replace(/^SUPABASE_URL=\S+ (?=SUPABASE_SERVICE_ROLE_KEY=dummy node .*\$FILES)/m, "")],
    ["a command started by tsx", `${real}\npnpm exec tsx --test $FILES\n`],
    ["a command wrapped over two lines", `${real}\nnode --import tsx/esm \\\n  --test $FILES\n`],
  ] as const) {
    it(`refuses ${what}`, () => {
      assert.notEqual(runner, real);
      const r = judge(runner);
      assert.equal(r.code, 1, r.out.slice(-3000));
      assert.match(r.out, /runs 1 `--test` command\(s\) without pinning SUPABASE_URL/);
      assert.match(r.out, /tripInviteAccess\.http\.db\.test\.ts depends on the loopback pin/);
    });
  }
});

/**
 * The invitation worker's RUNTIME_TARGET_GATES entry is checked above for its
 * shape only. Here the file itself is started, without a database: it must
 * refuse every target but the one its parent names, and still serve that one.
 */
describe("the trip invitation API process chooses its own target", () => {
  const WORKER = join(HERE, "db", "tripInvitationApiProcess.ts");
  const LOCAL = "http://127.0.0.1:9";
  async function start(named: string | undefined, origin: string) {
    const child = fork(WORKER, [], {
      cwd: API_ROOT, execArgv: ["--import", "tsx/esm"], stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { PATH: process.env.PATH, NODE_ENV: "test", SUPABASE_URL: LOCAL, SUPABASE_SERVICE_ROLE_KEY: "dummy",
        ...(named === undefined ? {} : { TRIP_INVITATION_LOCAL_ORIGIN: named }) },
    });
    let err = "", port: number | null = null;
    child.stderr!.on("data", (chunk) => { err += String(chunk); });
    // A refusal exits by itself. A process that serves instead reports its port and is then ended here.
    child.on("message", (m: { port?: number }) => { port = m.port ?? null; child.kill(); });
    child.on("error", () => {}); // the send below may meet a process that already refused
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.send({ origin, service: "dummy", actor: "nobody", drop: false }, () => {});
    const code = await new Promise<number | null>((done) => child.once("close", (c) => done(c)));
    clearTimeout(timer);
    return { code, port, err };
  }

  it("with no named gateway it takes the front door, which refuses", async () => {
    const r = await start(undefined, LOCAL);
    assert.deepEqual([r.code, r.port], [2, null], r.err.slice(-2000));
    assert.match(r.err, /ciSupabaseGuard\] REFUSED/);
  });

  for (const [what, named, origin, why] of [
    ["another loopback port", "http://127.0.0.1:10", LOCAL, /target_mismatch|not the configured disposable database/],
    ["a hosted project named as local", "https://example.supabase.co", LOCAL, /not a loopback address/],
    ["a hosted project sent by the parent", LOCAL, "https://example.supabase.co", /AssertionError|not a loopback address/],
  ] as const) {
    it(`refuses ${what} before it serves anything`, async () => {
      const r = await start(named, origin);
      assert.equal(r.port, null, "a refused process must not listen");
      assert.ok(r.code !== 0 && r.code !== null, `exit ${r.code}`);
      assert.match(r.err, why);
    });
  }

  it("CONTROL — serves the gateway its parent named", async () => {
    const r = await start(LOCAL, LOCAL);
    assert.ok(r.port, r.err.slice(-2000));
  });
});

/**
 * The local-only guard (src/lib/localTargetGuard.mjs) covers the scripts that write test data.
 * What it refuses is proved in localTargetGuard.test.ts; here only that the count knows it.
 */
describe("check:guard-coverage — the local-only guard", () => {
  const READS_A_KEY = 'export const k = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";\n';
  const localOnly = (out: string) => out.split("Local-only scripts (")[1]?.split("\n\n")[0] ?? "";

  it("covers a file that imports it first", () => {
    const r = runWith(`import "./localTargetGuard.mjs";\n${READS_A_KEY}`);
    assert.equal(r.code, 0, r.out.slice(-3000));
    assert.equal(r.reach, baseline + 1);
    assert.match(localOnly(r.out), /src\/lib\/__guardCoverageProbe\.ts/);
  });

  it("refuses it as the second import, and beside a front door", () => {
    const second = runWith(`import "node:fs";\nimport "./localTargetGuard.mjs";\n${READS_A_KEY}`);
    assert.equal(second.code, 1);
    assert.match(second.out, /__guardCoverageProbe\.ts imports a Supabase guard, but it is not the FIRST import/);
    const both = runWith(`import "./localTargetGuard.mjs";\nimport "./ciSupabaseGuard.mjs";\n${READS_A_KEY}`);
    assert.equal(both.code, 1);
    assert.match(both.out, /beside a front door/);
  });

  it("catches a script that drops it", () => {
    const now = runWith(null).out;
    const scripts = LOCAL_TARGET_SCRIPTS.map((s) => s.file).filter((f) => f.startsWith("artifacts/api-server/src/")).map((f) => f.slice("artifacts/api-server/".length));
    for (const script of scripts) assert.ok(localOnly(now).includes(`  ${script}`), `${script} is not counted as local-only`);
    assert.doesNotMatch(now, /::error::/, "each of them is also counted as a file that can reach a database");

    const text = readFileSync(join(API_ROOT, scripts[0]!), "utf8");
    const dropped = text.replace(/^import ".*localTargetGuard\.mjs";\n/m, "");
    assert.notEqual(dropped, text);
    const r = runWith(dropped);
    runWith(null);
    assert.equal(r.flagged, true, "a guarded script without the import is reported");
    assert.equal(r.code, 1);
  });
});
