import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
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
  try {
    const asOf = q.snapshot ? Number(q.snapshot.split(".")[0]) : now;
    if (asOf < source.data.issuedAt || asOf > now)
      return { status: 409, body: { error: "inventory_refresh_required" } };
    const ranked = rankAppointment(q.appointment, source.data.candidates, asOf, q.sort, q.priorityKey);
    const ids = new Set(ranked.map((match) => match.buddyId));
    let expiresAt = Math.min(source.data.expiresAt, q.appointment.start + 1);
    for (const c of source.data.candidates) {
      if (c.provider_expires) expiresAt = Math.min(expiresAt, c.provider_expires);
      if (c.eta_s === null || c.eta_as_of === null) continue;
      if (c.eta_as_of > asOf) expiresAt = Math.min(expiresAt, c.eta_as_of);
      else if (asOf - c.eta_as_of <= 900) {
        // Optional stale ETA can even turn a previously late candidate into
        // an eligible candidate with unknown arrival. Pin the whole pool.
        expiresAt = Math.min(expiresAt, c.eta_as_of + 901);
        if (ids.has(c.id)) expiresAt = Math.min(expiresAt, q.appointment.start - c.eta_s + 1);
      }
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
export async function appointmentProof(db: SupabaseClient, viewer: string, digest: string, buddyId: string) {
  const { data, error } = await db.rpc("rab_read_inventory", { p_viewer: viewer, p_digest: digest });
  if (error) return null;
  const src = envelope.safeParse(data);
  const now = Math.floor(Date.now() / 1000);
  if (
    !src.success ||
    requestDigest(src.data.terms) !== digest ||
    now < src.data.issuedAt ||
    now >= src.data.expiresAt
  )
    return null;
  const terms = src.data.terms;
  const candidate = src.data.candidates.find((c) => c.id === buddyId);
  if (!candidate?.provider_version || !candidate.provider_expires) return null;
  const [match] = rankAppointment(terms, [candidate], now);
  if (!match || match.currency !== terms.currency || match.quoteMinor === null) return null;
  const validUntil = match.arrivalKnown
    ? Math.min(src.data.expiresAt, candidate.eta_as_of! + 901, terms.start - candidate.eta_s! + 1)
    : Math.min(src.data.expiresAt, terms.start + 1);
  return {
    terms,
    match,
    sourceVersion: src.data.sourceVersion,
    validUntil: Math.min(validUntil, candidate.provider_expires),
    providerVersion: candidate.provider_version,
    zone: candidate.time_zone,
    meetingLabel: candidate.place_label,
  };
}

// Checkout starts with civil time and a public meeting label supplied by the traveler.
// Return only currently eligible offers from this traveler's published request inventory.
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
  intent: z.infer<typeof checkoutIntent>,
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
        proof.zone === intent.zone &&
        proof.meetingLabel === intent.meetingPlace &&
        proof.terms.currency === "USD" &&
        proof.match.quoteMinor === intent.totalMinor
      ) {
        options.push({
          termsDigest: digest,
          sourceVersion: proof.sourceVersion,
          placeId: proof.terms.place_id,
          meetingPlace: proof.meetingLabel,
          startsAt: new Date(proof.terms.start * 1000).toISOString(),
          required: proof.terms.required,
          preferred: proof.terms.preferred,
          budgetMinor: proof.terms.budget_minor,
          radiusM: proof.terms.radius_m,
          requireEta: proof.terms.require_eta,
        });
      }
    }
    if (!data || data.length < perPage) return options;
    after = data[data.length - 1].terms_digest;
  }
}

export async function recoveryOffers(
  db: SupabaseClient,
  viewer: string,
  booking: {
    rab_request_id: string;
    rab_terms_digest: string;
    rab_zone: string;
    rab_meeting_label: string;
  },
) {
  const [{ data, error }, history] = await Promise.all([
    db.rpc("rab_read_inventory", { p_viewer: viewer, p_digest: booking.rab_terms_digest }),
    db
      .from("rent_buddy_bookings")
      .select("buddy_id")
      .eq("rab_request_id", booking.rab_request_id)
      .eq("traveler_id", viewer)
      .not("confirmed_at", "is", null),
  ]);
  if (error || history.error) throw new Error("inventory_unavailable");
  const src = envelope.safeParse(data);
  const now = Math.floor(Date.now() / 1000);
  if (
    !src.success ||
    requestDigest(src.data.terms) !== booking.rab_terms_digest ||
    src.data.issuedAt > now ||
    src.data.expiresAt <= now
  )
    return [];
  const prior = new Set(history.data?.map((row) => row.buddy_id));
  const candidates = src.data.candidates.filter(
    (c) =>
      !prior.has(c.id) &&
      c.time_zone === booking.rab_zone &&
      c.place_label === booking.rab_meeting_label &&
      c.currency === "USD" &&
      c.quote_minor !== null,
  );
  const matches = rankAppointment(src.data.terms, candidates, now);
  const names = new Map<string, string>();
  for (let start = 0; start < matches.length; start += 100) {
    const result = await db
      .from("rent_buddy_profiles")
      .select("id,display_name")
      .in(
        "id",
        matches.slice(start, start + 100).map((m) => m.buddyId),
      );
    if (result.error) throw result.error;
    for (const row of result.data ?? []) names.set(row.id, row.display_name);
  }
  return matches.map((m) => ({
    buddyId: m.buddyId,
    name: names.get(m.buddyId) || "Buddy",
    totalMinor: m.quoteMinor,
    scoreBp: m.scoreBp,
  }));
}
