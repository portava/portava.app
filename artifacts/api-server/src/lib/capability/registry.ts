/**
 * The capability registry — the ONE place a flag's schema requirement is
 * declared. See `schemaRequirement.ts` for why a registry and not the call
 * site.
 *
 * RULES FOR AN ENTRY (each is enforced by `capabilityRegistry.test.ts` or by
 * `scripts/checkFlagSchemaPrerequisites.ts`, not by convention):
 *
 *   1. `flag` is seeded by a migration. A capability over a phantom flag is a
 *      wall, not a gate (see flagPhantomReads.test.ts).
 *   2. Every required table/column/function is declared by a migration in
 *      the tree, and `providedBy` names the file(s). The refusal message
 *      tells the operator what to apply.
 *   3. `consumers` is non-empty and every listed file both names the flag and
 *      reaches this registry (directly or through a per-feature wrapper such
 *      as lib/media/mediaSchemaCapability.ts). A capability nobody consults
 *      is a producer with no consumer — the mistake this contract exists to
 *      end, and one this repository has already made several times.
 *   4. The requirement is what the guarded code ACTUALLY names. The ratchet
 *      compares the registry against the flag reads it finds in the tree and
 *      against the production snapshot; an entry whose requirement is already
 *      satisfied in production is fine (the probe answers `ready`), an entry
 *      that omits an object the code needs is the gap the ratchet reports.
 *
 * ADDING ONE. Copy the media entry. Then wire the consumer — the path that
 * would otherwise fail silently must call `resolveCapability` /
 * `requireCapability` (or a wrapper over `probeSchemaReadiness`) BEFORE it
 * builds a payload. Then add a test showing the refusal firing with the flag
 * ON and the schema absent. An entry without all three is not a capability;
 * it is a comment.
 */
import { v2Capabilities } from "./v2SchemaCapability.js";
import { SCHEMA_PROBE_SENTINEL_ID, type CapabilityDefinition } from "./schemaRequirement.js";
import { DISCOVERY_TRIP_PROJECTION } from "../discoveryTripProjectionConsumer.js";
import { TRIP_OPERATIONAL_PROJECTIONS } from "../../domain/trips/policies/tripOperationalProjections.js";
import { COMPASS_CONVERSATION_PHASE1 } from "../../services/compass/CompassConversationService.js";

/** The `media_assets` columns migration 2250 adds. Nothing before it does. */
export const MEDIA_CANONICAL_ASSET_COLUMNS = [
  "captured_at",
  "location_visibility",
  "provenance",
  "intelligence_eligibility",
] as const;

/**
 * The canonical media writer (spec §6). THE founding case: TRUE in production
 * over a `media_assets` without 2250's columns; every upsert PGRST204, every
 * rejection swallowed, three weeks. Consumed by lib/mediaAssets.ts through
 * lib/media/mediaSchemaCapability.ts, which refuses before building a payload.
 *
 * NOT DECIDED HERE: whether production should get 2250/2470 or have the flag
 * turned off (OWNER DECISION REQUIRED: MEDIA_CANONICAL_FLAG). This entry makes
 * either order safe by making the dead-writer path unreachable and loud.
 */
export const MEDIA_CANONICAL: CapabilityDefinition = {
  flag: "media_canonical_enabled",
  providedBy: [
    "2250_media_asset_canonical_model.sql",
    "2470_media_asset_canonical_columns_flag_agnostic.sql (the same DDL without 2250's flag postcondition)",
    "4038_postcard_canonical_lifecycle.sql (Postcard capture completion only)",
    "4039_postcard_withdrawn_upload_cleanup.sql",
    "4040_account_recovery_authority.sql",
    "4041_media_recovery_retention.sql",
  ],
  requires: {
    // Static declaration. Postcard completion probes this read-only function
    // explicitly before any write; unrelated canonical writers need only columns.
    functions: ["postcard_canonical_lifecycle_ready", "account_recovery_status", "renew_postcard_upload"],
    tables: {
      media_assets: { columns: MEDIA_CANONICAL_ASSET_COLUMNS },
    },
  },
  consumers: ["lib/mediaAssets.ts", "lib/media/postcardCanonicalMedia.ts"],
  note:
    "A canonical media write that vanishes costs the user their upload's §6 record; " +
    "refusing keeps the legacy post_media/media_urls path authoritative until the columns exist.",
};

/**
 * The `locate_friends_members` columns the §5 crew-presence reader names.
 * Migration 2219 creates the table; nothing before it does.
 */
export const LOCATE_FRIENDS_MEMBER_COLUMNS = ["session_id", "user_id", "left_at"] as const;

/** The `locate_friends_sessions` columns that same reader names. */
export const LOCATE_FRIENDS_SESSION_COLUMNS = ["id", "started_at", "expires_at", "ended_at"] as const;

/**
 * Locate My Friends (Map spec §12) storage, read from OUTSIDE Locate My
 * Friends — by the Passport assembler's §5 `with_crew` traveler-state signal.
 *
 * WHY THIS ENTRY EXISTS
 * =====================
 * `services/passport/PassportProjectionService.ts` selected
 * `locate_friends_members` and `locate_friends_sessions` with NO consultation
 * of `locate_friends_enabled` and no schema probe. Because the Passport
 * assembler is shared, that read was on the path of every consumer variant —
 * including the Safe Return safety projection
 * (`routes/safeReturn.ts` → `buildConsumerProjection(db, "safety", …)`), which
 * projects handle/verified/blocked and DISCARDS the traveler state entirely.
 * Safe Return therefore carried a cross-feature read of a disabled feature's
 * storage whose result it could not use. Applying 2219 to production on
 * 2026-09-08 made that read succeed; it did not make it authorised.
 *
 * 2219's own header states the read contract this violated: "There is no view,
 * no RPC and no anon grant that lists sessions or finds members by proximity"
 * and "the API resolves the caller's membership per request before returning
 * anything." The Passport reader resolved no membership at all, and answered a
 * viewer who is not in the session.
 *
 * WHAT REFUSING PROTECTS. `with_crew` says "this person is, right now, inside a
 * temporary group location-sharing session, which started at X and expires at
 * Y". That is Map spec §23 purpose-bound Presence derived from Locate My
 * Friends storage. With the flag FALSE the feature is dark, so the only honest
 * answer is that Passport knows of no crew session — not a state read out of
 * storage the feature is not currently allowed to serve.
 *
 * NOT DECIDED HERE: whether Passport may surface crew membership to a viewer
 * who is NOT a member of that session once the flag is on at all
 * (OWNER DECISION REQUIRED: PASSPORT_CREW_PRESENCE_AUDIENCE — Passport spec §5
 * lists "With Crew" as a projected state; 2219 says every read resolves the
 * caller's membership first, and those do not agree). The consumer implements
 * the tighter of the two readings in the meantime: the signal is loaded only
 * for the owner's own view or a viewer who already clears the §23/TABLE 24
 * location gate, so neither eventual answer can be reached by accident.
 */
export const LOCATE_FRIENDS_CREW_PRESENCE: CapabilityDefinition = {
  flag: "locate_friends_enabled",
  providedBy: ["2219_locate_friends_sessions.sql"],
  requires: {
    tables: {
      // Keyed (session_id, user_id) — there is no `id`, so the default sentinel
      // probe would answer 42703 and the capability could never be ready.
      locate_friends_members: {
        columns: [...LOCATE_FRIENDS_MEMBER_COLUMNS],
        probe: { column: "session_id", value: SCHEMA_PROBE_SENTINEL_ID },
      },
      locate_friends_sessions: { columns: [...LOCATE_FRIENDS_SESSION_COLUMNS] },
    },
  },
  consumers: ["services/passport/PassportProjectionService.ts"],
  note:
    "A Passport read of Locate My Friends storage while that feature is dark discloses §23 " +
    "purpose-bound Presence the feature itself is not serving; refusing leaves the traveler " +
    "state to fall through to its non-crew derivation, which reads no Locate storage at all.",
};

/** flag → definition. The ratchet and the tests enumerate this. */
/**
 * The ONE column migration 2900 adds to `intel_reward_ledger`. Nothing before
 * it does, and the sign-by-role CHECK it replaces the two non-negativity CHECKs
 * with is defined in terms of this column — so a database without the column
 * cannot express a reversal at all, not merely link one.
 */
export const INTEL_REWARD_REVERSAL_COLUMNS = ["reverses_entry_id"] as const;

/**
 * Reversals on the one ledger this product books contributor earnings to
 * (`09` §9.2, §11).
 *
 * WHY THIS ENTRY EXISTS
 * =====================
 * `checkFlagSchemaPrerequisites` found it, in the words its own message uses:
 * *"intel_rewards is ON in production and its code names
 * intel_reward_ledger.reverses_entry_id which production lacks."* Both halves
 * were checked rather than inherited — `reverses_entry_id` comes from
 * `2900_intel_reward_ledger_reversals.sql`, and 2900 appears NOWHERE in
 * `production-applied-migrations.json`, whose own header requires an entry in
 * the same change that applies the migration.
 *
 * `services/ledger/RewardReversal.ts` gated on `isFlagEnabled` alone, which
 * answers only the first half of this file's contract — `enabled` iff the flag
 * is ON **and** the schema is READY. It did fail closed: PostgREST answered
 * 42703, the `readErr` branch was taken, nothing was written, no money moved.
 * What it could not do was SAY SO. `db_error` sends an operator to look at
 * connectivity and grants and the ledger's health, at everything except the one
 * true cause, which is that a migration was never applied to the database the
 * flag is on in. That is the founding case in this file wearing different
 * clothes: MEDIA_CANONICAL was TRUE in production over a `media_assets` without
 * 2250's columns for three weeks, and every rejection was swallowed.
 *
 * NOT DECIDED HERE: whether production should get 2900 or have `intel_rewards`
 * turned off. That is the owner's deploy decision. This entry makes either
 * order safe, and — unlike the state it replaces — makes the wrong one LOUD.
 */
export const INTEL_REWARD_REVERSAL: CapabilityDefinition = {
  flag: "intel_rewards",
  providedBy: ["2900_intel_reward_ledger_reversals.sql"],
  requires: {
    tables: {
      intel_reward_ledger: { columns: INTEL_REWARD_REVERSAL_COLUMNS },
    },
  },
  consumers: ["services/ledger/RewardReversal.ts"],
  note:
    "A reversal that cannot be booked leaves a credit the world has contradicted standing for ever; " +
    "refusing with the migration named is the difference between an operator who can act and one who cannot.",
};

export const RENT_BUDDY_LEDGER_ESTIMATE: CapabilityDefinition = {
  flag: "rent_buddy_enabled",
  providedBy: ["3601_rent_buddy_commission_basis_points.sql"],
  requires: {
    tables: {
      rent_buddy_fee_rules: { columns: ["platform_fee_basis_points"] },
      rent_buddy_earnings_ledger: { columns: ["platform_fee_basis_points"] },
    },
  },
  consumers: ["lib/rentBuddyEarningsLedger.ts"],
  note: "A booking can succeed without estimated earnings. The writer refuses before appending entries if the database cannot store the same rate on its summary row.",
};

/** The service-only, read-only proof used by every Memory item command,
 * including legacy mode. No feature flag is changed by this prerequisite. */
export const MEMORY_ITEM_SOURCE_READY_FUNCTION = "memory_item_source_ready";
/** H178: PATCH always uses the atomic kernel; the broader feature flag is not changed. */
export const MEMORY_FIELD_EDITS_READY_FUNCTION = "memory_field_edits_ready";

/** 4036 checks origin; pending 4041 also proves the shared source writer before
 * candidate confirmation can claim an episode. */
export const MEMORY_CANDIDATE_ORIGIN: CapabilityDefinition = {
  flag: "memory_kernel_enabled",
  providedBy: ["4036_memory_candidate_source_origin.sql", "4041_media_recovery_retention.sql", "4042_memory_field_conflicts.sql"],
  requires: { tables: {}, functions: ["memory_candidate_origin_ready", "memory_item_source_ready", "insert_memory_media_item", "memory_field_edits_ready", "memory_kernel_execute"], readOnlyBooleanProbe: { name: "memory_candidate_origin_ready", run: sc => sc.rpc("memory_candidate_origin_ready") } },
  consumers: ["services/memory/episodeCandidates.ts", "services/memory/MemoryDomainService.ts"],
  note: "Refuse candidate confirmation before claiming it unless the kernel preserves suggested origin and the shared item source writer is ready. Every ADD_MEDIA also checks source readiness directly, with either kernel flag value.",
};

export const PASSPORT_MEMORY_SOURCES: CapabilityDefinition = {
  flag: "passport_memories_enabled",
  providedBy: ["4035_passport_memory_source_association.sql"],
  requires: {
    tables: { passport_memory_sources: { columns: ["passport_memory_id", "memory_id"], probe: { column: "passport_memory_id", value: SCHEMA_PROBE_SENTINEL_ID } } },
    functions: ["passport_memory_source_set"],
  },
  consumers: ["routes/passportStamps.ts", "services/passport/PassportMemoryPeople.ts"],
  note: "A missing private association schema is unavailable, never an unlinked Memory or a successful save. The command RPC itself is never used as a readiness probe.",
};

/** Caption erasure (media_captions_enabled) and other derivative cleaners share
 * the permanent purge authority; generation flags never authorize deletion. */
export const MEDIA_DERIVATIVE_ERASURE: CapabilityDefinition = {
  flag: "media_captions_enabled",
  providedBy: ["4041_media_recovery_retention.sql", "4040_account_recovery_authority.sql"],
  requires: { tables: {}, functions: ["advance_media_object_purge", "postcard_canonical_lifecycle_ready", "account_recovery_status"],
    readOnlyBooleanProbe: { name: "postcard_canonical_lifecycle_ready", run: sc => sc.rpc("postcard_canonical_lifecycle_ready") } },
  consumers: ["lib/media/derivativeErasure.ts"],
  note: "Permanent derivative erasure requires the installed retention protections and an exact source/version authorization from the existing purge owner. Readiness never grants erasure by itself.",
};

/** Telegraph's history-bound byte reader shares this prerequisite with every
 * post-media reader. It does not make an expired membership or withdrawn source readable. */
export const TELEGRAPH_MEDIA_RETENTION: CapabilityDefinition = {
  flag: "telegraph_history_bound_enabled",
  providedBy: ["4039_postcard_withdrawn_upload_cleanup.sql", "4040_account_recovery_authority.sql"],
  requires: { tables: { post_media: { columns: ["deleted_at"] } }, functions: ["account_recovery_status"] },
  consumers: ["lib/mediaAccess.ts"],
  note: "Post-media authorization must distinguish withdrawn attachments from current ones before any owner or message-membership shortcut. Missing or unreadable withdrawal state denies access; all existing privacy and history bounds still apply.",
};

// These existing evidence readers reach the one media authorization owner.
// The RPC's exact per-viewer receipt is checked there on every access; these
// entries declare its rollout dependency, not new flags or alternate gates.
const MEDIA_ACCOUNT_SNAPSHOT_FLAGS = [
  "intel_capture_quick_signal", "intel_claim_projection_crowd", "intel_limited_live",
  "intel_live_label_crowd", "live_places_enabled",
] as const;

export const CAPABILITIES: Readonly<Record<string, CapabilityDefinition>> = Object.freeze({
  ...Object.fromEntries(MEDIA_ACCOUNT_SNAPSHOT_FLAGS.map(flag => [flag, {
    flag, providedBy: ["4040_account_recovery_authority.sql"],
    requires: {tables: {}, functions: ["account_recovery_status"]},
    consumers: ["routes/placeLiving.ts"],
    sharedFunctionGuards: ["lib/mediaAccess.ts"],
    note: "Evidence media access requires an explicit current active-viewer snapshot; missing, malformed or unavailable account recovery authority denies before any signing or cached allow.",
  } satisfies CapabilityDefinition])),
  telegraph_forwarding_enabled: {
    flag: "telegraph_forwarding_enabled",
    providedBy: ["4040_account_recovery_authority.sql"],
    requires: { tables: {}, functions: ["account_recovery_status"] },
    consumers: ["routes/telegraphForward.ts"],
    sharedFunctionGuards: ["lib/mediaAccess.ts"],
    note: "Forwarded attachment uploads require the same exact active-account snapshot as every upload using guardUploadRequest; missing or unavailable authority denies before storage copies.",
  },
  [MEDIA_DERIVATIVE_ERASURE.flag]: MEDIA_DERIVATIVE_ERASURE,
  [MEMORY_CANDIDATE_ORIGIN.flag]: MEMORY_CANDIDATE_ORIGIN,
  [PASSPORT_MEMORY_SOURCES.flag]: PASSPORT_MEMORY_SOURCES,
  // v2Capabilities also declares telegraph_history_bound_enabled (the v2
  // return-window column). TELEGRAPH_MEDIA_RETENTION is passed in as that
  // flag's base so the one entry requires both its withdrawal/recovery
  // objects and the v2 column; a separate key would silently replace one.
  // RENT_BUDDY_LEDGER_ESTIMATE, TRIP_OPERATIONAL_PROJECTIONS and COMPASS_CONVERSATION_PHASE1 are merged the same way.
  ...v2Capabilities(RENT_BUDDY_LEDGER_ESTIMATE, TRIP_OPERATIONAL_PROJECTIONS, TELEGRAPH_MEDIA_RETENTION, COMPASS_CONVERSATION_PHASE1),
  // Registered because services/ledger/RewardReversal.ts names the flag at its
  // own read site, so scanFlagReads resolves it. The consumer is that same
  // module: it is the only path that reads or writes the reversal column.
  [INTEL_REWARD_REVERSAL.flag]: INTEL_REWARD_REVERSAL,
  [MEDIA_CANONICAL.flag]: { ...MEDIA_CANONICAL, requires: { ...MEDIA_CANONICAL.requires, tables: { ...MEDIA_CANONICAL.requires.tables, post_media: { columns: ["deleted_at"] } } } }, // plus 4039's column, which routes/postcards.ts reads and refuses on before any write. The const stays narrow: every canonical writer probes it, and none uses that column.
  // Registered because it has read sites the ratchet can SEE: scanFlagReads
  // resolves four (the isFlagEnabled call in the consumer, plus
  // discoveryTripProjectionGate followed into routes/discoverySearch.ts at both
  // the trips and plans surfaces). That is the difference from
  // MAP_TRIP_PROJECTION_CAPABILITY below, which reaches its flag only through
  // the definition and would trip "REGISTRY OVER A DEAD FLAG" at zero sites.
  [DISCOVERY_TRIP_PROJECTION.flag]: DISCOVERY_TRIP_PROJECTION,
  // Registered because routes/locateFriends.ts reads the flag by name at three
  // sites, so scanFlagReads resolves it and the entry cannot trip "REGISTRY
  // OVER A DEAD FLAG". The consumer that the entry is FOR is the Passport
  // assembler, which is the module that reads this feature's storage from
  // outside the feature.
  [LOCATE_FRIENDS_CREW_PRESENCE.flag]: LOCATE_FRIENDS_CREW_PRESENCE,
  // Registered because domain/trips/policies/tripOperationalProjections.ts reads the flag by
  // name (the gate every operational projection builder calls first), so
  // scanFlagReads resolves it. The consumers are the three builders; the
  // routes and Compass tools reach the schema only through them.
  // Included above with its additional event-menu operation.
  // Registered because compass/flags.ts and routes/pulse.ts read COMPASS_ENABLED
  // by name, so scanFlagReads resolves it. The consumer is the conversation
  // service, the only module that names 2996's two columns.
  // Included above with its closure's v2 objects; the service probes only its own entry.
  // NOT registered here, deliberately: MAP_TRIP_PROJECTION_CAPABILITY
  // (lib/mapProjectionTripContract.ts). resolveCapability takes the definition
  // directly, so the Map reader is fully guarded either way.
  //
  // Registering it was tried and reverted. checkFlagSchemaPrerequisites then
  // fails "REGISTRY OVER A DEAD FLAG: nothing in the tree reads it", because
  // its readSites counter looks for the flag NAME at a read site and the Map
  // reader reaches its flag through the capability definition instead. The
  // ratchet's badConsumers check does verify the consumer reaches
  // lib/capability, so the guard is seen; only the literal is not.
  //
  // The rule is right and was left alone rather than widened to admit the
  // entry. It is also accurate today: production has no row for
  // map_trip_projection_read_enabled and no trip_map_projections table, so the
  // capability can never be ready there yet. Unregistered, the flag classifies
  // as `latent`, which is what it is. Register it when 2520 -> 2610 are applied
  // and the flag has a row.
});

export function capabilityFor(flag: string): CapabilityDefinition | null {
  return CAPABILITIES[flag] ?? null;
}
