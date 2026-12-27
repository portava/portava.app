import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { ofOpenAccounts } from "../../lib/buddyOfferAudience.js";
import { readByIds } from "../../lib/idParts.js";
import {
  type Candidate,
  appointmentTerms,
  candidateFacts,
  baseDistanceMetres,
  passenger,
  rankAppointment,
  requestDigest,
} from "./AppointmentMatcher.js";

const epoch = z.number().int().safe().nonnegative();
const revision = z.number().int().safe().positive();
const inventory = z
  .array(candidateFacts)
  .refine((rows) => new Set(rows.map((c) => c.id)).size === rows.length, "Duplicate Buddy");
export const providerPublication = z
  .object({
    buddyId: z.string().uuid(),
    sourceVersion: revision,
    issuedAt: epoch,
    expiresAt: epoch,
    facts: z
      .object({
        market: z.string().min(1),
        services: z.array(z.string().min(1)),
        account_ok: z.boolean(),
        verified: z.boolean(),
        market_open: z.boolean(),
        transport: passenger,
      })
      .strict(),
  })
  .strict()
  .refine((s) => s.expiresAt > s.issuedAt);
const coordinate = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]);
const publicationCandidate = candidateFacts
  .omit({ global_transport: true, provider_version: true, provider_expires: true })
  .extend({
    disclosed_base: coordinate.optional(),
    public_meeting: coordinate.optional(),
  })
  .refine((c) => Boolean(c.disclosed_base) === Boolean(c.public_meeting))
  .transform(({ disclosed_base, public_meeting, ...c }) => ({
    ...c,
    distance_m:
      disclosed_base && public_meeting ? baseDistanceMetres(disclosed_base, public_meeting) : c.distance_m,
  }));
export const inventoryPublication = z
  .object({
    viewerId: z.string().uuid(),
    sourceVersion: revision,
    issuedAt: epoch,
    expiresAt: epoch,
    appointment: appointmentTerms,
    candidates: z
      .array(publicationCandidate)
      .refine((rows) => new Set(rows.map((c) => c.id)).size === rows.length),
  })
  .strict()
  .refine((s) => s.expiresAt > s.issuedAt);
const search = z
  .object({
    appointment: appointmentTerms,
    sort: z.enum(["compatibility", "price_asc", "price_desc", "priority"]).default("compatibility"),
    snapshot: z
      .string()
      .regex(/^\d{1,16}\.[a-f0-9]{64}$/)
      .optional(),
    priorityKey: z.string().optional(),
    sourceVersion: revision.optional(),
    offset: epoch.default(0),
    limit: z.number().int().min(1).max(200).default(20),
  })
  .strict();
const envelope = z.object({
  sourceVersion: revision,
  issuedAt: epoch,
  expiresAt: epoch,
  terms: appointmentTerms,
  candidates: inventory,
});

// The database can commit only while the evidence used for this decision
// is still current. A future ETA switches from unknown to known at eta_as_of.
function decisionExpiresAt(candidate: Candidate, asOf: number, start: number, eligible: boolean) {
  const { provider_expires, eta_s, eta_as_of } = candidate;
  let deadline = Math.min(start + 1, provider_expires ?? Infinity);
  if (eta_s === null || eta_as_of === null) return deadline;
  if (eta_as_of > asOf) return Math.min(deadline, eta_as_of);
  if (asOf - eta_as_of <= 900) {
    // Even an excluded late arrival may become eligible when an optional ETA goes stale.
    deadline = Math.min(deadline, eta_as_of + 901);
    if (eligible) deadline = Math.min(deadline, start - eta_s + 1);
  }
  return deadline;
}

export async function exactMatches(db: SupabaseClient, viewer: string, body: unknown) {
  const parsed = search.safeParse(body);
  if (!parsed.success) return { status: 400, body: { error: "invalid_appointment" } };
  const q = parsed.data;
  const digest = requestDigest(q.appointment);
  const { data, error } = await db.rpc("rab_read_inventory", { p_viewer: viewer, p_digest: digest });
  if (error) return { status: 503, body: { error: "inventory_unavailable" } };
  const source = envelope.safeParse(data);
  const now = Math.floor(Date.now() / 1000);
  if (
    !source.success ||
    requestDigest(source.data.terms) !== digest ||
    source.data.issuedAt > now ||
    source.data.expiresAt <= now ||
    (q.sourceVersion !== undefined && q.sourceVersion !== source.data.sourceVersion)
  ) {
    return { status: 409, body: { error: "inventory_refresh_required" } };
  }
  // Before the ranking, so that the number, the pages and the snapshot are those of the Buddies who are left.
  const open = await buddiesWithOpenAccounts(db, viewer, source.data.candidates.map((c) => c.id)).catch(() => null);
  if (!open) return { status: 503, body: { error: "inventory_unavailable" } };
  const candidates = source.data.candidates.filter((c) => open.has(c.id));
  try {
    const asOf = q.snapshot ? Number(q.snapshot.split(".")[0]) : now;
    if (asOf < source.data.issuedAt || asOf > now)
      return { status: 409, body: { error: "inventory_refresh_required" } };
    const ranked = rankAppointment(q.appointment, candidates, asOf, q.sort, q.priorityKey);
    const ids = new Set(ranked.map((match) => match.buddyId));
    let expiresAt = Math.min(source.data.expiresAt, q.appointment.start + 1);
    for (const c of candidates) {
      expiresAt = Math.min(expiresAt, decisionExpiresAt(c, asOf, q.appointment.start, ids.has(c.id)));
    }
    if (now >= expiresAt) return { status: 409, body: { error: "inventory_refresh_required" } };
    const signature = createHash("sha256")
      .update(
        JSON.stringify([viewer, digest, source.data.sourceVersion, q.sort, q.priorityKey, asOf, ranked]),
      )
      .digest("hex");
    const snapshot = asOf + "." + signature;
    if ((q.offset > 0 || q.snapshot !== undefined) && q.snapshot !== snapshot)
      return { status: 409, body: { error: "inventory_refresh_required" } };
    return {
      status: 200,
      body: {
        snapshot,
        results: ranked.slice(q.offset, q.offset + q.limit),
        total: ranked.length,
        sourceVersion: source.data.sourceVersion,
        termsDigest: digest,
        expiresAt,
        asOf,
      },
    };
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return { status: 400, body: { error: "invalid_priority" } };
  }
}

/** Turn a positive classification into a short-lived conditional write proof.
 * PostgreSQL checks the source head and deadline while holding the booking lock. */
async function currentInventory(db: SupabaseClient, viewer: string, digest: string, now: number) {
  const { data, error } = await db.rpc("rab_read_inventory", { p_viewer: viewer, p_digest: digest });
  if (error) throw error;
  const source = envelope.safeParse(data);
  if (!source.success || requestDigest(source.data.terms) !== digest ||
      now < source.data.issuedAt || now >= source.data.expiresAt) return null;
  return source.data;
}

export async function appointmentProof(db: SupabaseClient, viewer: string, digest: string, buddyId: string) {
  const now = Math.floor(Date.now() / 1000);
  const source = await currentInventory(db, viewer, digest, now).catch(() => null);
  return source && proofForBuddy(source, buddyId, now);
}

function proofForBuddy(source: z.infer<typeof envelope>, buddyId: string, now: number) {
  const terms = source.terms;
  const candidate = source.candidates.find((c) => c.id === buddyId);
  if (!candidate?.provider_version || !candidate.provider_expires) return null;
  const [match] = rankAppointment(terms, [candidate], now);
  if (!match || match.currency !== terms.currency || match.quoteMinor === null) return null;
  const validUntil = Math.min(source.expiresAt, decisionExpiresAt(candidate, now, terms.start, true));
  if (validUntil <= now) return null;
  return {
    terms,
    match,
    sourceVersion: source.sourceVersion,
    validUntil,
    providerVersion: candidate.provider_version,
    zone: candidate.time_zone,
    meetingLabel: candidate.place_label,
  };
}

const digestKey = z.string().regex(/^[0-9a-f]{64}$/);
export const laterTimesQuery = z.object({
  buddyId: z.string().uuid(), original: digestKey, sourceVersion: revision, after: digestKey.optional(),
}).strict();

export async function laterBuddyTimes(db: SupabaseClient, viewer: string, query: z.infer<typeof laterTimesQuery>) {
  const clock = () => Math.floor(Date.now() / 1000);
  const original = await currentInventory(db, viewer, query.original, clock());
  if (!original || original.sourceVersion !== query.sourceVersion) return null;
  const terms = original.terms;
  const batchSize = 12;
  const { data, error } = await db.from("rab_inventory_batches").select("terms_digest,terms")
    .eq("viewer_id", viewer).eq("terms->>market", terms.market).eq("terms->>service", terms.service)
    .eq("terms->>place_id", terms.place_id).gt("expires_at", clock())
    .gt("terms_digest", query.after ?? "").order("terms_digest").limit(batchSize + 1);
  if (error) throw error;
  const rows = data ?? [];
  const page = rows.slice(0, batchSize);
  const options = [];
  for (const row of page) {
    const later = appointmentTerms.safeParse(row.terms);
    if (!later.success || later.data.start <= Math.max(clock(), terms.start) ||
        later.data.end - later.data.start !== terms.end - terms.start ||
        requestDigest({ ...later.data, start: terms.start, end: terms.end }) !== query.original) continue;
    const source = await currentInventory(db, viewer, row.terms_digest, clock());
    if (!source || requestDigest(later.data) !== row.terms_digest) continue;
    const proof = proofForBuddy(source, query.buddyId, clock());
    if (proof) options.push({ request: { termsDigest: row.terms_digest, sourceVersion: proof.sourceVersion,
      appointment: proof.terms }, match: proof.match, validUntil: proof.validUntil });
  }
  if (options.length && !(await buddiesWithOpenAccounts(db, viewer, [query.buddyId])).has(query.buddyId)) options.length = 0;
  const head = await currentInventory(db, viewer, query.original, clock());
  if (!head || head.sourceVersion !== query.sourceVersion) return null;
  return { options: options.filter(option => option.validUntil > clock()), next: rows.length > batchSize ? page[batchSize - 1].terms_digest : null };
}

// Checkout starts with civil time and a public meeting label supplied by the traveler.
// Return only currently eligible offers from this traveler's published request inventory.
export async function deliverSlotAlerts(db: SupabaseClient) {
  const { data, error } = await db.rpc("rab_due_slot_watches");
  if (error) throw error;
  for (const watch of data ?? []) {
    const proof = await appointmentProof(db, watch.viewer_id, watch.digest, watch.buddy_id);
    if (!proof) continue;
    // Closed, or not readable now: no notice, and the watch comes up again. The others are told all the same.
    const open = await buddiesWithOpenAccounts(db, watch.viewer_id, [watch.buddy_id]).catch(() => null);
    if (!open?.has(watch.buddy_id)) continue;
    const saved = await db.rpc("rab_notify_slot", {
      p_watch: watch.id,
      p_source: proof.sourceVersion,
      p_provider: proof.providerVersion,
      p_until: proof.validUntil,
    });
    if (saved.error) throw saved.error;
  }
}

export const checkoutIntent = z
  .object({
    buddyId: z.string().uuid(),
    market: z.string().min(1),
    service: z.string().min(1),
    meetingPlace: z.string().trim().min(1).max(400),
    start: epoch,
    end: epoch,
    party: revision,
    zone: z.string().min(1),
    totalMinor: epoch,
  })
  .strict();
export async function checkoutOptions(
  db: SupabaseClient,
  viewer: string,
  intent: Omit<z.infer<typeof checkoutIntent>, "zone"> & {zone:string|null},
) {
  const options = [];
  const perPage = 100;
  let after = "";
  for (;;) {
    const { data, error } = await db
      .from("rab_inventory_batches")
      .select("terms_digest")
      .eq("viewer_id", viewer)
      .eq("terms->>market", intent.market)
      .eq("terms->>service", intent.service)
      .eq("terms->>start", String(intent.start))
      .eq("terms->>end", String(intent.end))
      .eq("terms->>party", String(intent.party))
      .gt("expires_at", Math.floor(Date.now() / 1000))
      .gt("terms_digest", after)
      .order("terms_digest")
      .limit(perPage);
    if (error) throw error;
    for (const { terms_digest: digest } of data ?? []) {
      const proof = await appointmentProof(db, viewer, digest, intent.buddyId);
      if (
        proof &&
        (intent.zone===null || proof.zone === intent.zone) &&
        proof.meetingLabel === intent.meetingPlace &&
        proof.terms.currency === "USD" &&
        proof.match.quoteMinor === intent.totalMinor
      ) {
        options.push({
          termsDigest: digest,
          sourceVersion: proof.sourceVersion,
          placeId: proof.terms.place_id,
          meetingPlace: proof.meetingLabel,
          zone:proof.zone,
          startsAt: new Date(proof.terms.start * 1000).toISOString(),
          required: proof.terms.required,
          preferred: proof.terms.preferred,
          budgetMinor: proof.terms.budget_minor,
          radiusM: proof.terms.radius_m,
          requireEta: proof.terms.require_eta,
        });
      }
    }
    if (!data || data.length < perPage)
      return options.length && !(await buddiesWithOpenAccounts(db, viewer, [intent.buddyId])).has(intent.buddyId) ? [] : options;
    after = data[data.length - 1].terms_digest;
  }
}

export async function recoveryOffers(db: SupabaseClient, viewer: string, offerId: string) {
  const { data, error } = await db.rpc("rab_recovery_snapshot", { p_viewer: viewer, p_offer: offerId });
  if (error) throw error;
  if (!data) return { status: 404, body: { error: "not_found" } };
  if (data.currentOfferId !== offerId)
    return { status: 200, body: { currentOfferId: data.currentOfferId, options: [] } };
  if (data.mode === "closed") return { status: 409, body: { error: "cannot_reissue_quote" } };
  const src = envelope.safeParse(data.inventory);
  const now = Math.floor(Date.now() / 1000);
  if (
    !src.success ||
    requestDigest(src.data.terms) !== data.termsDigest ||
    src.data.issuedAt > now ||
    src.data.expiresAt <= now ||
    now >= src.data.terms.start
  ) {
    return { status: 409, body: { error: "inventory_refresh_required" } };
  }
  const open = await buddiesWithOpenAccounts(db, viewer, src.data.candidates.map((c) => c.id));
  const candidates = src.data.candidates.filter(
    (c) =>
      open.has(c.id) &&
      c.provider_version &&
      c.provider_expires &&
      c.provider_expires > now &&
      c.time_zone === data.zone &&
      c.place_label === data.meetingLabel &&
      c.currency === "USD" &&
      c.quote_minor !== null,
  );
  const matches = rankAppointment(src.data.terms, candidates, now);
  const options = matches.map((m) => ({
    buddyId: m.buddyId,
    name: m.displayName || "Buddy",
    totalMinor: m.quoteMinor,
    scoreBp: m.scoreBp,
  }));
  return {
    status: 200,
    body: {
      currentOfferId: offerId,
      mode: data.mode,
      termsDigest: data.termsDigest,
      quoteVersion: data.quoteVersion,
      generation: data.generation,
      options,
    },
  };
}

// Reads only candidate pools for the original traveler, criteria and firm finish.
// Return the public comparison fields. Provider evidence and service history stay internal.
/** Open waits publish immediately. The scheduled sweep retries interrupted delivery. */
export async function refreshPrestartSignals(db:SupabaseClient,offer:string) {
  const {data,error}=await db.from('rab_late_rescues').select('offer_id').eq('offer_id',offer)
    .eq('outcome','waiting').not('arrival_by','is',null).maybeSingle();
  if(error)throw error;
  if(!data)return;
  const booking=await db.from('rent_buddy_bookings').select('traveler_id').eq('id',offer).single();
  if(booking.error)throw booking.error;
  await lateRescueView(db,booking.data.traveler_id,offer);
}

export async function lateRescueView(db: SupabaseClient, viewer: string, offer: string) {
  const { data, error } = await db.rpc("rab_late_rescue_view", { p_actor: viewer, p_offer: offer });
  if (error) throw error;
  if (!data) return null;
  if (data.outcome === "unreported")
    return { outcome: data.outcome, revision: 0, generation: data.generation, ...(data.pilot ? {pilot:true, delayEta:data.delayEta} : {}), options: [] };
  const now = Math.floor(Date.parse(data.asOf) / 1000);
  if (!Number.isFinite(now)) throw new Error("inventory_refresh_required");
  const served = new Set<string>(data.served);
  const options = [];
  const pools = (data.pools as unknown[]).map((raw) => envelope.safeParse(raw).data);
  const open = await buddiesWithOpenAccounts(db, viewer, pools.flatMap((pool) => pool?.candidates.map((c) => c.id) ?? []));
  for (const source of pools) {
    if (!source) throw new Error("inventory_refresh_required");
    const terms = source.terms;
    if (source.issuedAt > now || source.expiresAt <= now || terms.start <= now || terms.currency !== "USD")
      continue;
    if (data.pilot && (terms.end - terms.start !== Number(data.originalDurationH) * 3600
      || terms.start < Date.parse(data.asOf) / 1000 + data.outboundSeconds)) continue;
    const prestart = !!data.arrivalBy;
    const candidates = source.candidates.filter(
      (c) =>
        (!data.pilot || c.quote_minor === data.maxPriceMinor) && open.has(c.id) && !served.has(c.id) && (!prestart || (c.eta_s !== null && c.eta_as_of !== null && c.eta_as_of <= now && now-c.eta_as_of <= 900 && now+c.eta_s <= terms.start)) &&
        c.provider_version &&
        c.provider_expires &&
        c.provider_expires > now &&
        c.currency === terms.currency &&
        c.quote_minor !== null &&
        c.time_zone === data.zone &&
        c.place_label === data.meetingLabel,
    );
    const providerVersions = new Map(candidates.map(c => [c.id,c.provider_version!]));
    const evidenceExpiry = new Map(
      candidates.map((c) => [
        c.id,
        Math.min(
          source.expiresAt,
          c.provider_expires!,
          terms.start,
          decisionExpiresAt(c, now, terms.start, true),
        ),
      ]),
    );
    for (const m of rankAppointment(terms, candidates, now))
      options.push({
        buddyId: m.buddyId,
        name: m.displayName || "Buddy",
        reviewBy: evidenceExpiry.get(m.buddyId)!,
        totalMinor: m.quoteMinor!,
        start: terms.start,
        end: terms.end,
        termsDigest: requestDigest(terms),
        meetingPlace: m.meetingPlace,
        timeZone: m.timeZone,
        sourceVersion:source.sourceVersion,
        providerVersion:providerVersions.get(m.buddyId)!,
        proof:createHash("sha256").update(JSON.stringify([offer,data.revision,m.buddyId,requestDigest(terms),source.sourceVersion,providerVersions.get(m.buddyId),m.quoteMinor])).digest("hex"),
        scoreBp: m.scoreBp,
      });
  }
  let visible = options;
  if (data.arrivalBy && data.outcome === "waiting" && data.travelerView) {
    const signals = await db.rpc("rab_publish_rescue_signals", {p_actor:viewer,p_offer:offer,p_revision:data.revision,options});
    if (signals.error || !Array.isArray(signals.data)) throw new Error("inventory_refresh_required");
    const responded = new Set(signals.data);
    visible = options.filter(o=>responded.has(o.proof));
  }
  visible.sort((a, b) => a.start - b.start || b.scoreBp - a.scoreBp || a.buddyId.localeCompare(b.buddyId));
  return {
    outcome: data.outcome,
    revision: data.revision,
    generation: data.generation,
    withdrawn: data.withdrawn,
    reason: data.reason,
    reportedAt: data.reportedAt,
    openedAt: data.openedAt ?? null,
    ...(data.pilot ? {pilot:true, trigger:data.trigger} : {}),
    eta: data.eta,
    cutoff: data.cutoff,
    finish: data.finish,
    originalDurationH: data.originalDurationH,
    successor: data.successor,
    financeState: data.financeState,
    cashReported: data.cashReported,
    arrivalBy:data.arrivalBy ?? null,
    options:visible.map(({proof,sourceVersion,providerVersion,...option})=>option),
  };
}

/**
 * Which of these offers belong to somebody whose account is open. The inventory checks the offer and the blocks, but a
 * ban, a suspension or a request for deletion stands on the account alone. It throws when that could not be read.
 */
export async function buddiesWithOpenAccounts(db: SupabaseClient, viewer: string, offers: string[]): Promise<Set<string>> {
  if (!offers.length) return new Set();
  const { data, error } = await readByIds<{ id: string; user_id: string }>(offers, (part) => db.from("rent_buddy_profiles").select("id, user_id").in("id", part));
  const open = error || !data ? null : await ofOpenAccounts(db, viewer, data, "Buddies for an appointment");
  if (!open) throw new Error("The accounts of the Buddies could not be read");
  return new Set(open.map((offer) => offer.id));
}
