import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyGenerationWebhook } from "../routes/mediaGenerationWebhook.js";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { boundedResponse, configuration, generationInput, GENERATION_POLICY, GenerationError, HiggsfieldProvider, modelInput, models } from "../lib/media/generation/higgsfield.js";
import { normalizeGeneratedOutput, processGenerationJob, previewGeneration } from "../lib/media/generation/service.js";
import { generationWorkerStatus } from "../lib/media/generation/worker.js";

test("generation health distinguishes disabled, idle, disconnected and failed delivery", () => {
  const idle = { ready: true, started: true, connected: true, booted: true, stopped: false, consecutiveFailures: 0 };
  assert.equal(generationWorkerStatus(idle), "healthy", "an idle event subscriber needs no heartbeat polling");
  assert.equal(generationWorkerStatus({ ...idle, ready: false }), "unknown", "disabled is not proven healthy");
  assert.equal(generationWorkerStatus({ ...idle, started: false }), "never_ran");
  assert.equal(generationWorkerStatus({ ...idle, booted: false }), "never_ran");
  assert.equal(generationWorkerStatus({ ...idle, connected: false }), "failing");
  assert.equal(generationWorkerStatus({ ...idle, consecutiveFailures: 1 }), "failing", "a connected queue must not hide a failed delivery");
  assert.equal(generationWorkerStatus({ ...idle, started: false, stopped: true }), "failing", "a stopped worker is not merely waiting to start");
});

const id = "11111111-1111-4111-8111-111111111111";
const owner = "22222222-2222-4222-8222-222222222222";
const env = { HIGGSFIELD_CREDENTIALS: "test-id:test-secret", HIGGSFIELD_OUTPUT_HOSTS: "media.example.com", HIGGSFIELD_DATA_POLICY_REVIEWED: "true",
  HIGGSFIELD_WEBHOOK_BASE_URL: "https://app.example.com", HIGGSFIELD_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(32, 7).toString("base64"), REDIS_URL: "redis://127.0.0.1:6379" };
const receipt = { requestId: id, statusUrl: `https://api.higgsfield.ai/requests/${id}/status` };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("strict generation consent and model-specific schemas exclude extra user fields", () => {
  const input = { requestId: id, kind: "image", prompt: "A beach illustration", aspectRatio: "16:9", consentVersion: GENERATION_POLICY };
  assert.equal(generationInput.safeParse(input).success, true);
  for (const bad of [{ ...input, owner: id }, { ...input, consentVersion: "old" }, { ...input, kind: "audio" }, { ...input, prompt: "x" }]) assert.equal(generationInput.safeParse(bad).success, false);
  assert.equal(configuration(env).ready, true);
  for (const bad of [{ ...env, HIGGSFIELD_CREDENTIALS: "test\n:secret" }, { ...env, HIGGSFIELD_DATA_POLICY_REVIEWED: "false" }, { ...env, HIGGSFIELD_OUTPUT_HOSTS: "127.0.0.1" }]) assert.equal(configuration(bad).ready, false);
  assert.deepEqual(modelInput(generationInput.parse(input)), { prompt: input.prompt, batch_size: 1, resolution: "1080p", aspect_ratio: "16:9", enhance_prompt: false });
  assert.equal(modelInput({ ...generationInput.parse(input), kind: "video" }).duration, 5);
});

test("one stable submission key; status auth is never sent to output storage", async () => {
  const calls: any[] = [];
  const provider = new HiggsfieldProvider(env, async (url, init) => {
    calls.push({ url, ...init });
    if (init?.method === "POST") return json({ request_id: id, status_url: receipt.statusUrl, status: "queued" });
    if (String(url) === receipt.statusUrl) return json({ request_id: id, status: "completed", video: { url: "https://media.example.com/clip.mp4" } });
    return new Response("binary", { headers: { "content-type": "video/mp4" } });
  });
  for (let i = 0; i < 2; i++) assert.deepEqual(await provider.submit(id, "video", { prompt: "test" }), receipt);
  assert.equal(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
  assert.equal(calls[0].headers["Hf-Expires-After"], "10800");
  assert.equal(calls[0].headers.Authorization, "Key test-id:test-secret");
  const status = await provider.status(receipt, "video"); await provider.download(status.outputUrl!, "video");
  assert.equal(calls.at(-1).headers.Authorization, undefined);
  assert.equal(calls.at(-1).redirect, "error");
});

test("rejects hostile polling URLs, output hosts, wrong receipts and moderation results", async () => {
  let response: any = { request_id: id, status: "completed", images: [{ url: "http://127.0.0.1/a" }] };
  let calls = 0;
  const provider = new HiggsfieldProvider(env, async () => { calls++; return json(response); });
  await assert.rejects(provider.status({ ...receipt, statusUrl: "https://evil.example/status" }, "image")); assert.equal(calls, 0);
  for (const url of ["http://127.0.0.1/a", "https://media.example.com.evil.test/a", "https://user@media.example.com/a", "https://media.example.com/a#x"]) {
    response.images[0].url = url; await assert.rejects(provider.status(receipt, "image"));
  }
  response = { request_id: owner, status: "queued" }; await assert.rejects(provider.status(receipt, "image"));
  response = { request_id: id, status: "nsfw" }; assert.deepEqual(await provider.status(receipt, "image"), { state: "nsfw" });
});

test("body size and stalled-body deadlines are enforced without leaking provider errors", async () => {
  await assert.rejects(boundedResponse("https://media.example.com", {}, 4, 100, async () => new Response("too large")), /provider_response_limit/);
  await assert.rejects(boundedResponse("https://media.example.com", {}, 10, 20, async () => new Response(new ReadableStream({ start() {} }))), /provider_timeout/);
  const provider = new HiggsfieldProvider(env, async () => json({ detail: "test-secret private prompt" }, 401));
  await assert.rejects(provider.submit(id, "image", {}), error => error instanceof Error && error.message === "provider_http_401");
});

test("images are decoded and metadata stripped; text/SVG and invalid video rejected", async () => {
  const input = await sharp({ create: { width: 30, height: 20, channels: 3, background: "red" } }).withMetadata().png().toBuffer();
  const result = await normalizeGeneratedOutput(input, "image/png", "image", env);
  const info = await sharp(result.bytes).metadata(); assert.equal(info.format, "webp"); assert.equal(info.exif, undefined);
  await assert.rejects(normalizeGeneratedOutput(Buffer.from("<svg/>"), "image/svg+xml", "image", env));
  await assert.rejects(normalizeGeneratedOutput(Buffer.from("not a video"), "video/mp4", "video", env));
});

function fixture(overrides: Record<string, unknown> = {}) {
  const job: any = { id, owner_user_id: owner, client_request_id: id, kind: "image", model: models.image.id, provider_input: { prompt: "private" }, provider_receipt: null,
    state: "queued", estimated_cost_usd: 0.0057, created_at: new Date().toISOString(), lease_token: "lease", attempts: 0, submission_started_at: null,
    storage_path: null, mime_type: null, completion: null, delete_requested: false, provider_cleaned: false, ...overrides };
  const seen: string[] = [];
  const sc: any = { from(table: string) {
    let values: any; const filters: any[] = [];
    const b: any = { update(v: any) { values = v; return b; }, select() { return b; }, limit() { return b; }, eq(k: string, v: any) { filters.push([k, v]); return b; },
      maybeSingle() { return Promise.resolve(table === "feature_flags" ? { data: { enabled: true } } : table === "profiles" ? { data: job.no_profile ? null : { account_status: job.account_status ?? "active", user_account_states: [] } } : { data: filters.every(([k, v]) => job[k] === v) ? { ...job } : null }); },
      then(resolve: any) { const matches = filters.every(([k, v]) => job[k] === v); if (matches) { if (values?.provider_receipt) seen.push("receipt_saved"); Object.assign(job, values); } return Promise.resolve({ data: matches ? [{ id }] : [] }).then(resolve); } }; return b;
  }, storage: { getBucket: async () => ({ data: { public: false } }), from: () => ({ upload: async () => { seen.push("upload"); return {}; }, remove: async () => { seen.push("remove_storage"); return {}; }, createSignedUrl: async () => ({ data: { signedUrl: "https://private.example/preview" } }) }) } };
  const provider: any = { submit: async () => { seen.push("submit"); return receipt; }, status: async () => { seen.push("status"); return { state: "completed", outputUrl: "https://media.example.com/a" }; }, download: async () => ({ bytes: Buffer.from("test"), mime: "image/png" }), remove: async () => { seen.push("remove_provider"); } };
  return { job, sc, provider, seen };
}
test("receipt is saved before completion and ready draft is never regenerated during cleanup", async () => {
  const f = fixture({ completion: { state: "completed", outputUrl: "https://media.example.com/a" } });
  const normalize = async () => ({ bytes: Buffer.from("test"), mime: "image/webp" });
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider, normalize);
  assert.deepEqual(f.seen, ["submit", "receipt_saved", "upload", "remove_provider"]); assert.equal(f.job.state, "ready");
  f.job.lease_token = "next"; await processGenerationJob(f.sc, { ...f.job }, env, f.provider, normalize);
  assert.equal(f.seen.filter(x => x === "submit").length, 1); assert.equal(f.job.provider_cleaned, true);
  assert.equal(f.seen.filter(x => x === "remove_provider").length, 1);
});
test("duplicate events release deleted leases and do not revive rejected drafts", async () => {
  for (const state of ["deleted", "failed", "blocked"]) {
    const f = fixture({ state, provider_cleaned: true });
    await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
    assert.deepEqual(f.seen, []); assert.equal(f.job.state, state); assert.equal(f.job.lease_token, null);
  }
});
test("deletion before submission sends nothing; completed cleanup works after remote output is removed", async () => {
  const first = fixture({ delete_requested: true }); await processGenerationJob(first.sc, { ...first.job }, env, first.provider);
  assert.equal(first.job.state, "deleted"); assert.deepEqual(first.seen, []);
  const f = fixture({ delete_requested: true, state: "ready", provider_receipt: receipt, provider_cleaned: true, storage_path: `${owner}/${id}/output.webp` });
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
  assert.deepEqual(f.seen, ["remove_storage"]); assert.equal(f.job.state, "deleted");
});
test("deleting a running draft waits for its event and never regenerates or polls", async () => {
  const f = fixture({ delete_requested: true, state: "running", provider_receipt: receipt });
  f.provider.remove = async () => { f.seen.push("remove_provider"); throw new GenerationError("provider_http_409"); };
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
  assert.deepEqual(f.seen, ["remove_provider"]); assert.equal(f.job.delete_requested, true);
  f.job.completion = { state: "completed", outputUrl: "https://media.example.com/a" }; f.job.lease_token = "next";
  f.provider.remove = async () => { f.seen.push("remove_provider"); };
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
  assert.deepEqual(f.seen, ["remove_provider", "remove_provider"]); assert.equal(f.job.state, "deleted");
});
test("invalid completed output is rejected and its provider copy is cleaned immediately", async () => {
  const f = fixture({ state: "running", provider_receipt: receipt, completion: { state: "completed", outputUrl: "https://media.example.com/a" } });
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider, async () => { throw new GenerationError("provider_invalid_output"); });
  assert.deepEqual(f.seen, ["remove_provider"]); assert.equal(f.job.state, "failed"); assert.equal(f.job.provider_cleaned, true);
});
test("preview rejects another owner and deletion before signing", async () => {
  const f = fixture({ state: "ready", storage_path: `${owner}/${id}/output.webp` });
  await assert.rejects(previewGeneration(f.sc, id, id), /not_found/);
  f.job.delete_requested = true; await assert.rejects(previewGeneration(f.sc, owner, id), /not_found/);
});

test("signed webhooks reject modified bytes, stale timestamps and forged signatures", () => {
  const raw = Buffer.from('{"status":"completed"}'); const now = Date.now();
  const timestamp = String(Math.floor(now / 1000)); const eventId = 'msg_123';
  const signature = createHmac('sha256', Buffer.alloc(32, 7)).update(`${eventId}.${timestamp}.`).update(raw).digest('base64');
  const headers = { 'webhook-id': eventId, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` };
  assert.equal(verifyGenerationWebhook(raw, headers, env.HIGGSFIELD_WEBHOOK_SECRET, now), eventId);
  assert.throws(() => verifyGenerationWebhook(Buffer.from('{}'), headers, env.HIGGSFIELD_WEBHOOK_SECRET, now));
  assert.throws(() => verifyGenerationWebhook(raw, headers, env.HIGGSFIELD_WEBHOOK_SECRET, now + 301000));
  assert.throws(() => verifyGenerationWebhook(raw, { ...headers, 'webhook-signature': 'v1,' + Buffer.alloc(32).toString('base64') }, env.HIGGSFIELD_WEBHOOK_SECRET, now));
});

test("accepted generation waits for a webhook without status polling", async () => {
  const f = fixture();
  f.provider.status = () => { throw new Error('status polling forbidden'); };
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
  assert.deepEqual(f.seen, ['submit', 'receipt_saved']); assert.equal(f.job.state, 'running');
});

test("a newly restricted owner cannot dispatch a paid generation", async () => {
  const f = fixture({ account_status: 'pending_deletion' });
  await processGenerationJob(f.sc, { ...f.job }, env, f.provider);
  assert.deepEqual(f.seen, []); assert.equal(f.job.state, 'failed');
});

test("real Postgres reservation deduplicates, enforces budgets and denies client roles", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec(`CREATE SCHEMA realtime; CREATE TABLE realtime.messages(topic text,extension text);
      CREATE FUNCTION realtime.send(jsonb,text,text,boolean) RETURNS void LANGUAGE sql AS 'SELECT';
      CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql AS 'SELECT current_setting(''test.topic'',true)';
      CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT nullif(current_setting(''test.uid'',true),'''')::uuid';`);
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE public.feature_flags(flag text PRIMARY KEY,enabled boolean); CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); GRANT SELECT ON public.feature_flags TO service_role;");
    await db.exec(await readFile(new URL("../migrations/4025_higgsfield_generation_jobs.sql", import.meta.url), "utf8"));
    await db.exec("UPDATE public.feature_flags SET enabled=true; SET ROLE service_role");
    const reserve = (request = id, hash = "a".repeat(64)) => db.query("SELECT public.media_generation_reserve($1,$2,$3,'image','soul','{}'::jsonb,'v1',0.5,0.75,1) AS job", [owner, request, hash]);
    const a: any = (await reserve()).rows[0]; const b: any = (await reserve()).rows[0]; assert.equal(a.job.id, b.job.id);
    await assert.rejects(reserve(id, "b".repeat(64)), /conflict/);
    await assert.rejects(reserve(owner), /budget/);
    const claimed = await db.query("SELECT * FROM public.media_generation_claim($1)", [a.job.id]); assert.equal(claimed.rows.length, 1);
    assert.equal((await db.query("SELECT * FROM public.media_generation_claim($1)", [a.job.id])).rows.length, 0);
    const completion = async (request: string, value = { state: 'nsfw' }) => (await db.query<{ saved: boolean }>("SELECT public.media_generation_complete($1,'event-id',$2,$3::jsonb) AS saved", [a.job.id, request, JSON.stringify(value)])).rows[0].saved;
    assert.equal(await completion(id), false); // Receipt must exist before accepting a callback.
    await db.query("UPDATE public.media_generation_jobs SET provider_receipt=$1::jsonb WHERE id=$2", [JSON.stringify(receipt), a.job.id]);
    assert.equal(await completion(owner), false); assert.equal(await completion(id), true); assert.equal(await completion(id), true);
    assert.equal(await completion(id, { state: 'completed' }), false);
    for (const role of ["anon", "authenticated"]) { await db.exec(`RESET ROLE; SET ROLE ${role}`); await assert.rejects(reserve(), /permission denied/); await assert.rejects(db.query("SELECT * FROM public.media_generation_jobs"), /permission denied/); }
    await db.exec(`RESET ROLE; ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA realtime,auth TO authenticated,anon; GRANT SELECT,INSERT ON realtime.messages TO authenticated,anon;
      CREATE POLICY existing_broad_policy ON realtime.messages FOR ALL TO authenticated,anon USING(true) WITH CHECK(true);`);
    await db.query("INSERT INTO realtime.messages VALUES($1,'broadcast'),($2,'broadcast')", [`media-generation:${owner}`, `media-generation:${id}`]);
    await db.query("SELECT set_config('test.uid',$1,false),set_config('test.topic',$2,false)", [owner, `media-generation:${owner}`]);
    await db.exec("SET ROLE authenticated");
    assert.deepEqual((await db.query("SELECT topic FROM realtime.messages")).rows, [{ topic: `media-generation:${owner}` }]);
    await assert.rejects(db.query("INSERT INTO realtime.messages VALUES($1,'broadcast')", [`media-generation:${owner}`]), /row-level security/);
    await db.exec("RESET ROLE; SELECT set_config('test.uid','',false); SET ROLE anon");
    assert.equal((await db.query("SELECT topic FROM realtime.messages")).rows.length, 0);
  } finally { await db.close(); }
});

// ── What is written down about a request, for whoever has to know later whether the
//    provider may still have a copy: this worker, and the deletion of the account ──────
const SENT = new Date(Date.now() - 3600000).toISOString(), WEEK_AGO = new Date(Date.now() - 8 * 86400000).toISOString();
const says = (answer: () => Response) => new HiggsfieldProvider(env, async () => answer());
const run = (f: ReturnType<typeof fixture>, provider: any = f.provider, normalize?: any) => processGenerationJob(f.sc, { ...f.job }, env, provider, normalize);

test("only the provider's own words for a deleted copy are a yes, and any other answer is none", async () => {
  await says(() => json({ request_id: id, status: "deleted" })).remove(receipt);
  for (const [answer, code] of [
    [() => json({ detail: "Not found" }, 404), "provider_http_404"], [() => json({ detail: "running" }, 409), "provider_http_409"], [() => json({}, 401), "provider_http_401"],
    [() => json({ request_id: id }), "provider_deletion_unconfirmed"], [() => json({ request_id: id, status: "queued" }), "provider_deletion_unconfirmed"], [() => json({ request_id: owner, status: "deleted" }), "provider_deletion_unconfirmed"],
    [() => json({ status: "deleted" }), "provider_deletion_unconfirmed"], [() => json(null), "provider_deletion_unconfirmed"], [() => new Response(null, { status: 204 }), "provider_empty_response"], [() => new Response("<html>", { headers: { "content-type": "text/html" } }), "provider_invalid_json"],
  ] as const) await assert.rejects(says(answer).remove(receipt), { code, retryable: false }, code);
  await assert.rejects(says(() => json({}, 503)).remove(receipt), { code: "provider_http_503", retryable: true }, "an outage is tried again");
});
test("a copy that the provider does not confirm stays open, and the delivery ends all the same", async () => {
  const done = { completion: { state: "completed", outputUrl: "https://media.example.com/a" } }, picture = async () => ({ bytes: Buffer.from("test"), mime: "image/webp" }), broken = async () => { throw new GenerationError("provider_invalid_output"); };
  for (const [where, values, state, normalize] of [
    ["a draft that is taken back", { delete_requested: true, state: "ready" }, "deleted"], ["one that is older than a week", { created_at: WEEK_AGO, state: "failed" }, "deleted"], ["one that is finished", { state: "ready" }, "ready"],
    ["one that failed there", { state: "running", completion: { state: "failed" } }, "failed"], ["one that is stored now", { state: "running", ...done }, "ready", picture], ["one that cannot be used", { state: "running", ...done }, "failed", broken],
  ] as const) for (const [answer, cleaned] of [["provider_http_404", false], ["provider_deletion_unconfirmed", false], ["provider_empty_response", false], ["provider_http_401", false], [null, true]] as const) {
    const f = fixture({ provider_receipt: receipt, submission_started_at: SENT, ...values }); let asked = 0;
    f.provider.remove = async () => { asked++; if (answer) throw new GenerationError(answer); };
    await run(f, f.provider, normalize);
    assert.deepEqual([f.job.state, f.job.provider_cleaned, asked, f.job.lease_token, f.job.provider_input], [state, cleaned, 1, null, {}], `${where}, ${answer}`);
  }
  const f = fixture({ provider_receipt: receipt, state: "ready" }); f.provider.remove = async () => { throw new GenerationError("provider_timeout", true); };
  await assert.rejects(run(f), { code: "provider_timeout" }, "an outage comes back with the delivery"); assert.equal(f.job.provider_cleaned, false);
});
test("a draft that is only to be removed is never sent, not even one whose answer was lost, and it keeps when it was sent", async () => {
  for (const why of [{ delete_requested: true }, { created_at: WEEK_AGO }]) for (const state of ["queued", "running", "failed"]) for (const sent of [null, SENT]) {
    const f = fixture({ ...why, state, submission_started_at: sent, provider_cleaned: state === "failed" });
    await run(f);
    assert.deepEqual([f.seen, f.job.state, f.job.submission_started_at, f.job.provider_cleaned, f.job.provider_input, f.job.delete_requested], [[], "deleted", sent, !sent, {}, false], JSON.stringify([why, state, sent]));
  }
});
test("a request that was refused as it stood was never sent, and one that may have arrived was", async () => {
  for (const before of [null, SENT]) {
    for (const status of [400, 401, 402, 403, 413, 415, 422]) {
      const f = fixture({ submission_started_at: before }); await run(f, says(() => json({}, status)));
      assert.deepEqual([f.job.submission_started_at, f.job.state, f.job.failure_code], [before, "failed", `provider_http_${status}`]);
    }
    const switchedOff = fixture({ submission_started_at: before }); await run(switchedOff, new HiggsfieldProvider({ ...env, HIGGSFIELD_CREDENTIALS: "" }, async () => assert.fail("it sends nothing")));
    assert.deepEqual([switchedOff.job.submission_started_at, switchedOff.job.failure_code], [before, "provider_not_configured"]);
    for (const answer of [404, 408, 409, 423, 429, 500, 503].map(status => () => json({}, status)).concat([() => json({ request_id: "x" }), () => new Response("<html>"), () => { throw new TypeError("fetch failed"); }])) {
      const f = fixture({ submission_started_at: before }), began = Date.now(); await run(f, says(answer)).catch(() => {});
      assert.ok(Date.parse(f.job.submission_started_at) >= began, f.job.failure_code);
    }
  }
});
test("a receipt opens the question of the copy, whatever was written before", async () => {
  const f = fixture({ provider_cleaned: true }); await run(f);
  assert.deepEqual([f.seen, f.job.provider_receipt, f.job.provider_cleaned], [["submit", "receipt_saved"], receipt, false]);
});
test("nothing is made and nothing is stored for an account that is gone", async () => {
  const first = fixture({ no_profile: true }); await run(first); assert.deepEqual([first.seen, first.job.state, first.job.submission_started_at], [[], "failed", null]);
  // The account went while the picture was being made.
  const f = fixture({ state: "running", provider_receipt: receipt, completion: { state: "completed", outputUrl: "https://media.example.com/a" } });
  await run(f, f.provider, async () => { f.job.no_profile = true; return { bytes: Buffer.from("test"), mime: "image/webp" }; });
  assert.deepEqual([f.seen, f.job.state, f.job.storage_path], [["remove_provider"], "failed", null]);
});
test("a file that was stored while its row went is removed again, and one whose row is there stays", async () => {
  const path = `${owner}/${id}/output.webp`, picture = async () => ({ bytes: Buffer.from("test"), mime: "image/webp" });
  for (const [goes, refusals, lost] of [[true, 0, false], [true, 2, false], [true, 9, false], [true, 0, true], [false, 0, false]] as const) {
    const f = fixture({ state: "running", provider_receipt: receipt, completion: { state: "completed", outputUrl: "https://media.example.com/a" } }), files = new Set<string>(), said: string[] = []; let asked = 0;
    f.sc.storage.getBucket = async (name: string) => ({ data: { id: name, public: false } });
    f.sc.storage.from = () => ({ upload: async (name: string) => { files.add(name); if (goes) f.job.id = "gone"; return lost ? { error: { message: "timeout" } } : {}; },
      remove: async (names: string[]) => (asked++ < refusals ? { error: { status: 503 } } : { data: names.filter(name => files.delete(name)).map(name => ({ name })) }), info: async (name: string) => (files.has(name) ? { data: { id } } : { error: { status: 400, statusCode: "404", message: "Object not found" } }) });
    const { error } = console; console.error = (line: string) => { said.push(line); };
    try { await run(f, f.provider, picture); } finally { console.error = error; }
    assert.deepEqual([[...files], f.seen, said.length], [goes && refusals < 3 ? [] : [path], goes ? [] : ["remove_provider"], refusals < 3 ? 0 : 1], JSON.stringify([goes, refusals, lost]));
    for (const line of said) assert.doesNotMatch(line, new RegExp(`${owner}|${id}`), "the log does not say whose file it is");
  }
});
