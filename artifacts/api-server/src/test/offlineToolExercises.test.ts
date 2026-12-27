/**
 * Runs the exercises that live beside the media workers, the monitor and the release scripts. Each is
 * a program of its own with the real migrations in memory or made-up input, and nothing else ran them.
 * They get no address, key or model from the environment.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const api = fileURLToPath(new URL("../../", import.meta.url));
const pglite = fileURLToPath(new URL("..", import.meta.resolve("@electric-sql/pglite")));
const engine = `${pglite}dist/index.js`, queue = `${api}src/migrations/3980_media_derivative_jobs.sql`;
const python = (folder: string, ...modules: string[]) => ["python3", ["-B", "-m", "unittest", ...modules], folder] as const;

const exercises: Record<string, readonly [command: string, args: readonly string[], folder: string, answer: RegExp, settings?: Record<string, string>]> = {
  "image understanding: artifacts, consent and the shared queue": ["node", ["--test", "test-artifacts.mjs"], "tools/media-vision", /^. pass 9$/m, { MEDIA_VISION_PGLITE_MODULE: engine }],
  "image understanding: the worker takes pixels only": [...python("tools/media-vision", "test_worker", "test_handler"), /^OK$/m],
  "visual index: leases, generations and erasure": ["node", ["--test", "test_postgres.mjs"], "tools/media-visual-index", /^. pass 9$/m, { PGLITE_ROOT: pglite, MEDIA_QUEUE_MIGRATION: queue }],
  "media queue: claims, leases and retries": ["node", ["test-queue.mjs", engine], "tools/media-worker", /"passed":74/],
  "all media migrations together: withdrawal, revision and erasure": ["node", ["test-integration.mjs", pglite], "tools/media-worker", /"result":"passed"/],
  "dubbing: consent, late uploads and erasure": ["node", ["--import", "tsx/esm", "../../tools/media-dubbing/test-store.mts", engine, queue], "artifacts/api-server", /"status":"passed","checks":111/],
  "system monitor: privacy, states and upgrade": ["node", ["test-intelligence-monitor.mjs", engine], "scripts", /^PASS: monitor privacy/m],
  "release check: the placeholder app identity is refused": ["bash", ["test-bundle-id-guard.sh"], "scripts", /^All \d+ bundle-ID guard assertions passed/m],
  "pilot evidence: incomplete or changed receipts are refused": [...python("docs/qualification/rab", "test_pilot_evidence"), /^OK$/m],
  "captions: silence and unconverted audio never reach the model": [...python("tools/local-inference-lab", "test_caption_pcm", "test_lab"), /^OK$/m],
};

for (const [name, [command, args, folder, answer, settings]] of Object.entries(exercises)) {
  test(name, { timeout: 180_000 }, () => {
    const run = spawnSync(command === "node" ? process.execPath : command, args, {
      cwd: fileURLToPath(new URL(`../../../../${folder}/`, import.meta.url)), encoding: "utf8", timeout: 170_000,
      env: { PATH: process.env["PATH"], HOME: process.env["HOME"], TMPDIR: process.env["TMPDIR"], LANG: "C.UTF-8",
        SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "dummy", ...settings },
    });
    const output = `${run.stdout}${run.stderr}`;
    assert.equal(run.status, 0, output.slice(-4000));
    assert.match(output, answer);
  });
}
