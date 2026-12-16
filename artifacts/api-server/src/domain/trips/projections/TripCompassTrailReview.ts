import { z } from 'zod';

const id = z.string().uuid();
const count = z.number().int().nonnegative().safe();
const review = z.object({
  request: id, version: id, quote: id, generation: count, revision: count, currency: z.string().regex(/^[A-Z]{3}$/),
  ready: count, deadline: count, until: count, origin: id, origin_stop:id, return_stop:id, attendees: z.array(id),
  stop_attendees: z.array(z.array(id)).nullable(), leg_passengers: z.array(z.array(id)).nullable(),
  private_walk_options:z.array(z.object({key:z.string(),from_name:z.string(),to_name:z.string(),seconds:count,until:count,fare:count.optional(),currency:z.string().optional(),mode:z.string().optional()})).optional(),
  my_facts: z.object({ready_at:count,deadline:count,endpoint_prep:count,private_walks:z.array(z.string()).optional(),private_origin_walk:z.string().nullable().optional()}).nullable(),
  my_amount: count, my_shares: z.array(count), attendance_approved: z.boolean(), payment_approved: z.boolean(),
  stops: z.array(z.object({stop:id, place:id, name:z.string(), start:count, duration:count, until:count, source_revision:count, end_name:z.string().optional(),
    booking_service:z.object({movement:z.object({end_place:id}).optional()}).optional()})),
  legs: z.array(z.object({from_stop:id,to_stop:id,mode:z.string(),provider:z.string(),depart_from:count,depart_until:count,
    walking:count,seconds:count,until:count,party:count})),
});

/** A read of a proposal cannot establish a native commitment or settled funding. */
export function projectPersonalTrailReview(data: unknown, actor: string) {
  const r = review.parse(data);
  if (r.my_shares.length !== r.stops.length+r.legs.length ||
    (r.stop_attendees && r.stop_attendees.length !== r.stops.length) ||
    (r.leg_passengers && r.leg_passengers.length !== r.legs.length)) throw new Error('Incomplete itinerary');
  const placeByStop = new Map(r.stops.map(s=>[s.stop,s.place]));
  placeByStop.set(r.origin_stop,r.origin);
  placeByStop.set(r.return_stop,r.origin);
  const departures = new Map(placeByStop);
  for (const stop of r.stops) {
    const movement = stop.booking_service?.movement;
    if (movement) departures.set(stop.stop, movement.end_place);
  }
  const stops = r.stops.flatMap((s,i) => {
    const attending = (r.stop_attendees?.[i] ?? r.attendees).includes(actor);
    const share = r.my_shares[i]!;
    return attending || share ? [{stop:s.stop,place:s.place,name:s.name,start:s.start,end:s.start+s.duration,
      ...(s.booking_service?.movement ? {end_place:s.booking_service.movement.end_place,end_name:s.end_name} : {}),
      source_revision:s.source_revision,until:s.until,attending,share}] : [];
  });
  const visits = [r.origin_stop,...r.stops.map(s=>s.stop),r.return_stop];
  const sequence = new Map(visits.map((stop,i)=>[stop,i]));
  const legs = r.legs.flatMap((leg,i) => {
    const riding = (r.leg_passengers?.[i] ?? r.attendees).includes(actor);
    const share = r.my_shares[r.stops.length+i]!;
    const from = departures.get(leg.from_stop), to = placeByStop.get(leg.to_stop);
    if (!from || !to) throw new Error('Unbound route endpoint');
    return riding || share ? [{...leg,from_place:from,to_place:to,riding,share}] : [];
  });
  // Quotes keep a stable allocation order. A personal itinerary displays travel order.
  legs.sort((a,b)=>sequence.get(a.from_stop)!-sequence.get(b.from_stop)! || sequence.get(a.to_stop)!-sequence.get(b.to_stop)!);
  const personalWalks = (r.private_walk_options ?? []).filter(w => r.my_facts?.private_walks?.includes(w.key));
  const startingWalk = r.my_facts?.private_origin_walk;
  // A previously chosen connection can disappear independently of the Trail
  // version. Signal only that person's missing choice, without disclosing its key.
  const unavailable = r.my_facts?.private_walks?.some(key=>!personalWalks.some(w=>w.key===key))
    || Boolean(startingWalk && !personalWalks.some(w=>w.key===startingWalk));
  return { private_start:startingWalk ? (personalWalks.find(w=>w.key===startingWalk)?.from_name ?? null) : undefined,
    ...(unavailable ? {private_connection_unavailable:true} : {}),
    ...(r.my_facts?.private_walks ? {private_walks:personalWalks.map(({key,...route})=>route)} : {}),
    scope:'private_trail_proposal',request:r.request,version:r.version,quote:r.quote,generation:r.generation,
    revision:r.revision,ready_at:Math.max(r.ready,r.my_facts?.ready_at ?? r.ready),
    return_by:Math.min(r.deadline,r.my_facts?.deadline ?? r.deadline),
    personal_window_reviewed:r.my_facts!==null,endpoint_prep:r.my_facts?.endpoint_prep ?? null,valid_until:Math.min(r.until,...personalWalks.map(w=>w.until),...r.stops.map(s=>s.until),...r.legs.map(l=>l.until)),
    currency:r.currency,proposed_total:r.my_amount,attendance_approved:r.attendance_approved,payment_approved:r.payment_approved,
    departure_ready:false,commitment:'unverified',funding:'unverified',stops,legs };
}
