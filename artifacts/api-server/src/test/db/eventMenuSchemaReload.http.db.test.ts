/**
 * 4336 and the schema cache of the API gateway. PostgREST runs before 4336 is installed, as it does on a target, and the
 * seven event list functions are asked before the reload and after it: five that the server calls, and two that only the
 * database functions call (check_event_menu_binding, event_menu_current_sources). It decides whether NOTIFY pgrst is needed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { it } from "node:test";

import { LOCAL_DB_URL, exec, seedUser } from "./localDb.ts";
import { bodyOf, headerOf, migration } from "./proposalFixtures.ts";
import { onOwnCopy } from "./tripInviteCopy.ts";

type Answer = { status: number; body: any };
const binary = process.env["TRIPS_LOCAL_POSTGREST"];

it("the five calls the server makes answer right after 4336; only event_menu_current_sources needs the schema reload", { skip: !LOCAL_DB_URL }, () => onOwnCopy("event_menu_reload", async (database) => {
  assert.ok(binary, "Set TRIPS_LOCAL_POSTGREST to the installed local PostgREST executable");
  // The database as it was before 4336. Its own check accepts nothing but these three bodies of 4263.
  for (const fn of ["event_menu_legacy_list", "event_menu_legacy_action", "check_event_menu_binding"]) {
    exec(`CREATE OR REPLACE ${headerOf(migration(4263), fn)}AS $before$${bodyOf(migration(4263), fn)}$before$;`);
  }
  exec(`DROP FUNCTION public.event_menu_current_sources(uuid,uuid[]);
    ALTER TABLE public.event_menu_legacy_responses DROP COLUMN source_bindings;`);

  const viewer = seedUser("reload_viewer"), host = seedUser("reload_host"), device = randomUUID(), event = randomUUID();
  exec(`INSERT INTO public.events(id,host_id,title,state,visibility) VALUES ('${event}','${host}','Reload rehearsal','open','public');
    INSERT INTO public.event_menu_evidence_actors(viewer,qualified) VALUES ('${viewer}',true)`);

  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as { port: number };
  await new Promise<void>((done) => probe.close(() => done()));
  const rest = `http://127.0.0.1:${port}`, secret = randomBytes(32).toString("hex");
  const signed = [{ alg: "HS256", typ: "JWT" }, { role: "service_role", exp: Math.floor(Date.now() / 1000) + 300 }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const service = `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
  const gateway = spawn(binary, [], { stdio: "ignore", env: { ...process.env,
    PGRST_DB_URI: database, PGRST_DB_ANON_ROLE: "anon", PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_JWT_SECRET: secret } });
  const ended = once(gateway, "exit");
  const headers = { Authorization: `Bearer ${service}`, "content-type": "application/json" };
  const rpc = async (fn: string, args: object): Promise<Answer> => {
    const r = await fetch(`${rest}/rpc/${fn}`, { method: "POST", headers, body: JSON.stringify(args) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const list = async () => {
    const page = await rpc("event_menu_legacy_list", { v: viewer, d: device, s: "pulse", tr: null, c: "Lisbon", ids: [event] });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.deepEqual(page.body.items, [event]);
    return page.body as { response: string; checked?: Record<string, unknown> };
  };
  const save = (response: string) => rpc("event_menu_owned_save", { v: viewer, d: device, b: response, i: event });
  const see = (response: string) => rpc("event_menu_legacy_action", { v: viewer, d: device, b: response, i: event, k: "visible_impression", target_trip: null, plan_item: null, action_at: null });
  /** Asks all seven. PostgREST answers PGRST202 for a function its cache does not hold; anything else came from the function. */
  const unknown = async (response: string) => {
    const at = new Date().toISOString(), nobody = randomUUID(), missing: string[] = [];
    for (const [fn, args] of [
      ["event_menu_current_sources", { actor: viewer, wanted: [event] }],
      ["event_menu_legacy_list", { v: viewer, d: device, s: "pulse", tr: null, c: "Lisbon", ids: [event] }],
      ["event_menu_legacy_action", { v: viewer, d: device, b: response, i: event, k: "visible_impression", target_trip: null, plan_item: null, action_at: null }],
      ["check_event_menu_binding", { v: viewer, d: device, b: response, i: event, destination: null }],
      ["event_menu_owned_save", { v: viewer, d: device, b: nobody, i: event }],
      ["event_menu_kernel_add", { p_command: {}, d: device, b: nobody, action_at: at }],
      ["event_menu_legacy_add", { v: viewer, d: device, b: nobody, action_at: at, p_item: {} }],
    ] as const) if ((await rpc(fn, args)).body?.code === "PGRST202") missing.push(fn);
    return missing;
  };
  try {
    for (let i = 0; ; i++) {
      if (await fetch(`${rest}/feature_flags?limit=0`, { headers }).then((r) => r.ok, () => false)) break;
      assert.ok(i < 200 && gateway.exitCode === null, "Local database gateway is available");
      await new Promise((done) => setTimeout(done, 50));
    }
    const old = await list();
    assert.equal(old.checked, undefined, "fixture check: the list of 4263");
    exec(migration(4336));

    // Before the reload. The cache still holds the six calls of 4263, and they run the new bodies.
    assert.deepEqual(await unknown(old.response), ["event_menu_current_sources"]);
    const refused = await save(old.response);
    assert.deepEqual([refused.status, refused.body.code, refused.body.message], [403, "42501", "Event list is unavailable"], "a card from before 4336 is refused, not saved");
    const now = await list();
    assert.equal((now.checked![event] as string[])[0], host, "the new list is bound to its source");
    assert.deepEqual([(await see(old.response)).body, (await see(now.response)).body, (await save(now.response)).body], ["refused", "accepted", "accepted"]);

    exec("NOTIFY pgrst, 'reload schema';");
    for (let i = 0; (await unknown(now.response)).length > 0; i++) {
      assert.ok(i < 100, "all seven answer after the reload");
      await new Promise((done) => setTimeout(done, 50));
    }
    assert.deepEqual((await save(now.response)).body, "already_saved");
  } finally {
    gateway.kill(); await ended;
  }
}));
