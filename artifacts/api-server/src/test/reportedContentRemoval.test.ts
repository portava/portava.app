import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import removalRouter from "../routes/reportedContentRemoval.js";
import { _setTestClient, _clearTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { isDeletionRevocation } from "../services/memoryProjections/derivativeRegistry.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const adminId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const subjectId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const reportId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const operationId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const auditId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const token = "a".repeat(64);
const context = { contractVersion: 1, subjectId, reportId, reportStatus: "open", contentToken: token, reportToken: token,
  preview: "Current comment", effect: "remove_content", subjectType: "comment" };
const receipt = { ok: true, contractVersion: 1, subjectId, reportId, operationId, auditId, effect: "remove_content", subjectType: "comment", ownerId: adminId,
  committedAt: "2026-10-16T12:00:00+00:00", replayed: false,  };
const payload = { reason: " Reviewed conduct ", expected_content_token: token, expected_report_token: token };
let role = "admin";
let roleError: unknown = null;
let reply: { data: unknown; error: unknown };
let calls: { name: string; args: Record<string, unknown>; signal?: AbortSignal }[];
let forbiddenWrites: string[];
let reported: { data: unknown; error: unknown };
let cacheReads: number;
let transport: (() => Promise<unknown>) | undefined;
let rpcReplies: Record<string, {data: unknown; error: unknown}>;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  role = "admin";
  roleError = null;
  calls = [];
  forbiddenWrites = [];
  cacheReads = 0;
  reported = { data: [], error: null };
  transport = undefined;
  rpcReplies = {};
  reply = { data: receipt, error: null };
  _resetRateLimit();
  globalThis.fetch = async () => { throw new Error("External network forbidden"); };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: adminId } }, error: null }) },
    from(table: string) {
      if (table === "discovery_places") cacheReads += 1;
      // The last three answer whether the report concerns this administrator (lib/adminOwnCases.ts).
      assert.ok(["profiles", "discovery_places", "post_media", "moderation_reports", "rent_buddy_profiles", "rent_buddy_bookings"].includes(table), `Unexpected table access: ${table}`);
      const query = {
        select() { return query; }, eq() { return query; }, limit() { return query; }, neq() { return query; }, is() { return query; }, in() { return query; }, order() { return query; },
        abortSignal() { return query; },
        then(resolve: any, reject: any) { return Promise.resolve(table === "moderation_reports" ? reported : {data: [],error:null}).then(resolve,reject); },
        update() { forbiddenWrites.push(table); return query; }, insert() { forbiddenWrites.push(table); return query; },
        delete() { forbiddenWrites.push(table); return query; },
        async maybeSingle() { return { data: table === "profiles" ? { id: adminId, role, account_status: "active" } : null, error: roleError }; },
      };
      return query;
    },
    rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args, signal: undefined as AbortSignal | undefined };
      calls.push(call);
      const query = {
        abortSignal(signal: AbortSignal) { call.signal = signal; return query; },
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          return (transport ? transport() : Promise.resolve(rpcReplies[name] ?? reply)).then(resolve, reject);
        },
      };
      return query;
    },
  };
  _setTestClient(client, true);
});
afterEach(() => {
  _clearTestClient();
  globalThis.fetch = originalFetch;
  assert.deepEqual(forbiddenWrites, []);
});

function invoke(method = "post", body: unknown = payload, headers: Record<string, unknown> = { "idempotency-key": operationId }, query = { report_id: reportId }, rawHeaders?: string[], type = 'comment') {
  const path = "/admin/moderation/reports/:reportId/content/:type/:id/removal";
  const route = (removalRouter as any).stack.find((layer: any) => layer.route?.path === path && layer.route.methods[method])?.route;
  assert.ok(route, `Missing connected ${method} ${path}`);
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Route exceeded its test budget")), 8000);
    const response = { code: 200, setHeader() {}, set() { return this; }, status(value: number) { this.code = value; return this; },
      json(value: unknown) { clearTimeout(timer); resolve({ status: this.code, body: value }); return this; } };
    const request = { params: { id: subjectId, type, reportId }, query, body, rawHeaders, headers: { authorization: "Bearer synthetic", ...headers },
      log: { error() {}, warn() {}, info() {}, debug() {} } };
    Promise.resolve(route.stack[0].handle(request, response, (error: unknown) => { clearTimeout(timer); reject(error); })).catch(reject);
  });
}

test('event removal consults the lifecycle authority before the atomic command',async()=>{
  rpcReplies.get_reported_content_removal_context={data:{...context,subjectType:'event',eventState:'open'},error:null};
  reply.data={...receipt,subjectType:'event'};
  const result=await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},undefined,'event');
  assert.equal(result.status,200);
  assert.deepEqual(calls.map(call=>call.name),['get_reported_content_removal_context','remove_reported_content']);
});
test('an unknown event state never reaches the command',async()=>{
  rpcReplies.get_reported_content_removal_context={data:{...context,subjectType:'event',eventState:'invented'},error:null};
  assert.equal((await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},undefined,'event')).status,409);
  assert.equal(calls.length,1);
});
test('an event already removed still recovers its exact committed receipt',async()=>{
  rpcReplies.get_reported_content_removal_context={data:null,error:{code:'PT409'}};
  reply.data={...receipt,subjectType:'event',replayed:true};
  const result=await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},undefined,'event');
  assert.equal(result.status,200); assert.equal(result.body.replayed,true);
});
test('media with no legacy aliases reconciles cleanly; missing post-commit asset information remains retryable',async()=>{
  reply.data={...receipt,subjectType:'media'};
  rpcReplies.read_reported_content_target={data:{storage_bucket:'post-media',storage_path:'owner/file.jpg'},error:null};
  assert.equal((await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},undefined,'media')).status,200);
  rpcReplies.read_reported_content_target={data:null,error:{code:'PGRST202'}};
  assert.equal((await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},undefined,'media')).status,503);
});

test('reads a private, validated preview via the service-only RPC', async () => {
  reply.data=context;
  const result=await invoke('get');
  assert.equal(result.status,200);
  assert.deepEqual(result.body,context);
  assert.deepEqual(calls[0].args,{p_admin_id:adminId,p_type:'comment',p_id:subjectId,p_report_id:reportId});
  assert.equal(calls[0].name,'get_reported_content_removal_context');
});
test('binds actor, target, report, reason, version hashes and operation in one command', async () => {
  const result=await invoke();
  assert.equal(result.status,200);
  assert.equal(result.body.ownerId,undefined);
  assert.equal(calls[0].name,'remove_reported_content');
  assert.deepEqual(calls[0].args,{p_admin_id:adminId,p_type:'comment',p_id:subjectId,p_report_id:reportId,p_operation_id:operationId,
    p_reason:'Reviewed conduct',p_expected_content_token:token,p_expected_report_token:token});
});
for(const reason of ['', ' '.repeat(10), 'x'.repeat(1001), null]) test(`invalid reason ${String(reason).length}`,async()=>{
  assert.equal((await invoke('post',{...payload,reason})).status,400); assert.equal(calls.length,0);
});
test('refuses actor spoofing and duplicate idempotency headers',async()=>{
  assert.equal((await invoke('post',{...payload,admin_id:adminId})).status,400);
  assert.equal((await invoke('post',payload,{'idempotency-key':operationId},{report_id:reportId},['Idempotency-Key',operationId,'Idempotency-Key',operationId])).status,400);
  assert.equal(calls.length,0);
});
test('fresh admin role is required',async()=>{ role='user'; assert.equal((await invoke()).status,403); assert.equal(calls.length,0); });
for(const [code,status] of [['PT400',400],['PT403',403],['PT404',404],['PT409',409],['PGRST202',503],['55P03',503]]) {
  test(`RPC ${code} is an honest refusal`,async()=>{
    reply={data:null,error:{code,message:'private diagnostic'}};
    const result=await invoke(); assert.equal(result.status,status); assert.ok(!JSON.stringify(result.body).includes('private diagnostic'));
  });
}
for(const patch of [{subjectType:'post'},{operationId:subjectId},{auditId:null},{effect:'suspend_listing'},{committedAt:'invalid'}]) {
  test(`malformed receipt ${Object.keys(patch)[0]} never becomes success`,async()=>{
    reply.data={...receipt,...patch}; assert.equal((await invoke()).status,503);
  });
}

test("a report about the administrator does not exist for them, and an unreadable one is refused: the command is never sent", async () => {
  reported = { data: [{ id: reportId, reporter_id: subjectId, subject_type: "comment", subject_id: subjectId, subject_user_id: adminId }], error: null };
  for (const method of ["get", "post"]) assert.equal((await invoke(method)).status, 404, method);
  reported = { data: null, error: { message: "down" } };
  for (const method of ["get", "post"]) assert.equal((await invoke(method)).status, 503, method);
  assert.deepEqual(calls, []);
});

// ── A story, a highlight, a memory and a shared moment ───────────────────────

const ownerId = "a6000000-0000-4000-a000-000000000001", friendId = "a6000000-0000-4000-a000-000000000002", strangerId = "a6000000-0000-4000-a000-000000000003";
const PERSONAL = ["story", "highlight", "memory", "shared_moment"] as const;
let w: OwnedFilesWorld;
/** A database in memory in which the command has done its work, and a list of its calls. */
function personal(kind: string, memory: Record<string, unknown> = {}) {
  w = ownedFilesWorld();
  w.tokens.synthetic = adminId;
  w.tables.profiles = [{ id: adminId, role: "admin", account_status: "active" }];
  w.tables.moderation_reports = [{ id: reportId, reporter_id: strangerId, subject_type: kind, subject_id: subjectId, subject_user_id: ownerId, status: "open", thread_id: null }];
  w.tables.memories = kind === "memory" ? [{ id: subjectId, owner_id: ownerId, visibility: "custom", allowed_user_ids: [friendId], hidden_user_ids: [], trip_id: null, state: "removed", ...memory }] : [];
  w.tables.compass_feed_cache = [ownerId, friendId, strangerId].map((user_id) => ({ id: user_id, user_id, cache_key: `feed:${user_id}` }));
  w.tables.memory_derivative_registry = [{ id: "a6000000-0000-4000-b000-000000000001", scope_key: "put together from it", source_memory_ids: [subjectId], revocation_state: "ACTIVE" }];
  (w.client as any).rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    const answer = Promise.resolve(name === "remove_reported_content" ? { data: { ...receipt, subjectType: kind, ownerId }, error: null } : { data: { ...context, subjectType: kind }, error: null });
    return { abortSignal: () => answer };
  };
  _setTestClient(w.client, true);
}
const ready = () => w.tables.compass_feed_cache!.map((row) => row.user_id);
const copies = () => w.tables.memory_derivative_registry!.map((row) => [row.revocation_state, row.revocation_reason]);
const remove = (kind: string) => invoke("post", payload, undefined, undefined, undefined, kind);

for (const kind of PERSONAL) test(`a ${kind} is shown and taken down by the same command, and the answer does not name its owner`, async () => {
  personal(kind);
  const shown = await invoke("get", undefined, undefined, undefined, undefined, kind);
  assert.deepEqual([shown.status, shown.body], [200, { ...context, subjectType: kind }]);
  const { status, body } = await remove(kind);
  assert.deepEqual([status, body.subjectType, body.ownerId], [200, kind, undefined]);
  assert.deepEqual(calls.map(({ name, args }) => [name, args.p_type, args.p_id, args.p_report_id]), ["get_reported_content_removal_context", "remove_reported_content"].map((name) => [name, kind, subjectId, reportId]));
  // The ready-made suggestions of its owner hold highlights and memories; those of the memory's people as well.
  assert.deepEqual(ready(), { story: [ownerId, friendId, strangerId], highlight: [friendId, strangerId], memory: [strangerId], shared_moment: [ownerId, friendId, strangerId] }[kind]);
});

test("a kind that nobody can take down is refused before anything is asked", async () => {
  personal("story");
  for (const kind of ["user", "place", "review", "trip", "Story"]) assert.equal((await remove(kind)).status, 400, kind);
  assert.deepEqual(calls, []);
});

test("what was put together from a removed memory goes as when its owner deletes it", async () => {
  personal("memory");
  assert.equal((await remove("memory")).status, 200);
  const [[state, reason]] = copies() as [[string, string]];
  assert.equal(state, "REVOKED");
  assert.ok(isDeletionRevocation(reason), `only then can the owner have their own search built again: ${reason}`);
});

test("a second attempt after an appeal gave the memory back withdraws nothing", async () => {
  personal("memory", { state: "published" });
  assert.equal((await remove("memory")).status, 200);
  assert.deepEqual([ready(), copies()], [[ownerId, friendId, strangerId], [["ACTIVE", undefined]]]);
});

for (const table of ["memories", "memory_derivative_registry"]) test(`while ${table} cannot be read the removal is not called complete, and the next attempt completes it`, async () => {
  personal("memory");
  w.readErrors[table] = { code: "57014", message: "canceling statement due to statement timeout" };
  const first = await remove("memory");
  assert.deepEqual([first.status, first.body.error], [503, "degraded_unavailable"]);
  assert.match(first.body.message, /retry the same operation/);
  assert.deepEqual(copies(), [["ACTIVE", undefined]]);
  delete w.readErrors[table];
  assert.equal((await remove("memory")).status, 200);
  assert.deepEqual([ready(), copies()[0]![0]], [[strangerId], "REVOKED"]);
  assert.equal(calls[0]!.args.p_operation_id, calls[1]!.args.p_operation_id);
});
