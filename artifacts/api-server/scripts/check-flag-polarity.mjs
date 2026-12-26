#!/usr/bin/env node
//
// check-flag-polarity.mjs — every feature flag is classified, and read by the
// reader its classification demands.
//
// Plain node, builtins only, no dependencies, no network, no node_modules.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHAT THIS ENFORCES, AND — READ THIS — WHAT IT DOES NOT
// ─────────────────────────────────────────────────────────────────────────────
//
// IT ENFORCES: that a classification EXISTS for every flag name, that the
// reader used at each call site MATCHES that classification, and — since
// 2026-09-05 — that the two populations RECONCILE IN BOTH DIRECTIONS: every
// seeded flag has a reader or a written reason (R6), and every flag the code
// reads has a row or a written reason (R9).
//
// R9 was missing for 24 days and eight phantom flags were live behind the gap,
// one of them gating the whole Media v2 client surface. Its absence was not an
// oversight of degree: MEDIA_SHARING_ENABLED had BOTH halves of its defect
// recorded in this very file — a CLASSIFIED entry for a name no migration
// creates, and an INERT_SEEDED_FLAGS entry for MEDIA_SHARES_ENABLED saying it
// was "read by nothing" — 300 lines apart, each individually plausible, and
// the check went green because no rule ever compared them in that direction.
// A one-directional reconciliation is not half a reconciliation; it is a
// reconciliation that reports clean while the two sides disagree.
//
// IT DOES NOT ENFORCE: that the classification is RIGHT, or that a flag's
// seeded VALUE is the one anyone intended.
//
// Deciding whether `disable_foo` is a genuine emergency stop or a capability
// gate wearing a scary name is a judgment about what the flag MEANS to an
// operator. No script can make it. `rent_buddy_allow_bookings_without_kyc`
// below is the proof: it reads like a stop, it is not one, and only a human
// reading the surrounding code could tell. Every entry in this file is a
// recorded human judgment, and a wrong one will sail through green.
//
// What the check buys is that the judgment gets MADE — once, in writing, in a
// diff, at the moment the flag is introduced — instead of never. The failure it
// prevents is not "someone classified a flag wrongly". It is "nobody looked".
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY IT KEYS ON FLAG NAMES AND NOT ON CALL SITES
// ─────────────────────────────────────────────────────────────────────────────
//
// The obvious check is: grep for isFlagEnabled() called with a `disable_*`
// flag, fail if found. That is the shape of the bug that was fixed in c89f09a7,
// and it is too weak in two ways that this repo actually exhibits TODAY:
//
//   1. It is blind to flags whose name does not advertise the polarity.
//      `invite_only_beta` restricts signups. `COMPASS_*_SAFETY_BLOCK` (built by
//      string concatenation in CompassNotificationEngine) blocks a category.
//      Neither contains "disable". A name-pattern rule never looks at them.
//
//   2. It is blind to who is actually reading. Files under src/ define their
//      OWN local function named `isFlagEnabled`, and they do not agree with the
//      shared helper or with each other. A rule that greps for `isFlagEnabled(`
//      scores every one of them as compliant with a contract they do not
//      implement.
//
//      This paragraph used to name FIVE such files and assert that number in
//      prose. It was wrong twice over, which is the argument for SHADOW_READERS
//      below being the machine-checked inventory instead: it omitted
//      lib/accountDeletionScheduler.ts (the population was SIX), and the sixth
//      is precisely the one the Phase 0 report had already flagged as the
//      shadow a call-site check would misread. routes/airport.ts's copy was the
//      one that genuinely diverged — it returned TRUE on a DB error and TRUE on
//      a missing row, the exact opposite of lib/featureFlags.ts. It has since
//      been deleted in favour of the shared helper, leaving five declared
//      shadows, all of them fail-closed.
//
// So the subject is the POPULATION OF FLAG NAMES, and the rule is that each
// member is classified and read through a reader that matches. Same move as
// check-guard-coverage.mjs: do not pattern-match risky code, enumerate the
// population and require every member to be accounted for.
//
// ─────────────────────────────────────────────────────────────────────────────
// THE CLASSIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
//
// STOP        An emergency stop. `true` means "stop doing X". The DANGER is
//             that a read failure returns false, i.e. "do not stop" — the
//             switch disengages exactly when the database is unhealthy, which
//             is when an operator is reaching for it. STOP flags may be read
//             ONLY through isKillSwitchEngaged, which engages on error and
//             (crucially) does NOT engage on a missing row.
//
// CAPABILITY  An ordinary feature gate. `true` means "X is available". A read
//             failure returning false means "feature off", which is the safe
//             default. Read through isFlagEnabled / isLivePlacesCapability-
//             Enabled, or through a direct read with a DIRECT_READS entry.
//
// CONFIG      Not a boolean gate at all — a tuning value that happens to live
//             in the feature_flags table. Neither polarity rule applies; the
//             entry exists so the name is accounted for rather than silently
//             skipped.
//
// CONVENTION carries the bulk of the population so this file stays readable:
//   `disable_*` or `*_disabled`  (lowercase) → STOP
//   `*_enabled`                  (lowercase) → CAPABILITY
// A name matching NEITHER convention must appear in CLASSIFIED with a reason.
// SCREAMING_CASE names deliberately do NOT get a convention: they are a second
// naming scheme that grew separately, and auto-classifying them would be
// exactly the unexamined assumption this check exists to prevent.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY DIRECT READS ARE A RECORDED JUDGMENT AND NOT AN ANALYSIS
// ─────────────────────────────────────────────────────────────────────────────
//
// An earlier draft of this rule said a direct `.from("feature_flags")` read is
// acceptable if "its error branch is fail-closed". That clause was removed
// because THE CHECK CANNOT VERIFY IT, and a clause a check cannot verify is an
// auto-accept dressed up as a requirement — it would have waved through ~40
// call sites on an assertion nobody ever made.
//
// It is not verifiable because, in this codebase, "the error branch" frequently
// is not a branch, and frequently is not there:
//
//   • routes/compass.ts:411 — the catch only logs. The fail direction comes
//     from `let feedEnabled = false` declared BEFORE the try. Same in
//     routes/telegraph.ts (`compassCtx` initialized null) and
//     CompassHiddenGemService (`empty` initialized before the try). The
//     analyser would have to track initializers across the try boundary.
//   • lib/rankLog.ts:34 — the catch keeps a previously CACHED value. The fail
//     direction depends on runtime cache state and is not a static property.
//   • routes/pulse.ts:379 — the read sits inside a ~40-line try shared with a
//     dozen unrelated operations, and `error` is never destructured. There is
//     no error branch belonging to this read.
//   • routes/rentABuddy.ts:123 — no try/catch and no `error` destructuring at
//     all. A rejected query throws past the function to the route handler.
//   • StampAwardEngine.ts:132 and :150 — two reads in ONE function with
//     deliberately OPPOSITE documented polarities, one using a three-state
//     test (`flagRow !== null && enabled === false`).
//   • routes/location.ts:327, geofence.ts:566, hiddenGems.ts:882,
//     safeReturn.ts:396, airport.ts:460 — reads inside fire-and-forget
//     `void (async () => {...})()` blocks, where the "branch" is a bare return
//     from a detached task and the safety of that depends on the caller.
//   • compass/flags.ts:27, CompassPipeline.ts:81, CompassFrontLoadEngine.ts:287
//     — read by wildcard `.like("flag", "COMPASS_%")`. There is no flag name
//     literal to resolve, let alone an error branch.
//
// Deciding "fail-closed" would mean dataflow analysis over `any`-typed values,
// across try boundaries, into caller-dependent semantics. A dependency-free
// node script cannot do it, and a half-done version returns confident wrong
// answers on precisely the sites that matter most.
//
// So: every direct read carries an entry stating what a human verified and
// when. The reason text is not decoration — it is the whole content of the
// guarantee. Entries say what the read ACTUALLY does, including when that is
// fail-OPEN, because an entry that says "verified fail-closed" about a read
// that fails open is worse than no entry at all.
//
// ─────────────────────────────────────────────────────────────────────────────
// VACUITY IS FAILURE
// ─────────────────────────────────────────────────────────────────────────────
//
// A check that examines nothing passes trivially. Each of these is a non-zero
// exit: zero files scanned, an empty flag inventory, zero STOP flags found
// (the whole class vanishing is not success — it means the scan broke), an
// empty CLASSIFIED list, an entry with a missing or whitespace reason, an entry
// naming a flag that no longer appears in src/, an entry naming a file that
// does not exist or no longer contains what the entry describes, and any flag
// argument that cannot be resolved to a literal and is not declared.
//
// Non-literal arguments FAIL BY DEFAULT. They are never silently skipped —
// silently skipping the unreadable ones is how a check ends up reporting clean
// on the sites it understood least.
//
// Exit 0 only if every flag is classified, every reader matches, and every
// entry is still true. Exit 1 otherwise.

import { splitSqlStatements, stripSqlComments as stripRoutineComments } from "../src/scripts/lib/layoverCutoverCore.ts";
import { sqlFlagReaderEvidence } from "../src/scripts/lib/flagSqlReaders.ts";
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
// FLAG_POLARITY_SRC exists to point the scanner at a fixture tree so the
// vacuity guards below can be PROVEN to fire. It is safe to expose precisely
// because those guards exist: aiming this at an empty or wrong directory does
// not produce a quiet pass, it produces "VACUOUS: ... The scan has no subject."
// If you are tempted to set it in CI, you are trying to make the check examine
// less, and the check is built to fail when you succeed.
const SRC = process.env.FLAG_POLARITY_SRC
  ? resolve(process.env.FLAG_POLARITY_SRC)
  : join(PKG_ROOT, 'src');

// The one true implementation. Readers imported from here are the shared
// helpers; a function of the same name defined anywhere else is a SHADOW.
// Two files own shared readers: lib/featureFlags.ts (isFlagEnabled,
// isKillSwitchEngaged, isLivePlacesCapabilityEnabled) and compass/flags.ts
// (isEnabled, over the COMPASS_%% bulk load). A reader DEFINED in one of these
// is the shared implementation; the same name defined anywhere else is a shadow.
const SHARED_HELPER_FILES = new Set(['lib/featureFlags.ts', 'compass/flags.ts']);
const SHARED_HELPER_FILE = 'lib/featureFlags.ts';
const STOP_READER = 'isKillSwitchEngaged';
// `isEnabled` is compass/flags.ts's reader over the COMPASS_%% bulk load. It was
// missing from this list until the seeded-flag population reported
// COMPASS_V1_RULE_BASED_ENABLED as unread; it is read at routes/discovery.ts:1215.
// Four shared readers, not three.
//
// `getFlagRow` joined this list on 2026-08-14, when it acquired its first caller.
// It is defined in lib/featureFlags.ts:73 alongside the other shared helpers and
// had ZERO callers until lib/discoveryEngineMode.ts — this file's own note at
// the DISCOVERY-era entry below records that state. It is the only helper that
// reads feature_flags.metadata, which is what a three-valued mode requires, and
// it returns null on any error, so a flag read through it is fail-closed and
// CAPABILITY by the same argument as isFlagEnabled — not a stop.
//
// Adding it here rather than declaring its callers UNRESOLVABLE is deliberate:
// the argument IS a resolvable literal-valued const, so an UNRESOLVABLE entry
// would be stale the moment it was written (the check says so itself). The gap
// was never in the call site; it was that a real shared reader was missing from
// the vocabulary, which is the same defect the `isEnabled` note above records.
//
// `readFlagState` joined this list on 2026-09-15, when lib/discoveryLayoverMode.ts
// became its second caller. It is the tree's only FOUR-VALUED flag reader —
// `on` / `off` / `absent` / `unreadable`, defined in lib/capability/
// schemaCapability.ts — and it decides nothing, because the safe direction for
// a RESTRICTION flag is neither on nor off but "say so and let the caller
// refuse". Adding it here is a WIDENING OF WHAT THIS CHECK CAN SEE, not a
// loosening: it has had a caller (resolveCapability, the whole capability
// contract) since long before this entry, and every one of those reads was
// INVISIBLE to R2 — a stop routed through resolveCapability would not have been
// caught. It is also why a SHADOW_READERS entry appears for its defining file
// below: it is a shared reader living outside SHARED_HELPER_FILES, which this
// check is right to make someone declare.
//
// It is listed as a CAP reader rather than given a class of its own because of
// what this list is FOR. R2 below fails any STOP flag read through anything but
// isKillSwitchEngaged, and membership here is what makes that rule fire for a
// stop read through readFlagState instead of the read going unseen — the
// UNSEEN read is the hole, not the classification. What this list cannot say
// — whether the CALLER's branch on the value is the right one — it could not
// say for isFlagEnabled either; the file's own header states that limit
// ("IT DOES NOT ENFORCE: that the classification is RIGHT").
const CAP_READERS = ['isFlagEnabled', 'isLivePlacesCapabilityEnabled', 'isEnabled', 'getFlagRow', 'readFlagState'];

// ─────────────────────────────────────────────────────────────────────────────
// SCAN SCOPE
//
// Test files are excluded: they contain fake Supabase clients whose
// `.from("feature_flags")` is a stub returning canned rows, not a reader of the
// real table. Including them would fill this file with entries describing
// fixtures. The exclusion is asserted non-empty below — if the test corpus ever
// vanishes from the scan, that is a scan bug, not a clean run.
// ─────────────────────────────────────────────────────────────────────────────
const isTestPath = (rel) => rel.includes('__tests__/') || /(^|\/)test\//.test(rel) || rel.endsWith('.test.ts');

// ─────────────────────────────────────────────────────────────────────────────
// CLASSIFIED — flag names outside both conventions.
//
// Every entry needs a reason that answers: what does `true` mean, and what
// happens to a caller when the read fails?
// ─────────────────────────────────────────────────────────────────────────────
const CLASSIFIED = [
  { flag: 'rab_verified_booking_commission', kind: 'CAPABILITY', reason: '4079 opts a new v2 booking with pinned commercial terms into verified commission accounting. The immutable booking stamp controls later processing even if the gate changes.' },
  { flag: 'rab_cumulative_booking_allocation', kind: 'CAPABILITY', reason: '4074 selects cumulative accounting for newly admitted bookings only when enabled. Its disabled branch locks legacy accounting.' },
  { flag: 'creator_booking_rate_publication', kind: 'CAPABILITY', reason: '4076 permits publication and pins dated terms on new bookings only when enabled. Existing signed terms survive the switch.' },
  { flag: 'discovery_booking_referral_pilot', kind: 'CAPABILITY', reason: '4072/4077 allow issuance, qualification and booking attribution only when enabled. Expiry continues independently.' },
  {
    flag: 'discovery_place_dwell_privacy_approved', kind: 'CAPABILITY',
    reason: 'The place-dwell API checks this independent approval with the legacy rollout flag and fails closed. Migration 4055 keeps this capability off while its own traveler consent is pending.',
  },
  {
    flag: 'discovery_trail_open_privacy_approved', kind: 'CAPABILITY',
    reason: 'True permits the Trail-open API to check rollout, viewer consent and Trail visibility. False, absent or unreadable prevents recording. This flag alone grants no traveler consent.',
  },
  // ── The ones that matter most: names whose polarity the conventions miss ──
  {
    flag: 'map_telemetry_retention_enabled',
    kind: 'CAPABILITY',
    reason:
      'Map telemetry RETENTION ENFORCEMENT, and its off-state is the unusual one. ' +
      'For an ordinary capability an unreadable flag means the feature does not happen; ' +
      'here it means expired behavioural rows are KEPT — 2202 gives ' +
      'map_telemetry_events/map_telemetry_drops a 90-day `expires_at` that nothing else ' +
      'enforces, and 2960 creates both this row and the purge function the sweep calls. ' +
      'CAPABILITY, and read fail-closed like every other, but note that fail-closed here ' +
      'means RETAINED: an unreadable flag leaves expired behavioural rows in place. That ' +
      'is why 2960 seeds it TRUE rather than following the usual ship-a-DELETE-off ' +
      'instinct — a retention control shipped off is a declared privacy promise that is ' +
      'not kept, and with collection FALSE and both tables at 0 rows in production and CI ' +
      'an enabled purger deletes nothing today while already enforcing on the day ' +
      'collection is switched on. Kept DELIBERATELY SEPARATE from every collection flag: ' +
      'switching collection off must not strand the rows someone just decided they did ' +
      'not want kept.',
  },
  {
    flag: 'invite_only_beta',
    kind: 'CAPABILITY',
    reason:
      'RESTRICTION SEMANTICS, DELIBERATELY NOT A STOP. `true` narrows signup to invitees; it does not stop ' +
      'signups. False-on-error opens signup to everyone, which is a rollout decision, not an outage — the ' +
      'opposite call from disable_signups, which sits two lines away in routes/auth.ts and IS a stop. This is ' +
      'the entry that justifies the whole file: no name-pattern rule would ever have looked at this flag.',
  },

  // ── The Rent-a-Buddy rollout flags. ────────────────────────────────────────
  //
  // These seven were carried as a `covers` list on a DIRECT_READS 'var' entry
  // until 2026-09-08, because routes/rentABuddyRollout.ts read them all through
  // one local getFlag(sc, flag) helper and this check cannot follow a flag name
  // through a parameter. A `covers` list WAIVES the polarity rule: it says "a
  // human read these at their call sites once", and it kept saying so after the
  // call sites changed. It was hiding a real defect — all three *_MODE
  // restrictions were read with CAPABILITY polarity, so one unreadable
  // feature_flags row disengaged admin-only, MVP and beta-only mode together.
  // The helper is gone (routes/rentABuddyRollout.ts now names every flag as a
  // literal at its read site), so each of these is CLASSIFIED with the kind of
  // the reader it actually goes through, and the polarity rule VERIFIES rather
  // than waives. Line numbers below were read off the file, not carried over.
  {
    flag: 'RENT_BUDDY_ADMIN_ONLY_MODE',
    kind: 'STOP',
    reason:
      'LAUNCH-PHASE RESTRICTION, READ AS A STOP. `true` narrows the whole Rent-a-Buddy surface to admins. ' +
      'Read through isKillSwitchEngaged at routes/rentABuddyRollout.ts:247, so an unreadable row ENGAGES the ' +
      'restriction and non-admins are refused. This is the OPPOSITE call from invite_only_beta above, which ' +
      'is CLASSIFIED CAPABILITY on the reasoning that opening signup on a failed read is a rollout decision ' +
      'rather than an outage. The difference is what the two admit: signup admits a row, this admits a ' +
      'stranger to an in-person meeting with another stranger, and the surface it guards is off by declared ' +
      'default anyway (src/migrations/2210_rent_buddy_default_off.sql), so nobody is served by the ' +
      'restriction lifting itself. Before 82f603cf all three RENT_BUDDY_*_MODE flags were read with ' +
      'capability polarity and disengaged together on one failed feature_flags read.',
  },
  {
    flag: 'RENT_BUDDY_MVP_MODE',
    kind: 'STOP',
    reason:
      'RESTRICTION. `true` narrows Rent-a-Buddy to the MVP category whitelist (rentABuddyRollout.ts:312) and ' +
      'additionally requires ID verification of the BOOKING TRAVELLER (:359-:375). Read through ' +
      'isKillSwitchEngaged at :311, so an unreadable row keeps the narrowing in place. False-on-error would ' +
      'open every category AND drop the verification requirement in one step — the widest single fail-open ' +
      'in this file, and it also silently disarms the three gates below, each of which is only consulted ' +
      'while MVP mode is engaged.',
  },
  {
    flag: 'RENT_BUDDY_BETA_ONLY_MODE',
    kind: 'STOP',
    reason:
      'RESTRICTION. `true` requires an active rent_buddy_beta_access row for every non-read action ' +
      '(rentABuddyRollout.ts:487-:505). Read through isKillSwitchEngaged, so an unreadable row keeps beta ' +
      'gating engaged; the beta-access lookup that follows denies on a null row, so the two agree in the ' +
      'same direction rather than one undoing the other.',
  },
  {
    flag: 'RENT_BUDDY_GROUP_BOOKINGS_ENABLED',
    kind: 'CAPABILITY',
    reason:
      'Ordinary capability gate, consulted only while MVP mode is engaged: `true` re-opens the group ' +
      'bookings (category "group", or groupSize > 4) that MVP mode otherwise refuses with 403 ' +
      'group_bookings_unavailable. Read through isFlagEnabled at rentABuddyRollout.ts:323, so an unreadable ' +
      'row leaves group bookings shut — the safe direction. Listed despite the _ENABLED suffix because ' +
      'SCREAMING_CASE deliberately gets no convention in this file.',
  },
  {
    flag: 'RENT_BUDDY_PACKAGES_ENABLED',
    kind: 'CAPABILITY',
    reason:
      'Capability gate for action:"package-book" while MVP mode is engaged (rentABuddyRollout.ts:336); ' +
      'false-on-error refuses the package booking with 403 packages_unavailable, so isFlagEnabled is the ' +
      'correct reader.',
  },
  {
    flag: 'RENT_BUDDY_OFFERS_ENABLED',
    kind: 'CAPABILITY',
    reason:
      'Capability gate for action:"offer-accept" while MVP mode is engaged (rentABuddyRollout.ts:349); ' +
      'false-on-error refuses the offer acceptance with 403 offers_unavailable, so isFlagEnabled is the ' +
      'correct reader.',
  },
  {
    flag: 'RENT_BUDDY_NIGHTLIFE_ENABLED',
    kind: 'CAPABILITY',
    reason:
      'Capability gate for the nightlife category, the highest-risk one in the product. False-on-error ' +
      'refuses nightlife (403 nightlife_disabled at rentABuddyRollout.ts:381-:390), which is the safe ' +
      'direction, so isFlagEnabled is correct. Note it is ORed against the ' +
      'rent_buddy_global_controls.nightlife_paused kill switch, which lives in a different table and, as of ' +
      '82f603cf, engages when that row is unreadable — so nightlife is refused whether the flag row or the ' +
      'controls row is the one that cannot be read.',
  },
  {
    flag: 'find_your_circle_enabled',
    kind: 'CAPABILITY',
    reason:
      'Ordinary capability gate. Listed despite matching the *_enabled convention because a STOP of the SAME ' +
      'SUBJECT exists — find_your_circle_disabled — and the two mean opposite things. A reader who sees only ' +
      'one of them will guess wrong. False-on-error keeps the feature off, which is correct.',
  },
  {
    flag: 'stamp_auto_approve_artwork',
    kind: 'CAPABILITY',
    reason:
      'No suffix at all. `true` auto-approves generated stamp artwork; false routes it to human review. ' +
      'False-on-error means artwork goes to review, which is the conservative direction.',
  },
  {
    flag: 'DISCOVERY_ENGINE_MODE',
    kind: 'CONFIG',
    reason:
      'NOT A BOOLEAN GATE. Selects which discovery EXECUTION PATH handles a request — legacy | shadow | pde — ' +
      'carried in feature_flags.metadata.mode, with `enabled` acting only as a master off switch. Neither ' +
      'naming convention applies and neither polarity rule fits a three-valued setting, which is why it is ' +
      'CONFIG rather than CAPABILITY. Read through getFlagRow (the only helper that reads metadata), and ' +
      'EVERY unusable state resolves to `legacy` — absent row, enabled=false, missing mode, unrecognised ' +
      'mode, unreadable row. Legacy is the current production path, so a failure here can only preserve what ' +
      'users already get, which is the fail-closed direction for a setting whose other values change ' +
      'behaviour. Its companion EMERGENCY STOP is a separate flag, disable_discovery_pde, classified by the ' +
      'disable_* convention and read through isKillSwitchEngaged — deliberately NOT folded into this row, ' +
      'because a stop must be readable and engageable independently of the setting it protects.',
  }, { flag: 'layover_ranking_mode', kind: 'CONFIG', reason: 'NOT A BOOLEAN GATE: census-layover L242/L78 (B58 LAY-4, migration 3784). The layover ranking rollout mode, DISCOVERY_ENGINE_MODE\'s shape — enabled is the master, metadata.mode selects legacy | shadow | on, metadata.cohort says who. Read through getFlagRow by lib/layoverRolloutMode.ts, and EVERY unusable state (absent row, enabled=false, missing or unknown mode, unreadable row, a throw) resolves to legacy, which is today\'s order, byte for byte; an unusable cohort includes nobody. on re-orders cards only within a safety rating and is the owner\'s call.' }, // one line, so the lines cited below hold
  {
    flag: 'SEARCH_SIGNAL_DECAY_DAYS',
    kind: 'CONFIG',
    reason:
      'NOT A GATE. A tuning value — the row carries the decay half-life in `metadata->>half_life_days`. Neither ' +
      'polarity rule applies. Classified so the name is accounted for rather than silently skipped by a check ' +
      'that assumes every feature_flags row is a boolean. Seeded by 2306, and seeded OFF: the read used to ' +
      'select a `numeric_value` column that does not exist (42703), and the capability behind it — the ' +
      'compass_search_signal_log table and the upsert_compass_search_signal RPC — is not in the live schema ' +
      'either, its DDL sitting unapplied in the frozen root artifacts/api-server/supabase/migrations/. Port ' +
      'that DDL before enabling this row.',
  },

  // ── SCREAMING_CASE. A second naming scheme, deliberately given no ────────
  // ── convention: auto-classifying it is the unexamined assumption this ────
  // ── check exists to prevent. All verified capability gates.           ────
  { flag: 'COMPASS_ENABLED',                     kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: Compass surfaces in the pulse feed. `true` = available.' },
  {
    flag: 'COMPASS_V1_RULE_BASED_ENABLED', kind: 'CAPABILITY',
    reason:
      'SCREAMING_CASE capability gate: routes the for_you discovery tab through the Compass rule-based ' +
      'pipeline (routes/discovery.ts:1215, read via compass/flags.ts isEnabled). `true` = pipeline scoring, ' +
      'false = the prior path. Became visible to this check only when isEnabled was added to CAP_READERS.',
  },
  {
    flag: 'COMPASS_TELEGRAPH', kind: 'CAPABILITY',
    reason:
      'SCREAMING_CASE capability gate for the Compass telegraph surface (routes/compass.ts, read via ' +
      'compass/flags.ts isEnabled with a .catch(() => false)). It was NOT SEEDED by any migration until ' +
      '2300_phantom_feature_flag_rows.sql: through the COMPASS_% loader it was permanently false and ' +
      'indistinguishable from deliberately-off — the trap recorded at compass/flags.ts:26-29. That note sat ' +
      'here, correct and unacted-on, for three weeks, which is why R9 below now FAILS on an unseeded read ' +
      'instead of leaving it to a reason string. Classified CAPABILITY; polarity was never the problem.',
  },
  { flag: 'COMPASS_FEED_ENABLED',                kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: the Compass feed endpoint. `true` = available.' },
  { flag: 'COMPASS_FALLBACK_MODE_ENABLED',       kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: degraded-mode Compass feed builder. `true` = available.' },
  { flag: 'CREATOR_FATIGUE_ENABLED',             kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: creator-fatigue damping in ranking. `true` = damping applied.' },
  { flag: 'DISCOVERY_DIVERSITY_ENABLED',         kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: diversity re-ranking in discovery. `true` = applied.' },
  { flag: 'ACTIVITY_DISCOVERY_BOOST_ENABLED',    kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: creator-activity boost job. `true` = job runs.' },
  { flag: 'NEW_CONTRIBUTOR_BOOST_ENABLED',       kind: 'CAPABILITY', reason: 'SCREAMING_CASE ranking boost gate. `true` = boost applied.' },
  { flag: 'RETURNING_USER_BOOST_ENABLED',        kind: 'CAPABILITY', reason: 'SCREAMING_CASE ranking boost gate. `true` = boost applied.' },
  { flag: 'UNDEREXPOSED_CONTENT_BOOST_ENABLED',  kind: 'CAPABILITY', reason: 'SCREAMING_CASE ranking boost gate. `true` = boost applied.' },
  { flag: 'RANKING_EXPERIMENT_ENABLED',          kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: ranking experiment arm. `true` = experiment live.' },
  { flag: 'MEDIA_RANKING_ENABLED',               kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: media feed ranking. `true` = ranking applied.' },
  { flag: 'MEDIA_ANALYTICS_ENABLED',             kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: media analytics collection. `true` = collected.' },
  {
    flag: 'MEDIA_WORLD_SHELL_ENABLED', kind: 'CAPABILITY',
    reason:
      'SCREAMING_CASE capability gate: the Media v2 World shell. `true` = the shell and its action rail are ' +
      "available. The app reads it through isEnabled('MEDIA_WORLD_SHELL_ENABLED') (app/(tabs)/media.tsx, " +
      'app/media-viewer/[id].tsx); since census-media §21 (2026-09-26) the API reads it too, to keep the ' +
      'rail-only write POST/DELETE /api/media/:id/event-link and the link_event offer as dark as the rail ' +
      'that shows them (routes/mediaActions.ts, services/media/MediaActionResolver.ts). An unreadable flag ' +
      'leaves both OFF. It sat on APP_TREE_READS until that server read existed: seeded by ' +
      '2300_phantom_feature_flag_rows.sql, and before that it existed nowhere, so no operator action could ' +
      'reach the surface.',
  },
  {
    flag: 'MEDIA_SHARES_ENABLED', kind: 'CAPABILITY',
    reason:
      'SCREAMING_CASE capability gate: the media share/export surface (POST /api/media/:id/share). `true` = ' +
      'available. Seeded false by 2038_media_admin_flags.sql:47. Until 2300 the read site spelled it ' +
      '"MEDIA_SHARING_ENABLED" — a name no migration and neither live database has ever held — so the gate ' +
      'resolved nothing and closed on every request while its real row sat next to it unread and declared ' +
      'INERT. Rule R9 below exists so a read of an unseeded name cannot go green again.',
  },
  { flag: 'MEDIA_COMMENTS_ENABLED',              kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: media comments. `true` = available.' },
  { flag: 'MEDIA_VIEW_MODE_GRID_ENABLED',        kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: grid view mode. `true` = available.' },
  { flag: 'MEDIA_VIEW_MODE_HIDDEN_GEMS_ENABLED', kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: hidden-gems view mode. `true` = available.' },
  { flag: 'MEDIA_HIDDEN_GEMS_NEARBY_ENABLED',    kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate: nearby hidden gems in media feed. `true` = available.' },
  { flag: 'MEDIA_ACTIVE_CREATOR_BOOST_ENABLED',  kind: 'CAPABILITY', reason: 'SCREAMING_CASE media ranking boost gate. `true` = boost applied.' },
  { flag: 'MEDIA_NEW_CREATOR_BOOST_ENABLED',     kind: 'CAPABILITY', reason: 'SCREAMING_CASE media ranking boost gate. `true` = boost applied.' },
  { flag: 'MEDIA_RETURNING_CREATOR_BOOST_ENABLED', kind: 'CAPABILITY', reason: 'SCREAMING_CASE media ranking boost gate. `true` = boost applied.' },
  { flag: 'MEDIA_UNDEREXPOSED_BOOST_ENABLED',    kind: 'CAPABILITY', reason: 'SCREAMING_CASE media ranking boost gate. `true` = boost applied.' },
  { flag: 'MEDIA_CREATOR_FATIGUE_ENABLED',       kind: 'CAPABILITY', reason: 'SCREAMING_CASE media ranking damping gate. `true` = damping applied.' },
  { flag: 'PORTAVA_PUBLISHER_BOOST_ENABLED',     kind: 'CAPABILITY', reason: 'SCREAMING_CASE ranking boost gate for first-party publisher content. `true` = boost applied.' },
  { flag: 'PORTAVA_FEATURED_BOOST_ENABLED',      kind: 'CAPABILITY', reason: 'SCREAMING_CASE ranking boost gate for featured content. `true` = boost applied.' },

  {
    flag: 'intel_capture_quick_signal',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the IG-03 observation-capture path (services/intel/IntelCaptureService.ts via ' +
      'routes/intel.ts). False-on-error is correct and is the design: writeObservation/confirm/correct ' +
      'return `disabled` and store nothing, so the composer entry is inert and no data is written. An ' +
      'unreadable flag must never silently capture. Head of the intel flag dependency chain.',
  },
  {
    flag: 'intel_trail_followup',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the IG-06 going-next Trail follow-up capture surface (captureSurface:trail in ' +
      'services/intel/IntelCaptureService.ts, reachable via routes/intel.ts `captureSurface`; lib/trailFollowup.ts) ' +
      'and the admin-only internal cohort read of its aggregate (lib/trailServe.ts via routes/intel.ts). ' +
      'False-on-error is correct and is the design: the trail write path returns `disabled` and stores ' +
      'nothing, no follow-up prompt is issued, and the internal read refuses with `flag_off` and reads nothing. ' +
      'experience.next_move stays aggregate-only regardless of this flag (proposeClaim refuses a ' +
      'single-user movement claim); the internal read serves only cohorts that clear the §13 floor, ' +
      'never a below-floor bucket; and the §13 privacy threshold + 0.65 confidence floor gate publication, ' +
      'which no route performs (intel_movement_prediction is DECLARED in INTEL_FLAGS but NOT SEEDED — ' +
      'no migration creates the row, per the 2165 rule that a flag arrives with the unit that reads it, ' +
      'and isFlagEnabled reads an absent row as false).',
  },
  {
    flag: 'intel_missions',
    kind: 'CAPABILITY',
    reason:
      '`true` runs IG-08 coverage-mission generation and dispatch (services/intel/CoverageService.ts via ' +
      'routes/intelCoverage.ts). False-on-error is correct and is the design: generateMissions/commitAndDispatch ' +
      'return `disabled` and do nothing, so no mission is created or dispatched. Coverage read and accept of an ' +
      'already-dispatched commitment are intentionally ungated. Missions are non-cash (table CHECK cash_amount=0).',
  },
  {
    flag: 'intel_presence_verification_enabled',
    kind: 'CAPABILITY',
    reason:
      '`true` lets services/intel/PresenceVerifier confirm a live-grade presence level (P2 geofence+dwell/' +
      'interaction, P3 +receipt, P4 +mission nonce) from SERVER-HELD evidence, read once per live-grade capture ' +
      'by IntelCaptureService.resolvePresenceForCapture. False-on-error is correct and is the design: OFF ' +
      'means the pre-2276 clamp (every P2+ claim stored as P1) and no verifier read or audit write at all — ' +
      'spec §30 Table 38 "presence off by default". Verification only ever LOWERS a claim; an unreadable flag ' +
      'therefore leaves the system at its most conservative, never at a higher level.',
  },
  {
    flag: 'intel_coverage',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the IG-08 coverage PRODUCER (lib/intelCoverageScheduler.ts): assembles (zone, claim-family) gap ' +
      'snapshots from intel claims/observations + saved_places demand and, only when intel_missions is ALSO on, ' +
      'generates mission candidates. False-on-error is correct and is the design: runIntelCoveragePass returns ' +
      '{skipped:true, reason:"disabled"} and writes nothing, so the scheduler is an inert no-op. The snapshot read ' +
      'is admin-only (routes/intelCoverage.ts); nothing client-facing; no cash.',
  },
  {
    flag: 'memory_projection',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the Memory + Experience Intelligence projection pipeline (lib/memoryProjectionScheduler.ts): ' +
      'project_all_memory() projects canonical facts + the Experience Graph into memory_projections, and ' +
      'memory_sweep_expired() applies retention. False-on-error is correct and is the design: runMemoryProjectionPass ' +
      'returns {skipped:true, reason:"disabled"} and the SQL functions themselves self-check the flag and return 0, so ' +
      'the scheduler is an inert no-op that writes nothing. The contract tables (2183) exist regardless; this gates ' +
      'only the writers/readers. Nothing client-facing yet; no cash.',
  },
  {
    flag: 'memory_recaps',
    kind: 'CAPABILITY',
    reason:
      '`true` enables §5 Personal Recaps + On This Day (compass/MemoryRecapsService.ts, read via isFlagEnabled at ' +
      'isRecapsEnabled). Read-only, owner-only reads that draw on the §12 eligibility core (memory_remembers_for_user) ' +
      'and never auto-publish. False-on-error is correct and is the whole design: generateRecap / buildOnThisDay return ' +
      'an inert, empty surface (enabled:false) and do ZERO work — no derived RPC, no source reads — and shouldNotifyRecaps ' +
      'returns {notify:false, reason:"flag_off"}. Seeded false (2214); STAYS off until deletion/consent/retention are ' +
      'certified. Nothing client-facing until flipped; no cash.',
  },
  {
    flag: 'intel_rewards',
    kind: 'CAPABILITY',
    reason:
      '`true` runs internal reward recording (services/intel/RewardService.ts): books earned NON-CASH credits to ' +
      'intel_reward_ledger for eligible, finalized outcomes. False-on-error is correct: recordEarnedReward returns ' +
      '`disabled` and books nothing. Cash transfer is a separate, unbuilt switch; cash_amount=0 is enforced by the table.',
  },
  {
    flag: 'intel_pattern_learning',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the IG §12 nightly pattern PRODUCER (lib/intelPatternScheduler.ts): derives recurring cohort ' +
      'patterns from FINALIZED intel outcomes into intel_historical_patterns (Table 18/19 minimums enforced) and ' +
      'writes invalidation tombstones on correction/withdrawal. False-on-error is correct and is the design: ' +
      'runPatternLearningPass returns {skipped:true, reason:"disabled"} and writes nothing, so the scheduler is an ' +
      'inert no-op. The store exists regardless (migration 2279); this gates only the writer. Nothing client-facing; no cash.',
  },
  {
    flag: 'intel_live_scope_promotion_enabled',
    kind: 'CAPABILITY',
    reason:
      '`true` lets lib/intelLiveScopePromotion.ts WRITE intel_live_promoted_scopes (the IG-09 per-scope Live ' +
      'allowlist) through the 2430 service functions: an operator-initiated promote/withdraw, and the expiry ' +
      'sweep the intelPromotionScheduler tick runs. False-on-error is correct and is the design: every writer ' +
      'returns {skipped:true, reason:"disabled"} before any RPC, the allowlist is untouched, and the live read ' +
      'path answers exactly as before 2430. It NEVER promotes a scope by itself — which scope goes live is a ' +
      'human decision (2179 header, lib/intelLiveScope). Seeded FALSE by 2430.',
  },
  {
    flag: 'intel_calibration_report',
    kind: 'CAPABILITY',
    reason:
      '`true` runs the IG §21 DAILY calibration/density report (lib/intelCalibrationScheduler.ts): a read-only ' +
      'funnel tally + §26 density-gate assessment, logged. False-on-error is correct and is the design: ' +
      'runCalibrationReportPass returns {skipped:true, reason:"disabled"} and reads/writes nothing, so the ' +
      'scheduler is an inert no-op. It never certifies the gate while inputs are uninstrumented; promotion stays ' +
      'a human decision. Nothing client-facing; no cash.',
  },
  {
    flag: 'intel_live_label_crowd',
    kind: 'CAPABILITY',
    reason:
      '`true` lets a place surface show a LIVE crowd label from the intel projection. False-on-error is ' +
      'correct and is the whole design: lib/liveClaimRead.ts returns an empty result when the flag is off ' +
      'or unreadable, and the surface renders null — the same null it rendered before the projection ' +
      'existed. An unreadable flag must never fall back to a stale value presented as current.',
  },
  {
    flag: 'intel_limited_live',
    kind: 'CAPABILITY',
    reason:
      '`true` promotes a pilot scope to public Live labels (IG-09). False-on-error is correct: lib/liveClaimRead.ts ' +
      'returns [] when off or unreadable, so no scope shows Live until an operator flips it on after the §26 ' +
      'density gate passes. Its companion emergency STOP is a separate flag, disable_intel_live_labels, which ' +
      'suppresses all Live labels and is read through isKillSwitchEngaged.',
  },


  {
    flag: 'intel_compass_rhythm_actor_gate',
    kind: 'CAPABILITY',
    reason:
      '`true` re-emits the Compass destination-rhythm line only for slices with >= COMPASS_RHYTHM_K distinct ' +
      'contributors (lib/compassRhythmGate.ts). False-on-error is correct and is the whole point: mayPublishRhythm ' +
      'returns false when the flag is off or unreadable, so the k=1-prone time-sliced line is suppressed and Compass ' +
      'falls back to the city-wide summary. An unreadable flag must never publish a one-person rhythm as community history.',
  },
  {
    flag: 'intel_claim_projection_crowd',
    kind: 'CAPABILITY',
    reason:
      '`true` lets lib/intelProjection.ts compute intel_state_snapshots from stored claims. False-on-error ' +
      'is correct: no projection runs, no snapshot is written, and every reader already treats an absent ' +
      'snapshot as "unknown". Note the projection writes SUPPRESSED aggregates too (privacy_eligible=false) ' +
      'so a suppression is auditable — this flag gates whether projection happens at all, not whether the ' +
      'privacy gate is honoured; that is never optional.',
  },
  { flag: 'MEDIA_WATCH_STAGE24_RANKING_ENABLED', kind: 'CAPABILITY', reason: 'SCREAMING_CASE capability gate (census-media §34, owner decision F2; seeded OFF by 3343): `true` = the Watch feed (GET /api/media/feed) is ordered by the §24 Media Ranking stage instead of the legacy MediaFeedRankingService.rankMediaFeed. Read through the shared isFlagEnabled in services/media/WatchStage24Ranking.ts, so an unreadable flag leaves the legacy ranker ordering the page, which is today.' },
];

// ─────────────────────────────────────────────────────────────────────────────
// SECOND POPULATION — FLAGS SEEDED BY A MIGRATION.
//
// The read inventory above answers "is every flag that is READ classified and
// read correctly?". It is blind, structurally, to a flag that is SEEDED and
// never read: with no read site, the flag never enters the population and is
// never asked to carry a classification.
//
// That blindness has a live instance. `0065_phase7_safety.sql:39` heads its
// INSERT block "These are kill-switches for safety incidents" and seeds
// freeze_city / freeze_event / freeze_circle / freeze_booking, each described
// as "Emergency: freeze …". Nothing in the repository reads any of them. They
// are seeded false, they appear in the admin list (GET /api/feature-flags
// returns the whole table), and an operator can toggle them. Toggling them does
// nothing.
//
// MID-INCIDENT THAT IS INDISTINGUISHABLE FROM THE BUG THIS CHECK WAS BUILT FOR.
// The eleven stops converted at c89f09a77 disengaged when the database was
// unhealthy: flip the switch, the thing keeps happening. These four do that
// unconditionally. An operator cannot tell the two apart from the outside, and
// the second is worse because no outage is required.
//
// So: every flag name seeded by an `INSERT INTO feature_flags` under
// src/migrations/ must either appear in the read inventory, or carry an
// INERT_SEEDED_FLAGS entry below. "unused" is not a reason. The entry must say
// which of the two remedies is intended — write a reader, or remove it from the
// seed — because those are the only two states in which the flag stops lying to
// whoever is looking at the admin list.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Allowed values for an INERT_SEEDED_FLAGS entry's `disposition`.
 *
 * `owner-decision` and `owner-decision-pending` are NOT synonyms, and the
 * difference is the whole reason the second one exists. `owner-decision` means
 * someone read the flag, read the code around it, formed a view of what the
 * remedy probably is, and handed the call to an owner — the reason field on
 * those entries argues a position. `owner-decision-pending` means the flag was
 * INVISIBLE to this check until the day it was discovered, so nobody has looked
 * at it yet and the entry records only that fact.
 *
 * Collapsing the two would let a never-examined flag inherit the credibility of
 * an examined one. That is the same class of error as the seed scan itself:
 * declared state that reads as more resolved than it is.
 */
const DISPOSITIONS = new Set([
  'write-reader',           // the flag should gate something; the reader is missing
  'remove-from-seed',       // the flag should not exist; the seed row should go
  'owner-decision',         // examined, remedy argued, call handed to an owner
  'owner-decision-pending', // never examined — surfaced by a scanner fix, awaiting a first look
]);

const INERT_SEEDED_FLAGS = [
  {
    flag: 'discovery_confirmed_tour_use', seededIn: '4089_confirmed_tour_use.sql:3', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason: 'Not inert in the database: the confirmed-tour-use function in 4089 joins on this flag being enabled, and 4093 reports confirmed itinerary uses in creator coverage only while it is on (tests: test/db/verifiedTourUse.db.test.ts, test/db/creatorLedgerRoutes.db.test.ts). No TypeScript under src/ reads it, which is all this scan sees. Seeded FALSE; turning it on is the owner\'s launch call for confirmed tour use.',
  },
  {
    flag: 'account_deletion_worker_enabled', seededIn: '2073_account_deletion_worker_flag.sql:27', kind: 'CAPABILITY',
    disposition: 'remove-from-seed',
    reason:
      'Retired by the owner retention rule: content and profiles remain recoverable until explicit admin ' +
      'permanent deletion. The automatic worker is no longer started, its entry point is inert, and the ' +
      'old cron route refuses. The canonical hidden-inert list removes this non-operational switch from ' +
      'public/admin lists and refuses updates. Historical applied seed SQL is preserved; physical removal ' +
      'of its row and quiescence of old deployed workers remain rollout work, not locally proven cleanup.',
  },
  {
    flag: 'rent_buddy_allow_bookings_without_kyc', seededIn: '2074_rent_buddy_kyc_gate_flag.sql:37', kind: 'CAPABILITY',
    disposition: 'remove-from-seed',
    reason:
      'RETIRED BY OWNER RULING, 2026-10-04: first-release Rent-a-Buddy bookings require REAL identity verification, "No tester bypass or sandbox verification key". This flag WAS that bypass (true removed the KYC requirement), so lib/rentBuddyKycGate.ts no longer reads it (lane B, 2026-10-05) and a TRUE row now opens nothing, proven by test/rentBuddyKycGate.test.ts. Seeded FALSE and FALSE in every captured production schema. REMEDY EXECUTED (lane B wave 3, N-1, 2026-10-06), the 2962/4d5cc1f4e pairing: 3932_retire_rent_buddy_kyc_override.sql deletes the row (written, applied nowhere yet), and routes/admin.ts HIDDEN_INERT_FLAGS hides it from the admin list and refuses PATCH with 400 not_operational, so an operator no longer sees a switch that does nothing even before 3932 is applied (test/featureFlagList.test.ts, test/featureFlagAudit.test.ts).',
  },
  {
    flag: 'intel_sensing_credentials_enabled', seededIn: '2956_privacy_safe_sensing_credentials.sql:152', kind: 'CAPABILITY',
    disposition: 'remove-from-seed',
    reason:
      'Seeded FALSE by 2956_privacy_safe_sensing_credentials.sql, an IMPORTED RECORD of a migration that already ran in production and CI under a different filename during the Replit Media/Map/Sensing port. REMEDY EXECUTED, not merely intended: 2962_retire_unread_sensing_flags.sql DELETES the row from every database, routes/admin.ts HIDDEN_INERT_FLAGS excludes it from GET /admin/feature-flags and returns 400 not_operational from PATCH, and routes/featureFlags.ts INERT_FLAGS excludes it from the public list -- the same pairing 0209 and 4d5cc1f4e used for the freeze flags, so the surface behaves identically on a database where 2962 has not been applied yet. This entry remains because the seed scanner reads migration TEXT, and the INSERT inside 2956 cannot be edited away: its committed text has to keep matching what executed, which src/test/migrationImportedRecords.test.ts asserts. WRITE-READER WAS TRIED FIRST AND IS NOT AVAILABLE, for a design reason rather than an inconvenience: both readers on the source branch (routes/intel.ts and services/intel/IntelCaptureService.ts) guard blocks whose entire body calls deviceContributionCredential.ts, which the port rejected because it authorises a credential AGAINST AN ACTOR ID where this repository keeps no identity at rest. Re-pointing it at the stronger sensingContributionSession is not available either: lib/sensingAuthPosture.ts fixes SENSING_AUTH_POSTURE = \"undecided\" and states there is deliberately no environment variable or flag that can flip it at runtime -- a flag enabling credential acceptance is exactly what that forbids.',
  },
  {
    flag: 'intel_sensing_device_enrollment_enabled', seededIn: '2956_privacy_safe_sensing_credentials.sql:153', kind: 'CAPABILITY',
    disposition: 'remove-from-seed',
    reason:
      'Seeded FALSE by 2956_privacy_safe_sensing_credentials.sql, an IMPORTED RECORD of a migration that already ran in production and CI under a different filename during the Replit Media/Map/Sensing port. REMEDY EXECUTED, not merely intended: 2962_retire_unread_sensing_flags.sql DELETES the row from every database, routes/admin.ts HIDDEN_INERT_FLAGS excludes it from GET /admin/feature-flags and returns 400 not_operational from PATCH, and routes/featureFlags.ts INERT_FLAGS excludes it from the public list -- the same pairing 0209 and 4d5cc1f4e used for the freeze flags, so the surface behaves identically on a database where 2962 has not been applied yet. This entry remains because the seed scanner reads migration TEXT, and the INSERT inside 2956 cannot be edited away: its committed text has to keep matching what executed, which src/test/migrationImportedRecords.test.ts asserts. Its enrollment route IS portable in isolation and was still deliberately not ported: it writes intel_sensing_device_eligibility(actor_id, device_id, ...), a PERSISTENT IDENTITY-TO-DEVICE LINK AT REST, which is the thing the sensing design exists to eliminate; and its only consumer is is_sensing_device_eligible, called by the rejected issuance route, so porting it would have created an identity-linked write path feeding nothing.',
  },
  // ── The four that matter: seeded AS KILL SWITCHES, read by nothing. ───────
  //
  // NOTE: push_notifications_enabled was here with disposition write-reader.
  // It has been wired: isFlagEnabled(db, 'push_notifications_enabled') is now
  // called in lib/pushWithRetry.ts (covers 29/31 call sites),
  // services/notifications/NotificationRouter.ts sendPush(), and
  // services/passport/StampAwardEngine.ts milestone push. The flag is now a
  // genuine admin kill switch for push delivery. Entry removed from this list.
  // NOTE: freeze_city / freeze_event / freeze_circle / freeze_booking were here,
  // all four with disposition `remove-from-seed`. That remedy is now complete
  // and their entries are removed, as rule R7 below requires — an inert
  // declaration must still be TRUE, and a flag that is no longer seeded by any
  // migration must not still be declared inert.
  //
  // Both halves shipped:
  //   * 4d5cc1f4e hid them from the admin surface (routes/admin.ts
  //     HIDDEN_INERT_FLAGS excludes them from GET /admin/feature-flags and
  //     returns 400 not_operational from PATCH), and from the public
  //     GET /api/feature-flags (routes/featureFlags.ts INERT_FLAGS);
  //   * the seed rows are removed from 0065_phase7_safety.sql, and
  //     0209_retire_freeze_flags.sql deletes them from existing databases.
  //
  // Those admin guards are deliberately KEPT rather than removed alongside the
  // rows: they are what makes the behaviour identical on a database where 0209
  // has not been applied yet, and the red-proof tests in 2c982aab8 assert
  // exactly that GET excludes the four and PATCH returns 400 not_operational.
  //
  // The parameterised-stop design these four belonged to (target in
  // feature_flags.metadata, read via getFlagRow, which still has zero callers)
  // remains unbuilt. Nothing here revives it; if per-target freezing is ever
  // wanted, it needs a reader first and a seed row second, in that order.

  // ── MEDIA_* suite: seeded wholesale by 2038, wired selectively. ──────────
  // ── SIX ENTRIES DELETED 2026-09-05 ────────────────────────────────────────
  //
  // MEDIA_TAB_ENABLED, MEDIA_VIEW_MODE_FULLSCREEN_ENABLED, MEDIA_UPLOAD_ENABLED,
  // MEDIA_UPLOAD_PHOTO_ENABLED, MEDIA_UPLOAD_VIDEO_ENABLED and
  // ai_event_auto_suggest_enabled were each declared inert here, with the stock
  // reason "read by nothing... OWNER DECISION: wire the reader when the
  // corresponding surface ships".
  //
  // Every one of them was being read, and had been for months:
  //   MEDIA_TAB_ENABLED                   src/navigation/portavaRoutes.ts:160, :944
  //   MEDIA_VIEW_MODE_FULLSCREEN_ENABLED  app/(tabs)/media.tsx:55 (the Watch mode)
  //   MEDIA_UPLOAD_ENABLED                src/components/media/AddGemForm.tsx:107
  //   MEDIA_UPLOAD_PHOTO_ENABLED          src/components/media/AddGemForm.tsx:108
  //   MEDIA_UPLOAD_VIDEO_ENABLED          src/components/media/AddGemForm.tsx:110
  //   ai_event_auto_suggest_enabled       src/components/EventComposerSheet.tsx:256
  //
  // R6 asked "read by nothing UNDER src/" and the answer was recorded as "read
  // by nothing". The gap was the app tree, which this check did not walk for
  // reads until the R9 work added the app-tree population. These are the exact
  // inverse of a phantom flag: a phantom makes a live gate look dead to the
  // CODE, and a false inert entry makes a live gate look dead to the READER,
  // complete with an action item to build what already exists.
  //
  // R7 now fails on this shape (FALSE INERT DECLARATION), so the six cannot
  // come back, and no seventh can be added.
  // NOTE: layover_safe_return_status_enabled was declared inert here with
  // disposition `write-reader`, blocked on migration 2741. 2741 was applied to
  // production on 2026-09-08 (20260908133347) and POST /return-now was wired,
  // so the flag now HAS a reader and the declaration became false. R7 —- an
  // inert declaration must still be TRUE — turned red and forced this deletion,
  // which is the rule doing exactly what it was written for. The flag remains
  // seeded FALSE; having a reader is not the same as being on.
  {
    flag: 'MEDIA_GRID_RANKING_ENABLED', seededIn: '2038_media_admin_flags.sql:25', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_GEMS_RANKING_ENABLED', seededIn: '2038_media_admin_flags.sql:27', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_PROCESSING_PIPELINE_ENABLED', seededIn: '2038_media_admin_flags.sql:33', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_LIKES_ENABLED', seededIn: '2038_media_admin_flags.sql:41', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_SAVES_ENABLED', seededIn: '2038_media_admin_flags.sql:45', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  // MEDIA_SHARES_ENABLED was here until 2026-09-05, declared inert with the
  // boilerplate reason below ("read by nothing... wire the reader when the
  // corresponding surface ships"). The surface HAD shipped. POST
  // /api/media/:id/share was reading it under a name that does not exist —
  // "MEDIA_SHARING_ENABLED" — so R6 correctly reported no reader and the
  // owner-decision boilerplate absorbed the report. Two halves of one defect,
  // each individually plausible, neither visible from the other side. That is
  // exactly the asymmetry R9 closes. Entry deleted: the flag has a reader now.
  {
    flag: 'MEDIA_GEMS_SUBMIT_ENABLED', seededIn: '2038_media_admin_flags.sql:51', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_GEMS_WRONG_PLACE_REPORT_ENABLED', seededIn: '2038_media_admin_flags.sql:53', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_GEMS_ADD_TO_TRIP_ENABLED', seededIn: '2038_media_admin_flags.sql:55', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_GEMS_DIRECTIONS_ENABLED', seededIn: '2038_media_admin_flags.sql:57', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_AI_PROVENANCE_LABELS_ENABLED', seededIn: '2038_media_admin_flags.sql:61', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },
  {
    flag: 'MEDIA_ADMIN_REVIEW_ENABLED', seededIn: '2038_media_admin_flags.sql:69', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Part of the MEDIA_* suite seeded by 2038 (its header at :1 reads "All MEDIA_* feature flags for the Media destination"). Sibling flags in the same INSERT ARE read (MEDIA_RANKING_ENABLED, MEDIA_VIEW_MODE_GRID_ENABLED, MEDIA_SHARES_ENABLED and others appear in CLASSIFIED above), so the suite was seeded wholesale and wired selectively. Seeded false and read by nothing: the admin list shows a value that gates no code path, and because it reads false an operator would reasonably conclude the surface is off. OWNER DECISION: wire the reader when the corresponding surface ships, or drop the row until it does. Low severity — CAPABILITY by convention, so the failure is an ungated feature, not a stop that fails to stop.',
  },

  // ── Not a boolean at all. ────────────────────────────────────────────────
  {
    flag: 'MEDIA_DEFAULT_VIEW_MODE', seededIn: '2038_media_admin_flags.sql:75', kind: 'CONFIG',
    disposition: 'owner-decision',
    reason:
      'Names a MODE, not a gate — the feature_flags row carries a boolean `enabled` column, so a flag whose meaning is "which view mode is default" cannot express its own value here and would need the metadata column, which has no reader (see freeze_* above). Seeded false and read by nothing. OWNER DECISION: move the default into config or metadata with a reader, or drop the row; as it stands it is a boolean standing in for an enum and cannot work whichever way it is toggled.',
  },

  // ── events_*: seeded TRUE, unread. The admin list agrees with reality ────
  // ── only by coincidence; it diverges the moment one is switched off. ─────
  {
    flag: 'events_invites_enabled', seededIn: '0080_events_extension.sql:422', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Event invite system". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },
  {
    flag: 'events_cohosts_enabled', seededIn: '0080_events_extension.sql:423', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Event co-host system". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },
  {
    flag: 'events_reports_enabled', seededIn: '0080_events_extension.sql:424', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Event reporting". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },
  {
    flag: 'events_reminders_enabled', seededIn: '0080_events_extension.sql:425', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Event reminders". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },
  {
    flag: 'events_share_links_enabled', seededIn: '0080_events_extension.sql:426', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Event shareable links". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },
  {
    flag: 'events_join_leave_enabled', seededIn: '0080_events_extension.sql:427', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the event flag block in 0080 (:420-428) as "Convenience join/leave shortcuts". No reader: the capability is unconditionally ON in code, and the flag records an intention rather than a gate. Because it is seeded TRUE the admin list agrees with observed behaviour today, which is exactly why this has gone unnoticed — the disagreement only appears the first time someone toggles it OFF during an incident and nothing changes. OWNER DECISION: wire the reader if the capability is meant to be switchable, or drop the row so the admin list stops offering a switch that does nothing.',
  },

  // ── Surfaced 2026-08-12 by fixing the seed-scanner's statement terminator. ─
  //
  // All four were seeded all along; the scan could not see them because a
  // semicolon inside a description truncated the statement that seeds them. They
  // are NOT new flags and nothing about them changed — only the check's ability
  // to ask about them. Each was then read in context by the census
  // (docs/ops/flag-disposition.md), which is why these carry `remove-from-seed`
  // rather than `owner-decision-pending`: they were examined on discovery.

  // ── location_phase*: the oldest rows in the table, from 0037. ────────────

  // ── Individually-seeded flags with no reader. ────────────────────────────
  {
    flag: 'COMPASS_DIVERSITY_ENABLED', seededIn: '0053_compass_feed_intelligence.sql:198', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by 0053. Reachable ONLY through compass/flags.ts, whose loader filters .like("flag","COMPASS_%") and so would find it — but no call site asks for it. Note the trap recorded in the fact layer at 6.1: through that loader an unseeded flag and a deliberately-off flag are indistinguishable, and so is an unasked one. OWNER DECISION: wire it to the diversity re-ranking it names, or drop the row.',
  },
  {
    flag: 'COMPASS_FAIR_EXPOSURE_ENABLED', seededIn: '0053_compass_feed_intelligence.sql:199', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by 0053, no reader. Same COMPASS_% loader situation as COMPASS_DIVERSITY_ENABLED. OWNER DECISION: wire or drop.',
  },
  {
    flag: 'COMPASS_ACTIVE_REWARDS_ENABLED', seededIn: '0053_compass_feed_intelligence.sql:200', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by 0053, no reader. Same COMPASS_% loader situation. OWNER DECISION: wire or drop.',
  },
  {
    flag: 'compass_ai_enabled', seededIn: '0117_beta_feature_flags.sql:27', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded true by the beta flag block. Lower-case, so it is NOT reachable through the COMPASS_% loader either (compass/flags.ts filters on the upper-case prefix) — it could only ever be read through isFlagEnabled, and nothing does. OWNER DECISION: wire or drop. (AI-assisted writing uses its own dedicated compass_ai_writing_enabled flag, migration 2221, NOT this one.)',
  },
  {
    flag: 'ai_visual_regeneration_enabled', seededIn: '0194_generated_visuals.sql:92', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded false by 0194, no reader. Admin regeneration exists in routes/adminVisuals.ts but gates on ai_visual_admin_review_enabled instead, so this row is a duplicate intention that was never wired. OWNER DECISION: most likely remove-from-seed; confirm the admin path is the intended gate.',
  },
  {
    flag: 'passport_contribution_enabled', seededIn: '0037_feature_flags.sql:25', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded false by 0037, no reader. The passport surfaces that DID ship read passport_stamps_enabled and passport_memories_enabled, both of which are in the read inventory. OWNER DECISION: wire or drop.',
  },
  {
    flag: 'plan_geofence_full_enabled', seededIn: '0037_feature_flags.sql:30', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded false by 0037. Its sibling plan_geofence_enabled IS read (routes/geofence.ts:65, a direct read declared in DIRECT_READS). This is the second-stage flag of a two-stage rollout whose second stage was never wired. OWNER DECISION: wire the full-geofence branch or drop the row.',
  },
  {
    flag: 'stamp_admin_award_enabled', seededIn: '0081_stamp_system_v2.sql:252', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'Seeded false by the stamp system v2 migration, no reader. Manual admin award exists in the admin stamp routes but is gated by requireAdmin rather than by this flag. OWNER DECISION: most likely remove-from-seed, since the authorization check is the real gate.',
  },


  // The ten flags discovered here on 2026-08-12 by fixing the seed scanner have
  // been RETIRED, not resolved into entries. Their wire-or-drop pass required a
  // live read — a branch consulting the flag and changing behaviour — and none
  // of the ten had one, so all ten were dropped by
  // src/migrations/2080_retire_inert_seeded_flags.sql with their seeds
  // neutralised in 0051/0062 (and the second-tree migrations/0041).
  //
  // Rule R7 below is what removed these entries rather than a judgement call: an
  // inert declaration must still be TRUE, and a flag no longer seeded by any
  // migration fails STALE INERT ENTRY. The disposition value
  // `owner-decision-pending` is deliberately left in DISPOSITIONS with nothing
  // using it — it is the vocabulary for the next time a scanner fix surfaces a
  // flag nobody has examined, and removing it would mean re-deciding what that
  // state is called under time pressure.
  {
    flag: 'media_event_retention_enabled', seededIn: '4031_media_event_erasure_and_retention.sql:15', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason: 'READ IN SQL, NOT TYPESCRIPT: purge_expired_media_events in 4031 reads this row under FOR SHARE and requires both enabled=true and metadata.policy_status=approved_after_legal_review. Missing, FALSE, malformed or unapproved metadata returns enabled:false without deleting; SQL errors fail the worker. The existing intel retention scheduler calls the RPC. The 30-day proposal stays OFF pending the legal review required by owner-decisions-20261004.md Q11(a); account erasure is separate and ungated. mediaEventPrivacy.pglite.test.ts and mediaEventPrivacy.postgres.test.ts exercise the transaction boundary.',
  },
  {
    flag: 'memory_snapshots_enabled', seededIn: '3990_memory_snapshots.sql:7', kind: 'CAPABILITY',
    disposition: 'owner-decision',
    reason:
      'READ IN SQL, NOT TYPESCRIPT (owner decision 2026-10-17). memory_snapshot_private.enabled() at 3990_memory_snapshots.sql:10-17 reads it together with memory_kernel_enabled (FOR SHARE NOWAIT, count = 2 AND bool_and(enabled IS TRUE)), and the prepare, append and read snapshot RPCs call that function (purge deliberately does not, so erasure stays available while the feature is off, as the 3990 seed row states), so the flag is enforced at the transaction boundary and fails closed: an absent row or either flag off means disabled. A redundant TypeScript pre-check was considered and declined: it would change the error order (not_found vs feature_disabled) and add a second, weaker reading of the same switch.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// UNSEEDED_READS — the OTHER direction. A flag the code READS that no migration
// SEEDS: a "phantom flag".
//
// INERT_SEEDED_FLAGS above records seeded-but-unread. This records read-but-
// unseeded, and until 2026-09-05 nothing in this repo checked for it at all.
// The asymmetry was not theoretical. Eight phantoms were live on main:
//
//   MEDIA_WORLD_SHELL_ENABLED         seeded by 2300
//   MEDIA_HIDDEN_GEMS_NEARBY_ENABLED  seeded by 2300
//   PORTAVA_PUBLISHER_BOOST_ENABLED   seeded by 2300
//   PORTAVA_FEATURED_BOOST_ENABLED    seeded by 2300
//   COMPASS_TELEGRAPH                 seeded by 2300
//   MEDIA_SHARING_ENABLED             a misspelling — read site corrected to
//                                     MEDIA_SHARES_ENABLED, which was seeded
//                                     all along and declared INERT right here
//   SEARCH_SIGNAL_DECAY_DAYS          below
//   place_provenance_stamping_enabled below
//
// A phantom is quieter than an inert row. An inert row at least appears in the
// admin list, so an operator can see the lie. A phantom read appears nowhere:
// the gate reads false forever, the surface looks deliberately disabled, and
// the only way to tell the difference is to grep the migrations for a name
// nobody has reason to doubt. MEDIA_SHARING_ENABLED sat one letter away from
// its own seeded row for weeks with both halves of the defect recorded in this
// file, in two lists, neither of which could see the other.
//
// AN ENTRY HERE IS NOT AN EXEMPTION FOR CONVENIENCE. It is the judgment that
// this particular flag should NOT be seeded, with the reason. If the answer is
// "seed it", the answer is a migration, not an entry. R10 keeps each entry
// honest: seed the flag and the entry must go; delete the read and the entry
// must go.
// ─────────────────────────────────────────────────────────────────────────────
const UNSEEDED_DISPOSITIONS = new Set([
  'deliberate',     // the ABSENCE is the design; seeding it would be the defect
  'owner-decision', // examined, remedy argued, call handed to an owner
]);

// ── RETIRED 2026-09-05: SEARCH_SIGNAL_DECAY_DAYS ────────────────────────────
// The entry asked for exactly one of two outcomes, and this PR delivers the one
// it called "the real repair": A COLUMN PLUS A SEED, not a seed alone.
//
// Its objection was specifically to seeding ALONE — getDecayConfig selected a
// `numeric_value` column that does not exist, so the read 42703'd before the row
// was ever reached and a seeded row would only have added an admin switch that
// did nothing. This change moves the reader onto `metadata->>'half_life_days'`
// (metadata IS a real column) AND seeds the row in 2306. The objection is met.
//
// Its second concern — that this "would make decay disableable for the first
// time, which is a behaviour change and an owner decision" — does not bite,
// because there is nothing to disable. The capability writes through the
// `upsert_compass_search_signal` RPC into `compass_search_signal_log`, and
// NEITHER EXISTS: the table is absent from the canonical migration chain and
// from the live CI schema, its DDL still sitting unapplied in the frozen root
// artifacts/api-server/supabase/migrations/. logSearchNudge's RPC call fails and
// is only logger.warn'd, so the log is never written and decay has never
// operated on any data in any environment.
//
// That also corrects a claim this entry made: "Search-signal decay has been
// running, at the default half-life, since it shipped." The CONFIG resolved to a
// compiled-in default, but the capability it configures has no writer. 2306
// therefore seeds `enabled = false` and records the precondition for turning it
// on — port the DDL into the canonical chain first.
//
// The entry has outlived its subject, which is the second of the two outcomes
// check-flag-polarity offers when a migration seeds an UNSEEDED_READS flag.
const UNSEEDED_READS = [{ flag: 'safety_review_enabled', file: 'app/(auth)/sign-in.tsx', disposition: 'deliberate', reason: 'Its row comes with the lock that guards it, in the proposal src/test/db/proposals/market_activation.sql, which has no migration number yet. An absent row reads as off, and that is the only right answer before the lock is there: a row without the trigger could be turned on without one confirmation.' }, { flag: 'privacy_requests_enabled', file: 'app/profile/edit/account.tsx', disposition: 'deliberate', reason: 'Its row comes with the lock that guards it, in the proposal src/test/db/proposals/market_activation.sql, which has no migration number yet. An absent row reads as off, and that is the only right answer before the lock is there: a row without the trigger could be turned on without one confirmation.' }, { flag: 'child_safety_desk_enabled', file: 'src/components/ReportSheet.tsx', disposition: 'deliberate', reason: 'Its row comes with the lock that guards it, in the proposal src/test/db/proposals/market_activation.sql, which has no migration number yet. An absent row reads as off, and that is the only right answer before the lock is there: a row without the trigger could be turned on without one confirmation.' }, { flag: 'voice_upload_cleanup_enabled', file: 'services/telegraph/voiceUploadNotes.ts', disposition: 'deliberate', reason: 'Its row comes with the table it is about, in the proposal src/test/db/proposals/voice_upload_notes.sql, which has no migration number yet. An absent row means that no upload is noted, so nothing is removed and the send door has no reason to refuse an old recording. Seeding it without the table would make that false.' },
  {
    flag: 'place_provenance_stamping_enabled',
    file: 'lib/placeProvenance.ts',
    disposition: 'deliberate',
    reason:
      'DO NOT SEED — unseeded ON PURPOSE, and the code says so at lib/placeProvenance.ts:1-19: "Off by ' +
      'default (an absent flag reads false), which is also the only safe state on any database where 2101\'s ' +
      'source_id column does not yet exist: stamping a column that is not there would fail the write. Flip ' +
      'the flag only after 2101 has been applied to the target." Seeding it would put a switch in the admin ' +
      'list whose ON position breaks place-supply writes on any database that has not had the source_id ' +
      'migration applied. The absent row IS the interlock. This entry exists so the next sweep does not ' +
      '"fix" it: the flag should be seeded by the same migration that guarantees the column, not by a ' +
      'phantom-flag cleanup.',
  },
  {
    flag: 'compass_personal_notices_enabled',
    file: 'lib/compassNoticeSwitches.ts',
    disposition: 'owner-decision',
    reason:
      'The five new Compass notices (compass/CompassNoticeProducer.ts). No row, off and unreadable all mean that ' +
      'nobody gets one, so the server is complete without the row. The owner creates it when people may be ' +
      'notified: INSERT INTO feature_flags (flag, enabled, description) VALUES (\'compass_personal_notices_enabled\', ' +
      'true, \'Personal Compass notices\'). Seeding it would only add a switch before that decision.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// APP_UNRESOLVED_READS — app-tree call sites whose flag argument is not a
// literal and not a const this scanner can follow.
//
// Same purpose as UNRESOLVABLE below, for the app tree: the scanner must not be
// allowed to shrug at an argument it cannot read, because "I could not tell
// which flag this is" and "this flag is fine" must not look the same.
// ─────────────────────────────────────────────────────────────────────────────
const APP_UNRESOLVED_READS = [
  {
    file: 'app/(tabs)/media.tsx',
    expr: 'flagKey',
    reason:
      'Both sites map over the module-level ALL_MODES array, whose three entries carry literal ' +
      '`flagKey: \'MEDIA_VIEW_MODE_{FULLSCREEN,GRID,HIDDEN_GEMS}_ENABLED\'` properties. The scanner reads ' +
      'those literals through its `flagKey:` pattern, so all three names ARE in the app-read population and ' +
      'ARE checked by R9 — the unresolvable call site adds no name the scan is missing. Verified by hand ' +
      'against media.tsx on 2026-09-05; all three are seeded by 2037_media_tab_flags.sql. ' + 'census-media §34 (2026-09-27) added a FOURTH entry, `flagKey: \'MEDIA_TAB_WORLD_DEFAULT_ENABLED\'` (seeded by 3340), read the same way. For that entry both filter sites call resolveMediaSurfaceDecisions (src/features/media/state/mediaSurfaceFlags.ts), which reads it and MEDIA_WORLD_SHELL_ENABLED as isEnabled literals.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// SHADOW_READERS — files defining their own function named like a shared helper.
//
// These are the reason a call-site-pattern check cannot work. Each needs its
// ACTUAL polarity recorded, because they do not agree with the shared helper or
// with each other.
// ─────────────────────────────────────────────────────────────────────────────
const SHADOW_READERS = [
  {
    file: 'lib/capability/schemaCapability.ts',
    fn: 'readFlagState',
    reason:
      'NOT A SHADOW OF A SHARED HELPER -- it is the tree\'s only FOUR-VALUED flag reader, and it appears here ' +
      'because it lives outside SHARED_HELPER_FILES and readFlagState joined CAP_READERS on 2026-09-15. It ' +
      'returns "on" | "off" | "absent" | "unreadable" and DECIDES NOTHING: the error is BOUND (`if (!res || ' +
      '!("error" in res) || res.error) return "unreadable"`) and the catch returns "unreadable" too, so no ' +
      'failure path can produce "on". Its two callers both act on that. resolveCapability (same file) treats ' +
      'everything that is not "on" as enabled:false and logs the unreadable case at WARN -- fail-CLOSED. ' +
      'lib/discoveryLayoverMode.ts REFUSES on "unreadable" (Discovery refusal envelope, coverage "nothing", ' +
      'failedSources ["feature_flags"]) and is off on "absent"/"off" -- stricter than fail-closed, because ' +
      'its flag is a RESTRICTION and "we could not read it" must not silently lift the restriction. ' +
      'Verified by hand at 3aef5dfbe against schemaCapability.ts:324-333 and :347-359.',
  },
  // routes/airport.ts had the one shadow that FAILED OPEN — `if (error) return
  // true; if (data == null) return true;`, the exact inverse of the shared
  // helper under the same name, feeding every gate in that router. It was
  // deleted (not corrected in place) in favour of importing the shared helper,
  // so there is no longer a shadow there to declare. Red-proofed by
  // src/test/airportFlagPolarity.test.ts, which drives the real routes with a
  // no-row and an erroring feature_flags table and asserts they stay closed.
  {
    file: 'routes/passportStamps.ts',
    fn: 'isFlagEnabled',
    reason:
      'Shadow, single-argument (takes the flag name only, resolves its own client). Fails CLOSED — `if (error) ' +
      'return false` — matching the shared helper; its own comment records that it previously failed open and ' +
      'was corrected in FL-05. Verified by hand at c89f09a77: reads only passport_* CAPABILITY flags.',
  },
  {
    file: 'routes/hiddenGems.ts',
    fn: 'isFlagEnabled',
    reason:
      'Shadow. Destructures `data` only, never `error`; try/catch returns false. Fails closed on a thrown ' +
      'query but treats a returned error object as "no row" → false, which lands in the same place. Verified ' +
      'by hand at c89f09a77: reads only hidden_gems_* / local_guides_enabled CAPABILITY flags.',
  },
  {
    file: 'routes/safeReturn.ts',
    fn: 'isFlagEnabled',
    reason:
      'Shadow, and NO LONGER A BOOLEAN. It returns a THREE-STATE FlagState — "on" / "off" / "unknown" — and ' +
      'returns "unknown" for a missing client, a returned error object and a thrown query alike; only a row ' +
      'it actually read produces "on" or "off". The prose here said "Fails closed" until 2026-09-08, which ' +
      'was the description of the previous shape and was wrong about this one in the direction that matters: ' +
      'a boolean false collapses "the flag is off" into "the flag could not be read", and this route answered ' +
      'the second with a 404 feature_disabled — telling someone walking home that Safe Return does not exist ' +
      'for them because a table was unreadable. The third state is what lets sendFlagUnknown answer 503 and ' +
      'retryable instead. Reads only safe_return_* CAPABILITY flags (verified by hand at c89f09a77; the ' +
      'reader shape re-read at 6639d347).',
  },
  {
    file: 'lib/safeReturnScheduler.ts',
    fn: 'isFlagEnabled',
    reason:
      'Shadow, and NO LONGER A BOOLEAN. Same three-state FlagState as routes/safeReturn.ts above: a returned ' +
      'error and a thrown query each yield "unknown", both logged at ERROR, and only a row actually read ' +
      'yields "on" or "off". The prose here said "Fails closed" until 2026-09-08 and described the previous ' +
      'shape. The distinction is load-bearing HERE IN THE OPPOSITE DIRECTION from the route: this is the ' +
      'missed-check-in escalation loop, and standing it down because a flag row could not be read would ' +
      'silently switch off the escalation for everyone. On "unknown" the scheduler does NOT stand down — ' +
      'per-session consent still gates every action it takes. Reads only safe_return_* CAPABILITY flags ' +
      '(verified by hand at c89f09a77; the reader shape re-read at 6639d347).',
  },

];

// ─────────────────────────────────────────────────────────────────────────────
// UNRESOLVABLE — flag arguments that are not string literals.
//
// These FAIL unless listed. A computed flag name is a hole in the inventory:
// the check cannot tell whether the name that arrives at runtime is a stop.
// ─────────────────────────────────────────────────────────────────────────────
const UNRESOLVABLE = [
  {
    file: 'services/markets/activation.ts',
    expr: 'flag',
    covers: ['ban_return_enabled', 'safety_review_enabled', 'retention_execution_enabled', 'privacy_requests_enabled', 'child_safety_desk_enabled', 'five_market_payments_enabled'],
    reason:
      'marketFeatureState(sc, feature) reads FEATURE_FLAG[feature], a frozen map in lib/markets/requirements.ts with exactly these six names; ' +
      'account_deletion maps to null and reads no flag. Each is a CAPABILITY that is off unless the row says true: "off" and "unknown" ' +
      'start nothing, and "on" counts only together with market_feature_ready() of the database. None of them is a stop.',
  },
  {
    file: 'lib/capability/schemaCapability.ts',
    expr: 'def.flag',
    covers: ['media_canonical_enabled', 'locate_friends_enabled', 'intel_rewards'],
    reason:
      'resolveCapability(sc, def) reads def.flag, a field of the CapabilityDefinition handed to it. The ' +
      'registry of definitions is lib/capability/registry.ts, whose CAPABILITIES map is Object.freeze()d and ' +
      'holds exactly three: MEDIA_CANONICAL (media_canonical_enabled, :55), LOCATE_FRIENDS_CREW_PRESENCE ' +
      '(locate_friends_enabled, :120) and INTEL_REWARD_REVERSAL (intel_rewards, :179). All three are ' +
      'CAPABILITY, and every path through this file is fail-CLOSED -- see the SHADOW_READERS entry for ' +
      'readFlagState above. This read was INVISIBLE to the check until readFlagState joined CAP_READERS on ' +
      '2026-09-15, which is the point of adding it: an unseen read is not a safe read. Verified by hand at ' +
      '3aef5dfbe (grep -n \'flag: "\' lib/capability/registry.ts returns exactly those three lines).',
  },
  {
    file: 'lib/visuals/service.ts',
    expr: 'purposeFlag(req.purpose)',
    covers: ['ai_event_headers_enabled', 'ai_place_headers_enabled', 'ai_trip_covers_enabled'],
    reason:
      'Computed from a request field via purposeFlag() (lib/visuals/service.ts:95-100). Listed rather than ' +
      'resolved because the check does not do interprocedural constant folding and must not pretend to. ' +
      'CORRECTED 2026-08-10: this entry previously claimed the function returns "one of ' +
      'ai_event_headers_enabled / ai_place_headers_enabled". It returns THREE — :99 returns ' +
      'ai_trip_covers_enabled for purpose "trip_cover". The omission was caught by the seeded-flag ' +
      'population, which reported ai_trip_covers_enabled as seeded-but-never-read; it is read, through here. ' +
      'That is the argument for `covers` being a machine-checked list rather than prose.',
  },
  {
    file: 'routes/mediaFeed.ts',
    expr: 'flagName',
    covers: ['MEDIA_FOLLOWING_ENABLED', 'MEDIA_FOR_YOU_ENABLED'],
    reason:
      'Loop variable over a local map of MEDIA_* capability flags, every one of which is separately present in ' +
      'CLASSIFIED from its literal call sites elsewhere in the same file. Verified by hand at c89f09a77.',
  },
  {
    file: 'lib/places/recaps.ts',
    expr: 'kind === "place" ? "place_recaps_enabled" : "moment_recaps_enabled"',
    covers: ['place_recaps_enabled', 'moment_recaps_enabled'],
    reason:
      'Ternary selecting between two literals. Both are *_enabled CAPABILITY by convention and both appear ' +
      'in LIVE_PLACES_REQUIREMENTS in lib/featureFlags.ts. Declared rather than folded because the check does ' +
      'not evaluate expressions, and a check that starts guessing at expressions will eventually guess wrong ' +
      'about a stop. Verified by hand at c89f09a77.',
  },
  {
    file: 'routes/tripReadiness.ts',
    expr: 'READINESS_FLAG',
    covers: ['trip_readiness_enabled'],
    reason:
      'Imported const from domain/trips/services/tripReadiness.ts (trip_readiness_enabled), CAPABILITY by convention. The check ' +
      'resolves consts only within a single file and does not follow imports. Verified by hand at c89f09a77.',
  },
  {
    file: 'lib/discoveryLayoverMode.ts',
    expr: 'LAYOVER_DISCOVERY_MODE_FLAG',
    covers: ['layover_discovery_mode_enabled'],
    reason:
      'Imported const from services/airport/LayoverSnapshot.ts:147 ' +
      '(layover_discovery_mode_enabled), CAPABILITY by the *_enabled convention. NOT a stop: `true` turns ' +
      'the Layover restriction on, and no operator ever reaches for this row to halt an incident. It is ' +
      'read through readFlagState, NOT isFlagEnabled, and that changed on 2026-09-15 because this flag ' +
      'WITHHOLDS rather than adds: isFlagEnabled answers false for a missing row AND for an unreadable ' +
      'feature_flags, and the consumer treated false as OFF, so an unreadable flags table silently served ' +
      'the ORDINARY UNGATED list. readFlagState keeps the three answers apart and the consumer now refuses ' +
      '(coverage "nothing", failedSources ["feature_flags"]) on the unreadable one -- STRICTER than ' +
      'fail-closed-to-off, never weaker. An ABSENT row is still an answer and still means off. The check ' +
      'resolves consts only within a single file and does not follow imports. Declared rather than inlined ' +
      'AS A LITERAL ON PURPOSE: the constant is published from the LAYOVER side precisely so the producing ' +
      'lane and the consuming lane cannot spell the flag differently, and copying the string into Discovery ' +
      'to satisfy this check would re-create the divergence the export exists to prevent. Verified by hand ' +
      'at 3aef5dfbe -- grep for the identifier across src/ (excluding tests) returns exactly three non-test ' +
      'sites: the declaration, the import, and the single readFlagState call.',
  },
  {
    file: 'routes/entryRequirements.ts',
    expr: 'ENTRY_FLAG',
    covers: ['passport_entry_intelligence_enabled'],
    reason:
      'Imported const from lib/entryRequirements.ts (passport_entry_intelligence_enabled), CAPABILITY by ' +
      'convention. The check resolves consts only within a single file and does not follow imports, so this ' +
      'is declared rather than silently resolved. Verified by hand at c89f09a77.',
  },
  {
    file: 'services/airport/layoverEntryGate.ts',
    expr: 'ENTRY_FLAG',
    covers: ['passport_entry_intelligence_enabled'],
    reason:
      'The SAME imported const as the routes/entryRequirements.ts entry above, and unresolvable for the same ' +
      'reason: consts are resolved within one file and imports are not followed. Copying the literal into ' +
      'this file to satisfy the check would put the flag name in two places and is exactly what the shared ' +
      'export exists to prevent. The read is fail-CLOSED and the module says so at the call site: a ' +
      'feature_flags table that cannot be read makes isFlagEnabled return false, which lands on ' +
      'unresolved/entry_intelligence_disabled, and an unresolved corridor never produces a landside yes. ' +
      'Verified by hand at ecc2a0a5b -- grep -n ENTRY_FLAG src/services/airport/layoverEntryGate.ts returns ' +
      'exactly two lines, the import and the single isFlagEnabled call, plus one mention in the file header ' +
      'comment.',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// DIRECT_READS — every `.from("feature_flags")` outside the shared helper.
//
// The recorded human judgment. Key is `file::flag` for reads with a resolvable
// literal name, or `file::<shape>` for the ones where no name is resolvable.
// Reasons state what the read ACTUALLY does on failure, including when that is
// fail-open — a false "verified fail-closed" would be worse than no entry.
// ─────────────────────────────────────────────────────────────────────────────
const V = 'verified by hand at c89f09a77';
const DIRECT_READS = [
  { file: 'lib/rankingDebugSamplePurgeScheduler.ts', flag: 'ranking_debug_samples_purge_enabled', reason: 'census-discovery §133 (DV-52), verified by hand on this branch: readPurgeFlag returns the raw `enabled` value, and null on an error, a throw or an absent row. The tick calls purge_old_ranking_debug_samples only when that value is exactly TRUE; FALSE is `disabled`, null is `no_flag`, and neither issues a DELETE. Fail-closed: the read gates a DELETE, so every non-TRUE answer deletes nothing. Pinned by src/test/discoveryServeLogRetention.test.ts R1–R3.' },
  { file: 'lib/rankingDebugSamplePurgeScheduler.ts', flag: 'ranking_debug_incident_capture_enabled',
    reason: 'On 4054 the legacy switch is absent. A boolean incident control identifies mandatory expiry, including when capture is off. Missing or unreadable controls never authorize deletion. Verified in discoveryServeLogRetention.test.ts.' },
  { file: 'lib/mediaAnalytics.ts', flag: 'MEDIA_ANALYTICS_ENABLED', reason: 'Reviewed 2026-11-14: persistMediaEventBatch requires an explicit boolean receipt. Error, throw, absent or malformed flag returns failed for every event and performs no insert; FALSE explicitly discards the batch. TRUE proceeds to an awaited insert with returned-ID validation. mediaAnalyticsReceipt.test.ts covers failed reads and insert receipts; privacy PGlite tests cover trigger-suppressed rows.' },
  { file: 'routes/tripNearby.ts', flag: 'trip_nearby_checkpoints_enabled', reason: 'Reviewed at bfda35d22 (2026-11-05): this availability read returns degraded_unavailable when the flag or membership query errors; a throw reaches asyncHandler. Missing/FALSE is unavailable, and only enabled===true with eligible membership makes it available. No error enables collection; commands enforce their own gate in 4013.' },
  { file: 'services/airport/LayoverRecommendationService.ts', flag: 'layover_live_intersection_enabled', reason: 'readLiveIntersectionFlag returns LayoverRead<boolean>. Database error or throw logs the reason and returns degraded(false, live_flag_unreadable); the recommendation read preserves explicit liveDisclosure and applies the typed conservative fallback. Missing/FALSE is a deliberate disabled read. layoverLiveRead tests pin error, throw, disabled and enabled paths.' },
  { file: 'lib/layoverServiceAudit.ts', flag: 'layover_service_write_audit_enabled', reason: '3890 schema sentinel selects flag, never enabled. A present migration marker runs bounded expiry even after auditing is disabled; only null means absent. Read error, throw, malformed marker or failed/invalid RPC result reports failed and increments the existing retention job failure state. Atomic audit tests A7 prove disabled-flag expiry on the migrated database.' },
  { file: 'services/airport/LayoverSafeReturnService.ts', flag: 'layover_safe_return_product_enabled', reason: 'layoverProductGate returns typed on/off/unavailable. Error or throw is unavailable: linked-product reads refuse503, canonical deadline sync reports gate_unavailable, checkpoint closure reports failure rather than claiming closed. Only a missing or explicitly false flag is off. DB product lifecycle tests cover the gate.' },
  // ── The capability contract's own four-state flag read ───────────────────
  {
    file: 'lib/capability/schemaCapability.ts',
    shape: 'var',
    covers: ['media_canonical_enabled', 'map_trip_projection_read_enabled'],
    reason:
      'readFlagState() — the capability contract reads feature_flags through a flag name passed in by ' +
      'the caller, so no literal is resolvable at this site. Fail-closed by construction and verified by ' +
      'hand: off, ABSENT and unreadable all resolve to enabled:false, which is the whole point of a ' +
      'four-state read (lib/capability/capabilityContract.test.ts pins each of the four). `covers` is the ' +
      'machine-checked list of every flag that reaches feature_flags through here, and it is what stops ' +
      'those flags being reported seeded-but-never-read: they ARE read, through this one site. Add a flag ' +
      'here when you add it to CAPABILITIES in lib/capability/registry.ts.',
  },

  // ── Reads whose failure direction is genuinely fail-closed ───────────────
  { file: 'compass/CompassFallbackFeedBuilder.ts', flag: 'COMPASS_FALLBACK_MODE_ENABLED', reason: `Read directly, error branch ${V}: try/catch → false. Fail-closed.` },
  { file: 'lib/creatorActivityScoreScheduler.ts',  flag: 'ACTIVITY_DISCOVERY_BOOST_ENABLED', reason: `Read directly, error branch ${V}: catch → false, with an inline comment stating the job is skipped rather than run on a degraded connection. Fail-closed.` },
  { file: 'lib/media/postMediaModerationHold.ts', flag: 'media_moderation_classifier_enabled', reason: 'The D-82 post-media hold (census-media MD269 (a), verifier F2, lane M 2026-10-07) reads the §36 stage flag itself so a failed read is told apart from FALSE: `error` → unknown and a throw → unknown, and unknown REFUSES the post write (503, try again); only an explicit enabled=true row turns the hold on, absent/false is off. Fail-closed for the gate it serves (held media never reaches a post on an unread flag). Pinned by src/test/mediaPostMediaHoldD82.test.ts "verifier F2".' },
  { file: 'lib/fsq/fsqPlaces.ts',                  flag: 'fsq_places_enabled',            reason: `Read directly, error branch ${V}: checks \`error\` → false AND catch → false. Fail-closed.` },
  { file: 'server/trips/planItemAudience.ts',     flag: 'trip_plan_selected_participants_enabled', reason: 'Read directly (both reads), error branch verified by hand at wave W plan-visibility (2026-10-12, census-trips §96): THREE-valued — an error or a throw is `unread`, never `off`. The write door (selectionStoreState) answers unread → 503 and off → the §90 422; the reader (readSelectedPlanItemIds) answers off → no selection and unread → null, which planItemAccessFor turns into no selection plus selectionUnread. Both directions fail closed; pinned by tripPlanVisibilityRuling.test.ts W6b/W6c.' },
  { file: 'server/trips/privateAnchorShares.ts',   flag: 'trip_private_anchor_sharing_enabled', reason: 'Read directly, error branch verified by hand at lane C wave 2 (2026-10-05): THREE-valued — readAnchorSharingFlag answers on | off | unread; an error or a throw is `unread`, never `off`, and every caller treats unread as "no grant honoured, say unread" (planItemAccessFor) and refuses to GRANT (anchorSharingOn is true only for on). Fail-closed for disclosure; a revoke never reads it (census-trips §81.2, §81.5).' },
  { file: 'lib/stamps/criteria/index.ts',          flag: 'stamp_criteria_engine_enabled', reason: `Read directly, error branch ${V}: checks \`error\` → false AND catch → false. Fail-closed.` },
  { file: 'lib/stamps/generationWorker.ts',        flag: 'stamp_auto_approve_artwork',    reason: `Read directly, error branch ${V}: checks \`error\` → false, so a failed read routes artwork to human review. Fail-closed.` },
  { file: 'lib/stamps/generationWorker.ts',        flag: 'stamp_premium_rendering_enabled', reason: `Read directly, error branch ${V}: checks \`error\` → false, legacy render path runs. Fail-closed.` },
  { file: 'routes/admin.ts',                       flag: 'safe_return_admin_logs_enabled', reason: `Read directly, error branch ${V}: catch → false, admin route denied. Fail-closed.` },
  { file: 'routes/geofence.ts',                    flag: 'plan_geofence_enabled',         reason: `Read directly, error branch ${V}: \`if (!db) return false\`, catch → false. Fail-closed.` },
  { file: 'routes/stamps.ts',                      flag: 'stamp_system_v2_enabled',       reason: `Read directly, error branch ${V}: catch returns 503 feature_not_available, same as the disabled path. Fail-closed.` },
  { file: 'services/passport/UnifiedStampService.ts', flag: 'stamp_unified_view_enabled', reason: `Read directly, error branch ${V}: checks \`error\` → false, legacy counts stay authoritative. Fail-closed.` },
  { file: 'services/trust/TrustEventService.ts',   flag: 'trust_engine_enabled',          reason: `Read directly, error branch ${V}: catch → false. Fail-closed.` },
  // ── Schema-presence markers: the row says a migration is installed, not that a feature is on (owner-verified 2026-10-17) ──
  {
    file: 'services/accountDeletion/accountMediaDeletion.ts', shape: 'var',
    covers: ['media_caption_translation_enabled', 'media_dubbing_enabled', 'media_derivative_jobs_enabled'],
    reason: 'markerInstalled() selects only `flag`, never `enabled`: a present row means the Media migration that created the retained table is installed, so its rows must be purged before the account finalises. An error, an undefined body or a row naming another flag throws (unavailable) and the erasure step retries with the request still pending; null means the schema is absent and there is nothing to purge. Fail-closed for erasure. Known limit: an operator who DELETES a marker row makes that purge skip silently. Verified by the owner 2026-10-17.',
  },
  { file: 'services/media/DerivedMediaLifecycleService.ts', flag: 'media_derivative_jobs_enabled', reason: 'derivativeSchemaStatus(): schema-presence marker (selects `flag`, not `enabled`). An error or undefined body throws "schema unavailable" and a row naming another flag throws "schema invalid", so derivative erasure retries; null means the derivative schema is absent and there is nothing to purge. Fail-closed for erasure. Verified by the owner 2026-10-17.' },
  { file: 'services/media/DerivedMediaLifecycleService.ts', flag: 'media_caption_translation_enabled', reason: 'purgeCaptionTranslation(): schema-presence marker (selects `flag`, not `enabled`). An error throws "schema unavailable"; an undefined body or another flag name throws "schema invalid"; null means the translation schema is absent and there is nothing to purge. Fail-closed for erasure. Verified by the owner 2026-10-17.' },
  { file: 'services/media/RetainedCaptionTranslationReconciler.ts', flag: 'media_caption_translation_enabled', reason: 'Reconciler schema-presence marker (selects `flag`, not `enabled`). An error or undefined body throws "schema unavailable" and another flag name throws "schema invalid", so the cleanup run fails and retries; null returns schemaInstalled:false with nothing scanned. Fail-closed for erasure. Verified by the owner 2026-10-17.' },
  { file: 'services/memory/resurfacingPolicyCommand.ts', flag: 'memory_resurfacing_policy_enabled', reason: 'writeResurfacingPolicy() gate: an error, a throw, a missing result or a non-boolean `enabled` answers {reason:"unavailable"} (503), never "off"; only an absent row or enabled=false means disabled. Stricter than the shared gates on purpose (resurfacingPolicyCommand.test.ts pins missing/invalid/null enabled -> 503). Fail-closed. Verified by the owner 2026-10-17.' },
  { file: 'services/trust/TrustGamingDetectionService.ts', flag: 'trust_gaming_detection_enabled', reason: `Read directly, error branch ${V}: no try/catch, but checks \`error\` explicitly, logs, and returns false. Fail-closed against a returned error; an outright throw propagates to the caller.` },

  // ── Fail-closed, but by a variable INITIALIZED OUTSIDE THE TRY, which is ──
  // ── the shape that makes static verification infeasible ───────────────────
  { file: 'routes/compass.ts',   flag: 'COMPASS_FEED_ENABLED', reason: `Read directly, error branch ${V}: the catch ONLY LOGS. Fail-closed comes from \`let feedEnabled = false\` declared before the try — the empty feed is returned. Correct, and precisely the shape no static rule can confirm.` },
  { file: 'routes/telegraph.ts', flag: 'compass_location_context_enabled', reason: `Read directly, error branch ${V}: catch is \`/* non-fatal */\`. Fail-closed comes from \`compassCtx\` initialized null before the try — degrades to no location context.` },
  { file: 'services/hiddenGems/CompassHiddenGemService.ts', flag: 'hidden_gems_compass_enabled', reason: `Read directly, error branch ${V}: fail-closed via the \`empty\` context object built before the try.` },
  { file: 'services/location/CompassLocationContext.ts',    flag: 'hidden_gems_compass_enabled', reason: `Read directly, error branch ${V}: fail-closed via \`hiddenGems\` initialized to [] before the try.` },

  // ── Fire-and-forget background tasks. A failed read means the side effect ─
  // ── silently does not happen. Safe here (no stamp / no memory is not an ───
  // ── exposure) but caller-dependent, hence recorded per site. ──────────────
  // REMOVED 2026-09-13 (census-layover L19/L162): `routes/airport.ts` no longer
  // reads `passport_stamps_enabled` directly. The layover seam moved off session
  // CREATION — where it minted a stamp for a city the traveller had not been to,
  // inside a `void (async () => ...)` block that could not report what it did —
  // onto `DELETE /airport/sessions/:id`, where it is awaited and goes through the
  // shared `isFlagEnabled` reader like every other gate on that file. The entry
  // is deleted rather than kept "in case it comes back": this checker fails on a
  // stale entry precisely so an allowlist cannot outlive its site.
  { file: 'routes/geofence.ts',   flag: 'passport_stamps_enabled',   reason: `Read directly inside a fire-and-forget block, ${V}: failure means no check-in stamp. Fail-closed.` },
  { file: 'routes/geofence.ts',   flag: 'passport_memories_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no suggested memory. Fail-closed.` },
  { file: 'routes/hiddenGems.ts', flag: 'hidden_gems_passport_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no gem-visit stamp. Fail-closed.` },
  { file: 'routes/hiddenGems.ts', flag: 'passport_memories_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no suggested memory. Fail-closed.` },
  { file: 'routes/hiddenGems.ts', flag: 'hidden_gems_pulse_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no Pulse post. Fail-closed.` },
  { file: 'routes/location.ts',   flag: 'passport_stamps_enabled',   reason: `Read directly inside a fire-and-forget block, ${V}: failure means no city stamp. Fail-closed.` },
  { file: 'routes/location.ts',   flag: 'passport_memories_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no suggested memory. Fail-closed.` },
  { file: 'routes/safeReturn.ts', flag: 'passport_stamps_enabled',   reason: `Read directly inside a fire-and-forget block, ${V}: failure means no Safe Return stamp. Fail-closed.` },
  { file: 'routes/safeReturn.ts', flag: 'passport_memories_enabled', reason: `Read directly inside a fire-and-forget block, ${V}: failure means no suggested memory. Fail-closed.` },

  // ── NOT fail-closed. Recorded truthfully rather than papered over. ────────
  {
    file: 'compass/CompassSearchDecayService.ts', flag: 'SEARCH_SIGNAL_DECAY_DAYS',
    reason:
      `Read directly, error branch ${V}: FAILS OPEN — a missing row returns \`{ enabled: true, halfLifeDays: ` +
      `DEFAULT_DECAY_DAYS }\`. Deliberate and harmless: this is a CONFIG row, not a gate, and the fallback is ` +
      `the compiled-in default. Recorded as fail-open because writing "fail-closed" here would be false. ` +
      `2026-09-05: the fallback is not a fallback, it is the ONLY path — the select names a numeric_value ` +
      `column that exists in no migration and in neither live database, so it returns 42703 before the row ` +
      `is even consulted. See UNSEEDED_READS; this is the one place in this file where a phantom flag is ` +
      `NOT fixed by seeding, because seeding it would change nothing an operator could observe.`,
  },
  {
    file: 'lib/rankLog.ts', flag: 'CREATOR_FATIGUE_ENABLED',
    reason:
      `Read directly, error branch ${V}: the catch KEEPS A PREVIOUSLY CACHED VALUE (60s TTL), so the failure ` +
      `direction depends on runtime cache state and is not a static property at all. Benign — worst case is a ` +
      `stale ranking-damping flag for one TTL. This site is the clearest single argument for why the ` +
      `"error branch is fail-closed" clause had to become a recorded judgment.`,
  },
  {
    file: 'routes/pulse.ts', flag: 'COMPASS_ENABLED',
    reason:
      `Read directly, error branch ${V}: THERE IS NO ERROR BRANCH FOR THIS READ. It sits inside a ~40-line try ` +
      `shared with a dozen unrelated operations and \`error\` is never destructured; a falsy \`.data?.enabled\` ` +
      `skips the Compass section. Effectively fail-closed, established by the absence of a branch rather than ` +
      `the presence of one.`,
  },
  {
    file: 'routes/rentABuddy.ts', flag: 'rent_buddy_enabled',
    reason:
      `Read directly, error branch ${V}: NO try/catch and no \`error\` destructuring. A rejected query throws ` +
      `past checkRentBuddyEnabled to the route handler, surfacing as a 500 rather than a flag decision — which ` +
      `denies the request, so the effective direction is closed, but by exception propagation, not by a branch.`,
  },
  {
    file: 'services/passport/StampAwardEngine.ts', flag: 'stamp_system_v2_enabled',
    reason: `Read directly, error branch ${V}: error or catch → \`{ awarded: false, reason: "switch_unreadable" }\` (an off switch is \`feature_disabled\`). Fail-closed, and documented as such in situ.`,
  },
  {
    file: 'services/passport/StampAwardEngine.ts', flag: 'passport_stamps_enabled',
    reason:
      `Read directly, error branch ${V}: FAILS OPEN — catch lets the award proceed, and the test is the ` +
      `three-state \`flagRow !== null && enabled === false\`, so only an EXPLICIT false row suppresses awards. ` +
      `Deliberate (documented in situ: stamps work out-of-box before migrations). Note this function contains ` +
      `BOTH this read and the fail-closed one above — opposite polarities, eighteen lines apart, same file.`,
  },

  // ── Bulk reads: no resolvable flag name at all ────────────────────────────
  // THE COMPASS BULK READ WAS THREE COPIES, AND "FAIL-CLOSED" WAS WRONG FOR ALL
  // THREE. Until 2026-09-08 CompassPipeline and CompassFrontLoadEngine each
  // carried their own `.like("flag", "COMPASS_%")` with its own dead try/catch,
  // and each of the three entries here said the same reassuring thing: catch →
  // {}, fail-closed. That is true of a CAPABILITY name and false of a STOP.
  // COMPASS_<TYPE>_SAFETY_BLOCK is a STOP — CompassSafetyFilter rule 15 reads it
  // out of that very map, in the normal feed and again through getFlags in
  // CompassFallbackFeedBuilder — so an empty map DISENGAGED the emergency switch
  // on exactly the failure an operator reaches for it during. The three loaders
  // did not agree by design; they coincided, and nothing made them agree.
  //
  // The other two entries are struck because the reads are gone: both files now
  // call fetchCompassFlags here. No new entry was needed for the survivor — it
  // was already declared, which is why the guard reported two stale entries and
  // not three.
  { file: 'compass/flags.ts', shape: 'bulk',
    reason: `Wildcard \`.like("flag", "COMPASS_%")\` — no flag-name literal exists to inventory. THE ONLY ` +
      `COMPASS_% read in the tree since 2026-09-08: CompassPipeline and CompassFrontLoadEngine had their own ` +
      `copies and now call \`fetchCompassFlags\` here. ${V}: \`.error\` IS observed (it was not before), and ` +
      `the answer is polarity-aware rather than uniformly "off". CAPABILITY names stay absent/falsy — ` +
      `fail-closed. COMPASS_<TYPE>_SAFETY_BLOCK is a STOP, and an empty map disengaged it on exactly the ` +
      `failure an operator reaches for it during, so a failed read returns \`FAILSAFE_COMPASS_FLAGS\` with ` +
      `every _SAFETY_BLOCK ENGAGED — the whole CompassItemType vocabulary, tsc-enforced. Launch-control flags ` +
      `are deliberately NOT engaged (see the module header). A failed load is never cached. A THROWN read ` +
      `keeps the empty map: measured against supabase-js 2.108.2, a network failure RESOLVES ` +
      `(\`{ error: { message: "TypeError: fetch failed" }, status: 0 }\`), so a catch here means a non-builder ` +
      `client — a wiring bug — not an unhealthy database, and blanking every content type for a wiring bug ` +
      `would hide it behind an empty feed.` },
  { file: 'lib/discoveryCandidates/pipelineFlags.ts', shape: 'bulk', reason: `\`.in("flag", [...])\` over the eight census-discovery §85 flags (3480–3484), each a literal at the read site and a *_enabled CAPABILITY by convention. Verified by hand at W10-I (§91): an \`error\`, a non-array \`data\` or a throw leaves the ON set empty, and a row counts only when it names the flag AND \`enabled === true\` — every stage off. Fail-closed.` },
  { file: 'services/ranking/DiscoveryRankingService.ts', shape: 'bulk', reason: `\`.in("flag", [...])\` over five legacy controls plus the 4054 incident control. Only true initiates an incident lookup. The database independently verifies scope before capture. ${V}: catch → {}, boosts off. Fail-closed.` },
  { file: 'services/ranking/MediaFeedRankingService.ts', shape: 'bulk', reason: `\`.in("flag", [...])\` over eight SCREAMING_CASE media ranking flags, each individually present in CLASSIFIED. ${V}: a \`defaults\` object of all-false is returned on failure. Fail-closed.` },
  { file: 'routes/adminRankingConfig.ts',            shape: 'bulk', reason: `Admin listing of ranking flags for display. ${V}: not a gate.` },
  { file: 'routes/adminRankingMetrics.ts',           shape: 'bulk', reason: `\`.in("flag", ["RANKING_EXPERIMENT_ENABLED"])\` for an admin metrics panel. ${V}: not a gate — display only.` },

  // ── Management surface: administers flags rather than gating on them ──────
  { file: 'routes/featureFlags.ts',       shape: 'management', reason: `THE ADMIN READ SURFACE: selects flag/enabled/description for the admin UI. Not a gate — it reports flag state, it does not act on it. Errors surface as db_error. ${V}.` },
  { file: 'routes/admin.ts',              shape: 'management', reason: `Admin dashboard listing all flags for display (select flag/enabled/description/updated_at, no filter). Not a gate — it reports flag state. ${V}.` },
  { file: 'routes/adminCompass.ts',       shape: 'management', reason: `Admin upsert of Compass flags by variable. A write. ${V}.` },
  // routes/circle.ts (POST /admin/circle/kill-switch) was listed here as a direct upsert; tm-followups moved it onto toggle_feature_flag_with_audit, so the entry was removed.
  // notifications.ts and admin.ts (safe-return) previously wrote flags via a raw
  // `.update({enabled}).eq("flag", <var>)`; audit FLAG-1/2 moved both onto the
  // audited toggle_feature_flag_with_audit RPC, so those var-shaped direct
  // writes no longer exist and their DIRECT_READS entries were removed.
  { file: 'routes/adminRankingConfig.ts', shape: 'var', reason: `Admin read-then-update of one ranking flag by variable; the update's error is checked and surfaced as db_error. A write. ${V}.` },
  {
    file: 'compass/CompassNotificationEngine.ts', shape: 'var',
    reason:
      `Flag name built by CONCATENATION from a runtime category — \`COMPASS_\${category}_SAFETY_BLOCK\` — so ` +
      `the inventory CANNOT enumerate the names this reads. Note the _SAFETY_BLOCK suffix: this is ` +
      `restriction-shaped and would be a STOP candidate if the names were visible. ${V}: catch → false, i.e. ` +
      `not blocked. FLAGGED FOR REVIEW: if these ever become genuine safety stops, false-on-error is the wrong ` +
      `default, and the names must be made literal so this check can see them at all.`,
  },

  // ── One-shot scripts. Operator-run tooling, not the serving path. ─────────
  { file: 'scripts/backfill-media-assets.ts',      flag: 'media_canonical_enabled',      reason: `One-shot backfill script preflight. ${V}: a falsy read aborts the backfill with an explanatory message. Fail-closed.` },
  { file: 'scripts/backfill-canonical-places.ts',  flag: 'external_places_enabled',      reason: `One-shot backfill script preflight. ${V}: a falsy read aborts the backfill. Fail-closed.` },
  { file: 'scripts/check-media-bucket-privacy.ts', flag: 'media_private_buckets_enabled', reason: `Read-only audit script preflight. ${V}: reports rather than acts.` },
  { file: 'scripts/set-media-buckets-private.ts',  flag: 'media_private_buckets_enabled', reason: `Bucket-privacy migration script preflight; refuses to run unless the flag is on or --force is passed. ${V}. Fail-closed.` },
  { file: 'scripts/stamp-smoke-check.ts',          flag: 'stamp_system_v2_enabled',      reason: `Smoke-check script. ${V}: an \`error\` fails the smoke check loudly. Fail-closed.` },
  { file: 'scripts/seed-demo-buddies.ts',          shape: 'management', reason: `Demo seeder upserting a rollout flag. A write, in throwaway seed tooling. ${V}.` },
];

// ─────────────────────────────────────────────────────────────────────────────
// APP_TREE_READS — seeded flags whose only reader is in the MOBILE APP tree.
//
// This check walks api-server/src (SRC, above) and nothing else. That is the
// right scope for everything else it does, but it leaves rule R6 — "every seeded
// flag is either read or declared inert" — unable to tell two very different
// situations apart:
//
//   (a) a flag nothing reads, anywhere; and
//   (b) a flag read by the mobile app, which fetches GET /api/feature-flags and
//       branches on the value client-side.
//
// Before this list there was no honest way to record (b). INERT_SEEDED_FLAGS
// asserts a flag is unread, which would be FALSE here and would park a live gate
// on a "wire or drop" list forever. An UNRESOLVABLE or DIRECT_READS `covers`
// entry is equally untrue: those are keyed to an api-server file and expression,
// and no such file exists for an app-tree read.
//
// The declaration is MACHINE-CHECKED, not trusted: rule R8 below opens the named
// app file and fails if the flag literal is not in it. If the read is deleted or
// the component moves, this check fails rather than continuing to vouch for a
// reader that is gone — the same argument the UNRESOLVABLE `covers` arrays make
// for being lists rather than prose.
//
// WHAT THIS LIST DOES NOT DO
// ==========================
//
// It does not verify the failure direction, because it cannot see the call
// site's error handling from here. An app-read flag is fail-closed by the shape
// of the transport — FeatureFlagsContext defaults a missing or unfetched flag to
// falsy — not by anything this list checks.
// ─────────────────────────────────────────────────────────────────────────────

// WHICH app tree. This matters more than it looks.
//
// There used to be two copies of the mobile app in this repository:
//
//   artifacts/travel-buddy    — FROZEN LEGACY. Not built, not shipped.
//                               ARCHIVED; the tree no longer exists on disk.
//   travel-buddy-standalone   — THE LIVE TREE. What actually ships, and where
//                               the readers this list vouches for actually live.
//
// This resolved to `artifacts/travel-buddy` until 2026-08-13 (owner ruling #7).
// The two trees hold byte-identical copies of MediaQuickCreateSheet.tsx, so R8
// passed either way and the mistake was invisible — but it made the check
// worthless in the one case it exists for: delete the live reader and R8 would
// keep vouching for it on the strength of the frozen copy, exempting the flag
// from R6 for a reader that no longer ships. Verified before correcting:
// hiding travel-buddy-standalone's copy left the guard at 0 problems; hiding
// artifacts/travel-buddy's copy is what produced a failure.
//
// It also had a shelf life, and the shelf life expired: artifacts/travel-buddy
// was archived on 2026-08-14. Had this still pointed there, R8 would now fail
// with CANNOT VERIFY against a tree that had been deliberately removed — and
// the tempting fix at that moment is to delete the entries, which the message
// above expressly warns against. Correcting it a day early is why the archival
// did not have to touch this file's behaviour at all.
// FLAG_POLARITY_APP_ROOT is the app-tree twin of FLAG_POLARITY_SRC above, and
// exists for the same reason and with the same safety: it lets a test aim the
// app-tree scan at a fixture so R9's app half can be PROVEN to fire, and it
// cannot be used to make the check examine less, because pointing it at an
// empty or wrong directory produces "VACUOUS: ... has no subject" rather than a
// quiet pass. R8's CANNOT VERIFY clause has the same property.
const APP_TREE_ROOT = process.env.FLAG_POLARITY_APP_ROOT
  ? resolve(process.env.FLAG_POLARITY_APP_ROOT)
  : resolve(PKG_ROOT, '..', '..', 'travel-buddy-standalone');

const APP_TREE_READS = [
  {
    flag: 'MEDIA_HIDDEN_GEMS_CREATE_ENABLED',
    file: 'src/components/media/MediaQuickCreateSheet.tsx',
    line: 128,
    reason:
      "isEnabled('MEDIA_HIDDEN_GEMS_CREATE_ENABLED') from the app's FeatureFlagsContext gates whether the " +
      'Add-a-Gem entry appears in the Media tab quick-create sheet. Entered this list on 2026-08-12 when ' +
      '2084_codify_live_read_flags.sql codified the flag: it was live-but-unseeded before, so R6 never asked ' +
      'about it, and seeding it is what makes the question arise. This flag is the precedent the whole ' +
      'reconciliation rests on — it lived ONLY in production, so a restored environment got no row, read false ' +
      'through the fail-closed helper, and the entry point was permanently invisible, which was mistaken for a ' +
      'deliberate design choice rather than a missing row.',
  },
  // city_launch_mode had an entry here from 2026-08-12 until 2026-08-13: an
  // app-tree read whose banner was its ONLY reader, recorded as
  // KEEP-with-a-defect pending an owner decision. The owner ruled (ruling #4):
  // a banner-only kill switch with no server-side enforcement is misleading
  // operational machinery. 2087_retire_city_launch_mode.sql retired the row,
  // the seed left 0117, and the app-tree reader was removed in the same
  // commit — so there is no read left for this list to declare.
];

// ─────────────────────────────────────────────────────────────────────────────
// SCAN
// ─────────────────────────────────────────────────────────────────────────────

const problems = [];
const fail = (msg) => problems.push(msg);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|mts|mjs)$/.test(p) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const allFiles = walk(SRC);
const testFiles = allFiles.filter((f) => isTestPath(relative(SRC, f)));
const scanFiles = allFiles.filter((f) => !isTestPath(relative(SRC, f)));

// VACUITY: the scan must actually have a subject.
if (allFiles.length === 0) fail(`VACUOUS: no source files found under ${SRC}. The scan has no subject.`);
if (scanFiles.length === 0) fail('VACUOUS: every discovered file was excluded as a test. The scan has no subject.');
if (testFiles.length === 0) fail('VACUOUS: the test-file exclusion matched nothing. Either the test corpus moved or isTestPath is broken — either way the exclusion is no longer the declared one.');

const STRING_ARG = /^(['"`])([^'"`]*)\1$/;
const CONST_DECL = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(['"`])([^'"`\n]+)\2/g;

/**
 * Blank out comments, preserving offsets and newlines so every reported line
 * number still points at the real line.
 *
 * This is not cosmetic. Without it, a DOC COMMENT that mentions `isFlagEnabled()`
 * — lib/rentBuddyKycGate.ts has one explaining why it uses that helper — is
 * scanned as a call site with an unresolvable argument, and the check reports a
 * problem in prose. A check that cannot tell code from commentary about code
 * will be ignored, and an ignored check enforces nothing.
 */
/**
 * Replace the CONTENTS of string literals with spaces, keeping the quotes and
 * the file's length and line structure. Used only where the question is "is this
 * a definition", which a string can never be.
 */
function maskStringContents(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      out += quote;
      i++;
      while (i < src.length) {
        if (src[i] === '\\') { out += '  '; i += 2; continue; }
        if (src[i] === quote) break;
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < src.length) { out += quote; i++; }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  let state = 'code'; // code | line | block | sq | dq | tpl
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && c2 === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      out += c; i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += c === '\n' ? '\n' : ' '; i++; continue;
    }
    // inside a string literal — copy verbatim, honouring escapes
    if (c === '\\') { out += src.slice(i, i + 2); i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
    out += c; i++; continue;
  }
  return out;
}

/**
 * Slice from a `.from("feature_flags")` match to the end of its statement, so a
 * chained `.in("flag", [ ...eight names over ten lines... ])` is read whole.
 *
 * A fixed line window silently truncated those arrays, which did not fail —
 * it made eight ranking flags VANISH from the inventory and then reported their
 * CLASSIFIED entries as stale. Under-reading looks exactly like cleanliness,
 * which is the failure mode this whole file is built against.
 */
function statementFrom(src, start) {
  let depth = 0;
  for (let i = start; i < src.length && i < start + 2000; i++) {
    const c = src[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if ((c === ';' || c === ',') && depth <= 0) return src.slice(start, i);
  }
  return src.slice(start, start + 2000);
}

/** Every observed use of a flag name: {flag, reader, file, line}. */
const uses = [];
/** Every direct read: {file, line, flag|null, shape}. */
const reads = [];
/** Shadow helper definitions actually found: Set of `file::fn`. */
const shadowsFound = new Set();
/** Unresolvable arguments actually found: [{file, expr, line}]. */
const unresolvedFound = [];

for (const abs of scanFiles) {
  const rel = relative(SRC, abs).split('\\').join('/');
  let raw;
  try {
    raw = readFileSync(abs, 'utf8');
  } catch (e) {
    fail(`UNPARSEABLE: could not read ${rel}: ${e.message}`);
    continue;
  }
  const src = stripComments(raw);
  const lineAt = (idx) => src.slice(0, idx).split('\n').length;

  // Local single-file const resolution. Deliberately NOT interprocedural and
  // NOT cross-module — anything it cannot resolve becomes an UNRESOLVABLE that
  // must be declared, rather than a guess.
  const consts = new Map();
  for (const m of src.matchAll(CONST_DECL)) consts.set(m[1], m[3]);

  // Shadow helper definitions.
  //
  // STRING CONTENTS MASKED FIRST. A function DEFINITION cannot occur inside a
  // string literal, and matching the raw text reports one that does:
  // src/scripts/lib/layoverCutoverEvaluate.ts searches a source file for the
  // needle "export async function isFlagEnabled" in order to CHECK that reader's
  // polarity, and this rule read its own needle as a competing definition. A
  // guard that fails on a file auditing the very thing the guard cares about is
  // the kind that gets an exemption bolted on instead of a fix.
  //
  // Narrowed only to strings, and only for the DEFINITION question. A flag NAME
  // in a string is still a use — that is how nearly every read in this tree is
  // written — so `maskStringContents` is not applied anywhere else.
  const defSrc = maskStringContents(src);
  for (const fn of [STOP_READER, ...CAP_READERS]) {
    const defRe = new RegExp(`(?:async\\s+function|function|const)\\s+${fn}\\b`, 'g');
    if (SHARED_HELPER_FILES.has(rel)) continue;
    if (defRe.test(defSrc)) shadowsFound.add(`${rel}::${fn}`);
  }
  const shadowedHere = new Set(
    [...shadowsFound].filter((k) => k.startsWith(`${rel}::`)).map((k) => k.split('::')[1]),
  );

  // Helper call sites.
  if (rel !== SHARED_HELPER_FILE) {
    for (const fn of [STOP_READER, ...CAP_READERS]) {
      const callRe = new RegExp(`\\b${fn}\\s*\\(`, 'g');
      let m;
      while ((m = callRe.exec(src)) !== null) {
        const open = m.index + m[0].length;
        // Skip the definition itself.
        const before = src.slice(Math.max(0, m.index - 30), m.index);
        if (/(?:async\s+function|function|const)\s+$/.test(before)) continue;
        let depth = 1;
        let i = open;
        while (i < src.length && depth > 0) {
          const c = src[i];
          if (c === '(') depth++;
          else if (c === ')') depth--;
          i++;
        }
        if (depth !== 0) {
          fail(`UNPARSEABLE: unbalanced parentheses in a ${fn}(...) call at ${rel}:${lineAt(m.index)}.`);
          continue;
        }
        const argSrc = src.slice(open, i - 1);
        // Split on top-level commas only.
        const args = [];
        let d = 0, cur = '';
        for (const ch of argSrc) {
          if ('([{'.includes(ch)) d++;
          else if (')]}'.includes(ch)) d--;
          if (ch === ',' && d === 0) { args.push(cur); cur = ''; } else cur += ch;
        }
        args.push(cur);
        const raw = (args[1] ?? '').trim();
        const line = lineAt(m.index);
        const reader = shadowedHere.has(fn) ? `${fn}@shadow` : fn;

        const lit = raw.match(STRING_ARG);
        if (lit && lit[2]) {
          uses.push({ flag: lit[2], reader, file: rel, line });
        } else if (consts.has(raw)) {
          uses.push({ flag: consts.get(raw), reader, file: rel, line });
        } else if (raw === '') {
          // Single-argument shadow (e.g. passportStamps' isFlagEnabled(flag)).
          const only = (args[0] ?? '').trim();
          const oLit = only.match(STRING_ARG);
          if (oLit && oLit[2]) uses.push({ flag: oLit[2], reader, file: rel, line });
          else if (consts.has(only)) uses.push({ flag: consts.get(only), reader, file: rel, line });
          else unresolvedFound.push({ file: rel, expr: only || '(empty)', line, reader });
        } else {
          unresolvedFound.push({ file: rel, expr: raw, line, reader });
        }
      }
    }
  }

  // Direct reads of the table.
  if (rel !== SHARED_HELPER_FILE) {
    for (const m of src.matchAll(/\.from\(\s*["'`]feature_flags["'`]\s*\)/g)) {
      const line = lineAt(m.index);
      const stmt = statementFrom(src, m.index);
      const eqLit = stmt.match(/\.eq\(\s*["'`]flag["'`]\s*,\s*(['"`])([^'"`]+)\1\s*\)/);
      const eqVar = stmt.match(/\.eq\(\s*["'`]flag["'`]\s*,\s*([A-Za-z_$][\w$.]*)\s*\)/);
      const inLit = stmt.match(/\.in\(\s*["'`]flag["'`]\s*,\s*\[([\s\S]*?)\]/);
      const wild = /\.(like|ilike)\(\s*["'`]flag["'`]/.test(stmt);

      if (eqLit) {
        reads.push({ file: rel, line, flag: eqLit[2], shape: 'gate' });
        uses.push({ flag: eqLit[2], reader: 'direct', file: rel, line });
      } else if (eqVar && consts.has(eqVar[1])) {
        reads.push({ file: rel, line, flag: consts.get(eqVar[1]), shape: 'gate' });
        uses.push({ flag: consts.get(eqVar[1]), reader: 'direct', file: rel, line });
      } else if (wild) {
        reads.push({ file: rel, line, flag: null, shape: 'bulk' });
      } else if (inLit) {
        reads.push({ file: rel, line, flag: null, shape: 'bulk' });
        for (const nm of inLit[1].matchAll(/(['"`])([A-Za-z_][\w]*)\1/g)) {
          uses.push({ flag: nm[2], reader: 'direct', file: rel, line });
        }
      } else if (eqVar) {
        // `.eq("flag", someVariable)` — the flag name arrives at runtime. This
        // is the body of a per-file helper (shadow or otherwise), or an admin
        // write keyed by a loop variable. Distinct from `management` because a
        // name IS being selected, we just cannot see which.
        reads.push({ file: rel, line, flag: null, shape: 'var' });
      } else {
        reads.push({ file: rel, line, flag: null, shape: 'management' });
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECOND POPULATION SCAN — flags seeded by a migration.
// ─────────────────────────────────────────────────────────────────────────────

const MIGRATIONS_DIR = join(PKG_ROOT, 'src', 'migrations');

/**
 * Strip SQL comments so migration PROSE is never parsed as migration CODE.
 *
 * Quote-aware: a `--` or `/*` inside a single-quoted literal (a flag
 * description, say) is left alone. Dollar-quoting is NOT tracked, which is safe
 * here for the one reason that matters — a `DO $$ ... $$` body is still scanned
 * for INSERT statements, and 0062 puts a real seeding INSERT inside one.
 *
 * Line numbers are preserved: comment bodies are replaced with spaces rather
 * than deleted, so the `file:line` this scan reports still points at the real
 * line in the unstripped file.
 */
function stripSqlComments(sql) {
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < sql.length) {
    const c = sql[i], d = sql[i + 1];
    if (inStr) {
      out += c;
      if (c === "'") inStr = (d === "'") ? (out += sql[++i], true) : false;
      i++;
      continue;
    }
    if (c === "'") { inStr = true; out += c; i++; continue; }
    if (c === '-' && d === '-') {
      while (i < sql.length && sql[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && d === '*') {
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
        out += (sql[i] === '\n') ? '\n' : ' ';
        i++;
      }
      out += '  '; i += 2;
      continue;
    }
    out += c; i++;
  }
  return out;
}

/** flag name -> "file:line" of its first seeding row. */
const seeded = new Map();
// R6 also has two SQL-owned gates. Check their current named function bodies
// during the migration walk. A seed, comment or superseded definition is insufficient.
const sqlGateOwners = new Map([
  ['rab_apply_quote_guard', 'rent_buddy_exact_appointments_required'],
  ['roam_watch_selection', 'roam_watch_exploration_enabled'],
]);
const sqlGateReads = new Set();

const sqlReaders = sqlFlagReaderEvidence(sql => splitSqlStatements(stripRoutineComments(sql)));
let migrationFileCount = 0;
let seedStatementCount = 0;

if (!existsSync(MIGRATIONS_DIR)) {
  fail(`VACUOUS: no migrations directory at ${MIGRATIONS_DIR}. The seeded-flag population has no subject.`);
} else {
  const migFiles = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  migrationFileCount = migFiles.length;
  for (const f of migFiles) {
    let text;
    try {
      text = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    } catch (e) {
      fail(`UNPARSEABLE: could not read migration ${f}: ${e.message}`);
      continue;
    }
    // Comments are not SQL. A migration that EXPLAINS a seeding statement in its
    // header — which the retirement migrations deliberately do at length — would
    // otherwise have its prose counted as seeding statements, inflating the
    // reported totals and inviting the scanner to extract flag names out of
    // English. Stripped before matching, quote-aware so a `--` inside a
    // description literal is not mistaken for a comment.
    sqlReaders.visit(`migrations/${f}`, text);
    text = stripSqlComments(text);
    const functions = /\b(create(?:\s+or\s+replace)?|drop)\s+function\s+(?:if\s+exists\s+)?public\.(rab_apply_quote_guard|roam_watch_selection)\s*\(/gi;
    for (const match of text.matchAll(functions)) {
      const flag = sqlGateOwners.get(match[2].toLowerCase());
      sqlGateReads.delete(flag);
      if (match[1].toLowerCase() === 'drop') continue;
      const definition = text.slice(match.index).match(/^[\s\S]*?\bas\s+(\$[a-z0-9_]*\$)([\s\S]*?)\1/i);
      const read = new RegExp(`\\bfrom\\s+public\\.feature_flags\\s+where\\s+flag\\s*=\\s*'${flag}'\\s+and\\s+(?:feature_flags\\.)?enabled\\b`,'i');
      if (definition && read.test(definition[2])) sqlGateReads.add(flag);
    }

    // The schema qualifier is OPTIONAL. This matcher used to be
    // /INSERT\s+INTO\s+feature_flags\b/gi, which silently skipped every
    // schema-qualified insert — 0062_notifications_schema.sql and
    // 0051_compass_foundation.sql, 14 seeded flags, 10 of them read by nothing.
    // A scan that misses a seed does not report a gap; it reports that the
    // population is clean, which is the failure this file's own preamble names
    // as "the most comfortable possible lie". Guarded by
    // src/test/flagPolaritySeedScan.test.ts, which counts the statements
    // independently with a deliberately broader matcher and fails if this one
    // finds fewer.
    for (const m of text.matchAll(/INSERT\s+INTO\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?feature_flags\b/gi)) {
      seedStatementCount++;
      // The statement runs to its terminating semicolon. Row literals look like
      // ('flag_name', true|false, 'description').
      //
      // The terminator must be found OUTSIDE a quoted string. This was a plain
      // indexOf(';') until 2026-08-12, which is the same class of bug as the
      // missing schema qualifier above and had the same consequence: a
      // description containing a semicolon truncated the statement mid-VALUES
      // and every row after it vanished from the seeded population. 0090
      // (rent_buddy rollout) and 2068 (live places) each seed a flag whose
      // description contains one, which is why 23 seeded flags — including eight
      // that no code reads — were invisible to rule R6. Once again the scan did
      // not report a gap; it reported that the population was clean, and R6
      // cannot ask about a seed it cannot see.
      //
      // SQL escapes a quote by doubling it ('' inside a literal). Toggling on
      // every quote handles that correctly: the pair toggles off then on and
      // lands back inside the string.
      const rest = text.slice(m.index);
      let semi = -1;
      let inQuote = false;
      for (let i = 0; i < rest.length; i++) {
        const ch = rest[i];
        if (ch === "'") inQuote = !inQuote;
        else if (ch === ';' && !inQuote) { semi = i; break; }
      }
      const stmt = semi > 0 ? rest.slice(0, semi) : rest;
      for (const row of stmt.matchAll(/\(\s*'([A-Za-z0-9_]+)'\s*,/g)) {
        const flag = row[1];
        if (seeded.has(flag)) continue;
        const line = text.slice(0, m.index + row.index).split('\n').length;
        seeded.set(flag, `src/migrations/${f}:${line}`);
      }
    }
  }
}

// VACUITY: this population must also have a subject. An empty migrations tree,
// no INSERT statements, or no seeded names each mean the scan broke — and a
// broken scan here reports "every seeded flag has a reader", which is the most
// comfortable possible lie.
if (migrationFileCount === 0) {
  fail('VACUOUS: zero .sql files under src/migrations. The seeded-flag population has no subject, and an empty population would report clean.');
}
if (seedStatementCount === 0) {
  fail('VACUOUS: no `INSERT INTO feature_flags` statement found in any migration. Either the seeding moved or the matcher broke; both mean this rule is enforcing nothing.');
}
if (seeded.size === 0) {
  fail('VACUOUS: no seeded flag names extracted. See above — the row matcher is the likely cause.');
}
if (INERT_SEEDED_FLAGS.length === 0) {
  fail('VACUOUS: INERT_SEEDED_FLAGS is empty. It is not empty in reality (see §6.10 of the fact layer); an empty list means the declaration was dropped.');
}

// ─────────────────────────────────────────────────────────────────────────────
// THIRD POPULATION SCAN — flags READ IN THE APP TREE.
//
// The first population (uses/reads) walks the API's src/ only. That is the
// right scope for the polarity rules — the app cannot read a kill switch
// fail-open, it has no DB access at all — but it is the WRONG scope for R9,
// and the omission had a live cost: MEDIA_WORLD_SHELL_ENABLED gates the entire
// Media v2 client surface, is read only in app/(tabs)/media.tsx and
// app/media-viewer/[id].tsx, and was seeded by nothing. It was invisible from
// both ends. R6 never asked (it only asks about seeded flags), and there was no
// R9 to ask the other way.
//
// APP_TREE_READS above is a hand-written DECLARATION list; this is a SCAN. They
// are not redundant: the declaration list exempts specific flags from R6 and R8
// verifies each claim, while this scan builds the population R9 checks. A flag
// can be in the scan and not the list (it is also read under src/), or in the
// list and the scan (MEDIA_WORLD_SHELL_ENABLED, both).
//
// The app's reader is FeatureFlagsContext.isEnabled — `flags[key] === true`
// over GET /api/feature-flags — so every app read is fail-closed and an absent
// row is indistinguishable from a deliberate off. That is precisely why an
// unseeded app read must fail the build rather than be argued about.
// ─────────────────────────────────────────────────────────────────────────────

/** flag name -> Set of "file:line" app-tree read sites. */
const appReads = new Map();
const appUnresolved = [];
let appFileCount = 0;

const APP_READERS = /\b(isEnabled|isLivePlacesEnabled|isFlagEnabled)\s*\(\s*([^),]+?)\s*\)/g;
// `flagKey: 'X'` / `featureFlag: 'X'` — the shape route tables and mode tables
// use to carry a flag name as data rather than pass it at a call site.
const APP_FLAG_PROP = /\b(featureFlag|flagKey|flagName|requiresFlag)\s*:\s*(['"`])([A-Za-z0-9_]+)\2/g;
// `export const NAME = 'literal'` — resolved ACROSS files, because the three
// Request-a-View components import REQUEST_A_VIEW_FLAG from a fourth.
const APP_CONST = /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(['"`])([A-Za-z0-9_]+)\2/g;
// `export const INTEL_FLAGS = { quickSignal: 'intel_capture_quick_signal', ... }`
// — a flag-name MAP, and the shape the Intel surfaces use. Resolved to
// `INTEL_FLAGS.quickSignal` member reads, because declaring three real,
// correctly-seeded flags "unresolvable" would be recording an excuse where an
// answer was available: the literals are right there in the object.
const APP_CONST_OBJ = /(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*\{([^{}]*)\}/g;
const APP_OBJ_ENTRY = /([A-Za-z_$][\w$]*)\s*:\s*(['"`])([A-Za-z0-9_]+)\2/g;

function walkApp(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    if (e === 'node_modules' || e === '.git' || e === '.expo' || e === 'ios' || e === 'android') continue;
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walkApp(p, out);
    else if (/\.(ts|tsx)$/.test(e)) out.push(p);
  }
  return out;
}

if (existsSync(APP_TREE_ROOT)) {
  const appFiles = walkApp(APP_TREE_ROOT).filter((f) => {
    const rel = relative(APP_TREE_ROOT, f);
    // isTestPath's own suffix clause is `.test.ts` — the app tree is TSX, so
    // `.test.tsx` / `.spec.tsx` are spelled out here rather than assumed.
    return !isTestPath(rel) && !/\.(test|spec)\.tsx?$/.test(rel) && !rel.includes('__mocks__/');
  });
  appFileCount = appFiles.length;

  // Pass 1 — every `const NAME = 'literal'` in the tree, so a flag name that
  // travels across a module boundary is still a resolvable name.
  const appConsts = new Map();
  const appSources = new Map();
  for (const f of appFiles) {
    let src;
    try { src = readFileSync(f, 'utf8'); } catch { continue; }
    src = stripComments(src);
    appSources.set(f, src);
    for (const m of src.matchAll(APP_CONST)) {
      if (!appConsts.has(m[1])) appConsts.set(m[1], m[3]);
    }
    for (const m of src.matchAll(APP_CONST_OBJ)) {
      for (const p of m[2].matchAll(APP_OBJ_ENTRY)) {
        const key = `${m[1]}.${p[1]}`;
        if (!appConsts.has(key)) appConsts.set(key, p[3]);
      }
    }
  }

  // Pass 2 — call sites and flag-carrying properties.
  const noteApp = (flag, f, idx, src) => {
    const line = src.slice(0, idx).split('\n').length;
    if (!appReads.has(flag)) appReads.set(flag, new Set());
    appReads.get(flag).add(`${relative(APP_TREE_ROOT, f)}:${line}`);
  };
  for (const [f, src] of appSources) {
    for (const m of src.matchAll(APP_READERS)) {
      const raw = m[2].trim();
      const lit = raw.match(STRING_ARG);
      if (lit) { noteApp(lit[2], f, m.index, src); continue; }
      if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)?$/.test(raw) && appConsts.has(raw)) { noteApp(appConsts.get(raw), f, m.index, src); continue; }
      appUnresolved.push({
        file: relative(APP_TREE_ROOT, f),
        line: src.slice(0, m.index).split('\n').length,
        expr: raw,
        reader: m[1],
      });
    }
    for (const m of src.matchAll(APP_FLAG_PROP)) noteApp(m[3], f, m.index, src);
  }
}

// VACUITY: the app population must have a subject too. An app tree that walks
// to zero files, or yields zero flag names, would make R9's app half report
// clean while checking nothing — the same "most comfortable possible lie" the
// seeded scan guards against.
if (!existsSync(APP_TREE_ROOT)) {
  fail(
    `VACUOUS: no app tree at ${APP_TREE_ROOT}. R9's app-tree half has no subject, and the flag that ` +
    `motivated R9 (MEDIA_WORLD_SHELL_ENABLED) is read ONLY there. Check out the app tree; do not skip.`,
  );
} else {
  if (appFileCount === 0) fail('VACUOUS: the app-tree walk found zero .ts/.tsx files. The scan is broken, and a broken scan here reports that every app read is seeded.');
  if (appReads.size === 0) fail('VACUOUS: zero flag names extracted from the app tree. The app reads flags (FeatureFlagsContext is imported in dozens of screens); finding none means the reader/property matchers broke.');
}

// ─────────────────────────────────────────────────────────────────────────────
// CLASSIFY
// ─────────────────────────────────────────────────────────────────────────────

const byConvention = (flag) => {
  if (/^disable_[a-z0-9_]+$/.test(flag) || /^[a-z0-9_]+_disabled$/.test(flag)) return 'STOP';
  if (/^[a-z0-9_]+_enabled$/.test(flag)) return 'CAPABILITY';
  return null;
};

const classifiedByName = new Map();
for (const e of CLASSIFIED) {
  if (classifiedByName.has(e.flag)) fail(`DUPLICATE: ${e.flag} appears twice in CLASSIFIED.`);
  classifiedByName.set(e.flag, e);
}

const sqlEvidence = sqlReaders.inspect();
for (const issue of sqlEvidence.errors) fail(issue);
uses.push(...sqlEvidence.uses);
const inventory = new Map(); // flag -> {kind, source}
for (const u of uses) {
  if (inventory.has(u.flag)) continue;
  const explicit = classifiedByName.get(u.flag);
  const conv = byConvention(u.flag);
  if (explicit) inventory.set(u.flag, { kind: explicit.kind, source: 'CLASSIFIED' });
  else if (conv) inventory.set(u.flag, { kind: conv, source: 'convention' });
  else inventory.set(u.flag, { kind: null, source: 'UNCLASSIFIED' });
}

// VACUITY: the inventory and the STOP class must both be non-empty.
if (inventory.size === 0) {
  fail('VACUOUS: the flag inventory is empty. Either no flag is read anywhere in src/ (implausible) or the scan is broken.');
}
const stopCount = [...inventory.values()].filter((v) => v.kind === 'STOP').length;
if (stopCount === 0) {
  fail('VACUOUS: zero STOP flags found. The emergency-stop class vanishing from the codebase is not a clean run — it means the scan stopped seeing them, and this check would then pass while enforcing nothing.');
}
if (CLASSIFIED.length === 0) fail('VACUOUS: CLASSIFIED is empty.');
if (DIRECT_READS.length === 0) fail('VACUOUS: DIRECT_READS is empty.');

// ─────────────────────────────────────────────────────────────────────────────
// RULES
// ─────────────────────────────────────────────────────────────────────────────

// R1 — every flag name is classified.
for (const [flag, info] of inventory) {
  if (info.kind === null) {
    const where = uses.filter((u) => u.flag === flag).slice(0, 3).map((u) => `${u.file}:${u.line}`).join(', ');
    fail(
      `UNCLASSIFIED FLAG: "${flag}" matches neither naming convention and has no CLASSIFIED entry.\n` +
      `    seen at: ${where}\n` +
      `    Decide whether it is a STOP (true means "stop doing X" — an unreadable flag must ENGAGE it),\n` +
      `    a CAPABILITY (true means "X is available" — an unreadable flag leaves it OFF), or CONFIG,\n` +
      `    then add it to CLASSIFIED in ${relative(PKG_ROOT, fileURLToPath(import.meta.url))} with a reason.`,
    );
  }
}

// R2 — a STOP may only be read through the shared isKillSwitchEngaged.
for (const u of uses) {
  const info = inventory.get(u.flag);
  if (!info || info.kind !== 'STOP') continue;
  if (u.reader === STOP_READER) continue;
  fail(
    `STOP READ THROUGH THE WRONG READER: "${u.flag}" is classified STOP but is read via ` +
    `${u.reader === 'direct' ? 'a direct feature_flags query' : u.reader} at ${u.file}:${u.line}.\n` +
    `    A stop read through isFlagEnabled returns false when the DB is unhealthy, which means "do not stop" —\n` +
    `    the switch disengages at the moment it is most needed. Use ${STOP_READER}.`,
  );
}

// R3 — a CAPABILITY/CONFIG read directly needs a DIRECT_READS entry.
const directKeys = new Set();
for (const e of DIRECT_READS) directKeys.add(e.flag ? `${e.file}::${e.flag}` : `${e.file}::<${e.shape}>`);
// A declared shadow helper's own `.eq("flag", <param>)` IS its body — the
// SHADOW_READERS entry already records what that read does on failure, so
// requiring a second entry for it would only duplicate the same judgment.
const shadowFiles = new Set(SHADOW_READERS.map((s) => s.file));
for (const r of reads) {
  const key = r.flag ? `${r.file}::${r.flag}` : `${r.file}::<${r.shape}>`;
  if (directKeys.has(key)) continue;
  if (r.shape === 'var' && shadowFiles.has(r.file)) continue;
  fail(
    `UNDECLARED DIRECT READ: ${r.file}:${r.line} reads feature_flags ` +
    `${r.flag ? `for "${r.flag}"` : `(${r.shape} — no resolvable flag name)`} without a DIRECT_READS entry.\n` +
    `    The check cannot verify what this does when the read fails (see the header). Add an entry recording\n` +
    `    what a human verified: "read directly, error branch verified <direction> by hand at <commit>".`,
  );
}

// R4 — shadow helpers must be declared.
const shadowKeys = new Set(SHADOW_READERS.map((s) => `${s.file}::${s.fn}`));
for (const found of shadowsFound) {
  if (shadowKeys.has(found)) continue;
  const [file, fn] = found.split('::');
  fail(
    `UNDECLARED SHADOW READER: ${file} defines its own ${fn}(). A function with a shared helper's name but ` +
    `its own polarity is exactly what makes a call-site-pattern check useless.\n` +
    `    Add a SHADOW_READERS entry recording its verified behaviour on a failed read.`,
  );
}

// R5 — unresolvable flag arguments fail unless declared.
const unresolvableKeys = new Set(UNRESOLVABLE.map((u) => u.file));
for (const u of unresolvedFound) {
  if (unresolvableKeys.has(u.file)) continue;
  fail(
    `UNRESOLVABLE FLAG ARGUMENT: ${u.file}:${u.line} passes \`${u.expr}\` to ${u.reader}. The check cannot ` +
    `tell which flag is read, so it cannot tell whether that flag is a stop.\n` +
    `    Make it a literal, or add an UNRESOLVABLE entry saying which names it can produce and who verified that.`,
  );
}

const hasReason = (e) => typeof e.reason === 'string' && e.reason.trim().length > 0;

// R6 — every seeded flag is either read, or declared inert with a reason.
const inertByFlag = new Map();
for (const e of INERT_SEEDED_FLAGS) {
  if (inertByFlag.has(e.flag)) fail(`DUPLICATE: ${e.flag} appears twice in INERT_SEEDED_FLAGS.`);
  inertByFlag.set(e.flag, e);
}
// Names declared as reachable through an argument the scanner cannot resolve.
// Without this, a flag read through a computed or imported name reports as
// "seeded but never read" — which is how this rule found the three real gaps
// recorded in the UNRESOLVABLE entries, and would otherwise be noise forever.
const coveredByDeclaration = new Set();
for (const e of [...UNRESOLVABLE, ...DIRECT_READS]) {
  for (const f of e.covers ?? []) coveredByDeclaration.add(f);
}
// Read in the mobile app tree, which this check does not walk. Verified against
// the app source by rule R8 below rather than taken on trust.
const appTreeRead = new Set(APP_TREE_READS.map((e) => e.flag));

for (const [flag, where] of seeded) {
  if (sqlGateReads.has(flag)) continue;
  if (inventory.has(flag)) continue;          // read somewhere — first population covers it
  if (coveredByDeclaration.has(flag)) continue; // read through a declared unresolvable name
  if (appTreeRead.has(flag)) continue;        // read in the app tree — declared and verified by R8
  // Read in the app tree, SEEN BY SCAN rather than taken on a declaration.
  // Added 2026-09-05 with the app-tree population. Before it, "read by nothing
  // under src/" was silently equated with "read by nothing", and six flags
  // carried INERT_SEEDED_FLAGS entries saying "read by nothing... wire the
  // reader when the corresponding surface ships" while their surfaces were
  // already shipped and reading them: MEDIA_TAB_ENABLED (the Media tab route
  // itself), MEDIA_UPLOAD_ENABLED / _PHOTO_ / _VIDEO_ (AddGemForm),
  // MEDIA_VIEW_MODE_FULLSCREEN_ENABLED (the Watch mode), and
  // ai_event_auto_suggest_enabled (the event composer). An operator reading
  // those entries would conclude six live gates were dead. The declaration list
  // could not have caught it — nobody writes a declaration for a flag they
  // believe nothing reads. Only a scan closes this.
  if (appReads.has(flag)) continue;
  if (inertByFlag.has(flag)) continue;        // declared inert, with a reason
  fail(
    `SEEDED BUT NEVER READ: "${flag}" is seeded at ${where} and is read by nothing under src/.\n` +
    `    An operator can see it in the admin list and toggle it; toggling it changes no code path.\n` +
    `    If it is a STOP, this is the failure mode of c89f09a77 with no outage required: the switch is\n` +
    `    flipped and the thing it names keeps happening.\n` +
    `    Add an INERT_SEEDED_FLAGS entry stating which remedy is intended — write-reader, remove-from-seed,\n` +
    `    or owner-decision — with a reason. "unused" is not a reason.`,
  );
}

// R7 — an inert declaration must still be true: still seeded, and still unread.
for (const e of INERT_SEEDED_FLAGS) {
  if (!hasReason(e)) {
    fail(`NO REASON: INERT_SEEDED_FLAGS entry for "${e.flag}" has no reason. The entry exists to record a decision; without one it records nothing.`);
  }
  if (!DISPOSITIONS.has(e.disposition)) {
    fail(
      `BAD DISPOSITION: INERT_SEEDED_FLAGS entry for "${e.flag}" has disposition "${e.disposition}". ` +
      `Must be one of: ${[...DISPOSITIONS].join(', ')}. The field exists so "we will decide later" is written down as a decision rather than implied by silence.`,
    );
  }
  if (!seeded.has(e.flag)) {
    fail(`STALE INERT ENTRY: "${e.flag}" is declared inert but is no longer seeded by any migration. Remove the entry.`);
  }
  if (coveredByDeclaration.has(e.flag)) {
    fail(
      `CONTRADICTORY DECLARATION: "${e.flag}" is declared INERT and also listed in a \`covers\` array as ` +
      `reachable through an unresolvable argument. It cannot be both. Delete whichever is false.`,
    );
  }
  if (inventory.has(e.flag)) {
    fail(
      `RESOLVED INERT ENTRY: "${e.flag}" is declared inert, but it now HAS a reader (it is in the read inventory). ` +
      `Someone did the work — delete the entry so the list keeps meaning "still inert".`,
    );
  }
  if (appReads.has(e.flag)) {
    fail(
      `FALSE INERT DECLARATION: "${e.flag}" is declared inert — "read by nothing" — but the app tree reads it at ` +
      `${[...appReads.get(e.flag)].slice(0, 3).join(', ')}.\n` +
      `    This is the inverse of a phantom and it is not harmless: the entry tells the next reader that a LIVE ` +
      `gate is dead machinery, and its stock remedy ("wire the reader when the corresponding surface ships") is ` +
      `advice to build something that already exists. Delete the entry — the flag is read.`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ENTRIES MUST STILL BE TRUE  (staleness — an exemption that has outlived its
// subject is a lie the next reader will believe)
// ─────────────────────────────────────────────────────────────────────────────

for (const e of CLASSIFIED) {
  if (!hasReason(e)) fail(`NO REASON: CLASSIFIED entry for "${e.flag}" has no reason. An unexplained classification is not a judgment, it is a guess.`);
  if (!['STOP', 'CAPABILITY', 'CONFIG'].includes(e.kind)) fail(`BAD KIND: CLASSIFIED entry for "${e.flag}" has kind "${e.kind}".`);
  if (!inventory.has(e.flag)) fail(`STALE CLASSIFIED ENTRY: "${e.flag}" is classified here but no longer read anywhere under src/. Remove it.`);
}
for (const e of SHADOW_READERS) {
  if (!hasReason(e)) fail(`NO REASON: SHADOW_READERS entry for ${e.file} has no reason.`);
  if (!shadowsFound.has(`${e.file}::${e.fn}`)) fail(`STALE SHADOW ENTRY: ${e.file} no longer defines ${e.fn}(). Remove the entry.`);
}
for (const e of UNRESOLVABLE) {
  if (!hasReason(e)) fail(`NO REASON: UNRESOLVABLE entry for ${e.file} has no reason.`);
  if (!unresolvedFound.some((u) => u.file === e.file)) fail(`STALE UNRESOLVABLE ENTRY: ${e.file} no longer passes a non-literal flag argument. Remove the entry.`);
}
const seenReadKeys = new Set(reads.map((r) => (r.flag ? `${r.file}::${r.flag}` : `${r.file}::<${r.shape}>`)));
for (const e of DIRECT_READS) {
  if (!hasReason(e)) fail(`NO REASON: DIRECT_READS entry for ${e.file} has no reason. The reason IS the guarantee here — without it the entry asserts nothing.`);
  if (!e.flag && !e.shape) fail(`MALFORMED: DIRECT_READS entry for ${e.file} names neither a flag nor a shape.`);
  const key = e.flag ? `${e.file}::${e.flag}` : `${e.file}::<${e.shape}>`;
  if (!seenReadKeys.has(key)) fail(`STALE DIRECT_READS ENTRY: ${key} no longer exists under src/. Remove the entry.`);
  if (!existsSync(join(SRC, e.file))) fail(`STALE DIRECT_READS ENTRY: ${e.file} does not exist.`);
}

// R8 — an APP_TREE_READS entry must be seeded, must not also be declared inert
// or read under src/, and the app file it names must actually contain the flag.
// That last clause is the whole point: without it this list would be a way to
// silence R6 by assertion, which is precisely what INERT_SEEDED_FLAGS is careful
// not to be.
if (APP_TREE_READS.length > 0 && !existsSync(APP_TREE_ROOT)) {
  fail(
    `CANNOT VERIFY APP_TREE_READS: no app tree at ${APP_TREE_ROOT}, but ${APP_TREE_READS.length} entr(ies) claim ` +
    `a reader lives there. Those flags are exempted from R6 on the strength of that claim, so an unverifiable ` +
    `claim must FAIL rather than pass quietly. If this is a partial checkout, check out the app tree too — do ` +
    `not delete the entries to make this pass.`,
  );
}
for (const e of APP_TREE_READS) {
  if (!hasReason(e)) {
    fail(`NO REASON: APP_TREE_READS entry for "${e.flag}" has no reason. The entry exempts a flag from R6; without a reason it exempts it for nothing.`);
    continue;
  }
  if (!seeded.has(e.flag)) {
    fail(
      `STALE APP_TREE_READS ENTRY: "${e.flag}" is declared as read in the app tree but is not seeded by any ` +
      `migration, so R6 never asks about it and this entry exempts nothing. Remove it.`,
    );
  }
  if (inertByFlag.has(e.flag)) {
    fail(`CONTRADICTORY DECLARATION: "${e.flag}" is declared INERT and also declared as read in the app tree. It cannot be both. Delete whichever is false.`);
  }
  if (inventory.has(e.flag)) {
    fail(
      `RESOLVED APP_TREE_READS ENTRY: "${e.flag}" now has a reader under src/ as well, so this entry is no longer ` +
      `what exempts it from R6. Delete it so the list keeps meaning "app tree ONLY".`,
    );
  }
  if (!existsSync(APP_TREE_ROOT)) continue; // already failed loudly above
  const appFile = join(APP_TREE_ROOT, e.file);
  if (!existsSync(appFile)) {
    fail(`STALE APP_TREE_READS ENTRY: "${e.flag}" names ${e.file}, which does not exist in the app tree.`);
    continue;
  }
  if (!readFileSync(appFile, 'utf8').includes(e.flag)) {
    fail(
      `UNVERIFIED APP_TREE_READS ENTRY: "${e.flag}" is declared as read at ${e.file}:${e.line}, but that file does ` +
      `not contain the flag name. Either the read was removed — in which case the flag is now inert and this entry ` +
      `is a false exemption — or it moved and the entry must be updated.`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// R9 — every flag the code READS is SEEDED by a migration.
//
// The mirror of R6, and the rule this file went 24 days without. R6 asks "does
// this seeded row have a reader"; R9 asks "does this reader have a row". Both
// halves of the MEDIA_SHARING/MEDIA_SHARES defect were already written down in
// this file — one as a CLASSIFIED entry, one as an INERT_SEEDED_FLAGS entry —
// and stayed green, because no rule ever compared the two populations in this
// direction.
//
// BOTH naming conventions, deliberately. The audit that found these ran a
// lowercase-only regex first and reported zero phantoms; every one of the eight
// except place_provenance_stamping_enabled is SCREAMING_CASE. A sweep that only
// matches one convention on a codebase that uses two does not find fewer
// defects, it finds none, and reports that as a clean result. Nothing here
// filters by case: the populations are compared as whole strings.
// ─────────────────────────────────────────────────────────────────────────────
const unseededByFlag = new Map();
for (const e of UNSEEDED_READS) {
  if (unseededByFlag.has(e.flag)) fail(`DUPLICATE: ${e.flag} appears twice in UNSEEDED_READS.`);
  unseededByFlag.set(e.flag, e);
}

const readSites = (flag) => {
  const src = uses.filter((u) => u.flag === flag).map((u) => `src/${u.file}:${u.line} [${u.reader}]`);
  const app = [...(appReads.get(flag) ?? [])].map((s) => `travel-buddy-standalone/${s}`);
  return [...new Set([...src, ...app])].slice(0, 4).join('\n        ');
};

// Every flag name that is read anywhere: the API src/ inventory, plus the app
// tree. APP_TREE_READS is deliberately NOT folded in — it is a declaration, and
// R8 already requires the file it names to contain the flag, so the scan below
// sees the same read independently.
const readEverywhere = new Set([...inventory.keys(), ...appReads.keys()]);

for (const flag of readEverywhere) {
  if (seeded.has(flag)) continue;
  if (unseededByFlag.has(flag)) continue;
  const inApp = appReads.has(flag);
  const inSrc = inventory.has(flag);
  fail(
    `PHANTOM FLAG — READ BUT NEVER SEEDED: "${flag}" is read by code and created by no migration under\n` +
    `    src/migrations. There is no row for it, so the read resolves to nothing:\n` +
    `      • isFlagEnabled / FeatureFlagsContext.isEnabled → false, forever, un-flippable\n` +
    `      • compass/flags.ts isEnabled → \`?? false\`, same\n` +
    `      • a direct \`.in([...])\` select → the name is simply absent from the rows and keeps its default\n` +
    `    The gate LOOKS deliberate and is not. It cannot be turned on without shipping a migration first.\n` +
    `    read at:\n        ${readSites(flag)}\n` +
    `    ${inSrc && inApp ? '(read in BOTH the API src/ tree and the app tree)' : inApp ? '(read ONLY in the app tree)' : '(read in the API src/ tree)'}\n` +
    `    FIX, in order of preference:\n` +
    `      1. It is a MISSPELLING of a seeded flag — correct the literal (see MEDIA_SHARES_ENABLED).\n` +
    `      2. The row is genuinely missing — seed it in a migration, OFF unless there is a stated reason,\n` +
    `         and say in the migration what changes when it starts resolving.\n` +
    `      3. The gate was never real — delete it.\n` +
    `      4. It must stay unseeded — add an UNSEEDED_READS entry with a disposition and a reason. That is\n` +
    `         a judgment about why a row would be WRONG, not a way to make this message go away.`,
  );
}

// R10 — an UNSEEDED_READS entry must still be true: still read, still unseeded.
for (const e of UNSEEDED_READS) {
  if (!hasReason(e)) {
    fail(`NO REASON: UNSEEDED_READS entry for "${e.flag}" has no reason. The entry exempts a phantom flag from R9; without a reason it exempts it for nothing.`);
    continue;
  }
  if (!UNSEEDED_DISPOSITIONS.has(e.disposition)) {
    fail(
      `BAD DISPOSITION: UNSEEDED_READS entry for "${e.flag}" has disposition "${e.disposition}". ` +
      `Must be one of: ${[...UNSEEDED_DISPOSITIONS].join(', ')}.`,
    );
  }
  if (seeded.has(e.flag)) {
    fail(
      `RESOLVED UNSEEDED_READS ENTRY: "${e.flag}" is declared as deliberately unseeded, but a migration now ` +
      `seeds it at ${seeded.get(e.flag)}. Either the seed is a mistake this entry warned against — read the ` +
      `reason before deleting it — or the entry has outlived its subject and must go.`,
    );
  }
  if (!readEverywhere.has(e.flag)) {
    fail(
      `STALE UNSEEDED_READS ENTRY: "${e.flag}" is declared here but is read by nothing under src/ or in the ` +
      `app tree, so R9 never asks about it and this entry exempts nothing. Remove it.`,
    );
  }
}

// R11 — an app-tree read argument the scanner cannot resolve must be declared.
const appUnresolvedKeys = new Set(APP_UNRESOLVED_READS.map((e) => `${e.file}::${e.expr}`));
for (const u of appUnresolved) {
  if (appUnresolvedKeys.has(`${u.file}::${u.expr}`)) continue;
  fail(
    `UNRESOLVABLE APP-TREE FLAG ARGUMENT: travel-buddy-standalone/${u.file}:${u.line} passes \`${u.expr}\` ` +
    `to ${u.reader}. R9 cannot tell which flag this reads, so it cannot tell whether that flag is seeded.\n` +
    `    Make it a literal, or add an APP_UNRESOLVED_READS entry naming which flags it can produce and how ` +
    `that was verified.`,
  );
}
for (const e of APP_UNRESOLVED_READS) {
  if (!hasReason(e)) fail(`NO REASON: APP_UNRESOLVED_READS entry for ${e.file} has no reason.`);
  if (!appUnresolved.some((u) => u.file === e.file && u.expr === e.expr)) {
    fail(`STALE APP_UNRESOLVED_READS ENTRY: travel-buddy-standalone/${e.file} no longer passes \`${e.expr}\` to a flag reader. Remove the entry.`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// REPORT
// ─────────────────────────────────────────────────────────────────────────────

const kinds = { STOP: 0, CAPABILITY: 0, CONFIG: 0 };
for (const v of inventory.values()) if (v.kind) kinds[v.kind]++;

if (problems.length > 0) {
  console.error('\n✖ check-flag-polarity FAILED\n');
  for (const p of problems) console.error(`  • ${p}\n`);
  console.error(
    `  Scanned ${scanFiles.length} files (${testFiles.length} test files excluded).\n` +
    `  Inventory: ${inventory.size} flags — ${kinds.STOP} STOP, ${kinds.CAPABILITY} CAPABILITY, ${kinds.CONFIG} CONFIG.\n` +
    `  Seeded: ${seeded.size} flags across ${migrationFileCount} migrations.\n` +
    `  App tree: ${appReads.size} flags read across ${appFileCount} files.\n` +
    `  ${problems.length} problem(s).\n`,
  );
  // `process.exitCode`, NOT `process.exit(1)`.
  //
  // When stderr is a PIPE (CI log capture, a test harness, `| tee`) Node's
  // writes to it are asynchronous, and process.exit() tears the process down
  // without flushing what is still buffered. This report is ~100 KB on a bad
  // day, and it was being truncated mid-way in roughly one run out of eight —
  // observed while red-proofing R9 on 2026-09-05, where the run that mattered
  // dropped the PHANTOM FLAG line and reported a shorter, different-looking
  // failure. Non-deterministically losing the END of a failure report is a
  // uniquely bad property for a check whose entire output is the diagnosis: the
  // exit code stays 1, so it still "fails", and the reader is told the wrong
  // reason. Setting exitCode lets the event loop drain and Node exit on its
  // own with every byte written. Same below for the success path.
  process.exitCode = 1;
}

// Guarded rather than reached by falling through, because the failure path
// above no longer calls process.exit() and therefore no longer stops execution.
// Without this the success banner would print underneath the failure report.
if (problems.length === 0) {

const inertCount = INERT_SEEDED_FLAGS.length;
const seededRead = [...seeded.keys()].filter((f) => inventory.has(f)).length;

console.log(
  `✓ check-flag-polarity: ${inventory.size} flags classified ` +
  `(${kinds.STOP} STOP, ${kinds.CAPABILITY} CAPABILITY, ${kinds.CONFIG} CONFIG) across ${scanFiles.length} files.\n` +
  `  ${uses.length} flag reads, ${reads.length} direct table reads declared, ` +
  `${shadowsFound.size} shadow readers declared, ${unresolvedFound.length} unresolvable arguments declared.\n` +
  `  Seeded population: ${seeded.size} flags seeded across ${migrationFileCount} migrations ` +
  `(${seedStatementCount} INSERT statements) — ${seededRead} read, ${inertCount} declared inert with a reason.\n` +
  `  App-tree population: ${appReads.size} flags read across ${appFileCount} files ` +
  `(${appUnresolved.length} unresolvable argument(s) declared).\n` +
  `  Read-but-unseeded: 0 phantoms — ${UNSEEDED_READS.length} declared deliberately unseeded with a reason.\n` +
  `  Reminder: this proves a classification EXISTS and MATCHES its reader — not that it is RIGHT,\n` +
  `  that every seeded flag is accounted for — not that an inert one is harmless,\n` +
  `  and that every read has a row — not that the row's VALUE is the one anyone intended.`,
);
process.exitCode = 0;

}
