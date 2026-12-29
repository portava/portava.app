/**
 * check:flag-schema-prerequisites — the ratchet for the flag-TRUE /
 * schema-ABSENT defect class.
 *
 * ─── THE DEFECT ───────────────────────────────────────────────────────────────
 *
 *   feature flag TRUE in production
 *   + the code behind it names schema no migration applied to production creates
 *   + the resulting driver error swallowed
 *   = a feature that reports enabled and does nothing
 *
 * `media_canonical_enabled` sat in this state for three weeks (see
 * lib/media/mediaSchemaCapability.ts). `flagPhantomReads.test.ts` catches the
 * inverse — a read of a flag no migration seeds. Nothing caught this
 * direction. This does, for every flag the tree reads, not just Media.
 *
 * ─── HOW IT SEES PRODUCTION WITHOUT CREDENTIALS ──────────────────────────────
 *
 * The same way check:production-drift does: an operator with read access
 * captures `information_schema.columns`, `pg_proc` and `feature_flags` into
 * the dated snapshot under lib/capability/snapshots/, and this script is a
 * file-vs-file comparison against it. No socket, no environment variable, so
 * it runs in the credential-free preflight lane and cannot be starved.
 *
 * NEITHER production ledger is an inventory (read THE LEDGER CORRECTION near the
 * foot of this file), so "is migration N applied" cannot be asked there.
 *
 * ─── TWO KINDS OF ABSENT, KEPT APART ─────────────────────────────────────────
 *
 *   unapplied   the object IS declared by a migration in the tree and is NOT
 *               in production. The migration has not been applied. THIS
 *               script's class.
 *   undeclared  the object is declared by NO migration in the tree. A code
 *               bug, not a rollout gap; check:schema-references owns columns
 *               of that kind. Reported here for functions (which that check
 *               does not cover) but never counted as this class.
 *
 * ─── IT IS A RATCHET, NOT AN ALLOWLIST ───────────────────────────────────────
 *
 * KNOWN below lists every (flag, absent object) pair measured 2026-09-07, each
 * with a classification and a note. It fails in BOTH directions:
 *   - a flag ON in production over an unapplied object that is not listed,
 *     or a listed flag over an object that is not listed, FAILS: a new
 *     instance of the class;
 *   - a listed pair that is no longer in that state also FAILS, so the list
 *     cannot silently stay full after a migration lands or a flag is turned
 *     off. Strike the entry in the same change.
 * Entries classified `unguarded` MUST reach zero, by registering the flag in
 * lib/capability/registry.ts and wiring a consumer (→ `guarded`), by applying
 * the migration, or by turning the flag off.
 *
 * ─── THE FLOOR ───────────────────────────────────────────────────────────────
 *
 * The scan is a floor (see lib/capability/prerequisitesCore.ts): payloads
 * built elsewhere, dynamic table names, and columns reached through
 * variables are not seen; the count of what was skipped is printed. A green
 * run means "nothing this scan can see is in the state", never "nothing is".
 *
 * Usage (from artifacts/api-server):
 *   pnpm run check:flag-schema-prerequisites            # ratchet; exit 1 on drift
 *   pnpm run check:flag-schema-prerequisites -- --report # full listing, no verdict
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { stripComments } from "./lib/stripComments.js";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCanonicalSchema, hasColumn, isModelled, stripSqlComments } from "./lib/canonicalSchema.js";
import { compareVersions, profileVersionColumn } from "./lib/migrationInventoryCore.js";
import {
  evaluateFlags,
  evaluateRegistry,
  requiredObjects,
  loadProductionSnapshot,
  scanFlagReads,
  type SchemaRef,
} from "../lib/capability/prerequisitesCore.js";
import { CAPABILITIES } from "../lib/capability/registry.js";
import { withCatalogEvidence } from "./lib/catalogEvidence.js";
import { PRODUCTION_SNAPSHOT_FILENAME } from "../lib/capability/snapshots/current.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_ROOT = resolve(HERE, "..", "..");
const SRC = join(API_ROOT, "src");
/**
 * The dated production snapshot. FLAG_SCHEMA_SNAPSHOT overrides it so the
 * test can aim the ratchet at an edited copy and PROVE it fails — the same
 * reason check-flag-polarity.mjs exposes FLAG_POLARITY_SRC. Setting it in CI
 * makes the check examine a different production; it is built to fail when
 * you do.
 *
 * THE SNAPSHOT IS THE EXPIRY DATE ON EVERY ANSWER THIS SCRIPT GIVES. It is a
 * frozen copy, so the moment production moves, this check starts grading a
 * database that no longer exists — and it does so SILENTLY, in whichever
 * direction the drift happens to fall. On 2026-09-08 eighteen migrations had
 * been applied to production against a snapshot captured on 09-07, which had
 * turned several KNOWN entries into descriptions of an already-fixed world
 * while the ratchet kept reporting green.
 *
 * So: when a migration is applied to production, refresh this file in the same
 * change. Prove the refresh is COMPLETE rather than assuming it — capture the
 * per-table digest, the function list and the flag list, and check each one
 * reproduces production's own md5 over the identical construction. A partial
 * refresh is worse than a stale one, because it looks current.
 */
const SNAPSHOT = process.env.FLAG_SCHEMA_SNAPSHOT
  ? resolve(process.env.FLAG_SCHEMA_SNAPSHOT)
  // REPOINTED 2026-09-16, for the second time and for the same reason: five
  // migrations (2297, 2894, 2995, 2989, 2984) reached production that morning,
  // production-applied-migrations.json ran ahead of the 09-15 watermark, and the
  // tripwire fired. The replacement is a FULL re-read whose three checksums
  // production recomputed independently and agreed with.
  //
  // The 09-16 capture also found four tables, five functions, a column and three
  // flags in production that THIS REPOSITORY DOES NOT DECLARE, applied outside
  // its migration chain at 07:56 UTC. They are carried in the snapshot because a
  // snapshot that hid them would misdescribe production; read that file's
  // $comment for what they are and why they are inert rather than resolved.
  : join(SRC, "lib", "capability", "snapshots", PRODUCTION_SNAPSHOT_FILENAME);
/**
 * The repository's record of what has been applied to PRODUCTION. See the file's
 * own $comment. FLAG_SCHEMA_APPLIED overrides it for the staleness test.
 */
const APPLIED_MIGRATIONS = process.env.FLAG_SCHEMA_APPLIED
  ? resolve(process.env.FLAG_SCHEMA_APPLIED)
  : join(SRC, "lib", "capability", "production-applied-migrations.json");

/**
 * THE STALE-SNAPSHOT TRIPWIRE.
 *
 * On 2026-09-08 this script reported GREEN while grading a snapshot captured
 * before eighteen migrations had been applied. Four of its KNOWN entries
 * described defects that no longer existed and it could not tell. A frozen
 * snapshot has no way to notice that the world moved underneath it, so the
 * repository has to notice for it.
 *
 * Two independent failures are detected, both entirely OFFLINE — this makes no
 * live database connection and ordinary CI does not gain a production
 * dependency:
 *
 *   1. STALE. production-applied-migrations.json is the record committed
 *      alongside each apply. If its newest version is later than the snapshot's
 *      productionMigrationWatermark, a migration landed after the capture and
 *      every answer below is suspect.
 *
 *   2. HAND-EDITED / PARTIALLY REFRESHED. The snapshot carries checksums of its
 *      own tables, functions and flags. They are RECOMPUTED here and compared.
 *      A partial refresh is more dangerous than a stale one, because it looks
 *      current; this is what makes the file's "do not edit by hand" enforceable
 *      rather than advisory.
 *
 * REFRESH PROCEDURE (documented here because a guard that fails without saying
 * how to fix it just gets disabled):
 *
 *   npm run refresh:production-snapshot     # see scripts/refresh-production-snapshot.md
 *
 * A snapshot with neither field is treated as legacy and only WARNS, so an old
 * capture does not hard-fail a checkout that has not been refreshed yet.
 */
export function checkSnapshotFreshness(
  snapshotPath: string,
  appliedPath: string = APPLIED_MIGRATIONS,
  warn: (message: string) => void = console.log,
): string[] {
  const problems: string[] = [];
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(snapshotPath, "utf8"));
  } catch (e) {
    return [`snapshot ${snapshotPath} is not readable JSON: ${String(e)}`];
  }

  // ── 1. checksum self-consistency ──────────────────────────────────────────
  if (raw.checksums) {
    const tables: Record<string, string[]> = raw.tables ?? {};
    const per = Object.keys(tables)
      .sort()
      .map((t) => `${t}:${createHash("md5").update((tables[t] ?? []).join(",")).digest("hex")}`)
      .join("\n");
    const tablesSum = createHash("md5").update(per).digest("hex");
    const fnSum = createHash("md5").update([...(raw.functions ?? [])].sort().join(",")).digest("hex");
    const flags: Record<string, boolean> = raw.flags ?? {};
    const flagSum = createHash("md5")
      .update(Object.keys(flags).sort().map((f) => `${f}=${flags[f] ? "true" : "false"}`).join(","))
      .digest("hex");

    if (tablesSum !== raw.checksums.tables) {
      problems.push(
        `SNAPSHOT CHECKSUM MISMATCH (tables): recorded ${raw.checksums.tables}, recomputed ${tablesSum}. ` +
          `The snapshot was edited by hand or refreshed only partially — a partial refresh is worse than a stale one because it looks current.`,
      );
    }
    if (fnSum !== raw.checksums.functions) {
      problems.push(`SNAPSHOT CHECKSUM MISMATCH (functions): recorded ${raw.checksums.functions}, recomputed ${fnSum}.`);
    }
    if (flagSum !== raw.checksums.flags) {
      problems.push(`SNAPSHOT CHECKSUM MISMATCH (flags): recorded ${raw.checksums.flags}, recomputed ${flagSum}.`);
    }
  } else {
    warn("  (legacy snapshot: no checksums recorded — cannot verify it was not hand-edited)");
  }

  // ── 2. staleness against the repository's own record of production ────────
  const watermark: string | undefined = raw.productionMigrationWatermark;
  if (!watermark) {
    warn("  (legacy snapshot: no productionMigrationWatermark — cannot detect staleness)");
    return problems;
  }
  if (!existsSync(appliedPath)) {
    problems.push(`production-applied-migrations.json missing at ${appliedPath}; staleness cannot be checked.`);
    return problems;
  }
  let applied: any;
  try {
    applied = JSON.parse(readFileSync(appliedPath, "utf8"));
  } catch (e) {
    return [...problems, `production-applied-migrations.json is not readable JSON: ${String(e)}`];
  }
  const versions: string[] = (applied.migrations ?? [])
    .map((m: any) => String(m?.version ?? ""))
    .filter(Boolean);
  if (versions.length === 0) {
    problems.push("production-applied-migrations.json lists no migrations; the tripwire would never fire.");
    return problems;
  }
  // entriesAfterWatermark() is at the foot of this file. It never compares two
  // version strings of different formats, it reports a mixed column as its own
  // problem, and an entry it cannot place is treated as NEWER rather than
  // dropped — fail closed, not quiet.
  const late = entriesAfterWatermark(applied.migrations ?? [], watermark, problems);
  if (late.length > 0) {
    problems.push(
      `STALE SNAPSHOT: ${late.length} migration(s) recorded as applied to production AFTER this snapshot ` +
        `was captured (watermark ${watermark}): ${late.join(", ")}. Every answer below is graded against ` +
        `a production that no longer exists. ` +
        `Refresh: see artifacts/api-server/scripts/refresh-production-snapshot.md`,
    );
  }
  return problems;
}

const BASELINE = join(API_ROOT, "baseline", "20260819_baseline_structure.sql");
const MIGRATION_DIRS = [join(API_ROOT, "migrations"), join(SRC, "migrations")];
const REPORT = process.argv.includes("--report");

/**
 * Has the server another way when the database does not know this function? Only when the code after the call, before the next
 * one, looks for that answer: not what it does then is read here. A request that names a requirement is refused before it is sent.
 */
export function worksWithout(source: string, fn: string): boolean {
  const code = stripComments(source), calls = [...code.matchAll(new RegExp(`\\brpc\\(\\s*"${fn.replace("()", "")}"`, "g"))];
  return fn.endsWith("()") && calls.length > 0 && calls.every((call) => /"PGRST202"|\bisMissingFunction\(/.test(code.slice(call.index + 4, call.index + 1200).split(/\brpc\(/)[0]!));
}
type Known = {
  classification: "unguarded" | "guarded";
  /** Every absent, migration-declared object charged to this flag. */
  objects: string[];
  /** Those of `objects` that the server asks for and can do without. Each is proved below: see `worksWithout`. */
  worksWithout?: string[];
  /** Who owns the consumer that must be wired, and why it is in this state. */
  note: string;
};

/**
 * Measured 2026-09-08 against snapshot 20260908-production-schema.json.
 * `objects` are `table`, `table.column` or `fn()`.
 *
 * NINE ENTRIES WERE RETIRED ON 2026-09-08 by applying the migration rather than
 * by editing the list, which is the only honest way to shrink it. In every case
 * the ratchet reported the entry STALE first; none was removed on judgement:
 *
 *   intel_claim_projection_crowd  2120 + 2273 + 2274 + 2275 + 2430
 *   intel_limited_live            2275 + 2430
 *   intel_live_label_crowd        2275 + 2430
 *   intel_capture_quick_signal    2274 + 2276 + 2430
 *   safe_return_enabled           2219
 *   intel_trail_followup          2274 + 2276
 *
 * and earlier the same day:
 *
 *   trust_engine_enabled          2371 — trust_profiles.evidence_weight/_count now exist
 *   layover_plans_enabled         2420 — trip_kernel_execute() now exists
 *   airport_mode_enabled          2410 + 2420 — rec_key and the kernel fn now exist
 *   layover_safety_engine_enabled 2410 — layover_recommendations.rec_key now exists
 *   hidden_gems_enabled           2420 — trip_kernel_execute() struck from its objects;
 *                                 the entry REMAINS because hidden_gem_contributions
 *                                 (2252) is still absent in production.
 *
 * What that does and does not mean. It closes the SCHEMA half of
 * `capability = FLAG_ENABLED && SCHEMA_CAPABILITY_READY`: these flags are no
 * longer ON over a database that cannot answer them. It does NOT mean the
 * features run. The branch carrying their code is unmerged, and the layover
 * upsert path is behind `layover_stable_recommendation_ids_enabled`, seeded
 * FALSE by 2410 — so nothing a traveller sees has changed.
 *
 * These five were only visible because the snapshot was refreshed in the same
 * change. Against the 09-07 capture the ratchet reported green while four of
 * its entries described defects that no longer existed.
 */
/**
 * EXPORTED so a test can derive its fixture from this map instead of hardcoding a
 * flag name. The STALE case in flagSchemaPrerequisites.test.ts has now outlived
 * its subject TWICE — first `trust_engine_enabled` when 2371 landed, then
 * `media_canonical_enabled` when 2470 landed on 2026-09-16 — because each time it
 * named a real entry, and resolving an entry is exactly what this file is for.
 * A test that breaks every time the thing it guards succeeds is a maintenance
 * trap, so the fixture now reads whichever entry happens to exist.
 */
export const KNOWN: Record<string, Known> = {
  telegraph_idempotent_send_enabled: {
    classification: "guarded",
    objects: [
      "notification_dispatch_pending",
      "notification_dispatch_pending.claim_id",
      "notification_dispatch_pending.notification_id",
      "notification_dispatch_start()", "rent_buddy_bookings.rab_starts_at", "rent_buddy_bookings.rab_zone",
    ],
    note: "rab_starts_at and rab_zone (4202): a message of a Buddy that breaks the off-app rule tells the administrators, and who is on the booking is read first (readBookingPeople in lib/rentBuddySafetyAlerts.ts). When the two columns are refused it reads again without them; the message itself does not depend on it. Dispatch reads and starts require the 4362 receipt in the service client. The November capture predates the pending dispatch queue.",
  },
  trust_engine_enabled: {
    classification: "guarded",
    objects: [
      "forget_settled_identity_requests()",
      "identity_copies_unconfirmed",
      "identity_redaction_requests",
      "identity_redaction_requests.created_at",
      "identity_redaction_requests.nonce",
      "identity_redaction_requests.phase",
      "identity_redaction_requests.provider",
      "identity_redaction_requests.provider_mode",
      "identity_redaction_requests.reason",
      "identity_redaction_requests.reference",
      "identity_redaction_requests.sequence",
      "identity_redaction_requests.user_id",
    ],
    note: "Identity copy checks require 4402 and the redaction journal and retention operation require 4403. The service client refuses these calls without their migration receipts.",
  },
  airport_mode_enabled: {
    classification: "guarded",
    objects: [
      "layover_disruption_record()", "layover_disruption_move()", "layover_session_start()",
      "notification_devices.layover_return_reminders_capable",
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
    ],
    worksWithout: ["layover_disruption_record()", "layover_disruption_move()", "layover_session_start()"],
    note: "Without the device capability column from 4462 the server withholds timed reminders. An unreadable capability cannot suppress the normal warning. November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. Without 4477 a layover is looked for before it is started, and a disruption is stored over the last one read (LayoverSessionService.ts, layoverSafeReturnDisruption.ts). Without 4490 a later departure is stored first and its report after it, as before (LayoverSessionService.ts).",
  },
  external_places_enabled: {
    classification: "guarded",
    objects: [
      "claim_native_trips_detail()",
    ],
    note: "November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts.",
  },
  hidden_gems_enabled: {
    classification: "guarded",
    objects: [ "rent_buddy_bookings.rab_accepted_version", "rent_buddy_bookings.rab_quote_retired", "rent_buddy_bookings.rab_quote_version", "rent_buddy_bookings.rab_starts_at",
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
    ],
    note: "November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts.",
  },
  layover_flight_connections_enabled: {
    classification: "guarded",
    objects: [
      "layover_session_start()",
      "notification_devices.layover_return_reminders_capable",
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
    ],
    worksWithout: ["layover_session_start()"],
    note: "Without the device capability column from 4462 the server withholds timed reminders. An unreadable capability cannot suppress the normal warning. November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. Without 4477 a layover is looked for before it is started (LayoverSessionService.ts).",
  },
  layover_plans_enabled: {
    classification: "guarded",
    objects: [
      "layover_plan_stop_write()",
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
    ],
    worksWithout: ["layover_plan_stop_write()"],
    note: "November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. Without 4477 the stops are read before one is written (routes/airport.ts).",
  },
  telegraph_history_bound_enabled: {
    classification: "guarded",
    objects: ["message_thread_members.trip_return_from_at", "post_media.deleted_at"],
    note: "The service checks the 4329 receipt before querying a returning member's history boundary. Failure withholds access. 4039 is unapplied in the committed production snapshot. Shared post-media access probes the withdrawal column before ownership, derivative or message/history authorization. The actual per-source read also fails closed after cached readiness. A mounted PostgreSQL test removes the column and proves owner signing refuses with both warm and cold readiness, issues no URL and retains the row; restoring the column restores normal access. This declaration records a guarded rollout gap, not deployed functionality; remove after verified application and snapshot refresh.",
  },
  telegraph_link_previews_enabled: {
    classification: "guarded",
    objects: ["message_thread_members.trip_return_from_at"],
    note: "The service checks the 4329 receipt before querying a returning member's history boundary. Failure withholds access.",
  },
  telegraph_structured_schemas_enabled: {
    classification: "guarded",
    objects: ["telegraph_add_coordination_step()", "message_thread_members.trip_return_from_at"],
    worksWithout: ["telegraph_add_coordination_step()"],
    note: "The service checks the 4329 receipt before querying a returning member's history boundary. Failure withholds access. Without 4476 a step is written as any other message (threadEnvelopeWrites.ts).",
  },
  trip_flight_segments_enabled: {
    classification: "guarded",
    objects: [
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
    ],
    note: "November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts.",
  },
  trip_kernel_enabled: {
    classification: "guarded",
    objects: [
      "trip_legacy_role_change()", "trip_plan_item_audience_decided()",
      "trip_apply_departure()",
      "event_menu_kernel_add()",
      "trip_invitation_response_once()",
      "event_menu_legacy_add()",
      "trip_confirm_reviewed_reservation()",
      "trip_continuity_view()",
      "trip_legacy_invitation_response()",
      "trip_open_return_invite()", "trail_fare_pending_payers()", "discovery_menu_visits", "discovery_menu_visits.place_id", "event_menu_contexts", "event_menu_contexts.id", "event_menu_contexts.origin", "event_menu_source_terms", "event_menu_source_terms.place_id", "admit_group_call()", "call_participants.join_id", "call_participants.join_id_required", "end_empty_group_call()",
    ],
    worksWithout: ["trip_legacy_role_change()", "trip_plan_item_audience_decided()"],
    note: "Without 4440 the trip leave route withholds the leave action and refuses an unavailable departure. November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. Without 4395 ending a trip still proceeds: only the acting person's own payment is looked up. lib/places/postPlace.ts asks the three menu tables (4260, 4265) before it deletes a post's place; an absent table holds nothing, so the answer is exact without them. An approved appeal that brings a rejected post back ends in lib/postReleaseEffects.ts, which asks for the post's place links (4375): without the table no post can have one, and the appeal is carried out (moderatorDecidesPost.db.test.ts). An event that is called off or left ends the seats in its voice room (lib/calls/eventCallDeparture.ts), which reads the seats of 4339: without them that read fails, nobody is taken out, the change of the event stands, and the sweep tries again (eventCallDeparture.test.ts). Rooms cannot be joined without 4339 either. Without 4473 a role is stored by a plain update that names the row it was decided on, and without 4474 the people of a plan are written after a look at the newest request (routes/trips.ts, server/trips/planItemAudience.ts).",
  },
  ...Object.fromEntries(["intel_capture_quick_signal", "intel_claim_projection_crowd", "intel_limited_live", "intel_live_label_crowd", "live_places_enabled"].map(flag => [flag, {
    classification: "guarded" as const,
    objects: ["account_recovery_status()"],
    note: "4040 is unapplied in the committed production snapshot. These existing evidence readers reach mediaAccess, which requires exact userId, active accountStatus and mediaAccessAllowed=true from the existing account recovery RPC before any cached allow. Missing/error/malformed replies deny. Mounted SQL tests cover actual account media erasure, explicit recovery and removal of the RPC with a warm avatar cache. No flag change or deployed proof; remove only after verified rollout and snapshot refresh.",
  }])),
  media_captions_enabled: {
    classification: "guarded",
    objects: ["account_recovery_status()"],
    note: "The scanner currently reaches account_recovery_status through shared media access; strict per-viewer receipt checks deny when this function is absent. Extracting the enqueue-only entry point removed the indirect purge reference from this flag closure. The registry retains the independently required erasure dependency: 4041 is unapplied in the committed production snapshot. Shared derivative erasure requires the service-only postcard lifecycle readiness proof before the existing purge manifest; false, missing or unreadable protections refuse erasure. The manifest still checks permanent-deletion authority and exact source identity/version. Real PostgreSQL tests disable the retention trigger and prove refusal before the manifest with unchanged source/audit, then restore it and prove the authorized path. The registry also declares the readiness function. No flag change or rollout is implied; remove after verified application and snapshot refresh.",
  },
  memory_kernel_enabled: {
    classification: "guarded",
    objects: ["insert_memory_media_item()"],
    note: "4041 is unapplied in the committed production snapshot. Every ADD_MEDIA checks the service-only source readiness proof before either kernel or legacy insertion; it verifies exact writer/kernel/guard definitions, the enabled trigger and canonical foreign key. Candidate confirmation checks the same proof before claiming its episode. The reusable PostgreSQL tests disable the guard and prove 503 with no item/claim; missing/malformed transport results refuse. Registry also declares the source readiness function. This is a guarded rollout gap, not deployed correctness; remove after verified application and snapshot refresh.",
  },
  telegraph_forwarding_enabled: {
    classification: "guarded",
    objects: ["telegraph_forward_once()", "account_recovery_status()"],
    worksWithout: ["telegraph_forward_once()"],
    note: "Forwarded attachment upload uses the common media upload guard and exact active-account snapshot. Missing or unreadable4040authority refuses before provider writes. This is a pending rollout dependency, not a deployed guarantee. Without 4476 a message is forwarded as before, by telegraph_record_forward.",
  },
  media_canonical_enabled: {
    classification: "guarded",
    objects: ["renew_postcard_upload()", "post_media.deleted_at", "postcard_canonical_lifecycle_ready()", "account_recovery_status()"],
    note: "4038/4039 remain unapplied in the committed production snapshot. The4039source read on post_media.deleted_at fails closed before ownership or completion writes if the column is unavailable. Postcard capture completion invokes this service-only read-only lifecycle proof before canonical or Storage writes and refuses missing/false/malformed/unreadable results. The real PostgreSQL capture suite removes/disables/replaces the installed protections and proves refusal with zero effects. Other canonical writers retain their existing column guard. Remove only after verified migration application and snapshot refresh; this declaration is not rollout evidence. Without renew_postcard_upload a resumable upload refuses to give out new addresses for its parts, so the sweep never removes a photo that is still on its way (PendingUploadSweep.ts).",
  },
  passport_memories_enabled: {
    classification: "guarded",
    objects: ["passport_memory_source_set()", "passport_memory_sources", "passport_memory_sources.memory_id", "passport_memory_sources.passport_memory_id"],
    note: "4035 remains pending in the November14 production snapshot. PASSPORT_MEMORY_SOURCES now probes the private association before the owner command or People read; unavailable is explicit, and the mounted route test proves zero commands when the probe fails. This is a guarded rollout gap, not deployed functionality. Remove only after verified4035 application and snapshot refresh.",
  },
  rent_buddy_enabled: {
    classification: "guarded",
    objects: [
      "rb_accumulate_booking_tip_once()",
      "rab_approach()", "rab_assignment_unavailable()", "rab_attest_payer_reservation()", "rab_device_meetup()", "rab_elect_replacement()", "rab_late_rescues", "rab_late_rescues.arrival_by", "rab_late_rescues.offer_id", "rab_late_rescues.outcome", "rab_owner_action()", "rab_owner_reserve()", "rab_owner_review()", "rab_prestart_wait()", "rab_publish_from_source()", "rab_publish_rescue_route()", "rab_reconcile_owner_operation()", "rab_report_delay()", "rab_rescue_inbox()", "rab_shorten_rescue()", "rab_withdraw_unsubmitted()", "rab_attach_booking_addons()", "notification_dispatch_pending", "notification_dispatch_pending.claim_id", "notification_dispatch_pending.notification_id", "notification_dispatch_start()", "rab_accept_team_role()", "rab_answer_open_request()",
      "rab_appointment_notices",
      "rab_appointment_notices.id",
      "rab_appointment_notices.lease",
      "rab_appointment_notices.processed_at",
      "rab_cash_search_queue()",
      "rab_claim_appointment_notices()",
      "rab_claim_rescue_finance()",
      "rab_criteria_catalog",
      "rab_criteria_catalog.active",
      "rab_criteria_catalog.key",
      "rab_criteria_catalog.label",
      "rab_decide_booking_change()",
      "rab_raise_booking_change()",
      "rab_review_receipts()",
      "rab_review_right()",
      "rab_decide_segment()",
      "rab_due_slot_watches()",
      "rab_experience_editions",
      "rab_experience_editions.buddy_id",
      "rab_experience_editions.content",
      "rab_experience_editions.edition",
      "rab_experience_editions.series",
      "rab_expire_late_rescues()",
      "rab_expire_service_plans()",
      "rab_inventory_batches",
      "rab_inventory_batches.expires_at",
      "rab_inventory_batches.issued_at",
      "rab_inventory_batches.source_version",
      "rab_inventory_batches.terms",
      "rab_inventory_batches.terms_digest",
      "rab_inventory_batches.viewer_id",
      "rab_inventory_requests",
      "rab_inventory_requests.meeting_label",
      "rab_inventory_requests.terms",
      "rab_inventory_requests.terms_digest",
      "rab_inventory_requests.viewer_id",
      "rab_inventory_requests.zone",
      "rab_late_rescue_view()",
      "rab_market_offer_terms()",
      "rab_notify_slot()",
      "rab_open_booking_chat()", "rab_open_gap()",
      "rab_pilot_enrollments",
      "rab_pilot_enrollments.arm",
      "rab_pilot_enrollments.id",
      "rab_pilot_enrollments.traveler",
      "rab_plan_accept()",
      "rab_plan_discard()",
      "rab_plan_outgoing_agree()",
      "rab_plan_view()",
      "rab_publish_rescue_signals()",
      "rab_purge_approach()",
      "rab_radar_claim()",
      "rab_radar_visible()",
      "rab_read_inventory()",
      "rab_read_party_fence()",
      "rab_recovery_snapshot()",
      "rab_release_due_reviews()",
      "rab_reopen_gap()",
      "rab_repair_trip_projection()",
      "rab_request_flexible_times()",
      "rab_review_effects_backlog()",
      "rab_review_segment_correction()",
      "rab_session_agenda()",
      "rab_slot_watches",
      "rab_slot_watches.buddy_id",
      "rab_slot_watches.digest",
      "rab_slot_watches.id",
      "rab_slot_watches.notified_at",
      "rab_slot_watches.starts_at",
      "rab_slot_watches.viewer_id",
      "rab_studio_edit()", "rab_suggest_booking_changes()",
      "rab_watch_slot()",
      "rent_buddy_bookings.rab_agenda_revision",
      "rent_buddy_bookings.rab_assignment_ended_at",
      "rent_buddy_bookings.rab_generation", "rent_buddy_bookings.rab_meeting_label",
      "rent_buddy_bookings.rab_open_key",
      "rent_buddy_bookings.rab_quote_version", "rent_buddy_bookings.rab_request_id",
      "rent_buddy_bookings.rab_starts_at", "rent_buddy_bookings.rab_supersedes", "rent_buddy_bookings.rab_zone",
      "rent_buddy_earnings_ledger.platform_fee_basis_points",
      "rent_buddy_offers.rab_gap_plan",
    ],
    worksWithout: ["rb_accumulate_booking_tip_once()"],
    note: "Rescue, approach, payer reservation, coordination and source publications (4207, 4212, 4217, 4218, 4232, 4287, 4306, 4316): these routes ask the switch since they begin something new. The service client refuses each function until its own migration receipt matches, as before; a reader or an ending beside them does not ask the switch and is refused the same way. rab_starts_at and rab_zone (4202): the search for the booking of an emergency alert (lib/rentBuddySessionNow.ts) asks for them, and when they are refused it reads again without them, by the date and the start time; an alert is stored either way, and the people of its booking are read the same way (readBookingPeople in lib/rentBuddySafetyAlerts.ts). rab_meeting_label (4202): a suggestion of another meeting place. Sending one already needs the 4202 columns of the answer window and the function of 4372; the list of suggestions reads the present place apart, and without it says only the suggested one; accepting one is refused by the database and the suggestion stays open. rab_request_id: read only after the database refused a replacement with prior_payment_reconciliation_required, which only 4204 and 4392 raise; both come after the column. notification_dispatch_*: 4362 is in the tree, not in the production capture. The service client checks its migration receipt first; without it the notice that tells administrators of a Buddy safety alert is not stored, which is logged as an error and repeated while the alert is open (services/notifications/buddySafetyAlertNotifier.ts), and the alert itself and the person's request are unaffected. November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. The original 3601 earnings probe still guards estimates. Without 4483 a tip is added as before, by the function of 2330 (tipOnce in routes/rentABuddy.ts).",
  },
  trip_operational_projections_enabled: {
    classification: "guarded",
    objects: [
      "discovery_menu_visits", "discovery_menu_visits.kind", "discovery_menu_visits.place_id", "event_menu_kernel_add()", "trip_cancel_reviewed_reservation()",
      "trip_invitation_response_once()",
    ],
    note: "November snapshot predates these operations. The service refuses them unless the target ledger matches the v2 contracts. discovery_menu_visits (4265) is read only after the 4335 view answered; a refused read counts as nothing ever reviewed (ReviewedVenueHours.ts).",
  },
  // ── STRUCK OFF 2026-09-20: COMPASS_ENABLED ─────────────────────────────────
  //
  // The entry's own note said "Strike the 2996 objects when 2996 is applied to
  // production and recorded; the trails objects when 2910 is." Both were applied
  // on 2026-09-20 — 2996 at 19:46:26 UTC, 2997 at 19:49:28, 2910 at 19:56:45,
  // each with a schema_migration_ledger row and each rehearsed on production in a
  // rolled-back transaction first. Against snapshots/20260920-production-schema.json
  // none of the twelve objects is absent any more, so the ratchet reported
  // "STALE: KNOWN.COMPASS_ENABLED is no longer in the state" and the entry is
  // struck here rather than rewritten or narrowed. That rule is the reason a
  // resolved exemption cannot quietly outlive its cause; honouring it is the
  // point rather than an inconvenience, and it is the only honest way this list
  // shrinks.
  //
  // WHAT IT RECORDED, kept because the history is the useful part. Production had
  // COMPASS_ENABLED TRUE while it lacked twelve objects two closures name:
  //
  //   compass_conversations.trip_id / .status            2996 (compass-phase1-spec §1)
  //   trails, trails.id/.title/.lifecycle_status         2910 (Discovery Trails)
  //   content_trails and its trail_id/source_type/       2910
  //     source_id/content_state/created_at
  //
  // Nothing broke while it stood, because both readers probe before they name:
  // services/compass/CompassConversationService.ts (conversationSchemaReady) used
  // the legacy conversation shape when the two columns were missing, and
  // services/media/MediaActionResolver.ts `compileExperiencePlan` probed `trails`
  // with the lib/capability sentinel and refused `source_unavailable` rather than
  // naming a column of a table that did not exist — which is what made the entry
  // `guarded` rather than `unguarded`. The trails objects had entered this closure
  // only on 2026-09-20, with census-compass CM-02, via the
  // `compile_plan_from_experience` tool.
  //
  // WHAT THAT CLOSES, AND WHAT IT DOES NOT. It closes the SCHEMA half of
  // `capability = FLAG_ENABLED && SCHEMA_CAPABILITY_READY` for COMPASS_ENABLED:
  // the registry line now reads "missing in production: none", so the flag is no
  // longer ON over a database that cannot answer it, and /api/v1/discovery/trails
  // no longer reads a missing relation. It does NOT mean the Trail features run:
  // 2910 created all six tables EMPTY, so a Trail plan compiles over no rows, and
  // 2997's lineage columns are still only written by the probe-guarded path.
  // Applied is not enabled.
  //
  // 2997's three columns (compass_served_recommendations.revoked_at /
  // revocation_reason, compass_outcome_events.weight_nudge) were never listed
  // here — they are named by compass/CompassOutcomeEngine.ts, reached from routes
  // no flag gates, so the ratchet never saw them under this flag. They were
  // carried in checkMissingLiveColumns' PENDING LIVE APPLY block and were struck
  // from it on the same day and for the same reason.

  // ── Guarded: the contract refuses before the failing call ───────────────────
  //
  // `media_canonical_enabled` WAS HERE, and it was THE founding case of this whole
  // file. STRUCK 2026-09-16, by this check's own instruction: once 2470 was applied
  // the state the entry described stopped existing, and the STALE rule fired —
  // "KNOWN.media_canonical_enabled is no longer in the state. Strike the entry."
  // That rule is the reason a resolved exemption cannot quietly outlive its cause,
  // so honouring it is the point rather than an inconvenience.
  //
  // What it recorded, kept because the history is the useful part: production had
  // media_canonical_enabled TRUE while media_assets lacked captured_at, provenance
  // and intelligence_eligibility, so lib/mediaAssets.ts refused before building a
  // payload (outcome `refused_schema`, error-level log) rather than issuing an
  // upsert PostgREST would reject with 42703. It reads "missing in production:
  // none" now. The owner took MEDIA_CANONICAL_FLAG as ORDER B on 2026-09-16 and
  // 2470 was applied; see snapshots/20260916d-production-schema.json for the
  // measured before/after, including that all 8 existing rows survived.

  // ── STRUCK OFF 2026-09-17: safe_return_enabled and
  //    safe_return_trusted_circle_alerts_enabled ──────────────────────────────
  //
  // Both entries said, in their own notes, "Remove once 2780/2794 are applied to
  // production (owner's Batch C)." They were applied — 2780 on 2026-09-16
  // 20:51:19 UTC and 2794 at 21:00:38, both with ledger rows — so the ratchet
  // reported them STALE on the next run and they are struck off here rather than
  // rewritten. That is the only honest way to shrink this list: the entry is
  // removed because the state it described ended, not because someone judged it
  // no longer interesting.
  //
  // WHAT THAT CLOSES, AND WHAT IT DOES NOT. It closes the SCHEMA half for these
  // two flags: production now has trip_subgroups, trip_subgroup_members and
  // safe_return_sessions.subgroup_id, so a Safe Return session CAN carry a
  // subgroup and SafeReturnNotificationService's read can resolve. It does not
  // mean the subgroup branch runs. That branch is behind
  // tripOperationalProjectionsGate, and trip_operational_projections_enabled is
  // still FALSE in production, so POST /me/safe-return/sessions still refuses
  // feature_disabled before either table is read and a solo or full-crew Safe
  // Return still runs exactly the pre-2794 code. Applied is not enabled.
  //
  // The boundary those tables enforce was exercised on portava-ci 2026-09-17
  // under a real `authenticated` role and a real auth.uid(), and it is narrower
  // than "subgroup members only": trip_subgroups and trip_subgroup_members are
  // readable by the WHOLE CREW (both policies gate on authz.is_trip_crew), so a
  // crew member outside the subgroup sees the subgroup and its membership. What
  // they do not see is the session: safe_return_sessions carries a single
  // owner-only policy (srs_own, auth.uid() = user_id) and the crew member
  // outside the subgroup read 0 rows, as did a non-member of the trip. So
  // subgroup_id on that table is metadata for the notify path, NOT a read grant,
  // and nothing about 2794 widened who can see a Safe Return session.

  // ── Added 2026-09-25: the intel contributor token, ahead of its migration ──
  //
  // Two entries, ONE object and ONE call site: intel_capture_quick_signal and
  // intel_trail_followup are the two flags that open
  // services/intel/IntelCaptureService.writeObservation (surfaceFlagEnabled), so
  // the same closure is charged to both. They are struck together.
  //
  // Placed at the END of this map on purpose: inserting above shifts the line
  // numbers census-compass.md cites into this file, and check-doc-citations
  // catches that. Keep new entries here.
  /* intel_capture_quick_signal: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  /* intel_trail_followup: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  // census-discovery §91 (lane W10-I) listed COMPASS_V1_RULE_BASED_ENABLED here: the Compass-gated GET /discovery
  // handler reaches rankForViewer, whose §85 post-rank stages name 3484's three compass_city_confidence columns
  // and 2892's place_momentum, both unapplied in production. STRUCK by census-discovery §93 (lane W11-X1) because
  // the ratchet reported it STALE, and for a stated reason that is NOT an apply: §93's DV-31 hunk (H-W10R1-1) makes
  // rankForViewer call a pure gate helper (pdeRediscoveryRetestStage → planRediscoveryRetest, which reads
  // discovery_trend_rediscovery_retest_enabled and names no schema), and this scan's GATE BOUNDARY is function-
  // granular: rankForViewer is now "gated somewhere inside", so the Compass closure stops there and the same seven
  // objects are charged to the nearest gate instead — LATENT under discovery_trend_rediscovery_retest_enabled
  // (3475, no row in production). The runtime facts D-W10-I-9 recorded are UNCHANGED: with every §85 flag FALSE,
  // pdePostRankStages returns before either read; the provenance read also needs 3484's own flag and 2289, the
  // inventory read 3481; absence degrades to `columns_absent` / a named failed read. Nothing reads them in
  // production. RESTORE the §91 entry verbatim (census-discovery §91.1, register D-W10-I-9) if the retest call
  // leaves rankForViewer, or when this scan's boundary becomes flow-sensitive; strike nothing else on this basis.
  //
  //
  //
  //
  //
  // ── Added 2026-10-03: 3560 is in the tree, not yet in production ───────────
  //
  // 3560_creator_fatigue_increment_rpc.sql brings increment_creator_fatigue_batch()
  // into the canonical chain; until now it existed only in the frozen root, so this
  // scan could not resolve the name and never charged it. discovery_serve_log_enabled
  // is ON in production and its closure reaches lib/rankLog.ts upsertCreatorFatigueAsync.
  /* discovery_serve_log_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  // ── Added 2026-10-08: D-66 Trail review state on the media side, ahead of 3977 ──
  //
  // Lead ruling D-66 (review before visible) makes services/media/MediaActionResolver.ts
  // read trails.review_state at two doors: compileExperiencePlan (reached under
  // COMPASS_ENABLED by the compile_plan_from_experience tool) and withTrailDoThisAction
  // (the media rail's "Do this trail", reached from resolveMediaActions, whose Compass
  // read is the gate the scan charges it to). 3977 is in the tree, not in production.
  /* COMPASS_ENABLED: struck off 2026-10-24: no longer in this state against the 20261024 production capture */











  // ── Added 2026-10-11: 3753 (location share purpose) is in the tree, not in production ──
  //
  // Placed at the END of this map, as the note above asks, so no cited line moves.
  /* trip_crew_live_share_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  /* trip_crew_map_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  // ── Added 2026-10-12: 3771 (per-device iOS time-sensitive capability) is in the tree, not in production ──
  /* push_notifications_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */





  // ── Added 2026-10-18: 3826/3827 (Layover flight connections, L165 lane B1-F) are in the tree, not in production ──
  /* airport_mode_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */









  /* layover_plans_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */
  /* safe_return_enabled: struck off 2026-10-24: no longer in this state against the 20261024 production capture */
  // ── Added 2026-12-18: 4202, 4297, 4361, 4367, 4375 and 4377 are in the tree, not in production ──
  COMPASS_ENABLED: { classification: "guarded", objects: ["compass_commit_memory()", "post_entity_mentions", "post_entity_mentions.end_char", "post_entity_mentions.event_id", "post_entity_mentions.place_id", "post_entity_mentions.post_id", "post_entity_mentions.start_char"], note: "4367 and 4375 are in the tree, not in the production capture. The service client checks each migration receipt first: a Compass memory commit throws instead of reporting a save, and a post with links is refused before it is written." },
  DISCOVERY_DIVERSITY_ENABLED: { classification: "guarded", objects: ["post_entity_mentions", "post_entity_mentions.end_char", "post_entity_mentions.event_id", "post_entity_mentions.place_id", "post_entity_mentions.post_id", "post_entity_mentions.start_char"], note: "4375 is in the tree, not in the production capture. The service client checks its migration receipt before the mention probe, insert or read: a post with links is refused before it is written, and a feed read keeps its ordinary text without links." },
  PORTAVA_PUBLISHER_BOOST_ENABLED: { classification: "guarded", objects: ["post_entity_mentions", "post_entity_mentions.end_char", "post_entity_mentions.event_id", "post_entity_mentions.place_id", "post_entity_mentions.post_id", "post_entity_mentions.start_char"], note: "4375 is in the tree, not in the production capture. The service client checks its migration receipt before the mention probe, insert or read: a post with links is refused before it is written, and a feed read keeps its ordinary text without links." },
  media_neighborhood_only_mode_enabled: { classification: "guarded", objects: ["post_entity_mentions", "post_entity_mentions.end_char", "post_entity_mentions.event_id", "post_entity_mentions.place_id", "post_entity_mentions.post_id", "post_entity_mentions.start_char", "discovery_menu_visits", "discovery_menu_visits.place_id", "event_menu_contexts", "event_menu_contexts.id", "event_menu_contexts.origin", "event_menu_source_terms", "event_menu_source_terms.place_id"], note: "4375 is in the tree, not in the production capture. The service client checks its migration receipt before the mention probe, insert or read: a post with links is refused before it is written, and a feed read keeps its ordinary text without links. lib/places/postPlace.ts asks the three menu tables (4260, 4265) before it deletes a post's place; an absent table holds nothing, so the answer is exact without them." },
  media_perspective_vantage_enabled: { classification: "guarded", objects: ["post_entity_mentions", "post_entity_mentions.end_char", "post_entity_mentions.event_id", "post_entity_mentions.place_id", "post_entity_mentions.post_id", "post_entity_mentions.start_char", "discovery_menu_visits", "discovery_menu_visits.place_id", "event_menu_contexts", "event_menu_contexts.id", "event_menu_contexts.origin", "event_menu_source_terms", "event_menu_source_terms.place_id"], note: "4375 is in the tree, not in the production capture. The service client checks its migration receipt before the mention probe, insert or read: a post with links is refused before it is written, and a feed read keeps its ordinary text without links. lib/places/postPlace.ts asks the three menu tables (4260, 4265) before it deletes a post's place; an absent table holds nothing, so the answer is exact without them." },
  discovery_trend_rediscovery_retest_enabled: { classification: "guarded", objects: ["rank_events.first_visible_at"], note: "4297 is in the tree, not in the production capture. The service client checks its migration receipt before the learning read; a refusal reports read_failed and moves no ranking." },
  find_your_circle_enabled: { classification: "guarded", objects: ["rent_buddy_bookings.rab_accepted_version", "rent_buddy_bookings.rab_quote_retired", "rent_buddy_bookings.rab_quote_version", "rent_buddy_bookings.rab_starts_at"], note: "4202 is in the tree, not in the production capture. The service client checks its migration receipt before Pulse reads the quote columns; a refusal drops only the booking cards." },
  memory_public_feed_projection_enabled: { classification: "guarded", objects: ["memory_public_feed_scoped()"], note: "4377 is in the tree, not in the production capture. The service client checks its migration receipt before the place-scoped feed call; a refusal answers unavailable and never falls back to the unscoped feed." },
  push_notifications_enabled: { classification: "guarded", objects: ["push_retry_queue.claim_nonce", "auth_sessions_ended()", "notification_devices.auth_session_at", "notification_devices.auth_session_id"], note: "4387 provides the retry claim and 4414 provides ended-session filtering. Verify both receipts before enabling push on this server." },
  stories_enabled: { classification: "guarded", objects: ["publish_story()"], note: "The service client requires the 4410 checksum before publication. An unverified receipt returns 503 even for an older client. Cancellation is independently guarded and remains available when sharing is disabled." },
  safe_return_live_share_enabled: {
    classification: "guarded",
    objects: ["safe_return_start_live_share()"],
    note: "4452 adds keyed starts. Without its receipt the contacts route omits support. When the command is missing a first keyed request is refused and a recovery is unconfirmed. Neither falls back to an unkeyed start (safeReturnShareGrant.test.ts).",
  },
  safe_return_enabled: { classification: "guarded", objects: ["layover_safe_return_link_next()", "safe_return_start_live_share()", "rent_buddy_bookings.rab_accepted_version", "rent_buddy_bookings.rab_quote_retired", "rent_buddy_bookings.rab_quote_version", "rent_buddy_bookings.rab_starts_at", "start_reviewed_safe_return()", "safe_return_pending_alerts", "safe_return_pending_alerts.attempt", "safe_return_pending_alerts.audience", "safe_return_pending_alerts.missed_at", "safe_return_pending_alerts.retry_at", "safe_return_pending_alerts.session_id"], worksWithout: ["layover_safe_return_link_next()"], note: "Without the matching 4452 receipt the contacts route omits receipt support. If the operation is missing a keyed start cannot report success. 4202, 4361 and 4413 are in the tree, not in the production capture. The service client checks each migration receipt first: Pulse drops only the booking cards, and a reviewed Safe Return start answers unavailable, never a retry as a legacy start. Without 4477 a layover has room for one link to a timer, and a link that was never used makes room for the next (LayoverSafeReturnService.ts)." }, safe_return_trusted_circle_alerts_enabled: { classification: "guarded", objects: ["safe_return_pending_alerts", "safe_return_pending_alerts.attempt", "safe_return_pending_alerts.audience", "safe_return_pending_alerts.missed_at", "safe_return_pending_alerts.retry_at", "safe_return_pending_alerts.session_id"], note: "4413 is in the tree, not in the production capture. Without its receipt the service client refuses the pending alert reads and writes, and each refusal is logged. The first alerts of a missed check-in are still sent; only the repeat after an interrupted delivery is missing until 4413 is applied." },
};

// ── Declared-by-a-migration ──────────────────────────────────────────────────

function listSql(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => join(dir, f));
}

/** Functions any migration or the baseline creates: `CREATE [OR REPLACE] FUNCTION [public.]name(`. */
function declaredFunctions(): Set<string> {
  const out = new Set<string>();
  const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(/gi;
  const files = [BASELINE, ...MIGRATION_DIRS.flatMap(listSql)];
  for (const f of files) {
    if (!existsSync(f)) continue;
    const sql = stripSqlComments(readFileSync(f, "utf8"));
    for (const m of sql.matchAll(re)) out.add(m[1]!);
  }
  return out;
}

/**
 * WHY THIS SETS `process.exitCode` AND RETURNS RATHER THAN CALLING `process.exit`.
 *
 * Node's stdout and stderr are ASYNCHRONOUS when they are pipes, which is what
 * they are whenever this script is run by another process rather than by a
 * human — `spawnSync` in src/test/flagSchemaPrerequisites.test.ts, and every CI
 * step that captures output. `process.exit()` does not wait for a queued write,
 * so the last thing written before it can simply never arrive. What is written
 * last here is the FAIL block: the list of problems, which is the entire point
 * of the run.
 *
 * That is not a theory. Six runs of this script under CPU load, spawned with
 * pipes exactly as the test spawns it: four returned 27,662 bytes and the FAIL
 * block; two returned 20,695 and 21,546 bytes with the block missing — and all
 * six exited 1. A reader who trusts the exit code sees a failure with no
 * reason attached; a reader who greps the output sees a clean run. The test
 * that greps for a specific failure line went red on CI for exactly this, while
 * passing in isolation, which is what "flaky" turned out to mean.
 *
 * Setting `exitCode` lets main() return, the event loop drain, and Node exit on
 * its own once the writes have landed. The exit code is identical.
 */
function main(): void {
  const started = Date.now();
  if (!existsSync(SNAPSHOT)) {
    console.error(`check:flag-schema-prerequisites: snapshot missing at ${SNAPSHOT}.`);
    process.exitCode = 2;
    return;
  }
  const freshness = checkSnapshotFreshness(SNAPSHOT);
  if (freshness.length) {
    console.error(`\ncheck:flag-schema-prerequisites: the snapshot cannot be trusted:`);
    for (const f of freshness) console.error(`  • ${f}`);
    console.error("");
    process.exitCode = 1;
    return;
  }
  const captured = loadProductionSnapshot(SNAPSHOT);
  // These checksum-bound observations belong only to the committed capture.
  // An explicit snapshot can describe a different database or a negative control.
  const snap = process.env.FLAG_SCHEMA_SNAPSHOT ? captured : withCatalogEvidence(captured);
  const canon = buildCanonicalSchema(BASELINE, MIGRATION_DIRS);
  const fns = declaredFunctions();
  const declares = {
    table: (t: string) => canon.columns.has(t),
    column: (t: string, c: string) => hasColumn(canon, t, c),
    fn: (n: string) => fns.has(n),
  };
  const declared = (ref: SchemaRef): boolean =>
    ref.kind === "function" ? declares.fn(ref.name)
      : ref.kind === "table" ? declares.table(ref.name)
        : (isModelled(canon, ref.table!)
          ? hasColumn(canon, ref.table!, ref.name) || (!ref.writesColumn && canon.computedFields.get(ref.table!)?.has(ref.name) === true)
          : declares.table(ref.table!));

  const scan = scanFlagReads(SRC, undefined, snap.flags);
  const findings = evaluateFlags(scan, snap, CAPABILITIES);
  const registry = evaluateRegistry(CAPABILITIES, snap, scan, declares, (rel) => {
    const p = join(SRC, rel);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  });

  const failures: string[] = [];
  const fail = (m: string) => failures.push(m);

  // ── Vacuity ───────────────────────────────────────────────────────────────
  if (snap.tables.size < 300) fail(`VACUOUS: snapshot has ${snap.tables.size} tables; production has >400. Wrong file?`);
  if (snap.flags.size < 100) fail(`VACUOUS: snapshot has ${snap.flags.size} flag rows; production has >150.`);
  if (scan.reads.length < 100) fail(`VACUOUS: only ${scan.reads.length} flag reads found under ${SRC}; the tree has hundreds.`);
  const refsSeen = scan.reads.reduce((n, r) => n + r.refs.length, 0);
  if (refsSeen < 500) fail(`VACUOUS: only ${refsSeen} schema references collected across all closures.`);
  const ageDays = (Date.now() - Date.parse(snap.capturedAt)) / 86_400_000;

  console.log(
    `check:flag-schema-prerequisites\n` +
      `  snapshot   ${snap.projectRef} captured ${snap.capturedAt} (${ageDays.toFixed(0)} days ago): ` +
      `${snap.tables.size} relations, ${snap.functions.size} functions, ${snap.flags.size} flag rows (${[...snap.flags.values()].filter(Boolean).length} on)\n` +
      `  canonical  ${canon.columns.size} tables from baseline + ${canon.sources.migrationFiles} migration files; ${fns.size} declared functions\n` +
      `  scan       ${scan.filesScanned} files, ${scan.reads.length} flag reads over ${findings.length} flags, ${refsSeen} refs; ` +
      `${scan.unresolvedReads.length} reads with an unresolvable flag argument`,
  );
  if (ageDays > 45) console.log(`  WARNING    snapshot is ${ageDays.toFixed(0)} days old; refresh it (see docs/architecture/flag-schema-capability.md)`);

  // ── Split each finding's absent objects into unapplied / undeclared ───────
  const rows = findings.map((f) => ({
    f,
    unapplied: f.missing.filter(declared),
    undeclared: f.missing.filter((m) => !declared(m)),
  }));

  const print = (title: string, list: typeof rows, detail: boolean) => {
    if (!list.length) return;
    console.log(`\n${title}`);
    for (const { f, unapplied, undeclared } of list) {
      const objs = [...new Set(unapplied.map((m) => m.key.split(".")[0]!.replace(/\(\)$/, "()")))];
      console.log(
        `  ${f.flag}  [production: ${f.production}]  ${f.reads.length} read(s), ${f.refCount} refs, ${f.unresolved} unresolved` +
          (detail ? "" : `  → ${unapplied.length} absent object(s) in ${objs.join(", ")}`),
      );
      if (!detail) continue;
      for (const m of unapplied) console.log(`      ABSENT (unapplied migration)  ${m.key}  ${m.file}:${m.line}`);
      for (const m of undeclared) console.log(`      absent (undeclared anywhere)  ${m.key}  ${m.file}:${m.line}`);
      if (REPORT) for (const r of f.reads) console.log(`      read ${r.file}:${r.line} (${r.reader})`);
    }
  };

  const isClass = (r: (typeof rows)[number]) => r.unapplied.length > 0 && r.f.production === "on";
  const unguarded = rows.filter((r) => isClass(r) && !r.f.registered);
  const registered = rows.filter((r) => isClass(r) && r.f.registered);
  const covered = (r: (typeof rows)[number]) => {
    const req = CAPABILITIES[r.f.flag]!.requires;
    const probes = new Set([...Object.keys(req.tables), ...requiredObjects(req)]);
    return r.unapplied.every(ref => probes.has(ref.key) || KNOWN[r.f.flag]?.worksWithout?.includes(ref.key) && callersWorkWithout(ref, (file) => readFileSync(join(SRC, file.replace(/^src\//, "")), "utf8")));
  };
  const guarded = registered.filter(covered);
  const partial = registered.filter(r => !covered(r));
  const latent = rows.filter((r) => r.unapplied.length > 0 && r.f.production !== "on");
  const undeclaredOnly = rows.filter((r) => r.unapplied.length === 0 && r.undeclared.length > 0);

  print(`UNGUARDED — flag ON in production, code names schema production lacks, no capability declared (${unguarded.length})`, unguarded, true);
  print(`GUARDED — same state, refused by lib/capability before the failing call (${guarded.length})`, guarded, true);
  print(`PARTIAL COVERAGE — the registered capability does not cover every absent dependency (${partial.length})`, partial, true);
  print(`LATENT — schema absent, flag OFF or no row in production; one UPDATE away from UNGUARDED (${latent.length})`, latent, REPORT);
  if (REPORT) print(`UNDECLARED ONLY — objects no migration creates; check:schema-references territory (${undeclaredOnly.length})`, undeclaredOnly, true);

  const guardedQueries = new Map(findings.flatMap(f => f.queryGuarded.map(ref => [ref.key, ref] as const)));
  if (guardedQueries.size) {
    console.log(`\nQUERY-GUARDED — absent objects refused at their own data access (${guardedQueries.size})`);
    for (const ref of guardedQueries.values()) console.log(`  ${ref.key}  ${ref.queryGuard}  ${ref.file}:${ref.line}`);
  }

  // ── Ratchet ───────────────────────────────────────────────────────────────
  const seenFlags = new Set<string>();
  for (const r of [...unguarded, ...registered]) {
    seenFlags.add(r.f.flag);
    const known = KNOWN[r.f.flag];
    const objs = r.unapplied.map((m) => m.key).sort();
    if (!known) {
      fail(
        `NEW INSTANCE OF THE CLASS: ${r.f.flag} is ON in production and its code names ${objs.join(", ")} which production lacks. ` +
          `Register it in lib/capability/registry.ts and wire the consumer, apply the migration, or turn the flag off — and add a KNOWN entry with a note.`,
      );
      continue;
    }
    const expected = r.f.registered ? "guarded" : "unguarded";
    if (known.classification !== expected) {
      fail(`STALE: KNOWN.${r.f.flag} is classified ${known.classification} but is now ${expected}. Update the entry.`);
    }
    const extra = objs.filter((o) => !known.objects.includes(o));
    const gone = known.objects.filter((o) => !objs.includes(o));
    if (extra.length) fail(`NEW OBJECT under ${r.f.flag}: ${extra.join(", ")} — the closure now names schema production lacks that KNOWN does not list.`);
    if (!extra.length && partial.includes(r) && known.classification === "guarded")
      fail(`INCOMPLETE GUARD: ${r.f.flag} has absent prerequisites outside its registered requirement.`);
    if (gone.length) fail(`STALE: KNOWN.${r.f.flag} lists ${gone.join(", ")} but that is no longer absent-and-referenced. Strike it.`);
  }
  for (const flag of Object.keys(KNOWN)) {
    if (!seenFlags.has(flag)) fail(`STALE: KNOWN.${flag} lists ${KNOWN[flag]!.objects.join(", ")} but is no longer in the state (flag off, migration applied, or the read is gone). Strike the entry.`);
  }

  // ── Registry ──────────────────────────────────────────────────────────────
  console.log(`\nREGISTRY — ${registry.length} capability declaration(s)`);
  for (const r of registry) {
    console.log(
      `  ${r.flag}  [production: ${r.production}]  missing in production: ${r.missingInProduction.length ? r.missingInProduction.join(", ") : "none"}; ` +
        `${r.readSites} read site(s)`,
    );
    if (r.undeclared.length) fail(`REGISTRY TYPO: ${r.flag} requires ${r.undeclared.join(", ")}, which no migration in the tree declares.`);
    if (r.badConsumers.length) fail(`REGISTRY WITHOUT A CONSUMER: ${r.flag}: ${r.badConsumers.join("; ")}. A capability nobody consults guards nothing.`);
    if (r.readSites === 0) fail(`REGISTRY OVER A DEAD FLAG: ${r.flag} is registered but nothing in the tree reads it.`);
  }

  if (scan.unresolvedReads.length && REPORT) {
    console.log(`\nUNRESOLVED flag arguments (${scan.unresolvedReads.length}) — reads this scan cannot attribute:`);
    for (const u of scan.unresolvedReads) console.log(`  ${u.file}:${u.line} ${u.reader}(${u.expr})`);
  }

  console.log("");
  if (failures.length) {
    console.log(`FAIL — ${failures.length} problem(s):`);
    for (const f of failures) console.log(`  • ${f}`);
    process.exitCode = REPORT ? 0 : 1;
    return;
  }
  console.log(
    `OK — ${unguarded.length} unguarded (all known), ${guarded.length} guarded, ${latent.length} latent; ${Date.now() - started} ms.` +
      (unguarded.length ? ` ${unguarded.length} unguarded entries remain: each is a feature that is ON and dead in production.` : ""),
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// THE LEDGER CORRECTION  (2026-09-22)
// ═════════════════════════════════════════════════════════════════════════════
//
// THIS FILE'S HEADER USED TO SAY SOMETHING FALSE, and it was quoted elsewhere
// as a standing fact. It read:
//
//   "Production has NO migration ledger (no schema_migration_ledger; Supabase's
//    own schema_migrations stops at 2272)"
//
// Both halves are wrong, and the second half is a TRAP rather than a stale
// reading. Measured read-only on production (ajrurzioarfkagpuxfnb) 2026-09-22:
//
//   public.schema_migration_ledger          EXISTS, created 2026-09-15, 465 rows,
//                                           20 with a 4-digit serial >= 2890
//   supabase_migrations.schema_migrations   103 rows, 96 of them post-cutover
//                                           14-digit timestamps
//   max(version) on that table              '2272'
//
// It does not "stop at 2272". Its MAXIMUM IS '2272' because that one text column
// holds bare serials AND 14-digit timestamps, and text order sorts every
// timestamp below a four-digit serial. The number was read correctly and meant
// something else. src/scripts/lib/migrationInventoryCore.ts carries the full
// reproduction, and src/scripts/reportMigrationInventory.ts is the instrument
// for the question this script deliberately does not ask.
//
// WHAT REMAINS TRUE, and is why this script still grades a frozen snapshot
// rather than reading a ledger: NEITHER TABLE IS AN INVENTORY. A Supabase
// dashboard apply writes no row in either; the CLI writes only
// supabase_migrations; this repository's own discipline writes only
// schema_migration_ledger; and 378 of the hand ledger's 465 rows are 'backfill'
// rows that assert a filename existed when 2254 ran and never that it ran. So
// "is migration N applied" still cannot be asked of production. "Does column X
// exist" can, and that is the question that matters here.

/**
 * Every recorded apply that is NEWER than the snapshot's watermark — the
 * staleness question — answered without ever comparing two version strings of
 * different formats.
 *
 * WHAT THIS REPLACED, AND WHY. The staleness test used to read:
 *
 *   // Versions are zero-padded timestamps, so lexicographic order IS chronological.
 *   const newest = versions.reduce((a, b) => (b > a ? b : a));
 *   if (newest > watermark) { … }
 *
 * True of production-applied-migrations.json TODAY — all 126 entries are
 * 14-digit — and enforced nowhere, while that file is documented as being taken
 * FROM supabase_migrations.schema_migrations, which is the column that is NOT
 * single-format. On production that column's maximum is '2272', a pre-cutover
 * serial that sorts above every 14-digit timestamp. One hand-added serial entry
 * here and `newest` silently becomes a number from before the cutover, the
 * comparison can never fire, and the tripwire goes quiet WITHOUT EVER FAILING —
 * which is the failure mode this check was written against, reproduced inside
 * the check itself.
 *
 * THREE RULES, and each one is strictly stricter than the line above:
 *
 *   1. A version of the SAME format as the watermark is compared to it, which
 *      is safe: both are fixed-width zero-padded digits, so text order is
 *      chronological WITHIN a format. compareVersions() is what establishes
 *      that they share a format; it refuses rather than guessing.
 *   2. A version of a DIFFERENT format, or one of no recognised format, CANNOT
 *      be placed relative to the watermark. It is counted as LATE anyway and
 *      named in its own problem. Fail closed: an entry whose position is
 *      unknown might be after the capture, and the cost of assuming it is not
 *      is a snapshot silently graded against a production that moved.
 *   3. profileVersionColumn() reports a mixed column as its own problem, so the
 *      state that hides defect (1) is visible even on a run where nothing is
 *      late.
 *
 * Nothing here can pass what the old line failed: every version the old
 * comparison would have called late is either the same format (rule 1, still
 * late) or a different one (rule 2, late by default).
 */
function entriesAfterWatermark(
  migrations: readonly { version?: unknown; name?: unknown }[],
  watermark: string,
  problems: string[],
): string[] {
  const late: string[] = [];
  const unplaceable: string[] = [];

  for (const m of migrations) {
    const version = String(m?.version ?? "");
    if (version === "") continue;
    const label = `${version} ${String(m?.name ?? "")}`.trim();
    const cmp = compareVersions(version, watermark);
    if (!cmp.ok) {
      unplaceable.push(label);
      late.push(label);
      continue;
    }
    if (cmp.value > 0) late.push(label);
  }

  if (unplaceable.length > 0) {
    problems.push(
      `${unplaceable.length} entr(y/ies) in production-applied-migrations.json carry a version that cannot ` +
        `be ordered against the snapshot watermark ${watermark}: ${unplaceable.join(", ")}. They are counted ` +
        "as LATE rather than ignored, because an entry whose position is unknown might be after the capture " +
        "and a tripwire that assumes otherwise is the defect this check exists to catch.",
    );
  }

  // The shape of the column itself, reported even when nothing is late, so the
  // state that would hide a stale snapshot is visible before it hides one.
  const profile = profileVersionColumn(
    migrations.map((m) => String(m?.version ?? "")).filter(Boolean),
  );
  if (profile.mixed) {
    problems.push(
      "production-applied-migrations.json mixes version formats (" +
        profile.formats.map((f) => `${f}=${profile.counts[f]}`).join(", ") +
        "). A mixed column has no maximum: MAX over it returns a bare serial — on production, '2272' — " +
        "which is OLDER than almost every row it was asked to dominate. Put every entry in one format.",
    );
  }

  return late;
}

/** `worksWithout` for every file that calls the function for a flag: one that has another way says nothing about the others. */
export function callersWorkWithout(ref: SchemaRef, read: (file: string) => string): boolean {
  return ref.files.every((file) => worksWithout(read(file), ref.key));
}

// Consumers import KNOWN and the freshness guard without running the full CLI
// or inheriting its exit status. Direct invocation still runs every check.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
