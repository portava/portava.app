/**
 * Generated pictures on a server whose image service has no key, or refuses it.
 *
 * Without a key nothing is queued and no earlier picture is taken away, and "Generate" and "Regenerate" both say that this
 * is switched off. A job whose key the service refuses ends at once
 * instead of being tried again, and what the service wrote about it is not stored. Everything else is as before: a
 * picture that is there is used again, other failures are tried again, and a switched-off service leaves the plain
 * picture of the category.
 *
 * The client reads its key when it is loaded, so this file runs itself once more with a synthetic key at the end.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *   node --import tsx/esm --test src/test/visualsWithoutImageKey.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { hasOpenAIKey, openai } from "../lib/openai.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { requestGeneration } from "../lib/visuals/service.js";
import { runVisualGenerationCycle } from "../lib/visuals/generationWorker.js";
import { OpenAIImageProvider } from "../lib/visuals/providers/openaiImageProvider.js";
import visualsRouter from "../routes/visuals.js";
import { startRouter } from "./telegraphCertificationHarness.js";

const withKey = process.env.VISUALS_TEST_WITH_KEY === "1";
const REQUEST = { entityType: "event", entityId: "e", ownerUserId: "u", purpose: "event_header" } as const;

let calls = 0, status = 401;
const generate = openai.images.generate;
afterEach(() => { openai.images.generate = generate; _setTestServiceClient(null); _clearTestClient(); calls = 0; });

/** One queued job, one event, and every write that is made. `reuse`: the same picture is there already. */
function world({ enabled = true, reuse = false } = {}) {
  openai.images.generate = (async () => {
    calls += 1;
    throw Object.assign(new Error("words of the image service"), { status });
  }) as any;
  const writes: any[] = [];
  const job: any = { id: "v", entity_id: "e", entity_type: "event", status: "queued", provider: "openai", purpose: "event_header", final_prompt: "A synthetic mountain silhouette", attempt_count: 0 };
  const client: any = { auth: { getUser: async () => ({ data: { user: { id: "u", app_metadata: {} } }, error: null }) }, from(table: string) {
    let cols = "", write: any, op = "";
    const asked: Record<string, unknown> = {};
    const run = () => {
      if (write) { writes.push(write); Object.assign(job, write); return { data: op === "insert" ? { id: "new" } : [{ id: "v" }], error: null }; }
      if (table === "feature_flags") return { data: { enabled }, error: null };
      if (table === "profiles") return { data: { id: "u", account_status: "active", user_account_states: [] }, error: null };
      if (table === "events") return { data: { id: "e", host_id: "u", title: "Synthetic", category: "music" }, error: null };
      if (asked.moderation_status) return { data: null, error: null };
      if (asked.prompt_hash) return { data: reuse ? { id: "kept", status: "ready" } : null, error: null };
      if (cols === "id" && asked.status === "generating") return { data: [], error: null };
      return { data: { ...job }, count: 0, error: null };
    };
    const q: any = {
      select(c: string) { cols = c; return q; }, eq(k: string, v: unknown) { asked[k] = v; return q; },
      lt: () => q, gte: () => q, order: () => q, or: () => q, in: () => q, limit: () => q,
      insert(row: any) { write = row; op = "insert"; return q; }, update(row: any) { write = row; op = "update"; return q; },
      then: (done: any, failed: any) => Promise.resolve(run()).then(done, failed), single: run, maybeSingle: run,
    };
    return q;
  } };
  _setTestServiceClient(client); _setTestClient(client, true);
  return { job, writes };
}

describe(withKey ? "generated pictures with a key" : "generated pictures without a key", () => {
  it("the state that administrators see is the one of the client itself", async () => {
    assert.equal(hasOpenAIKey, withKey);
    assert.equal((await new OpenAIImageProvider().healthCheck()).status, withKey ? "present" : "missing");
  });

  it("a picture that is there is used again, with and without a key", async () => {
    const { writes } = world({ reuse: true });
    assert.equal((await requestGeneration(REQUEST)).status, "ready");
    assert.deepEqual(writes, []);
  });

  it("a switched-off service still leaves the plain picture of the category", async () => {
    const { job } = world({ enabled: false });
    assert.equal((await requestGeneration(REQUEST)).status, "queued");
    assert.equal(job.provider, "category_fallback");
  });

  for (const force of [false, true]) {
    it(withKey ? `a ${force ? "forced " : ""}request is queued` : `a ${force ? "forced " : ""}request is refused, and nothing is queued or taken away`, async () => {
      const { writes } = world();
      assert.equal((await requestGeneration({ ...REQUEST, force })).status, withKey ? "queued" : "disabled");
      assert.equal(writes.length, withKey ? (force ? 2 : 1) : 0);
    });
  }

  it(withKey ? "both buttons queue a picture" : "both buttons are told the same: it is switched off for now", async () => {
    const api = await startRouter(visualsRouter);
    const press = async (path: string, body: object) => {
      const { writes } = world();
      const reply = await fetch(api.base + path, { method: "POST", headers: { authorization: "Bearer synthetic", "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: reply.status, said: await reply.json() as Record<string, unknown>, wrote: writes.length };
    };
    try {
      const first = await press("/visuals/generate", { entityType: REQUEST.entityType, entityId: REQUEST.entityId, purpose: REQUEST.purpose }), again = await press("/visuals/v/regenerate", {});
      if (withKey) return assert.deepEqual([first.status, again.status, again.wrote], [202, 202, 2], JSON.stringify([first, again]));
      assert.deepEqual([first.said.error, first.said.message, first.wrote], ["feature_disabled", "Image generation is temporarily unavailable", 0], JSON.stringify(first));
      assert.deepEqual(again, first);
    } finally { await api.close(); }
  });

  for (const code of withKey ? [401, 403, 429, 503] : [401]) {
    const refused = !withKey || code === 401 || code === 403;
    it(`a waiting job ${withKey ? `that the service answers with ${code}` : ""} ${refused ? "ends and is not tried again" : "is tried again"}, without the words of the service`, async () => {
      status = code;
      const { job } = world();
      assert.equal((await runVisualGenerationCycle()).processed, true);
      assert.equal(calls, withKey ? 1 : 0, "without a key the service is not called");
      assert.deepEqual([job.status, job.failure_code], refused ? ["failed", "provider_auth"] : ["queued", "provider_error"]);
      assert.doesNotMatch(job.failure_message, /words of the image service/);
    });
  }
});

it("the same with a synthetic key", { skip: withKey }, () => {
  const { NODE_TEST_CONTEXT: _own, AI_INTEGRATIONS_OPENAI_API_KEY: _key, AI_INTEGRATIONS_OPENAI_BASE_URL: _url, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", "--test-reporter=tap", fileURLToPath(import.meta.url)], {
    encoding: "utf8", env: { ...env, VISUALS_TEST_WITH_KEY: "1", OPENAI_API_KEY: "synthetic", OPENAI_BASE_URL: "http://127.0.0.1:9/v1" },
  });
  assert.equal(run.status, 0, run.stdout);
  assert.match(run.stdout, /\n# pass 10\n/);
});
