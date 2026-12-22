/**
 * trailPairWorld — paired Buddy and Roam stops of one reviewed Trail, on top of bookingOwnerRoamWorld. Not a test file.
 *
 * Real: the Roam owner, the paired owner (trail_enqueue_mixed, trail_mixed_register, trail_mixed_claim,
 * trail_mixed_effect_permit, trail_mixed_native, trail_host_admission_current), their locks and triggers.
 * Written directly: the Buddy booking and its confirmed operation, as in trailMixedNative.db.test.ts, and the share a
 * payer reserved. Simulated: the Trips review. trail_reviewed_job reads a table of this throwaway copy, as in
 * docs/qualification/roam/exercise_mixed_dispatch.mjs. The worker is its database calls in their order, not its process.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { World } from "./bookingOwnerWorld.ts";
import type { RoamWorld, Stop } from "./bookingOwnerRoamWorld.ts";

type Json = Record<string, any>;
export type PairWorld = Awaited<ReturnType<typeof pairWorld>>;
export type Pair = Awaited<ReturnType<PairWorld["trail"]>>["pairs"][number];
const PRICE = 100;

export const pause = (w: World, paused = true) => w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('shared_moments_enabled',$1)
  ON CONFLICT(flag) DO UPDATE SET enabled=excluded.enabled`, [!paused]);

export async function pairWorld(w: World, r: RoamWorld) {
  await w.script(`
    CREATE TABLE public.test_trail_review(for_version uuid PRIMARY KEY, for_request uuid NOT NULL, for_trip uuid NOT NULL, for_actor uuid NOT NULL,
      reviewed jsonb NOT NULL, approved boolean NOT NULL DEFAULT true);
    REVOKE ALL ON public.test_trail_review FROM PUBLIC,anon,authenticated,service_role;
    CREATE OR REPLACE FUNCTION public.trail_reviewed_job(actor uuid,target uuid,request_id uuid,version_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $job$
      SELECT t.reviewed FROM public.test_trail_review t
      WHERE t.approved AND t.for_actor=$1 AND t.for_trip=$2 AND t.for_request=$3 AND t.for_version=$4
    $job$;`);

  /** Rows whose owners are outside this suite, without their triggers. */
  const seed = (sql: string) => w.script(`BEGIN; SET LOCAL session_replication_role=replica; ${sql}; COMMIT`);

  /** A second outing on the same trip, two hours after the first, with the same travelers and coordinator. */
  async function later(s: Stop) {
    const host = await r.person("host"), post = randomUUID(), outing = randomUUID(), item = randomUUID(), link = randomUUID();
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const terms = { meeting: "Gate", activity: "Walk", zone: "UTC", capacity: 4, cohosts: [], holdSeconds: 60, reconfirmSeconds: 60, waitlistEnabled: true,
      allowLate: false, startsAt: at(180), endsAt: at(240), requestUntil: at(25), decisionUntil: at(45), meetUntil: at(185) };
    await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [post, host, s.place]);
    assert.equal((await r.service.one<Json>("SELECT public.roam_publish_plan($1,$2,$3,$4,$5) v", [host, outing, post, s.place, JSON.stringify(terms)])).outcome, "published");
    await w.root.all(`INSERT INTO public.trip_plan_items(id,trip_id,creator_id,title,place_id,starts_at,ends_at,location_is_private)
      VALUES ($1,$2,$3,'Park again',$4,$5,$6,false)`, [item, s.trip, s.booker, s.place, at(155), at(260)]);
    assert.equal((await s.action(s.booker, "propose", { ...s.proposal(), stop: item, outing }, link)).id, link);
    return { outing, item, link };
  }

  /**
   * One approved Trail version with one or two paired stops, nothing dispatched. The Buddy half of each is confirmed.
   * The booker pays both shares.
   */
  async function trail(stops: 1 | 2 = 1) {
    const s = await r.stop({ enqueue: false });
    const places = [{ outing: s.outing, item: s.item, link: s.link }, ...(stops === 2 ? [await later(s)] : [])];
    const request = randomUUID(), version = randomUUID();
    // The Buddy service lasts whole tenths of an hour, so the meeting must last exactly one hour.
    await seed(`UPDATE public.roam_occurrences SET ends_at=starts_at+interval '1 hour' WHERE id IN (${places.map((p) => `'${p.outing}'`).join(",")})`);
    for (const p of places.slice(1)) for (const who of s.people) assert.equal((await s.action(who, "consent", { checkpoint: 1 }, p.link)).myConsent, true);
    const pairs = places.map((p) => ({ ...p, id: randomUUID(), rab: randomUUID(), booking: randomUUID(), version, request, s, principal: s.principal }));
    for (const p of pairs) await seed(`
      INSERT INTO public.rent_buddy_bookings(id,buddy_id,traveler_id,booking_date,duration_h,city,category,trip_id,rab_starts_at,
        rab_generation,rab_quote_version,group_size,status,payment_status,reviewed_total_minor,rab_quote_retired,rab_meeting_label)
        SELECT '${p.booking}',gen_random_uuid(),'${s.booker}',(o.starts_at AT TIME ZONE 'UTC')::date,1,'Lisbon','walk','${s.trip}',o.starts_at,
          1,1,2,'scheduled','not_required',${PRICE},false,o.meeting FROM public.roam_occurrences o WHERE o.id='${p.outing}';
      INSERT INTO public.rab_owner_operations(id,issuer,payer,booking_id,effect,review,quote,generation,buddy,amount_minor,reservation,approval,valid_until,state,receipt)
        SELECT '${p.rab}','${s.principal}','${s.booker}',b.id,'confirm-${p.rab}',repeat('a',64),1,1,b.buddy_id,${PRICE},'reservation-${p.rab}','approval-${p.rab}',
          b.rab_starts_at,'confirmed',jsonb_build_object('operation','${p.rab}') FROM public.rent_buddy_bookings b WHERE b.id='${p.booking}'`);
    await seed(`
      INSERT INTO public.trail_itinerary_requests(id,layout,context_id,plan,trip,viewer,attendees,payers,binding)
        VALUES ('${request}',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'${s.trip}','${s.booker}',ARRAY['${s.people.join("','")}']::uuid[],ARRAY['${s.booker}']::uuid[],'{}');
      INSERT INTO public.trail_itinerary_contributions(version,person,revision) VALUES ('${version}','${s.booker}',1),('${version}','${s.guest}',1);
      INSERT INTO public.trail_party_funding(trip,request,version,generation,payer,currency,planned,uncovered,valid_until)
        VALUES ('${s.trip}','${request}','${version}',1,'${s.booker}','USD',${PRICE * stops},0,extract(epoch FROM clock_timestamp())::bigint+1200)`);
    await w.root.all(`INSERT INTO public.test_trail_review(for_version,for_request,for_trip,for_actor,reviewed)
      SELECT $1::uuid,$2::uuid,$3::uuid,$4::uuid,jsonb_build_object('version',$1::uuid,'trip',$3::uuid,'request',$2::uuid,'generation',1,'attendees',$5::uuid[],
        'allocations',(SELECT jsonb_agg(jsonb_build_object($4::uuid,${PRICE})) FROM unnest($6::uuid[])),
        'binding',jsonb_build_object('currency','USD','until',floor(extract(epoch FROM min(o.starts_at)))::bigint,'deadline',floor(extract(epoch FROM max(o.ends_at)))::bigint,
          'stops',jsonb_agg(jsonb_build_object('stop',l.stop_id,'place',o.venue,'start',extract(epoch FROM o.starts_at),'duration',3600,'price',${PRICE},
            'until',floor(extract(epoch FROM o.starts_at))::bigint) ORDER BY o.starts_at)))
      FROM public.roam_trip_links l JOIN public.roam_occurrences o ON o.id=l.outing_id WHERE l.id=ANY($6::uuid[])`,
    [version, request, s.trip, s.booker, s.people, pairs.map((p) => p.link)]);
    return { s, version, request, pairs };
  }

  type TrailPair = Awaited<ReturnType<typeof trail>>["pairs"][number];
  const terms = async (p: TrailPair) => {
    const scope = await r.service.one<Json>("SELECT public.roam_coordinate($1,$2,'proposal','{}') v", [p.s.booker, p.link]);
    return scope.error ? { checkpoint: 1, scope: "0".repeat(64) } : { checkpoint: scope.checkpoint, scope: scope.scope };
  };
  const body = (p: TrailPair, id: string = p.id, over: Json = {}) => ({ id, trip: p.s.trip, request: p.request, version: p.version, generation: 1, stop: p.item,
    rab: p.rab, rabReview: "a".repeat(64), previous: null, ...over });
  /** The booker's dispatch of a paired stop: the one call POST /trips/roam/:id/dispatch makes with `mixed`. */
  const enqueue = async (p: TrailPair, id: string = p.id): Promise<Json> =>
    r.service.rpc("trail_enqueue_mixed", { actor: p.s.booker, link_key: p.link, terms: await terms(p), p: body(p, id) });
  /** Registration on its own, for an operation that is already queued. */
  const register = (p: TrailPair, id: string, operation: string, review: string, over: Json = {}, by: Pick<World["root"], "rpc"> = r.service): Promise<Json> =>
    by.rpc("trail_mixed_register", { actor: p.s.booker, target: p.s.trip, request_id: p.request, p: body(p, id, { roam: operation, roamReview: review, ...over }) });

  const row = async (p: TrailPair) => (await w.root.all<Json>(`SELECT to_jsonb(m)-'due' v FROM public.trail_mixed_recoveries m WHERE m.version=$1 AND m.stop=$2`, [p.version, p.item])).map((x) => x.v as Json);
  const digest = (p: TrailPair) => w.root.one<string | null>("SELECT encode(roam_dispatch_digest,'hex') FROM public.trail_mixed_recoveries WHERE version=$1 AND stop=$2", [p.version, p.item]);
  /** The operation the pair names now. */
  const operation = async (p: TrailPair) => (await w.root.all<{ operation: string; review: string }>(`SELECT j.operation,j.review FROM public.roam_core_jobs j
    JOIN public.trail_mixed_recoveries m ON m.roam=j.operation WHERE m.version=$1 AND m.stop=$2`, [p.version, p.item]))[0]!;

  /** The paired worker takes its next job, which has to be this one. */
  async function claim(p: TrailPair) {
    const key = randomUUID();
    const job = await r.service.rpc("trail_mixed_claim", { worker: p.principal, claim: key }) as Json;
    const [mine] = await row(p);
    assert.equal(job.id, mine!.id, JSON.stringify(job));
    assert.equal(job.native.assigned, true, "the Buddy half is confirmed");
    return { key, job };
  }
  const permit = (p: TrailPair, c: { key: string; job: Json }, effect = c.job.roam as string): Promise<boolean> =>
    r.service.rpc("trail_mixed_effect_permit", { worker: p.principal, key: c.job.id, claim: c.key, plan: c.job.plan, effect, rab_receipt: c.job.native.rabReceipt });
  const act = (p: TrailPair, op: string, args: Json): Promise<Json> => r.service.rpc("roam_coordinate", { actor: p.principal, link_key: p.link, op, args });
  /** Reserve the Roam operation as the worker does: permit, then the owner's call. */
  async function reserve(p: TrailPair) {
    const c = await claim(p), { operation: key, review } = await operation(p);
    assert.equal(await permit(p, c), true);
    assert.equal((await act(p, "reserve", { operation: key, review, claim: c.key })).state, "reserved");
    return { ...c, operation: key, review };
  }
  /** Reserve and send. The request then waits for the host. */
  async function submit(p: TrailPair) {
    const c = await reserve(p);
    assert.equal(await permit(p, c), true);
    assert.equal((await act(p, "execute", { operation: c.operation, review: c.review, claim: c.key })).state, "submitted");
    assert.equal(await party(p), "pending");
    return c;
  }
  const party = (p: TrailPair) => w.root.one<string | undefined>("SELECT state FROM public.roam_parties WHERE request_id=$1", [p.link]);
  const approve = async (p: TrailPair): Promise<Json> => r.service.rpc("roam_admission_command", { p_outing: p.outing,
    p_actor: await w.root.one("SELECT host_id FROM public.roam_occurrences WHERE id=$1", [p.outing]), p_key: randomUUID(),
    p_command: { action: "approve", checkpoint: 1, bookerId: p.s.booker, requestId: p.link, party: p.s.people.length } });
  const withdraw = (p: TrailPair): Promise<Json> => r.service.rpc("roam_admission_command", { p_outing: p.outing, p_actor: p.s.booker, p_key: randomUUID(),
    p_command: { action: "withdraw", requestId: p.link } });
  /** What a second dispatch of the same version writes on the shared row: exactly the columns trail_claim_funded_fare (4305) updates. */
  const cover = (p: TrailPair, uncovered: number) => w.root.all("UPDATE public.trail_party_funding SET uncovered=$2,closed_at=NULL WHERE version=$1", [p.version, uncovered]);

  return { seed, trail, enqueue, register, row, digest, operation, claim, permit, act, reserve, submit, party, approve, withdraw, cover };
}
