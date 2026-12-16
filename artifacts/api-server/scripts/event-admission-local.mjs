// Disposable, socket-only cluster. From artifacts/api-server, run the recipe in
// docs/qualification/discovery-surface-evidence.md under "Event admission".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { EVENT_WAITLIST_CORE_SCHEMA } from "../src/test/helpers/eventWaitlistPgliteSchema.ts";

const host = process.argv[2];
assert.match(host, /^\/private\/tmp\/event-admission\.[a-zA-Z0-9]+$/);
const session = async () => {
  const client = new pg.Client({host, port:55438, user:"postgres", database:"postgres", ssl:false, statement_timeout:5000});
  await client.connect();
  return client;
};
const sql = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const db = await session();
const other = await session();
try {
  const info = (await db.query("SELECT version(), current_setting('data_directory') AS dir, inet_server_addr() AS addr, to_regclass('public.events') AS existing")).rows[0];
  assert.equal(info.dir, host + "/data");
  assert.equal(info.addr, null);
  assert.equal(info.existing, null);
  console.log(info.version);
  const attendance = sql("baseline/20260819_baseline_structure.sql").match(/CREATE TABLE public\.event_attendee_states \([\s\S]*?\n\);/)[0];
  await db.query(EVENT_WAITLIST_CORE_SCHEMA + attendance +
    "ALTER TABLE public.event_attendee_states ADD PRIMARY KEY (event_id,user_id); GRANT ALL ON public.event_attendee_states TO service_role;");
  await db.query(sql("src/migrations/3906_event_waitlist_seat_under_event_lock.sql"));
  const [event, owner, a, b] = Array.from({length:4}, () => randomUUID());
  const reset = async () => {
    await db.query("TRUNCATE public.event_attendee_states, public.events CASCADE");
    await db.query("INSERT INTO public.events(id,host_id,title,state,max_attendees,starts_at) VALUES ($1,$2,'Quiz','open',1,clock_timestamp())",[event,owner]);
  };
  const seat = (c,u) => c.query("INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'going') ON CONFLICT(event_id,user_id) DO UPDATE SET status='going',updated_at=now()",[event,u]);
  const claim = (c,u) => c.query("SELECT public.claim_waitlist_seat($1,$2,now()+interval '1 hour') AS result",[event,u]).then(r=>r.rows[0].result);
  const accept = (c,u) => c.query("SELECT public.accept_waitlist_seat($1,$2) AS result",[event,u]).then(r=>r.rows[0].result);
  const queue = () => db.query("INSERT INTO public.event_waitlist(event_id,user_id,position) VALUES ($1,$2,1)",[event,a]);
  const arrival = c => c.query("INSERT INTO public.event_attendee_states(event_id,user_id,checked_in_at) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING RETURNING checked_in_at",[event,a]);
  const count = async () => (await db.query("SELECT count(*)::int AS n FROM public.event_rsvps WHERE status='going'")).rows[0].n;
  const leave = () => db.query("DELETE FROM public.event_rsvps WHERE user_id=$1",[a]);
  await reset();
  await db.query("BEGIN");
  await seat(db,a);
  await seat(other,b);
  await db.query("COMMIT");
  assert.equal(await count(),2);
  await reset(); await queue();
  assert.equal(await claim(db,a),"claimed");
  await seat(other,b);
  assert.equal(await accept(db,a),"no_seat");
  await reset(); await seat(db,a); await leave();
  assert.equal((await arrival(other)).rowCount,1);
  console.log("3906 alone reproduced 2 Going for 1 seat, a displaced offer and arrival after withdrawal");
  const migration = sql("src/migrations/4337_event_admission.sql");
  await db.query(migration);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'event_admission_%' AND tgenabled='O'")).rows[0].n,4);
  for (const name of ["event_guard_seat","event_guard_attendance"]) {
    const row = (await db.query(`SELECT prosecdef,proconfig,has_function_privilege('anon',oid,'EXECUTE') AS anon,
      has_function_privilege('authenticated',oid,'EXECUTE') AS client,has_function_privilege('service_role',oid,'EXECUTE') AS service
      FROM pg_proc WHERE oid=$1::regprocedure`, ["public."+name+"()"])).rows[0];
    assert.deepEqual(row,{prosecdef:false,proconfig:["search_path=pg_catalog"],anon:false,client:false,service:true});
  }
  await reset();
  await db.query("SET ROLE service_role");
  await other.query("SET ROLE service_role");
  const denied = (promise, code="P4337") => assert.rejects(promise,{code});
  // Wait for actual contention. A mere Promise.all does not establish overlap.
  async function race(first,second,expected) {
    await db.query("BEGIN");
    await first();
    const response = second().then(()=> "ok",err=>err.code);
    let blocked=false;
    for (let i=0;i<150;i++) {
      if ((await db.query("SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS waiting",[other.processID])).rows[0].waiting) {
        blocked=true;
        break;
      }
      await new Promise(r=>setTimeout(r,5));
    }
    await db.query("COMMIT");
    assert.ok(blocked,"second session never waited for the first writer");
    assert.equal(await response,expected);
  }
  await race(()=>seat(db,a),()=>seat(other,b),"P4337");
  await seat(other,a);
  assert.equal(await count(),1);
  await db.query("UPDATE public.event_rsvps SET status='maybe'");
  await queue();
  await race(()=>claim(db,a),()=>seat(other,b),"P4337");
  await db.query("UPDATE public.events SET state='waitlist'");
  assert.equal(await accept(other,a),"seated");
  assert.equal((await db.query("SELECT * FROM public.event_waitlist")).rowCount,0);
  assert.equal(await count(),1);
  await denied(queue());
  await leave();
  await denied(seat(other,b)); // reserve for the queue even before a claim
  await db.query("UPDATE public.events SET state='open'");
  await queue();
  await seat(other,b);
  assert.equal(await claim(db,a),"no_seat");
  await denied(db.query("UPDATE public.event_waitlist SET offer_expires_at=now()+interval '1 hour'"));
  await db.query("DELETE FROM public.event_rsvps");
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  await denied(seat(db,a),"25000");
  await db.query("ROLLBACK");
  await denied(db.query("INSERT INTO public.event_rsvps(event_id,user_id,status) VALUES ($1,$2,'going'),($1,$3,'going')",[event,a,b]));
  assert.equal(await count(),0);
  console.log("PASS last seat, duplicate, offer race, held queue, acceptance, legacy offer, isolation and multi-row rollback");
  await db.query("BEGIN");
  await db.query("UPDATE public.event_waitlist SET offer_expires_at=now()+interval '0.25 second'");
  await db.query("SELECT pg_sleep(0.30)");
  await denied(accept(db,a)); // now() frozen at BEGIN, expired by actual write
  await db.query("ROLLBACK");
  await db.query("UPDATE public.events SET max_attendees=null");
  await seat(db,a); await seat(other,b);
  assert.equal(await count(),2);
  assert.equal((await db.query("SELECT * FROM public.event_waitlist")).rowCount,0);
  await race(leave,()=>arrival(other),"P4338");
  await seat(db,a);
  await race(()=>db.query("UPDATE public.event_rsvps SET status='maybe' WHERE user_id=$1",[a]),()=>arrival(other),"P4338");
  await seat(db,a);
  await race(()=>db.query("UPDATE public.events SET state='cancelled'"),()=>arrival(other),"P4338");
  await denied(seat(other,owner));
  assert.equal((await db.query("SELECT * FROM public.event_attendee_states")).rowCount,0);
  console.log("PASS expiry while waiting, unlimited seats, cancellation, withdrawal and downgrade before check-in");
  for (const delta of ["+ interval '61 minutes'","- interval '481 minutes'"]) {
    await db.query("UPDATE public.events SET state='open', starts_at=now()"+delta);
    await denied(arrival(other),"P4338");
  }
  await db.query("UPDATE public.events SET starts_at=now()");
  const decision = (field) => db.query(`INSERT INTO public.event_attendee_states(event_id,user_id,${field}) VALUES ($1,$2,now())
    ON CONFLICT(event_id,user_id) DO UPDATE SET ${field}=now()`,[event,a]);
  await denied(decision("confirmed_at"),"P4338");
  await denied(decision("no_show_at"),"P4338");
  const receipt = (await arrival(db)).rows[0].checked_in_at;
  assert.equal((await arrival(other)).rowCount,0);
  await db.query("UPDATE public.events SET state='completed'");
  await decision("confirmed_at");
  await leave();
  await denied(decision("no_show_at"),"P4338");
  const state=(await db.query("SELECT * FROM public.event_attendee_states")).rows[0];
  assert.deepEqual(state.checked_in_at,receipt);
  assert.ok(state.confirmed_at);
  assert.equal(state.no_show_at,null);
  console.log("PASS time windows, host confirmation, lost reply, no-show refusal, historical receipt and permissions");
  await db.query("RESET ROLE");
  const rollback = migration.split("\n").filter(line=>line.startsWith("-- DROP ")).map(line=>line.slice(3)).join("\n");
  await db.query("BEGIN;"+rollback+"COMMIT;");
  assert.equal((await db.query("SELECT * FROM pg_trigger WHERE tgname LIKE 'event_admission_%'")).rowCount,0);
  await db.query(migration);
  await denied(decision("no_show_at"),"P4338");
  assert.equal((await db.query("SELECT * FROM public.event_attendee_states")).rowCount,1);
  console.log("PASS rollback and reapplication with retained history");
} finally { await db.end(); await other.end(); }
