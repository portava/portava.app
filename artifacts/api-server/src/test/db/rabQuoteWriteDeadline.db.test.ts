/**
 * rabQuoteWriteDeadline: a quoted answer is decided at its write, by PostgreSQL's clock (RAB-05, migration 4373).
 *
 * public.rab_quote_action checks the offer's expiry, the service start and the proof deadline, then writes the
 * receipt, the booking, the notice and the event. Each write can wait on a lock. Before 4373 nothing looked at the
 * clock again, so an answer that began on time and then waited past the close still succeeded.
 *
 * Two connections. The holder takes a fixture-only SHARE lock on a table the action writes AFTER its eligibility
 * check: rent_buddy_bookings (the status write; the earlier SELECT ... FOR UPDATE does not conflict with SHARE) or
 * buddy_booking_events (the last write). pg_blocking_pids proves the writer waits on that lock. blockedAt, the
 * deadline and releasedAt all come from the database clock. Nothing is stubbed except W5, which says so.
 *
 * Actions: 'accept' and 'withdraw' are the Buddy's, 'confirm' is the traveler's. 'release' ends an existing
 * assignment, has no answer deadline and is only checked to be unaffected.
 *
 * Run: LOCAL_DB_URL=postgresql://... node --import tsx/esm --test src/test/db/rabQuoteWriteDeadline.db.test.ts
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";
import { HAVE_DB, LOCAL_DB_URL, atEnd, exec } from "./localDb.js";

type Action = "accept" | "withdraw" | "confirm" | "release";
interface Offer { id: string; digest: string; expires: Date; start: number }

const traveler = randomUUID(), provider = randomUUID(), stranger = randomUUID(), buddy = randomUUID();
const market = `rab05-${buddy.slice(0, 8)}`, service = "fixture-service";
const FAR = (Math.floor(Date.now() / 86_400_000) + 365) * 86_400 + 36_000; // 10:00 UTC, a year from today
let admin: Client, holder: Client, slot = 0;
const open = new Set<Client>(); // every connection, so a failed assertion cannot leave one holding the process open

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function connect(role?: string) {
  const c = new Client({ connectionString: LOCAL_DB_URL, application_name: "rab05-quote" });
  open.add(c);
  await c.connect();
  await c.query("SET TIME ZONE 'UTC'");
  if (role) await c.query(`SET ROLE ${role}`);
  return c;
}
const close = (c: Client) => { open.delete(c); return c.end(); };
const clock = async (): Promise<Date> => (await admin.query("SELECT clock_timestamp() t")).rows[0].t;

/** A requested quote on its own day. `expiresMs` is counted from the database clock. */
async function offer({ expiresMs = 600_000, accepted = false, startsIn = 0 } = {}): Promise<Offer> {
  const id = randomUUID(), digest = randomBytes(32).toString("hex");
  const now = await clock();
  const start = startsIn ? Math.floor(now.getTime() / 1000) + startsIn : FAR + ++slot * 86_400;
  await admin.query("SELECT public.rab_ingest_inventory($1,$2,1,1,$3,$4,$5)", [traveler, digest, FAR * 2,
    JSON.stringify({ market, service, start, end: start + 3600, required: {}, preferred: {} }),
    JSON.stringify([{ id: buddy, time_zone: "UTC" }])]);
  const { rows } = await admin.query(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,
      duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,
      rab_terms_digest,rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at)
    VALUES($1,$2,$3,$4,$5,to_timestamp($6)::date,to_timestamp($6)::time,1,1,40,0,40,'requested',4000,to_timestamp($6),'UTC','Station',
      $7,1,1,1,public.rab_read_party_fence($3,$2),$8,clock_timestamp()+$9*interval '1 millisecond') RETURNING expires_at`,
    [id, buddy, traveler, market, service, start, digest, FAR * 2, expiresMs]);
  const made = { id, digest, expires: rows[0].expires_at as Date, start };
  if (accepted) await act(admin, made, "accept");
  return made;
}

interface Override { key?: string; actor?: string; quote?: number; generation?: number; validUntil?: number; provider?: number; version?: number }
async function act(c: Client, o: Offer, action: Action, x: Override = {}) {
  const { rows } = await c.query(
    "SELECT public.rab_quote_action($1,$2,$3,$4,$5,$6,$7,1,$8,$9,public.rab_read_party_fence($10,$3)) r",
    [x.actor ?? (action === "confirm" ? traveler : provider), o.id, buddy, x.quote ?? 1, x.generation ?? 0, action,
      x.key ?? `${o.id}-${action}`, x.validUntil ?? FAR * 2, x.provider ?? 1, traveler]);
  return rows[0].r as { receipt: Record<string, unknown>; replayed: boolean };
}

/** The whole booking row and every row an answer or a charge could leave behind. */
async function state(id: string) {
  const one = async (sql: string) => (await admin.query(sql, [id])).rows[0].v;
  return {
    booking: await one("SELECT to_jsonb(b) v FROM public.rent_buddy_bookings b WHERE id=$1"),
    receipts: await one("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.action,r.action_key),'[]') v FROM public.rab_action_receipts r WHERE booking_id=$1"),
    events: await one("SELECT coalesce(jsonb_agg(e.event ORDER BY e.created_at,e.id),'[]') v FROM public.buddy_booking_events e WHERE booking_id=$1"),
    notices: await one("SELECT coalesce(jsonb_agg(n.action ORDER BY n.action),'[]') v FROM public.rab_appointment_notices n WHERE offer_id=$1"),
    payments: await one("SELECT count(*)::int v FROM public.rent_buddy_booking_payments WHERE booking_id=$1"),
    ledger: await one("SELECT count(*)::int v FROM public.rent_buddy_earnings_entries WHERE booking_id=$1"),
    projections: await one("SELECT count(*)::int v FROM public.rab_trip_projections WHERE request_id=$1"),
  };
}

/** Start `write` while `table` is held in SHARE mode, see it wait on that lock, release at `until`. */
async function blocked<T>(table: string, until: Date, write: (c: Client) => Promise<T>, during?: () => Promise<void>) {
  const writer = await connect("service_role");
  const pid = (await writer.query("SELECT pg_backend_pid() p")).rows[0].p as number;
  let blockedAt: Date | undefined, releasedAt: Date, pending: Promise<PromiseSettledResult<T>>;
  await holder.query("BEGIN");
  try {
    await holder.query(`LOCK TABLE public.${table} IN SHARE MODE`);
    const hold = (await holder.query("SELECT pg_backend_pid() p")).rows[0].p as number;
    pending = Promise.allSettled([write(writer)]).then(([r]) => r!);
    for (let n = 0; n < 400 && !blockedAt; n++) {
      blockedAt = (await admin.query(`SELECT clock_timestamp() t FROM pg_locks WHERE pid=$1 AND NOT granted AND relation=$2::regclass
        AND mode='RowExclusiveLock' AND $3=ANY(pg_blocking_pids($1))`, [pid, `public.${table}`, hold])).rows[0]?.t;
      if (!blockedAt) await sleep(5);
    }
    assert.ok(blockedAt, `the writer never waited on ${table}`);
    if (during) await during();
    await holder.query("SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))", [until]);
    releasedAt = (await holder.query("SELECT clock_timestamp() t")).rows[0].t;
  } finally { await holder.query("ROLLBACK"); }
  const result = await pending;
  await close(writer);
  return { result, blockedAt, releasedAt };
}
const ms = (d: Date, n: number) => new Date(d.getTime() + n);
const reason = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String(r.reason.message) : "fulfilled");

describe("RAB-05 quoted answers are decided at the write", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
  before(async () => {
    const mine = `(SELECT id FROM public.rent_buddy_bookings WHERE buddy_id='${buddy}')`;
    // Receipts and notices are append-only by design; only this disposable harness role may remove its own rows.
    atEnd("the accounts and their dates", () => `SET LOCAL session_replication_role=replica;
      DELETE FROM public.rab_action_receipts WHERE buddy_id='${buddy}';
      DELETE FROM public.rab_accepted_segment_terms WHERE booking_id IN ${mine};
      DELETE FROM public.rab_appointment_notices WHERE offer_id IN ${mine};
      DELETE FROM public.buddy_booking_events WHERE booking_id IN ${mine};
      DELETE FROM public.rab_trip_projections WHERE request_id IN ${mine};
      DELETE FROM public.rent_buddy_bookings WHERE buddy_id='${buddy}';
      DELETE FROM public.rab_inventory_batches WHERE viewer_id='${traveler}';
      DELETE FROM public.rab_provider_evidence WHERE buddy_id='${buddy}';
      DELETE FROM public.rent_buddy_profiles WHERE id='${buddy}';
      DELETE FROM public.identity_verifications WHERE user_id='${provider}';
      DELETE FROM public.rab_party_epochs WHERE user_id IN ('${traveler}','${provider}','${stranger}');
      DELETE FROM public.profiles WHERE id IN ('${traveler}','${provider}','${stranger}');
      DELETE FROM auth.users WHERE id IN ('${traveler}','${provider}','${stranger}');`);
    exec(`INSERT INTO auth.users(id,email) VALUES ${[traveler, provider, stranger].map((u) => `('${u}','${u}@example.invalid')`).join(",")};
      INSERT INTO public.profiles(id,handle,name,verification_level) VALUES ${[traveler, provider, stranger].map((u) => `('${u}','rab05_${u.slice(0, 8)}','Local fixture','id_verified')`).join(",")}
        ON CONFLICT(id) DO UPDATE SET verification_level=excluded.verification_level;
      INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES('${provider}','stripe','live','verified',true);
      INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
        VALUES('${buddy}','${provider}','${market}','active',true,'active',40,false);
      SELECT public.rab_publish_provider('${buddy}',1,1,${FAR * 2},'${JSON.stringify({ market, services: [service], account_ok: true, market_open: true, verified: true, transport: { clearances: [], seats: {} } })}');`);
    admin = await connect("service_role");
    holder = await connect();
  });
  after(async () => {
    await Promise.all([...open].map(close));
  });

  for (const action of ["accept", "withdraw", "confirm"] as const) for (const table of ["rent_buddy_bookings", "buddy_booking_events"] as const) {
    it(`W1 ${action}: a wait on ${table} that passes the expiry refuses the answer and leaves nothing`, async (t) => {
      const o = await offer({ expiresMs: 900, accepted: action === "confirm" });
      const was = await state(o.id);
      const w = await blocked(table, ms(o.expires, 60), (c) => act(c, o, action));
      t.diagnostic(JSON.stringify({ action, table, blockedAt: w.blockedAt, deadline: o.expires, releasedAt: w.releasedAt, outcome: reason(w.result) }));
      assert.ok(w.blockedAt < o.expires && w.releasedAt > o.expires, "the wait straddled the deadline");
      assert.equal(reason(w.result), "stale_appointment_quote");
      assert.deepEqual(await state(o.id), was, "no receipt, status, event, notice, payment, ledger or trip effect");
      await assert.rejects(act(admin, o, action), /^error: stale_appointment_quote$/, "a retry after the close is refused too");
      assert.deepEqual(await state(o.id), was);
    });
  }

  it("W2 a wait that ends before the expiry stands once, and a lost reply retried after the expiry replays it", async () => {
    const o = await offer({ expiresMs: 1500 });
    const a = await blocked("rent_buddy_bookings", ms(await clock(), 80), (c) => act(c, o, "accept"));
    const c = await blocked("buddy_booking_events", ms(await clock(), 80), (w) => act(w, o, "confirm"));
    assert.ok(a.releasedAt < o.expires && c.releasedAt < o.expires);
    assert.equal(reason(a.result) + reason(c.result), "fulfilledfulfilled");
    const stood = await state(o.id);
    assert.equal(stood.booking.status, "scheduled");
    assert.deepEqual(stood.events, ["appointment_accept", "appointment_confirm"]);
    assert.deepEqual(stood.notices, ["accept", "confirm"]);
    assert.equal(stood.receipts.length, 2);
    await admin.query("SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))+0.02)", [o.expires]);
    assert.ok((await clock()) > o.expires);
    for (const [first, action] of [[a, "accept"], [c, "confirm"]] as const) {
      const original = (first.result as PromiseFulfilledResult<{ receipt: unknown }>).value.receipt;
      assert.deepEqual(await act(admin, o, action), { receipt: original, replayed: true }, "same key");
    }
    assert.deepEqual(await state(o.id), stood, "the retries added nothing");
    // A client that lost its key gets the same receipt under its new key; no second decision.
    assert.equal((await act(admin, o, "confirm", { key: `${o.id}-new-key` })).replayed, true);
    const alias = await state(o.id);
    assert.deepEqual({ ...alias, receipts: 0 }, { ...stood, receipts: 0 });
    assert.equal(alias.receipts.length, 3);
    assert.deepEqual(alias.receipts.filter((r: any) => r.action === "confirm").map((r: any) => r.receipt)[0], alias.receipts.filter((r: any) => r.action === "confirm").map((r: any) => r.receipt)[1]);
  });

  it("W3 the service start passing during the wait refuses the confirmation", async () => {
    const o = await offer({ accepted: true, startsIn: 1 });
    const was = await state(o.id);
    // The existing start rule is whole-second: refused once the clock reaches the second after the start.
    const w = await blocked("rent_buddy_bookings", new Date((o.start + 1) * 1000 + 40), (c) => act(c, o, "confirm"));
    assert.ok(w.blockedAt.getTime() < (o.start + 1) * 1000 && w.releasedAt < o.expires);
    assert.equal(reason(w.result), "stale_appointment_quote");
    assert.deepEqual(await state(o.id), was);
  });

  it("W4 the provider proof expiring during the wait refuses accept and confirm, not a withdrawal", async () => {
    for (const action of ["accept", "confirm", "withdraw"] as const) {
      const o = await offer({ accepted: action === "confirm" });
      const was = await state(o.id);
      const validUntil = Math.floor((await clock()).getTime() / 1000) + 2;
      const w = await blocked("rent_buddy_bookings", new Date(validUntil * 1000 + 40), (c) => act(c, o, action, { validUntil }));
      assert.ok(w.blockedAt.getTime() < validUntil * 1000 && w.releasedAt < o.expires);
      if (action === "withdraw") {
        assert.equal(reason(w.result), "fulfilled", "a withdrawal never needed a proof");
        assert.equal((await state(o.id)).booking.status, "declined");
      } else {
        assert.equal(reason(w.result), "inventory_refresh_required");
        assert.deepEqual(await state(o.id), was);
      }
    }
  });

  it("W5 the close is half-open: one microsecond before stands; at the close and after it are refused, before and after the writes", async () => {
    // clock_timestamp() cannot be stopped, so this case alone swaps it for a settable clock in the INSTALLED body, in a
    // transaction that is rolled back. The event trigger moves that clock after the action's last write.
    const o = await offer();
    const was = await state(o.id);
    const run = async (atCheck: string, atFinish: string) => {
      await holder.query("BEGIN");
      try {
        await holder.query(`CREATE FUNCTION public.rab05_clock() RETURNS timestamptz LANGUAGE sql VOLATILE AS 'SELECT current_setting(''rab05.clock'')::timestamptz';
          CREATE FUNCTION public.rab05_tick() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM set_config('rab05.clock',current_setting('rab05.finish'),true); RETURN NULL; END$$;
          CREATE TRIGGER rab05_tick AFTER INSERT ON public.buddy_booking_events FOR EACH ROW EXECUTE FUNCTION public.rab05_tick();
          DO $$ DECLARE f oid:='public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb)'::regprocedure; BEGIN
            EXECUTE replace(pg_get_functiondef(f),'clock_timestamp()','public.rab05_clock()'); END $$;`);
        for (const [k, v] of [["clock", atCheck], ["finish", atFinish]]) {
          await holder.query(`SELECT set_config('rab05.${k}',(expires_at+$1::interval)::text,true) FROM public.rent_buddy_bookings WHERE id=$2`, [v, o.id]);
        }
        return reason((await Promise.allSettled([act(holder, o, "accept")]))[0]!);
      } finally { await holder.query("ROLLBACK"); }
    };
    const before = "-1 microsecond", at = "0", late = "1 microsecond";
    assert.equal(await run(before, before), "fulfilled");
    for (const [check, finish] of [[at, at], [late, late], [before, at], [before, late]] as const) {
      assert.equal(await run(check, finish), "stale_appointment_quote", `${check} then ${finish}`);
    }
    assert.deepEqual(await state(o.id), was);
  });

  it("W6 the expiry worker's write queues behind a late answer and is the only outcome", async () => {
    const o = await offer({ expiresMs: 900 });
    const sweeper = await connect("service_role");
    let sweep: Promise<{ rowCount: number | null }> | undefined;
    const w = await blocked("rent_buddy_bookings", ms(o.expires, 60), (c) => act(c, o, "withdraw"), async () => {
      await sweeper.query("SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))+0.01)", [o.expires]);
      // lib/rentBuddyRequestSweeper.ts phase 1, the statement PostgREST sends.
      sweep = sweeper.query("UPDATE public.rent_buddy_bookings SET status='expired',updated_at=now() WHERE id=$1 AND status IN ('requested','pending') AND expires_at<now()", [o.id]);
    });
    assert.equal(reason(w.result), "stale_appointment_quote");
    assert.equal((await sweep!).rowCount, 1);
    await close(sweeper);
    const now = await state(o.id);
    assert.equal(now.booking.status, "expired");
    assert.deepEqual([now.receipts, now.events, now.notices], [[], [], []]);
  });

  it("W7 duplicate answers record one decision, and competing answers have one winner", async () => {
    const pair = async (o: Offer, one: [Action, Override], two: [Action, Override]) => {
      const [a, b] = await Promise.all([connect("service_role"), connect("service_role")]);
      try { return await Promise.allSettled([act(a!, o, ...one), act(b!, o, ...two)]); } finally { await close(a!); await close(b!); }
    };
    for (const keys of [["same", "same"], ["one", "two"]] as const) {
      const o = await offer();
      const r = await pair(o, ["accept", { key: o.id + keys[0] }], ["accept", { key: o.id + keys[1] }]);
      assert.deepEqual(r.map(reason), ["fulfilled", "fulfilled"]);
      const values = r.map((x) => (x as PromiseFulfilledResult<any>).value);
      assert.deepEqual(values.map((v) => v.replayed).sort(), [false, true]);
      assert.deepEqual(values[0].receipt, values[1].receipt);
      const s = await state(o.id);
      assert.deepEqual([s.events, s.notices], [["appointment_accept"], ["accept"]]);
    }
    const o = await offer({ accepted: true });
    const r = await pair(o, ["confirm", {}], ["withdraw", {}]);
    assert.deepEqual(r.map(reason).sort(), ["fulfilled", "stale_appointment_quote"]);
    const s = await state(o.id), won = r[0]!.status === "fulfilled" ? "confirm" : "withdraw";
    assert.equal(s.booking.status, won === "confirm" ? "scheduled" : "declined");
    assert.deepEqual([s.events, s.notices], [["appointment_accept", `appointment_${won}`], ["accept", won]]);
  });

  it("W8 a stale revision, generation, provider or the wrong party is refused before the close with no effect", async () => {
    const o = await offer();
    const was = await state(o.id);
    for (const [action, x, why] of [
      ["accept", { quote: 2 }, "stale_appointment_quote"], ["accept", { generation: 1 }, "stale_appointment_quote"],
      ["accept", { provider: 2 }, "inventory_refresh_required"], ["accept", { actor: stranger }, "booking_party_required"],
      ["withdraw", { actor: traveler }, "booking_party_required"], ["confirm", { actor: provider }, "booking_party_required"],
      ["confirm", {}, "buddy_consent_required"],
    ] as const) assert.equal(reason((await Promise.allSettled([act(admin, o, action, x)]))[0]!), why, `${action} ${JSON.stringify(x)}`);
    assert.deepEqual(await state(o.id), was);
  });

  it("W9 releasing an existing assignment has no answer deadline", async () => {
    const o = await offer({ expiresMs: 900, accepted: true });
    await act(admin, o, "confirm");
    const w = await blocked("rent_buddy_bookings", ms(o.expires, 60), (c) => act(c, o, "release", { generation: 1 }));
    assert.ok(w.blockedAt < o.expires && w.releasedAt > o.expires);
    assert.equal(reason(w.result), "fulfilled");
    assert.equal((await state(o.id)).booking.status, "cancelled_by_buddy");
  });
});
