// The rab-match-1.4 contract for a fixed appointment. Only the trusted
// inventory publisher supplies provider facts; the traveler supplies intent.
import { createHash } from "node:crypto";
import { z } from "zod";

const integer = z.number().int().safe();
const seconds = integer.nonnegative();
const name = z.string().trim().min(1).max(160);
const currency = z.string().regex(/^[A-Z]{3}$/);
const criterion = z.string().regex(/^(skill|lang|access|pref):[a-z0-9_-]+$|^transport:(car|motorbike)$/);
const levels = (min: number) => z.record(criterion, integer.min(min).max(5));
const interval = z.tuple([seconds, seconds]).refine(([a, b]) => b > a);
export const passenger = z
  .object({
    clearances: z.array(z.enum(["car", "motorbike"])).nullable(),
    seats: z
      .object({ car: integer.nonnegative().nullish(), motorbike: integer.nonnegative().nullish() })
      .strict(),
  })
  .strict();
export const appointmentTerms = z
  .object({
    market: name,
    service: name,
    place_id: name,
    start: seconds,
    end: seconds,
    party: integer.positive(),
    radius_m: integer.nonnegative(),
    currency,
    required: levels(1).default({}),
    preferred: levels(1).default({}),
    budget_minor: integer.nonnegative().nullable().default(null),
    require_eta: z.boolean().default(false),
  })
  .strict()
  .refine((r) => r.end > r.start, "Service must have positive duration");

export const candidateFacts = z
  .object({
    time_zone: name.refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, "Unknown time zone"),
    display_name: name.nullish(),
    provider_version: integer.positive().optional(),
    provider_expires: seconds.optional(),
    place_label: name,
    id: z.string().uuid(),
    market: name.nullable(),
    services: z.array(name).nullable(),
    place_id: name.nullable(),
    market_open: z.boolean().nullable(),
    account_ok: z.boolean().nullable(),
    pair_ok: z.boolean().nullable(),
    verified: z.boolean().nullable(),
    covers_place: z.boolean().nullable(),
    capacity: integer.nonnegative().nullable(),
    distance_m: integer.nonnegative().nullable().default(null),
    availability_layers: z.array(z.array(interval)).default([]),
    busy: z.array(interval).nullable().default(null),
    attributes: z
      .record(criterion, integer.min(0).max(5).nullable())
      .nullish()
      .transform((value) => value ?? {}),
    global_transport: passenger.default({ clearances: null, seats: {} }),
    appointment_transport: passenger.default({ clearances: null, seats: {} }),
    eta_s: integer.nonnegative().nullable().default(null),
    eta_as_of: seconds.nullable().default(null),
    completed: integer.nonnegative().default(0),
    failures: integer.nonnegative().default(0),
    quote_minor: integer.nonnegative().nullable().default(null),
    currency: currency.nullable().default(null),
  })
  .strict();
export type Appointment = z.infer<typeof appointmentTerms>;
export type Candidate = z.infer<typeof candidateFacts>;
export type Sort = "compatibility" | "price_asc" | "price_desc" | "priority";

export function requestDigest(terms: Appointment) {
  function canonical(value: unknown): unknown {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => compare(a, b))
          .map(([key, v]) => [key, canonical(v)]),
      );
    }
    return value;
  }
  return createHash("sha256")
    .update("rab-search-terms-v1\0")
    .update(JSON.stringify(canonical(terms)))
    .digest("hex");
}
function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
type Fraction = { n: bigint; d: bigint };
function fraction(n: number | bigint, d: number | bigint = 1): Fraction {
  return { n: BigInt(n), d: BigInt(d) };
}
function basisPoints({ n, d }: Fraction) {
  return Number((20000n * n + d) / (2n * d));
}
function compareFit(a: Fraction, b: Fraction) {
  const delta = a.n * b.d - b.n * a.d;
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}
function covers(windows: [number, number][], start: number, end: number) {
  let through = start;
  for (const [left, right] of [...windows].sort(([a], [b]) => a - b)) {
    if (left > through) break;
    through = Math.max(through, right);
    if (through >= end) return true;
  }
  return false;
}
function level(c: Candidate, key: string, party: number): number | undefined {
  if (key !== "transport:car" && key !== "transport:motorbike") return c.attributes[key] ?? undefined;
  const mode = key === "transport:car" ? "car" : "motorbike";
  let unknown = false;
  for (const source of [c.global_transport, c.appointment_transport]) {
    const seats = source.seats[mode];
    if ((source.clearances && !source.clearances.includes(mode)) || (seats != null && seats < party))
      return 0;
    if (!source.clearances || seats == null) unknown = true;
  }
  return unknown ? undefined : 5;
}
function active(terms: Appointment, key: string, target: number) {
  const required = terms.required[key] ?? 0;
  return target > required && !(key.startsWith("transport:") && required > 0);
}
function arrivalSlack(terms: Appointment, c: Candidate, now: number) {
  return c.eta_as_of !== null && c.eta_as_of <= now && now - c.eta_as_of <= 900 && c.eta_s !== null
    ? terms.start - now - c.eta_s
    : null;
}

// Internal diagnostics, in reference gate order. Public search returns eligible matches only.
export function appointmentRejections(terms: Appointment, c: Candidate, now: number) {
  const slack = arrivalSlack(terms, c, now);
  const rejected: string[] = [];
  if (!c.market_open || c.market !== terms.market) rejected.push("market");
  if (!c.account_ok || !c.pair_ok) rejected.push("account");
  if (!c.verified) rejected.push("verification");
  if (!c.services?.includes(terms.service)) rejected.push("service");
  if (c.capacity === null || c.capacity < terms.party) rejected.push("party");
  if (!c.covers_place || c.place_id !== terms.place_id) rejected.push("meeting_place");
  if (c.distance_m === null || c.distance_m > terms.radius_m) rejected.push("radius");
  if (now > terms.start) rejected.push("start_elapsed");
  if (
    !c.availability_layers.length ||
    !c.availability_layers.every((layer) => covers(layer, terms.start, terms.end))
  )
    rejected.push("full_interval");
  if (!c.busy) rejected.push("conflict_calendar");
  if (c.busy?.some(([a, b]) => a < terms.end && b > terms.start)) rejected.push("conflict");
  if (slack === null && terms.require_eta) rejected.push("arrival_unknown");
  if (slack !== null && slack < 0) rejected.push("arrival_late");
  if (
    terms.budget_minor !== null &&
    (c.currency !== terms.currency || c.quote_minor === null || c.quote_minor > terms.budget_minor)
  )
    rejected.push("budget");
  for (const k of Object.keys(terms.required).sort()) {
    if ((level(c, k, terms.party) ?? -1) < terms.required[k]) rejected.push("required:" + k);
  }
  return rejected;
}
function assess(terms: Appointment, c: Candidate, now: number, priorityKey?: string) {
  if (appointmentRejections(terms, c, now).length) return null;
  const comparable = c.currency === terms.currency && c.quote_minor !== null;
  const slack = arrivalSlack(terms, c, now);
  const fresh = slack !== null;

  // Every target is 1..5. Sixty is their common denominator and represents
  // the unknown half exactly, so even large preference groups round only once.
  const groups = {
    expertise: { sum: 0, count: 0 },
    language: { sum: 0, count: 0 },
    other: { sum: 0, count: 0 },
  };
  let priority: Fraction | undefined;
  for (const [key, target] of Object.entries(terms.preferred)) {
    if (!active(terms, key, target)) continue;
    const value = level(c, key, terms.party);
    const fit = value === undefined ? 30 : Math.min(value, target) * (60 / target);
    const group = key.startsWith("skill:")
      ? groups.expertise
      : key.startsWith("lang:")
        ? groups.language
        : groups.other;
    group.sum += fit;
    group.count++;
    if (key === priorityKey && value !== undefined) priority = fraction(fit, 60);
  }
  const features: Record<string, number> = {};
  let sum = fraction(0),
    weight = 0;
  function add(key: string, w: number, f: Fraction) {
    features[key] = basisPoints(f);
    sum = fraction(sum.n * f.d + BigInt(w) * f.n * sum.d, sum.d * f.d);
    weight += w;
  }
  for (const [key, w] of [
    ["expertise", 45],
    ["language", 20],
    ["other", 10],
  ] as const) {
    const { sum: ticks, count } = groups[key];
    if (count) add(key, w, fraction(ticks, 60 * count));
  }
  add("arrival", 15, slack === null ? fraction(1, 2) : fraction(Math.min(slack, 1800), 1800));
  add("reliability", 10, fraction(BigInt(c.completed) + 4n, BigInt(c.completed) + BigInt(c.failures) + 5n));
  return {
    buddyId: c.id,
    displayName: c.display_name ?? null,
    meetingPlace: c.place_label,
    timeZone: c.time_zone,
    scoreBp: basisPoints(fraction(sum.n, sum.d * BigInt(weight))),
    features,
    quoteMinor: c.quote_minor,
    currency: c.currency,
    arrivalKnown: fresh,
    priority,
    comparable,
  };
}
export function rankAppointment(
  terms: Appointment,
  candidates: Candidate[],
  now: number,
  sort: Sort = "compatibility",
  priorityKey?: string,
) {
  if (sort !== "priority" && priorityKey !== undefined)
    throw new RangeError("Priority key requires priority sort");
  if (
    sort === "priority" &&
    (!priorityKey || !active(terms, priorityKey, terms.preferred[priorityKey] ?? 0))
  ) {
    throw new RangeError("Priority must be an active requested preference");
  }
  const seen = new Set<string>();
  const matches = candidates.flatMap((c) => {
    if (seen.has(c.id)) throw new RangeError("Duplicate Buddy in inventory");
    seen.add(c.id);
    const result = assess(terms, c, now, priorityKey);
    return result ? [result] : [];
  });
  matches.sort((a, b) => {
    if (sort === "price_asc" || sort === "price_desc") {
      if (a.comparable !== b.comparable) return a.comparable ? -1 : 1;
      if (a.comparable && a.quoteMinor !== b.quoteMinor)
        return sort === "price_asc" ? a.quoteMinor! - b.quoteMinor! : b.quoteMinor! - a.quoteMinor!;
    }
    if (sort === "priority") {
      if (!!a.priority !== !!b.priority) return a.priority ? -1 : 1;
      if (a.priority && b.priority) {
        const cmp = compareFit(b.priority, a.priority);
        if (cmp) return cmp;
      }
    }
    return b.scoreBp - a.scoreBp || compare(a.buddyId, b.buddyId);
  });
  return matches.map(({ priority, comparable, ...publicMatch }) => publicMatch);
}

// Use the disclosed service base. Computing the two half angles independently
// retains precision both for neighboring points and for near-antipodal points.
export function baseDistanceMetres(base: [number, number], meeting: [number, number]) {
  const radians = Math.PI / 180;
  for (const [lat, lon] of [base, meeting]) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180)
      throw new RangeError("Invalid service-base or meeting coordinates");
  }
  const a = base[0] * radians,
    b = meeting[0] * radians,
    delta = (((meeting[1] - base[1] + 540) % 360) - 180) * radians;
  const scale =
    Math.abs(base[0]) === 90 || Math.abs(meeting[0]) === 90
      ? 0
      : Math.sqrt(Math.max(0, Math.cos(a) * Math.cos(b)));
  const sinHalf = Math.hypot(Math.sin((b - a) / 2), scale * Math.sin(delta / 2));
  const cosHalf = Math.hypot(Math.sin((a + b) / 2), scale * Math.cos(delta / 2));
  return Math.ceil(2 * 6371008.8 * Math.atan2(sinHalf, cosHalf));
}
