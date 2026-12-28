/**
 * PassportRemembersService — the §12 "What Portava Remembers" assembly.
 *
 * PRIVATE, OWNER-ONLY. Every function here is called with the id of the
 * AUTHENTICATED caller (derived from the session in the route, never from a
 * query param — the 2182 lesson). Nothing here accepts a client-supplied user
 * id. The surface is assembled for the owner about themselves and is never part
 * of anyone else's Passport.
 *
 * The allow/deny boundary:
 *   - DERIVED memory (memory_projections) is filtered in SQL, fail-closed, by
 *     memory_remembers_for_user (migration 2213): expired / non-active /
 *     sensitive / non-user-visible-policy-class / sensitive-category inference /
 *     deleted-subject social memory / user-suppressed are all excluded there.
 *     This module re-applies the user-suppression filter in TS as defence in
 *     depth (a second, independent gate over the same rows).
 *   - SOURCE content the user created (saved places, Memories, Postcards, Stamps,
 *     trips, saved Compass memories, availability, consented Shared Moments) is
 *     read here with per-table deny filters (moderation status, tombstones,
 *     revocation, consent) and then run through the SAME suppression filter, so
 *     "Forget" is uniform across every group.
 *
 * Forget semantics (see buildForgetResult / the route):
 *   - For DERIVED memory, Forget records a durable, subject-keyed memory_feedback
 *     'forget' that both the SQL read and this module exclude, and that SURVIVES
 *     a re-projection (2190) — so the projector cannot regenerate it.
 *   - For SOURCE content, Forget is "forget from this memory view": it records the
 *     same suppression signal and hides the item here, but NEVER deletes the
 *     user's underlying Postcard / saved place / trip / etc.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { acceptedTripRows } from "./CompassCurrentTrip.js"; import { buildTripCompassOwnedTripsProjection } from "../domain/trips/projections/TripCompassTripSummaryProjection.js"; // CT-02
import { asPostSays, postTexts } from "../lib/postcardRelease.js"; import { fetchBlockedSet } from "../lib/blocks.js";
export type RememberGroup =
  | "derived_memory"
  | "profile"
  | "preferences"
  | "saved_content"
  | "saved_compass_memory"
  | "shared_moment"
  | "availability";

/** Forget behaviour, reported per item so the owner knows what "Forget" does. */
export type ForgetBehavior = "suppress_no_regen" | "suppress_from_view";

export interface RememberSource {
  /** How the memory came to be — the "why". */
  kind: "derivation" | "user_provided" | "origin_row";
  derivation?: string;
  originTable?: string;
  originId?: string;
  sourceEventIds?: string[];
  observationCount?: number;
}

export interface RememberControls {
  /** Provenance is returned inline in `source`; true means it is available. */
  viewSource: boolean;
  correct: { supported: boolean; endpoint: string; note?: string };
  forget: { supported: boolean; endpoint: string; behavior: ForgetBehavior };
  /** Owner-only surface: every item is private to the owner here. */
  visibility: string;
}

export interface RememberItem {
  /** Stable client id for the item. */
  id: string;
  group: RememberGroup;
  /** Human label for the group/kind. */
  label: string;
  title: string;
  detail?: string;
  /** True when Portava INFERRED this rather than being told it. */
  isInferred: boolean;
  inferredNote?: string;
  visibility: string;
  source: RememberSource;
  /** Durable suppression key (namespaced so source rows never collide with
   * derived-memory subjects). */
  subjectType: string;
  subjectId: string;
  memoryType: string | null;
  /**
   * When this memory/content is "about" in wall-clock terms — the visit/save/
   * earn/create/trip date. Additive, optional: §12 does not use it, but §5
   * (Personal Recaps / On This Day) windows and anniversary-matches on it. ISO
   * timestamptz string or undefined when the source row has no usable date.
   */
  occurredAt?: string;
  controls: RememberControls;
}

export interface RememberGroupBlock {
  group: RememberGroup;
  label: string;
  /** Owner-facing note: what this group is, and (for inferred) the caveat. */
  description: string;
  items: RememberItem[]; /** "unavailable": a read behind this group failed, so it may be incomplete — never read it as "nothing here" (tm-followups WP-12). */ availability: "ok" | "unavailable";
}

export interface RememberSurface {
  ownerId: string;
  visibility: "owner_only";
  groups: RememberGroupBlock[];
  /** Counts to make the deny boundary observable to the caller/tests. */
  totals: { surfaced: number; suppressed: number };
  notes: string[]; /** Groups whose read failed (each also marked on its block). Empty when every read answered. */ unavailable: RememberGroup[];
}

const FORGET_ENDPOINT = "/compass/me/passport/remembers/forget";
const CORRECT_ENDPOINT = "/compass/me/passport/remembers/correct";

/** Suppression keys the user has set (forget/hide), plus suppressed projection ids. */
export interface SuppressionSet {
  keys: Set<string>;
  projectionIds: Set<string>;
}

function keyOf(subjectType: string | null | undefined, subjectId: string | null | undefined): string {
  return `${subjectType ?? ""}::${subjectId ?? ""}`;
}

/**
 * Load the caller's forget/hide suppressions. 'incorrect' is deliberately NOT
 * treated as a view-suppression here: it suppresses DERIVED memory inside the
 * SQL read (where a wrong inference must stop surfacing), but on user-created
 * source content "correct" is an annotation, not a hide.
 */
export async function loadSuppressions(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<SuppressionSet> {
  const set: SuppressionSet = { keys: new Set(), projectionIds: new Set() };
  try {
    const { data, error } = await client
      .from("memory_feedback")
      .select("kind, subject_type, subject_id, projection_id")
      .eq("user_id", userId);
    if (error) { failures?.set("suppressions", readErr(error)); return set; } if (!Array.isArray(data)) return set;
    for (const row of data as Array<Record<string, unknown>>) {
      const kind = String(row.kind ?? "");
      if (kind !== "forget" && kind !== "hide") continue;
      if (row.subject_id != null) {
        set.keys.add(keyOf(row.subject_type as string, row.subject_id as string));
      }
      if (row.projection_id != null) set.projectionIds.add(String(row.projection_id));
    }
  } catch (err) { failures?.set("suppressions", readErr(err));
    // A caller that passes `failures` learns the set is unchecked (the surface then
    // withholds source groups); the SQL read already excludes suppressed derived
    // memory, so a forgotten derived item cannot leak even if this TS gate is empty.
  }
  return set;
}

export function isSuppressed(item: RememberItem, sup: SuppressionSet): boolean {
  if (sup.keys.has(keyOf(item.subjectType, item.subjectId))) return true;
  // Derived items carry their projection id as the client id.
  if (item.group === "derived_memory" && sup.projectionIds.has(item.id)) return true;
  return false;
}

// Sensitive inferred-trait categories. The SQL read (2213) already excludes
// these fail-closed; this mirror is the TS half of a defence-in-depth gate, and
// the thing the CI unit tests can observe without a live DB.
const SENSITIVE_CATEGORY_RE =
  /(health|medical|illness|disease|mental|therapy|psych|sexual|lgbt|\bgay\b|lesbian|queer|\bbi\b|trans|religio|church|mosque|temple|islam|christ|jewish|\bjew\b|hindu|buddhis|ethnic|\brace\b|racial|politic|election|abortion|\bincome\b|salary|\bdebt\b|bankrupt|financ|pregnan|disab|addict|hiv)/i;

/**
 * DEFENCE-IN-DEPTH deny gate over a derived-memory row. The authoritative gate
 * is the SQL function; this is a second, independent check so that a row which
 * should never have been returned (a regressed SQL filter, a hand-written test
 * fixture, a future caller) is still dropped before it reaches the owner. It is
 * fail-closed: anything it is unsure about, it excludes.
 */
export function derivedRowIsAllowed(r: Record<string, unknown>): boolean {
  const state = r.state == null ? "active" : String(r.state);
  if (state !== "active") return false;                       // decayed/hidden/forgotten/retracted
  if (String(r.sensitivity ?? "normal") === "sensitive") return false; // §19 sensitive
  const validTo = r.valid_to == null ? null : new Date(String(r.valid_to));
  if (validTo && validTo.getTime() <= Date.now()) return false;        // expired
  const isInferred = Boolean(r.is_inferred) || String(r.subject_type ?? "") === "inferred_interest";
  if (isInferred) {
    const hay = `${String(r.subject_id ?? "")} ${String(r.content ?? "")}`;
    if (SENSITIVE_CATEGORY_RE.test(hay)) return false;        // sensitive-category inference
  }
  return true;
}

// ── Group 1: derived memory (the SQL-filtered core) ──────────────────────────
/**
 * Map ONE derived-memory row (as memory_remembers_for_user / its windowed
 * delegate memory_recaps_for_user return it) to a RememberItem, applying the
 * defence-in-depth deny gate. Returns null for a row that must not be shown.
 *
 * Exported so §5 (Personal Recaps) consumes derived memory through the SAME
 * mapping and the SAME deny gate as §12 — the label, the inferred caveat and the
 * controls are defined in exactly one place.
 */
export function mapDerivedRow(r: Record<string, unknown>): RememberItem | null {
  if (!derivedRowIsAllowed(r)) return null; // defence in depth over the SQL deny gate
  const isInferred = Boolean(r.is_inferred);
  const memoryType = (r.memory_type as string) ?? null;
  const subjectType = (r.subject_type as string) ?? "";
  const subjectId = (r.subject_id as string) ?? "";
  const obs = Number(r.observation_count ?? 0);
  return {
    id: String(r.id ?? keyOf(subjectType, subjectId)),
    group: "derived_memory",
    label: isInferred ? "Inferred preference" : labelForMemoryType(memoryType),
    title: String(r.content ?? ""),
    detail: undefined,
    isInferred,
    inferredNote: isInferred
      ? `Rumazi inferred this from your activity${obs > 0 ? ` (${obs} observation${obs === 1 ? "" : "s"})` : ""}. It is a guess, not something you told us.`
      : undefined,
    visibility: String(r.visibility ?? "private"),
    source: {
      kind: "derivation",
      derivation: (r.derivation as string) ?? undefined,
      sourceEventIds: Array.isArray(r.source_event_ids) ? (r.source_event_ids as string[]) : undefined,
      observationCount: isInferred ? obs : undefined,
    },
    subjectType,
    subjectId,
    memoryType,
    // Derived memory's "when" is when it was last supported by activity, else
    // when it became valid. §5 windows/anniversary-matches recaps on this.
    occurredAt: isoOrUndefined(r.last_supported_at ?? r.valid_from),
    controls: {
      viewSource: true,
      correct: {
        supported: true,
        endpoint: CORRECT_ENDPOINT,
        note: isInferred
          ? "Tell Rumazi the right value; the inferred one stops showing and will not be re-derived."
          : "Record that this is wrong; it stops showing and will not be re-derived.",
      },
      forget: { supported: true, endpoint: FORGET_ENDPOINT, behavior: "suppress_no_regen" },
      visibility: String(r.visibility ?? "private"),
    },
  };
}

export async function buildDerivedMemory(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const { data, error } = await client.rpc("memory_remembers_for_user", { p_user_id: userId });
  if (error) { failures?.set("derived_memory", readErr(error)); return []; } if (!Array.isArray(data)) return [];
  const out: RememberItem[] = [];
  for (const r of data as Array<Record<string, unknown>>) {
    const item = mapDerivedRow(r);
    if (item) out.push(item);
  }
  return out;
}

function labelForMemoryType(t: string | null): string {
  switch (t) {
    case "episodic": return "Place you visited";
    case "place": return "Place memory";
    case "social": return "Person you know";
    case "semantic": return "Preference";
    case "intent": return "Recent intent";
    default: return "Memory";
  }
}

// ── Group 2: profile facts (user-provided) ───────────────────────────────────
export async function buildProfileFacts(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const { data, error } = await client
    .from("profiles")
    .select("home_city, home_country, display_name, bio")
    .eq("id", userId)
    .maybeSingle();
  if (error) { failures?.set("profile", readErr(error)); return []; } if (!data) return [];
  const p = data as Record<string, unknown>;
  const items: RememberItem[] = [];
  const push = (field: string, title: string, value: unknown) => {
    if (value == null || String(value).trim() === "") return;
    items.push(
      userProvidedItem({
        group: "profile",
        label: "Profile fact",
        title,
        detail: String(value),
        subjectType: "passport:profile",
        subjectId: field,
        originTable: "profiles",
        originId: userId,
        // Profile fields are edited in the normal profile editor; Correct here
        // points there rather than recording a memory correction.
        correctNote: "Edit this in your profile settings.",
        correctSupported: false,
        visibility: "private",
      }),
    );
  };
  const homeParts = [p.home_city, p.home_country].filter((v) => v != null && String(v).trim() !== "");
  if (homeParts.length > 0) push("home_base", "Home base", homeParts.join(", "));
  push("display_name", "Display name", p.display_name);
  push("bio", "Bio", p.bio);
  return items;
}

// ── Group 3: preferences (interests / travel styles) ─────────────────────────
export async function buildPreferences(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  let interests: string[] = [];
  let styles: string[] = [], chosen: CompassChoices = DEFAULT_CHOICES;
  try {
    const { data, error } = await client
      .from("compass_user_preferences")
      .select("interests, " + CHOICE_COLUMNS)
      .eq("user_id", userId)
      .maybeSingle(); if (error) throw error;
    const c = (data ?? {}) as unknown as Record<string, unknown>;
    interests = arr(c.interests);
    chosen = parseCompassChoices(c);
  } catch (err) { failures?.set("preferences", readErr(err)); /* fall through to profile fallback */ }
  {
    try {
      const { data, error } = await client
        .from("profiles")
        .select("interests, travel_styles")
        .eq("id", userId)
        .maybeSingle(); if (error) throw error;
      const c = (data ?? {}) as Record<string, unknown>;
      if (interests.length === 0 && chosen.travelStyles.length === 0) interests = arr(c.interests);
      styles = arr(c.travel_styles); // the profile's and the chosen ones together, as the ranking and the page have them
    } catch (err) { failures?.set("preferences", readErr(err)); } styles = arr(travelStylesInUse(styles, chosen));
  }
  const items: RememberItem[] = [];
  for (const v of interests) {
    items.push(userProvidedItem({
      group: "preferences", label: "Interest", title: v,
      subjectType: "passport:interest", subjectId: v,
      originTable: "compass_user_preferences", originId: userId,
      correctSupported: false, correctNote: "Edit your interests in Compass settings.",
      visibility: "private",
    }));
  }
  for (const v of styles) {
    items.push(userProvidedItem({
      group: "preferences", label: "Travel style", title: v,
      subjectType: "passport:travel_style", subjectId: v,
      originTable: "compass_user_preferences", originId: userId,
      correctSupported: false, correctNote: "Edit your travel styles in Compass settings.",
      visibility: "private",
    }));
  }
  return items;
}

function arr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim() !== "") : [];
}

// ── Group 4: saved content (places / Memories / Postcards / Stamps / trips) ──
const SOURCE_LIMIT = 50;

export async function buildSavedContent(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const items: RememberItem[] = [];

  // Saved places. No status/tombstone column exists on saved_places.
  await safe(async () => {
    const { data, error } = await client
      .from("saved_places")
      .select("id, place_id, saved_at")
      .eq("user_id", userId)
      .order("saved_at", { ascending: false })
      .limit(SOURCE_LIMIT); if (error) throw error;
    for (const r of asRows(data)) {
      items.push(originItem({
        group: "saved_content", label: "Saved place",
        title: `Saved place ${r.place_id ?? r.id}`,
        subjectType: "passport:saved_place", subjectId: String(r.id),
        originTable: "saved_places", originId: String(r.id),
        visibility: "private",
        occurredAt: isoOrUndefined(r.saved_at),
      }));
    }
  }, failures, "saved_content");

  // User-created Memories (the scrapbook parent). Exclude deleted/removed states.
  await safe(async () => {
    const { data, error } = await client
      .from("memories")
      .select("id, title, caption, state, visibility, created_at")
      .eq("owner_id", userId)
      .order("created_at", { ascending: false })
      .limit(SOURCE_LIMIT); if (error) throw error;
    for (const r of asRows(data)) {
      const state = String(r.state ?? "");
      if (state === "deleted" || state === "removed" || state === "hidden") continue;
      items.push(originItem({
        group: "saved_content", label: "Memory",
        title: String(r.title ?? r.caption ?? "Memory"),
        detail: r.title ? (r.caption ? String(r.caption) : undefined) : undefined,
        subjectType: "passport:memory", subjectId: String(r.id),
        originTable: "memories", originId: String(r.id),
        visibility: String(r.visibility ?? "private"),
        occurredAt: isoOrUndefined(r.created_at),
      }));
    }
  }, failures, "saved_content");

  // Postcards. Only the owner's own, moderation-active, non-tombstoned rows.
  await safe(async () => {
    const { data, error } = await client
      .from("passport_postcards")
      .select("id, post_id, note, status, visibility, deleted_at, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(SOURCE_LIMIT); if (error) throw error; const words = await postTexts(client, asRows(data).map((r) => r.post_id)); if (words.unread) throw new Error("the posts of the postcards could not be read"); // the words are the post's, not the copy's (lib/postcardRelease)
    for (const r of asPostSays(asRows(data), words.says)) {
      if (String(r.status ?? "") !== "active") continue; // hidden/reported/deleted excluded
      if (r.deleted_at != null) continue;                 // tombstoned excluded
      items.push(originItem({
        group: "saved_content", label: "Postcard",
        title: String(r.caption || r.note || "Postcard"),
        subjectType: "passport:postcard", subjectId: String(r.id),
        originTable: "passport_postcards", originId: String(r.id),
        visibility: String(r.visibility ?? "private"),
        occurredAt: isoOrUndefined(r.created_at),
      }));
    }
  }, failures, "saved_content");

  // Earned stamps (v2). Exclude revoked.
  await safe(async () => {
    const { data, error } = await client
      .from("user_stamps")
      .select("id, stamp_definition_id, earned_at, visibility, is_revoked, display_on_passport")
      .eq("user_id", userId)
      .order("earned_at", { ascending: false })
      .limit(SOURCE_LIMIT); if (error) throw error;
    for (const r of asRows(data)) {
      if (r.is_revoked === true) continue;
      items.push(originItem({
        group: "saved_content", label: "Stamp",
        title: `Stamp ${r.stamp_definition_id ?? r.id}`,
        subjectType: "passport:stamp", subjectId: String(r.id),
        originTable: "user_stamps", originId: String(r.id),
        visibility: String(r.visibility ?? "private"),
        occurredAt: isoOrUndefined(r.earned_at),
      }));
    }
  }, failures, "saved_content");

  // Trips the owner created. Exclude cancelled/archived.
  await safe(async () => {
    // CT-02: the owner's trips come from Trips' typed trip-row projection (newest id
    // first, capped as before), not a raw `trips` read; every row's §19.1 envelope
    // must be accepted. Unavailable or refused throws, so `safe` records the group
    // as unavailable rather than serving an empty list of trips.
    const owned = acceptedTripRows(await buildTripCompassOwnedTripsProjection(client, userId, { order: "id_desc", limit: SOURCE_LIMIT }));
    if (owned === null) throw new Error("trips could not be read");
    for (const r of owned) {
      const status = String(r.status ?? "");
      if (status === "cancelled" || status === "archived") continue;
      items.push(originItem({
        group: "saved_content", label: "Trip",
        title: String(r.title ?? r.destinationCity ?? "Trip"),
        detail: r.destinationCity ? String(r.destinationCity) : undefined,
        subjectType: "passport:trip", subjectId: String(r.id),
        originTable: "trips", originId: String(r.id),
        visibility: String(r.visibility ?? "private"),
        // A trip's anniversary is when it BEGAN; fall back to when it was created.
        occurredAt: isoOrUndefined(r.startDate ?? r.createdAt),
      }));
    }
  }, failures, "saved_content");

  return items;
}

// ── Group 5: explicitly saved Compass memories ───────────────────────────────
// compass_memories via the existing service store. Owner-scoped; shape varies,
// so read defensively.
export async function buildSavedCompassMemories(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const items: RememberItem[] = [];
  await safe(async () => {
    const { data, error } = await client
      .from("compass_memories")
      .select("id, content, category, scope, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(SOURCE_LIMIT);
    if (error) throw error;
    for (const r of asRows(data)) {
      items.push(originItem({
        group: "saved_compass_memory", label: "Saved Compass memory",
        title: String(r.content ?? "Compass memory"),
        detail: r.category ? String(r.category) : undefined,
        subjectType: "passport:compass_memory", subjectId: String(r.id),
        originTable: "compass_memories", originId: String(r.id),
        visibility: "private",
        // These have a dedicated editor (PATCH/DELETE /compass/me/memories/:id).
        correctSupported: false,
        correctNote: "Edit or delete this saved memory in Compass.",
        occurredAt: isoOrUndefined(r.created_at),
      }));
    }
  }, failures, "saved_compass_memory");
  return items;
}

// ── Group 6: consented Shared Moments (involving other people) ───────────────

/**
 * A shared moment's disclosure label for the §12 transparency view.
 *
 * `shared_moments` has no `visibility` column; `join_policy` is the column that
 * says who may be in the moment, and BOTH of its permitted values
 * (`invite_only`, `approval_required`) mean participants-only. Anything else —
 * including a null — reports as "private", the more private of the two, so a
 * future policy value can never read as more open than it is.
 */
export function sharedMomentVisibility(joinPolicy: unknown): string {
  const p = typeof joinPolicy === "string" ? joinPolicy : "";
  return p === "invite_only" || p === "approval_required" ? "participants_only" : "private";
}

// ONLY moments the caller has ACCEPTED membership in, and that are active. That
// accepted membership IS the recorded consent. We surface the moment's own
// title only — never another participant's private contribution.
export async function buildSharedMoments(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const items: RememberItem[] = [];
  await safe(async () => {
    const { data: memberships, error: membershipsErr } = await client
      .from("shared_moment_memberships")
      .select("moment_id, status")
      .eq("user_id", userId)
      .eq("status", "accepted"); // consent gate
    if (membershipsErr) throw membershipsErr;
    // The recorded consent is an ACCEPTED membership. Build the allow-set in TS so
    // the gate holds even if the moments query returns more than we asked for —
    // never trust the row set alone to enforce consent.
    const consented = new Set(
      asRows(memberships)
        .filter((m) => String(m.status ?? "") === "accepted" && m.moment_id != null)
        .map((m) => String(m.moment_id)),
    );
    if (consented.size === 0) return;
    const { data: moments, error: momentsErr } = await client
      .from("shared_moments")
      // `visibility` is NOT a column of shared_moments — the table's audience
      // control is `join_policy` (invite_only | approval_required), and its
      // lifecycle control is `status` (active | archived). Selecting a column
      // that does not exist fails the WHOLE read with 42703, so `moments` was
      // always undefined and the shared-moment group of "What Portava
      // Remembers" has never rendered a single row, even for a user with
      // accepted memberships.
      .select("id, owner_id, title, status, join_policy, archived_at, created_at")
      .in("id", Array.from(consented))
      .limit(SOURCE_LIMIT);
    if (momentsErr) throw momentsErr; const blocked = await fetchBlockedSet(client, userId); if (blocked === null) throw new Error("the block list was not read");
    for (const r of asRows(moments)) {
      if (!consented.has(String(r.id)) || blocked.has(String(r.owner_id))) continue; // consent gate (defence in depth); its page is closed across a block
      if (String(r.status ?? "") !== "active") continue; // archived excluded
      if (r.archived_at != null) continue;
      items.push(originItem({
        group: "shared_moment", label: "Shared Moment",
        title: String(r.title ?? "Shared Moment"),
        subjectType: "passport:shared_moment", subjectId: String(r.id),
        originTable: "shared_moments", originId: String(r.id),
        // The moment involves other people; shown to this owner only because
        // they consented (accepted). A shared moment is never public — both
        // join policies are participants-only — and anything unrecognised
        // reports as the MORE private value, never less.
        visibility: sharedMomentVisibility(r.join_policy),
        correctSupported: false,
        correctNote: "Manage this in Shared Moments.",
        occurredAt: isoOrUndefined(r.created_at),
      }));
    }
  }, failures, "shared_moment");
  return items;
}

// ── Group 7: current availability settings (owner-only) ──────────────────────
export async function buildAvailability(
  client: SupabaseClient,
  userId: string, failures?: RememberReadFailures,
): Promise<RememberItem[]> {
  const items: RememberItem[] = [];
  await safe(async () => {
    const { data, error } = await client
      .from("user_availability")
      .select("open_to_meet, strict_mode, weekly_days, updated_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return;
    const a = data as Record<string, unknown>;
    items.push(userProvidedItem({
      group: "availability", label: "Availability",
      title: a.open_to_meet ? "Open to meet" : "Not currently open to meet",
      detail: a.strict_mode ? "Strict mode on" : undefined,
      subjectType: "passport:availability", subjectId: "settings",
      originTable: "user_availability", originId: userId,
      correctSupported: false, correctNote: "Change this in your availability settings.",
      visibility: "private",
    }));
  }, failures, "availability");
  return items;
}

// ── Item constructors ────────────────────────────────────────────────────────
function userProvidedItem(o: {
  group: RememberGroup; label: string; title: string; detail?: string;
  subjectType: string; subjectId: string; originTable: string; originId: string;
  correctSupported: boolean; correctNote?: string; visibility: string; occurredAt?: string;
}): RememberItem {
  return {
    id: `${o.subjectType}:${o.subjectId}`,
    group: o.group, label: o.label, title: o.title, detail: o.detail,
    isInferred: false,
    visibility: o.visibility,
    source: { kind: "user_provided", originTable: o.originTable, originId: o.originId },
    subjectType: o.subjectType, subjectId: o.subjectId, memoryType: null,
    occurredAt: o.occurredAt,
    controls: {
      viewSource: true,
      correct: { supported: o.correctSupported, endpoint: CORRECT_ENDPOINT, note: o.correctNote },
      forget: { supported: true, endpoint: FORGET_ENDPOINT, behavior: "suppress_from_view" },
      visibility: o.visibility,
    },
  };
}

function originItem(o: {
  group: RememberGroup; label: string; title: string; detail?: string;
  subjectType: string; subjectId: string; originTable: string; originId: string;
  visibility: string; correctSupported?: boolean; correctNote?: string; occurredAt?: string;
}): RememberItem {
  return {
    id: `${o.subjectType}:${o.subjectId}`,
    group: o.group, label: o.label, title: o.title, detail: o.detail,
    isInferred: false,
    visibility: o.visibility,
    source: { kind: "origin_row", originTable: o.originTable, originId: o.originId },
    subjectType: o.subjectType, subjectId: o.subjectId, memoryType: null,
    occurredAt: o.occurredAt,
    controls: {
      viewSource: true,
      correct: {
        supported: o.correctSupported ?? false,
        endpoint: CORRECT_ENDPOINT,
        note: o.correctNote ?? "This is content you created; edit it where you made it.",
      },
      forget: { supported: true, endpoint: FORGET_ENDPOINT, behavior: "suppress_from_view" },
      visibility: o.visibility,
    },
  };
}

/**
 * Run one source read. A single group's read error must not sink the surface —
 * but it must not pass for an empty group either: with a `failures` sink the
 * failure is recorded against `group`, and the surface reports that group
 * "unavailable" (tm-followups WP-12). Without a sink it degrades as before.
 */
async function safe(fn: () => Promise<void>, failures?: RememberReadFailures, group?: RememberGroup): Promise<void> {
  try { await fn(); } catch (err) { if (failures && group) failures.set(group, readErr(err)); }
}

function asRows(data: unknown): Array<Record<string, unknown>> {
  return Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
}

/** Normalise a DB date/timestamp cell to an ISO string, or undefined if unusable. */
function isoOrUndefined(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).trim();
  if (s === "") return undefined;
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? undefined : s;
}

const GROUP_DESCRIPTIONS: Record<RememberGroup, string> = {
  derived_memory: "Memory Rumazi derived from what you've done — places you visited, saved, and people you know. Inferred items are clearly marked.",
  profile: "Facts you gave Rumazi about yourself.",
  preferences: "Interests and travel styles you told Rumazi.",
  saved_content: "Things you saved or created — places, Memories, Postcards, stamps, and trips.",
  saved_compass_memory: "Memories you explicitly asked Compass to remember.",
  shared_moment: "Shared Moments you joined. Shown here only because you accepted them.",
  availability: "Your current availability settings. Visible only to you here.",
};

const GROUP_ORDER: RememberGroup[] = [
  "profile", "preferences", "derived_memory", "saved_content",
  "saved_compass_memory", "shared_moment", "availability",
];

const GROUP_LABELS: Record<RememberGroup, string> = {
  derived_memory: "What Rumazi figured out",
  profile: "About you",
  preferences: "Your interests",
  saved_content: "Saved & created",
  saved_compass_memory: "Saved Compass memories",
  shared_moment: "Shared Moments",
  availability: "Availability",
};

/**
 * Assemble the full owner-only surface. Applies the uniform suppression filter
 * across every group and reports how many items were suppressed.
 */
export async function buildRememberSurface(
  client: SupabaseClient,
  userId: string,
  opts: { onReadFailure?: (source: string, reason: string) => void } = {},
): Promise<RememberSurface> {
  const failures: RememberReadFailures = new Map();
  const [sup, derived, profile, prefs, saved, compassMem, moments, avail] = await Promise.all([
    loadSuppressions(client, userId, failures),
    buildDerivedMemory(client, userId, failures),
    buildProfileFacts(client, userId, failures),
    buildPreferences(client, userId, failures),
    buildSavedContent(client, userId, failures),
    buildSavedCompassMemories(client, userId, failures),
    buildSharedMoments(client, userId, failures),
    buildAvailability(client, userId, failures),
  ]);
  for (const [source, reason] of failures) opts.onReadFailure?.(source, reason);

  // An unreadable suppression set means Forget cannot be honoured for the
  // groups the TS gate governs: an item the owner forgot would come back on
  // screen. Those groups are WITHHELD and reported unavailable. Derived memory
  // is suppressed inside its SQL read (2213), so it is unaffected.
  const unavailable = new Set<RememberGroup>();
  for (const g of GROUP_ORDER) if (failures.has(g)) unavailable.add(g);
  if (failures.has("suppressions")) {
    for (const g of GROUP_ORDER) if (g !== "derived_memory") unavailable.add(g);
  }

  const byGroup: Record<RememberGroup, RememberItem[]> = {
    derived_memory: derived,
    profile,
    preferences: prefs,
    saved_content: saved,
    saved_compass_memory: compassMem,
    shared_moment: moments,
    availability: avail,
  };

  let surfaced = 0;
  let suppressed = 0;
  const groups: RememberGroupBlock[] = [];
  for (const g of GROUP_ORDER) {
    const kept: RememberItem[] = [];
    const withheld = failures.has("suppressions") && g !== "derived_memory";
    for (const item of withheld ? [] : byGroup[g]) {
      if (isSuppressed(item, sup)) { suppressed += 1; continue; }
      kept.push(item);
    }
    surfaced += kept.length;
    groups.push({
      group: g,
      label: GROUP_LABELS[g],
      description: GROUP_DESCRIPTIONS[g],
      items: kept,
      availability: unavailable.has(g) ? "unavailable" : "ok",
    });
  }

  return {
    ownerId: userId,
    visibility: "owner_only",
    groups,
    totals: { surfaced, suppressed },
    notes: [
      "This view is private to you and is never shown on your public Passport.",
      "Raw location trails, trust/safety signals, and sensitive inferences are never shown here.",
      "Forget removes an item from this view; for things you created it never deletes the original.",
      ...(unavailable.size > 0 ? ["Some of what Rumazi remembers could not be loaded right now. Those sections are marked unavailable — they are not empty."] : []),
    ],
    unavailable: GROUP_ORDER.filter((g) => unavailable.has(g)),
  };
}

// ── Read-failure reporting (tm-followups WP-12) ──────────────────────────────
// Appended at the foot so the lines the censuses cite above keep their numbers.

/**
 * Which source reads failed during one surface build: a group name (or
 * "suppressions") → the database's reason. Passed down to each builder as an
 * optional sink; a builder called without it behaves exactly as before.
 */
export type RememberReadFailures = Map<string, string>;

/** A short, loggable reason for a failed read: the PostgREST/PG code and message. */
export function readErr(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = e && typeof e.code === "string" ? e.code : "";
  const message = e && typeof e.message === "string" ? e.message : String(err);
  return code ? `${code}: ${message}` : message;
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { CHOICE_COLUMNS, DEFAULT_CHOICES, parseCompassChoices, travelStylesInUse, type CompassChoices } from "../lib/compassChoices.js";
