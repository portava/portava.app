/**
 * bookingOwnerReleaseWorld — travelers refused at a full outing who filed an
 * early backup ticket for another outing at the same venue, and the host who
 * releases those tickets. Used by bookingOwnerRelease.db.test.ts. Not a test file.
 *
 * This is the Roam assisted-offer release: roam_recovery_action('release')
 * behind POST /roam/assistance. The host's one call seats every accepted
 * ticket as an approved party, on a consent and a ticket each traveler stored
 * earlier. Nothing in this repository drives it in the background.
 *
 * What is simulated: the passage of time to the release window (the grant's
 * opening, closing and release times are moved into the past, as
 * docs/qualification/roam/exercise_assistance.mjs does).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Session, World } from "./bookingOwnerWorld.ts";

type Json = Record<string, any>;
export type ReleaseWorld = Awaited<ReturnType<typeof releaseWorld>>;
export type Backup = Awaited<ReturnType<ReleaseWorld["backup"]>>;

export async function releaseWorld(w: World) {
  const service = await w.session("service_role", true);
  await w.root.all(`INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_activity_enabled',true),('roam_public_live_plans_enabled',true),
    ('shared_moments_enabled',true),('external_places_enabled',true),('live_places_enabled',true),('place_days_enabled',true),('roam_assisted_offers_enabled',true)
    ON CONFLICT(flag) DO UPDATE SET enabled=true`);

  async function person(label: string) {
    const id = randomUUID();
    await w.root.all("INSERT INTO auth.users(id,email) VALUES ($1,$2)", [id, `${id}@example.invalid`]);
    await w.root.all(`INSERT INTO public.profiles(id,handle,name,is_private) VALUES ($1,$2,$3,false)
      ON CONFLICT(id) DO UPDATE SET is_private=false`, [id, `${label}_${id.slice(0, 8)}`, label]);
    return id;
  }

  /**
   * `parties` travelers, each refused as "full" at a source outing that has
   * since ended, each holding a filed early ticket for a target outing with
   * `capacity` places at the same venue. The grant's release window is open.
   * The last `unfiled` travelers hold an open card they have not filed yet.
   */
  async function backup(opts: { parties?: number[]; capacity?: number; unfiled?: number } = {}) {
    const sizes = opts.parties ?? [2, 1];
    const host = await person("host"), occupier = await person("occupier"), outsider = await person("outsider");
    const travelers = [] as string[];
    for (const _ of sizes) travelers.push(await person("traveler"));
    const place = randomUUID(), post = randomUUID(), source = randomUUID(), target = randomUUID(), grant = randomUUID();
    const city = `Fixture ${place.slice(0, 8)}`;
    const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
    await w.root.all("INSERT INTO public.places(id,name,normalized_name,city,status) VALUES ($1,'Hall','hall',$2,'active')", [place, city]);
    await w.root.all("INSERT INTO public.posts(id,author_id,canonical_place_id) VALUES ($1,$2,$3)", [post, host, place]);

    const command = (outing: string, actor: string, body: Json, key = randomUUID(), s: Session = service) =>
      s.one<Json>("SELECT public.roam_admission_command($1,$2,$3,$4) v", [outing, actor, key, JSON.stringify({ checkpoint: 1, ...body })]);
    const recovery = (actor: string, op: string, args: Json = {}, s: Session = service) =>
      s.one<Json>("SELECT public.roam_recovery_action($1,$2,$3) v", [actor, op, JSON.stringify(args)]);

    async function publish(id: string, capacity: number, activity: string) {
      const terms = { meeting: "Door", activity, zone: "UTC", capacity, cohosts: [], holdSeconds: 60, reconfirmSeconds: 60, waitlistEnabled: true, allowLate: true,
        startsAt: at(-10), endsAt: at(3600), requestUntil: at(1500), decisionUntil: at(2700), meetUntil: at(3000) };
      assert.equal((await service.one<Json>("SELECT public.roam_publish_plan($1,$2,$3,$4,$5) v", [host, id, post, place, JSON.stringify(terms)])).outcome, "published");
      assert.equal((await command(id, host, { action: "start" })).outcome, "started");
    }
    /** A traveler opens the city panel, takes the card it shows for this outing and asks to join. */
    async function request(actor: string, outing: string, party: number) {
      const panel = await service.one<Json>("SELECT public.roam_ranked_city_panel(actor=>$1,city_key=>$2,qty=>$3,place_key=>NULL,prefer_available=>false) v", [actor, city, party]);
      const card = (panel.cards as Json[]).find((c) => c.id === outing);
      assert.ok(card, `the panel must show the outing: ${JSON.stringify(panel)}`);
      return command(outing, actor, { action: "request", party, card: card.card });
    }
    const approve = (outing: string, actor: string, made: Json, key = randomUUID()) =>
      command(outing, host, { action: "approve", requestId: made.requestId, bookerId: actor, party: made.party }, key);

    // The source fills, each traveler is refused as full, and the source ends.
    const total = sizes.reduce((a, b) => a + b, 0);
    await publish(source, total + 1, "source");
    const asked = [] as Json[];
    for (const [i, t] of travelers.entries()) asked.push(await request(t, source, sizes[i]!));
    assert.equal((await approve(source, occupier, await request(occupier, source, total + 1))).outcome, "approved");
    const denials = [] as string[];
    for (const [i, t] of travelers.entries()) {
      const full = await approve(source, t, asked[i]!);
      assert.equal(full.outcome, "full", JSON.stringify(full));
      denials.push(full.actionKey);
    }
    assert.equal((await command(source, host, { action: "end" })).outcome, "ended");

    // The host opens an early window on the target; each traveler consents, opens it and files.
    await publish(target, opts.capacity ?? 8, "target");
    const window = { id: grant, outing: target, checkpoint: 1, lane: "early", opens: at(-60), closes: at(120), releaseAt: at(240), releaseUntil: at(300),
      cutoff: at(600), publicClose: at(420), marginUntil: at(360), pendingSeconds: 90, delaySeconds: 3, entrySeconds: 0, offerSeconds: 90 };
    assert.equal((await recovery(host, "grant", window)).grant, grant);
    const tokens = [] as string[], filed = [] as string[];
    for (const [i, t] of travelers.entries()) {
      assert.deepEqual(await recovery(t, "consent", { lane: "early", enabled: true }), { enabled: true });
      const cards = (await recovery(t, "open", { lane: "early", source, denial: denials[i], venue: place })).cards as Json[];
      assert.equal(cards.length, 1, JSON.stringify(cards));
      assert.deepEqual([cards[0]!.outing, cards[0]!.party], [target, sizes[i]]);
      tokens.push(cards[0]!.token);
      if (i >= travelers.length - (opts.unfiled ?? 0)) continue;
      assert.equal((await recovery(t, "file", { token: cards[0]!.token })).outcome, "filed");
      filed.push(cards[0]!.token);
    }
    await w.root.all("UPDATE public.roam_assistance_grants SET opens=now()-interval '3 minutes',closes=now()-interval '2 minutes',release_at=now()-interval '1 minute' WHERE id=$1", [grant]);

    /** The host's release of the tickets they reviewed and accepted. */
    const release = (s: Session = service, over: { accepted?: string[]; reviewed?: string[]; checkpoint?: number; actor?: string } = {}) =>
      recovery(over.actor ?? host, "release", { outing: target, checkpoint: over.checkpoint ?? 1, grant, accepted: over.accepted ?? filed, reviewed: over.reviewed ?? filed }, s);
    const status = (i: number, s: Session = service) => recovery(travelers[i]!, "status", { token: tokens[i] }, s);

    /** Everything durable about this release: what a host who lost the reply would find. */
    async function durable() {
      const row = (await w.root.all<Json>(`SELECT g.release_result result, g.active,
        (SELECT jsonb_agg(jsonb_build_object('token',q.token,'state',q.state) ORDER BY q.filed_at,q.seq) FROM public.roam_assisted_offers q WHERE q.grant_id=g.id) tickets,
        (SELECT jsonb_agg(jsonb_build_object('booker',p.booker_id,'request',p.request_id,'state',p.state,'party',p.party) ORDER BY p.request_id) FROM public.roam_parties p WHERE p.outing_id=g.outing_id) parties,
        public.roam_seats_used(g.outing_id,clock_timestamp())::int seats, o.capacity, o.checkpoint
        FROM public.roam_assistance_grants g JOIN public.roam_occurrences o ON o.id=g.outing_id WHERE g.id=$1`, [grant]))[0]!;
      const order = new Map(tokens.map((t, i) => [t, i]));
      const tickets = ((row.tickets ?? []) as Json[]).sort((a, b) => order.get(a.token)! - order.get(b.token)!).map((t) => t.state as string);
      return { result: row.result as Json | null, active: row.active as boolean, tickets, parties: (row.parties ?? []) as Json[], seats: row.seats as number, capacity: row.capacity as number, checkpoint: row.checkpoint as number };
    }

    return { host, occupier, outsider, travelers, sizes, place, city, source, target, grant, tokens, filed, denials, command, recovery, publish, request, approve, release, status, durable };
  }

  return { service, person, backup };
}
