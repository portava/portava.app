/**
 * Static writerless-read check — `check:writerless-reads`.
 *
 * THE DEFECT THIS EXISTS FOR
 * --------------------------
 * A table that this server READS and that NOTHING anywhere WRITES. Every such
 * read returns zero rows, in every environment, forever. The query is
 * well-formed, the columns exist, the enum labels are valid, the types check,
 * and the test suite is green — because a query against an empty table is
 * indistinguishable from a query against an empty fixture. Every existing guard
 * looks at the SHAPE of the query; this one asks whether the data can exist at
 * all.
 *
 * Two confirmed instances, both of which survived years of review:
 *
 *   `activity_events` — four of the five CreatorActivityScore components plus
 *   both penalties read it. Its only writer was an internal-secret-gated route
 *   nothing called, so 0.70 of the score's weight was structurally zero and a
 *   real score was the new-user floor of 10. The scheduler had the same shape
 *   twice: its candidate pool was (rows only it writes) UNION (activity_events
 *   actors), both empty forever, so no creator was ever scored a first time.
 *
 *   `public.circles` — seven readers, no writer in server TS, client TS, or
 *   SQL, and no circle-creation UI. One reader is an AUTHORIZATION predicate,
 *   so it denies every user, silently. The product's real "Circle" is the pair
 *   table `circle_memberships`; `public.circles` is an abandoned named-group
 *   design.
 *
 * WHAT COUNTS AS A WRITER
 * -----------------------
 * Deliberately generous, because a false failure here blocks unrelated work:
 *   - `.insert/.upsert/.update/.delete` in server TS (this workspace), OR
 *   - the same in client TS (the client writes plenty via PostgREST), OR
 *   - `INSERT INTO` / `UPDATE … SET` / `COPY … FROM` anywhere in SQL, including
 *     inside a function or trigger body, in migrations or the baseline.
 * `.delete()` counts as a writer: you cannot delete rows that never exist, so
 * its presence is evidence the table is populated by something.
 *
 * A dynamic `.from(expr)` anywhere makes attribution incomplete, and the run
 * says so rather than pretending otherwise.
 *
 * NOT EVERY WRITERLESS TABLE IS A DEFECT
 * --------------------------------------
 * Three legitimate shapes, and the ratchet below records which is which:
 *   - externally seeded reference data (`fsq_places`, `canonical_locations`)
 *   - a deliberately empty, human-curated allowlist — `protected_zones` is
 *     documented as exactly this in migration 2217, and its emptiness is the
 *     fail-closed default, not a bug. (`intel_live_promoted_scopes` was the
 *     other example until 2430 gave it a service-owned writer for the human
 *     decision to travel through; an allowlist whose writer exists but whose
 *     trigger is a person is no longer this check's business.)
 *   - a legacy decoy superseded by another table, pending removal
 * Each entry must say which, and why. An entry with no reason is a dead lane
 * wearing a note.
 *
 * Usage (from artifacts/api-server):
 *   pnpm run check:writerless-reads
 *   pnpm run check:writerless-reads -- --verbose
 *
 * Exit 0 → every writerless read is on the ratchet with a stated reason.
 * Exit 1 → a new one appeared, or a ratcheted one was fixed and not struck off.
 */
import { resolve, dirname, relative } from "node:path"; import { createHash } from "node:crypto"; import { readFileSync } from "node:fs"; // one line so cited lines hold
import { fileURLToPath } from "node:url";
import {
  extractTableAccess,
  collectStringLiterals,
  listSourceFiles,
  extractSqlWrittenTables,
  extractViewNames,
  listSqlFiles,
} from "./lib/tableAccessExtract.js";

const __dir = dirname(fileURLToPath(import.meta.url));
export const API_ROOT = resolve(__dir, "../..");
export const REPO_ROOT = resolve(API_ROOT, "../..");

/** Server code whose reads are judged. */
export const SERVER_DIRS = [
  resolve(API_ROOT, "src/routes"),
  resolve(API_ROOT, "src/services"),
  resolve(API_ROOT, "src/lib"),
  resolve(API_ROOT, "src/compass"),
  // census-trips §61 moved the Trips kernel, its services and its projections
  // to src/domain/trips/ and the routers to src/server/trips/. Their writes
  // attribute tables (trip_crew_location_preferences, trip_readiness_items)
  // that would otherwise read as written by nothing; their reads are judged.
  resolve(API_ROOT, "src/domain"),
  resolve(API_ROOT, "src/server"),
];
/** Additional places a WRITE may live. Reads here are not judged. */
export const WRITER_ONLY_DIRS = [
  resolve(API_ROOT, "src/scripts"),
  resolve(REPO_ROOT, "travel-buddy-standalone/src"),
  resolve(REPO_ROOT, "travel-buddy-standalone/app"),
];
export const SQL_DIRS = [
  resolve(API_ROOT, "src/migrations"),
  resolve(API_ROOT, "migrations"),
  resolve(API_ROOT, "baseline"),
];

/**
 * Tables this server reads that nothing writes — a RATCHET, not an allowlist.
 *
 * Counts are EXACT, so this fails in both directions: a new writerless read at
 * a listed table fails, and one that gained a writer but was not struck off
 * fails too. Entries whose `reason` is "dead lane" must reach zero.
 */
export const KNOWN_WRITERLESS_READS: Record<
  string,
  { readers: number; classification: "external-seed" | "human-allowlist" | "legacy-decoy" | "dead-lane"; note: string }
> = {
  // ── DEAD LANES — each of these must reach zero ────────────────────────────
  circle_member_visibility_overrides: {
    readers: 2,
    classification: "dead-lane",
    note:
      "The table is real (0108_circle_schema_tracked.sql:250, present in both live schemas) and " +
      "carries an owner-writable RLS policy (user_id = auth.uid()), so a client COULD write it " +
      "directly — but nothing does. No server TS, no client TS, no SQL, and the " +
      "app/circle-context-settings.tsx screen that would own the preference never names the " +
      "table. Both readers are lib/mediaVisibility (the directional hide_from_me / hide_me_from " +
      "resolver), added with the §6.1 contextual-visibility enforcement: the READ half is now " +
      "correct and mutation-proved, and with no producer it simply finds no rows and allows, " +
      "which is the same answer the surfaces gave before it existed. Nothing regressed; the " +
      "feature is inert until the settings screen writes a row. Needs the write path, or a " +
      "product ruling that the preference is not shipping — in which case the readers go with it.",
  },
  circles: {
    readers: 11,
    classification: "dead-lane",
    note:
      "No writer in server TS, client TS or SQL, and no circle-creation UI. The product's " +
      "actual Circle is the PAIR table circle_memberships(user_id, other_id); public.circles " +
      "is an abandoned named-group design. Nine readers are inert; the tenth (circleOwner, routes/events.ts, 2026-12-23) refuses an event for a circle that has no row here. The eleventh (ownFolders.ts, 2026-12-24) keeps the picture such a row names when an account is deleted. And the user-visible cost " +
      "is a dead end in event creation: the composer offers 'Circle members' visibility, " +
      "refuses to advance without a circleId, and points at a create screen that does not " +
      "exist. Needs a product ruling — delete the readers, or build the create path.",
  },
  compass_user_profiles: {
    readers: 1,
    classification: "dead-lane",
    note: "The Pulse Live rail's 'Compass picks' section never emits an item.",
  },
  compass_explanation_reasons: {
    readers: 1,
    classification: "dead-lane",
    note:
      "A DB-override table with no write path, so the 'Why am I seeing this?' override never " +
      "applies and the hardcoded reasons are the only ones that can ever show.",
  },
  post_impressions: {
    readers: 1,
    classification: "dead-lane",
    note:
      "Profile analytics reads existing impressions by created_at. No application writer records new " +
      "impressions here, so this table still cannot supply a reliable reach denominator.",
  },
  // shared_moment_suggestions: struck off 2026-09-29 (testing-mode WP-07). The
  // recipient can now DISMISS a suggestion (routes/sharedMoments.ts, an UPDATE),
  // so the table has a writer by this check's definition. It still has NO
  // producer (nothing inserts an offer) — recorded in census-highlights-memories
  // §AA as undone, because a co-presence clustering producer is a consent call.

  // ── LEGACY DECOY — superseded, pending removal ────────────────────────────
  place_profiles: {
    readers: 1,
    classification: "legacy-decoy",
    note:
      "Superseded by discovery_places. getVerifiedPlaces() always returns empty, so the " +
      "Discovery and Compass 'verified place' lanes never fire. Same shape as the " +
      "user_location_preferences / location_preferences split fixed in #442: two tables for " +
      "one concept, with live readers left on the dead one.",
  },

  // ── HUMAN-CURATED ALLOWLISTS — empty ON PURPOSE, not defects ──────────────
  protected_zones: {
    readers: 3,
    classification: "human-allowlist",
    note:
      "Migration 2217 says so outright: 'SHIPS EMPTY BY DESIGN: which places are protected is " +
      "a policy decision with a named owner, not a schema decision, and the list of rows is " +
      "itself a map of exactly what it protects.' service_role only. Emptiness is the correct " +
      "fail-closed default. THREE readers since 2026-10-24 (census-map §55: routes/mapProjectionTemporal.ts dropped its private copy and reads through lib/protectedZoneStore.ts; lib/locateFriendsSession.ts keeps an uncached read for live location; pinned by src/test/protectedZoneSingleReader.test.ts). lib/discoveryTrendProducerPrivacy.ts asks only whether ANY active row exists, and fails closed both ways — an unreadable list blocks the unfiltered trend build (protected_zone_policy_unreadable), and any active zone blocks it until a per-row filter exists (protected_zone_filter_required); only a readable, empty list lets it run.",
  },
  rab_pilot_markets: {
    readers: 1,
    classification: "human-allowlist",
    note:
      "Operator-curated pilot configuration (migration 4227): which market and service run the " +
      "RAB Trips-gap pilot, and for which interval. service_role SELECT only, no client or server " +
      "writer by design. Per docs/qualification/rab/da-nang-release-gates.md, Operations records " +
      "the Da Nang row and its activation time when the pilot gates pass. The one reader, " +
      "GET /gaps in routes/rentBuddyProducts.ts, returns no windows while no market is active, so " +
      "emptiness is the correct fail-closed default. The 4227-4230 SQL functions join it as well.",
  },
  // intel_live_promoted_scopes — STRUCK OFF 2026-09-07. Migration 2430 gave it a
  // writer (system_promote/withdraw/expire_intel_live_scope, called only by
  // lib/intelLiveScopePromotion.ts behind intel_live_scope_promotion_enabled,
  // seeded FALSE). It is STILL a human-curated allowlist — the writer records a
  // human decision with provenance, horizon and withdrawal; nothing promotes a
  // scope on its own. The table is still empty in production; that is now a
  // pending owner decision (which scope, on what evidence), not a missing lane.

  // ── EXTERNALLY SEEDED REFERENCE DATA ──────────────────────────────────────
  fsq_places: {
    readers: 3, // 3 since 2026-10-17: lib/inputAssistance/providerFederation.ts (Input G222/G237), a bounded read behind fsq_places_enabled (seeded FALSE), ranked below every Portava row
    classification: "external-seed",
    note:
      "Foursquare venue cache. Declared in REFERENCE_LOCATION_TABLES (lib/locationPurposes.ts) " +
      "as venue reference data, not personal location. Populated out of band.",
  },
  canonical_locations: {
    readers: 12, // 12 since 2026-12-24: services/airport/LayoverJourney.ts `stageLabels` reads id/kind/name/city for the stages that a trip's legs join, in ONE batched .in('id', …), to name a leg by its cities — a SELECT only, and a failed read leaves the kind of stage as the name and is said (`leg_labels_unreadable`), never taken for "no city". 11 since 2026-12-23: routes/memories.ts `loadNamedLocations` reads id/kind/lat/lng of the locations a Memory's own rows name, in ONE batched .in('id', …), to tell whether the Memory was made at a protected hidden gem — a SELECT only, and a failed read is thrown, never taken for "no gem". 10 since 2026-10-17: server/trips/readRoutes/tripStageMapLayer.ts `cityCentres` reads id/kind/lat/lng for a trip's city-anchored stages in ONE batched .in('id', …) — a SELECT only, failing CLOSED to an unread stage layer (census-trips wave-5 follow-up)
    classification: "external-seed",
    note:
      "Canonical city/region reference rows, also in REFERENCE_LOCATION_TABLES. Populated out " +
      "of band rather than by application code. FIVE readers since 2026-09-21, each a literal " +
      "`.from(\"canonical_locations\")` and each a plain reference lookup, never a write: " +
      "lib/mapTravelers.ts, lib/inputAssistance/personalization.ts, lib/inputAssistance/searchCandidates.ts " +
      "(canonicalCentroids; it was routes/discoverySearch.ts until census-discovery §70 moved the searchers, " +
      "the same one read site, so the count does not change), " +
      "lib/inputAssistance/taskContext.ts (which resolves a cityId to a display name for an " +
      "assistance task's context and fails soft to no city constraint), and — the one that " +
      "moved this count from 4 — `resolveVenueBindings` in lib/inputAssistance/gateway.ts. " +
      "THE PREVIOUS NOTE SAID THIS ENTRY IS 'the only thing that notices the FIFTH reader', " +
      "and it did exactly that: the reader below was written on 2026-09-21 and this check is " +
      "what caught it, in CI, on a tree whose author had run every other guard green. So the " +
      "count is raised again rather than the entry deleted, on the same reasoning. " +
      "WHAT THE FIFTH READER DOES, so a later reader can judge it without opening the file: " +
      "it resolves §17/G109 venue bindings, reading id/kind/name/display_name/country/" +
      "country_code for the deduped set of `discovery_places.canonical_location_id` links in " +
      "ONE batched `.in('id', …)` per request, only for GEO_PICKER_CONTEXTS. It is a SELECT " +
      "and nothing else, and it fails CLOSED: a failed read suppresses the binding entirely " +
      "rather than emitting one with a null country, because §17 prefills dependent fields " +
      "from that value and an outage rendered as `country: null` would write 'this venue is " +
      "in no country' into a field the user can see. EIGHT since 2026-09-27 (census-discovery §46, B01): lib/discoverySearchCanonical.ts adds THREE literal SELECT sites — the suggest Cities reader's prefix and contains reads over the stored fold `search_key`, and the centroid widening's one batched `.in('search_key', …)` — each a read of reference rows and nothing else; the suggest reads refuse on a failed read (D11) and the centroid read fails soft to an unplaced row. NINE since 2026-10-08 (lead ruling PR-D2-7c, census-input-intelligence §42.37): `nearestCatalogCity` in lib/inputAssistance/pasteExtraction.ts names a pasted coordinate from this registry INSTEAD of the third-party reverse geocoder — one literal SELECT of id/kind/name/lat/lng for city/town rows inside a bounded 0.5-degree box, limit 200, nearest within 40 km; a SELECT and nothing else, and a failed read is a failed paste item, never a no-match.",
  }, media_caption_asr_config: { readers: 1, classification: "external-seed", note: "Operator-provisioned singleton activation record (3983_media_caption_manifest.sql:16-25), NOT a dead lane. It ships EMPTY on purpose: no row, enabled=false, an unverified runtime or an empty language list all make readCaptionAsrConfig() (services/media/CaptionAsrService.ts:27-34) return null, so automatic transcription stays OFF; a read error answers degraded_unavailable. A row is written by an operator only after a self-hosted ASR runtime is verified (the CHECK requires runtime_verified_at and at least one language whenever enabled). No paid provider is wired." }, media_caption_translation_config: { readers: 1, classification: "external-seed", note: "Operator-provisioned singleton activation record (3987_media_caption_translation.sql:3-11), NOT a dead lane. It ships EMPTY on purpose: no row, enabled=false, an unverified runtime or no allowed language pair keeps caption translation OFF (services/media/CaptionTranslationService.ts reads it at :26). A row is written by an operator only after a self-hosted translation runtime is verified (the CHECK requires runtime_verified_at and at least one pair whenever enabled)." },
  // ── THE FIVE PLANNED COUNTRIES (brief of 2026-12-26). The writer is a function of the database, on purpose: the server may not
  // write these tables itself. It stands in a proposal without a number, which this check does not read. Once the file has a
  // number the writer is found and the entry goes stale, which this check says.
  safety_restrictions: { readers: 3, classification: "external-seed", note: "Written by safety_restriction_impose() in safety_review.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  safety_cases: { readers: 2, classification: "external-seed", note: "Written by safety_case_propose() in safety_review.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  account_ending_notices: { readers: 1, classification: "external-seed", note: "Written by account_ending_notice_give() in safety_review.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  guide_eligibility: { readers: 1, classification: "external-seed", note: "Written by guide_eligibility_decide() in market_sellers.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  legal_holds: { readers: 1, classification: "external-seed", note: "Written by legal_hold_place() in records_and_requests.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  retention_failures: { readers: 1, classification: "external-seed", note: "Written by retention_failed() in records_and_requests.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  retention_tombstones: { readers: 1, classification: "external-seed", note: "Written by retention_apply() in records_and_requests.sql (src/test/db/proposals), called with rpc. The switch in front of it is off." },
  child_safety_contacts: { readers: 1, classification: "human-allowlist", note: "The current contact of each authority, written by the owner of the database by hand after somebody confirmed it (child_safety.sql). Empty until then, and the page says so." },
};

/** file -> text, for the crude "is this route path mentioned anywhere else" test. */
function readAllSourceText(dirs: string[], repoRoot: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of dirs) {
    for (const f of listSourceFiles(d)) {
      // Keyed RELATIVE to the repo root, because the write sites this is compared
      // against are relative. Keying by absolute path means the defining file
      // never matches itself, so its OWN definition of the route counts as an
      // external caller and the table is silently never reported.
      //
      // The VALUE is the file's string literals only, never its raw text. Prose
      // defeats a text search: the doc comment above the route, and the comments
      // in checkWriterlessReads.ts describing this very defect, all contain
      // "/internal/activity-events".
      out.set(relative(repoRoot, f), collectStringLiterals(f));
    }
  }
  return out;
}

export interface Writerless {
  table: string;
  readers: number;
  sites: string[];
}

export interface UnreachableProducer {
  table: string;
  readers: number;
  routePath: string;
  writerSite: string;
}

/**
 * Tables whose ONLY writers sit inside internal-secret-gated routes that nothing
 * in the repo calls.
 *
 * This is the second half of the defect, and the half that the plain
 * writerless check CANNOT see. `activity_events` had a writer —
 * POST /internal/activity-events — so it never looked dead. That route is gated
 * on the internal-service secret and is called by NOTHING: not this server, not
 * the client, not a scheduler, not a trigger. The table was therefore just as
 * empty as one with no writer at all, and it cost 0.70 of the creator-activity
 * score's weight.
 *
 * "Called by nothing" is judged by searching the repo for the route's path
 * string outside its own definition. That is deliberately crude and errs toward
 * silence: any mention at all — a client fetch, a scheduler, a doc listing it
 * as live — counts as a caller and the table is not reported.
 */
export function findUnreachableProducers(
  reads: Map<string, { file: string; line: number }[]>,
  writes: Map<string, { file: string; line: number; routePath?: string; internalGated?: boolean }[]>,
  pathIsReferencedElsewhere: (routePath: string, definedIn: string) => boolean,
): UnreachableProducer[] {
  const out: UnreachableProducer[] = [];
  for (const [table, sites] of reads) {
    const w = writes.get(table);
    if (!w || w.length === 0) continue; // the plain writerless check owns this case
    // every writer must be an internal-gated route handler
    if (!w.every((x) => x.internalGated === true && typeof x.routePath === "string")) continue;
    const unreferenced = w.filter((x) => !pathIsReferencedElsewhere(x.routePath!, x.file));
    if (unreferenced.length !== w.length) continue; // at least one route has a caller
    const first = unreferenced[0]!;
    out.push({
      table,
      readers: sites.length,
      routePath: first.routePath!,
      writerSite: `${first.file}:${first.line}`,
    });
  }
  return out.sort((a, b) => b.readers - a.readers || a.table.localeCompare(b.table));
}

/** Pure core, so a test can drive it against fixtures. */
export function findWriterless(
  reads: Map<string, { file: string; line: number }[]>,
  writtenAnywhere: Set<string>,
): Writerless[] {
  const out: Writerless[] = [];
  for (const [table, sites] of reads) {
    if (writtenAnywhere.has(table)) continue;
    out.push({
      table,
      readers: sites.length,
      sites: sites.map((s) => `${s.file}:${s.line}`),
    });
  }
  return out.sort((a, b) => b.readers - a.readers || a.table.localeCompare(b.table));
}

export function partition(
  found: Writerless[],
  ratchet: typeof KNOWN_WRITERLESS_READS,
): { fresh: Writerless[]; known: Writerless[]; stale: string[]; miscounted: string[] } {
  const fresh: Writerless[] = [];
  const known: Writerless[] = [];
  const miscounted: string[] = [];
  for (const w of found) {
    const entry = ratchet[w.table];
    if (!entry) { fresh.push(w); continue; }
    known.push(w);
    if (entry.readers !== w.readers) {
      miscounted.push(`${w.table} — ratchet says ${entry.readers} reader(s), found ${w.readers}`);
    }
  }
  const seen = new Set(found.map((w) => w.table));
  const stale = Object.keys(ratchet).filter((t) => !seen.has(t));
  return { fresh, known, stale, miscounted };
}

/**
 * Views that exist only where PR 827 is installed (shared CI), so no migration
 * in this tree declares them. Read from the exact copy of its file, pinned by
 * digest, so nobody can excuse a real table by adding a CREATE VIEW there.
 * discovery_shadow_serves_visible selects from discovery_shadow_serves, which
 * lib/discoveryShadow.ts writes. discovery_shadow_retention_policy computes one
 * row from the retention flag. The reader falls back to the base table when
 * both are missing and the retention receipt is absent.
 */
export const REHEARSAL_VIEW_FILES: Readonly<Record<string, string>> = {
  "src/test/db/proposals/pr827_4075_discovery_shadow_event_retention.sql":
    "07b668988e727b9e26f1c9cffd08e3f8e2add0e1907735af002ec6739e2e67f3",
};

export function rehearsalViews(files = REHEARSAL_VIEW_FILES, root = API_ROOT): Set<string> {
  return extractViewNames(Object.entries(files).map(([file, digest]) => {
    const path = resolve(root, file);
    if (createHash("sha256").update(readFileSync(path)).digest("hex") !== digest) {
      throw new Error(`${file} differs from the pinned PR 827 copy`);
    }
    return path;
  }));
}

async function main(): Promise<void> {
  const verbose = process.argv.includes("--verbose");

  const server = extractTableAccess(SERVER_DIRS, REPO_ROOT);
  const elsewhere = extractTableAccess(WRITER_ONLY_DIRS, REPO_ROOT);
  const sqlFiles = listSqlFiles(SQL_DIRS);
  const sqlWritten = extractSqlWrittenTables(sqlFiles);
  // A VIEW is never written directly; reading one with no writer is not a defect.
  const views = new Set([...extractViewNames(sqlFiles), ...rehearsalViews()]);

  const writtenAnywhere = new Set<string>([
    ...server.writes.keys(),
    ...elsewhere.writes.keys(),
    ...sqlWritten,
    ...views,
  ]);

  console.log(
    `Scanned ${server.filesScanned} server file(s) and ${elsewhere.filesScanned} other file(s); ` +
      `${server.reads.size} relation(s) read, ${writtenAnywhere.size} written or view-backed ` +
      `(${server.writes.size} server TS, ${elsewhere.writes.size} client/scripts TS, ${sqlWritten.size} SQL, ` +
      `${views.size} view(s) excluded).`,
  );
  if (server.sawDynamicFrom || elsewhere.sawDynamicFrom) {
    console.log(
      "  note: at least one dynamic .from(expr) was seen, so writer attribution is incomplete.\n" +
        "  This check errs toward silence: an unattributable write means a table is NOT reported.",
    );
  }

  // Is a route path mentioned anywhere outside the file that defines it?
  const allText = readAllSourceText([...SERVER_DIRS, ...WRITER_ONLY_DIRS], REPO_ROOT);
  const pathIsReferencedElsewhere = (routePath: string, definedIn: string): boolean => {
    if (routePath.length < 6) return true; // too generic to judge — stay silent
    for (const [file, text] of allText) {
      if (file === definedIn) continue;
      if (text.includes(routePath)) return true;
    }
    return false;
  };
  const unreachable = findUnreachableProducers(server.reads, server.writes, pathIsReferencedElsewhere);

  const found = findWriterless(server.reads, writtenAnywhere);
  const { fresh, known, stale, miscounted } = partition(found, KNOWN_WRITERLESS_READS);

  if (verbose) {
    for (const w of known) {
      const e = KNOWN_WRITERLESS_READS[w.table]!;
      console.log(`  [ratchet:${e.classification}] ${w.table} (${w.readers} reader(s))`);
    }
  }

  let failed = false;

  if (fresh.length > 0) {
    failed = true;
    console.error(`\n✗ ${fresh.length} table(s) are READ by this server but written by NOTHING:\n`);
    for (const w of fresh) {
      console.error(`  ${w.table} — ${w.readers} reader(s)`);
      for (const s of w.sites.slice(0, 6)) console.error(`      ${s}`);
      if (w.sites.length > 6) console.error(`      … and ${w.sites.length - 6} more`);
    }
    console.error(
      "\n  Every read of these returns zero rows, in every environment, forever. The query is\n" +
        "  well-formed and the suite is green, because an empty table and an empty fixture are\n" +
        "  the same thing to a fake Supabase client. If the table is externally seeded, a\n" +
        "  human-curated allowlist, or a legacy decoy, add it to KNOWN_WRITERLESS_READS with\n" +
        "  that classification and the evidence. If it is none of those, it is a dead lane:\n" +
        "  either give it a producer or remove the readers.\n",
    );
  }

  if (unreachable.length > 0) {
    failed = true;
    console.error(
      `\n✗ ${unreachable.length} table(s) have a writer, but the ONLY writer is an internal-secret-gated\n` +
        `  route that nothing in this repo calls:\n`,
    );
    for (const u of unreachable) {
      console.error(`  ${u.table} — ${u.readers} reader(s)`);
      console.error(`      only writer: ${u.writerSite}  (${u.routePath})`);
    }
    console.error(
      "\n  A producer nothing invokes is not a producer. This is exactly how activity_events\n" +
        "  looked healthy while being permanently empty: it HAD a writer, so no writerless check\n" +
        "  saw it, and 0.70 of the creator-activity score was structurally zero for months.\n" +
        "  Either give the route a caller, or treat the readers as dead and remove them.\n",
    );
  }

  if (miscounted.length > 0) {
    failed = true;
    console.error("\n✗ KNOWN_WRITERLESS_READS reader counts are wrong:");
    for (const m of miscounted) console.error(`  ${m}`);
  }

  if (stale.length > 0) {
    failed = true;
    console.error(
      "\n✗ KNOWN_WRITERLESS_READS entries no longer match — the table gained a writer, or the\n" +
        "  readers were removed, and the entry was not struck off:",
    );
    for (const t of stale) console.error(`  ${t}`);
  }

  if (failed) process.exit(1);

  const deadLanes = Object.values(KNOWN_WRITERLESS_READS).filter((e) => e.classification === "dead-lane").length;
  console.log(
    `\n✓ No unrecorded writerless reads. ${known.length} table(s) on the ratchet` +
      (deadLanes > 0 ? `, of which ${deadLanes} are dead lanes that must reach zero.` : "."),
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  await main();
}
