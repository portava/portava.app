/**
 * rabPlanWriteDeadline: an answer inside a service plan, a coordinator operation or a cash rescue is decided at the
 * LAST write of its transaction, by PostgreSQL's clock (RAB-05, migration 4374).
 *
 * 4373 made public.rab_quote_action read its limits again after its own last write. Its callers keep writing: the next
 * selected date, the plan receipt, the coordinator's operation, a rescue's plan membership. A wait there carried an
 * answer already checked past its close. rabQuoteWriteDeadline.db.test.ts covers rab_quote_action itself; nothing here
 * repeats it.
 *
 * Two connections. The holder takes a lock the writer needs AFTER the inner decision; pg_blocking_pids proves the wait
 * and pg_locks names it. blockedAt, the deadline and releasedAt come from the database clock. Where product code can
 * hold the same row the holder takes that row lock; a SHARE table lock or an uncommitted duplicate stands in where it
 * cannot, and the case says so. Nothing else is stubbed except P9, which says so.
 *
 * Run: LOCAL_DB_URL=postgresql://... node --import tsx/esm --test src/test/db/rabPlanWriteDeadline.db.test.ts
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it, type TestContext } from "node:test";
import { Client } from "pg";
import { HAVE_DB, LOCAL_DB_URL, atEnd, exec, keepFlags } from "./localDb.js";

interface Buddy { id: string; user: string }
interface Offer { id: string; buddy: Buddy; digest: string; expires: Date; start: number; minor: number }
interface OfferInput { id?: string; buddy?: Buddy; expiresMs?: number; accepted?: boolean; start?: number; hours?: number; extra?: Record<string, unknown>; also?: Buddy[]; digest?: string }

const traveler = randomUUID(), coordinator = randomUUID(), treasury = randomUUID();
const people: string[] = [traveler, coordinator, treasury], buddies: Buddy[] = [];
const market = `rabplan-${traveler.slice(0, 8)}`, service = "fixture-service";
const FAR = (Math.floor(Date.now() / 86_400_000) + 365) * 86_400 + 36_000; // 10:00 UTC, a year from today
let admin: Client, root: Client, holder: Client, slot = 0;
const open = new Set<Client>(); // every connection, so a failed assertion cannot leave one holding the process open

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ms = (d: Date, n: number) => new Date(d.getTime() + n);
const reason = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String(r.reason.message) : "fulfilled");
const settle = async (p: Promise<unknown>) => reason((await Promise.allSettled([p]))[0]!);
async function connect(role?: string) {
  const c = new Client({ connectionString: LOCAL_DB_URL, application_name: "rab05-plan" });
  open.add(c);
  await c.connect();
  await c.query("SET TIME ZONE 'UTC'");
  if (role) await c.query(`SET ROLE ${role}`);
  return c;
}
const close = (c: Client) => { open.delete(c); return c.end(); };
const one = async (c: Client, sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows[0]?.v;
const clock = async (): Promise<Date> => one(admin, "SELECT clock_timestamp() v");
const past = (d: Date) => admin.query("SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp()))+0.03)", [d]);
const person = (id: string) => `INSERT INTO auth.users(id,email) VALUES('${id}','${id}@example.invalid');
  INSERT INTO public.profiles(id,handle,name,verification_level) VALUES('${id}','rabp_${id.slice(0, 8)}','Local fixture','id_verified')
    ON CONFLICT(id) DO UPDATE SET verification_level=excluded.verification_level;`;

async function makeBuddy(): Promise<Buddy> {
  const b = { id: randomUUID(), user: randomUUID() };
  buddies.push(b);
  await root.query(`${person(b.user)}
    INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES('${b.user}','stripe','live','verified',true);
    INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
      VALUES('${b.id}','${b.user}','${market}','active',true,'active',40,false);`);
  await admin.query("SELECT public.rab_publish_provider($1,1,1,$2,$3)", [b.id, FAR * 2,
    JSON.stringify({ market, services: [service], account_ok: true, market_open: true, verified: true, transport: { clearances: [], seats: {} } })]);
  return b;
}

/** A requested quote, on its own day unless `start` is given. `expiresMs` is counted from the database clock. */
async function offer(x: OfferInput = {}): Promise<Offer> {
  const buddy = x.buddy ?? await makeBuddy(), id = x.id ?? randomUUID(), digest = x.digest ?? randomBytes(32).toString("hex");
  const start = x.start ?? FAR + ++slot * 86_400, hours = x.hours ?? 1, usd = 40 * hours;
  if (!x.digest) await admin.query("SELECT public.rab_ingest_inventory($1,$2,1,1,$3,$4,$5)", [traveler, digest, FAR * 2,
    JSON.stringify({ market, service, start, end: start + hours * 3600, required: {}, preferred: {} }),
    JSON.stringify([buddy, ...(x.also ?? [])].map((b) => ({ id: b.id, time_zone: "UTC" })))]);
  const row: Record<string, unknown> = {
    id, buddy_id: buddy.id, traveler_id: traveler, city: market, category: service, duration_h: hours, group_size: 1,
    total_usd: usd, deposit_usd: 0, cash_balance_usd: usd, status: "requested", reviewed_total_minor: usd * 100,
    rab_zone: "UTC", rab_meeting_label: "Station", rab_terms_digest: digest, rab_quote_version: 1, rab_source_version: 1,
    rab_provider_version: 1, rab_proof_expires: FAR * 2, ...x.extra };
  const keys = Object.keys(row);
  const expires = await one(admin, `INSERT INTO public.rent_buddy_bookings(${keys.join(",")},booking_date,start_time,rab_starts_at,rab_party_fence,expires_at)
    VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")},to_timestamp(${start})::date,to_timestamp(${start})::time,to_timestamp(${start}),
      public.rab_read_party_fence('${traveler}','${buddy.id}'),clock_timestamp()+${x.expiresMs ?? 600_000}*interval '1 millisecond') RETURNING expires_at v`,
    Object.values(row));
  const made = { id, buddy, digest, expires: expires as Date, start, minor: usd * 100 };
  if (x.accepted) await act(admin, made, "accept", Number(x.extra?.["rab_expected_generation"] ?? 0));
  return made;
}
async function act(c: Client, o: Offer, action: string, generation = 0, validUntil = FAR * 2) {
  return one(c, "SELECT public.rab_quote_action($1,$2,$3,(SELECT rab_quote_version FROM public.rent_buddy_bookings WHERE id=$2),$4,$5,$6,1,$7,1,public.rab_read_party_fence($8,$3)) v",
    [action === "confirm" ? traveler : o.buddy.user, o.id, o.buddy.id, generation, action, `${o.id}-${action}`, validUntil, traveler]);
}
const fence = (o: Offer) => one(admin, "SELECT public.rab_read_party_fence($1,$2) v", [traveler, o.buddy.id]);
const proof = async (o: Offer, validUntil = FAR * 2) => ({ version: 1, validUntil, provider: 1, party: await fence(o) });
const view = (plan: string, actor: string = traveler) => one(admin, "SELECT public.rab_plan_view($1,$2) v", [actor, plan]);

/** Two or more offers in one plan, confirmed in the given order (the owner walks booking ids). */
const ordered = (n: number): string[] => Array.from({ length: n }, () => randomUUID()).sort();
async function planOf(offers: Offer[], roles?: Record<string, boolean>) {
  const id = randomUUID(), ids = offers.map((o) => o.id);
  if (!roles) await admin.query("SELECT public.rab_plan_create($1,$2,'series',$3,$4,NULL)", [traveler, id, ids[0], ids.slice(1)]);
  else {
    await admin.query("SELECT public.rab_plan_create_roles($1,$2,'team',$3,$4,NULL,$5)", [traveler, id, ids[0], ids.slice(1),
      JSON.stringify(Object.fromEntries(ids.map((x, i) => [x, { name: `Role ${i}`, essential: roles[x] !== false }])))]);
  }
  return id;
}
interface Decision { plan: string; token: string; keep: string[]; total: number; proofs: object; partial: boolean }
async function decision(plan: string, keep: Offer[], x: { partial?: boolean; validUntil?: Record<string, number>; total?: number } = {}): Promise<Decision> {
  const proofs = Object.fromEntries(await Promise.all(keep.map(async (o) => [o.id, await proof(o, x.validUntil?.[o.id])])));
  return { plan, token: (await view(plan)).token, keep: keep.map((o) => o.id), total: x.total ?? keep.reduce((n, o) => n + o.minor, 0), proofs, partial: x.partial ?? false };
}
const confirm = (c: Client, d: Decision) => d.partial
  ? one(c, "SELECT public.rab_plan_confirm_selection($1,$2,$3,$4,$5,$6,true) v", [traveler, d.plan, d.token, d.keep, d.total, JSON.stringify(d.proofs)])
  : one(c, "SELECT public.rab_plan_confirm($1,$2,$3,$4,$5,$6) v", [traveler, d.plan, d.token, d.keep, d.total, JSON.stringify(d.proofs)]);

/** Every row an answer, a plan decision, a claim or a charge could leave behind for these bookings. */
async function state(ids: string[]) {
  const all = (sql: string) => one(root, `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]') v FROM (${sql}) x`, [ids]);
  const plans = "(SELECT plan_id FROM public.rab_service_members WHERE booking_id=ANY($1))";
  return {
    bookings: await all("SELECT * FROM public.rent_buddy_bookings WHERE id=ANY($1) OR rab_supersedes=ANY($1) OR rab_rescue_of=ANY($1)"),
    receipts: await all("SELECT * FROM public.rab_action_receipts WHERE booking_id=ANY($1)"),
    events: await all("SELECT * FROM public.buddy_booking_events WHERE booking_id=ANY($1)"),
    notices: await all("SELECT * FROM public.rab_appointment_notices WHERE offer_id=ANY($1)"),
    plans: await all(`SELECT * FROM public.rab_service_plans WHERE id IN ${plans}`),
    members: await all(`SELECT * FROM public.rab_service_members WHERE plan_id IN ${plans}`),
    positions: await all(`SELECT * FROM public.rab_plan_positions WHERE plan_id IN ${plans}`),
    planReceipts: await all(`SELECT * FROM public.rab_plan_receipts WHERE plan_id IN ${plans}`),
    operations: await all("SELECT * FROM public.rab_owner_operations WHERE booking_id=ANY($1)"),
    claims: await all("SELECT * FROM public.rab_payer_reservations WHERE booking_id=ANY($1)"),
    segments: await all("SELECT * FROM public.rab_served_segments WHERE booking_id=ANY($1)"),
    projections: await all("SELECT * FROM public.rab_trip_projections WHERE request_id=ANY($1)"),
    payments: await all("SELECT * FROM public.rent_buddy_booking_payments WHERE booking_id=ANY($1)"),
    earnings: await all("SELECT * FROM public.rent_buddy_earnings_entries WHERE booking_id=ANY($1)"),
  };
}
const statusOf = (s: Awaited<ReturnType<typeof state>>, id: string) => s.bookings.find((b: any) => b.id === id)?.status;
const names = (s: Awaited<ReturnType<typeof state>>) => s.events.map((e: any) => e.event).sort();

interface Hold { sql: string; args?: unknown[]; on: string }
const buddyRow = (o: Offer): Hold => ({ sql: "SELECT 1 FROM public.rent_buddy_profiles WHERE id=$1 FOR UPDATE", args: [o.buddy.id], on: "a later Buddy's profile row" });
const table = (name: string): Hold => ({ sql: `LOCK TABLE public.${name} IN SHARE MODE`, on: `the write to ${name}` });

/** Start `write` while the holder has the lock, see it wait on the holder, release at `until`. */
async function blocked<T>(t: TestContext, hold: Hold, deadline: Date, until: Date, write: (c: Client) => Promise<T>, x: { passed?: Offer; during?: () => Promise<void> } = {}) {
  const writer = await connect("service_role");
  const pid = await one(writer, "SELECT pg_backend_pid() v"), holds = await one(holder, "SELECT pg_backend_pid() v");
  let seen: { t: Date; waits: string; decided: boolean } | undefined, releasedAt: Date, pending: Promise<PromiseSettledResult<T>>;
  await holder.query("BEGIN");
  try {
    await holder.query(hold.sql, hold.args);
    pending = Promise.allSettled([write(writer)]).then(([r]) => r!);
    for (let n = 0; n < 400 && !seen; n++) {
      // `decided`: the writer already owns the per-offer advisory lock rab_quote_action takes for an EARLIER offer, so
      // that offer's own checks and writes are behind it and only a later statement can be waiting.
      seen = (await root.query(`SELECT clock_timestamp() t,(SELECT string_agg(locktype||':'||mode||coalesce(':'||relation::regclass::text,''),', ') FROM pg_locks WHERE pid=$1 AND NOT granted) waits,
          EXISTS(SELECT FROM pg_locks l,(SELECT hashtextextended($3::text,4024) k) h WHERE l.pid=$1 AND l.granted AND l.locktype='advisory' AND l.objsubid=1
            AND l.classid::bigint=((h.k>>32)&4294967295) AND l.objid::bigint=(h.k&4294967295)) decided
        WHERE $2=ANY(pg_blocking_pids($1))`, [pid, holds, traveler + (x.passed?.digest ?? "")])).rows[0];
      if (!seen) { await sleep(5); if (n === 399) t.diagnostic(`no wait; writer ended: ${await Promise.race([pending.then(reason), sleep(50).then(() => "still running")])}`); }
    }
    assert.ok(seen, `the writer never waited on ${hold.on}`);
    if (x.passed) assert.ok(seen.decided, "the earlier offer was decided before the wait");
    if (x.during) await x.during();
    await holder.query("SELECT pg_sleep(greatest(0,extract(epoch FROM $1::timestamptz-clock_timestamp())))", [until]);
    releasedAt = await one(holder, "SELECT clock_timestamp() v");
  } finally { await holder.query("ROLLBACK"); }
  const result = await pending;
  await close(writer);
  t.diagnostic(JSON.stringify({ waitedFor: hold.on, lock: seen.waits, blockedAt: seen.t, deadline, releasedAt, outcome: reason(result) }));
  return { result, outcome: reason(result), blockedAt: seen.t, releasedAt, straddled: seen.t < deadline && releasedAt > deadline };
}

/** An outgoing Buddy mid-service and an incoming offer for the remainder, through the real meetup and plan owners. */
async function handoff(x: { expiresMs: number; agreed?: boolean }) {
  const start = Math.ceil((await clock()).getTime() / 1000) + 1;
  const outgoing = await offer({ start, hours: 2, accepted: true });
  await act(admin, outgoing, "confirm");
  const meet = (actor: string, code: string | null) => one(admin, "SELECT public.rab_meetup_terms($1,$2,1,0,3600,8000,$3) v", [actor, outgoing.id, code]);
  const { code } = await meet(traveler, null);
  await past(new Date(start * 1000));
  await meet(outgoing.buddy.user, code);
  const incoming = await offer({ start: start + 1200, hours: 0.5, expiresMs: x.expiresMs });
  const plan = randomUUID();
  await admin.query("SELECT public.rab_plan_create($1,$2,'handoff',$3,ARRAY[$4::uuid],2000)", [traveler, plan, outgoing.id, incoming.id]);
  if (x.agreed !== false) await admin.query("SELECT public.rab_plan_outgoing_agree($1,$2,$3)", [outgoing.buddy.user, plan, (await view(plan, outgoing.buddy.user)).token]);
  return { outgoing, incoming, plan, token: (await view(plan, incoming.buddy.user)).token as string };
}
const acceptRemainder = async (c: Client, h: { incoming: Offer; plan: string; token: string }, validUntil?: number) =>
  one(c, "SELECT public.rab_plan_accept($1,$2,$3,$4) v", [h.incoming.buddy.user, h.plan, h.token, JSON.stringify(await proof(h.incoming, validUntil))]);

/** A payer approval reserved with the coordinator. `untilMs` is the approval's own limit. */
async function reserve(o: Offer, untilMs: number) {
  const op = randomUUID(), until: Date = ms(await clock(), untilMs);
  const { review } = await one(admin, "SELECT public.rab_owner_review($1,$2) v", [coordinator, o.id]);
  const shared = ["effect-" + op, review, "hold-" + op, "approval-" + op, o.minor, "USD", until];
  await admin.query("SELECT public.rab_attest_payer_reservation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)", [treasury, o.id, op, coordinator, traveler, ...shared]);
  assert.equal(await one(admin, "SELECT public.rab_owner_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) v", [coordinator, op, o.id, ...shared]), "held");
  return { op, until };
}
const coordinate = async (c: Client, o: Offer, op: string, action: string, validUntil?: number) =>
  one(c, "SELECT public.rab_owner_action($1,$2,$3,$4,$5) v", [coordinator, o.id, op, action, action === "execute" ? JSON.stringify(await proof(o, validUntil)) : null]);

describe("RAB-05 plan, coordinator and rescue answers are decided at the last write", { skip: !HAVE_DB && "requires a disposable schema from scripts/local-db" }, () => {
  before(async () => {
    keepFlags("layover_buddy_specialist_enabled");
    const users = () => [...people, ...buddies.map((b) => b.user)].map((x) => `'${x}'`).join(",");
    const mine = `(SELECT id FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}')`, plans = `(SELECT id FROM public.rab_service_plans WHERE traveler='${traveler}')`;
    // Receipts and notices are append-only by design; only this disposable harness role may remove its own rows.
    atEnd("the accounts and their dates", () => `SET LOCAL session_replication_role=replica;
      DELETE FROM public.rab_plan_receipts WHERE plan_id IN ${plans};
      DELETE FROM public.rab_plan_positions WHERE plan_id IN ${plans};
      DELETE FROM public.rab_service_members WHERE plan_id IN ${plans};
      DELETE FROM public.rab_service_plans WHERE traveler='${traveler}';
      DELETE FROM public.rab_owner_operations WHERE payer='${traveler}';
      DELETE FROM public.rab_payer_reservations WHERE payer='${traveler}';
      DELETE FROM public.rab_rescue_responses WHERE offer IN ${mine};
      DELETE FROM public.rab_late_rescues WHERE offer_id IN ${mine};
      DELETE FROM public.rab_rescue_meetups WHERE offer_id IN ${mine};
      DELETE FROM public.rab_action_receipts WHERE booking_id IN ${mine};
      DELETE FROM public.rab_accepted_segment_terms WHERE booking_id IN ${mine};
      DELETE FROM public.rab_appointment_notices WHERE offer_id IN ${mine};
      DELETE FROM public.buddy_booking_events WHERE booking_id IN ${mine};
      DELETE FROM public.rab_trip_projections WHERE request_id IN ${mine};
      DELETE FROM public.layover_buddy_booking_links WHERE user_id='${traveler}';
      DELETE FROM public.layover_sessions WHERE user_id='${traveler}';
      DELETE FROM public.rent_buddy_bookings WHERE traveler_id='${traveler}';
      DELETE FROM public.rab_inventory_batches WHERE viewer_id='${traveler}';
      DELETE FROM public.rab_provider_evidence WHERE buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE city='${market}');
      DELETE FROM public.rent_buddy_profiles WHERE city='${market}';
      DELETE FROM public.rab_source_contracts WHERE market='${market}';
      DELETE FROM public.rab_rescue_policies WHERE market='${market}';
      DELETE FROM public.identity_verifications WHERE user_id IN (${users()});
      DELETE FROM public.rab_party_epochs WHERE user_id IN (${users()});
      DELETE FROM public.user_deletion_requests WHERE user_id IN (${users()});
      DELETE FROM public.profiles WHERE id IN (${users()});
      DELETE FROM auth.users WHERE id IN (${users()});`);
    exec(`${people.map(person).join("\n")}
      INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES
        ('coordinator','${traveler}','${coordinator}','${market}',ARRAY['${service}'],'fixture-only'),
        ('central_payer','${traveler}','${treasury}','${market}',ARRAY['${service}'],'fixture-only');
      INSERT INTO public.rab_rescue_policies(market,service,version,wait_seconds,effective_from,approval_reference,prestart_cash)
        VALUES('${market}','${service}',1,600,now()-interval '1 day','fixture-only',true);`, { single: true });
    root = await connect();
    admin = await connect("service_role");
    holder = await connect();
  });
  after(async () => {
    await Promise.all([...open].map(close));
  });

  it("P1 full confirmation: the first date closes while the second waits on its Buddy, and neither is confirmed", async (t) => {
    const [a, b] = ordered(2);
    const first = await offer({ id: a, accepted: true, expiresMs: 1200 }), second = await offer({ id: b, accepted: true });
    const plan = await planOf([first, second]), d = await decision(plan, [first, second]), was = await state([a!, b!]);
    const w = await blocked(t, buddyRow(second), first.expires, ms(first.expires, 60), (c) => confirm(c, d), { passed: first });
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state([a!, b!]), was, "no confirmation, plan decision, receipt, event, notice, trip or money effect");
    assert.equal(await settle(confirm(admin, d)), "plan_changed", "a retry meets the closed date, and changes nothing");
    assert.deepEqual(await state([a!, b!]), was);
    // The date still open can be confirmed on its own, with a fresh review.
    await confirm(admin, await decision(plan, [second]));
    const now = await state([a!, b!]);
    assert.deepEqual([statusOf(now, a!), statusOf(now, b!), now.planReceipts.length], ["cancelled_by_traveler", "scheduled", 1]);
  });

  it("P2 full confirmation: a wait on the plan receipt, the last write, passes the close", async (t) => {
    const first = await offer({ accepted: true, expiresMs: 1200 }), second = await offer({ accepted: true }), ids = [first.id, second.id];
    const d = await decision(await planOf([first, second]), [first, second]), was = await state(ids);
    const w = await blocked(t, table("rab_plan_receipts"), first.expires, ms(first.expires, 60), (c) => confirm(c, d));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(ids), was);
  });

  it("P3 partial confirmation: the first kept role closes while the next waits; the omitted role is not cancelled either", async (t) => {
    const ids = ordered(3), offers: Offer[] = [];
    for (const [i, id] of ids.entries()) offers.push(await offer({ id, accepted: true, expiresMs: i === 0 ? 1600 : 600_000 }));
    const [first, second, omitted] = offers as [Offer, Offer, Offer];
    const plan = await planOf(offers, {});
    for (const o of [first, second]) await admin.query("SELECT public.rab_accept_team_role($1,$2,$3,$4)", [o.buddy.user, plan, o.id, (await view(plan, o.buddy.user)).token]);
    const d = await decision(plan, [first, second], { partial: true }), was = await state(ids);
    const w = await blocked(t, buddyRow(second), first.expires, ms(first.expires, 60), (c) => confirm(c, d), { passed: first });
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(ids), was);
    assert.equal(statusOf(was, omitted.id), "requested");
  });

  it("P4 the first date's provider proof, or its service start, ending during a later wait refuses the whole selection", async (t) => {
    {
      const ids = ordered(2), first = await offer({ id: ids[0], accepted: true }), second = await offer({ id: ids[1], accepted: true });
      const until = Math.floor((await clock()).getTime() / 1000) + 2, deadline = new Date(until * 1000);
      const d = await decision(await planOf([first, second]), [first, second], { validUntil: { [first.id]: until } }), was = await state(ids);
      const w = await blocked(t, buddyRow(second), deadline, ms(deadline, 40), (c) => confirm(c, d), { passed: first });
      assert.ok(w.straddled);
      assert.equal(w.outcome, "inventory_refresh_required");
      assert.deepEqual(await state(ids), was);
    }
    const ids = ordered(2), start = Math.floor((await clock()).getTime() / 1000) + 2;
    const first = await offer({ id: ids[0], accepted: true, start }), second = await offer({ id: ids[1], accepted: true });
    const d = await decision(await planOf([first, second]), [first, second]), was = await state(ids);
    // The existing start rule is whole-second: refused once the clock reaches the second after the start.
    const deadline = new Date((start + 1) * 1000);
    const w = await blocked(t, buddyRow(second), deadline, ms(deadline, 40), (c) => confirm(c, d), { passed: first });
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(ids), was);
  });

  it("P5 a wait that ends in time confirms once; the same decision replays after the close, and release still works", async (t) => {
    const ids = ordered(2), first = await offer({ id: ids[0], accepted: true, expiresMs: 1500 }), second = await offer({ id: ids[1], accepted: true });
    const d = await decision(await planOf([first, second]), [first, second]);
    const w = await blocked(t, buddyRow(second), first.expires, ms(await clock(), 120), (c) => confirm(c, d), { passed: first });
    assert.ok(w.releasedAt < first.expires);
    assert.equal(w.outcome, "fulfilled");
    const stood = await state(ids);
    assert.deepEqual(ids.map((id) => statusOf(stood, id)), ["scheduled", "scheduled"]);
    assert.deepEqual(names(stood), ["appointment_accept", "appointment_accept", "appointment_confirm", "appointment_confirm"]);
    assert.equal(stood.planReceipts.length, 1);
    await past(first.expires);
    const saved = (w.result as PromiseFulfilledResult<unknown>).value;
    for (const proofs of [d.proofs, {}]) assert.deepEqual(await confirm(admin, { ...d, proofs }), saved);
    assert.deepEqual(await state(ids), stood, "the retries added nothing");
    await act(admin, first, "release", 1);
    const released = await state(ids);
    assert.deepEqual(ids.map((id) => statusOf(released, id)), ["cancelled_by_buddy", "scheduled"], "releasing one date leaves the other");
    assert.deepEqual(await confirm(admin, d), saved, "the original decision still reads the same");
  });

  it("P6 a date confirmed earlier has no second deadline, and keeps its receipt when a replacement is late", async (t) => {
    const ids = ordered(2), kept = await offer({ id: ids[0], accepted: true, expiresMs: 1200 }), stands = [await makeBuddy(), await makeBuddy()], lost = await offer({ id: ids[1], accepted: true, also: stands });
    const plan = await planOf([kept, lost]);
    await confirm(admin, await decision(plan, [kept, lost]));
    await act(admin, lost, "release", 1);
    await past(kept.expires);
    const replace = (prior: Offer, buddy: Buddy, expiresMs: number) => offer({ buddy, accepted: true, expiresMs, start: lost.start, digest: lost.digest,
      extra: { rab_supersedes: prior.id, rab_expected_quote: 1, rab_expected_generation: 2 } });
    const next = await replace(lost, stands[0]!, 1200);
    const all = [...ids, next.id], d = await decision(plan, [kept, next]), was = await state(all);
    assert.equal(was.planReceipts.length, 1);
    const w = await blocked(t, table("rab_plan_receipts"), next.expires, ms(next.expires, 60), (c) => confirm(c, d));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(all), was, "the confirmed date, its receipts and the first plan decision are untouched");
    // Another Buddy answers in time: the earlier date's old close is not read again.
    const last = await replace(next, stands[1]!, 600_000);
    await confirm(admin, await decision(plan, [kept, last]));
    const now = await state([...all, last.id]);
    assert.deepEqual([statusOf(now, kept.id), statusOf(now, next.id), statusOf(now, last.id), now.planReceipts.length], ["scheduled", "declined", "scheduled", 2]);
    assert.deepEqual(now.receipts.filter((r: any) => r.booking_id === kept.id), was.receipts.filter((r: any) => r.booking_id === kept.id));
  });

  it("P7 handoff acceptance: a wait on the ready notice, the last write, passes the close; the worker then closes it", async (t) => {
    // Product code cannot hold this row: rab_plan_outgoing_agree takes the plan row first, and the notice's own foreign key
    // would already have stopped the acceptance before its decision. The duplicate is a fixture written without that key.
    const h = await handoff({ expiresMs: 1500 }), ids = [h.outgoing.id, h.incoming.id], was = await state(ids);
    const hold = { on: "the ready notice", args: [h.incoming.id, `handoff/${h.plan}/ready`, traveler],
      sql: "WITH quiet AS MATERIALIZED (SELECT set_config('session_replication_role','replica',true) v) INSERT INTO public.rab_appointment_notices(offer_id,quote_version,generation,action,recipient) SELECT $1::uuid,1,0,$2::text,$3::uuid FROM quiet WHERE v='replica'" };
    const w = await blocked(t, hold, h.incoming.expires, ms(h.incoming.expires, 60), (c) => acceptRemainder(c, h));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(ids), was, "no acceptance, plan token, receipt, event or notice");
    assert.ok(await one(admin, "SELECT public.rab_expire_service_plans() v") >= 1);
    const now = await state(ids);
    assert.deepEqual([now.plans[0].state, statusOf(now, h.incoming.id), statusOf(now, h.outgoing.id)], ["void", "cancelled", "in_progress"]);
    assert.deepEqual(now.receipts, was.receipts);
  });

  it("P8 handoff: acceptance and confirmation in time stand, and replay after the close; a late confirmation leaves the acceptance", async (t) => {
    const h = await handoff({ expiresMs: 2500 }), ids = [h.outgoing.id, h.incoming.id];
    const accepted = await acceptRemainder(admin, h);
    const d = await decision(h.plan, [h.incoming], { total: 4000 }), was = await state(ids);
    const w = await blocked(t, table("rab_plan_receipts"), h.incoming.expires, ms(h.incoming.expires, 60), (c) => confirm(c, d));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "stale_appointment_quote");
    assert.deepEqual(await state(ids), was, "the earlier acceptance stands and the remainder is not reserved");
    assert.deepEqual(await acceptRemainder(admin, h), { receipt: accepted.receipt, replayed: true });
    assert.deepEqual(await state(ids), was);
  });

  it("P10 handoff: the same acceptance sent with a newer review after the close returns its first receipt", async () => {
    const h = await handoff({ expiresMs: 1200 }), accepted = await acceptRemainder(admin, h);
    await past(h.incoming.expires);
    const again = { ...h, token: (await view(h.plan, h.incoming.buddy.user)).token as string }, was = await state([h.incoming.id]);
    assert.notEqual(again.token, h.token);
    assert.deepEqual(await acceptRemainder(admin, again), { receipt: accepted.receipt, replayed: true });
    const now = await state([h.incoming.id]);
    assert.deepEqual({ ...now, plans: 0 }, { ...was, plans: 0 }, "no second receipt, event or notice");
  });

  it("P9 the close is half-open at the last write: one microsecond before stands; at it and after it are refused", async () => {
    // clock_timestamp() cannot be stopped, so this case alone swaps it for a settable clock in the INSTALLED bodies, in a
    // transaction that is rolled back. A trigger moves that clock as the owner's last write lands, after every inner check.
    const owners = `'rab_quote_action','rab_plan_confirm_selection','rab_plan_accept','rab_owner_action','rab_accept_team_role','rab_rescue_now'`;
    const at = async (deadline: string, args: unknown[], last: string, when: string, run: (c: Client) => Promise<unknown>, lead = "1 millisecond") => {
      const out: Record<string, string> = {};
      for (const finish of ["-1 microsecond", "0", "1 microsecond"]) {
        await holder.query("BEGIN");
        try {
          await holder.query(`CREATE FUNCTION public.rab05_clock() RETURNS timestamptz LANGUAGE sql VOLATILE AS 'SELECT current_setting(''rab05.clock'')::timestamptz';
            CREATE FUNCTION public.rab05_tick() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM set_config('rab05.clock',current_setting('rab05.finish'),true); RETURN NULL; END$$;
            CREATE TRIGGER rab05_tick AFTER ${last} FOR EACH ROW ${when} EXECUTE FUNCTION public.rab05_tick();
            DO $$ DECLARE f oid; BEGIN FOR f IN SELECT oid FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN (${owners}) LOOP
              EXECUTE replace(pg_get_functiondef(f),'clock_timestamp()','public.rab05_clock()'); END LOOP; END $$;`);
          await holder.query(`SELECT set_config('rab05.clock',(d-interval '${lead}')::text,true),set_config('rab05.finish',(d+$${args.length + 1}::interval)::text,true) FROM (${deadline}) x(d)`, [...args, finish]);
          out[finish] = await settle(run(holder));
        } finally { await holder.query("ROLLBACK"); }
      }
      return out;
    };
    const expiry = "SELECT expires_at FROM public.rent_buddy_bookings WHERE id=$1";
    const stale = { "-1 microsecond": "fulfilled", "0": "stale_appointment_quote", "1 microsecond": "stale_appointment_quote" };
    const proofEnds = { "-1 microsecond": "fulfilled", "0": "inventory_refresh_required", "1 microsecond": "inventory_refresh_required" };
    const soon = Math.floor((await clock()).getTime() / 1000) + 300, instant = "SELECT to_timestamp($1::bigint)";

    const one_ = await offer({ accepted: true, expiresMs: 60_000 }), two = await offer({ accepted: true }), plan = await planOf([one_, two]);
    const ids = [one_.id, two.id], planWas = await state(ids);
    const receipt = "INSERT ON public.rab_plan_receipts", d = await decision(plan, [one_, two]);
    assert.deepEqual(await at(expiry, [one_.id], receipt, "", (c) => confirm(c, d)), stale, "full confirmation, expiry");
    const x = await offer({ accepted: true, expiresMs: 3_600_000 }), y = await offer({ accepted: true, expiresMs: 3_600_000 });
    const p = await decision(await planOf([x, y]), [x, y], { validUntil: { [y.id]: soon } });
    assert.deepEqual(await at(instant, [soon], receipt, "", (c) => confirm(c, p)), proofEnds, "full confirmation, proof");
    const begins = await offer({ accepted: true, start: soon, expiresMs: 3_600_000 }), other = await offer({ accepted: true, expiresMs: 3_600_000 });
    const s = await decision(await planOf([begins, other]), [begins, other]);
    // rab_quote_action's whole-second start rule: the start's own second stands, the next second does not. The plan's own
    // review is read once, at the start of the decision, so the clock begins before the start.
    assert.deepEqual(await at(instant, [soon + 1], receipt, "", (c) => confirm(c, s), "1100 milliseconds"), stale, "full confirmation, service start");

    const h = await handoff({ expiresMs: 60_000 }), ready = "INSERT ON public.rab_appointment_notices", isReady = "WHEN (NEW.action LIKE 'handoff/%')";
    const remainder = { version: 1, validUntil: FAR * 2, provider: 1, party: await fence(h.incoming) };
    const accept = (x: object) => (c: Client) => c.query("SELECT public.rab_plan_accept($1,$2,$3,$4)", [h.incoming.buddy.user, h.plan, h.token, JSON.stringify(x)]);
    assert.deepEqual(await at(expiry, [h.incoming.id], ready, isReady, accept(remainder)), stale, "handoff acceptance, expiry");
    const nearly = Math.floor((await clock()).getTime() / 1000) + 30;
    assert.deepEqual(await at(instant, [nearly], ready, isReady, accept({ ...remainder, validUntil: nearly })), proofEnds, "handoff acceptance, proof");

    const done = "UPDATE ON public.rab_owner_operations", confirmed = "WHEN (NEW.state='confirmed')", limit = "SELECT valid_until FROM public.rab_owner_operations WHERE id=$1";
    const operation = async (expiresMs: number, untilMs: number) => {
      const o = await offer({ accepted: true, expiresMs }), { op } = await reserve(o, untilMs), party = await fence(o);
      return { o, op, execute: (validUntil: number) => (c: Client) => c.query("SELECT public.rab_owner_action($1,$2,$3,'execute',$4)",
        [coordinator, o.id, op, JSON.stringify({ version: 1, validUntil, provider: 1, party })]) };
    };
    const approval = await operation(3_600_000, 60_000), quote = await operation(60_000, 3_600_000), facts = await operation(3_600_000, 3_600_000);
    assert.deepEqual(await at(limit, [approval.op], done, confirmed, approval.execute(FAR * 2)),
      { "-1 microsecond": "fulfilled", "0": "fresh_payer_approval_required", "1 microsecond": "fresh_payer_approval_required" }, "coordinator, payer approval");
    assert.deepEqual(await at(expiry, [quote.o.id], done, confirmed, quote.execute(FAR * 2)), stale, "coordinator, expiry");
    assert.deepEqual(await at(instant, [soon], done, confirmed, facts.execute(soon)), proofEnds, "coordinator, proof");

    const m = await offer({ accepted: true, expiresMs: 60_000 }), n = await offer({ accepted: true }), team = await planOf([m, n], {});
    const token = (await view(team, m.buddy.user)).token;
    assert.deepEqual(await at(expiry, [m.id], "UPDATE ON public.rab_plan_positions", "", (c) => c.query("SELECT public.rab_accept_team_role($1,$2,$3,$4)", [m.buddy.user, team, m.id, token])),
      { "-1 microsecond": "fulfilled", "0": "plan_unavailable", "1 microsecond": "plan_unavailable" }, "team role");
    const now = await state(ids);
    assert.deepEqual({ ...now, bookings: 0 }, { ...planWas, bookings: 0 }, "every case was rolled back");
  });

  it("C1 coordinator: the payer's approval ending while the confirmation waits refuses it and the operation stays held", async (t) => {
    const o = await offer({ accepted: true }), r = await reserve(o, 1200), was = await state([o.id]);
    const w = await blocked(t, table("rent_buddy_bookings"), r.until, ms(r.until, 60), (c) => coordinate(c, o, r.op, "execute"));
    assert.ok(w.straddled && w.releasedAt < o.expires);
    assert.equal(w.outcome, "fresh_payer_approval_required");
    assert.deepEqual(await state([o.id]), was, "no confirmation, receipt, event or notice, and the hold is neither spent nor lost");
    assert.equal(await settle(coordinate(admin, o, r.op, "execute")), "fresh_payer_approval_required");
    assert.equal((await coordinate(admin, o, r.op, "fence")).state, "no_effect", "the held operation can still be released");
    const second = await reserve(o, 60_000);
    assert.equal((await coordinate(admin, o, second.op, "execute")).state, "confirmed", "a fresh approval completes the booking");
  });

  it("C2 coordinator: an operation confirmed in time replays after its approval and the offer close; release is unaffected", async (t) => {
    const o = await offer({ accepted: true, expiresMs: 1500 }), r = await reserve(o, 1400);
    const w = await blocked(t, table("rent_buddy_bookings"), r.until, ms(await clock(), 100), (c) => coordinate(c, o, r.op, "execute"));
    assert.ok(w.releasedAt < r.until);
    assert.equal(w.outcome, "fulfilled");
    const stood = await state([o.id]), first = (w.result as PromiseFulfilledResult<any>).value;
    assert.equal(first.state, "confirmed");
    await past(o.expires);
    for (const action of ["execute", "read"]) assert.deepEqual(await coordinate(admin, o, r.op, action), first);
    assert.deepEqual(await state([o.id]), stood);
    await act(admin, o, "release", 1);
    const after = await coordinate(admin, o, r.op, "read");
    assert.deepEqual([after.state, after.currentStatus, after.receipt], ["confirmed", "cancelled_by_buddy", first.receipt]);
  });

  it("T1 team role: an acceptance that waits past the offer's close is not recorded", async (t) => {
    const a = await offer({ accepted: true, expiresMs: 1200 }), b = await offer({ accepted: true }), ids = [a.id, b.id];
    const plan = await planOf([a, b], {}), token = (await view(plan, a.buddy.user)).token, was = await state(ids);
    const role = (c: Client, o: Offer, x: string) => c.query("SELECT public.rab_accept_team_role($1,$2,$3,$4)", [o.buddy.user, plan, o.id, x]);
    const w = await blocked(t, table("rab_plan_positions"), a.expires, ms(a.expires, 60), (c) => role(c, a, token));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "plan_unavailable");
    assert.deepEqual(await state(ids), was);
    await role(admin, b, (await view(plan, b.buddy.user)).token);
    assert.deepEqual((await state(ids)).positions.map((p: any) => [p.booking_id, p.accepted_quote]).sort(), ([[a.id, null], [b.id, 1]] as [string, number | null][]).sort());
  });

  it("R1 cash rescue: a Buddy's earlier yes is not used when checkout waits past it on the plan row", async (t) => {
    const now = Math.floor((await clock()).getTime() / 1000), cash = { payment_mode: "deposit_plus_cash" };
    const late = await offer({ start: now + 1200, hours: 2, accepted: true, extra: cash }), other = await offer({ accepted: true });
    const plan = await planOf([late, other]);
    await confirm(admin, await decision(plan, [late, other]));
    await admin.query("SELECT public.rab_report_delay($1,$2,1,0,to_timestamp($3))", [late.buddy.user, late.id, now + 3000]);
    const buddy = await makeBuddy(), start = now + 600, digest = randomBytes(32).toString("hex"), word = randomBytes(32).toString("hex");
    await admin.query("SELECT public.rab_ingest_inventory($1,$2,1,1,$3,$4,$5)", [traveler, digest, FAR * 2,
      JSON.stringify({ market, service, start, end: start + 3600, required: {}, preferred: {} }),
      JSON.stringify([{ id: buddy.id, time_zone: "UTC", eta_s: 60, eta_as_of: now }])]);
    const reviewBy = Math.floor((await clock()).getTime() / 1000) + 3, deadline = new Date(reviewBy * 1000);
    await admin.query("SELECT public.rab_publish_rescue_signals($1,$2,1,$3)", [traveler, late.id, JSON.stringify([{ buddyId: buddy.id, termsDigest: digest, proof: word,
      start, end: start + 3600, sourceVersion: 1, providerVersion: 1, reviewBy, totalMinor: 4000 }])]);
    await admin.query("SELECT public.rab_rescue_inbox($1,$2,$3,true)", [buddy.user, late.id, word]);
    const id = randomUUID(), was = await state([late.id, other.id]);
    // rab_accept_team_role, rab_plan_confirm_selection and rab_plan_discard all hold this row.
    const planRow = { sql: "SELECT 1 FROM public.rab_service_plans WHERE id=$1 FOR UPDATE", args: [plan], on: "the plan row" };
    const w = await blocked(t, planRow, deadline, ms(deadline, 60), (c) => c.query(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,
        booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,payment_mode,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,
        rab_terms_digest,rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_rescue_of,rab_rescue_revision)
      VALUES($1,$2,$3,$4,$5,to_timestamp($6)::date,to_timestamp($6)::time,1,1,40,0,40,'deposit_plus_cash','requested',4000,to_timestamp($6),'UTC','Station',$7,1,1,1,
        public.rab_read_party_fence($3,$2),$8,clock_timestamp()+interval '10 minutes',$9,1)`, [id, buddy.id, traveler, market, service, start, digest, FAR * 2, late.id]));
    assert.ok(w.straddled);
    assert.equal(w.outcome, "fulfilled", "the checkout itself is still open");
    const s = await state([late.id, other.id, id]), made = s.bookings.find((b: any) => b.id === id);
    assert.deepEqual([made.status, made.rab_accepted_version], ["requested", null], "the Buddy is asked again");
    assert.deepEqual([s.receipts, s.events, s.notices].map((x) => x.filter((r: any) => (r.booking_id ?? r.offer_id) === id)), [[], [], []]);
    assert.deepEqual(s.receipts, was.receipts, "the original assignment and the other date keep their receipts");
    assert.ok(s.members.some((m: any) => m.booking_id === id && m.plan_id === plan), "the replacement still joined its plan");
  });

  it("L1 unquoted Layover answer: the deferred booking guard waits on the layover link, inside the decision", async (t) => {
    const buddy = await makeBuddy(), id = randomUUID(), session = randomUUID();
    const make = async (expires: string) => {
      await root.query("DELETE FROM public.layover_buddy_booking_links WHERE booking_id=$1", [id]);
      await root.query("DELETE FROM public.rent_buddy_bookings WHERE id=$1", [id]);
      return one(root, `WITH s AS (INSERT INTO public.layover_sessions(id,user_id,arrival_time,departure_time) VALUES($1,$2,now(),now()+interval '2 days') ON CONFLICT(id) DO NOTHING),
        b AS (INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,expires_at)
          VALUES($3,$4,$2,$5,'layover',(now()+interval '1 day')::date,'12:00',1,1,40,0,40,'requested',clock_timestamp()+$6::interval) RETURNING expires_at)
        SELECT expires_at v FROM b`, [session, traveler, id, buddy.id, market, expires]);
    };
    await root.query("UPDATE public.feature_flags SET enabled=true WHERE flag='layover_buddy_specialist_enabled'");
    await root.query("BEGIN");
    const expires: Date = await make("1500 milliseconds");
    await root.query(`INSERT INTO public.layover_buddy_booking_links(booking_id,layover_session_id,user_id,certified_end_by,earliest_start_at,timezone,certification)
      VALUES($1,$2,$3,now()+interval '3 days',now()-interval '1 day','UTC','{}')`, [id, session, traveler]);
    await root.query("COMMIT");
    await root.query("UPDATE public.feature_flags SET enabled=false WHERE flag='layover_buddy_specialist_enabled'");
    const was = await state([id]);
    // revalidateLayoverBuddyBooking updates this row, and deleting the layover session or profile cascades to it.
    const link = { sql: "SELECT 1 FROM public.layover_buddy_booking_links WHERE booking_id=$1 FOR UPDATE", args: [id], on: "the layover link row" };
    const answer = (c: Client) => one(c, "SELECT public.rab_answer_open_request($1,$2,$3,$4,'accept') v", [buddy.user, id, buddy.id, traveler]);
    const w = await blocked(t, link, expires, ms(expires, 60), answer);
    assert.ok(w.straddled);
    assert.equal((w.result as PromiseFulfilledResult<any>).value.outcome, "request_expired");
    assert.deepEqual(await state([id]), was);
    await root.query("UPDATE public.rent_buddy_bookings SET expires_at=clock_timestamp()+interval '1 minute' WHERE id=$1", [id]);
    assert.equal((await answer(admin)).outcome, "ok");
    assert.equal(statusOf(await state([id]), id), "scheduled");
  });

  for (const side of ["traveller", "Buddy"] as const) it(`D1 a ${side} whose account is being deleted: no way of booking goes through, nothing is left behind, and nobody is told why`, async () => {
    const make = () => offer({ accepted: true });
    const single = await make(), coordinated = await make(), [a, b, c, d] = [await make(), await make(), await make(), await make()], h = await handoff({ expiresMs: 600_000 });
    const operation = (await reserve(coordinated, 600_000)).op, series = await planOf([a, b]), team = await planOf([c, d], {});
    await acceptRemainder(admin, h);
    for (const o of [c, d]) await admin.query("SELECT public.rab_accept_team_role($1,$2,$3,$4)", [o.buddy.user, team, o.id, (await view(team, o.buddy.user)).token]);
    const open = randomUUID(), asked = await makeBuddy();
    await root.query(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,expires_at)
      VALUES($1,$2,$3,$4,$5,(now()+interval '20 days')::date,'12:00',1,1,40,0,40,'requested',clock_timestamp()+interval '1 hour')`, [open, asked.id, traveler, market, service]);
    // One Buddy of a plan is enough, and the last one is the hardest: the dates before it were already written.
    const last = (x: Offer, y: Offer) => (x.id > y.id ? x : y), gone = side === "traveller" ? [traveler] : [single, coordinated, last(a, b), last(c, d), h.incoming].map((o) => o.buddy.user).concat(asked.user);
    const decisions = { series: await decision(series, [a, b]), team: await decision(team, [c, d]), handoff: await decision(h.plan, [h.incoming], { total: 4000 }) };
    const ways: Record<string, () => Promise<unknown>> = {
      "a new request": () => offer({ buddy: single.buddy }),
      "a request the Buddy accepts": () => one(admin, "SELECT public.rab_answer_open_request($1,$2,$3,$4,'accept') v", [asked.user, open, asked.id, traveler]),
      "an offer the traveller confirms": () => act(admin, single, "confirm"),
      "an offer the coordinator confirms": () => coordinate(admin, coordinated, operation, "execute"),
      "a plan over several dates": () => confirm(admin, decisions.series), "a plan for a team": () => confirm(admin, decisions.team), "a handoff": () => confirm(admin, decisions.handoff),
    };
    const ids = [single, coordinated, a, b, c, d, h.incoming, h.outgoing].map((o) => o.id).concat(open);
    for (const status of ["executing", "failed"]) {
      await root.query(`INSERT INTO public.user_deletion_requests(user_id,status,execution_token,execution_started_at,execution_lease_expires_at)
        SELECT x,$2,gen_random_uuid(),now(),'infinity' FROM unnest($1::uuid[]) x`, [gone, status]);
      const was = await state(ids);
      for (const [way, run] of Object.entries(ways)) assert.equal(await settle(run()), "booking_party_unavailable", `${way} while the request is ${status}`);
      assert.deepEqual(await state(ids), was, "no booking, plan decision, receipt, event, notice or claim");
      await root.query("DELETE FROM public.user_deletion_requests WHERE user_id=ANY($1)", [gone]);
    }
    // The same calls, unchanged, go through once nobody is being deleted: only that stood in the way.
    for (const [way, run] of Object.entries(ways)) assert.equal(await settle(run()), "fulfilled", way);
    const now = await state(ids);
    assert.deepEqual([single, coordinated, a, b, c, d, h.incoming].map((o) => statusOf(now, o.id)).concat(statusOf(now, open)), Array(8).fill("scheduled"));
  });
});
