// Runs the frozen journeys against the mounted API and a disposable local copy.
//   cd artifacts/api-server
//   HELDOUT_PG=postgresql://postgres@127.0.0.1:PORT HELDOUT_TEMPLATE=portava_local \
//   HELDOUT_PGRST=/path/to/postgrest HELDOUT_OUT=/path/results.json \
//   node --import tsx/esm ../../docs/qualification/roam/heldout-dec18/run.mjs [IDS...]
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { pathToFileURL } from "node:url";

const code = path.dirname(new URL(import.meta.url).pathname);
// HELDOUT_DIR runs another directory that has its own expected file and sums.
const here = process.env.HELDOUT_DIR ?? code;
// HELDOUT_BATCH=b selects the second frozen batch.
const batch = process.env.HELDOUT_BATCH === "b" ? "-b" : "";
const sums = Object.fromEntries(readFileSync(path.join(here, "SHA256SUMS" + batch), "utf8").trim().split("\n").map((l) => l.split(/\s+/).reverse()));
for (const f of Object.keys(sums)) assert.equal(createHash("sha256").update(readFileSync(path.join(here, f))).digest("hex"), sums[f], f + " is not the frozen file");
const all = JSON.parse(readFileSync(path.join(here, `expected${batch}.json`), "utf8"));
const wanted = process.argv.slice(2);
const scenarios = all.filter((s) => !wanted.length || wanted.includes(s.id));

const admin = process.env.HELDOUT_PG;
assert.equal(new URL(admin).hostname, "127.0.0.1");
const db = "roam_heldout_" + process.pid, login = db + "_login", dbUrl = `${admin}/${db}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sql(text, url = dbUrl) {
  const r = spawnSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", url], { input: text, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr + "\n" + text.slice(0, 400));
  return r.stdout.trim();
}
const secret = randomBytes(48).toString("base64url");
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function jwt(claims) {
  const body = b64({ alg: "HS256", typ: "JWT" }) + "." + b64(claims);
  return body + "." + createHmac("sha256", secret).update(body).digest("base64url");
}
const uid = (...parts) => {
  const h = createHash("sha256").update(["heldout-dec18", ...parts].join("|")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const src = (p) => import(pathToFileURL(path.resolve("src", p)).href);

sql(`CREATE DATABASE ${db} TEMPLATE ${process.env.HELDOUT_TEMPLATE ?? "portava_local"}`, admin + "/postgres");
const tmp = mkdtempSync(path.join(tmpdir(), "heldout-"));
let gateway, server;
const results = [];
try {
  sql(`CREATE ROLE ${login} LOGIN NOINHERIT; GRANT service_role, anon TO ${login};
    INSERT INTO feature_flags(flag,enabled) VALUES ${["roam_activity_enabled", "roam_public_live_plans_enabled", "shared_moments_enabled", "external_places_enabled", "live_places_enabled", "place_days_enabled"].map((f) => `('${f}',true)`)}
    ON CONFLICT(flag) DO UPDATE SET enabled=true`);
  // Optional: try a proposal on the disposable copy before any scenario runs.
  if (process.env.HELDOUT_SETUP) sql(readFileSync(process.env.HELDOUT_SETUP, "utf8"));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const u = new URL(admin);
  writeFileSync(path.join(tmp, "pgrst.conf"), `db-uri = "postgresql://${login}@127.0.0.1:${u.port}/${db}"
db-schemas = "public"\ndb-anon-role = "anon"\nserver-host = "127.0.0.1"\nserver-port = ${port}\njwt-secret = "${secret}"\n`);
  gateway = spawn(process.env.HELDOUT_PGRST, [path.join(tmp, "pgrst.conf")], { stdio: "ignore" });
  const origin = `http://127.0.0.1:${port}`, service = jwt({ role: "service_role", exp: Math.floor(Date.now() / 1000) + 3600 });
  for (let i = 0; ; i++) {
    const ok = await fetch(origin + "/feature_flags?select=flag&limit=1", { headers: { Authorization: "Bearer " + service } }).then((r) => r.ok, () => false);
    if (ok) break;
    assert.ok(i < 300, "gateway not ready");
    await sleep(100);
  }
  const require = createRequire(path.resolve("package.json"));
  const client = require("@supabase/supabase-js").createClient(origin, service, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, opts) => fetch(String(input).replace("/rest/v1/", "/"), opts) },
  });
  // Identity is the only synthetic part: a bearer token is "tok:<user id>".
  client.auth.getUser = async (tok) => ({
    data: { user: /^tok:/.test(tok) ? { id: tok.slice(4), app_metadata: {}, user_metadata: {} } : null }, error: null });
  (await src("lib/http.ts"))._setTestClient(client, true);
  (await src("lib/supabase.ts"))._setTestServiceClient(client);
  const express = require("express"), app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.log = { warn() {}, error() {}, info() {}, debug() {} };
    // The command commits, then the connection dies before any reply bytes.
    if (req.headers["x-drop-reply"]) res.json = () => { res.socket.destroy(); return res; };
    next();
  });
  app.use("/api", (await src("routes/roamOutings.ts")).default);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function http(who, url, body, lost) {
    try {
      const r = await fetch(base + url, { method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer tok:" + who, "Content-Type": "application/json", ...(lost ? { "x-drop-reply": "1" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch (e) {
      if (lost) return { lost: true };
      throw e;
    }
  }
  function worker(principal, mode = "") {
    const child = spawn(process.execPath, ["--import", "tsx/esm", path.join(code, "worker.mjs")], {
      env: { ...process.env, HELDOUT_WORKER: JSON.stringify({ origin, service, base, token: "tok:" + principal, principal, mode }) },
      stdio: ["ignore", "inherit", "inherit", "ipc"] });
    return new Promise((done) => {
      let said = null;
      child.on("message", (m) => { said = m; if (m.ready) child.kill("SIGKILL"); });
      child.on("exit", (code, signal) => done(said?.ready ? { killed: signal === "SIGKILL" } : said ?? { worker: "silent" }));
    });
  }

  let replica = false;
  function installClock() {
    // Mechanical replica: the installed Roam function text with its clock calls
    // pointed at a sequence. now() keeps one value per transaction.
    sql(`CREATE SEQUENCE public.heldout_tick;
      CREATE FUNCTION public.heldout_clock() RETURNS timestamptz LANGUAGE sql VOLATILE SECURITY DEFINER AS
        $$ SELECT 'epoch'::timestamptz + last_value * interval '1 microsecond' FROM public.heldout_tick $$;
      CREATE FUNCTION public.heldout_now() RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER AS $$
        BEGIN IF coalesce(current_setting('heldout.now',true),'')='' THEN
          PERFORM set_config('heldout.now',public.heldout_clock()::text,true); END IF;
        RETURN current_setting('heldout.now')::timestamptz; END $$;`);
    const changed = sql(`DO $do$ DECLARE f record; body text; n int:=0; BEGIN
      FOR f IN SELECT p.oid,pg_get_functiondef(p.oid) def FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace
        WHERE s.nspname='public' AND p.prokind='f' AND (p.proname LIKE 'roam\\_%' OR p.prosrc LIKE '%roam\\_%')
          AND p.prosrc ~* '(clock_timestamp|statement_timestamp|transaction_timestamp|\\mnow)\\s*\\(\\)|current_timestamp' LOOP
        body:=regexp_replace(f.def,'(pg_catalog\\.)?clock_timestamp\\s*\\(\\)','public.heldout_clock()','gi');
        body:=regexp_replace(body,'(pg_catalog\\.)?(statement_timestamp|transaction_timestamp|\\mnow)\\s*\\(\\)|\\mcurrent_timestamp\\M','public.heldout_now()','gi');
        EXECUTE body; n:=n+1; END LOOP;
      FOR f IN SELECT c.relname,a.attname,pg_get_expr(d.adbin,d.adrelid) e FROM pg_attrdef d JOIN pg_class c ON c.oid=d.adrelid
        JOIN pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum
        WHERE c.relname LIKE 'roam\\_%' AND pg_get_expr(d.adbin,d.adrelid) ~ '(now|clock_timestamp)\\(\\)' LOOP
        EXECUTE format('ALTER TABLE public.%I ALTER %I SET DEFAULT %s',f.relname,f.attname,
          regexp_replace(f.e,'(now|clock_timestamp)\\(\\)','public.heldout_clock()','g')); END LOOP;
      CREATE TABLE public.heldout_replica AS SELECT n AS functions; END $do$;
      SELECT functions FROM public.heldout_replica;`);
    console.log("clock replica: functions rewritten", changed);
    replica = true;
  }

  async function play(sc) {
    const ticks = sc.clock === "ticks";
    if (ticks && !replica) installClock();
    const id = (n) => uid(sc.id, "person", n), oid = (n) => uid(sc.id, "outing", n), lid = (n) => uid(sc.id, "link", n);
    const names = new Set(["omar"]);
    const note = (n) => n && names.add(n);
    for (const o of Object.values(sc.outings)) { note(o.host); o.cohosts.forEach(note); }
    for (const t of Object.values(sc.trips)) { note(t.owner); note(t.coord); t.members.forEach(note); }
    for (const s of sc.steps.flatMap((s) => s.steps ?? [s])) note(s.who);
    const person = Object.fromEntries([...names].map((n) => [id(n), n]));
    const T0 = ticks ? (sc.epoch ? Date.parse(sc.epoch) : 1_800_000_000_000) : Date.now();
    const at = (v) => (typeof v === "object" ? v.iso : new Date(T0 + v).toISOString());
    const abs = (v) => (typeof v === "object" ? v.abs : T0 + v);
    const setClock = (ms) => sql(`SELECT setval('public.heldout_tick',${Math.round((T0 + ms) * 1000)})`);
    if (ticks) setClock(0);
    const city = "Heldout " + sc.id;
    const placeOf = (n) => uid(sc.id, "place", n);
    const hosts = [...new Set(Object.values(sc.outings).map((o) => o.host))];
    const places = [...new Set(["square", ...Object.values(sc.outings).map((o) => o.place).filter(Boolean)])];
    const guests = [...names].filter((n) => n !== "omar" && !hosts.includes(n));
    sql(`INSERT INTO auth.users(id,email) VALUES ${[...names].map((n) => `('${id(n)}','${id(n)}@example.invalid')`)};
      INSERT INTO profiles(id,handle,name) VALUES ${[...names].map((n) => `('${id(n)}','${n}_${id(n).slice(0, 8)}','Heldout ${n}')`)} ON CONFLICT(id) DO NOTHING;
      INSERT INTO places(id,name,normalized_name,city) VALUES ${places.map((p) => `('${placeOf(p)}','${sc.id} ${p}','${sc.id.toLowerCase()} ${p}','${city}')`)};
      ${hosts.map((h) => `INSERT INTO shared_moments(id,owner_id,place_id,title) VALUES ('${uid(sc.id, "moment", h)}','${id(h)}','${placeOf("square")}','Heldout');
        INSERT INTO shared_moment_memberships(moment_id,user_id,role,status) VALUES ${[`('${uid(sc.id, "moment", h)}','${id(h)}','owner','accepted')`, ...guests.map((g) => `('${uid(sc.id, "moment", h)}','${id(g)}','member','accepted')`)]};`).join("\n")}
      ${Object.entries(sc.outings).filter(([, o]) => o.place).map(([n, o]) => `INSERT INTO posts(id,author_id,canonical_place_id) VALUES ('${uid(sc.id, "post", n)}','${id(o.host)}','${placeOf(o.place)}');`).join("\n")}`);
    for (const [n, o] of Object.entries(sc.outings)) {
      const terms = { id: oid(n), meeting: `${sc.id} ${n} gate`, capacity: o.cap, allowLate: o.late, waitlistEnabled: o.wait,
        holdSeconds: o.hold, reconfirmSeconds: o.reconfirm, startsAt: at(o.start), endsAt: at(o.end), requestUntil: at(o.req),
        decisionUntil: at(o.dec), meetUntil: at(o.meet), cohosts: o.cohosts.map(id) };
      const r = o.place
        ? await http(id(o.host), "/roam/publications", { ...terms, postId: uid(sc.id, "post", n), placeId: placeOf(o.place), activity: "harbour walk", zone: o.zone })
        : await http(id(o.host), `/shared-moments/${uid(sc.id, "moment", o.host)}/outings`, terms);
      if (r.status !== 200) throw new Error(`setup ${sc.id} ${n}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    for (const [n, t] of Object.entries(sc.trips)) {
      const trip = uid(sc.id, "trip", n);
      sql(`INSERT INTO trips(id,owner_id,title,destination_city) VALUES ('${trip}','${id(t.owner)}','Heldout ${n}','${city}');
        INSERT INTO trip_members(trip_id,user_id,status) VALUES ${t.members.map((m) => `('${trip}','${id(m)}','accepted')`)};
        ${t.coord ? `INSERT INTO roam_trip_coordinators(trip,principal,expires_at) VALUES ('${trip}','${id(t.coord)}','${at(t.until)}');` : ""}`);
    }
    for (const [n, s] of Object.entries(sc.stops)) {
      const o = sc.outings[s.covers], wide = (v, d) => new Date(abs(v) + d * 1000).toISOString();
      sql(`INSERT INTO trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private) VALUES
        ('${uid(sc.id, "stop", n)}','${uid(sc.id, "trip", s.trip)}','${id(s.by)}','Heldout stop ${n}','${placeOf(o.place)}','${wide(o.start, -1800)}','${wide(o.end, 1800)}',false)`);
    }

    const intents = new Map();
    const party = (outing, who) => sql(`SELECT request_id FROM roam_parties WHERE outing_id='${oid(outing)}' AND booker_id='${id(who)}'`) || uid(sc.id, "no request");
    const isLink = (n) => sc.steps.flatMap((s) => s.steps ?? [s]).some((s) => ["propose", "replace"].includes(s.verb) && s.args[0] === n);
    const stopOf = {};
    async function send(s) {
      const me = id(s.who), [a, b, c, d] = s.args, checkpoint = s.cp ?? 1, key = uid(sc.id, "key", s.key);
      const link = (body, n = a) => http(me, "/roam/trip-links/" + lid(n), body, s.lost);
      switch (s.verb) {
        case "worker": return worker(me, a);
        case "read": return http(me, "/roam/outings/" + oid(a));
        case "receipt": return http(me, `/roam/outings/${oid(a)}/receipts/${uid(sc.id, "key", b)}`);
        case "read_link": return link({ action: "read" });
        case "consent": return link({ action: "consent", checkpoint });
        case "revoke": return link({ action: "revoke" });
        case "submit": return link({ action: "submit" });
        case "propose": stopOf[a] = [b, c];
          return link({ action: "propose", stop: uid(sc.id, "stop", b), version: 0, outing: oid(c), checkpoint: 1, people: d.split(",").map(id) });
        case "replace": { const [stop, outing] = (stopOf[a] = stopOf[b]);
          return link({ action: "replace_party", previous: lid(b), stop: uid(sc.id, "stop", stop), version: 0, outing: oid(outing), checkpoint: 1, people: c.split(",").map(id) }); }
        case "dispatch": {
          const p = await http(me, "/roam/coordination/" + lid(a), { action: "proposal" });
          if (p.status !== 200) return p;
          return http(me, `/trips/roam/${lid(a)}/dispatch`, { checkpoint: 1, scope: p.body.scope }); }
      }
      let outing = a;
      if (s.verb === "withdraw_link") outing = stopOf[a][1];
      const slot = [s.who, outing, s.key].join("/");
      const request = (who) => {
        if (!intents.has(slot)) intents.set(slot, isLink(who) ? lid(who) : party(outing, who));
        return intents.get(slot);
      };
      const booker = (n) => id(isLink(n) ? sc.steps.flatMap((x) => x.steps ?? [x]).find((x) => ["propose", "replace"].includes(x.verb) && x.args[0] === n).who : n);
      const body = { key, checkpoint, action: s.verb };
      if (["request", "waitlist"].includes(s.verb)) body.party = +b;
      else if (["approve", "offer"].includes(s.verb)) Object.assign(body, { bookerId: booker(b), requestId: request(b), party: +c });
      else if (s.verb === "take_offer") Object.assign(body, { requestId: request(s.who), party: +b });
      else if (["withdraw", "accept_move", "checkin"].includes(s.verb)) body.requestId = s.req ? lid(s.req) : request(s.who);
      else if (s.verb === "withdraw_link") Object.assign(body, { action: "withdraw", requestId: lid(a) });
      else if (s.verb === "resize") Object.assign(body, { requestId: request(s.who), expectedParty: +b, party: +c });
      else if (s.verb === "move") Object.assign(body, { meeting: `${sc.id} moved to ${checkpoint + 1}`, meetUntil: at(s.meet_ms) });
      else if (s.verb === "revoke_cohost") body.cohostId = id(b);
      return http(me, `/roam/outings/${oid(outing)}/actions`, body, s.lost);
    }
    async function together(steps, until) {
      // Hold every outing row so the commands overlap inside the database.
      const workers = steps[0].verb === "worker";
      let hold, exit;
      if (!workers) {
        hold = spawn("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", dbUrl], { stdio: ["pipe", "pipe", "inherit"] });
        exit = once(hold, "exit");
        hold.stdin.write(`BEGIN; SELECT count(*) FROM (SELECT 1 FROM roam_occurrences WHERE id IN (${Object.keys(sc.outings).map((n) => `'${oid(n)}'`)}) FOR UPDATE) x;\n`);
        await once(hold.stdout, "data");
      }
      const replies = steps.map(send);
      let blocked = 0;
      if (hold) {
        for (const limit = Date.now() + 2500; Date.now() < limit && blocked < steps.length; await sleep(25))
          blocked = Math.max(blocked, +sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0`));
        if (until) await sleep(Math.max(0, T0 + until - Date.now()));
        hold.stdin.end("COMMIT;\n");
        await exit;
      }
      return { replies: await Promise.all(replies), blocked };
    }
    const outingName = Object.fromEntries(Object.keys(sc.outings).map((n) => [oid(n), n]));
    async function observe(model) {
      const out = { outings: {}, links: {}, calendar: {} };
      for (const n of Object.keys(sc.outings)) {
        const host = await http(id(sc.outings[n].host), "/roam/outings/" + oid(n));
        const rows = {};
        for (const who of sql(`SELECT booker_id FROM roam_parties WHERE outing_id='${oid(n)}'`).split("\n").filter(Boolean)) {
          const r = await http(who, "/roam/outings/" + oid(n)), mine = r.body?.mine;
          rows[person[who]] = r.status === 404 ? "hidden" : [mine?.state ?? null, mine?.party ?? null];
        }
        out.outings[n] = { remaining: host.body?.remaining ?? null, checkpoint: host.body?.checkpoint ?? null, parties: rows };
      }
      const links = Object.keys(model.links);
      for (const n of links) out.links[n] = +sql(`SELECT count(*) FROM roam_admission_receipts WHERE action_key='${lid(n)}'`);
      const linkName = Object.fromEntries(links.map((n) => [lid(n), n]));
      for (const who of Object.keys(model.calendar)) {
        const r = await http(id(who), "/compass/roam-outings");
        out.calendar[who] = r.status === 200 ? r.body.outings.map((o) => linkName[o.id] ?? `unknown ${outingName[o.id] ?? o.id}`).sort() : "status " + r.status;
      }
      return out;
    }
    const trace = [];
    for (let i = 0; i < sc.steps.length; i++) {
      const s = sc.steps[i], row = { replies: [] };
      if (s.kind === "at") setClock(s.at);
      else if (s.kind === "fixture") {
        const [x, y] = s.args;
        sql({
          block: () => `INSERT INTO blocks(blocker_id,blocked_id) VALUES ('${id(x)}','${id(y)}')`,
          unblock: () => `DELETE FROM blocks WHERE blocker_id='${id(x)}' AND blocked_id='${id(y)}'`,
          unmember: () => `UPDATE shared_moment_memberships SET status='removed' WHERE user_id='${id(x)}'`,
          member: () => `UPDATE shared_moment_memberships SET status='accepted' WHERE user_id='${id(x)}'`,
          tripleave: () => `UPDATE trip_members SET status='left' WHERE trip_id='${uid(sc.id, "trip", x)}' AND user_id='${id(y)}'`,
          tripjoin: () => `UPDATE trip_members SET status='accepted' WHERE trip_id='${uid(sc.id, "trip", x)}' AND user_id='${id(y)}'`,
          bump: () => `UPDATE trip_plan_items SET version=version+1 WHERE id='${uid(sc.id, "stop", x)}'`,
        }[s.op]());
      } else if (s.kind === "call") row.replies = [await send(s)];
      else Object.assign(row, await together(s.steps, s.until));
      row.state = await observe(sc.branches[0][i].state);
      trace.push(row);
    }
    return trace;
  }

  const free = new Set(["paused", "open"]); // control words the written contract does not name
  function replyFits(exp, got, step, tags) {
    const k = exp.k, st = got.status;
    if (k === "lost") return !!got.lost;
    if (k === "killed") return !!got.killed;
    if (k.startsWith("worker:")) return k === "worker:refused" ? "worker" in got && got.worker !== "submitted" : got.worker === k.slice(7);
    if (k === "none") return [200, 403, 404, 409].includes(st);
    if (k === "denied") return [403, 404, 409].includes(st);
    if (/^\d+$/.test(k)) return st === +k;
    if (st !== 200) return false;
    if (k.startsWith("receipt:")) return (got.body.receipt?.outcome ?? "none") === k.slice(8);
    let proof = got.body;
    if (exp.same?.startsWith("receipt/")) { proof = got.body.receipt; if (!proof) return false; }
    else if (exp.same?.startsWith("dispatch/")) { proof = got.body.operation; if (!proof) return false; }
    else if (k.startsWith("ok:") && !["ok:read", "ok:link", "ok:dispatch"].includes(k) && !free.has(k.slice(3)) && got.body.outcome !== k.slice(3)) return false;
    if (exp.same) {
      if (tags.has(exp.same) && !isDeepStrictEqual(tags.get(exp.same), proof)) return false;
      tags.set(exp.same, proof);
    }
    return true;
  }
  function stateDiff(exp, got) {
    const out = [];
    for (const [n, o] of Object.entries(exp.outings)) {
      const g = got.outings[n];
      if (o.remaining !== null && o.remaining !== g.remaining) out.push(`${n} free ${g.remaining}, expected ${o.remaining}`);
      if (o.checkpoint !== g.checkpoint) out.push(`${n} checkpoint ${g.checkpoint}, expected ${o.checkpoint}`);
      for (const who of new Set([...Object.keys(o.parties), ...Object.keys(g.parties)])) {
        const a = o.parties[who], b = g.parties[who];
        if (a === null) continue;
        if (a === undefined || b === undefined || typeof a !== typeof b) { out.push(`${n}/${who} ${JSON.stringify(b)}, expected ${JSON.stringify(a)}`); continue; }
        if (a === "hidden") continue;
        const state = b[0] === "ended" ? "closed" : b[0];
        if (a[0] !== state || (a[1] !== null && a[1] !== b[1])) out.push(`${n}/${who} ${JSON.stringify(b)}, expected ${JSON.stringify(a)}`);
      }
    }
    for (const [n, v] of Object.entries(exp.links)) if (v !== got.links[n]) out.push(`requests for ${n} ${got.links[n]}, expected ${v}`);
    for (const [w, v] of Object.entries(exp.calendar)) if (!isDeepStrictEqual(v, got.calendar[w])) out.push(`calendar ${w} ${JSON.stringify(got.calendar[w])}, expected ${JSON.stringify(v)}`);
    return out;
  }
  const label = (s) => (s.kind === "call" ? [s.who, s.verb, ...s.args].join(" ") : s.kind === "fixture" ? ["!", s.op, ...s.args].join(" ") : s.kind === "at" ? "at " + s.at / 1000 : s.kind + " " + s.steps.map(label).join(" | "));
  function score(sc, trace) {
    let best = null;
    for (const branch of sc.branches) {
      const tags = new Map(), misses = [];
      branch.forEach((e, i) => {
        const why = stateDiff(e.state, trace[i].state);
        e.results.forEach((x, j) => {
          const g = trace[i].replies[j];
          if (!replyFits(x, g, null, tags)) why.unshift(`reply ${g.status ?? ""} ${JSON.stringify(g.body ?? g).slice(0, 160)}, expected ${x.k}${x.same ? " (same as " + x.same + ")" : ""}`);
        });
        if (why.length) misses.push({ step: i + 1, action: label(sc.steps[i]), why });
      });
      if (!best || misses.length < best.length) best = misses;
    }
    return best;
  }

  for (const sc of [...scenarios].sort((a, b) => (a.clock === "ticks") - (b.clock === "ticks"))) {
    const row = { id: sc.id, title: sc.title, clock: sc.clock, steps: sc.steps.length };
    try {
      const trace = await play(sc);
      row.misses = score(sc, trace);
      row.overlap = trace.filter((t) => t.blocked !== undefined).map((t) => t.blocked);
      row.match = row.misses.length === 0;
      row.trace = createHash("sha256").update(JSON.stringify(trace.map((t) => t.state))).digest("hex").slice(0, 16);
      if (process.env.HELDOUT_TRACE) writeFileSync(path.join(process.env.HELDOUT_TRACE, sc.id + ".json"), JSON.stringify(trace, null, 1));
    } catch (e) { row.match = false; row.harness = String(e.stack ?? e).slice(0, 900); }
    results.push(row);
    console.log(row.match ? "match   " : "MISMATCH", sc.id, sc.title, row.overlap?.length ? `(waiting in database: ${row.overlap})` : "");
    if (!row.match) console.log(row.harness ?? row.misses.slice(0, 4).map((m) => `    ${m.step}. ${m.action}\n       ${m.why.join("\n       ")}`).join("\n") + (row.misses.length > 4 ? `\n    and ${row.misses.length - 4} later steps` : ""));
  }
  const ok = results.filter((r) => r.match).length;
  console.log(`${ok} of ${results.length} journeys matched the frozen expectations`);
  if (process.env.HELDOUT_OUT) writeFileSync(process.env.HELDOUT_OUT, JSON.stringify({ frozen: sums, postgres: sql("SHOW server_version"), node: process.version, platform: process.platform, results }, null, 1) + "\n");
} finally {
  server?.close(); server?.closeAllConnections?.();
  if (gateway) { gateway.kill(); await once(gateway, "exit"); }
  rmSync(tmp, { recursive: true, force: true });
  sql(`DROP DATABASE IF EXISTS ${db} WITH (FORCE); DROP ROLE IF EXISTS ${login};`, admin + "/postgres");
}
process.exit(results.every((r) => r.match) ? 0 : 1);
