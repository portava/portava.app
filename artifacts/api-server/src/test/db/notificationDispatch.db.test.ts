import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HAVE_DB, exec, jsonLiteral, psql } from "./localDb.js";

describe("4362 notification persistence and delivery", { skip: !HAVE_DB && "LOCAL_DB_URL not set" }, () => {
  const user = randomUUID();
  const notice = randomUUID();
  const claim = randomUUID();
  const source = randomUUID();
  const fixture = `BEGIN;
    INSERT INTO auth.users(id,email) VALUES ('${user}','${user}@local.test');
    INSERT INTO public.profiles(id,handle,name) VALUES ('${user}','dn_${user.slice(0,8)}','fixture');
    SET LOCAL ROLE service_role;`;
  const row = jsonLiteral({ id: notice, user_id: user, category: "trips", event_type: "trip.status_changed",
    title: "Test", body: "Test", source_type: "trip", source_id: source });
  const fence = jsonLiteral([{ rule: "recent", category: "trips", source_type: "trip", source_id: source,
    since: "2000-01-01T00:00:00Z", except_ids: [] }]);
  const insert = (extra: string) => `SELECT public.notification_insert_unless_duplicate(${row},${fence}${extra})->>'outcome';`;
  const queued = insert(",'{}'::jsonb");
  const pending = `SELECT count(*) FROM public.notification_dispatch_pending WHERE notification_id='${notice}';`;
  const start = (token = claim, owner = user, blocked = false) =>
    `SELECT public.notification_dispatch_start('${notice}','${owner}','${token}',${blocked});`;

  it("limits the table and every writer and claim signature to the service role", () => {
    const signatures = ["notification_insert_unless_duplicate(jsonb,jsonb)",
      "notification_insert_unless_duplicate(jsonb,jsonb,jsonb)", "notification_dispatch_start(uuid,uuid,uuid,boolean)"];
    for (const role of ["anon", "authenticated", "service_role"]) {
      const allowed = role === "service_role" ? "t" : "f";
      const checks = signatures.map(fn => `SELECT has_function_privilege('${role}', 'public.${fn}', 'EXECUTE');`);
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        checks.push(`SELECT has_table_privilege('${role}', 'public.notification_dispatch_pending', '${privilege}');`);
      }
      assert.deepEqual(exec(checks.join("\n")), checks.map(() => allowed));
    }
    assert.deepEqual(exec("SELECT relrowsecurity FROM pg_class WHERE oid='public.notification_dispatch_pending'::regclass"), ["t"]);
  });
  it("a duplicate send cannot convert a storage-only notice into a dispatch", () => {
    assert.deepEqual(exec(fixture + insert("") + queued + pending + "ROLLBACK;"), ["created","duplicate","0"]);
  });
  it("a malformed handoff aborts the insert instead of orphaning a notice", () => {
    const r = psql(fixture + insert(`,'{"senderId":"invalid"}'::jsonb`));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /invalid input syntax for type uuid/);
    assert.deepEqual(exec(`SELECT count(*) FROM public.notifications WHERE id='${notice}';` + pending), ["0","0"]);
  });
  it("only the same invocation can resolve an unacknowledged claim", () => {
    assert.deepEqual(exec(fixture + queued + queued + pending + start(claim, randomUUID()) +
      start() + start(randomUUID()) + start() + pending + "ROLLBACK;"),
    ["created","duplicate","1","f","t","f","t","1"]);
  });
  for (const reason of ["blocked", "dismissed_at", "expires_at", "prior attempt"]) {
    it(`retires the job while preserving history on ${reason}`, () => {
      const change = reason === "blocked" ? "" : reason === "prior attempt"
        ? `INSERT INTO public.notification_delivery_attempts(notification_id,user_id,channel,status)
             VALUES ('${notice}','${user}','in_app','sent');`
        : `UPDATE public.notifications SET ${reason}=now() WHERE id='${notice}';`;
      assert.deepEqual(exec(fixture + queued + change + start(claim, user, reason === "blocked") +
        pending + `SELECT count(*) FROM public.notifications WHERE id='${notice}';ROLLBACK;`), ["created","f","0","1"]);
    });
  }
});
