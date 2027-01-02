/**
 * StampAwardEngine
 *
 * Server-side only. Never trust client-supplied eligibility.
 *
 * awardStamp       — idempotent award via (user_id:def_id:source_type:source_id) key
 * revokeStamp      — sets is_revoked + writes required audit event (fails if audit write fails)
 * restoreStamp     — clears is_revoked + writes required audit event (fails if audit write fails)
 * checkEligibility — dry-run without inserting
 * recalculateForUser — idempotent re-sync: ensures user_stamps match stamp_award_events
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Logger } from "pino"; import { errorText } from "../../lib/logger.js";
import { resolveOrEnqueue, resolveOrEnqueueForDefinition } from "../../lib/stamps/StampCatalogService.js";
import { tripHasEnded } from "../../domain/trips/invariants/tripStatus.js";
import { readTripPresenceEvidence } from "./tripCompletionPresence.js";
import { countryCodeFromName, resolveCountry } from "../../lib/stamps/countryLookup.js";
import { resolveCountryWithGeocoding } from "../../lib/stamps/countryGeocoder.js";
import { criteriaGate } from "../../lib/stamps/criteria/index.js";
import { PushRetryQueue, pushWantedNow, PUSH_USEFUL_FOR_MS } from "../../lib/pushRetryQueue.js"; import { allowanceOutcome, directDeliveryKey, giveBackUnanswered, settleAllowance, takeAllowance } from "../../lib/notificationAllowance.js";
import { isFlagEnabled } from "../../lib/featureFlags.js";
import { recordPassportEvent } from "../../lib/passportTelemetry.js";
import { recordStampVerifiedTrustEvent } from "../trust/TrustEventService.js";
import { isPresenceStamp } from "./nonPresenceStampAwards.js";

import { achievementSourceVerification } from "./stampPresenceView.js"; import { newStampVisibility } from "./stampDefaultVisibility.js";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AwardInput {
  userId: string;
  definitionSlug: string;
  sourceType?: string;
  sourceId?: string;
  city?: string;
  country?: string;
  lat?: number;
  lng?: number;
  metadata?: Record<string, unknown>;
  awardReason?: string;
  adminId?: string;
  /**
   * Context metrics for the criteria engine (Wave 3): ground-truth values for
   * THIS action that can't be aggregated from tables (e.g. trip_member_count,
   * is_solo_trip). Ignored unless the definition has authored criteria and the
   * criteria engine flag is on. Optional — DB metrics resolve without it.
   */
  criteriaContext?: Record<string, number | boolean>;
}

export interface AwardResult {
  awarded: boolean;
  reason: string;
  userStampId?: string;
  /**
   * Set on a fresh award only. Whether the definition is evidence of presence
   * (isPresenceStamp, OD-1012-STAMP-1). When false the engine stored no place
   * and fired no STAMP_VERIFIED, whatever the caller passed.
   */
  evidencesPresence?: boolean;
  /** Set on a fresh award only: stamp_definitions.name, for achievement wording. */
  definitionName?: string | null;
}

export interface EligibilityResult {
  eligible: boolean;
  reason: string;
  definition?: Record<string, unknown>;
}

export type StampLogger = Pick<Logger, "warn">;

// ── Source-state validation ───────────────────────────────────────────────────
// Checks that the triggering source entity is in an award-eligible state.
// Revoked/cancelled/draft source objects must be rejected.

//
// ⚠ EVERY literal below must be a real label of the corresponding Postgres
// enum, or the membership test can never fire and the guard silently passes an
// ineligible source through. The sets are the COMPLEMENT of the award-eligible
// states, derived from the enums in baseline/20260819_baseline_structure.sql:
//
//   trip_status  = draft | planning | upcoming | active | completed | cancelled | archived
//   post_status  = active | hidden | reported | deleted
//   event_state  = draft | open | full | waitlist | started | completed | cancelled | archived
//
// Before this was derived from the enums the sets carried three labels that no
// column can ever hold — `deleted` for trips and events, and `draft`/`removed`/
// `revoked` for posts — while omitting states that really are ineligible
// (`archived` trips and events; `hidden` and `reported` posts, which
// routes/posts.ts:1100 already documents as not-live content). Guarded by
// stampSourceStatusTruth.test.ts.
export const INVALID_TRIP_STATUSES  = new Set(["draft", "cancelled", "archived"]);
export const INVALID_POST_STATUSES  = new Set(["hidden", "reported", "deleted"]);
export const INVALID_EVENT_STATUSES = new Set(["draft", "cancelled", "archived"]);

async function validateSource(
  sc: SupabaseClient,
  sourceType: string,
  sourceId: string,
  definitionSlug: string,
  userId: string,
  claimedCountry?: string,
): Promise<{ valid: boolean; reason: string }> {
  const international = definitionSlug === "international_voyager";
  if (international && (sourceType !== "trips" || !sourceId || sourceId === "none")) {
    return { valid: false, reason: "trip_required" };
  }
  if (!sourceId || sourceId === "none") return { valid: true, reason: "no_source_required" };

  try {
    if (sourceType === "trips") {
      const { data, error } = await sc.from("trips")
        .select("status, end_date, timezone, destination_country")
        .eq("id", sourceId).maybeSingle();
      if (error) return { valid: false, reason: "source_unreadable" };
      if (!data) return { valid: false, reason: "source_not_found" };
      if (INVALID_TRIP_STATUSES.has(data.status)) {
        return { valid: false, reason: `source_invalid_status:${data.status}` };
      }
      if (international) {
        // Check the source itself, including for direct grants and eligibility previews.
        const trip = data;
        const destination = countryCodeFromName(trip.destination_country);
        if (!tripHasEnded(trip) || !destination || (claimedCountry && countryCodeFromName(claimedCountry) !== destination)) {
          return { valid: false, reason: "international_trip_required" };
        }
        const [profile, presence] = await Promise.all([
          sc.from("profiles").select("home_country").eq("id", userId).maybeSingle(),
          readTripPresenceEvidence(sc, sourceId, [userId]),
        ]);
        if (!presence.present.has(userId)) {
          return { valid: false, reason: presence.unreadable.length ? "presence_unreadable" : "trip_checkin_required" };
        }
        if (profile.error) return { valid: false, reason: "home_country_unreadable" };
        const home = countryCodeFromName(profile.data?.home_country);
        if (!home || home === destination) return { valid: false, reason: "international_trip_required" };
      }
    } else if (sourceType === "posts") {
      const { data } = await sc.from("posts").select("status, post_status").eq("id", sourceId).maybeSingle();
      if (!data) return { valid: false, reason: "source_not_found" }; if (["private", "canceled"].includes((data as any).post_status)) return { valid: false, reason: `source_invalid_status:${(data as any).post_status}` }; // taken down by a moderator (lib/postRejection.ts), or called off by its author
      if (INVALID_POST_STATUSES.has((data as any).status)) {
        return { valid: false, reason: `source_invalid_status:${(data as any).status}` };
      }
    } else if (sourceType === "events") {
      const { data } = await sc.from("events").select("state").eq("id", sourceId).maybeSingle();
      if (!data) return { valid: false, reason: "source_not_found" };
      if (INVALID_EVENT_STATUSES.has((data as any).state)) {
        return { valid: false, reason: `source_invalid_status:${(data as any).state}` };
      }
    }
    // Unknown source types (admin, system, recalculate, safe_return, rent_buddy)
    // pass through — their validation is caller-responsibility.
  } catch {
    // DB read failure → fail-closed (reject the award)
    return { valid: false, reason: "source_validation_failed" };
  }

  return { valid: true, reason: "ok" };
}

// ── Idempotency key ───────────────────────────────────────────────────────────

function buildIdempotencyKey(
  userId: string,
  definitionId: string,
  sourceType: string,
  sourceId: string,
): string {
  return `${userId}:${definitionId}:${sourceType}:${sourceId}`;
}

// ── Core award ────────────────────────────────────────────────────────────────

// `switch_unreadable` and `definition_unavailable` are the read-failure twins of
// `feature_disabled` and `definition_not_found`: the same fail-closed refusal
// (nothing is awarded), reported apart so a caller that monitors skips can tell
// an outage from an intentional off switch or a slug that does not exist.
const WARN_REASONS = new Set([
  "feature_disabled",
  "switch_unreadable",
  "definition_not_found",
  "definition_unavailable",
  "source_validation_failed",
  "source_unreadable",
  "home_country_unreadable",
  "presence_unreadable",
]);

async function _awardStampCore(
  sc: SupabaseClient,
  input: AwardInput,
): Promise<AwardResult> {
  // 0a. Fail-closed: stamp_system_v2_enabled must be explicitly true.
  // An absent row (migration not yet applied) is treated as disabled to avoid
  // crashing against non-existent tables. This mirrors the HTTP-router guard in
  // stamps.ts so that direct engine calls (e.g. awardTripCompletionStamps) are
  // also protected and cannot silently skip stamps.
  try {
    const { data: v2Flag, error: v2Err } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "stamp_system_v2_enabled")
      .maybeSingle();
    if (v2Err) {
      return { awarded: false, reason: "switch_unreadable" };
    }
    if (v2Flag?.enabled !== true) {
      return { awarded: false, reason: "feature_disabled" };
    }
  } catch {
    // DB unavailable — fail-closed: do not award
    return { awarded: false, reason: "switch_unreadable" };
  }

  // 0b. Global kill-switch: passport_stamps_enabled
  //
  // ABSENT ROW vs UNREADABLE TABLE. This is the one flag read in the tree whose
  // MISSING row means ON: stamps work out-of-box with no DB setup, and only an
  // explicit `enabled = false` row suppresses every award. That polarity is
  // deliberate and is kept.
  //
  // What was NOT deliberate is that supabase-js RESOLVES on a DB error, so
  // `const { data: flagRow } = await …` gave `flagRow === null` for the absent
  // row AND for a failed read — and `flagRow !== null && enabled === false`
  // read the failed read as ENABLED. A kill switch whose position cannot be
  // determined was reported as "not thrown", which is the single worst answer a
  // kill switch can give: an operator who set `enabled = false` to stop awards
  // during an incident had awards resume, durably, for the length of the blip.
  //
  // So: absent row → award proceeds (unchanged). Read ERROR → fail closed with
  // `switch_unreadable` (step 0a reports its unreadable switch the same way),
  // a warn-level skip like `feature_disabled` but distinguishable from an
  // operator's deliberate `enabled = false`. Nothing is awarded on an
  // unknown switch; an award skipped is retried by the next trigger, an award
  // wrongly granted is a durable row in someone's passport.
  try {
    const { data: flagRow, error: flagErr } = await sc
      .from("feature_flags")
      .select("enabled")
      .eq("flag", "passport_stamps_enabled")
      .maybeSingle();
    if (flagErr) {
      return { awarded: false, reason: "switch_unreadable" };
    }
    if (flagRow !== null && (flagRow as any).enabled === false) {
      return { awarded: false, reason: "feature_disabled" };
    }
  } catch {
    // Fail-closed: an unreadable kill switch is treated as thrown.
    return { awarded: false, reason: "switch_unreadable" };
  }

  const {
    userId,
    definitionSlug,
    sourceType = "system",
    sourceId = "none",
    metadata,
    awardReason,
    adminId,
  } = input;

  // OD-1012-STAMP-1/2 (owner, 2026-10-12): a planning or contribution stamp
  // "must not imply verified physical presence", "including generic/admin
  // award paths". This is the one line every path crosses — admin, internal
  // POST /stamps/award, the criteria engine, the route writers — so the place
  // is dropped HERE, before the country is derived from it (resolveCountry
  // below would otherwise rebuild a country from a stripped city). Fail closed:
  // only a slug in 2970's presence-TRUE list keeps a place. The achievement
  // itself is still awarded; the place stays where it is true (the trip, gem,
  // postcard row).
  const evidencesPresence = isPresenceStamp(definitionSlug);
  const city = evidencesPresence ? input.city : undefined;
  const rawCountry = evidencesPresence ? input.country : undefined;
  const lat = evidencesPresence ? input.lat : undefined;
  const lng = evidencesPresence ? input.lng : undefined;

  // Resolve real country info up front: if the caller passed only a city
  // (production trips often lack country), derive the country from a
  // well-known-city lookup so the stamp row and its canonical catalog key are
  // written with a *real* country code instead of "XX" or a spelling guess.
  const resolvedCountry = resolveCountry({ country: rawCountry, city });
  const country = rawCountry ?? resolvedCountry.country ?? undefined;

  // 1. Load definition
  const { data: def, error: defErr } = await sc
    .from("stamp_definitions")
    .select("id, slug, name, stamp_type, is_active, is_repeatable, max_awards_per_user, visibility_default, criteria_type, criteria")
    .eq("slug", definitionSlug)
    .maybeSingle();

  if (defErr) {
    // The catalog could not be read: fail closed, but not as "no such slug".
    return { awarded: false, reason: "definition_unavailable" };
  }
  if (!def) {
    return { awarded: false, reason: "definition_not_found" };
  }

  const definition = def as any;

  if (!definition.is_active) {
    return { awarded: false, reason: "definition_inactive" };
  }

  // 2. Validate source-object state (reject revoked/cancelled/draft sources)
  const sourceCheck = await validateSource(sc, sourceType, sourceId, definitionSlug, userId, rawCountry);
  if (!sourceCheck.valid) {
    return { awarded: false, reason: sourceCheck.reason };
  }

  // 2b. Criteria engine gate (Wave 3, additive + flag-gated). Only bites when
  // the definition has authored `criteria` AND stamp_criteria_engine_enabled
  // is on; otherwise a no-op (legacy hard-coded award sites remain authority).
  const gate = await criteriaGate(sc, userId, definition, { context: input.criteriaContext });
  if (gate.blocked) {
    return { awarded: false, reason: gate.reason ?? "criteria_not_met" };
  }

  const idemKey = buildIdempotencyKey(userId, definition.id, sourceType, sourceId);

  // 3. Check idempotency — has this exact event already been awarded?
  //
  // FAIL CLOSED. supabase-js RESOLVES on a database error, so discarding
  // `error` here made an unreadable stamp_award_events indistinguishable from
  // "this award has not happened yet" — and the code walked on toward awarding
  // it a second time.
  //
  // The unique index `stamp_award_events_idempotency_key_key` does stop a
  // duplicate landing, and that is a genuine backstop, not a reason to ignore
  // the error: a constraint bounds the damage, it does not make the CLASSIFICATION
  // correct. "The database could not answer" is not "there is no record", and
  // reporting it as `already_awarded` or as a fresh award are both false
  // statements about the user's passport.
  //
  // `eligibility_unavailable` is the same word checkEligibility already uses for
  // this exact fact, so the dry-run path and the write path cannot drift apart
  // in how they describe it.
  const { data: existingEvent, error: existingEventErr } = await sc
    .from("stamp_award_events")
    .select("id, status")
    .eq("idempotency_key", idemKey)
    .maybeSingle();
  if (existingEventErr) {
    return { awarded: false, reason: "eligibility_unavailable" };
  }

  // Recovery path: if the award event was committed but the user_stamp row is
  // missing (e.g. the DB went down between step 6 and step 7), skip directly to
  // the stamp insertion to heal the partial failure rather than returning
  // already_awarded with a missing passport row.
  //
  // For repeatable stamps we must match by (source_type, source_id) — not just
  // definition_id — so that an existing stamp from a different source does not
  // mask a missing stamp for this event's specific source.
  let skipToStampInsert = false;
  if (existingEvent && (existingEvent as any).status === "awarded") {
    const resolvedSourceId = sourceId !== "none" ? sourceId : null;
    // Match ANY stamp row for this event, revoked or not. The heal exists to
    // recover a PARTIAL failure (event committed, stamp insert crashed) — a
    // revoked row is not that: it means the stamp was fully awarded and then an
    // admin revoked it, so "healing" it would silently resurrect a revoked stamp.
    let stampQuery = sc
      .from("user_stamps")
      .select("id")
      .eq("user_id", userId)
      .eq("stamp_definition_id", definition.id)
      .eq("source_type", sourceType);

    // Use .is() for null comparisons; .eq() translates to = null which is always false in SQL.
    stampQuery = resolvedSourceId === null
      ? (stampQuery as any).is("source_id", null)
      : (stampQuery as any).eq("source_id", resolvedSourceId);

    // FAIL CLOSED. An unreadable user_stamps answered "no stamp row" and the
    // heal proceeded to INSERT one — so a read failure here manufactured a
    // second stamp for an award that already had one. This is the more
    // dangerous of the two: the heal path exists precisely because the award
    // event is already committed, so the code is primed to write.
    const { data: existingStampForEvent, error: existingStampForEventErr } =
      await (stampQuery as any).maybeSingle();
    if (existingStampForEventErr) {
      return { awarded: false, reason: "eligibility_unavailable" };
    }

    if (existingStampForEvent) {
      return { awarded: false, reason: "already_awarded" };
    }
    // Event row is committed but stamp row is missing — heal it.
    skipToStampInsert = true;
  }

  if (!skipToStampInsert) {
    // 4. For non-repeatable stamps: check if user already has one
    if (!definition.is_repeatable) {
      // FAIL CLOSED: an unreadable user_stamps read as "not earned yet" and a
      // NON-REPEATABLE stamp was awarded again.
      const { data: existingStamp, error: existingStampErr } = await sc
        .from("user_stamps")
        .select("id")
        .eq("user_id", userId)
        .eq("stamp_definition_id", definition.id)
        .eq("is_revoked", false)
        .maybeSingle();
      if (existingStampErr) {
        return { awarded: false, reason: "eligibility_unavailable" };
      }

      if (existingStamp) {
        return { awarded: false, reason: "already_earned" };
      }
    }

    // 5. For repeatable stamps: check max_awards_per_user cap
    if (definition.is_repeatable && definition.max_awards_per_user != null) {
      const { count } = await sc
        .from("user_stamps")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("stamp_definition_id", definition.id)
        .eq("is_revoked", false);

      if ((count ?? 0) >= definition.max_awards_per_user) {
        return { awarded: false, reason: "max_awards_reached" };
      }
    }

    // 6. Insert award event (with idempotency key)
    const { error: eventErr } = await sc.from("stamp_award_events").insert({
      user_id:             userId,
      stamp_definition_id: definition.id,
      source_type:         sourceType,
      source_id:           sourceId !== "none" ? sourceId : null,
      award_reason:        awardReason ?? null,
      criteria_snapshot:   metadata ?? null,
      idempotency_key:     idemKey,
      status:              "awarded",
      admin_id:            adminId ?? null,
    });

    if (eventErr) {
      // Concurrent insert hit the unique constraint — treat as already awarded
      if ((eventErr as any).code === "23505") {
        return { awarded: false, reason: "already_awarded" };
      }
      return { awarded: false, reason: `event_insert_failed: ${eventErr.message}` };
    }
  }

  // 7. Insert user_stamp row (with exponential-backoff retry for transient failures).
  // If the DB goes down after step 6 commits the award event, up to 3 attempts are
  // made before giving up. On the next call to awardStamp with the same input the
  // recovery path above (skipToStampInsert) will attempt the insert again, so no
  // stamp is permanently lost.
  const STAMP_INSERT_MAX_ATTEMPTS = 3; const visibility = await newStampVisibility(sc, userId, definition);
  let stampRow: any = null;
  let stampErr: any = null;
  for (let attempt = 0; attempt < STAMP_INSERT_MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      // Exponential backoff: 100 ms, 200 ms
      await new Promise<void>((r) => setTimeout(r, 100 * 2 ** (attempt - 1)));
    }
    const result = await sc
      .from("user_stamps")
      .insert({
        user_id:             userId,
        stamp_definition_id: definition.id,
        source_type:         sourceType,
        source_id:           sourceId !== "none" ? sourceId : null,
        city:                city ?? null,
        country:             country ?? null,
        lat:                 lat ?? null,
        lng:                 lng ?? null,
        metadata:            metadata ?? null,
        visibility,
        display_on_passport: true,
        is_revoked:          false,
        awarded_by_admin_id: adminId ?? null,
      })
      .select("id")
      .single();
    stampRow = result.data;
    stampErr = result.error;
    if (!stampErr) break;
    // Do not retry unique-constraint violations — not transient.
    if ((stampErr as any).code === "23505") break;
  }

  if (stampErr) {
    // Unique-constraint violation (user_stamps_live_award_unique, migration 2072):
    // a concurrent process already inserted this stamp.
    //  - In the recovery path this means the missing stamp was healed elsewhere.
    //  - In the fresh-award path it means a concurrent award of the same
    //    (user, definition, source) won the race — the stamp is already earned.
    if ((stampErr as any).code === "23505") {
      // user_stamps_live_once (4381): the person already holds this
      // non-repeatable stamp from ANOTHER source. This source's award event
      // (written above, or by an earlier attempt the heal path is retrying)
      // never became a stamp, so it is withdrawn rather than left claiming one.
      // A failed withdrawal is retried by the next call's heal path, which
      // lands here again.
      const constraintText = `${(stampErr as any).message ?? ""} ${(stampErr as any).details ?? ""}`;
      if (/user_stamps_live_once/.test(constraintText)) {
        // The trigger refuses under this name also when the stamp that is held
        // comes from THIS source: another process finished the same award
        // first. Then the record belongs to that stamp and stays. When it
        // cannot be read whose stamp it is, nothing is withdrawn.
        const held = await holdsStampFrom(sc, userId, definition.id, sourceType, sourceId);
        if (held === null) return { awarded: false, reason: "eligibility_unavailable" };
        if (held) return { awarded: false, reason: "already_awarded" };
        const { error: withdrawErr } = await sc
          .from("stamp_award_events")
          .delete()
          .eq("idempotency_key", idemKey)
          .eq("status", "awarded");
        if (withdrawErr) {
          console.error(JSON.stringify({
            event: "stamp.award.superseded_event_withdraw_failed",
            user_id: userId,
            definition_slug: definitionSlug,
            source_type: sourceType,
          }));
        }
        return { awarded: false, reason: "already_earned" };
      }
      return {
        awarded: false,
        reason: skipToStampInsert ? "already_awarded" : "already_earned",
      };
    }
    return { awarded: false, reason: `stamp_insert_failed: ${stampErr.message}` };
  }

  const newStampId = (stampRow as any).id;

  // 7b. Fire-and-forget: resolve universal catalog entry for this stamp location.
  // This never blocks the award or throws — any failure is logged and ignored.
  Promise.resolve().then(async () => {
    try {
      // Real ISO code only — never abbreviated from the country's spelling.
      // When the static lookup can't resolve the city, fall back to geocoding
      // (cached, rate-limited) so smaller cities also get a real code instead
      // of "XX". Geocoding failures still leave "XX" — never guessed.
      let countryCode = resolvedCountry.countryCode;
      let catalogCountry = country;
      if (countryCode === "XX" && (city || (lat != null && lng != null))) {
        const geocoded = await resolveCountryWithGeocoding({
          country: rawCountry, city, lat, lng,
        });
        if (geocoded.countryCode !== "XX") {
          countryCode    = geocoded.countryCode;
          catalogCountry = catalogCountry ?? geocoded.country ?? undefined;
          // Backfill the stamp row's country so ownership data matches.
          if (!country && geocoded.country) {
            await sc
              .from("user_stamps")
              .update({ country: geocoded.country })
              .eq("id", newStampId);
          }
        }
      }

      const displayName = city ?? catalogCountry ?? definitionSlug;
      // Use the definition's actual stamp_type column — never infer from slug.
      // Fall back to "city" only if the row somehow lacks the field.
      const defType: string = (definition as any).stamp_type ?? "city";

      let catalogEntry;
      if (!city && !catalogCountry) {
        // Location-less stamp (badge / social / safety / trip achievement):
        // resolve a definition-scoped catalog entry ("definition:{slug}") so
        // every award of this definition shares one entry and one artwork —
        // same behaviour as the reconciliation script.
        ({ catalogEntry } = await resolveOrEnqueueForDefinition(
          sc,
          { slug: definition.slug, name: definition.name ?? null, stamp_type: defType },
          `user_stamp:${newStampId}`,
        ));
      } else {
        ({ catalogEntry } = await resolveOrEnqueue(
          sc,
          {
            stampType:    defType,
            country:      catalogCountry ?? "Unknown",
            country_code: countryCode,
            city:         city ?? null,
            displayName,
          },
          defType,
          `user_stamp:${newStampId}`,
        ));
      }

      // Back-fill catalog_id on the newly inserted user_stamp row
      if (catalogEntry?.id) {
        await sc
          .from("user_stamps")
          .update({ catalog_id: catalogEntry.id })
          .eq("id", newStampId);

        console.log(JSON.stringify({
          event:      "stamp.award.catalog_linked",
          stamp_id:   newStampId,
          catalog_id: catalogEntry.id,
        }));
      }
    } catch (e: any) {
      console.error(JSON.stringify({
        event:    "stamp.award.catalog_link_failed",
        stamp_id: newStampId,
        error:    errorText(e),
      }));
    }
  }).catch(() => {});

  // 8. Update stamp_progress for repeatable stamps (fire-and-forget, non-fatal)
  if (definition.is_repeatable) {
    // Atomic DB-side increment (migration 2071) — the previous read-modify-write
    // lost increments under concurrency. Wrapped in a real Promise so .catch() is valid.
    Promise.resolve().then(async () => {
      const { error: rpcErr } = await sc.rpc("increment_stamp_progress", {
        p_user_id:        userId,
        p_definition_id:  definition.id,
      });
      if (!rpcErr) return;

      // PGRST202 = function not found (migration 2071 not applied yet).
      // Degrade to the legacy read-modify-write upsert so progress still moves.
      // Any OTHER RPC failure means a progress increment was silently lost —
      // log it before bailing so the gap is visible in ops, not invisible.
      if ((rpcErr as any).code !== "PGRST202") {
        console.error(JSON.stringify({
          event:         "stamp.progress.increment_rpc_failed",
          user_id:       userId,
          definition_id: definition.id,
          code:          (rpcErr as any).code ?? null,
          error:         errorText(rpcErr),
        }));
        return;
      }

      // supabase-js RESOLVES on a database error, so an unchecked `error` here
      // reads as "no progress row" — and the upsert below would then write
      // progress_count = 1 OVER a row that said 47. A read failure must not be
      // allowed to look like a fresh start; skip the increment instead. The
      // legitimate absence case (no row yet) still starts at 0.
      const { data: prog, error: progErr } = await sc
        .from("stamp_progress")
        .select("progress_count")
        .eq("user_id", userId)
        .eq("stamp_definition_id", definition.id)
        .maybeSingle();

      if (progErr) {
        console.error(JSON.stringify({
          event:         "stamp.progress.read_failed",
          user_id:       userId,
          definition_id: definition.id,
          code:          (progErr as any).code ?? null,
          error:         errorText(progErr),
          note:          "increment skipped — an unreadable current count must not be rewritten as 1",
        }));
        return;
      }

      const newCount = ((prog as any)?.progress_count ?? 0) + 1;

      await sc
        .from("stamp_progress")
        .upsert(
          {
            user_id:             userId,
            stamp_definition_id: definition.id,
            progress_count:      newCount,
            updated_at:          new Date().toISOString(),
          },
          { onConflict: "user_id,stamp_definition_id" },
        );
    }).catch(() => {});
  }

  // 9. Fire-and-forget: check stamp milestones (100 / 1,000 / 10,000).
  // Inserts a stamp_milestones row and sends a push notification when a new
  // threshold is crossed.  Never blocks the award — all errors are logged then
  // swallowed so a DB hiccup never prevents the stamp from being recorded.
  Promise.resolve().then(async () => {
    let activeLevel: number | undefined;
    try {
      const MILESTONE_LEVELS = [10000, 1000, 100] as const;

      // A failed count resolves with count = null, which `?? 0` turns into
      // "this user has zero stamps" — indistinguishable from the real thing.
      // That direction is safe (no milestone fires) but silent, and a silent
      // permanent miss is how a milestone gets skipped for ever: the next award
      // sees the higher total and `break`s at the already-recorded level below.
      const { count: totalCount, error: countErr } = await sc
        .from("user_stamps")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .eq("is_revoked", false);

      if (countErr) {
        console.error(JSON.stringify({
          event:   "stamp.milestone.count_failed",
          user_id: userId,
          code:    (countErr as any).code ?? null,
          error:   errorText(countErr),
          note:    "milestone check skipped — an unreadable count must not be read as zero stamps",
        }));
        return;
      }

      const total = totalCount ?? 0;

      for (const level of MILESTONE_LEVELS) {
        activeLevel = level;
        if (total < level) continue;

        // Check if this milestone was already recorded.
        // An unchecked `error` reads identically to "not recorded yet", which
        // sends the loop on to INSERT and push a milestone the user may already
        // have been congratulated for. "The table could not be read" is not
        // "this milestone is new" — stop rather than guess.
        const { data: existing, error: existingErr } = await sc
          .from("stamp_milestones")
          .select("user_id")
          .eq("user_id", userId)
          .eq("milestone_level", level)
          .maybeSingle();

        if (existingErr) {
          console.error(JSON.stringify({
            event:           "stamp.milestone.read_failed",
            user_id:         userId,
            milestone_level: level,
            code:            (existingErr as any).code ?? null,
            error:           errorText(existingErr),
            note:            "milestone check aborted — an unreadable table must not be read as 'not yet awarded'",
          }));
          break;
        }

        if (existing) break; // highest already-recorded milestone — nothing new

        // Insert new milestone row (ON CONFLICT DO NOTHING for safety)
        const { error: insertErr } = await sc
          .from("stamp_milestones")
          .insert({ user_id: userId, milestone_level: level });

        // If the insert failed for ANY reason — including 23505 (unique violation from a
        // concurrent award that raced past our select check) — do not send a push.  The
        // concurrent winner is responsible for delivering the notification.
        if (insertErr) break;

        // Fire push notification — only reached when we were the first to insert this milestone row.
        const { data: profileRow } = await sc
          .from("profiles")
          .select("expo_push_token")
          .eq("id", userId)
          .maybeSingle();

        const token = (profileRow as any)?.expo_push_token as string | null | undefined;
        if (token) {
          // Honor the global push_notifications_enabled gate before dispatching
          // the milestone push. isFlagEnabled returns false on DB error, which
          // suppresses the push conservatively — consistent with the other two
          // sendPushNotification call sites (pushWithRetry, NotificationRouter).
          if (!(await isFlagEnabled(sc, "push_notifications_enabled"))) {
            break;
          }
          const milestoneLabel =
            level >= 10000 ? "10,000" : level >= 1000 ? "1,000" : "100";
          const { sendPushNotification } = await import("../../lib/push.js"); const stampPush = { title: `${milestoneLabel} Stamps! ✨`, body: `You've earned ${milestoneLabel} Stamps on Rumazi. Keep exploring!`, data: { type: "stamp_milestone", level: String(level) } };
          // Notification review of 2026-12-19, repair 5: the person's own push switch and quiet hours, as every other push asks them. Unreadable preferences are not consent.
          if (!(await pushWantedNow(sc, userId, stampPush).catch(() => false))) break; if ((await (await import("../../lib/pushSessionGate.js")).endedSessionAddressesOf(sc, userId)).has(token)) break; // D38-1: not to a phone whose sign-in has ended
          const unit = await takeAllowance(sc, { recipient: userId, kind: "stamp_milestone", key: directDeliveryKey(userId, stampPush, "stamp_milestone", String(level)) }); if (!unit.go) { if (!unit.hold || !(await new PushRetryQueue(sc).enqueue({ notificationId: null, userId, tokens: [token], payload: stampPush, deliveryAttemptId: null, eventType: "stamp_milestone", lastError: unit.reason, allowance: unit.hold }))) await giveBackUnanswered(sc, unit.hold); break; } /* 4508: asked last, as every sender does; no answer is no refusal, so that push waits in the queue */ await sendPushNotification([token], { ...stampPush, ttl: PUSH_USEFUL_FOR_MS.unbacked! / 1_000 }).then((r) => settleAllowance(sc, unit.hold, allowanceOutcome([token], r)), () => settleAllowance(sc, unit.hold, "uncertain"));
        }

        break; // only process the highest newly-crossed milestone per award
      }
    } catch (e: any) {
      // non-fatal: never block the award result, but surface the failure so it
      // appears in API-server workflow logs rather than disappearing silently.
      console.error(JSON.stringify({
        event:           "stamp.award.milestone_failed",
        user_id:         userId,
        milestone_level: activeLevel ?? null,
        error:           errorText(e),
      }));
    }
  }).catch(() => {});

  // §32 telemetry: the stamp was issued (and, for a verified-provenance award,
  // verified). Fire-and-forget through the server telemetry sink — flag-gated
  // OFF, payload allow-listed, and it can never block or fail the award. Emitted
  // only on a genuine fresh award (this return), never on the already-earned /
  // recovery no-op paths above. `void` so the award result is not awaited on it.
  // Trust accepts two tiers. Unknown and self-declared sources never
  // earn verified credit, matching the treatment on the Passport.
  const tier = achievementSourceVerification(sourceType) === "verified" ? "verified" : "reported";
  {
    const evtPayload = {
      source: sourceType,
      verification: tier,
      stamp_type: (definition as any).stamp_type ?? null,
      city: city ?? null,
      country: country ?? null,
    };
    void recordPassportEvent(sc, {
      event: "stamp_issued",
      actorId: userId,
      subjectId: newStampId,
      payload: evtPayload,
    });
    if (tier === "verified") {
      void recordPassportEvent(sc, {
        event: "stamp_verified",
        actorId: userId,
        subjectId: newStampId,
        payload: evtPayload,
      });
    }
  }

  // Trust: the Passport half of STAMP_VERIFIED (+3 passport_authenticity).
  // Declared in TRUST_EVENT_TYPES since the vocabulary was written and, until
  // this call, emitted by nothing — 47 live production stamps, zero
  // stamp_verified events, with trust_engine_enabled TRUE. The delta, category,
  // dedup key and the verified/reported rule are fixed inside Trust's helper;
  // this side only states the provenance:
  //   subject  — userId, the stamp OWNER (the person whose travel fact was
  //              verified). An admin-awarded stamp still credits the owner;
  //              the admin rides in metadata as awardedByAdminId, never as
  //              the subject.
  //   source   — the user_stamps row just inserted. One stamp pays once.
  //   tier     — the same §32 provenance tier as the telemetry above; a
  //              'reported' (self-declared) award is refused by the helper.
  // Same placement rule as the §32 events: this line is reached only when a
  // user_stamps row was written by THIS call. Every no-op (already_awarded,
  // already_earned, max_awards_reached, a lost 23505 race) returned above, and
  // revokeStamp / restoreStamp / recalculateForUser never enter this function.
  // The heal path (skipToStampInsert) also lands here — correctly: it writes
  // the FIRST user_stamps row for an award event whose earlier attempt died
  // before reaching this line, so no event exists for it yet.
  //
  // Fire-and-forget: trust bookkeeping can never fail or delay the award. But
  // non-fatal is not silent — the helper resolves `{ ok: false }` (never
  // throws) when the ledger write failed, so the result is read and a failure
  // is surfaced in the engine's structured log vocabulary. A skip
  // (flag_off / dedup / not_verified / daily_cap) is the engine's decision,
  // not a failure, and is not logged here.
  //
  // OD-1012-STAMP-1/2: STAMP_VERIFIED is verified-TRAVEL credit. A planning or
  // contribution stamp (any slug isPresenceStamp does not admit, unknown slugs
  // included) earns none, on every award path. Not a failure, so not logged.
  if (evidencesPresence) void recordStampVerifiedTrustEvent(sc, {
    userId,
    userStampId:       newStampId,
    tier,
    stampSourceType:   sourceType,
    stampDefinitionId: definition.id,
    awardedByAdminId:  adminId ?? null,
  }).then((r) => {
    if (r.ok || r.skipped) return;
    console.error(JSON.stringify({
      event:           "stamp.award.trust_event_failed",
      user_id:         userId,
      stamp_id:        newStampId,
      definition_slug: definitionSlug,
      source_type:     sourceType,
    }));
  }).catch((e: any) => {
    console.error(JSON.stringify({
      event:    "stamp.award.trust_event_failed",
      user_id:  userId,
      stamp_id: newStampId,
      error:    errorText(e),
    }));
  });

  return {
    awarded: true,
    reason: "awarded",
    userStampId: newStampId,
    evidencesPresence,
    definitionName: (definition as any).name ?? null,
  };
}

export async function awardStamp(
  sc: SupabaseClient,
  input: AwardInput,
  log?: StampLogger,
): Promise<AwardResult> {
  const result = await _awardStampCore(sc, input);
  if (!result.awarded && log && WARN_REASONS.has(result.reason)) {
    log.warn(
      { userId: input.userId, definitionSlug: input.definitionSlug, reason: result.reason },
      "awardStamp: skipped",
    );
  }
  return result;
}

// ── Revoke ────────────────────────────────────────────────────────────────────
// IMPORTANT: Audit event write is required. Revoke fails if the audit write fails.

export async function revokeStamp(
  sc: SupabaseClient,
  userStampId: string,
  adminId: string,
  reason: string,
): Promise<{ revoked: boolean; reason: string; failure?: "db_error" }> {
  const nowMs = Date.now();
  const { data, error } = await sc
    .from("user_stamps")
    .update({
      is_revoked:     true,
      revoked_at:     new Date(nowMs).toISOString(),
      revoked_reason: reason,
    })
    .eq("id", userStampId)
    .eq("is_revoked", false)
    .select("id, user_id, stamp_definition_id")
    .maybeSingle();

  // `failure: "db_error"` tells the route this is an outage, not "no such stamp"
  // (tm-followups A3: both used to answer 404).
  if (error) return { revoked: false, reason: error.message, failure: "db_error" };
  if (!data) return { revoked: false, reason: "not_found_or_already_revoked" };

  const row = data as any;

  // Write required audit event. Failure here is fatal — revoke should not silently succeed
  // without an audit trail.
  const { error: auditErr } = await sc.from("stamp_award_events").insert({
    user_id:             row.user_id,
    stamp_definition_id: row.stamp_definition_id,
    source_type:         "admin",
    source_id:           null,
    award_reason:        reason,
    idempotency_key:     `revoke:${userStampId}:${nowMs}`,
    status:              "revoked",
    admin_id:            adminId,
  });

  if (auditErr) {
    const auditReason = `audit_write_failed: ${auditErr.message}`;
    // Roll back the revoke to keep data consistent. A rollback that fails leaves
    // the stamp revoked with no audit row, so it is named in the reason.
    const { error: rollbackErr } = await sc
      .from("user_stamps")
      .update({ is_revoked: false, revoked_at: null, revoked_reason: null })
      .eq("id", userStampId);
    const rolledBack = rollbackErr ? `; rollback_failed: ${rollbackErr.message}` : "";
    return { revoked: false, reason: `${auditReason}${rolledBack}`, failure: "db_error" };
  }

  // Charge the adjudicated finding: an admin has determined this stamp was not
  // legitimately earned. STAMP_DISPUTED was declared in TRUST_EVENT_TYPES and
  // emitted by nothing, so a revoked stamp cost its owner zero trust — while its
  // positive sibling (STAMP_VERIFIED) was wired.
  //
  // Emitted here rather than in the route so every caller of revokeStamp is
  // covered, and because row.user_id is only available at this level. Keyed on
  // userStampId so one revocation charges once, and fire-and-forget so trust
  // bookkeeping can never undo a completed revocation.
  //
  // Severity is moderate, so this applies immediately and imposes no ceiling —
  // this is the one adjudicated event that needs no auto-confirm.
  try {
    const { recordAdjudicatedTrustEvent, TRUST_EVENT_TYPES } =
      await import("../trust/TrustEventService.js");
    const t = TRUST_EVENT_TYPES.STAMP_DISPUTED;
    void recordAdjudicatedTrustEvent(sc, adminId, {
      userId: row.user_id,
      eventType: "stamp_disputed",
      category: t.category,
      delta: t.delta,
      severity: t.severity,
      sourceType: "moderation",
      sourceId: userStampId,
      dedupWindowHours: 24 * 365,
      metadata: { userStampId, stampDefinitionId: row.stamp_definition_id, reason },
    }).catch(() => {});
  } catch { /* non-fatal */ }

  return { revoked: true, reason: "revoked" };
}

// ── Restore ───────────────────────────────────────────────────────────────────
// IMPORTANT: Audit event write is required. Restore fails if the audit write fails.

export async function restoreStamp(
  sc: SupabaseClient,
  userStampId: string,
  adminId: string,
  reason: string,
): Promise<{ restored: boolean; reason: string; failure?: "db_error" }> {
  const nowMs = Date.now();
  const { data, error } = await sc
    .from("user_stamps")
    .update({
      is_revoked:     false,
      revoked_at:     null,
      revoked_reason: null,
    })
    .eq("id", userStampId)
    .eq("is_revoked", true)
    .select("id, user_id, stamp_definition_id")
    .maybeSingle();

  if (error) return { restored: false, reason: error.message, failure: "db_error" };  // an outage, not "no such stamp" (tm-followups A3)
  if (!data) return { restored: false, reason: "not_found_or_not_revoked" };

  const row = data as any;

  // Write required audit event. Failure here is fatal.
  const { error: auditErr } = await sc.from("stamp_award_events").insert({
    user_id:             row.user_id,
    stamp_definition_id: row.stamp_definition_id,
    source_type:         "admin",
    source_id:           null,
    award_reason:        reason,
    idempotency_key:     `restore:${userStampId}:${nowMs}`,
    status:              "restored",
    admin_id:            adminId,
  });

  if (auditErr) {
    const auditReason = `audit_write_failed: ${auditErr.message}`;
    // Roll back the restore to keep data consistent. A failed rollback is named.
    const { error: rollbackErr } = await sc
      .from("user_stamps")
      .update({
        is_revoked:     true,
        revoked_at:     new Date(nowMs).toISOString(),
        revoked_reason: "auto-rollback: audit write failed during restore",
      })
      .eq("id", userStampId);
    const rolledBack = rollbackErr ? `; rollback_failed: ${rollbackErr.message}` : "";
    return { restored: false, reason: `${auditReason}${rolledBack}`, failure: "db_error" };
  }

  return { restored: true, reason: "restored" };
}

// ── Eligibility check (dry-run) ───────────────────────────────────────────────

export async function checkEligibility(
  sc: SupabaseClient,
  userId: string,
  definitionSlug: string,
  sourceType = "system",
  sourceId = "none",
): Promise<EligibilityResult> {
  const { data: def } = await sc
    .from("stamp_definitions")
    .select("id, slug, name, is_active, is_repeatable, max_awards_per_user, criteria_type, criteria")
    .eq("slug", definitionSlug)
    .maybeSingle();

  if (!def) return { eligible: false, reason: "definition_not_found" };

  const definition = def as any;

  if (!definition.is_active) return { eligible: false, reason: "definition_inactive", definition };

  // Validate source state
  const sourceCheck = await validateSource(sc, sourceType, sourceId, definitionSlug, userId);
  if (!sourceCheck.valid) return { eligible: false, reason: sourceCheck.reason, definition };

  // Criteria engine gate (Wave 3) — additive, flag-gated, no-op when the
  // definition has no authored criteria or the engine flag is off.
  const gate = await criteriaGate(sc, userId, definition);
  if (gate.blocked) return { eligible: false, reason: gate.reason ?? "criteria_not_met", definition };

  const idemKey = buildIdempotencyKey(userId, definition.id, sourceType, sourceId);

  // ── The three "have you already got this?" reads ───────────────────────────
  // All three are ALLOW-table reads whose EMPTY answer is the permissive one:
  // no award event → not yet awarded; no user_stamp → not yet earned; count 0 →
  // nowhere near the cap. supabase-js RESOLVES on a DB error, so a dropped
  // `.error` made every one of them answer "eligible" when the table simply
  // could not be read — the engine reporting that a user may collect a stamp
  // they already hold, or a repeatable stamp whose per-user cap it could not
  // count.
  //
  // `eligibility_unavailable` is a distinct reason on purpose. It is NOT
  // "already_awarded" (that asserts a fact about the user that is not in
  // evidence) and NOT "eligible" (the check did not happen). Callers that
  // render an "Earn this" affordance from `eligible` now stay silent rather
  // than promising an award the write path may refuse a second later.
  const { data: existingEvent, error: eventErr } = await sc
    .from("stamp_award_events")
    .select("id, status")
    .eq("idempotency_key", idemKey)
    .maybeSingle();

  if (eventErr) return { eligible: false, reason: "eligibility_unavailable", definition };

  if (existingEvent && (existingEvent as any).status === "awarded") {
    return { eligible: false, reason: "already_awarded", definition };
  }

  if (!definition.is_repeatable) {
    const { data: existingStamp, error: stampErr } = await sc
      .from("user_stamps")
      .select("id")
      .eq("user_id", userId)
      .eq("stamp_definition_id", definition.id)
      .eq("is_revoked", false)
      .maybeSingle();

    if (stampErr) return { eligible: false, reason: "eligibility_unavailable", definition };
    if (existingStamp) return { eligible: false, reason: "already_earned", definition };
  }

  if (definition.is_repeatable && definition.max_awards_per_user != null) {
    const { count, error: countErr } = await sc
      .from("user_stamps")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("stamp_definition_id", definition.id)
      .eq("is_revoked", false);

    if (countErr) return { eligible: false, reason: "eligibility_unavailable", definition };
    if ((count ?? 0) >= definition.max_awards_per_user) {
      return { eligible: false, reason: "max_awards_reached", definition };
    }
  }

  return { eligible: true, reason: "eligible", definition };
}

// ── Recalculate (idempotent) ──────────────────────────────────────────────────
// Re-syncs user_stamps against stamp_award_events with status='awarded'.
// Each award event is identified by its idempotency_key. If an event has no
// corresponding user_stamp (after a partial failure), this re-creates the row.
//
// Repeatable stamps: each awarded event maps to its own user_stamp row.
// The idempotency_key is used as the reconciliation anchor so multiple awards
// of the same repeatable definition each produce a separate stamp (not one).
//
// This is fully idempotent — running it multiple times produces the same result.

export async function recalculateForUser(
  sc: SupabaseClient,
  userId: string,
): Promise<{ checked: number; awarded: number; skipped: number }> {
  // Load all awarded events for this user (including idempotency_key as anchor)
  const { data: events } = await sc
    .from("stamp_award_events")
    .select("id, idempotency_key, stamp_definition_id, source_type, source_id, award_reason, admin_id")
    .eq("user_id", userId)
    .eq("status", "awarded");

  if (!events || events.length === 0) return { checked: 0, awarded: 0, skipped: 0 };

  // Load existing user_stamps — INCLUDING revoked ones. Revoked rows must count
  // as "already exists" so a stamp an admin revoked is not treated as "missing"
  // and silently re-inserted by recalc: the awarded event survives revocation, so
  // filtering to is_revoked=false here let any user resurrect their own revoked
  // stamps via POST /stamps/recalculate/me (the partial live-unique index does not
  // collide with the revoked row, so the insert would succeed).
  // For repeatable stamps we reconcile by event (source_type, source_id) pair;
  // for non-repeatable, by definition_id.
  const { data: existingStamps } = await sc
    .from("user_stamps")
    .select("id, stamp_definition_id, source_type, source_id, is_revoked")
    .eq("user_id", userId);

  // Build a key set: "defId:sourceType:sourceId" → allows idempotent check per event
  const existingKeys = new Set(
    ((existingStamps ?? []) as any[]).map(
      (s: any) => `${s.stamp_definition_id}:${s.source_type ?? ""}:${s.source_id ?? ""}`,
    ),
  );

  // Also track definition_id → count for non-repeatable de-dup
  const existingDefIds = new Set(
    ((existingStamps ?? []) as any[]).map((s: any) => s.stamp_definition_id),
  );

  let awarded = 0;
  let skipped = 0;
  const checked = (events as any[]).length;

  // Cache definitions to avoid redundant DB queries
  const defCache: Map<string, any> = new Map();

  for (const event of events as any[]) {
    const eventKey = `${event.stamp_definition_id}:${event.source_type ?? ""}:${event.source_id ?? ""}`;

    // Load definition (cached)
    let definition = defCache.get(event.stamp_definition_id);
    if (!definition) {
      const { data: def } = await sc
        .from("stamp_definitions")
        .select("id, slug, name, stamp_type, is_active, visibility_default, is_repeatable")
        .eq("id", event.stamp_definition_id)
        .maybeSingle();

      if (!def || !(def as any).is_active) {
        skipped++;
        continue;
      }
      definition = def as any;
      defCache.set(event.stamp_definition_id, definition);
    }

    if (definition.is_repeatable) {
      // Repeatable: reconcile by event-level key (source_type + source_id + def_id)
      if (existingKeys.has(eventKey)) {
        skipped++;
        continue;
      }
    } else {
      // Non-repeatable: one stamp per definition_id maximum
      if (existingDefIds.has(event.stamp_definition_id)) {
        skipped++;
        continue;
      }
    }

    // Resolve the definition-scoped catalog entry up front. Rows re-created
    // here have no location, so they map to "definition:{slug}" — same as the
    // reconciliation script. Resolution failure never blocks the re-insert.
    let catalogId: string | null = null;
    if (definition.slug) {
      try {
        const { catalogEntry } = await resolveOrEnqueueForDefinition(
          sc,
          { slug: definition.slug, name: definition.name ?? null, stamp_type: definition.stamp_type ?? null },
          "recalculate",
        );
        catalogId = catalogEntry?.id ?? null;
      } catch (e: any) {
        console.error(JSON.stringify({
          event: "stamp.recalculate.catalog_link_failed",
          definition_id: event.stamp_definition_id,
          error: errorText(e),
        }));
      }
    }

    // Re-create the missing user_stamp
    const { error: insertErr } = await sc.from("user_stamps").insert({
      user_id:             userId,
      stamp_definition_id: event.stamp_definition_id,
      source_type:         event.source_type,
      source_id:           event.source_id,
      catalog_id:          catalogId,
      metadata:            null,
      visibility:          await newStampVisibility(sc, userId, definition),
      display_on_passport: true,
      is_revoked:          false,
      awarded_by_admin_id: event.admin_id,
    });

    if (!insertErr) {
      awarded++;
      existingKeys.add(eventKey);
      existingDefIds.add(event.stamp_definition_id);
    } else {
      skipped++;
    }
  }

  return { checked, awarded, skipped };
}

/** Whether the person holds a live stamp from exactly this source. Null: it could not be read. */
async function holdsStampFrom(
  sc: SupabaseClient, userId: string, definitionId: string, sourceType: string, sourceId: string,
): Promise<boolean | null> {
  const live = sc.from("user_stamps").select("id").eq("user_id", userId)
    .eq("stamp_definition_id", definitionId).eq("source_type", sourceType).eq("is_revoked", false);
  const { data, error } = await (sourceId === "none" ? live.is("source_id", null) : live.eq("source_id", sourceId)).maybeSingle();
  return error ? null : data !== null;
}
