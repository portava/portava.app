/**
 * bookingOwnerBuddyWorld — one accepted Buddy appointment whose traveler has a
 * coordinator and a central payer, and the calls those two principals make.
 * Used by bookingOwnerBuddy.db.test.ts. Not a test file.
 *
 * This is the STANDALONE Buddy coordinator owner: rab_owner_review, _reserve
 * and _action behind POST /rent-a-buddy/coordination/:bookingId. Nothing in
 * this repository drives it in the background; its caller is the coordinator
 * principal, who retries by naming the same operation. The paired Buddy and
 * Roam replacement has its own suites and is not repeated here.
 */
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { appointmentTerms, requestDigest } from "../../services/rentBuddy/AppointmentMatcher.ts";
import type { Session, World } from "./bookingOwnerWorld.ts";

type Json = Record<string, any>;
export type BuddyWorld = Awaited<ReturnType<typeof buddyWorld>>;
export type Appointment = Awaited<ReturnType<BuddyWorld["appointment"]>>;

/**
 * Two stopping points inside execute, in the test database only. The first is
 * reached once the appointment's confirmation is written (receipt, status,
 * notice, event) and before the operation row is marked; the second once the
 * operation row is marked confirmed, which is execute's last write.
 */
export const AFTER_CONFIRM_WRITES = "SELECT pg_advisory_xact_lock(4999,167)";
export const AFTER_OPERATION_CONFIRMED = "SELECT pg_advisory_xact_lock(4999,168)";
/** Reached once a buddy's answer to an unquoted request has scheduled it, before that answer commits. Test database only. */
export const AFTER_ANSWER_SCHEDULES = "SELECT pg_advisory_xact_lock(4999,170)";

export async function buddyWorld(w: World) {
  const service = await w.session("service_role", true);
  await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='trip_kernel_enabled'");
  // The owner has no late lock of its own to stop at. These triggers exist only
  // in the throwaway copy: every confirmation passes them freely unless a test
  // holds a key, and then it waits with its writes so far made and none committed.
  await w.script(`
    CREATE FUNCTION public.test_after_confirm_writes() RETURNS trigger LANGUAGE plpgsql AS $seam$
    BEGIN PERFORM pg_advisory_xact_lock_shared(4999,167); RETURN NEW; END $seam$;
    CREATE TRIGGER test_after_confirm_writes AFTER INSERT ON public.buddy_booking_events
      FOR EACH ROW WHEN (NEW.event='appointment_confirm') EXECUTE FUNCTION public.test_after_confirm_writes();
    CREATE FUNCTION public.test_after_operation_confirmed() RETURNS trigger LANGUAGE plpgsql AS $seam$
    BEGIN PERFORM pg_advisory_xact_lock_shared(4999,168); RETURN NEW; END $seam$;
    CREATE TRIGGER test_after_operation_confirmed AFTER UPDATE OF state ON public.rab_owner_operations
      FOR EACH ROW WHEN (NEW.state='confirmed') EXECUTE FUNCTION public.test_after_operation_confirmed();
    CREATE FUNCTION public.test_after_answer_schedules() RETURNS trigger LANGUAGE plpgsql AS $seam$
    BEGIN PERFORM pg_advisory_xact_lock_shared(4999,170); RETURN NEW; END $seam$;
    CREATE TRIGGER test_after_answer_schedules AFTER UPDATE OF status ON public.rent_buddy_bookings
      FOR EACH ROW WHEN (NEW.status='scheduled' AND NEW.rab_quote_version IS NULL) EXECUTE FUNCTION public.test_after_answer_schedules();`);

  const facts = { market: "fixture-market", services: ["fixture-service"], account_ok: true, market_open: true, verified: true, transport: { clearances: [], seats: {} } };

  async function person(label: string, verified = false) {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all("INSERT INTO public.profiles(id,handle,name) VALUES ($1,$2,'Local fixture') ON CONFLICT(id) DO NOTHING", [id, `${label}_${id.slice(0, 8)}`]);
    if (verified) {
      await w.root.all("UPDATE public.profiles SET verification_level='id_verified' WHERE id=$1", [id]);
      await w.root.all("INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES ($1,'stripe','live','verified',true)", [id]);
    }
    return id;
  }
  const QUOTE = "SELECT public.rab_quote_action($1,$2,$3,$9,$4,$5,$6,1,$7,1,public.rab_read_party_fence($8,$3)) v";
  /** Every owner call either answers or raises. Both are outcomes a caller sees. */
  async function call<T = any>(s: Session, sql: string, args: unknown[]): Promise<T | { raised: string }> {
    try { return await s.one<T>(sql, args); } catch (err) { return { raised: (err as Error).message }; }
  }

  /** `on`: somebody else's trip and its owner, and another day (the start is at 10:00 UTC). `inApp`: paid in full in the app, with the terms POST /rent-a-buddy/bookings writes. */
  async function appointment(on: { traveler?: string; trip?: string; start?: number; inApp?: boolean } = {}) {
    const start = on.start ?? Date.UTC(new Date().getUTCFullYear() + 2, 4, 1, 10) / 1000;
    const traveler = on.traveler ?? await person("traveler"), coordinator = await person("coordinator"), treasury = await person("treasury");
    const providers = [await person("provider", true), await person("provider", true)];
    const buddies = [randomUUID(), randomUUID()];
    // Inventory the production reader accepts: its digest is the digest of its own terms, and each candidate
    // carries every fact the matcher asks for. The route's proof and the fixture's proof then name the same evidence.
    const sought = appointmentTerms.parse({ market: "fixture-market", service: "fixture-service", place_id: "fixture-place", start, end: start + 3600,
      party: 1, radius_m: 5000, currency: "USD", required: {}, preferred: {} });
    const trip = on.trip ?? randomUUID(), booking = randomUUID(), digest = requestDigest(sought);
    const created = on.trip ? { ok: true } : await service.one<Json>("SELECT public.trip_kernel_execute($1) v", [JSON.stringify({ command_id: randomUUID(), actor_role: "user", idempotency_key: randomUUID(),
      correlation_id: randomUUID(), client_observed_at: new Date().toISOString(), trip_id: trip, actor_user_id: traveler, type: "CREATE_TRIP",
      payload: { title: "Appointment", destination_city: "fixture-market", destination_country: "Portugal", visibility: "private" } })]);
    assert.equal(created.ok, true, JSON.stringify(created));
    for (const [i, buddy] of buddies.entries()) {
      await w.root.all(`INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
        VALUES ($1,$2,'fixture-market','active',true,'active',40,false)`, [buddy, providers[i]]);
      await service.all("SELECT public.rab_publish_provider($1,1,1,$2,$3)", [buddy, start, JSON.stringify(facts)]);
      await w.root.all("INSERT INTO public.payment_parties(kind,profile_id) VALUES ('user',$1)", [providers[i]]);
    }
    await service.all("SELECT public.rab_ingest_inventory($1,$2,1,1,$3,$4,$5)", [traveler, digest, start, JSON.stringify(sought),
      JSON.stringify(buddies.map((id) => ({ id, time_zone: "UTC", place_label: "Station", market: "fixture-market", services: ["fixture-service"], place_id: "fixture-place",
        market_open: true, account_ok: true, pair_ok: true, verified: true, covers_place: true, capacity: 1, distance_m: 100,
        availability_layers: [[[start - 3600, start + 7200]]], busy: [], quote_minor: 4000, currency: "USD" })))]);
    await w.root.all(`INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES
      ('coordinator',$1,$2,'fixture-market',ARRAY['fixture-service'],'fixture only'),
      ('central_payer',$1,$3,'fixture-market',ARRAY['fixture-service'],'fixture only')`, [traveler, coordinator, treasury]);

    /** An offer the buddy has accepted: the state a coordinator is asked to confirm. */
    async function offer(id: string, buddy: number, supersedes: { booking: string; quote: number; generation: number } | null = null) {
      await w.root.all(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,
          deposit_usd,cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,
          rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_supersedes,rab_expected_quote,rab_expected_generation${on.inApp ? ",country_code,payment_mode,rab_settlement_terms" : ""})
        VALUES ($1,$2,$3,$4,'fixture-market','fixture-service',to_timestamp($5)::date,'10:00',1,1,40,0,40,'requested',4000,to_timestamp($5),'UTC','Station',$6,
          1,1,1,public.rab_read_party_fence($3,$2),$5,to_timestamp($5),$7,$8,$9${on.inApp ? ",'US','full_in_app',jsonb_build_object('currency','USD','buddyId',$2::uuid,'serviceMinor',4000,'tipMinor',0,'milestones','[]'::jsonb)" : ""})`,
        [id, buddies[buddy], traveler, trip, start, digest, supersedes?.booking ?? null, supersedes?.quote ?? null, supersedes?.generation ?? null]);
      // A superseding offer is given its buddy's next quote version and its request's generation.
      const issued = (await w.root.all<Json>("SELECT rab_quote_version v, rab_generation g FROM public.rent_buddy_bookings WHERE id=$1", [id]))[0]!;
      const accepted = await quote(service, providers[buddy]!, "accept", issued.g, { booking: id, buddy, version: issued.v });
      assert.equal(accepted.replayed, false, JSON.stringify(accepted));
    }
    /** A party's own appointment action, with the positive proof the route computes. */
    function quote(s: Session, actor: string, action: string, generation: number, on: { booking?: string; buddy?: number; version?: number; key?: string } = {}) {
      const id = on.booking ?? booking, buddy = buddies[on.buddy ?? 0]!;
      return call<Json>(s, QUOTE,
        [actor, id, buddy, generation, action, on.key ?? randomUUID(), start, traveler, on.version ?? 1]) as Promise<Json>;
    }
    await offer(booking, 0);

    const terms = { effect: `effect-${booking}`, reservation: `hold-${booking}`, approval: `approval-${booking}`, amount: 4000 };
    const until = (seconds = 3600) => new Date(Date.now() + seconds * 1000).toISOString();
    let validUntil = until();
    const review = async (s: Session = service, id: string = booking) => (await call<Json>(s, "SELECT public.rab_owner_review($1,$2) v", [coordinator, id])) as Json;
    const reviewed = (await review()).review as string;
    assert.match(reviewed, /^[0-9a-f]{64}$/);

    const proof = (s: Session, buddy = 0) => s.one<Json>("SELECT jsonb_build_object('version',1,'validUntil',$1::bigint,'provider',1,'party',public.rab_read_party_fence($2,$3)) v", [start, traveler, buddies[buddy]]);
    type Terms = Partial<typeof terms> & { review?: string; until?: string; actor?: string; booking?: string };
    /** Each owner call as a statement and its arguments, so that a test can also run it on a session it then ends. */
    const statement = {
      attest: (op: string, over: Terms = {}) => ["SELECT public.rab_attest_payer_reservation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'USD',$11)",
        [over.actor ?? treasury, over.booking ?? booking, op, coordinator, traveler, over.effect ?? terms.effect, over.review ?? reviewed,
          over.reservation ?? terms.reservation, over.approval ?? terms.approval, over.amount ?? terms.amount, over.until ?? validUntil]] as [string, unknown[]],
      reserve: (op: string, over: Terms = {}) => ["SELECT public.rab_owner_reserve($1,$2,$3,$4,$5,$6,$7,$8,'USD',$9)",
        [coordinator, op, over.booking ?? booking, over.effect ?? terms.effect, over.review ?? reviewed, over.reservation ?? terms.reservation,
          over.approval ?? terms.approval, over.amount ?? terms.amount, over.until ?? validUntil]] as [string, unknown[]],
      action: (op: string, action: "read" | "execute" | "fence", withProof: Json | null = null, id: string = booking) =>
        ["SELECT public.rab_owner_action($1,$2,$3,$4,$5)", [coordinator, id, op, action, withProof === null ? null : JSON.stringify(withProof)]] as [string, unknown[]],
      /** The traveler's own confirmation of the first offer, for a caller without a coordinator. */
      confirm: (key: string) => [QUOTE, [traveler, booking, buddies[0], 0, "confirm", key, start, traveler, 1]] as [string, unknown[]],
      project: () => ["SELECT public.rab_repair_trip_projection($1)", [booking]] as [string, unknown[]],
      /** A captured charge for this appointment, as Payments writes one (rabAppointmentBridge.db.test.ts uses the same row). */
      charge: (key: string, tip = 0, attempt = 1, id: string = booking) => [`INSERT INTO public.rent_buddy_booking_payments(id,booking_id,attempt_no,provider,idempotency_key,recipient_ref,
          recipient_party_id,charge_model,state,currency,amount_minor,service_minor,payer_fee_minor,tip_minor,tax_minor,
          commission_minor,platform_payer_fee_minor,platform_tax_minor,commission_bps,commission_rule_version,tax_provider,buyer_market,seller_market,amount_captured_minor)
        SELECT gen_random_uuid(),$1,$2,'stripe',$3,'fixture',p.id,'direct','succeeded','USD',$4,$5,0,$6,0,$7,0,0,1000,'fixture','none','PT','PT',$5
          FROM public.payment_parties p WHERE p.profile_id=$8 RETURNING 'charged'`,
        [id, attempt, key, terms.amount + tip, terms.amount, tip, terms.amount / 10, providers[0]]] as [string, unknown[]],
    };
    const calls = {
      /** The central payer records the exclusive reservation the coordinator will name. */
      attest: (op: string, s: Session = service, over: Terms = {}) => call<string>(s, ...statement.attest(op, over)),
      reserve: (op: string, s: Session = service, over: Terms = {}) => call<string>(s, ...statement.reserve(op, over)),
      action: (op: string, action: "read" | "execute" | "fence", s: Session = service, withProof: Json | null = null, id: string = booking) =>
        call<Json>(s, ...statement.action(op, action, withProof, id)) as Promise<Json>,
      /** POST /rent-a-buddy/coordination/:id {action:"execute"}: review, read, and only a held operation is given a proof and executed. */
      async execute(op: string, s: Session = service, on: { booking?: string; buddy?: number } = {}) {
        const view = await review(s, on.booking);
        if (view.raised) return view;
        const current = await calls.action(op, "read", s, null, on.booking);
        if (current.raised || current.state !== "held") return current;
        return calls.action(op, "execute", s, await proof(s, on.buddy), on.booking);
      },
      reconcile: (op: string, s: Session = service, id: string = booking) => call<Json>(s, "SELECT public.rab_reconcile_owner_operation($1,$2,$3) v", [coordinator, id, op]) as Promise<Json>,
      withdrawUnsubmitted: (op: string, s: Session = service) =>
        call<Json>(s, "SELECT public.rab_withdraw_unsubmitted($1,$2,$3,$4,$5) v", [treasury, booking, op, terms.approval, reviewed]) as Promise<Json>,
      /** The traveler's calendar is written by the projection sweep, never by the owner. */
      project: (s: Session = service) => s.one<string>(...statement.project()),
      /** Payments records a captured charge. "charged", or the refusal it met. */
      charge: (key: string, s: Session = service, tip = 0, attempt = 1) => call<string>(s, ...statement.charge(key, tip, attempt)),
      /** POST /rent-a-buddy/bookings/:id/cancel by the traveler: the same conditional update. True when it applied. */
      cancel: (s: Session = service) => call<number>(s, `WITH x AS (UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now(),updated_at=now()
        WHERE id=$1 AND status::text IN ('pending','requested','confirmed','scheduled') RETURNING id) SELECT count(*)::int FROM x`, [booking]),
    };

    /**
     * What the route checks before it asks the owner, and the owner does not check itself: the product and the
     * market are open, both people are verified adults, each buddy can be paid, and the appointment lies in a
     * free window of the trip. Set in the throwaway copy; `close` puts the two switches back.
     */
    async function open() {
      await w.root.all("INSERT INTO public.feature_flags(flag,enabled) VALUES ('rent_buddy_enabled',true),('trip_operational_projections_enabled',true) ON CONFLICT(flag) DO UPDATE SET enabled=true");
      await w.root.all("INSERT INTO public.rent_buddy_city_rollouts(city,status) SELECT 'fixture-market','public_mvp' WHERE NOT EXISTS (SELECT FROM public.rent_buddy_city_rollouts WHERE city='fixture-market')");
      await w.root.all("UPDATE public.profiles SET verification_level='id_verified' WHERE id=$1", [traveler]);
      await w.root.all("INSERT INTO public.identity_verifications(user_id,provider,provider_mode,status,is_over_18) VALUES ($1,'stripe','live','verified',true)", [traveler]);
      for (const p of providers) await w.root.all(`INSERT INTO public.rent_buddy_payment_recipients(party_id,provider,recipient_ref,country,settlement_currency,onboarding,charges_enabled)
        SELECT id,'fake','fixture-'||id,'PT','USD','verified',true FROM public.payment_parties WHERE profile_id=$1`, [p]);
      await w.root.all("UPDATE public.trips SET start_date=to_timestamp($2)::date-1, end_date=to_timestamp($2)::date+1 WHERE id=$1", [trip, start]);
      await w.root.all("INSERT INTO public.trip_commitments(trip_id,type,starts_at) VALUES ($1,'event',to_timestamp($2)+interval '10 hours')", [trip, start]);
    }
    const close = () => w.root.all("UPDATE public.feature_flags SET enabled=false WHERE flag IN ('rent_buddy_enabled','trip_operational_projections_enabled')");

    /** A request the traveler sent to the second buddy with no quote: the buddy's own answer schedules it (rab_answer_open_request). */
    async function unquoted() {
      const id = randomUUID();
      await w.root.all(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,deposit_usd,cash_balance_usd,status,expires_at)
        VALUES ($1,$2,$3,'fixture-market','fixture-service',(now()+interval '2 days')::date,'12:00',1,1,40,0,40,'requested',clock_timestamp()+interval '1 hour')`, [id, buddies[1], traveler]);
      return { id,
        answer: (s: Session = service) => call<Json>(s, "SELECT public.rab_answer_open_request($1,$2,$3,$4,'accept') v", [providers[1], id, buddies[1], traveler]) as Promise<Json>,
        /** The traveler's cancel route: the same conditional update. The number of rows it changed. */
        cancel: (s: Session = service) => call<number>(s, `WITH x AS (UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',cancelled_at=now(),updated_at=now()
          WHERE id=$1 AND status::text IN ('pending','requested','confirmed','scheduled') RETURNING id) SELECT count(*)::int FROM x`, [id]),
        status: () => w.root.one<string>("SELECT status::text FROM public.rent_buddy_bookings WHERE id=$1", [id]),
        row: async () => (await w.root.all<Json>("SELECT status::text status, confirmed_at IS NOT NULL confirmed, cancelled_at IS NOT NULL cancelled FROM public.rent_buddy_bookings WHERE id=$1", [id]))[0]! };
    }

    /** Everything durable about this appointment: what a caller who lost a reply would find. */
    async function durable(id: string = booking) {
      const row = (await w.root.all<Json>(`SELECT b.status::text status, b.rab_generation generation, b.payment_status::text payment,
        (SELECT jsonb_agg(jsonb_build_object('id',o.id,'state',o.state,'receipt',o.receipt) ORDER BY o.id) FROM public.rab_owner_operations o WHERE o.booking_id=b.id) operations,
        (SELECT count(*)::int FROM public.rab_payer_reservations r WHERE r.booking_id=b.id) attestations,
        (SELECT count(*)::int FROM public.rab_owner_absences a WHERE a.booking_id=b.id) absences,
        (SELECT count(*)::int FROM public.rab_unsubmitted_releases u WHERE u.booking_id=b.id) releases,
        (SELECT jsonb_agg(DISTINCT a.receipt) FROM public.rab_action_receipts a WHERE a.booking_id=b.id AND a.action='confirm') confirmations,
        (SELECT count(*)::int FROM public.rab_appointment_notices n WHERE n.offer_id=b.id AND n.action='confirm') notices,
        (SELECT count(*)::int FROM public.buddy_booking_events e WHERE e.booking_id=b.id AND e.event='appointment_confirm') events,
        (SELECT count(*)::int FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id) charges,
        (SELECT count(*)::int FROM public.rab_trip_projections p WHERE p.offer_id=b.id) projections,
        (SELECT jsonb_agg(jsonb_build_object('title',i.title,'status',i.status::text) ORDER BY i.id) FROM public.trip_plan_items i WHERE i.trip_id=b.trip_id AND i.source_type='rent_buddy' AND i.removed_at IS NULL) entries,
        (SELECT count(*)::int FROM public.trip_plan_items i WHERE i.trip_id=b.trip_id AND i.source_type='rent_buddy' AND i.removed_at IS NULL) calendar
        FROM public.rent_buddy_bookings b WHERE b.id=$1`, [id]))[0]!;
      return { ...row, operations: (row.operations ?? []) as Json[], confirmations: (row.confirmations ?? []) as Json[], entries: (row.entries ?? []) as Json[] } as {
        status: string; generation: number; payment: string | null; operations: Json[]; attestations: number; absences: number; releases: number;
        confirmations: Json[]; notices: number; events: number; charges: number; projections: number; entries: Json[]; calendar: number };
    }

    return { traveler, coordinator, treasury, providers, buddies, trip, booking, digest, terms, reviewed, start, review, quote, offer, unquoted, open, close, durable, proof, statement, ...calls,
      validUntil: () => validUntil,
      shorten(seconds: number) { validUntil = until(seconds); return validUntil; } };
  }

  /**
   * The production API in a process of its own (bookingOwnerBuddyApiProcess.ts): the mounted
   * Rent-a-Buddy router and the request sweeper, on this world's database. Started on first use.
   */
  let started: ReturnType<typeof startApi> | undefined;
  function startApi() {
    const child: ChildProcess = fork(fileURLToPath(new URL("./bookingOwnerBuddyApiProcess.ts", import.meta.url)), [], { execArgv: ["--import", "tsx/esm"],
      stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, BOOKING_OWNER_DB: w.url, RAB_REQUEST_SWEEP_STARTUP_DELAY_MS: "1", LOG_LEVEL: "silent" } });
    const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
    let asked = 0, stderr = "", ended: Error | undefined, isReady = false;
    child.stderr!.on("data", (d) => { stderr = (stderr + String(d)).slice(-8000); });
    let open!: () => void, refuse!: (e: Error) => void;
    const ready = new Promise<void>((done, fail) => { open = done; refuse = fail; });
    ready.catch(() => {});
    // Listening from the start, so `stop` never waits for an exit that has already happened. "close" comes after
    // the last of stderr, which is where a failed start says why. Whoever is still waiting for an answer hears it too.
    const gone = new Promise<void>((done) => {
      const end = (how: string) => {
        ended ??= new Error(`the API process ended ${isReady ? "while it was in use" : "before it was ready"}: ${how}\n${stderr.trim() || "(nothing on stderr)"}`);
        refuse(ended);
        for (const p of waiting.values()) p.fail(ended);
        waiting.clear();
        done();
      };
      child.once("error", (e) => end(String(e)));
      child.once("close", (code, signal) => end(`${code} ${signal}`));
    });
    child.on("message", (m: { ready?: true; answer: number; value?: unknown; error?: string }) => {
      if (m.ready) { isReady = true; return open(); }
      const p = waiting.get(m.answer); waiting.delete(m.answer);
      if (m.error) p?.fail(new Error(m.error)); else p?.done(m.value);
    });
    return { ready,
      ask: <T = any>(command: string, ...args: unknown[]) => new Promise<T>((done, fail) => {
        if (ended) return fail(ended);
        waiting.set(++asked, { done, fail });
        // A send that fails means the process is going. `gone` rejects this with the reason.
        child.send({ ask: asked, command, args }, () => {});
      }),
      async stop() { child.kill("SIGKILL"); await gone; } };
  }
  async function api() {
    const { ready, ask } = started ??= startApi();
    await ready;
    const base = await ask<string>("serve");
    return {
      /** One request to the mounted router as this person. The status and body the caller receives. */
      async post(person: string, path: string, body: Json) {
        await ask("signIn", person);
        const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${person}` }, body: JSON.stringify(body) });
        return { status: res.status, body: (await res.json().catch(() => null)) as Json | null };
      },
      /** One pass of the production sweeper. */
      tick: () => ask<{ ran: boolean; status: Json; timedOut?: boolean }>("tick"),
      report: () => ask<{ outside: string[]; unmodelled: string[]; failed: string[] }>("report"),
    };
  }
  async function stopApi() {
    const running = started;
    started = undefined;
    await running?.stop();
  }

  return { service, appointment, call, person, api, stopApi };
}
