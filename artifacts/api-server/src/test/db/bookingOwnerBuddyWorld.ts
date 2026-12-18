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
import { randomBytes, randomUUID } from "node:crypto";

import type { Session, World } from "./bookingOwnerWorld.ts";

type Json = Record<string, any>;
export type BuddyWorld = Awaited<ReturnType<typeof buddyWorld>>;
export type Appointment = Awaited<ReturnType<BuddyWorld["appointment"]>>;

/** A stopping point after the last write of a confirmation, before its commit. Test database only. */
export const AFTER_CONFIRM_WRITES = "SELECT pg_advisory_xact_lock(4999,167)";

export async function buddyWorld(w: World) {
  const service = await w.session("service_role", true);
  await w.root.all("UPDATE public.feature_flags SET enabled=true WHERE flag='trip_kernel_enabled'");
  // The owner has no late lock of its own to stop at. This trigger exists only
  // in the throwaway copy: every confirmation passes it freely unless a test
  // holds the key, and then it waits with all of its writes made and none committed.
  await w.script(`
    CREATE FUNCTION public.test_after_confirm_writes() RETURNS trigger LANGUAGE plpgsql AS $seam$
    BEGIN PERFORM pg_advisory_xact_lock_shared(4999,167); RETURN NEW; END $seam$;
    CREATE TRIGGER test_after_confirm_writes AFTER INSERT ON public.buddy_booking_events
      FOR EACH ROW WHEN (NEW.event='appointment_confirm') EXECUTE FUNCTION public.test_after_confirm_writes();`);

  const start = Date.parse("2041-05-01T10:00:00Z") / 1000;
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
  /** Every owner call either answers or raises. Both are outcomes a caller sees. */
  async function call<T = any>(s: Session, sql: string, args: unknown[]): Promise<T | { raised: string }> {
    try { return await s.one<T>(sql, args); } catch (err) { return { raised: (err as Error).message }; }
  }

  async function appointment() {
    const traveler = await person("traveler"), coordinator = await person("coordinator"), treasury = await person("treasury");
    const providers = [await person("provider", true), await person("provider", true)];
    const buddies = [randomUUID(), randomUUID()];
    const trip = randomUUID(), booking = randomUUID(), digest = randomBytes(32).toString("hex");
    const created = await service.one<Json>("SELECT public.trip_kernel_execute($1) v", [JSON.stringify({ command_id: randomUUID(), actor_role: "user", idempotency_key: randomUUID(),
      correlation_id: randomUUID(), client_observed_at: new Date().toISOString(), trip_id: trip, actor_user_id: traveler, type: "CREATE_TRIP",
      payload: { title: "Appointment", destination_city: "fixture-market", destination_country: "Portugal", visibility: "private" } })]);
    assert.equal(created.ok, true, JSON.stringify(created));
    for (const [i, buddy] of buddies.entries()) {
      await w.root.all(`INSERT INTO public.rent_buddy_profiles(id,user_id,city,status,verified,admin_status,hourly_rate_usd,risk_hold)
        VALUES ($1,$2,'fixture-market','active',true,'active',40,false)`, [buddy, providers[i]]);
      await service.all("SELECT public.rab_publish_provider($1,1,1,$2,$3)", [buddy, start, JSON.stringify(facts)]);
    }
    await service.all("SELECT public.rab_ingest_inventory($1,$2,1,1,$3,$4,$5)", [traveler, digest, start,
      JSON.stringify({ market: "fixture-market", service: "fixture-service", start, end: start + 3600, required: {}, preferred: {} }),
      JSON.stringify(buddies.map((id) => ({ id, time_zone: "UTC" })))]);
    await w.root.all(`INSERT INTO public.rab_source_contracts(kind,subject,principal,market,services,authority_reference) VALUES
      ('coordinator',$1,$2,'fixture-market',ARRAY['fixture-service'],'fixture only'),
      ('central_payer',$1,$3,'fixture-market',ARRAY['fixture-service'],'fixture only')`, [traveler, coordinator, treasury]);

    /** An offer the buddy has accepted: the state a coordinator is asked to confirm. */
    async function offer(id: string, buddy: number, supersedes: { booking: string; quote: number; generation: number } | null = null) {
      await w.root.all(`INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,trip_id,city,category,booking_date,start_time,duration_h,group_size,total_usd,
          deposit_usd,cash_balance_usd,status,reviewed_total_minor,rab_starts_at,rab_zone,rab_meeting_label,rab_terms_digest,
          rab_quote_version,rab_source_version,rab_provider_version,rab_party_fence,rab_proof_expires,expires_at,rab_supersedes,rab_expected_quote,rab_expected_generation)
        VALUES ($1,$2,$3,$4,'fixture-market','fixture-service',to_timestamp($5)::date,'10:00',1,1,40,0,40,'requested',4000,to_timestamp($5),'UTC','Station',$6,
          1,1,1,public.rab_read_party_fence($3,$2),$5,to_timestamp($5),$7,$8,$9)`,
        [id, buddies[buddy], traveler, trip, start, digest, supersedes?.booking ?? null, supersedes?.quote ?? null, supersedes?.generation ?? null]);
      // A superseding offer is given its buddy's next quote version and its request's generation.
      const issued = (await w.root.all<Json>("SELECT rab_quote_version v, rab_generation g FROM public.rent_buddy_bookings WHERE id=$1", [id]))[0]!;
      const accepted = await quote(service, providers[buddy]!, "accept", issued.g, { booking: id, buddy, version: issued.v });
      assert.equal(accepted.replayed, false, JSON.stringify(accepted));
    }
    /** A party's own appointment action, with the positive proof the route computes. */
    function quote(s: Session, actor: string, action: string, generation: number, on: { booking?: string; buddy?: number; version?: number } = {}) {
      const id = on.booking ?? booking, buddy = buddies[on.buddy ?? 0]!;
      return call<Json>(s, "SELECT public.rab_quote_action($1,$2,$3,$9,$4,$5,$6,1,$7,1,public.rab_read_party_fence($8,$3)) v",
        [actor, id, buddy, generation, action, randomUUID(), start, traveler, on.version ?? 1]) as Promise<Json>;
    }
    await offer(booking, 0);

    const terms = { effect: `effect-${booking}`, reservation: `hold-${booking}`, approval: `approval-${booking}`, amount: 4000 };
    const until = (seconds = 3600) => new Date(Date.now() + seconds * 1000).toISOString();
    let validUntil = until();
    const review = async (s: Session = service, id = booking) => (await call<Json>(s, "SELECT public.rab_owner_review($1,$2) v", [coordinator, id])) as Json;
    const reviewed = (await review()).review as string;
    assert.match(reviewed, /^[0-9a-f]{64}$/);

    const proof = (s: Session) => s.one<Json>("SELECT jsonb_build_object('version',1,'validUntil',$1::bigint,'provider',1,'party',public.rab_read_party_fence($2,$3)) v", [start, traveler, buddies[0]]);
    const calls = {
      /** The central payer records the exclusive reservation the coordinator will name. */
      attest: (op: string, s: Session = service, over: Partial<typeof terms> & { review?: string; until?: string; actor?: string; booking?: string } = {}) =>
        call<string>(s, "SELECT public.rab_attest_payer_reservation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'USD',$11) v",
          [over.actor ?? treasury, over.booking ?? booking, op, coordinator, traveler, over.effect ?? terms.effect, over.review ?? reviewed,
            over.reservation ?? terms.reservation, over.approval ?? terms.approval, over.amount ?? terms.amount, over.until ?? validUntil]),
      reserve: (op: string, s: Session = service, over: Partial<typeof terms> & { review?: string; until?: string; booking?: string } = {}) =>
        call<string>(s, "SELECT public.rab_owner_reserve($1,$2,$3,$4,$5,$6,$7,$8,'USD',$9) v",
          [coordinator, op, over.booking ?? booking, over.effect ?? terms.effect, over.review ?? reviewed, over.reservation ?? terms.reservation,
            over.approval ?? terms.approval, over.amount ?? terms.amount, over.until ?? validUntil]),
      action: (op: string, action: "read" | "execute" | "fence", s: Session = service, withProof: Json | null = null, id = booking) =>
        call<Json>(s, "SELECT public.rab_owner_action($1,$2,$3,$4,$5) v", [coordinator, id, op, action, withProof === null ? null : JSON.stringify(withProof)]) as Promise<Json>,
      /** POST /rent-a-buddy/coordination/:id {action:"execute"}: review, read, and only a held operation is given a proof and executed. */
      async execute(op: string, s: Session = service) {
        const view = await review(s);
        if (view.raised) return view;
        const current = await calls.action(op, "read", s);
        if (current.raised || current.state !== "held") return current;
        return calls.action(op, "execute", s, await proof(s));
      },
      reconcile: (op: string, s: Session = service) => call<Json>(s, "SELECT public.rab_reconcile_owner_operation($1,$2,$3) v", [coordinator, booking, op]) as Promise<Json>,
      withdrawUnsubmitted: (op: string, s: Session = service) =>
        call<Json>(s, "SELECT public.rab_withdraw_unsubmitted($1,$2,$3,$4,$5) v", [treasury, booking, op, terms.approval, reviewed]) as Promise<Json>,
      /** The traveler's calendar is written by the projection sweep, never by the owner. */
      project: () => service.one<string>("SELECT public.rab_repair_trip_projection($1) v", [booking]),
    };

    /** Everything durable about this appointment: what a caller who lost a reply would find. */
    async function durable(id = booking) {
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
        (SELECT count(*)::int FROM public.trip_plan_items i WHERE i.trip_id=b.trip_id AND i.source_type='rent_buddy' AND i.removed_at IS NULL) calendar
        FROM public.rent_buddy_bookings b WHERE b.id=$1`, [id]))[0]!;
      return { ...row, operations: (row.operations ?? []) as Json[], confirmations: (row.confirmations ?? []) as Json[] } as {
        status: string; generation: number; payment: string | null; operations: Json[]; attestations: number; absences: number; releases: number;
        confirmations: Json[]; notices: number; events: number; charges: number; projections: number; calendar: number };
    }

    return { traveler, coordinator, treasury, providers, buddies, trip, booking, digest, terms, reviewed, start, review, quote, offer, durable, ...calls,
      shorten(seconds: number) { validUntil = until(seconds); return validUntil; } };
  }

  return { service, appointment, call, person };
}
