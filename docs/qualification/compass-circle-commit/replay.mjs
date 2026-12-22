// From artifacts/api-server with the existing dependencies. See README.md.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { VideoSegmentNativeCluster } from "../../../artifacts/api-server/src/test/memoryVideoSegmentsPostgresFixture.ts";
import { _setTestClient } from "../../../artifacts/api-server/src/lib/http.ts";
import { _setTestOpenAI } from "../../../artifacts/api-server/src/lib/openai.ts";
import compass from "../../../artifacts/api-server/src/routes/compass.ts";

const require = createRequire(join(process.cwd(), "package.json"));
const { createClient } = require("@supabase/supabase-js");
const express = require("express");
const sha = data => createHash("sha256").update(data).digest("hex");
const read = f => readFileSync(f, "utf8");
const postgrest = process.argv[2];
assert.equal(sha(readFileSync(postgrest)), "458c268cd6099659e9ef985520d857000b5c99f5f9076e31a7dc8acfe70dbe92");
assert.equal(process.env.DATABASE_URL, undefined);
assert.equal(process.env.SUPABASE_URL, "http://127.0.0.1:9");
assert.equal(process.env.EVENT_MENU_RANKING_MODE, "shadow");
const baseline = read("baseline/20260819_baseline_structure.sql");
const proposalPath = "src/migrations/4367_compass_memory_commit.sql";
const proposal = existsSync(proposalPath) ? read(proposalPath) : null;
const pg = new VideoSegmentNativeCluster("/opt/homebrew/opt/postgresql@17/bin");
const actor = "11111111-1111-4111-8111-111111111111";
const circle = "22222222-2222-4222-8222-222222222222";
const mid = "33333333-3333-4333-8333-333333333333";
const revision = "2026-12-01T10:00:00.123456+00:00";
const headers = { "If-Match": '"' + revision + '"' };
const token = randomUUID();
const app = express(), server = createServer(app);
let client, rest, restExited, apiBase, socketPath, sql, second, modelAction;
const methods = [];
const log = (id, detail) => console.log(JSON.stringify({ id, ...detail }));
const membership = `insert into circle_memberships(user_id,other_id,created_at) values ('${circle}','${actor}','${revision}');`;
const prior = `insert into compass_memories(id,user_id,scope,circle_owner_id,content,category,source,confidence,updated_at)
  values ('${mid}','${actor}','circle','${circle}','Original','food','taught',1,'${revision}');`;
const current = async () => sql("select coalesce(string_agg(content,',' order by content),'-') from compass_memories;");
const clean = async () => {
  modelAction = undefined;
  methods.length = 0;
  await sql("truncate circle_memberships,compass_memories;" + membership + prior);
};

// PostgREST has only a private Unix socket. Forward the real SDK's route,
// query, representation preferences and response bytes over that socket.
function transport(input, init) {
  const url = new URL(input);
  assert.equal(url.origin, "http://127.0.0.1:9");
  const path = url.pathname.replace(/^\/rest\/v1/, "") + url.search;
  const headers = new Headers(init.headers);
  headers.delete("authorization");
  headers.delete("apikey");
  methods.push(init.method + " " + path.split("?")[0]);
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: init.method, headers: Object.fromEntries(headers), signal: init.signal }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve(new Response(chunks.length ? Buffer.concat(chunks) : null,
        { status: res.statusCode, headers: res.headers })));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}
async function api(method, suffix, body, conditions = {}) {
  const response = await fetch(apiBase + suffix, {
    method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...conditions },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(6000)
  });
  return { status: response.status, body: await response.json() };
}
const teach = (statement = "Replacement", owner = circle) => api("POST", "/teach", { statement, circleOwnerId: owner });

async function setup() {
  await pg.start(false);
  const admin = pg.session();
  sql = q => admin.query(q);
  second = pg.session();
  const table = name => {
    const start = baseline.indexOf("CREATE TABLE public." + name + " (");
    assert.ok(start > 0);
    return baseline.slice(start, baseline.indexOf("\n);",start) + 3);
  };
  await sql(`
    alter database postgres set timezone to 'UTC';
    create role anon; create role authenticated; create role service_role bypassrls;
    create table profiles(id uuid primary key, account_status text);
    create table user_account_states(user_id uuid references profiles(id),state text,expires_at timestamptz);
    insert into profiles values ('${actor}','active'), ('${circle}','active');
    ${table("circle_memberships")} ${table("compass_memories")}
    alter table circle_memberships add primary key(user_id,other_id);
    alter table compass_memories add primary key(id);
    alter table compass_memories enable row level security;
    grant select on profiles,user_account_states to service_role;
    grant select,update on circle_memberships to service_role;
    grant select,update,insert,delete on compass_memories to service_role;
    ${read("src/migrations/2161_compass_memories_client_revoke.sql")}
    ${proposal ?? ""}`);
  log("sources", { version: await sql("show server_version;"), baseline: sha(baseline),
    migration: proposal && sha(proposal), postgrest: sha(readFileSync(postgrest)) });
  socketPath = join(pg.root,"rest.sock");
  rest = spawn(postgrest, [], { env: {
    PATH: "/usr/bin:/bin", HOME: pg.root, PGRST_LOG_LEVEL: "error",
    PGRST_DB_URI: "postgresql://postgres@/postgres?port=55433&host=" + encodeURIComponent(join(pg.root,"socket")),
    PGRST_DB_ANON_ROLE: "service_role", PGRST_SERVER_UNIX_SOCKET: socketPath, PGRST_SERVER_UNIX_SOCKET_MODE: "600",
    PGRST_DB_POOL: "4", PGRST_DB_CHANNEL_ENABLED: "false"
  }, stdio: ["ignore","ignore","inherit"] });
  restExited = once(rest, "close");
  for (let i=0;i<200 && !existsSync(socketPath) && rest.exitCode===null;i++) await delay(20);
  assert.equal(statSync(socketPath).mode & 0o777, 0o600);
  const sc = client = createClient(process.env.SUPABASE_URL, "synthetic", {
    global: { fetch: transport }, auth: { autoRefreshToken:false, persistSession:false }
  });
  sc.auth.getUser = async key => ({ data: { user: key === token ? { id: actor } : null }, error:null });
  _setTestClient(sc, true);
  _setTestOpenAI({ chat: { completions: { create: async ({messages}) => {
    const text = messages.at(-1).content;
    const compare = text.startsWith("NEW:");
    if (modelAction) await modelAction(compare);
    const result = compare ? [mid] : { category:"food", content: text.includes("Original") ? "Original" : "Replacement" };
    return { choices:[{ message:{ content: JSON.stringify(result) } }] };
  } } } });
  app.use(express.json());
  app.use((req,_res,next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api",compass);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  apiBase = "http://127.0.0.1:" + server.address().port + "/api/compass/me/memories";
  await clean();
  const response = await api("GET","");
  assert.equal(response.status, 200, response.body.error);
  assert.equal(response.body.memories[0].updatedAt, revision);
}

const checks = [];
const test = (id, run) => checks.push({ id,run });
async function waitForLock(pid, done) {
  for (let i=0; i<150 && !done(); i++) {
    if (await sql("select exists(select from pg_stat_activity where " + pid + " = any(pg_blocking_pids(pid)));") === "t") return true;
    await delay(10);
  }
  return false;
}
test("reviewed-microseconds", async () => {
  const url = "/" + mid;
  const stale = { "If-Match": '"2026-12-01T10:00:00.123455+00:00"' };
  assert.equal((await api("PATCH",url,{content:"Wrong"},stale)).status,409);
  assert.equal((await api("DELETE",url,null,stale)).status,409);
  const edit = await api("PATCH",url,{content:"Edited"},headers);
  assert.equal(edit.status,200);
  assert.equal(edit.body.memory.content,"Edited");
  assert.equal((await api("DELETE",url,null,headers)).status,409);
  assert.equal((await api("DELETE",url,null,{"If-Match":JSON.stringify(edit.body.memory.updatedAt)})).status,200);
  assert.equal(await current(),"-");
});
test("withdrawal-during-write", async () => {
  const pid = await second.query("begin; delete from circle_memberships; select pg_backend_pid();");
  let finished = false;
  const result = teach().finally(() => { finished=true; });
  const waited = await waitForLock(pid,()=>finished);
  await second.query("commit;");
  const { status } = await result;
  const content = await current();
  log("withdrawal", { waited,status,content,methods });
  assert.equal(status,403);
  assert.equal(content,"Original");
  assert.equal(waited,true);
});
test("failed-insert-retains-previous",async () => {
  await sql("alter table compass_memories add constraint fixture_reject check (content <> 'Replacement');");
  try {
    const {status} = await teach();
    const content = await current();
    log("rejected", { status,content,methods });
    assert.ok(status>=500);
    assert.equal(content,"Original");
  } finally { await sql("alter table compass_memories drop constraint fixture_reject;"); }
});
test("rejoin-during-interpretation",async () => {
  modelAction = async compare => { if (!compare) await sql("delete from circle_memberships;" + membership.replace("123456","123457")); };
  const result = await teach();
  log("fresh-membership",{status:result.status,content:await current()});
  assert.equal(result.status,403);
  assert.equal(await current(),"Original");
});
test("concurrent-edit-survives",async () => {
  modelAction = async compare => { if (compare) await sql("update compass_memories set content='Edited',updated_at=updated_at+interval '1 microsecond';"); };
  const result = await teach();
  log("edited",{status:result.status,content:await current()});
  assert.equal(result.status,409);
  assert.equal(await current(),"Edited");
});
test("committed-retry",async () => {
  const first = await teach();
  assert.equal(first.status,201);
  assert.equal(await current(),"Replacement");
  const retry = await teach();
  assert.equal(retry.status,201);
  assert.equal(retry.body.memory.id,first.body.memory.id);
  assert.equal(await current(),"Replacement");
});
test("personal-failed-replacement",async () => {
  await sql("update compass_memories set scope='long_term',circle_owner_id=null; alter table compass_memories add constraint fixture_reject check (content <> 'Replacement');");
  try {
    const result = await api("POST","/teach",{statement:"Replacement"});
    assert.ok(result.status>=500);
    assert.equal(await current(),"Original");
  } finally { await sql("alter table compass_memories drop constraint fixture_reject;"); }
});
test("personal-rejected-at-cap",async () => {
  await sql(`insert into compass_memories(user_id,scope,content)
    select '${actor}','long_term','Preference'||i from generate_series(1,50) i;
    alter table compass_memories add constraint fixture_reject check (content <> 'Replacement');`);
  try {
    const result = await api("POST","/teach",{statement:"Replacement"});
    assert.ok(result.status>=500);
    assert.equal(await sql("select count(*) from compass_memories where scope='long_term';"),"50");
  } finally { await sql("alter table compass_memories drop constraint fixture_reject;"); }
});
test("two-concurrent-first-statements",async () => {
  await sql("truncate compass_memories;");
  const pid = await second.query("begin; lock compass_memories in share mode; select pg_backend_pid();");
  const a = teach();
  assert.ok(await waitForLock(pid,()=>false));
  const b = teach();
  let waiting=false;
  for(let n=0;n<150;n++){
    if(await sql("select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock';")==="2") { waiting=true; break; }
    await delay(10);
  }
  await second.query("commit;");
  const [first, other] = await Promise.all([a,b]);
  assert.ok(waiting);
  assert.equal(first.status,201);
  assert.equal(other.status,201);
  assert.equal(await current(),"Replacement");
  assert.equal(first.body.memory.id,other.body.memory.id);
});
test("only-owner-or-current-directed-edge",async () => {
  await sql("delete from circle_memberships; insert into circle_memberships(user_id,other_id) values ('"+actor+"','"+circle+"');");
  assert.equal((await teach()).status,403);
  const result = await teach("Replacement",actor);
  assert.equal(result.status,201);
  assert.equal(result.body.memory.circleOwnerId,actor);
  assert.equal(await current(),"Original,Replacement");
});
test("commit-first-holds-membership-until-write",async () => {
  const withdrawing = pg.session();
  const pid = await second.query("begin; select id from compass_memories for update;");
  assert.equal(pid,mid);
  const blocker = await second.query("select pg_backend_pid();");
  const work = teach();
  assert.equal(await waitForLock(blocker,()=>false),true);
  const writer = await sql("select pid from pg_stat_activity where "+blocker+" = any(pg_blocking_pids(pid));");
  const removal = withdrawing.query("delete from circle_memberships;");
  const held = await waitForLock(writer,()=>false);
  await second.query("commit;");
  const result = await work;
  await removal;
  assert.equal(held,true);
  assert.equal(result.status,201);
  assert.equal(await current(),"Replacement");
  assert.equal((await teach()).status,403);
});
test("no-duplicate-resurrection", async () => {
  const blocker = await second.query("begin; delete from compass_memories; select pg_backend_pid();");
  const request = teach("Original");
  const held = await waitForLock(blocker,()=>false);
  await second.query("commit;");
  assert.equal((await request).status,409);
  assert.equal(held,true);
  assert.equal(await current(),"-");
});
test("successful-cap-and-replacement", async () => {
  await sql(`insert into compass_memories(user_id,scope,content,updated_at)
    select '${actor}','long_term','Preference'||i,now()+i*interval '1 microsecond' from generate_series(1,50) i;`);
  assert.equal((await api("POST","/teach",{statement:"Replacement"})).status,201);
  assert.equal(await sql("select count(*) from compass_memories where scope='long_term';"),"50");
  assert.equal(await sql("select count(*) from compass_memories where content='Preference1';"),"0");
  assert.equal(await sql("select count(*) from compass_memories where content='Original';"),"1");
  await sql("update compass_memories set category='food' where scope='long_term';");
  const oldId = await sql("select id from compass_memories where content='Preference5';");
  await sql("delete from compass_memories where scope='circle';update compass_memories set id='"+mid+"' where id='"+oldId+"';");
  assert.equal((await api("POST","/teach",{statement:"Original"})).status,201);
  assert.equal(await sql("select count(*) from compass_memories;"),"50");
  assert.equal(await sql("select count(*) from compass_memories where id='"+mid+"';"),"0");
});
test("separate-sessions-and-confidence-floor", async () => {
  const {createMemory} = await import("../../../artifacts/api-server/src/compass/CompassMemoryService.ts");
  const entry = {scope:"session",category:"food",source:"compressed",content:"Snack",confidence:0.7};
  const first = await createMemory(client,actor,{ ...entry, conversationId:circle });
  const next = await createMemory(client,actor,{ ...entry, conversationId:actor });
  assert.notEqual(first.id,next.id);
  await createMemory(client,actor,{ scope:"circle", circleOwnerId:circle, category:"food", source:"inferred",
    content:"Other",confidence:0.3 });
  assert.equal(await sql("select confidence from compass_memories where id='"+mid+"';"),"0.5");
  await createMemory(client,actor,{ scope:"circle", circleOwnerId:circle, category:"food", source:"inferred",
    content:"Other two",confidence:0.3 });
  assert.equal(await sql("select confidence from compass_memories where id='"+mid+"';"),"0.5");
});
test("recent-edit-at-cap-survives", async () => {
  await sql(`insert into compass_memories(user_id,scope,content,updated_at)
    select '${actor}','long_term','Preference'||i,'2026-12-01'::timestamptz+i*interval '1 microsecond' from generate_series(1,50) i;`);
  const blocker = await second.query("begin; update compass_memories set content='Edited',updated_at=clock_timestamp() where content='Preference1'; select pg_backend_pid();");
  const work = api("POST","/teach",{statement:"Replacement"});
  const waited = await waitForLock(blocker,()=>false);
  await second.query("commit;");
  const result = await work;
  assert.ok(waited);
  assert.equal(result.status,201);
  assert.equal(await sql("select count(*) from compass_memories where content='Edited';"),"1");
  assert.equal(await sql("select count(*) from compass_memories where content='Preference2';"),"0");
  assert.equal(await sql("select count(*) from compass_memories where scope='long_term';"),"50");
});
test("longer-than-storage-precision", async () => {
  const condition = {"If-Match": '"2026-12-01T10:00:00.1234561+00:00"'};
  const edit = await api("PATCH","/"+mid,{content:"Wrong"},condition);
  assert.ok([400,409].includes(edit.status),"unexpected response "+edit.status);
  assert.equal(await current(),"Original");
});
const procedure = "public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer)";
test("service-grants-and-replay",async () => {
  const acl = async () => sql(`select concat_ws(',',prosecdef,has_function_privilege('anon',oid,'execute'),
    has_function_privilege('authenticated',oid,'execute'),has_function_privilege('service_role',oid,'execute'))
    from pg_proc where oid='${procedure}'::regprocedure;`);
  assert.equal(await acl(),"f,f,f,t");
  const digest=()=>sql("select md5(pg_get_functiondef('"+procedure+"'::regprocedure));");
  const before=await digest();
  await sql(proposal);
  assert.equal(await digest(),before);
  assert.equal(await acl(),"f,f,f,t");
  assert.equal(await current(),"Original");
});
test("catalog-read-only",async () => {
  // Use only the schema shape for this replay. No simulated applied receipts.
  await sql("create table schema_migration_ledger(filename text primary key, checksum text, applied_at timestamptz);");
  const result = await sql(read(new URL("./catalog.sql", import.meta.url)));
  const signature = result.split("\n").find(line=>line.startsWith(procedure+"|"));
  assert.ok(signature && /\|f\|f\|t\|[a-f0-9]{64}$/.test(signature));
  log("local-catalog",{definition:signature.split("|").at(-1),ledger:"empty fixture"});
});
test("rollback-no-write-fallback-and-reapply",async () => {
  const rollback = read(new URL("./reviewed.down.sql",import.meta.url));
  const snapshot = () => sql("select md5(jsonb_agg(to_jsonb(m) order by m.id)::text) from compass_memories m;");
  const before = await snapshot();
  await sql("SET rumazi.compass_disposable_replay = 'on';\n" + rollback);
  assert.equal(await sql("select to_regprocedure('"+procedure+"') is null;"),"t");
  assert.ok((await teach()).status>=500);
  assert.equal(await snapshot(),before);
  await sql(proposal);
  assert.equal(await snapshot(),before);
  assert.equal((await teach()).status,201);
  log("reapplied",{rollback:sha(rollback),retained:true});
});
let failed = 0;
try {
  await setup();
  for (const { id,run } of checks) {
    try {
      await clean();
      await run();
      log(id,{pass:true});
    } catch (error) {
      log(id,{pass:false,error:error.message,methods});
      await second.query("rollback;");
      failed++;
    }
  }
  log("total",{passed:checks.length-failed,failed});
  if (failed) process.exitCode=1;
} finally {
  _setTestClient(null,false);
  _setTestOpenAI(null);
  if (server.listening) { server.closeAllConnections(); server.close(); }
  if (rest) { rest.kill(); await restExited; }
  await pg.close();
}
