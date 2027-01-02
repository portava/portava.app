# Census — Trust (the trust/safety scoring engine)
> **2026-11-05 release status:** The grades and percentages below are historical, not a newly measured current architecture percentage. PR822 changes are recorded in [launch-completion-20261105.md](../trust/launch-completion-20261105.md); named-path reconciliation preserves the prior grades without certifying the new release against every requirement. **Current count since 2026-12-31: 90 built and correct, 15 built but wrong, 1 not built, 2 cannot be verified, of 108; see the last two sections.**
*Built against branch `claude/portava-continuation-uqta94`, working tree at `507f8427` plus
uncommitted sibling-agent work, on 2026-09-07. Production (`ajrurzioarfkagpuxfnb`) was read
with aggregate queries only; portava-ci (`hwokxgbmezheskbzskfr`) received migrations 2370 and
2371 during this pass. No flag was flipped anywhere.*

| | |
|---|---|
| **Surface** | `services/trust/` (8 services), `lib/trustScore.ts`, `lib/trustMaintenanceScheduler.ts`, `routes/trust-admin.ts`, 9 test files |
| **Spec** | **STALE SENTENCE CORRECTED 2026-09-14 — THIS CENSUS HAS A SPEC AND HAS BEEN GRADED AGAINST IT.** The owner supplied `docs/specs/upgrades-v2/03-TRUST-v2.md` (TRV2-01..12) and `docs/trust/verified-foundation-plan.md` (five privacy invariants, phases V-0..V-7); both are in the tree at `7d1f2d498` with sha256 recorded in `docs/specs/upgrades-v2/SOURCE-MANIFEST.json`. **The denominator already reflects them: 52 -> 93.** The sentence this replaces read *"None. Trust is one of the eleven surfaces `cross-cutting-obligations.md` names as having neither a spec nor a census"* — true when written, and false from the moment the specs landed. It was quoted back as current fact after that, which is the whole cost of leaving a header behind its own rows. |
| **Denominator** | **52** requirements from three sources (§1): 20 inbound obligations from other specs, 32 contracts Trust's own code asserts. 0 CANNOT-VERIFY. |
| **Measured (before this pass)** | BUILT-AND-CORRECT **38** · BUILT-BUT-WRONG **13** · NOT-BUILT **1** · CANNOT-VERIFY **0** → CONSTRUCTED **98.1 %** · CORRECT **73.1 %** |
| **After this pass** | BUILT-AND-CORRECT **44** · BUILT-BUT-WRONG **8** · NOT-BUILT **0** → CONSTRUCTED **100 %** · CORRECT **84.6 %** |
| **The one finding that outranks the table** | The brief's premise — `trust_engine_enabled` is FALSE in production — is **wrong**. It has been TRUE since 2026-07-17, with `trust_gaming_detection_enabled`. The engine runs; the scheduler fires; the reason 56 of 58 users have no `trust_profiles` row is that the **emitters are nearly silent** (§3). |

---

## 0. Read this first — what was measured, and what the brief got wrong

The task brief stated: *"`trust_engine_enabled` is FALSE in production, so `trust_profiles` is
empty, so the domain-trust builder substitutes a constant 50, so every user is labelled
'Established'."* `census-passport.md:39-41` and `:488-493` say the same, and PR #467's
description repeats it. The first two links of that chain are false in production; the last two
are true for a different reason.

Measured 2026-09-07, production, aggregate reads only:

| Fact | Production | portava-ci |
|---|---|---|
| `feature_flags.trust_engine_enabled` | **TRUE**, `updated_at 2026-07-17 10:13` | no row (→ false) |
| `feature_flags.trust_gaming_detection_enabled` | **TRUE**, same timestamp | no row |
| `feature_flags.events_trust_gates_enabled` | **TRUE** since 2026-06-30 | no row |
| `trust_events` rows | **5** — `pulse_post_created` ×4 (July), `first_event_joined` ×1 (2026-08-16); all `applied`, 0 `pending_review` | 0 |
| `trust_profiles` rows | **2** of 58 profiles, both `reliable_traveler`, created 2026-08-27, `last_recalculated_at` 2026-09-04 06:56 | 0 |
| `trust_caps` / `trust_restrictions` / `trust_reviews` / `trust_admin_actions` | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| `trust_settings` | 1 row, all defaults, `updated_at 2026-07-17` | **0 rows** (defaults in code) |
| `plan_attendance_events` (gaming-scan input) | 0 | 0 |
| `intel_scoped_trust` (migration 2278) | **absent** | present, 0 rows |
| Activity since the flag went on | 32 stamp awards, 7 posts, 18 event RSVPs, 0 bookings, 0 reviews, 0 safe-return sessions, 0 check-ins, 0 accepted message requests | — |

So the causal chain that actually holds is: **the engine is on → the surfaces that generate
evidence emit almost nothing into it → `trust_profiles` stays near-empty → Passport's
`buildDomainTrust` substitutes 50 → "Established" everywhere.** PR #467 fixes the last hop
(§4). Nothing fixes the second hop, and it is not Trust's code — it is the emitters' (§3).

Two consequences for the reader of `census-passport.md`: its P45/P50/P154 verdicts stand (the
constant *is* presented as a measurement), but its stated cause ("nothing writes
`trust_events`", "the engine is dark") is a migration-file reading, not a database reading —
the same misdirection migration 2336's header documents for `media_canonical_enabled`.

---

## 1. The denominator, and how it was built

There is no Trust spec, so no single document states what Trust must do. Three sources were
read, in this order, and each requirement was admitted once, under the source that states it
most directly:

**(a) Inbound obligations** — every clause in another spec that binds Trust's behaviour.
`cross-cutting-obligations.md` §2 and §8 were read first as an index; the demanding spec was
then read at the cited line, and the spec is the authority where the two differ. The Passport
spec is the heaviest consumer (§9:95-111, §10:112-117, §11:118-120, §21:207-221, §30:286,
§34:328, §35:334). Sensing §16:177-183 (SX-47, SX-48) binds Trust; SX-46 is a Safety-surface
obligation (its pipeline ends in `safetyNoticeProducer`, not the trust engine) and is excluded.
Media §25:232-236 and Map §20:216-217 name Trust as the owner of "contributor/evidence
reliability". Layover §23:720 ("verified/trusted requirements for high-risk Buddy interactions")
is Layover consuming A11 and is not counted twice. Rows A1–A20.

**(b) `census-passport.md`** measured Trust through Passport's eyes: P43, P45, P46, P47, P49,
P50, P51, P52, P60, P117, P164, P165 and the §3 "deployment facts". Those rows are **not
re-counted here** — they are Passport's rows. What this census does with them is §2.B: verify
the two it marked wrong (P45, P50) and correct the cause they state.

**(c) Trust's own code contracts** — invariants its module headers, guards, scheduler and tests
already assert. A header sentence such as *"Serious/severe events are queued for admin
review"* (`TrustEventService.ts:11`) is a requirement the surface placed on itself and is
measured as one. Rows C1–C32.

**What was deliberately left out.** Exports with no caller that no header promises
(`getTrustMaintenanceStatus`, `getOpenReviews`, `adminRemoveOverride`, `liftRestrictionsByType`)
are listed in §6 as built-never-invoked, not counted as requirements. Deployment facts (flag
values, seed rows, CI's empty `trust_settings`) bound the rows but are not rows. Per the
sibling-census warning, nothing was parked in CANNOT-VERIFY: every row here was answerable from
code or from an aggregate query, and the two things that genuinely could not be established are
in §7, not in a bucket.

**Verdict grammar.** `C` BUILT-AND-CORRECT · `W` BUILT-BUT-WRONG · `NB` NOT-BUILT ·
`CV` CANNOT-VERIFY. Every `C`/`W` cites a `file:line` opened during this pass. Line numbers are
post-repair for files this pass edited.

---

## 2. The rows

### 2.A — Inbound obligations (20)

| # | Obligation (spec line) | Verdict | Evidence |
|---|---|---|---|
| A1 | Retain the 0–100 Trust Score internally and, where appropriate, visibly (Passport §9:96) | C | `trust_profiles.overall_score` is written by `TrustScoreService.recalculateTrustScore:261-352` and read for display only through `getDisplayTrustScore:365-373`; numeric only to self (`PassportProjectionService.buildTrust:1008-1017`; census-passport P43). |
| A2 | Not a single universal authorization number — domain-specific (§9:96) | C | Nine categories scored and persisted per category (`TrustScoreService.ts:26-30`, `:311-323`); consumers fold them into TABLE 12 domains. Passport's fold substitutes 50 when the row is absent — that is Passport's P45, fixed by #467 (§4). |
| A3 | **Confidence-aware**: the "Trust Confidence" pipeline stage (§9:97); "an 82 with high evidence is not equivalent to an 82 with little evidence" (§10:115) | **NB → C** | Measured: the scorer computes decayed evidence weight for its ramp (`computeCategoryScore:189-215`, `EARN_CONFIDENCE_WEIGHT:160`) and discards it; `trust_profiles` carried no evidence measure, so no consumer *could* be confidence-aware from trust evidence — which is why Passport's confidence band is computed from stamps and trips (P50). Built this pass: `measureEvidence:254-258`, persisted as `evidence_weight`/`evidence_count` (migration 2371; `recalculateTrustScore:299,326-341`), exposed by `getTrustProfile:395-401`. NULL = not measured, 0 = measured empty. Banding into words is left to the presenting surface. |
| A4 | Explainable (§9:96) | C | Append-only ledger with category/delta/severity/source per event (`TrustEventService.recordTrustEvent:235-304`); category labels and top strengths (`TrustPrivacyGuard.ts:76-86, :102-108`); ordered recovery steps (`TrustRecoveryService.ts:54-104`). Passport's *presentation* defect is P45. |
| A5 | The pipeline Evidence → Events → Domain Trust → Confidence → Policy/Eligibility → Projection (§9:97) | C | Structurally end-to-end: events (`recordTrustEvent`), scores (`recalculateTrustScore`), ceilings (`TrustCapService.applyEventCaps:159`), restriction state as policy input (`TrustRestrictionService.getRestrictionState:180`), projection (`TrustPrivacyGuard`). census-passport P46 agrees. Liveness of the first hop is A6. |
| A6 | Live evidence actually reaches the ledger from the surfaces that generate it (the first hop of A5, measured in production) | **W** | Since the flag went on: **32 stamp awards → 0 stamp trust events.** `StampAwardEngine` (`services/passport/StampAwardEngine.ts:693` `awardStamp`, source of all 32 rows: trips 28, posts 2, events 1, postcards 1) emits nothing on award; `STAMP_VERIFIED` (+3 passport_authenticity, `TrustEventService.ts:510`) is declared and emitted by nobody; the only positive passport_authenticity emitter is the v1 `PassportStampService.createStamp:180`, whose triggers (safe-return, geofence, airport) have 0 rows. `passport_authenticity` can therefore only go DOWN on the live pipeline (`stamp_disputed`, `StampAwardEngine.ts:753`). Also: July's 4 posts → 4 `pulse_post_created`; August's 3 non-official posts → **0** (§7). **Owner: Passport (StampAwardEngine) and Posts; not a Trust file.** |
| A7 | Do not expose private report counts, moderation evidence or sensitive safety history to other users — at the API (§10:114) | C | `getSafeTrustSummary:81-121` returns level, labelled strengths, human-readable restrictions, an `onProbation` boolean; `getPublicTrustBadge:131-147` carries no number; `isEventLlmSafe:150-156` drops `reporter_id`/`reviewed_by`. census-passport P49/P164 agree. |
| A8 | The same rule at the **table**: what a user can read of trust data directly through PostgREST (§10:114; `TrustPrivacyGuard.ts:1-10`) | **W → C** | Measured in both databases: all seven trust tables granted **ALL, including TRUNCATE**, to `anon` and `authenticated` (Supabase default privileges; 0043 enabled RLS and revoked nothing). RLS does not police TRUNCATE. `ts_select_all USING (true)` let `anon` read the gaming thresholds. `te_select_own` let the subject read `delta`, `reviewed_by` (the admin) and `metadata.counterparty_user_id`; `tr_select_own` exposed the admin's free-text `reason`. No client reads these tables (zero references outside `artifacts/api-server`) and every server seam runs on the service role (`lib/http.ts:177`, `lib/requireAdmin.ts:125`, `SUPABASE_SERVICE_ROLE_KEY` required by `lib/envValidation.ts:9-12`), so the grants were reachability nobody used. **Migration 2370** revokes ALL from PUBLIC/anon/authenticated/service_role and grants service_role SELECT/INSERT/UPDATE/DELETE, with a postcondition that RAISEs on any residue; applied to CI (verified: only `service_role:DELETE/INSERT/SELECT/UPDATE` remains; 5 policies retained as the safe direction). Production: not applied — owner decision. |
| A9 | Non-stigmatizing copy for low-evidence accounts (§10:116) | C | `LEVEL_LABELS` "New Traveler" (`TrustPrivacyGuard.ts:51-58`), `publicTrustLabel:65-67`; `presentationWord` avoids "low/poor/weak" (Passport's, P51). |
| A10 | Trust changes internally replayable from evidence/events (§10:117) | C | Recalculation reads only applied/confirmed events (`loadEvents:112-125`) and active caps (`loadCaps:128-149`); admin mutations are audited (`TrustAdminService.logAdminAction:23-42`, called at `:87,184,200,214,247,282,311`); `adminOverrideScore` also writes the row directly (`:238-244`) but pins it with a cap that recalculation honours. census-passport P52. |
| A11 | Capabilities derive from Trust Evidence + Domain Policy: `canJoinPublicTrip … canBecomeBuddy` (§11:119) | C | Trust supplies the two inputs: `public_level` (rank) and live restriction state. Passport's `buildOwnerCapabilities:566-577` consumes exactly those (`LEVEL_RANK:553-560`, `ownerRestrictionsFromState:543-550`, `getRestrictionState` at `:1525`). `canProvideVisaBuddyService` is Passport's NB (census-passport). **Re-derived at §23** after the zero-evidence persist was removed: the one population for which this row was false — a never-scored user whose recalculation wrote `public_level: reliable_traveler` from no events at all — reached `LEVEL_RANK` rank 2 and was granted `canHostTrip`, `canUseCrewLocation` and `canContributeLiveIntel`. With no row written, `getSafeTrustSummary` reports `new_traveler` (`artifacts/api-server/src/services/trust/TrustPrivacyGuard.ts:112#const publicLevel: PublicTrustLevel = profile?.public_level ?? "new_traveler";`), which is rank 0 and grants none of the three. The row was `C` before and is `C` now; what changed is that its one counter-example is gone. |
| A12 | Authorization is server-side: restrictions are enforced at the action seam, not inferred by the client (§11:120, §30:286) — hosting and messaging | C | `routes/trips.ts:221-235` (canHost, with the degraded-read distinction), `routes/messaging.ts:428-430#msgPerms` (the open-thread seam's primary, fail-closed `resolveInteractionPermissions` gate, plus the catch that refuses rather than allowing on a failed check), `lib/calls/callGatewayAdapter.ts:273#getRestrictionState(sc, userId)`, `services/interactionPermissions.ts:325-337` (throws `DegradedPermissionCheckError` rather than mis-labelling a failed check as a restriction). *(The messaging evidence was cited as `routes/messaging.ts` line 483 until 2026-09-13. That line is the tenth line of a comment paragraph about a `left_at` rejoin write — prose describing a 403, not a seam enforcing one. It was ALREADY wrong at this census's own head_commit 3ca68cb06: that file is unchanged above line 762 between 3ca68cb06 and HEAD, so the messaging diff acknowledged on 2026-09-13 did not move it. Repointed by reading the handler, not by offset, and anchored so the next move is loud. Verdict unmoved — the gate it should have named all along is real, primary and fail-closed.)* |
| A13 | The same for the other two restriction types the service declares — `private_plan_access`, `location_plan_join` (`TrustRestrictionService.ts:1-9`) | **W** | No route calls `canJoinPrivatePlans` / `canJoinLocationPlans` as a gate (grep: the only consumers of `getRestrictionState` are the four in A12 plus Passport). They reach the client only as `buildOwnerCapabilities` chips (`canJoinPublicTrip`, `canUseCrewLocation`), which §30 says the client must not treat as authorization. An admin applying either restriction changes a chip and blocks nothing. **Owner: Trips / Events / geofence join seams.** |
| A14 | TABLE 22 projections: permitted trust summary (Discovery, Compass), trust eligibility (Trips), completion/reputation (Buddy), restricted purpose-specific context (Safety) (§21:207-221) | C | Trust provides exactly the privacy-safe shapes: badge without number, summary without counts, restriction state as four booleans. All seven consumer variants derive from the one `PassportProjection.buildTrust` (`PassportConsumerProjections.ts:617-623` discovery_card, `:669-675` buddy, `:773-776` trips; telegraph/safety carry no trust at all). census-passport P117. |
| A15 | No numeric score to non-owners; the client must not infer authorization from a displayed score (§30:286) | C | `PublicTrustBadge` has no score field (`TrustPrivacyGuard.ts:132-138`); the number is self-only (`buildTrust:1013-1017`); `DiscoveryCardTrust` omits it by design (`PassportConsumerProjections.ts:194-199, :612`). census-passport P60. |
| A16 | Not a Trust leaderboard (§34:328) | C | No ranking or comparison endpoint in `routes/trust-admin.ts` or `services/trust/`. `rentABuddyMarketplace.ts:457-472` uses the score as one ranking *input*, not a displayed order. census-passport P165. |
| A17 | Other surfaces consume Trust through its canonical read instead of rebuilding it (§35:334; `TrustScoreService.ts:433-444` names `getDisplayTrustScore` as "the single source every Passport surface must read") | **W** | Eleven direct `trust_profiles`/`trust_caps` reads outside `services/trust` (`routes/events.ts:423,802,885,2840`; `routes/rentABuddyMarketplace.ts:457,2178`; `routes/pulse.ts:541`; `compass/CompassProfileService.ts:86`; `compass/CompassTools.ts:924`; `compass/CompassNotificationEngine.ts:450`; `artifacts/api-server/src/services/ranking/CreatorActivityScoreService.ts:1395#await getTrustProfileResult`; `compass/CompassActiveUserRewardEngine.ts:192`). **Four substitute 50 for a missing row** (`events.ts:413,806,2841`; `rentABuddyMarketplace.ts:462,466`) — and `events_trust_gates_enabled` is TRUE in production with **22 events carrying `trust_score_min`**, so 56 of 58 users pass or fail those gates on a constant. `CompassNotificationEngine.ts:454` tests `public_level === "suspended"`, a value the CHECK constraint forbids (0043; live constraint verified) — a dead check. Only `CreatorActivityScoreService._readSafetyMultiplier:1264-1285` distinguishes ok/absent/unavailable. **Owners: Events, Rent-a-Buddy, Compass, ranking.** Cross-listed with census-passport P169. |
| A18 | Source/signal reliability is not the same as person Trust Score (Sensing §16:182, SX-47) | C | `lib/intelScopedTrust.ts` keeps a separate scoped store; `lib/intelScopedTrustApply.ts:124-131` bridges only a named subset into person trust with its own deltas. census-sensing S104. Liveness caveat stands: `intel_scoped_trust` is absent in production. |
| A19 | Do not score a user as trustworthy because passive movement looks "normal" (Sensing §16:183, SX-48) | C | The only movement-derived person-trust events are negative (`recordLocationTrustEvent:375-396`: −1/−4/−8); the positive location events (`checkin_verified`, `plan_attended`) require an explicit geofenced action (`routes/geofence.ts:823#plan_attended` and `routes/geofence.ts:801#checked_in_successfully`, both reached only after the in-radius, in-window, accepted-member check-in at `routes/geofence.ts:788` has PERSISTED — `routes/geofence.ts:814`; `HiddenGemVerificationService.ts:111-116`). census-sensing S105. |
| A20 | Trust owns "contributor / evidence reliability" as a fact distinct from popularity; Media and Map project it, they do not compute it (Media §25:232-236, §35:441; Map §20:216-217) | C | `content_quality`, `community_value`, `guide_accuracy` are engine categories with their own emitters (`HiddenGemContributionService.ts:111`, `HiddenGemVerificationService.ts:259#eventType: "gem_verified_by_guide",`, `LocalGuideService.ts:137#void recordTrustEvent(db, {`); ranking reads `overall_score` as a safety multiplier separate from its popularity terms (`CreatorActivityScoreService.ts:1264-1285`); Map reads through the Passport owner (census-map M140–M152). |

### 2.B — What `census-passport.md` measured of Trust: verified, one cause corrected

Not counted here. Checked because the brief asked what it marked wrong.

> **The `Row` column now spells out the owning census, and that is an ARITHMETIC fix, not a
> cosmetic one.** `check:census-integrity` parses any leading `P45` as a verdict row of the
> document it is reading, so these three Passport rows were being counted in THIS census's
> totals — three extra BUILT-BUT-WRONG rows in census-trust, on top of the same three already
> counted in census-passport, in a table whose first line says *"Not counted here"*. The tool
> read 49 rows and `C=44 W=5` while this document's own recount claimed 52 and `50 / 2`, and the
> three-row difference was exactly this. Naming the census makes the cell unparseable as a
> trust id, which is the truthful shape: they are census-passport's rows and census-passport
> counts them. Verified after the edit: 52 rows parsed, `C=50 W=2 N=0 X=0`, which is what §4's
> recomputed headline says.

| Row | Its verdict | Stands? | Correction |
|---|---|---|---|
| census-passport P45 — domain-specific/confidence-aware/explainable; the 50-substitution | W | **Yes.** `buildDomainTrust:951-973` still reads a literal 50 in this tree. | Its cause — "`trust_engine_enabled` is seeded false, so nothing writes `trust_events`, `trust_profiles` is empty" — is wrong for production: the flag is TRUE, 5 events exist, 2 profiles exist. The constant reaches 56 of 58 users because the emitters are silent (A6), not because the engine is off. |
| census-passport P50 — an 82 with high evidence ≠ 82 with little | W | **Yes.** `buildTrust:985-986` derives confidence from `stats.stamps + stats.trips * 2 + verified`. | Its §5 table says #467 "would flip P45, P50 and P154 from W to C". **#467 does not touch the confidence derivation** (its `buildTrust` hunk replaces only the profile read); P50 stays W after #467. The trust-side prerequisite for fixing it — an evidence measure — did not exist until A3 this pass. |
| census-passport P154 — Phase 4 Trust | W | Yes, via P45. | As P45. |
| §3 deployment fact 1 — "the trust engine is dark" | fact | **No.** | See §0. The scheduler is not merely registered; it demonstrably ran on 2026-08-27 (both profile rows created with 0 admin actions) and again on 2026-09-04 (stale refresh at `STALE_DAYS` = 7). |

### 2.C — Trust's own code contracts (32)

| # | Contract (where the code asserts it) | Verdict | Evidence |
|---|---|---|---|
| C1 | Source deduplication within a window (`TrustEventService.ts:4`) | C | `isDuplicate:208-232`; `trust.test.ts:250#it("deduplication prevents farming same source within window"` *(cited at line 249 until 2026-09-22. Q1's nullable-scores lane added a `measured()` import and three reversed assertions to that suite, which moved the line; the citation is repointed by SEARCHING FOR THE TEST THIS CLAIM DESCRIBES, never by adding the diff's offset, and anchored on a string that occurs exactly once in the file. The verdict is unmoved.)*. Fails **open** on a read error (returns false) — bounded by C2's fail-closed cap, so a transient error can admit at most one duplicate inside the cap. |
| C2 | Daily/weekly earning caps per event type, from `trust_settings`, per bucket; fail-CLOSED (`:5`, `:99-175`) | C | `countInWindow:99-118` returns `Infinity` on error; `eventTypesForCap:123-131` counts the whole bucket; `DEFAULT_EARNING_CAP:175` closes the previously uncapped types. `trust.test.ts:267-334`. |
| C3 | Severity classification; serious/severe → `pending_review`, excluded from scoring (`:6-7`) | C | `recordTrustEvent:274-276`; `loadEvents:118` reads only applied/confirmed; `trust.test.ts:237#it("routes serious event to pending_review"` *(cited at line 236 until 2026-09-22. Q1's nullable-scores lane added a `measured()` import and three reversed assertions to that suite, which moved the line; the citation is repointed by SEARCHING FOR THE TEST THIS CLAIM DESCRIBES, never by adding the diff's offset, and anchored on a string that occurs exactly once in the file. The verdict is unmoved.)*. |
| C4 | Gated by `trust_engine_enabled`; events and scoring share one gate (`:80-86`) | C | `isTrustEnabled:83-94` (fail-closed); imported by the scheduler (`trustMaintenanceScheduler.ts:294`); `trust.test.ts:337#it("flag_off: skips when trust_engine_enabled = false"`, `trust-integration.test.ts:975` *(cited at line 336 until 2026-09-22. Q1's nullable-scores lane added a `measured()` import and three reversed assertions to that suite, which moved the line; the citation is repointed by SEARCHING FOR THE TEST THIS CLAIM DESCRIBES, never by adding the diff's offset, and anchored on a string that occurs exactly once in the file. The verdict is unmoved, and the flag remains seeded FALSE.)*. |
| C5 | "Serious/severe events are queued for admin review" (`:11`) | **W → C** | Measured: only the status was set. The queue an admin reads is `trust_reviews` (`trust-admin.ts:98-127`); no row was written for a pending event; `confirmEvent:82-85` and `dismissEvent:178-181` closed a review "for this event" that never existed; `getPendingEvents:317-332` had no route. `recordAdjudicatedTrustEvent`'s own comment records the gap (`:409-412`). Built: `queueEventForReview:330-362` writes an open `event_review` row keyed by `source_event_id`, non-fatal and logged; `GET /admin/trust/events/pending` (`trust-admin.ts:138-147`). Pinned by `trustCensusRepairs.test.ts` §1–§2. Production impact today: none (0 pending events); the next one will be visible. |
| C6 | Never auto-bans (`:11`) | C | `applyRestriction` has exactly one non-test caller, `adminApplyRestriction` (`TrustAdminService.ts:319#const restriction = await applyRestriction(db, {`), reached only from the admin route. |
| C7 | The counterpart of an event is recorded explicitly in `metadata[counterparty_user_id]`, never inferred from `source_id` (`:32-45`) | C | `recordTrustEvent:249-252`; `TrustGamingDetectionService.readCounterparty:27-35#function readCounterparty(metadata: unknown): string | null {` *(cited as 26-34 until 2026-10-03; the one import this service gained for its scan watermark shifted the whole function down a line. The code is byte-identical and anchored now.)*; `trustMutualRings.test.ts`. |
| C8 | Nine category scores + weighted overall; exponential decay; cap ceilings; public level; persist to `trust_profiles` (`TrustScoreService.ts:1-10`) | C | `recalculateTrustScore:307-488`; `scoreToLevel:217-224`; `trust.test.ts:350-398`. **The persist is CONDITIONAL from §23 on** and the row was re-derived rather than carried: `artifacts/api-server/src/services/trust/TrustScoreService.ts:621#if (events.length === 0) {` skips the write for a user who has no qualifying event, no existing row and no cap row ever. It stays `C` — every score the engine MEASURES is still persisted, and what it now withholds is a nine-category arithmetic 50 that no evidence stands behind. §23.3 argues the opposite reading and says why it loses. **Named, and owed to the owner:** the header sentence this row quotes still reads *"Derives public trust level and persists to trust_profiles"* and documents only ONE non-persist case (the fail-closed read). It now has two. |
| C9 | Slow to earn, immediate to lose — the ramp applies only to positive movement (`:162-188`) | C | `computeCategoryScore:189-215`; `trustAsymmetryAndMaintenance.test.ts` pins the asymmetry and the worked example (56, not 80). |
| C10 | `getDisplayTrustScore` is THE display number; no second engine (`:353-364`; `lib/trustScore.ts:1-25`) | C | `lib/trustScore.ts:124-149` delegates; `PassportProjectionService.ts:1434#getDisplayTrustScore` and `routes/rentABuddy.ts:1415#computeTrustScore(buddyOwnerId, serviceClient)` read through it (Buddy delegates at `lib/trustScore.ts:167#score = await getDisplayTrustScore`). `passportTrustConsistency.test.ts`. |
| C11 | `getTrustProfile` "loads the current profile" (`:375`) — and a failed read is not a missing profile | **W** | `:376-410` never destructures `error`; `null` means both. Five readers collapse an unreachable engine into "New Traveler"/`score: null`: `getDisplayTrustScore:365`, `getSafeTrustSummary:91`, `getPublicTrustBadge:136`, `getRecoveryStatus:89`, `computeTrustScore:131`. **PR #467 adds `getTrustProfileResult()` (ok/absent/unavailable) and switches ONE reader — Passport's domain builder.** Not fixed here: a second error-aware read in the same file would duplicate #467's hunk. Recommended as a #467 follow-up (§4). |
| C12 | Caps: create, enforce as ceilings, expire on schedule (`TrustCapService.ts:1-6`) | C | `TrustCapService.ts:35#createCap`, the ceiling applied at `TrustScoreService.ts:540#caps[cat]`, `TrustCapService.ts:149#expireOldCaps` driven by the scheduler (`lib/trustMaintenanceScheduler.ts:657#capsExpired = await expireOldCaps(db);`); `trust.test.ts:400-475`. |
| C13 | `applyEventCaps` keys on the event vocabulary the emitters actually write (`:166-180`) | **W → C** | `coordinate_jump` named a type nobody emits; `recordLocationTrustEvent:375-396` writes `gps_coordinate_jump`. Corrected (`:186`). Residual, **owner decision**: `plan_no_show` and `fake_gps_confirmed` have ceilings and no emitter; `content_removed` and `message_report_confirmed` were wired by the emitter pass. **Correction (2026-09-07, second pass):** this row cited `event_host_no_show (serious, −15, routes/events.ts:3474)` as an emitter. Nothing emits it — `:3473` is the attendance route (`event_attendance_confirmed`), and the no-show emitter at `:3575` writes `event_no_show` (−5 moderate). Which serious findings deserve a ceiling is policy, listed in §5; the per-type evidence is in [trust-unproduced-vocabulary.md](trust-unproduced-vocabulary.md). |
| C14 | Every cap a moderation finding created is lifted when the finding is reversed (`:93-108`) | C | `artifacts/api-server/src/services/trust/TrustCapService.ts:201#export async function liftCapsBySourceEvents(`; wired through `artifacts/api-server/src/services/trust/TrustAdminService.ts:167#export async function revokeModerationTrustConsequences(` from `routes/admin.ts:1852#void revokeModerationTrustConsequences(sc, adminUserId, userId, reason ?? "Account restore`. **Re-derived at §24, where the row's weakest point is now visible instead of silent.** The lift is deliberately non-fatal, so a failed one still leaves the ceiling standing — what changed is that it can no longer be mistaken for "there was nothing to lift": `artifacts/api-server/src/services/trust/TrustCapService.ts:198#failed: boolean;` and `artifacts/api-server/src/services/trust/TrustAdminService.ts:164#incomplete: boolean;`, with an ERROR log and an `incomplete` field on the `trust_admin_actions` metadata. Stays `C` — the wiring this row grades is intact and strengthened — with the measured limit named: the sole non-test caller DISCARDS the result (`void … .catch(() => {})`), so the restore endpoint still answers success whatever happened. §24.3. |
| C15 | `getRestrictionState()` is the enforcement seam — "never query trust_restrictions directly in route code" (`TrustRestrictionService.ts:175-179`) | **W** | `routes/admin.ts:1321-1324` selects `trust_restrictions` directly for the admin user view (read-only, includes `reason`). Low impact; **owner: admin route.** |
| C16 | Degraded reads are labelled: fail-open (table missing) vs fail-closed (query error), and callers must never show a restriction message for a failed check (`:50-80`) | C | `getRestrictionState:180-250`; consumers honour it (`routes/trips.ts:223-232`, `interactionPermissions.ts:326-337`); `trust.test.ts:906-1043`. |
| C17 | `expireOldRestrictions` — "call from cleanup job" (`:264`) | **W → C** | Had no caller. Enforcement already ignored expired rows, so nothing was over-enforced, but the row stayed `lifted_at IS NULL` and every admin view listed a lapsed restriction as active. Now step 1b of the pass (`trustMaintenanceScheduler.ts:308-318`) and the function reads its `error` (`:264-287`). `trustCensusRepairs.test.ts` §4. |
| C18 | Recovery status: probation, lowest category, ordered steps, `overallProgress` "0–100 % toward 50" (`TrustRecoveryService.ts:1-8`, `TrustRecoveryService.ts:52#0–100 % toward 50 (neutral), or NULL when there is no profile to measure.`) | **W** | Steps and probation are correct (`trust.test.ts:726-770`). But a user with **no profile** is returned `overallProgress: 50` — a constant where a measurement belongs, the same shape as P45 in miniature. Unconsumed today (`getSafeTrustSummary` reads only `onProbation` and `suggestedSteps`), and PR #455 is about to surface recovery to the owner. Left as W: the honest value is `null`, which changes the field's type, and #455 is the PR editing the consumer. **SUPERSEDED at §24 (this row moved to `C`): the no-profile branch returns `null` (`artifacts/api-server/src/services/trust/TrustRecoveryService.ts:179#overallProgress:`), asserted at `artifacts/api-server/src/test/trustNullableScores.test.ts:415#assert.equal(status.overallProgress,`. The `:125` pointer this sentence carried is REMOVED rather than repointed — it was mis-inherited from `trust.test.ts` (the nearest preceding citation on the row) where the service was meant, so it never pointed at the constant it was cited for. §25.** |
| C19 | Probation ends when `probation_ends_at` passes (`trustMaintenanceScheduler.ts:26-27`) | C | `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:184#clearExpiredProbation(db:` sets `on_probation: false` (`:188#on_probation:`) on every row whose term is past (`:190#.lt(`), and the maintenance pass calls it at `:701#clearExpiredProbation(db);`. Proven by `artifacts/api-server/src/test/trust-integration.test.ts:1540#probation_ends_at:` → `:1545#assert.equal(r.probationCleared,`. **Repointed §25** — the old pointers (`clearExpiredProbation` lines 138-155, and `trust-integration.test.ts` line 842) had both drifted onto unrelated lines. |
| C20 | Reporter identity never exposed; raw deltas/internal scores not returned; restrictions human-readable; pending_review invisible to the subject — at the API (`TrustPrivacyGuard.ts:1-10`) | C | `getSafeTrustSummary:89-129`, `RESTRICTION_MESSAGES:69-74`, `isEventLlmSafe:159-165`; `trust.test.ts:660-725`. The table-level contradiction was A8. |
| C21 | Every admin write creates a `trust_admin_actions` row (`TrustAdminService.ts:1-6`) | C | `logAdminAction` at `artifacts/api-server/src/services/trust/TrustAdminService.ts:116,237,306,323,341,491,584,707`; route-level insert at `artifacts/api-server/src/routes/trust-admin.ts:645-651` (2026-12-30: the second one, for a lifted cap, is gone; `adminRemoveOverride` writes that row); `trustAdminAuditInsertSchemaDrift.test.ts` pins the columns. |
| C22 | `adminOverrideScore` overrides a category score (`:218`) | **W** | It creates a *ceiling* (`:230-235`) and writes the row once (`:239-243`), then `recalculateTrustScore:246` recomputes from events — so an override ABOVE the event-derived score does not hold; only downward overrides stick. `trust_caps` has no floor. Unwired to any route, so no live effect. Whether "override" means pin or cap is an **owner decision** (§5). |
| C23 | Gaming detection never auto-penalises; it only opens `gaming_suspected` reviews (`TrustGamingDetectionService.ts:5`) | C | `createGamingReview:249-279#async function createGamingReview(` is the only write to a trust object; dedup on an open review, and on a closed one about the same finding while nothing newer happened (corrected 2026-12-30); *(cited as 68-94 until 2026-10-03. The service gained a per-detector scan watermark, 195 lines of it above this function, so the range moved; re-found by reading the claim rather than by adding the diff's offset, and anchored. TWO THINGS CHANGED THAT THIS ROW SHOULD SAY. The function now RETURNS whether the review is represented in the queue instead of discarding that outcome, so a detector that could not record a flag withholds its watermark commit — the dedup and the insert themselves are untouched. And the service now has a SECOND write, `lib/schedulerWatermark.commitWatermark`'s upsert into `scheduler_watermarks`, which is why this clause is narrowed to "a trust object": that table is `(job, processed_through, updated_at)`, carries no user-linked column, and records how far a scan got. The verdict is unmoved — nothing auto-penalises, and the only row a user ever gets from this service is still an open `gaming_suspected` review.)* `trust-integration.test.ts:1258#it("rapid jump pattern creates gaming_suspected review"` and `trust-integration.test.ts:1270#it("dedup: second scan does not create a second open review"` *(cited at line 786 until 2026-09-22. That line was ALREADY WRONG before this lane touched the file — at head_commit it was a `PLAN_NO_SHOW` event seed inside an unrelated test, not evidence for either clause of this row; it stayed green only because the line was non-blank. Q1's edits shifted it onto a blank line, which is what surfaced it. Repointed to the two tests the sentence actually names — the review is OPENED rather than a penalty applied, and a second scan does not open a second review — by reading the claim, not by offset. The verdict is unmoved.)*. |
| C24 | Three detectors, gated by `trust_gaming_detection_enabled`, thresholds from `trust_settings` (`:7-10`) | C | `runGamingDetectionScan:299-316`; `isGamingDetectionEnabled:55-66` fail-closed; check-in vocabulary matches the writer (`CHECKIN_CLUSTER_EVENT_TYPES:114`, `routes/geofence.ts:801#checked_in_successfully`). `trust.test.ts:771-826`, `trustAttendanceVocabulary.test.ts`, `trustMutualRings.test.ts`. **Liveness (§3):** flag ON in production; runs every pass; every input is empty. |
| C25 | The maintenance scheduler is registered and fires: decay refresh, cap expiry, probation, gaming scan; fail-closed on the flag (`trustMaintenanceScheduler.ts:1-44`) | C | Registered unconditionally at `index.ts:264`; `startTrustMaintenanceScheduler:414-432` (startup delay 120 s, then every 6 h). **Fires in production**: both `trust_profiles` rows were created 2026-08-27 with `trust_admin_actions` = 0 (only the scheduler creates a row for a user with events and no profile, `findDirtyUsers:168-233`), and both were refreshed 2026-09-04 06:56 — one `STALE_DAYS` after — the `findStaleUsers:240-259` path observed working. Tested at `trustAsymmetryAndMaintenance.test.ts:280-400`, `trust-integration.test.ts:974-1070`. |
| C26 | Every `/admin/trust/*` route is admin-guarded (`routes/trust-admin.ts:2`) | C | `requireAdmin` first in every handler (`:99,139,152,200,221,248,281,309,342,364,385,402`); `trust-integration.test.ts:285-308`; `check:route-auth-gate` exit 0. |
| C27 | `PUT /admin/trust/settings/:key` accepts only known keys (`:83`) and values the engine can compute with | **W → C** | Keys were allow-listed; the value was `z.number()` — any finite number. `decay_half_life_days = 0` makes every decay weight 2^-∞ = 0 and every score 50; a negative half-life weights older events more; a weight of 5 lets one category exceed the scale; a fraction in an INTEGER column is a 500. Built: `SETTING_BOUNDS:69-81` (structural ranges only — the numbers inside them are the operator's), `trustSettingRejection:86-94`, applied at `:414-415`. `trustCensusRepairs.test.ts` §5. |
| C28 | A settings change recalculates every scored user (`:437-450`) | C | `setImmediate` chain over `trust_profiles` (`:437-450`), bounded at `limit(1000)`; correct at the measured scale (2 rows). Note the bound. |
| C29 | Audit inserts match the live `trust_admin_actions` columns (`trustAdminAuditInsertSchemaDrift.test.ts`) | C | Suite passes; `check:write-path-columns` could not run here (live-DB guard; §7). |
| C30 | The 19 unguarded `void recordTrustEvent(...)` sites cannot crash the process (`index.ts:60-80`) | C | `process.on("unhandledRejection")` backstop logs and continues (`index.ts:77-83`). |
| C31 | `lib/trustScore.ts` is an adapter, never a second computation (`:1-25`) | C | `computeTrustScore:124-149` reads only `getTrustProfile` + `getDisplayTrustScore` + `publicTrustLabel`; `passportTrustConsistency.test.ts`. |
| C32 | `TRUST_EVENT_TYPES` is "all event types by source system" (`TrustEventService.ts:799#/** All event types by source system */`) — the declared vocabulary is what emitters emit | **W** | One emitter spreads a constant (`routes/verification.ts:108#...TRUST_EVENT_TYPES.IDENTITY_VERIFIED,`); five read a constant's fields (`artifacts/api-server/src/routes/admin.ts:1751#const t = TRUST_EVENT_TYPES.BEHAVIOR_REPORT_CONFIRMED;`, `StampAwardEngine.ts:752`, `HiddenGemModerationService.ts:146#const t = TRUST_EVENT_TYPES.GEM_DISPUTED;`, `HiddenGemVerificationService.ts:259#eventType: "gem_verified_by_guide",`); **every other emitter hand-writes its own type, delta and severity** (24 sites across `routes/events.ts`, `routes/rentABuddy.ts`, `routes/messaging.ts`, `routes/posts.ts`, `routes/geofence.ts`, `services/hiddenGems/*`, `services/safeReturn/*`). Declared and emitted by nothing: `STAMP_VERIFIED`, `FAKE_GPS_CONFIRMED`, `CONTENT_REMOVED`, `MESSAGE_REPORT_CONFIRMED`, `PLAN_NO_SHOW`, `PLAN_LATE_CANCEL`, `HOST_POSITIVE_REVIEW`, `HOST_NEGATIVE_REVIEW`, `RESPONDED_PROMPTLY`, `MUTUAL_REPORT`, `TRAVEL_CIRCLE_JOIN`, `EVENT_HOST_CANCELLED`, `EVENT_HOST_NO_SHOW` (the emitter writes `event_no_show` at moderate instead), `EVENT_POSITIVE_REVIEW`, `EVENT_NEGATIVE_REVIEW`. The constant is a wish-list, not a contract. Consolidating it is emitter-side work (not Trust files) and which types survive is an **owner decision**. **Since measured:** five of these were wired (`EVENT_HOST_CANCELLED`, `EVENT_POSITIVE_REVIEW`, `EVENT_NEGATIVE_REVIEW`, `CONTENT_REMOVED`, `MESSAGE_REPORT_CONFIRMED`; `trustEventCoverage.test.ts` pins the set). The remaining **13** are classified one by one, with the triggering action opened rather than grepped, in [trust-unproduced-vocabulary.md](trust-unproduced-vocabulary.md): 4 `missing_real_emitter` (`stamp_verified`, `plan_no_show`, `host_positive_review`, `host_negative_review`), 6 `owner_decision`, 2 `reserved_future_event`, 1 `unsafe_to_emit`. The earlier claim that nine had "no triggering action anywhere" is wrong for three and partly wrong for four. |

---

## 3. For each Trust service: does it run, and do its inputs have rows in production?

| Service | Runs? | Invoked by | Inputs in production (2026-09-07) | Verdict |
|---|---|---|---|---|
| **TrustEventService** | Yes — flag ON | 30 emitter sites (§2 C32) + `intelScopedTrustApply` | Writes `trust_events`: **5 rows in 52 days** against 32 stamp awards, 7 posts, 18 RSVPs. `trust_settings` 1 row. | Runs; **starved**. The emitters are the defect, not the service (A6). |
| **TrustScoreService** | Yes | Scheduler every 6 h; admin routes | `trust_events` 5, `trust_caps` 0, `trust_settings` 1 | Runs and persists (2 profiles, refreshed 2026-09-04). Evidence columns (2371) not in production → the second-statement write logs and skips, score persist unaffected. |
| **TrustMaintenanceScheduler** | **Yes — observed** | `index.ts:264`, unconditional | as above | Created both profiles 2026-08-27, refreshed them 2026-09-04 (`STALE_DAYS` 7). Now also expires restrictions. |
| **TrustCapService** | Built, wired, **never invoked in production** | `confirmEvent` (needs a pending event + an admin confirm: 0 admin actions ever), `adminOverrideScore` (no route), scheduler `expireOldCaps` (runs; 0 rows to expire) | `trust_caps` **0** | The ceiling mechanism — "what makes a severe finding survive a glowing record" — has never fired. It cannot until a serious event exists AND an admin confirms it; C5 makes the queue visible so that can happen. |
| **TrustRestrictionService** | Read side: **yes, on every trip create, message, call** (A12). Write side: **never** | Reads: 5 seams. Writes: admin route only | `trust_restrictions` **0** | Enforcement runs on an empty table — correct and vacuous. No restriction has ever been applied. |
| **TrustRecoveryService** | Yes | `getSafeTrustSummary` (every non-public Passport view), `getPublicTrustBadge` path | `trust_profiles` 2, `trust_caps` 0 | Runs; returns empty steps for 56 users and `overallProgress: 50` for them (C18). |
| **TrustGamingDetectionService** | **Yes, every pass** — flag ON | Scheduler step 4 | `plan_attendance_events` **0** (no geofence check-in has ever happened: `plan_checkins` 0), counterparty-bearing `trust_events` **0** (0 bookings, 0 reviews, 0 accepted requests), `trust_events` 5 | Runs; all three detectors examine nothing. Not writerless — each input has a live writer that has never been exercised. `trust_reviews` 0. |
| **TrustPrivacyGuard** | Yes | Every Passport trust projection; `lib/trustScore.ts` | `trust_profiles` 2 | Runs; 56 of 58 users read "New Traveler" (honest) with `confidence` from travel volume (P50, Passport's). |
| **TrustAdminService** | Built; **never invoked in production** | `routes/trust-admin.ts`; `routes/admin.ts:1852#void revokeModerationTrustConsequences(sc, adminUserId, userId, reason ?? "Account restore` | `trust_admin_actions` **0** | No admin has ever used a trust admin route. `adminOverrideScore`/`adminRemoveOverride`/`getOpenReviews` have no route at all. |

**The writerless-read check, done properly.** Per `checkWriterlessReads.ts:39-41` a `from("x")`
grep is not attribution. Every trust table was checked for writers by reading the writer code and
by the production row counts above: each table HAS a live writer; four of them (`trust_caps`,
`trust_restrictions`, `trust_reviews`, `trust_admin_actions`) have writers that no production
event has ever reached. That is different from the intel spine (writer silently failing) and
different from a decoy (no writer): it is machinery whose trigger conditions have not occurred.
`plan_attendance_events` is the one input whose writer (`routes/geofence.ts:264#const { error } = await db!.from("plan_attendance_events").insert({`) depends on a
feature nobody has used (0 check-ins).

---

## 4. PR #467 — verdict: **correct as far as it goes; incomplete; recommend merge, with three follow-ups**

Read in full: 4 files, +332/−21, base `main@1eb3be1d`, head `9565cd6d`, `mergeable_state: clean`.

**What it does.** `PassportProjectionService.buildDomainTrust` gains an `absence` argument;
when the profile is absent or unreadable every domain is `applicable: false` with
"Not yet rated" / "Unavailable"; `mean()` returns `null` for an empty set; a partial profile rates
only the domains whose categories exist. `TrustScoreService` gains an additive
`getTrustProfileResult()` returning `ok | absent | unavailable`; `buildTrust` calls it. A new
suite covers the three states, the partial case, and asserts a real profile still projects words.

**Correctness.** The diff is sound. Checked: `wordOrUnrated`, the early-return for
`absence !== "none" || overallScore === null`, `dom()` setting `applicable: score !== null`, the
Buddy branch. Both hunks apply to this branch's files as they stand (`buildTrust:991-993` and
`TrustScoreService.ts` end-of-file are byte-identical to #467's pre-image). One cosmetic gap: for
an ABSENT profile a non-buddy's Buddy row reads "Not yet rated" rather than "Not applicable"
(the early return does not consult `isBuddy`); the PR's own Buddy test asserts only
`applicable === false`, so it passes.

**Coverage — does it reach every consumer?** **Yes, by construction, for the defect it targets.**
There is one `buildTrust`; every consumer variant is projected from the one `PassportProjection`
(`PassportConsumerProjections.buildConsumerProjection`). So the seven call sites —
`routes/trips.ts:479#} catch {}`, `routes/rentABuddy.ts:1291`, `services/passport/EventPassportService.ts:423`,
`routes/discoverySearch.ts:602#buildConsumerProjection(sc,`, `routes/compass.ts:5273#buildConsumerProjection(sc,`, `routes/telegraph.ts:393#buildConsumerProjection(sc,`,
`routes/safeReturn.ts:1306#buildConsumerProjection` — all inherit the fix. *(Cited as line 852 of that file until 2026-09-12; that line was never the call, which is at the `buildConsumerProjection(db, "safety", …)` site — a range-only citation that stayed green while wrong, the §37 class. Anchored now. The old number is spelled out rather than written as a citation because it went dead on 2026-09-22, when the suggest handler above it grew by 30 lines and line 852 became a closing brace.)* *(Three more repointed 2026-09-13 while acknowledging this census's staleness on `routes/discoverySearch.ts` and `routes/messaging.ts`, each re-derived by SEARCHING FOR THE CALL rather than by adding the diff's offset. Discovery search was cited at line 2087, then at line 2350 after a merge re-derived it by offset; the call is at line 2578 and has been the file's only `buildConsumerProjection(sc, "discovery_card", …)` throughout. Compass was cited at line 4225, then at line 4276 by the same offset re-derivation — and `routes/compass.ts` was BYTE-IDENTICAL between 3ca68cb06 and 75cc31d9e, the tree this sentence was measured in, so no offset was owed at all; line 4276 is a bare closing brace, a line that occurs 38 times in that file, which is not a citation. The call was at line 4393 there. **UPDATED 2026-09-13, because this sentence stopped being true four commits later and a census must not keep asserting it:** the Compass lane's `fa5d7c25d` added 184 lines to this file (census-compass §12's CP-01/CT-13 pass), so the byte-identical claim no longer reaches HEAD and is narrowed here to the window it was actually measured over. The call was re-resolved by SEARCHING FOR IT again rather than by adding that diff's offset, and is at line 4559 — still the file's only `buildConsumerProjection(sc, "discovery_card", …)`, which the anchored citation in the list above names and which resolves line-exact at HEAD. No verdict moves; the `fa5d7c25d` diff is argued hunk by hunk in this census's entry in `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`. Both were already wrong at 3ca68cb06, so neither was broken by the diff being acknowledged; both, and Telegraph's, now carry a whitespace-free anchor that appears on exactly ONE line of the file it names. NOT repaired here, and still wrong, in files this census's scope shows UNCHANGED since 3ca68cb06 — so outside this acknowledgement's reach and owed a repointing pass of their own: Trips is cited at line 467, a route comment banner, for a call at line 590; Rent-a-Buddy at line 1248, a `.select()` chain, for a call at line 1386; and the variant ranges in the table below (PassportConsumerProjections 607-613, 666-672 and 770-773, plus computeTrustScore at rentABuddy line 1237) name unrelated code. No verdict rests on the numbers — every one of the seven is the same call it always was.)* But note what each actually ships:

| Consumer | Variant | Carries `domains`? | Reached by the constant-50 "Established" defect? | Changed by #467? |
|---|---|---|---|---|
| Trips (`routes/trips.ts:608#buildConsumerProjection(sc,`) | `trips` → `trustDomains` (`services/passport/PassportConsumerProjections.ts:789-793`) | **Yes** | **Yes** | **Yes** |
| Full Passport / TrustScreen | aggregate | Yes | Yes | Yes |
| Discovery search, Compass person card | `discovery_card` (`:607-613`) | No — label/publicLevel/confidence/strengths only | No (label is the honest "New Traveler") | Only `confidence` (P50) is wrong here, and #467 leaves it |
| Rent-a-Buddy card | `buddy` (`:666-672`) + `computeTrustScore` (`rentABuddy.ts:1415#computeTrustScore(buddyOwnerId`) | No | No (`score: null`, "New Traveler") | As discovery_card |
| Telegraph header, Safety | `telegraph`, `safety` | **No trust field at all** | No | No |

So the lead "four new endpoints ship trust through `discovery_card`" is **false on measurement**:
two do (Discovery search, Compass), two ship no trust, and `discovery_card` never carried the
domains the defect lives in.

**Incomplete — three things #467 does not fix, none of which are reasons to hold it:**

1. **The confidence band (P50).** `buildTrust:985-986` still derives `confidence` from stamps and
   trips. `census-passport.md:597` claims #467 flips P50; it does not. This pass built the
   trust-side prerequisite (A3, migration 2371, `evidenceWeight`/`evidenceCount` on
   `TrustScoreResult`); the Passport-side switch is a one-line consumer change that should
   follow #467, in `services/passport/` (not edited here).
2. **The label path (C11).** `getSafeTrustSummary:91` and `getPublicTrustBadge:136` still
   collapse an unreadable engine into `new_traveler`, so a highly-trusted user whose read fails
   is told "New Traveler". #467's `getTrustProfileResult` is the right primitive; the four other
   `getTrustProfile` readers should adopt it once #467 lands (they were not touched here to avoid
   a second implementation in the same file).
3. **Non-Passport consumers (A17).** The four `?? 50` substitutions in `routes/events.ts` and
   `routes/rentABuddyMarketplace.ts` are outside #467's scope and are live today behind
   `events_trust_gates_enabled = TRUE` with 22 gated events.

**Merge burden.** #467 edits the `"test"` line of `artifacts/api-server/package.json` (adds
`passportTrustNotFabricated.test.ts`). That line has moved on this branch (this pass alone added
`trustCensusRepairs.test.ts`), so the package.json hunk will conflict; the two source hunks and
the new test file will not. The helper it imports (`test/helpers/fakePassportDb.ts`) exists here.

**Recommendation to the owner:** merge #467; then, in this order, (i) switch `buildTrust`'s
confidence to `profile.evidenceWeight` once 2371 is applied where it runs, (ii) move the four
remaining `getTrustProfile` readers to `getTrustProfileResult`, (iii) decide A17.

---

## 5. Owner decisions — listed as decisions, not made

1. **Apply 2370 to production?** It closes TRUNCATE-for-anon on the safety ledger and the anon
   read of gaming thresholds; it changes nothing the API does. Recommended; not done.
2. **Apply 2371 to production?** Adds two nullable columns nobody reads yet. Until applied, every
   recalculation logs one WARN and skips the evidence write. Recommended with (i) in §4.
3. **Which serious/severe event types earn a ceiling** (C13 residual): `event_host_no_show`
   (serious, declared, emitted by nothing) would get none if it were ever confirmed; `plan_no_show`
   and `fake_gps_confirmed` have ceilings for events nobody emits.
4. **Whether "score override" means pin or cap** (C22) — `trust_caps` has no floor.
5. **The event vocabulary** (C32): prune `TRUST_EVENT_TYPES` to what is emitted, or make the
   emitters use it. Either is a deltas-and-severities decision.
6. **Whether `trust_settings` should be readable by authenticated users at all** — 2370 removes
   the grant; the `USING (true)` policy is retained as inert. If the mobile app ever needs the
   weights, that is a new read path, not a re-grant.
7. **Enforcement of `private_plan_access` / `location_plan_join`** (A13): which join seams gate
   on them is a Trips/Events product decision.
8. **The four `?? 50` consumers** (A17): whether a user with no profile passes a
   `trust_score_min` gate is the Events owner's call; today they do, on a constant.
9. **Whether stamp awards should emit trust evidence** (A6): `STAMP_VERIFIED` exists at +3; the
   live award engine emits nothing. Passport-owned; the exact call is written out in
   [trust-unproduced-vocabulary.md](trust-unproduced-vocabulary.md) §3.2.
10. **The six unproduced types that are product questions, not missing code** (from the
    per-type classification, same doc §2): which string wins for the appeal counter-event
    (`appeal_approved` vs the declared `appeal_approved_reversal`; recommended: declared) and
    for the attendee no-show (`event_no_show` moderate vs declared `event_attendee_no_show`
    minor — severity has **no** routing consequence today; the 48 h dedup does); whether an
    upheld-but-not-removed post report charges `pulse_post_reported` and how it defers to
    `content_removed`; which response, on which surface, at which threshold is "prompt"; whether
    the Locate-Friends circle is the "travel circle" and who its join credits; whether an
    admin-confirmed impossible-speed finding **is** `fake_gps_confirmed` (and if so, that
    `confirmEvent` must not also apply the `gps_*` cap).
11. **Two events surfaces cannot reach `started`.** No code path sets `events.state='started'`
    (every writer enumerated in the same doc, row 2), so host no-show marking, attendance
    confirmation and completion are unreachable through the API for any event created through
    it; 96 of 97 open events in production are past their start. Events-owned; it is the reason
    the *existing* `event_no_show` emitter has never fired, not merely a vocabulary mismatch.

---

## 6. What this pass built, and the proof

All in Trust-owned files. Nothing a user sees changes; no flag was flipped or added.

| Repair | Files (`file:line`) | Test | Hand-revert result |
|---|---|---|---|
| C5 — pending events reach the review queue; `GET /admin/trust/events/pending` | `services/trust/TrustEventService.ts:309-312, 330-362`; `routes/trust-admin.ts:129-147` | `trustCensusRepairs.test.ts` §1, §2 | R1 (skip queue insert): **16/18, fail 2**. R2 (route removed): **16/18, fail 2**. |
| C13 — cap map keys on `gps_coordinate_jump` | `services/trust/TrustCapService.ts:170-186` | §3 | R3: **17/18, fail 1** |
| C17 — scheduler expires restrictions; `expireOldRestrictions` reads `error` | `lib/trustMaintenanceScheduler.ts:53, 95, 268, 308-318, 367, 387, 394`; `services/trust/TrustRestrictionService.ts:250-287` | §4 | R4a (step skipped): **17/18, fail 1**. R4b (error ignored): **17/18, fail 1**. |
| C27 — settings bounds | `routes/trust-admin.ts:43-94, 414-415` | §5 | R5 (bounds bypassed): **16/18, fail 2** |
| A3 — evidence behind the score (migration 2371) | `services/trust/TrustScoreService.ts:233-258, 299, 326-341, 348-349, 390-401`; `migrations/2371_trust_profiles_evidence.sql`; `db/rollback/2026-09-07-2371-trust-profiles-evidence-rollback.sql` | §6 | R6a (evidence not persisted): **16/18, fail 2**. R6b (not exposed): **17/18, fail 1**. |
| A8 — trust tables service-role-only (migration 2370) | `migrations/2370_trust_tables_privileges.sql`; `db/rollback/2026-09-07-2370-trust-tables-privileges-rollback.sql` | §7 | R7 (TRUNCATE re-granted): **17/18, fail 1** |
| Cross-emitter double-charge (second pass, classification lane) — one report reaching both `hide-content` and `resolve {upheld}`, either order; two reports on one post; a message report hidden then upheld | `src/test/trustEmitterWiring.test.ts` §6 (4 tests; suite 24 → 28) | `trustEmitterWiring.test.ts` §6 | R1 (resolve emits for post targets too — the shape of a naive `pulse_post_reported` wiring, one-line edit to `routes/admin.ts:2300#if (parsed.data.upheld === true && targetType === "message" && auditR.audit === "recorded"`, restored): **25/28, fail 3**. R3 (`isDuplicate` always `"new"`, Trust-owned): **23/28, fail 5**. Baseline and final 28/28, exit 0. |

Every revert was made against a pristine copy, the suite run under `timeout 300`, the file
restored and the restore verified with `diff -q` (all seven files: "restored"). Baseline and
final: 18/18, exit 0.

**Applied to portava-ci** (`supabase_migrations.schema_migrations`: `20260907103227
2370_trust_tables_privileges`, `20260907103233 2371_trust_profiles_evidence`). Verified after
apply: grants on all seven tables are exactly `service_role: DELETE/INSERT/SELECT/UPDATE`;
5 policies retained; `evidence_weight numeric NULL`, `evidence_count integer NULL`. **Not applied
to production.**

**Gates.** `pnpm typecheck` exit 0. `pnpm typecheck:tests` 880 diagnostics / 118 files,
baseline unchanged. `check:test-registration` exit 0 (752 registered). `check:migration-prefixes`,
`silent-supabase-writes`, `not-null-writes`, `route-auth-gate`, `async-handlers`,
`schema-references`, `enum-literals`, `writerless-reads`, `flag-polarity`, `test-runner-flags`:
all exit 0. `check:write-path-columns` and `check:migration-ledger` refuse to run here (live-DB
guard, no `KNOWN_PROD_PROJECT_REF`) — environmental, not a finding. `check:guard-coverage` exit 1
on `src/test/tripCrewRlsMembershipConvergence.test.ts`, a sibling's Trips file, not touched here.

**Full suite:** **pending.** Four sibling agents were writing to this tree while this pass ran, one of them mid-hand-revert, so a full-suite result taken here could not be attributed; the coordinator runs the one authoritative suite once the tree is quiescent and records it. Every suite that covers the edited files was run directly and judged by exit code: `trustCensusRepairs.test.ts` exit 0; `trust.test.ts`, `trust-integration.test.ts`, `trustAsymmetryAndMaintenance.test.ts`, `trustAttendanceVocabulary.test.ts`, `trustMutualRings.test.ts`, `trustAdminAuditInsertSchemaDrift.test.ts`, `passportTrustConsistency.test.ts`, `intelScopedTrustApply.test.ts`, `passportProjection.test.ts`, `passportConsumerAdoption.test.ts` together exit 0.

**Built, wired to nothing (not counted, listed so nobody rediscovers them):**
`TrustAdminService.adminOverrideScore` / `adminRemoveOverride` / `getOpenReviews`,
`TrustRestrictionService.liftRestrictionsByType`, `trustMaintenanceScheduler.getTrustMaintenanceStatus`.

---

## 7. What could not be established

1. **Why August's three non-official posts produced no `pulse_post_created` event when July's
   four did.** `artifacts/api-server/src/routes/posts.ts:1021-1030` is reached for every post created through that route
   (no early return between the insert at `:773` and the emit; the response is sent at `:951`; corrected 2026-12-30: there are early returns today, for a repeated request (`artifacts/api-server/src/routes/posts.ts:782#if (replayed) { await answerReplay(data); return; }`), for a post removed because its media could not be attached (`artifacts/api-server/src/routes/posts.ts:783#if (!rowsWrite.ok)`) and for a post undone because its links could not be saved (`artifacts/api-server/src/routes/posts.ts:898#await undoUnlinkedPost(`));
   the only other `posts` inserters are `artifacts/api-server/src/routes/hiddenGems.ts:1072` (gem posts; all six gems are
   from June) and `artifacts/api-server/src/routes/adminPortavaPosts.ts:139` (official; correctly silent). (corrected 2026-12-30: this grep missed one more create path, `artifacts/api-server/src/routes/postcards.ts:370-371#.from('posts')`; that file calls no `recordTrustEvent`, so it may explain them, which is not checked.) Production's
   `trust_events` has no NOT NULL trap and no trigger (checked). Either a create path this grep
   did not find, or a write rejected and logged by the `unhandledRejection` backstop. **The API
   logs for August 2026 settle it; the database cannot.** Recorded under A6 as part of the
   emitter finding, not as a separate CANNOT-VERIFY row, because A6 is already `W` on the
   stamp evidence alone.
2. **Which commit production is running.** The scheduler's behaviour proves the deployed build
   includes `lib/trustMaintenanceScheduler.ts`; it does not prove it includes anything later.
   Nothing here depends on that.

---

## 8. Every lead in the brief, measured

| Lead | Result |
|---|---|
| `trust_engine_enabled` is FALSE in production | **FALSE.** TRUE since 2026-07-17 (§0). |
| `trust_profiles` is empty | **FALSE.** 2 rows; 56 of 58 users have none. |
| Four new Passport endpoints (`cd3bd326`) ship trust through `discovery_card` | **FALSE.** `cd3bd326` is a one-line test edit. Two of the four (Discovery search, Compass) use `discovery_card`; Telegraph and Safety variants carry no trust. `discovery_card` never carried domains, so the "Established" defect never reached it (§4). |
| `trips.ts` / `rentABuddy.ts` inherit the constant-50 defect | Trips: **TRUE** (`trustDomains`). Rent-a-Buddy: **FALSE** — the buddy variant has no domains and `computeTrustScore` yields `score: null` / "New Traveler". |
| Writerless-read pattern in a Trust service | **Not found.** Every table has a live writer; four have writers no production event has reached (§3). |
| Gaming / Cap / Restriction / Recovery built but never invoked | Gaming: **runs every 6 h on empty inputs.** Cap: **never invoked** (needs an admin confirm; 0 ever). Restriction: **read every request, never written.** Recovery: runs. (§3) |
| `trustMaintenanceScheduler` registered and fires | **TRUE, with production evidence** (§2 C25). |
| (second pass) Nine of the 13 unproduced types have "no triggering action anywhere" | **FALSE for three** (`plan_no_show` — owner override `routes/geofence.ts:1165#no_show`, on the owner-gated `POST /trips/:tripId/geofence/attendance/:userId/override` (`routes/geofence.ts:1059`, gate `routes/geofence.ts:1092`); `host_positive_review` / `host_negative_review` — `routes/reviews.ts:209`), **partly for four** (raw signal, no adjudication), **TRUE for two** (`event_host_no_show`, `plan_late_cancel`). [trust-unproduced-vocabulary.md](trust-unproduced-vocabulary.md) §0. |
| (second pass) `plan_attendance_events` is read/written by four files | `routes/geofence.ts:155` writes; `routes/admin.ts:624#.from("plan_attendance_events")` and `TrustGamingDetectionService.ts:329#.from("plan_attendance_events")` read; `lib/crowdFlowProducer.ts` names it in comments only (`:155`, `:366`). 0 rows in production. |

---

*The full-suite verdict for this branch is recorded by the coordinator, not here.*


---

## 10. Re-census — 2026-09-08, HEAD `7bca4b0d`

Paths relative to `artifacts/api-server/src/`. Same denominator (52), same rule,
same buckets. **Every row below was re-derived by opening the file at this
commit.** Rows not restated keep the verdict the body left them with.

| Field | Value |
| --- | --- |
| `head_commit` | `a97bfdac0` — RE-DECLARED 2026-09-16 by **§20**, replacing `1fe72289b`. A MEASUREMENT by an independent reviewer, not a field edit. §20 re-derived every Trust claim resting on the counted files that changed in the acknowledged range: four of the five (`routes/messaging.ts`, `routes/discovery.ts`, `routes/tripCrewLocation.ts`, `routes/profile.ts`) had each falsifiable claim re-checked at BOTH commits and all held, and the fifth (`routes/discoverySearch.ts`) is covered by the same five-hunk enumeration §13 of census-input-intelligence gives. **NO Trust verdict moves** — A12, TV-P2, TV-5b, TV-0e/TV-2c and TRV2-08 were all re-derived and all stand. §20 also records two ACCOUNTING CORRECTIONS that move nothing: §12/§14.6 score `routes/discovery.ts` at "4 `date_of_birth` reads" when the true count is **zero**, at this commit and at `1fe72289b` alike (TV-5b is unaffected — its load-bearing column, `loadTravelerIdentity: 0`, is confirmed 0 at both); and census-telegraph §27.5's two false statements about `routes/profile.ts` are corrected here, in §20.2, because this is the census that watches that file. The acknowledgement written against `1fe72289b` is SPENT and has been moved to the `retired` array; zero counted files have changed between `a97bfdac0` and HEAD, so no replacement entry is written. It does **not** re-certify the other rows. The previous declaration read: `1fe72289b` — RE-DECLARED 2026-09-15 at the squash merge of PR #482. The previous value was `f9d0b9a07`, a commit on the pre-merge branch. **The squash made it an orphan**: it still exists in a clone that fetched the branch, but it is on no line of history leading to `main`, and `check:census-freshness` refuses an orphan because the check would pass locally and fail in a fresh clone. Nothing about this census was re-measured and NO verdict moves — `1fe72289b` is the commit its previous declaration's tree became, so zero counted files have changed since it. The prior declaration and its reasoning follow. — RE-DECLARED 2026-09-13 by **§13**, which built phase V-7 (TV-7a, TV-7b) and moved both rows to `C`; §12's citations into `routes/verification.ts` and `routes/admin.ts` are unaffected. The previous declaration read: `983cfaf75` — RE-DECLARED 2026-09-13 by **§12**, replacing `3ca68cb06`. §12 re-measured the whole census against the verified-foundation plan and the v2 upgrade, corrected the denominator from 52 to 93, re-executed nine of the fifty `C` rows and both `W` rows, and repaired four rows in `routes/verification.ts` and `routes/admin.ts` — so the declaration moves to the commit those repairs landed in, and every §12 citation into those two files is post-repair. The 52 original verdicts are unchanged; see §12.8 for what was re-executed and §12.2 for the arithmetic. The previous declaration read: `3ca68cb06` — RE-DECLARED 2026-09-13 by §5, replacing `42aeac38`. §5 re-executed **all six** of the rows this census could not previously be parsed on (A3, A8, C5, C13, C17, C27) and both remaining BUILT-BUT-WRONG rows at this commit, and edited no Trust source file. It does **not** certify the other 44 `C` rows. The previous declaration read: `42aeac38` — RE-DECLARED 2026-09-09 from `7bca4b0d0e19d29ea0a96982f74b35d26402fa52`, the working-tree commit that addendum was measured at. The move is a measurement, not a judgement: `git diff --name-only 7bca4b0d 42aeac38` over this census's 15 scoped paths returns **0 files**, so all 52 verdicts are exactly as true at one as at the other. It was necessary because `7bca4b0d` is PRE-SQUASH — this repository squash-merges, so it is an ancestor of nothing, is on no remote branch, and `check:census-freshness` could resolve it only on the clone that wrote it (`CENSUS_HEAD_COMMITS_UNREACHABLE_IN_CI`). `42aeac38` is #476's squash, where this document's content reached `main`. |
| `generated_at` | 2026-09-08 |
| **Denominator (testable requirements)** | **52** |
| Scanned | `services/trust/` (8 services), `lib/trustScore.ts`, `lib/trustMaintenanceScheduler.ts`, `routes/trust-admin.ts`, plus every file the eight open rows named: `routes/events.ts`, `routes/pulse.ts`, `routes/rentABuddyMarketplace.ts`, `routes/admin.ts`, `routes/trips.ts`, `routes/tripCrewLocation.ts`, `compass/*`, `services/ranking/CreatorActivityScoreService.ts`, `services/passport/*`, `services/hiddenGems/*` |

### Verdict changes

| id | Was | Now | Evidence at this commit |
| --- | --- | --- | --- |
| A13 | W | **C** | Both unenforced restriction types are gated at the point that means JOINING. `private_plan_access` on `POST /trips/:tripId/accept-invite` (`routes/trips.ts`), and **only when the trip's visibility is `private` or `invite`** — a public trip is not a private plan. `location_plan_join` on `POST /trips/:tripId/crew/live-share/start` (`routes/tripCrewLocation.ts`), on START and deliberately not on STOP: a restricted user must always be able to stop broadcasting. Neither carries a `fail_closed` branch, which is correct rather than missing — `getRestrictionState` fails OPEN for both types by design, so both booleans are `true` on an unreadable read and neither gate can fire on one. Pinned by `test/trustRestrictionEnforcement.test.ts`, mutation-proven on both gates. |
| A17 | W | **C** | Zero direct reads of `trust_profiles` / `trust_caps` / `trust_restrictions` outside `services/trust`, enforced by `check:trust-table-ownership` (724 files scanned, 21 reads inside the service, 3 files owned elsewhere with a written reason, 0 violations). Three of the eleven could not have complied with the API the service offered, so the seam was widened rather than the rule waived: `getDisplayTrustScores` (batch), `listRestrictionsForAudit` (rows, not booleans), `getActiveCapsResult` (fail-closed caps). All three replaced reads that FAILED OPEN, and two of those substituted the neutral 50 for every user in a feed. |
| C11 | W | **C** | `getTrustProfileResult` (three-state) is the read at every consumer. The admin dossier REFUSES with `degraded_unavailable` rather than showing a moderator a user with no trust profile; `getSafeTrustSummary` and `getPublicTrustBadge` already carried `profileUnavailable`; `computeTrustScore` and `buildTrustSummary` set `degraded` from their own three-state read. `getDisplayTrustScore` keeps `number \| null` — both callers establish the state separately — and now LOGS the unreadable case, which previously passed through silently. Its docblock promised "never a fabricated number" while an unreadable table produced the "New Traveler" label; it now names which of the two states `null` means. |
| C15 | W | **C** | `routes/admin.ts` names no Trust table in executable code. The read goes through `listRestrictionsForAudit`, which was added because the enforcement seam answers in booleans and an admin dossier needs the row — id, reason, created_at. It refuses rather than returning an empty list, because an unreadable EXCLUSION table rendered as a clean record invites lifting a sanction that is still in force. |
| C18 | W | **C** | `getRecoveryStatus` returns `overallProgress: null` for a user with no profile, not the constant 50 — 50 is exactly a value a real measurement can hold, which made the fabrication indistinguishable from a reading. The `profileUnavailable` flag matches the shape `SafeTrustSummary` and `PublicTrustBadge` already use. The probation read beside it had an unbound error and asserted "not on probation" about a table nobody could read; it is bound. |
| C32 | W | **C** | `TRUST_EVENT_TYPES` is a contract, held by `check:trust-event-vocabulary`: 50 declared types, 36 emitted, 27 emitter sites compared against their declaration, **0 divergent, 0 undeclared**. Nineteen types were emitted and undeclared and are now declared with the values their emitters actually pass. One was actively FALSE — `gem_verified_by_guide` awarded 5 against a declared 4, so a guide's trust moved by a number the vocabulary denied — and that emitter now reads the constant. Fourteen declared-but-unemitted types each carry a written reason. |

### Rows that did NOT move, and why

| id | Stays | Why |
| --- | --- | --- |
| A6 | W | **The code gap is closed; the row is not.** Both emitters the body named now exist and are tested — `StampAwardEngine` calls `recordStampVerifiedTrustEvent` on every fresh award (pinned by `test/trustStampVerified.test.ts`, `test/trustEmissionChain.test.ts`, `test/trustChainEndToEnd.test.ts`), and `routes/posts.ts` emits `pulse_post_created`. But A6's requirement is *"Live evidence actually reaches the ledger from the surfaces that generate it (the first hop of A5, **measured in production**)"*, and **the branch carrying those emitters MERGED to main on 2026-09-09** (`StampAwardEngine.ts:23,796` on `origin/main` calls `recordStampVerifiedTrustEvent`), which moves the remainder by exactly one step and no further: MERGED IS NOT DEPLOYED. The row is defined as a production measurement, so no amount of code closes it: it needs a deploy and then a stamp. It is the one row in this census that is genuinely deployment-gated **by its own wording**. **Measured 2026-09-08, read-only against production — and A6 is now PARTLY measured rather than wholly unmeasurable.** `trust_engine_enabled` is TRUE (since 2026-07-17) and the ledger is not empty: 5 rows, `pulse_post_created` ×4 and `first_event_joined` ×1, last on 2026-08-16, against 2 `trust_profiles` and 58 profile rows. So **two surfaces demonstrably reach the ledger in production and the first hop of A5 is real for them**; the STAMP hop is not, because `recordStampVerifiedTrustEvent`, though now on main, has not reached the production runtime — the production `trust_events` ledger measured 2026-09-08 still carries no `stamp_verified` row, and merging does not write one. Two caveats that stop this from closing the row: the traffic is TEST ACCOUNTS (Portava has not launched — see the standing note in `truth-percentage-without-deployment.md`), so it measures that the wiring carries an event, not that live evidence flows; and 2 of 50 declared event types have ever been emitted. Stays **W**, with a smaller and better-specified remainder. |
| C22 | W | **OWNER DECISION, not work.** `adminOverrideScore` creates a CEILING, then `recalculateTrustScore` recomputes from events — so an override ABOVE the event-derived score does not hold and only downward overrides stick. `trust_caps` has no floor. The question is whether "override" means **pin** (the admin's number wins until lifted) or **cap** (the admin sets a maximum and events move it below). Both are defensible and they are different products: a pin lets an admin grant standing, a cap only lets them withhold it. Building either without the decision would be taking it. Unwired to any route, so nothing live turns on it today. |

### Recomputed headline — HEAD `7bca4b0d`

Same 52 denominator, same counting rule. Six rows move `W → C`; nothing moves
into or out of `N`.

| Measure | Body (`507f8427`) | Now (`7bca4b0d`) |
| --- | --- | --- |
| BUILT-AND-CORRECT | 44 | **50** |
| BUILT-BUT-WRONG | 8 | **2** |
| NOT-BUILT | 0 | **0** |
| CANNOT-VERIFY | 0 | **0** |
| Sum | 52 | **52** |
| CONSTRUCTED% | 100 % | **100 %** |
| CORRECT% | 84.6 % | **96.2 %** (50/52) |

**Two rows remain, and neither is buildable here.** A6 is defined as a production
measurement; C22 is an owner decision about what the word "override" means. Trust
is at **96.2 %**, which is the ceiling available without a deploy and without an
owner.

**Re-checked 2026-09-09, after the merge.** The branch that carried A6's emitters
is on `main`, so the one thing that changed is which sentence blocks the row: it
is no longer "unmerged", it is "not deployed". Nothing else about this headline
moved — no trust-scoped file has changed since `7bca4b0d`
(`check:census-freshness`: 0 stale), and the addendum's own re-reads confirm
`recordStampVerifiedTrustEvent` at `StampAwardEngine.ts:23,796` on `origin/main`
and both guards registered in `package.json:55-56` there. **96.2 % is still the
engineering ceiling, and merging did not raise it** — which is the point of
keeping BUILT, MERGED and DEPLOYED as three separate words.

Three new guards hold what closed: `check:trust-table-ownership`,
`check:trust-event-vocabulary`, and `test/trustRestrictionEnforcement.test.ts`.
All three were mutation-proven, and two of them caught a defect in themselves on
the first run — the ownership guard rejected an allowlist entry I had just
written for a file that did not need one, and the enforcement test passed a
mutation because it was matching a COMMENT rather than the gate.

---

## 5. The correctness pass, 2026-09-13 — six rows this document had already earned, and could not be read

*Re-measured at `3ca68cb06`, declared as `head_commit` at the top of this file. No Trust source file
was edited by this pass; every row below was RE-EXECUTED, not rewritten.*

### 5.0 The gap was arithmetic, and it had two causes

This document's §4 recount claims **50 / 2 over 52**. `check:census-integrity` read
**44 C / 5 W over 49** — a 6-point correctness difference between what the census says about itself
and what the only machine that reads it could see. Neither number was a lie; the document could not
be parsed.

| cause | rows | effect on the parsed figure |
|---|---|---|
| Six verdict cells written as `**W → C**` or `**NB → C**` — an as-found/now pair in one cell, which `verdictOf` refuses because the WHOLE cell must be one token | A3 · A8 · C5 · C13 · C17 · C27 | six `C` rows in **no** bucket and **no** denominator |
| Three cells in §2.B whose first token is a PASSPORT id (`P45`, `P50`, `P154`), in a table whose own first line reads *"Not counted here"* | P45 · P50 · P154 | three `W` rows added to **this** census's totals, and double-counted with census-passport |

The first is the exact defect `census-compass.md` §10.1 found in itself and fixed by restating the
cells; this is the same fix on the same parser. The second is worse than unreadable — it was
**wrong in the direction that flatters nobody**: it inflated Trust's BUILT-BUT-WRONG count by three
rows that belong to another document, so both censuses were charged for the same three
requirements. Fixed in §2.B by spelling out the owning census, which makes the cell unparseable as a
Trust id — the truthful shape, since census-passport counts them and this table explicitly does not.

**Nothing about the tree changed. The document now says to a machine what it already said to a
reader.**

### 5.1 The six rows, restated in a cell the tallier can read — each RE-EXECUTED first

No verdict changes. The `was` column reproduces the cell this document carried; the `now` column is
the same verdict in a parseable shape; the reason names the line that was opened to confirm it is
still true at `3ca68cb06`, because a restatement that is not re-executed is just a reformat.

| id | was | now | re-executed at this commit |
|---|---|---|---|
| A3 | `NB → C` | C | `artifacts/api-server/src/services/trust/TrustScoreService.ts:506#export function measureEvidence` still computes the decayed evidence weight and count, and `artifacts/api-server/src/services/trust/TrustScoreService.ts:698#.update({ evidence_weight: evidence.weight, evidence_count: evidence.count })` still persists both. The migration that holds the columns is present at `artifacts/api-server/src/migrations/2371_trust_profiles_evidence.sql:1#-- 2371_trust_profiles_evidence.sql`. NULL still means not measured, 0 still means measured empty. |
| A8 | `W → C` | C | `artifacts/api-server/src/migrations/2370_trust_tables_privileges.sql:1#-- 2370_trust_tables_privileges.sql` is in the tree and still carries the REVOKE-then-grant-service_role shape with the RAISE-on-residue postcondition. **The row's caveat is unchanged and matters more than the verdict: applied to CI, NOT to production** — this pass made no production read and no production change, so A8's `C` is a statement about the migration, not about the live grants. |
| C5 | `W → C` | C | `artifacts/api-server/src/services/trust/TrustEventService.ts:394#async function queueEventForReview` still writes the open `event_review` row, called on the pending-review path, and the admin queue that reads it is still routed at `artifacts/api-server/src/routes/trust-admin.ts:162#router.get("/admin/trust/events/pending", async (req, res) => {`. |
| C13 | `W → C` | C | The cap table still keys on the type the emitter actually writes: `artifacts/api-server/src/services/trust/TrustCapService.ts:352#gps_coordinate_jump:       [{ category: "location_honesty", ceiling: 55, reasonCode: "coordinate_jump",      expiresInDays: 7  }],`. The residual owner decision on unproduced ceilings is unchanged and stays in §5's list. |
| C17 | `W → C` | C | `artifacts/api-server/src/services/trust/TrustRestrictionService.ts:396#export async function expireOldRestrictions(` still binds its own error — and now reports a failed sweep as `failed`, distinct from lifting nothing — and it still has the caller it lacked: `lib/trustMaintenanceScheduler.ts:679#const sweep = await expireOldRestrictions(db);`. |
| C27 | `W → C` | C | `artifacts/api-server/src/routes/trust-admin.ts:87#const SETTING_BOUNDS: Record<string, SettingBound> = {` still bounds each key structurally and `artifacts/api-server/src/routes/trust-admin.ts:104#export function trustSettingRejection(key: string, value: unknown): string` still rejects a value outside it before the write. |

Executed alongside them, because two rows in this census rest on guards rather than on lines:
`pnpm -s check:trust-table-ownership` → *"891 source file(s) scanned; 21 read(s) inside services/trust;
3 file(s) owned elsewhere with a written reason; **0 violation(s)**"*, which is A17's whole claim and
is also why `census-compass.md` CTR-01 moved W→C in the same pass — that census was still grading
Compass on three direct trust reads the seam had already absorbed.

### 5.2 The two BUILT-BUT-WRONG rows, grouped

| group | rows | which |
|---|---|---|
| **(a) logic wrong in code this pass owns** | **0** | — |
| **(b) logic right, nothing reaches it** | **0** | — |
| **(c) capped by a deployment** | **1** | A6 |
| **(d) needs a decision nobody has made** | **1** | C22 |

**Neither is engineering, and §4 already said so.** A6 is *defined* as a production measurement —
the emitters are on `main`, the production `trust_events` ledger measured 2026-09-08 still carries no
`stamp_verified` row, and merging does not write one. C22 asks whether `adminOverrideScore` means
**pin** or **cap**; both are defensible, they are different products, and building either would be
taking the decision. This pass made **no production read**, so A6's remainder is unchanged in every
particular, including its date.

**Trust's ceiling without a deploy and without an owner is 50 / 52, and it is now the number the
tooling reports as well as the number the document claims.** That is the entire content of this
section: no code, no verdict, one arithmetic reconciliation.

### 5.3 Restated headline

> **Trust, at `3ca68cb06`: 52 requirements · 50 BUILT-AND-CORRECT · 2 BUILT-BUT-WRONG · 0 NOT-BUILT ·
> 0 CANNOT-VERIFY → CONSTRUCTED 52 / 52 = 100 % · CORRECT 50 / 52 = 96.2 %.** Unchanged from §4's
> recount, which was right all along; what changed is that `check:census-integrity` can now read it,
> and that three census-passport rows stopped being counted twice across the corpus. The gap between
> CONSTRUCTED and CORRECT is **3.8 points**: one deployment and one word.

| BUILT-AND-CORRECT | **50** |
|---|---|
| BUILT-BUT-WRONG | **2** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **0** |

## 11. D-OVERRIDE pinned — the decision now costs an assertion, and the comment was lying

| | |
|---|---|
| **Measured at** | `6d4fd1a06`. `head_commit` is **not** moved: this section re-reads one function and its tests, not 52 rows. |

### 11.1 C22 stays W, and it is still an owner decision

Nothing here answers whether an admin override should mean **pin** (the admin's
number wins until lifted) or **cap** (the admin sets a maximum and events move
the score beneath it). That is D-OVERRIDE and it is not a lane's to take. What
this section does is stop the current answer from being an accident.

C22's existing verdict and reasoning are confirmed, including the part that caps
it: `adminOverrideScore` is **not reachable from any route**. `grep` across
`src/routes/` and `src/server/` returns no importer.

**A naming trap, found while checking that and worth one sentence so the next
reader does not repeat it:** `routes/trust-admin.ts` DOES expose
`POST /admin/trust/users/:userId/cap/override` — and it does the OPPOSITE of what
its path says. It calls `liftCap`, audits the action as `lift_cap`, and sets no
score. A reader grepping for "override" finds a live admin endpoint and could
reasonably conclude C22 is wired. It is not.

### 11.2 The finding is sharper than "an upward override does not persist"

The previous statement was that `recalculateTrustScore` recomputes from events,
"so an override ABOVE the event-derived score does not hold". Measured, it is
worse than that: **the upward override never lands at all.**

`adminOverrideScore` creates the cap, upserts `trust_profiles` directly under a
comment saying "for immediate effect", and then, **on its own last line before
the audit write**, awaits `recalculateTrustScore`. That recomputation overwrites
the upsert before the function returns. There is no window — not even a
transient one — in which the admin's number is the stored value. The admin gets
`{ ok: true }`, an audit row saying `score_override`, and no change.

The ceiling itself is
`artifacts/api-server/src/services/trust/TrustScoreService.ts:540#if (caps[cat] !== undefined && capped > caps[cat]) {`
— a strict one-directional clamp — and `trust_caps` carries only
`ceiling_score`, with no floor column anywhere.

### 11.3 What now holds the answer in place

Three tests in `src/test/trust-integration.test.ts`, under
`D-OVERRIDE: adminOverrideScore caps, and a cap only binds downward`: a downward
override binds; an upward override is absent from `trust_profiles` immediately
after the call AND after any later recalculation; and the cap row stores the
override as `ceiling_score` with no floor-shaped key. Whichever way D-OVERRIDE is
decided, **changing the behaviour must change these assertions** — which is the
point.

Mutations, each reverted and verified byte-identical:

| # | mutation | result |
|---|---|---|
| M2 | drop the trailing `recalculateTrustScore` from `adminOverrideScore` | **RED** 60/1 |
| M3 | the cap stores `100` instead of the override value | **RED** 58/3 |
| M4 | `score > caps[cat]` → `score !== caps[cat]` (a PIN — the D-OVERRIDE alternative) | **RED** 60/1 |
| M1 | `loadCaps` folds with `Math.max` instead of `Math.min` | **GREEN — reported, not buried** |

**M1 stayed green and that is stated rather than hidden.** It is an EQUIVALENT
mutation under these fixtures, not a hole in the pin: that fold only runs when a
category carries TWO active caps (`cur !== undefined`), and every fixture here
creates one. The predicate that actually decides ceiling-versus-pin is
`:318`, and M4 mutates exactly it and goes red. A second-cap fixture would make
M1 bite too, and is not written here because no row grades multi-cap folding.

### 11.4 The comment was false and is now accurate

`TrustAdminService.ts` said *"Set the cap at the override value to lock it in
place"*. A ceiling does not lock anything in place; it only stops a score going
above it. The existing test carried the same word in its title — *"cap override
locks score"* — so the tree asserted the misreading in two places and contradicted
it in none. Both now say what the code does, and point at D-OVERRIDE.

**No verdict moves.** C22 was W and stays W, for the reason it already gave.

---

## 12. The denominator excluded the Trust spec — 2026-09-13, `b7f137a4d`

*Measured in the worktree `claude/trust-arch-lane`, branched from `b7f137a4d` on
`claude/sweet-fermat-fmx7up`. Production (`ajrurzioarfkagpuxfnb`) was read with read-only
queries only: no migration applied anywhere, no flag flipped, no provider enabled, no backfill
run. Code work committed at `8d6ccdf05` and `983cfaf75`; every verdict below was derived by
opening the file at this commit, and the two `C` rows this pass BUILT cite the red-before and
green-after measurement.*

### 12.1 §1's opening sentence is false, and it is why this census read 96.2 %

§1 opens: *"There is no Trust spec, so no single document states what Trust must do."*
The Summary table says the same in one word: **Spec — None.**

`docs/trust/verified-foundation-plan.md` has been in this repository throughout. It is titled
*Portava Verified Foundation — Phased Plan*; it states five privacy invariants as
*"non-negotiable, encoded in schema + adapter types"*; and it specifies eight phases, `V-0`
through `V-7`, covering identity-verification routes, the client flow, report/block completion,
the moderation queue, Safety Center, age gating, provider go-live and GDPR retention. Its
companion `docs/trust/verified-foundation-README.md` maps every drop-in file to its destination.
This census mentions neither document **zero times** across 619 lines.

It is not a complete Trust *scoring* specification, and
`docs/specs/Portava_Trust_Architecture_Upgrade_v2.md` says so in its first paragraph: *"That
baseline covers verification and moderation; it is not a complete specification of the Trust
scoring model."* That is the correct, narrow reading. The incorrect reading — the one this
census made — is that Trust therefore has no spec at all, and that its denominator could be
built entirely from other surfaces' inbound clauses plus Trust's own code comments.

**The consequence is arithmetic, not rhetorical.** 96.2 % was computed over 52 requirements
that contained **no** verification obligation, **no** moderation-queue obligation, **no**
reporting obligation, **no** age-gating obligation and **no** retention obligation — and the
two rows it could not close were both outside engineering's reach (a deployment and a word).
A denominator that excludes a surface's own specification cannot be wrong about that surface;
it can only be silent. The corrected sentence is:

> **Trust has a spec for verification, moderation, reporting and safety surfaces —
> `docs/trust/verified-foundation-plan.md` — and does NOT have one for scoring. The scoring gap
> is real and is itemised in §12.7. The verification/moderation gap was never a gap in the
> subject; it was a gap in the reading.**

`cross-cutting-obligations.md`'s claim that Trust has "neither a spec nor a census" is
half-wrong in the same way and should be corrected where it is stated, not only here.

### 12.2 Corrected denominator

| | Before | After |
|---|---|---|
| Denominator | 52 | **93** |
| BUILT-AND-CORRECT | 50 | **69** |
| BUILT-BUT-WRONG | 2 | **15** |
| NOT-BUILT | 0 | **8** |
| CANNOT-VERIFY | 0 | **1** |
| CONSTRUCTED % `(C+W)/n` | 100.0 % | **90.3 %** (84/93) |
| CORRECT % `C/n` | 96.2 % | **74.2 %** (69/93) |

**The 52 are preserved, not replaced.** Every one keeps its id and its verdict; §12.8 records
the nine that were re-executed at this commit and the two caveats that measurement corrected.
41 rows are added: 35 from the verified-foundation plan (5 privacy invariants + 30 rows over
its 29 phase bullets, one bullet split) and 6 from `Portava_Trust_Architecture_Upgrade_v2.md`.
The other six TRV2 requirements are duplicates of ground already counted and add nothing —
§12.6 states the decision and the reason for all twelve, one line each.

Verdict grammar is this document's own: `C` BUILT-AND-CORRECT · `W` BUILT-BUT-WRONG ·
`NB` NOT-BUILT · `CV` CANNOT-VERIFY. **A parent requirement with several mandatory criteria
cannot be `C` unless every criterion passes**; the failing criterion is named in the cell.
Paths are relative to `artifacts/api-server/src/` unless they begin `travel-buddy-standalone/`,
`db/` or `docs/`.

### 12.3 The five privacy invariants — `TV-P1`…`TV-P5`

The plan calls these *"non-negotiable, encoded in schema + adapter types"*. Two of the five are
held by the schema; three are not.

| # | Invariant | Verdict | Evidence at `b7f137a4d` |
|---|---|---|---|
| TV-P1 | Portava never stores raw government-ID images, document numbers, or selfies — opaque provider references only | **C** | `identity_verifications` carries exactly `id, user_id, provider, provider_session_id, provider_verification_ref, status, failure_reason, is_over_18, selfie_match, document_country, verified_at, expires_at, created_at, updated_at` — read from production 2026-09-13 and identical to `db/migrations/0161_identity_verification.sql:15-46#create table if not exists identity_verifications (`. No image, document-number or selfie column exists. `VerificationResult` declares no such field (`services/identityVerification/types.ts:92-103#export interface VerificationResult {`) and `persistResult` writes only that patch (`routes/verification.ts:147-182#const patch: Record<string, unknown> = {`). **Caveat, recorded rather than waived: nothing ENFORCES this.** No guard rejects a future adapter that adds a column; the invariant is held by the current shape, not by a mechanism. |
| TV-P2 | Portava never stores date of birth — age gating stores a derived `is_over_18` boolean only | **W** | Inverted in practice. `profiles.date_of_birth` and `rent_buddy_profiles.date_of_birth` both exist in production, and **7 of 58 profiles hold a DOB** (read-only count, 2026-09-13). `lib/travelerVerification.ts:17-22#profiles.date_of_birth` states the age signal IS `profiles.date_of_birth` "with NO `dob_verified` gate", reads it at `lib/travelerVerification.ts:66#const dateOfBirth = (row["date_of_birth"] as string`, and names five other gates that read it alone (`profile.ts`, `events.ts`, `meetups.ts`, `requests.ts`, `discovery.ts`). `routes/profile.ts:608#row.date_of_birth = p.dateOfBirth;` writes it. `travel-buddy-standalone/src/components/AgeGate.tsx:34-42#function computeAge(dob: string` computes age from the DOB string client-side. Meanwhile `is_over_18` is written once (`routes/verification.ts:150#is_over_18:     result.isOver18   ?? null,`) and read by **no gate anywhere** — the only other references are the status route's SELECT list and tests. The stored value is the DOB and the dead column is the derived boolean, which is the exact reverse of the invariant. Owner decision **D-DOB** (§12.7). |
| TV-P3 | Verification rows deletable per-user for GDPR erasure without destroying moderation audit history (reports/actions use SET NULL) | **W** | Three of four criteria hold. Verification rows delete per user: `services/accountDeletion/AccountDeletionService.ts:1121-1126#const verOk = await step(steps, "delete_identity_verifications", async () => {`. **Reports** use SET NULL on all three user columns — `moderation_reports_reporter_id_fkey`, `_resolver_id_fkey`, `_subject_user_id_fkey`, each `ON DELETE SET NULL` (production, 2026-09-13; staged by `migrations/2135_deletion_blocking_fks.sql:129-140#-- ── 2. moderation_reports.reporter_id — nullable so its SET NULL can fire ──`). **ACTIONS do not.** `moderation_actions_target_user_id_fkey` is `ON DELETE CASCADE`, so erasing the subject destroys every enforcement record about them — the opposite of "without destroying moderation audit history" — and `moderation_actions_performed_by_fkey` is plain NO ACTION, which BLOCKS erasing a moderator rather than nulling them. `migrations/2138_profiles_fk_convergence_prep.sql:103#('moderation_actions','performed_by','SETNULL'),` lists `('moderation_actions','performed_by','SETNULL')` as intended; production has not converged. Owner decision **D-MODACTION-FK**. |
| TV-P4 | The mock provider is refused in production by the factory | **C** | `services/identityVerification/providers.ts:223#if (name === 'mock') {` throws `IDENTITY_PROVIDER=mock is not allowed in production` when `NODE_ENV === 'production'`, before returning the adapter. `services/identityVerification/readiness.ts:115#if (provider === "mock") {` reports the same fact without throwing, for callers that need to ask rather than act. Re-executed as an assertion at this commit: `test/verificationWebhookProviderUnavailable.test.ts` test 1 is a premise test that the factory really does throw, so the three tests below it cannot pass vacuously. |
| TV-P5 | Webhooks are signature-verified in every real adapter; an unverified webhook throws, never silently accepts | **W** | Two criteria; one now passes, one is not written. **Signature verification: absent.** There is no real adapter — `providers.ts:99#const stripeProvider: IdentityVerificationProvider = {` (Stripe) and `providers.ts:131#const personaProvider: IdentityVerificationProvider = {` (Persona) throw "not configured" from every method including `handleWebhook`, so no signature is ever checked. The contract is declared (`services/identityVerification/types.ts:122-126#* Verify + normalize an incoming webhook. Returns null for events we`, "MUST throw on signature failure") and the route honours a throw with 400 (`routes/verification.ts:372#res.status(400).json({ error: "invalid_signature", message: "Webhook signature verificatio`), but the verifying code does not exist. Grading this vacuously true because "every real adapter" quantifies over an empty set would be weakening the requirement; V-6 lists "webhook signature verification" as outstanding agent work and TV-6b carries it. **"Never silently accepts": BUILT THIS PASS.** `webhookHandler` answered **200** when the factory threw, under the comment "provider not configured; treat as irrelevant" — and that throw is the NORMAL production behaviour of the default `IDENTITY_PROVIDER=mock`, i.e. TV-P4's own mechanism. So the rule keeping the mock out of production was also making the public webhook endpoint accept every real event, write nothing, log nothing and tell the provider it was handled. Now 503 with the error bound and logged (`routes/verification.ts:357#res.sendStatus(503);`), matching the persist branch below it; 400 deliberately not reused, because that means "your signature failed" and would send an operator to the wrong system. RED 2 pass/3 fail → GREEN 5/5 (`test/verificationWebhookProviderUnavailable.test.ts`), with a control proving an event the adapter deliberately ignores is still answered 200. |

### 12.4 Phases V-0 … V-7 — `TV-0a`…`TV-7c`

**V-0 is marked `[x]` DONE with five checked boxes. The framing document is explicit that "a
historical 'done' label is a claim to verify, not evidence of current completion", so each box
was opened.** Three of the five are true, one is partly true, and one names a file that does
not exist anywhere in this repository.

| # | Obligation | Verdict | Evidence at `b7f137a4d` |
|---|---|---|---|
| TV-0a | `[x]` Schema: `identity_verifications`, `moderation_reports`, `moderation_actions`, profile `verification_level` + `verified_at` (`0161_identity_verification.sql`) | **W** | All four objects exist in production — but not from that file, and one of them has the wrong shape. `db/migrations/0161_identity_verification.sql` is a drop-in that was **never added to the applied migration set**: `migrations/` holds 528 files and not one mentions `identity_verifications`. The table reached production through `baseline/20260819_baseline_structure.sql:6788#CREATE TABLE public.identity_verifications (`; `moderation_reports` through `artifacts/api-server/src/migrations/0176_moderation_reports.sql:15-28`, whose own header records that the UI wave shipped the route with no migration; `moderation_actions` from a pre-baseline root. **And `moderation_actions` is not the table 0161 describes.** Production columns are `id, target_user_id, action_type, reason, performed_by, created_at, metadata` — **no `report_id`** and **no `expires_at`** (read 2026-09-13). 0161 declares both. So V-4's "suspend with expiry" and the report→action link are not expressible in the live columns; `lib/moderationAudit.ts:46-48#// metadata jsonb (0164)` records the workaround in its own comment ("the only place the content item and the originating report can be recorded; there are no columns for either"). Owner decision **D-MODACTION-SHAPE**. The profile field also landed with a CHECK constraint that rejects the values the service writes — TV-1c. |
| TV-0b | `[x]` Provider adapter interface + normalized status model (`types.ts`) | **C** | `services/identityVerification/types.ts:17-136#export type VerificationProviderName = 'mock'`: `VerificationProviderName`, `NormalizedVerificationStatus` (7 values, matching the live CHECK on `identity_verifications.status`), `NormalizedFailureReason` (6), `IdentityVerificationProvider` with all four methods, `toVerificationLevel` at `services/identityVerification/types.ts:139-144#export function toVerificationLevel(`. Re-exported for in-package use at `services/identityVerification/index.ts:6-17#export { getIdentityProvider } from './providers.js';`. |
| TV-0c | `[x]` Working mock provider with forced-failure test hints (`mockProvider.ts`) | **C** | `services/identityVerification/mockProvider.ts:90-142#export const mockProvider: IdentityVerificationProvider = {` implements all four methods; the four hints (`approve`, `fail_document`, `fail_selfie`, `fail_underage`) resolve to the correct normalized failure reasons at `services/identityVerification/mockProvider.ts:52-87#switch (s.hint) {`. Exercised end to end, not merely present: `test/verification.test.ts` drives create → webhook → status against it. |
| TV-0d | `[x]` Stripe/Persona stubs + env-driven factory (the prod-guard criterion is counted once, at TV-P4) | **C** | `providers.ts:99#const stripeProvider: IdentityVerificationProvider = {` and `providers.ts:131#const personaProvider: IdentityVerificationProvider = {` are stubs with the full integration mapped in comments (`services/identityVerification/stripeIdentity.ts:28# *   createSession            -> POST /v1/identity/verification_sessions`, `services/identityVerification/persona.ts:14# *   createSession            -> POST /api/v1/inquiries   (+ one-time link)`); `getIdentityProvider:102-117` selects on `IDENTITY_PROVIDER` and rejects an unknown name. "Stub" here means every method throws, which is what TV-P5 and TV-6b grade; as a *stub + factory* the box is true. |
| TV-0e | `[x]` `VerifiedBadge` component (teal = ID verified, gold = ID + selfie) | **NB** | **No such file exists anywhere in the repository.** A case-insensitive search for `VerifiedBadge` returns four hits, all of them inside the two plan documents themselves (`docs/trust/verified-foundation-README.md:15#travel-buddy-standalone/src/components/VerifiedBadge.tsx`, `docs/trust/verified-foundation-README.md:27#VerifiedBadge`, `docs/trust/verified-foundation-plan.md:31#component (teal = ID verified, gold = ID + selfie)` and `docs/trust/verified-foundation-plan.md:58#beside names in: profile header, traveler cards,`). `travel-buddy-standalone/src/components/` holds `FeaturedBadge.tsx`, `OfficialBadge.tsx`, `PassportVerificationStamp.tsx`, `StampOverlayBadge.tsx` and `VerificationLevelsRail.tsx`; none of them reads `profiles.verification_level`. A `[x]` DONE box that was never true in this tree. |
| TV-1a | `POST /api/verification/session` — auth required; creates the provider session for the caller; upserts the row in `created` status; returns `redirectUrl` | **W** | Four criteria, three pass. Auth required ✓ `routes/verification.ts:193-196#router.post("/verification/session", asyncHandler(async (req, res) => {` (`requireUser` first). Creates the caller's session ✓ `routes/verification.ts:238-243#session = await provider.createSession({` (`userId: user.id`). Returns `redirectUrl` ✓ `routes/verification.ts:303-307#res.status(201).json({`, and the 23505 branch only returns a redirect for the same provider and session. A conflicting attempt receives 409 `routes/verification.ts:265-286#if ((insertError as any).code === "23505") {`. **Status ✗:** the insert writes `status: "pending"` (`routes/verification.ts:257#status:`), not `created`. Both are legal values of the live CHECK and no consumer behaves differently (`travel-buddy-standalone/app/profile/verification.tsx:41#const POLL_INTERVAL_MS = 4_000;` treats `created`/`pending`/`processing` alike), so the effect is nil — but the stated criterion is `created` and it is not met, and a parent row cannot be `C` on three of four. |
| TV-1b | `POST /api/verification/webhook` — raw-body route; passes to `provider.handleWebhook`; on a normalized result, updates the row | **C** | Raw body ✓ — mounted in `app.ts:140#app.post("/api/verification/webhook", verificationWebhookRawParser, verificationWebhookHan` with `express.raw` BEFORE the global JSON parser (`routes/verification.ts:314#export const webhookRawParser = express.raw({ type: () => true, limit: "512kb" });`), and deliberately not re-registered on the router (`routes/verification.ts:396-398#// NOTE: /verification/webhook is mounted in app.ts BEFORE the global JSON parser`). Passes the headers and raw body to the adapter ✓ `routes/verification.ts:363-366#result = await provider.handleWebhook({`. Updates the row on a normalized result ✓ `persistResult:128-132`, with the lookup-by-session error bound and rethrown at `routes/verification.ts:105#eventType: "identity_verified",` so an unreadable table cannot masquerade as an unknown session. Irrelevant events are acknowledged, not persisted ✓ `routes/verification.ts:376-379#if (!result) {`. |
| TV-1c | …and, when `verified`, sets `profiles.verification_level` via `toVerificationLevel()` and `verified_at` *(SPLIT out of V-1's webhook bullet: separately testable, separately load-bearing, and separately broken)* | **W** | The code is right and **the database rejects it.** Measured read-only on production 2026-09-13: `profiles_verification_level_check` is `CHECK ((verification_level = ANY (ARRAY['none','basic_verified','trusted_traveler','host_verified','buddy_verified'])))`. `toVerificationLevel` returns `'id_verified'` or `'id_selfie_verified'` (`services/identityVerification/types.ts:139-143#export function toVerificationLevel(`), and `applyVerifiedProfile` writes exactly that (`routes/verification.ts:68-75#const { error } = await client`). Every successful verification is a 23514. The handler binds the error and throws, `webhookHandler` returns 5xx so the provider retries — **and the retry writes the same rejected value**. No user can reach a non-`none` level, which is the column `lib/travelerVerification.ts:85-88#(typeof row["verification_level"] === "string" && row["verification_level"] !== "none")` reads as the ID signal and `routes/rentABuddyRollout.ts` gates bookings on. Open as audit **H5** since 2026-08-30 (`docs/handoff/2026-08-30-session-handoff.md:117#**H5 — verification vocabulary mismatch.**`, proved on CI there), invisible to every existing test because they all use an injected fake with no schema knowledge (`test/verification.test.ts:297#it("returns verificationLevel from profiles when set to id_verified", async () => {` asserts `id_verified` round-trips through a double that would accept any string). **Staged this pass, not applied:** `migrations/2870_profiles_verification_level_identity_vocabulary.sql` widens the CHECK additively, with `db/rollback/2026-09-13-2870-profiles-verification-level-identity-vocabulary-rollback.sql` that REFUSES to run while any identity level exists. Stays `W` because the migration is applied to no database — grading it `C` on a staged file would be the "merged is not deployed" error this census made its name on. |
| TV-1d | `GET /api/verification/status` — the caller's current verification row (poll fallback) | **C** | `routes/verification.ts:401-470#router.get("/verification/status", asyncHandler(async (req, res) => {`. Both reads bind `error`: the row read refuses at `routes/verification.ts:418-420#if (rowErr) {`, and the profile read refuses at `routes/verification.ts:441-443#if (profileErr) {` rather than letting `?? "none"` convert an unreadable `profiles` into "you are not verified" — a false statement the caller cannot act on, in a signal that gates bookings. Pinned by `test/verificationStatusUnreadableProfile.test.ts`. |
| TV-1e | Rate limits: max 3 session creations per user per 24 h | **C** | `routes/verification.ts:32-33#const VERIFICATION_SESSION_LIMIT = 3;` (`VERIFICATION_SESSION_LIMIT = 3`, 24 h window), enforced first in the handler at `routes/verification.ts:199-205#const rl = checkRateLimit("verification_session", user.id, VERIFICATION_SESSION_LIMIT, VER` with a `Retry-After` header and an explicit retry timestamp. Covered by `test/verification.test.ts`. |
| TV-1f | Trust Score hook: on transition to `verified`, emit the existing trust event the platform uses | **C** | **Built correct this pass.** The event is the declared one (`services/trust/TrustEventService.ts:835#IDENTITY_VERIFIED:        { category: "respect_safety" as TrustCategory,  delta: 10, sever`, `IDENTITY_VERIFIED` → respect_safety +10) and is emitted at `routes/verification.ts:103-109#await recordTrustEvent(client, {`. It was emitted **without a `sourceId`**, and `TrustEventService.isDuplicate:242` opens `if (!sourceId) return "new"` — so the emitter had no idempotency key and every call was a first call. Provider webhooks are at-least-once by construction and this handler returns 5xx on a persist failure *on purpose* so they retry, so the one path built to be re-entered was the one path with no key: each redelivery charged another +10 until the daily cap absorbed it. V-1 defines the hook per TRANSITION, not per delivery. Now keyed on the provider session id with `sourceType` carried alongside (the dedup read filters on both). RED 1 pass/2 fail → GREEN 3/3 (`test/verificationTrustIdempotency.test.ts`); reverting the two added lines returns it to 1/2. Whether +10 is the right magnitude is scoring policy and is already parked at §5 item 5 — this row does not claim it. |
| TV-1g | Tests: mock-provider end-to-end, forced failures map to correct reasons, rate limit | **C** | `test/verification.test.ts` (create → webhook approve → profile level set; the four forced-failure hints; the rate limit), `test/verificationWritesIssued.test.ts` (writes are ISSUED, not merely constructed), `test/verificationStatusUnreadableProfile.test.ts`. 48/48 at this commit before this pass; 59/59 after, with the three files added. **Caveat recorded, because it is the reason TV-1c survived a year of green suites: every one of these runs against an injected fake client with no schema knowledge, so none of them can see a CHECK constraint.** `test/verificationLevelVocabulary.test.ts` is the answer to that class and is new this pass. |
| TV-2a | Entry points: Passport profile ("Get verified"), Rent-a-Buddy gate | **W** | Passport ✓ — `travel-buddy-standalone/src/components/passport/PassportOwnerMenuSheet.tsx:204#action: (p) => { closeThenNavigate(p.onClose, '/profile/verification'); },` and `app/explore-portava.tsx:142#key: 'pp-verification'` both route to `/profile/verification`, registered at `src/navigation/portavaRoutes.ts:438#path: 'profile/verification',`. **Rent-a-Buddy gate ✗** — no screen under `app/(rent-a-buddy)/` routes to verification. The server-side gate exists (`routes/rentABuddyRollout.ts` refuses an MVP-mode booking without ID verification) but a user it refuses is given no route to satisfy it; the hub (`src/components/rentBuddy/SafetyPanel.tsx:10#How are Buddies verified?`) only describes verification in FAQ copy. |
| TV-2b | Screens: intro (what/why/**what we never store**) → provider hand-off → pending → success / failure with retry | **W** | Hand-off ✓ `travel-buddy-standalone/app/profile/verification.tsx:132-137#const canOpen = await Linking.canOpenURL(redirectUrl).catch(() => false);` (`Linking.openURL(redirectUrl)` with a fallback alert). Pending ✓ `travel-buddy-standalone/app/profile/verification.tsx:114-116#const rowStatus = status?.verificationRow?.status;` (4 s poll while the row is in an active status). Success/failure with retry ✓ `travel-buddy-standalone/app/profile/verification.tsx:241-244#{!isActive && (!isVerified`. **"What we never store" ✗** — the intro section is `WHAT YOU GET` (`travel-buddy-standalone/app/profile/verification.tsx:226-243#{/* What verification unlocks */}`): a verified badge, a higher trust score, access to verified-only features. There is no privacy disclosure on the screen at all. That clause is the user-facing half of TV-P1/TV-P2 and it is the one the plan wrote in bold-by-parenthesis; a verification flow that never says what is not kept is asking for a government ID on an unstated basis. |
| TV-2c | Render `VerifiedBadge` beside names in profile header, traveler cards, Rent-a-Buddy listings, reviews, event attendee lists — inside `UserIdentityLink` | **NB** | Six criteria, zero met, and they cannot be met: the component does not exist (TV-0e). `travel-buddy-standalone/src/components/interaction/UserIdentityLink.tsx` contains no occurrence of `verification` or `verified` — the wrapper the plan names as the placement is unaware of the concept. No traveler card, listing, review or attendee list renders a verification badge. |
| TV-2d | Failure UX: clear reason ("document couldn't be read", "selfie didn't match") + retry path; `underage` routes to an age-policy screen and does NOT allow retry spam | **W** | A reason is shown, so something is built — but it is the raw enum with underscores replaced (`app/profile/verification.tsx:208-212#{row.failureReason ? (`: `row.failureReason.replace(/_/g,' ')` renders "document invalid", "selfie mismatch", "underage"), not the human copy the plan specifies. **`underage` is not special-cased at all**: `isFailed` at `app/profile/verification.tsx:149#const isFailed = row?.status === 'failed'` is true for every failure regardless of reason, so the `GET VERIFIED` CTA re-renders at `travel-buddy-standalone/app/profile/verification.tsx:241#{!isActive && (!isVerified` and an underage user is invited to retry immediately — the retry spam the clause exists to prevent. No age-policy screen exists. |
| TV-3a | Report entry points: profile overflow, post/comment overflow, Telegraph thread menu, event page, buddy listing, review | **C** | All six, each opening the unified `ReportSheet`: profile `app/u/[username].tsx`; post `app/post/[id].tsx`; comment `src/components/CommentsSheet.tsx`; Telegraph thread `src/components/ThreadSafetySheet.tsx:44#import { ReportSheet } from './ReportSheet.tsx';` and `src/components/ThreadSafetySheet.tsx:252#{canUseReportSheet && visible && showReport && (` (DM threads, via `canUseReportSheet` at `src/components/ThreadSafetySheet.tsx:162#const canUseReportSheet = (threadType === 'direct' || threadType === 'rent_buddy_booking') && !!otherUserId;`); event `app/event/[id].tsx`; buddy listing `app/(rent-a-buddy)/buddy/[id].tsx`; review `src/components/ReviewsSection.tsx:315-323#{reportTarget && (`, which passes `subjectType="review"` and the author id. Server-side, `review` resolves to an owner at `lib/contentOwner.ts:112#review:      ["reviews",         "reviewer_id"],`. |
| TV-3b | Report sheet: category picker matching `moderation_reports.category`, optional details, confirmation; writes via a server route so the server can attach `subject_user_id` | **C** | `src/components/ReportSheet.tsx:2-10#* ReportSheet — unified 3-step report+block bottom sheet.` is a 3-step report+block sheet; the category union at `src/services/moderation.ts:31-39#export type ModerationCategory =` is exactly the eight values of the live CHECK (`artifacts/api-server/src/migrations/0176_moderation_reports.sql:22-24`); details are optional (`routes/moderation.ts:51#details:     z.string().max(500).optional().nullable(),`); step 3 is the confirmation. The write goes through `POST /api/moderation/report`, and `subject_user_id` is derived server-side at `routes/moderation.ts:162-163#const subjectOwner = await resolveSubjectOwner(sc, subjectType, subjectId);` via the shared resolver — never client-supplied (the schema at `routes/moderation.ts:47-56#const ReportSchema = z.object({` has no field for it). |
| TV-3c | Block flow already exists platform-wide — each report entry point also offers Block, reusing the existing block service | **C** | The block is inside the same sheet every entry point mounts, so the coverage is structural rather than six separate wirings: `src/components/ReportSheet.tsx:6#* Step 3: Confirmation + optional "Also block" CTA` ("Step 3: Confirmation + optional 'Also block' CTA"), `src/components/ReportSheet.tsx:31#import { blockUser, unblockUser } from '../services/blocks.ts';` imports `blockUser`/`unblockUser` from the existing `services/blocks.ts`, `travel-buddy-standalone/src/components/ReportSheet.tsx:84-85#const { blockedIds, addBlock, removeBlock } = useBlockedIds();` reads `BlockedIdsContext` so an already-blocked subject shows "Unblock", `travel-buddy-standalone/src/components/ReportSheet.tsx:157-177#async function handleBlock() {` performs it. Gated on `subjectUserId` being known (`travel-buddy-standalone/src/components/ReportSheet.tsx:9#* "Block" is only available when subjectUserId is provided.`), which is correct: a place report has no user to block. |
| TV-3d | Reporter sees "we received it"; no visibility into outcomes beyond a generic notification if actioned *(SPLIT: the reporter-facing direction; A7/C20 keep the do-not-expose-to-others direction)* | **C** | Both directions of the acknowledgement return the same string and nothing else: `routes/moderation.ts:140-142#reportId: (existing as any).id,` (duplicate collapse) and `routes/moderation.ts:269-272#reportId: (report as any).id as string,` (new report) answer `{ reportId, message: "Thanks — our team will review this." }`. `GET /moderation/reports/mine:265-272` selects `id, subject_type, category, status, created_at` — no `resolver_id`, no `resolver_note`, no `subject_user_id`, so the reporter learns that a report exists and its coarse state and nothing about the adjudication or the subject. |
| TV-4a | Admin-only queue: list open reports, filter by category/status, view subject content snapshot, act (warn / remove content / suspend with expiry / ban / dismiss), every action writing `moderation_actions` | **W** | Five criteria, one and a half pass. **List ✓** `routes/admin.ts:2128#router.get("/admin/moderation/reports", async (req, res) => {`, `requireAdmin` first at `routes/admin.ts:2129#requireAdmin(req, res, { withDisplayName: true })`, with a client at `travel-buddy-standalone/app/admin/content-reports.tsx`. **Filter ✗ (half)** — the route filters `subject_type` and `status` (`routes/admin.ts:2159#query = query.eq("subject_type", subjectType);` — *repointed 2026-10-05 by lane L, whose TV-4a change put the filter on one line and added the category filter beside it*); there is **no category filter**, which is the axis the plan names and the axis a moderator triages on. **Subject content snapshot ✗** — only `place` reports are enriched, with name and address (the place-only enrichment this cited is gone — *superseded 2026-10-05, lane L: every subject type now carries a snapshot, place rows keep their two fields at* `routes/admin.ts:2175#place_name:    snap.state === "ok"`); a reported post, comment, message, event, review or buddy listing arrives as a bare UUID. **Act ✗** — no route acts on a `moderation_reports` row at all: `POST /admin/reports/:id/resolve` and `/dismiss` operate on the separate legacy `reports` table, and nothing updates `moderation_reports.status`, so the queue can only grow. **Every action writing `moderation_actions` ✓ at user level, ✗ as specified** — `/admin/users/:userId/{warn,restrict,suspend,ban,restore}` each call `logModerationAction` (`routes/admin.ts:1686#const auditR = await logModerationAction(sc, userId, adminUserId, "warn", reason, {` (warn), `routes/admin.ts:1715#const auditR = await logModerationAction(sc, userId, adminUserId, "message_limit", reason` (restrict), `routes/admin.ts:1736#const auditR = await logModerationAction(sc, userId, adminUserId, "temporary_suspension", reason` (suspend), `routes/admin.ts:1782#const auditR = await logModerationAction(sc, userId, adminUserId, "permanent_ban", reason` (ban) *(the restrict, suspend and ban anchors were each shortened by one `);` on 2026-10-14, lane w-trust-modlink: each call now also passes the report it answers, §41)*, `routes/admin.ts:1842#const auditR = await logModerationAction(sc, userId, adminUserId, "account_restored", reason);` (restore)`), but they are reached from a user, not from a report, and the row cannot name the report because the column does not exist (TV-0a). "Suspend with expiry" is likewise unrecordable: `routes/admin.ts:1732#null = (req.body as any)?.expires_at ?? null;` accepts `expires_at` and stores it in `user_account_states`, while `moderation_actions` has no `expires_at` at all. |
| TV-4b | Suspension enforcement middleware on auth: suspended users get a read-only state with an appeal contact; banned users are signed out | **W** | Three criteria, one passes. **Middleware on auth ✓** — `artifacts/api-server/src/lib/http.ts:370-375#if (accountStatus === "banned") {`, inside `requireUser`, so it covers every authenticated route, and `artifacts/api-server/src/lib/http.ts:352-364#if (statusRead.state === "unavailable") {` refuses outright when `account_status` is unreadable rather than serving an unchecked request. **Read-only state with an appeal contact ✗** — a suspended user gets a blanket 403 `"Your account is temporarily suspended"` on every authenticated request: not read-only, and naming no appeal contact, although `routes/appeals.ts` and `travel-buddy-standalone/app/appeals.tsx` both exist and nothing points at them from here. **Banned users signed out ✗** — also a 403 (`artifacts/api-server/src/lib/http.ts:371#sendError(res, "forbidden", "Your account has been banned");`); `src/components/AccountStatusGate.tsx` has branches for `deactivated` and pending deletion and none for suspended or banned, so the client has no state to render either. Owner decision **D-SUSPENSION-UX**. **2026-12-27:** although this row, D-SUSPENSION-UX and later TV-4b rows say that there is no screen, both kinds of account now get a page in the app (`travel-buddy-standalone/src/components/AccountStatusGate.tsx`) that says the account is restricted and offers the review contact, or a mail to support, and signing out, but not why or for how long, so the grade stays W. |
| TV-4c | `verification_revoked` action clears `profiles.verification_level` | **C** | **Built this pass.** `POST /admin/users/:userId/unverify` is the platform's revoke action and cleared `verified`, `verification_status` and `verified_at` — the exact inverse of what `/verify` sets, which is why it looked complete. A fourth column carries the same claim and is written by a different path: `profiles.verification_level` has exactly ONE writer in the server (`routes/verification.ts:71#verification_level: level,`), and `lib/travelerVerification.ts:85-88#(typeof row["verification_level"] === "string" && row["verification_level"] !== "none")` reads it as a **sufficient** id-verified signal, ORed with the other two rather than ANDed. Clearing two of three disjuncts revoked nothing: an admin unverifying a user after a disputed document left them passing every gate that calls `loadTravelerIdentity`, including the Rent-a-Buddy MVP booking gate. And nothing else could clear it — the single writer only ever sets a verified level — so no code path in the product could take ID-verified standing away. Now cleared at `routes/admin.ts:1658#verification_level: "none",`. RED 5 tests/3 pass/2 fail → GREEN 5/5 (`test/adminUnverifyRevokesIdLevel.test.ts`); reverting the single added field returns it to 3/2. The test asserts the OUTCOME — it applies the patch the route actually sent and asks `travelerIdentityFromProfile` — plus a premise test, an audit assertion and a control. Reversing derived TRUST effects is deliberately not done here: that is **D-REVERSAL** and is `TRV2-10`'s CANNOT-VERIFY. |
| TV-5a | Safety Center screen: links to Safe Return, SOS, verification status, blocked-users list, community guidelines, report history | **W** | Four of six. The hub exists at `travel-buddy-standalone/app/profile/edit/safety.tsx` ("Safety & Verification"): verification status ✓ `travel-buddy-standalone/app/profile/edit/safety.tsx:83-94#<SettingsSection title="Identity Verification">` (read-only cards from `getMyProfile`), blocked-users ✓ `travel-buddy-standalone/app/profile/edit/safety.tsx:124-126#title="Blocked Users"`, report history ✓ `travel-buddy-standalone/app/profile/edit/safety.tsx:148-150#title="Your Reports"` → `/profile/edit/reports`, Safe Return ✓ `travel-buddy-standalone/app/profile/edit/safety.tsx:189-191#title="Safe Return"` (linked to Location & Availability rather than duplicated). **SOS ✗** and **community guidelines ✗** — neither appears on the screen, and a repository-wide search for a community-guidelines surface returns none. |
| TV-5b | Age gating: 18+ features (nightlife-tagged events, Rent a Buddy) check `is_over_18` from the latest verified row; unverified users see a "verify to access" gate, not silent hiding | **NB** | `is_over_18` is written at `routes/verification.ts:150#is_over_18:     result.isOver18   ?? null,` and read by **no gate**. Every age gate in the product reads `profiles.date_of_birth` instead — `lib/travelerVerification.ts:66#const dateOfBirth = (row["date_of_birth"] as string`, `routes/meetups.ts:1456#resolveGateAges(sc,` and `routes/meetups.ts:647#resolveGateAge(sc,`, `lib/circleAge.ts:30#.select("date_of_birth")` and `lib/circleAge.ts:39#const dob = (profile.data as { date_of_birth?: string | null } | null)?.date_of_birth ?? null;`, `routes/profile.ts:453#gateAgeFrom(`, `services/media/MediaProjectionService.ts:114#.select("location_country")`, `routes/mediaFeed.ts:1522#.select("location_country")` — which is TV-P2's violation seen from the consumer side. No nightlife-tagged-event gate exists at all, and there is no "verify to access" surface: `AgeGate.tsx` asks for a birthdate, which is the opposite mechanism. |
| TV-6a | **OWNER:** choose Stripe Identity or Persona; create the account; obtain API keys; configure the webhook endpoint + signing secret; set Replit Secrets (`IDENTITY_PROVIDER`, provider keys, `IDENTITY_WEBHOOK_SECRET`) | **NB** (OWNER-BLOCKED) | Not started and not startable by a lane. `services/identityVerification/readiness.ts:67#const IMPLEMENTED_PROVIDERS = new Set<string>(["mock"]);` declares `IMPLEMENTED_PROVIDERS = new Set(["mock"])`; `services/identityVerification/readiness.ts:70#const REQUIRED_ENV: Record<string, string> = {` names the env vars that would have to exist (`STRIPE_IDENTITY_SECRET_KEY`, `PERSONA_API_KEY`). **Exactly what is needed, so the owner can act without reading code:** (1) a decision between Stripe Identity and Persona; (2) an account with that vendor; (3) the API key(s) — `STRIPE_IDENTITY_SECRET_KEY`, or `PERSONA_API_KEY` + `PERSONA_TEMPLATE_ID`; (4) a webhook endpoint registered at `POST https://<api-host>/api/verification/webhook`; (5) the signing secret from that registration, as `IDENTITY_WEBHOOK_SECRET`; (6) all of it in Replit Secrets, plus `IDENTITY_PROVIDER` set to the chosen name **in staging first**. Costs ~$1.50–3.00 per attempt at both vendors (plan, "Cost checkpoints"). Owner decision **D-PROVIDER**. |
| TV-6b | **AGENT:** implement the chosen adapter per the mapped TODOs; sandbox-mode end-to-end test; then flip `IDENTITY_PROVIDER` staging → production *(the signature-verification criterion is counted once, at TV-P5)* | **NB** | Nothing implemented: both adapters throw from every method (`providers.ts:99#const stripeProvider: IdentityVerificationProvider = {`, `providers.ts:131#const personaProvider: IdentityVerificationProvider = {`). Genuinely blocked on TV-6a for the account-dependent half, and **that is not a reason this row is untouched** — the integration is mapped line by line in the file (`services/identityVerification/stripeIdentity.ts:28# *   createSession            -> POST /v1/identity/verification_sessions` Stripe, `services/identityVerification/persona.ts:14# *   createSession            -> POST /api/v1/inquiries   (+ one-time link)` Persona) and the normalization notes are written, so the remaining agent work is real and specified. It was not done here because implementing an adapter that cannot be sandbox-tested would produce exactly the mock-counted-as-complete this census forbids: `services/identityVerification/readiness.ts:41#* ── ADD YOUR PROVIDER HERE WHEN A SANDBOX RUN HAS CERTIFIED IT ──────────────` states the rule in the file itself — a provider joins `IMPLEMENTED_PROVIDERS` when its adapter stops throwing, and *"leaving a stub out of this set is what keeps the Rent-a-Buddy booking gate closed."* |
| TV-7a | Account-deletion flow calls `provider.requestProviderDeletion()` **then** deletes the user's `identity_verifications` rows | **W** | Two criteria; the second passes and the first does not. Deletion ✓ `services/accountDeletion/AccountDeletionService.ts:1121-1126#const verOk = await step(steps, "delete_identity_verifications", async () => {` (`delete().eq("user_id", userId)`, as a named, checked step). **`requestProviderDeletion` ✗** — declared at `services/identityVerification/types.ts:135#requestProviderDeletion(providerVerificationRef: string): Promise<void>;`, implemented as a no-op by the mock (`mockProvider.ts:139-141#async requestProviderDeletion(): Promise<void> {`), mapped for both real vendors in comments (`services/identityVerification/stripeIdentity.ts:33# *   requestProviderDeletion  -> POST /v1/identity/verification_sessions/:id/redact` `verificationSessions.redact`, `services/identityVerification/persona.ts:19# *   requestProviderDeletion  -> DELETE /api/v1/inquiries/:id` `POST /inquiries/:id/redact`), and **called from nowhere**: a repository-wide search returns only the declaration, the two stubs, the mock and the comments. So erasure deletes Portava's opaque reference and leaves the provider's copy of the government ID in place — the one direction of GDPR erasure that is not Portava's to keep. The ordering the plan specifies ("then") is also lost: once the row is deleted, `provider_verification_ref` is gone and the deletion can no longer be requested. |
| TV-7b | Retention job: purge failed/expired verification rows older than 90 days | **NB** | No such job exists. `lib/trustMaintenanceScheduler.ts` runs four steps (decay refresh, cap expiry, probation, gaming scan) and names no verification table; no scheduler, cron or script anywhere reads `identity_verifications` with a date bound. `expires_at` is written (`routes/verification.ts:250#// Persist to DB — catch the unique-index conflict (one active session per user).`) and never acted on. Nothing is over-retained today only because the table holds 0 rows in production. |
| TV-7c | Document the data flow in the privacy policy surface | **NB** | There is no privacy policy surface in the client to document it in: a search of `travel-buddy-standalone/app` and `src` for a privacy-policy screen, route or link returns nothing, and `app/settings/index.tsx` mentions neither identity verification nor a government-ID check. The disclosure is absent from the verification screen too (TV-2b). |

### 12.5 Sensing §16 — checked before counting, as instructed

`census-sensing`'s SX-47 and SX-48 are already counted here as **A18** and **A19**, and §1
excluded SX-46 as a Safety-surface obligation "whose pipeline ends in `safetyNoticeProducer`,
not the trust engine". Both A18 and A19 were re-executed at this commit (§12.8) and neither
moves. TRV2-01 and TRV2-02 are therefore duplicates and add nothing; TRV2-03 re-states SX-46
with a Trust-side evidence bar ("no suspension or reputation penalty") and is admitted as the
one addition from that ground, cross-listed so the corpus does not count it twice.

### 12.6 TRV2-01 … TRV2-12 — every mapping decision, with its reason

Checked against **all 52 existing rows for semantic overlap**, not merely for a missing
citation. Six are duplicates that add nothing to the denominator; four are splits that add only
their genuinely new clause; two are additions.

| ID | Decision | Existing row(s) it maps onto | Reason |
|---|---|---|---|
| TRV2-01 | **DUPLICATE** | **A19** (Sensing §16:183, SX-48) | Same obligation, stricter wording. A19 already states "do not score a user as trustworthy because passive movement looks normal"; TRV2-01 adds "and anonymous contribution", which A18's scoped-trust separation and `lib/intelScopedTrustApply.ts:141-151#if (error) throw error;` already cover. Re-graded against TRV2's bar ("sensor/aggregate fixtures generate zero person Trust effects"): A19 holds — the only movement-derived person-trust events are negative (`TrustEventService.ts:460-466#const delta = confidence === "high" ? -8 : confidence === "medium" ? -4 : -1;`, −8/−4/−1) and the positive location events require an explicit geofenced action. **Adds nothing.** |
| TRV2-02 | **DUPLICATE** | **A18** (SX-47) | Verbatim the same requirement. Re-executed: `lib/intelScopedTrust.ts` keeps a separate store and `lib/intelScopedTrustApply.ts:147-151#outcomes: num(d.outcomes) ?? 0, successes: num(d.successes) ?? 0, contradictions: num(d.co` bridges only a named signal subset with its own deltas, so no shared-intelligence API can substitute a person score for evidence confidence. **Adds nothing.** |
| TRV2-03 | **ADDITION** | — (SX-46 was explicitly EXCLUDED by §1) | §1 excluded SX-46 as a Safety-surface obligation; TRV2 restates it with a Trust-side bar that §1's reason does not answer ("crowd spike alone causes no **suspension or reputation penalty**"). C6 and C23 forbid auto-penalty for their own inputs, not for world anomalies. **New row, graded below.** |
| TRV2-04 | **DUPLICATE** | **TV-0b, TV-0d, TV-1a, TV-1b, TV-1c, TV-1f, TV-P5, TV-0e, TV-2c** | Every clause of its chain — "session→signed webhook→authorized transition→profile→badge works; duplicates and invalid signatures cannot create additional effects" — lands on a row added in §12.4. Re-graded against its stricter bar rather than added: the chain does NOT work end to end (TV-1c: the profile transition is rejected by the live constraint; TV-0e/TV-2c: there is no badge), duplicates are now inert (TV-1f, fixed this pass), invalid signatures are unverifiable (TV-P5). **Adds nothing.** |
| TRV2-05 | **SPLIT** → +1 | duplicates **TV-P1** (no raw IDs/document numbers/selfies), **TV-P2** (no DOB), **TV-P4** (mock refused in production) | Three of its four clauses are the invariants verbatim. The fourth — "no raw IDs, document numbers, selfies or dates of birth enter Portava storage **or logs**" — is about a different medium, is separately checkable, and no existing row grades it. **New row for the logs clause only.** |
| TRV2-06 | **DUPLICATE** | **C1** (dedup), **C3** (severity → pending_review), **C5** (review queue), **C7** (counterparty explicit), **C21** (admin audit), **TV-1f** (duplicate delivery), **TV-4a** (action attribution) | "Disputed/unconfirmed reports cannot be treated as upheld" is C3+C5; "duplicate deliveries or crashes do not double-charge" is C1 and TV-1f; "admin action is not misattributed" is C21 and TV-4a's audit criterion. Each re-graded; the only movement is TV-1f, which this pass fixed. **Adds nothing.** |
| TRV2-07 | **DUPLICATE** | **A10** (replayable), **C11** (failed read ≠ missing profile), **C16** (degraded reads labelled), **C17** (expiry scheduled), **C25** (scheduler wiring demonstrated) | "Crash/retry/replay produces the approved result; failed reads do not become clean reputation or fabricated denial; scheduler wiring is demonstrated" is a restatement of those five, which §10 already moved to `C` with production evidence for C25. **Adds nothing.** |
| TRV2-08 | **SPLIT** → +1 | duplicates **A12** (hosting, messaging), **A13** (private_plan_access, location_plan_join), **A7** and **C20** (privacy-safe summaries) | A12/A13 name the four seams that enforce; A7/C20 hold the privacy half. The clause "**Compass, Discovery, social and booking paths** enforce applicable existing policy" names four consuming surfaces no existing row grades, and A17 covers only the READ seam, not enforcement. **New row for those consuming actions only.** |
| TRV2-09 | **SPLIT** → +1 | duplicates **C26** (unauthorized caller cannot act), **C21** (actor, reason and subject recorded) | Both halves are already `C` and were re-executed (§12.8). "**Concurrency does not lose active restrictions**" is a third clause no row grades. **New row for concurrency only.** |
| TRV2-10 | **SPLIT** → +1 | duplicates **TV-4c** (revocation reaches eligibility), **TV-7a** (provider deletion requested), **C14** (cap lifted when the finding is reversed), **TV-P3** (deletion lineage) | Four clauses are rows above. The fifth — "derived effects follow **the defined reversal/retention policy**" — depends on a policy the v2 document states does not exist. **New row, and it is this census's one CANNOT-VERIFY.** |
| TRV2-11 | **ADDITION** | — (A6 measures emission, not fabrication) | "No historical stamp, inferred visit or passive contribution becomes a new award absent an explicitly approved backfill policy; test fixtures stay isolated" is a constraint on how requirements may be closed. A6 measures whether evidence reaches the ledger; nothing grades whether it was manufactured. **New row.** |
| TRV2-12 | **DUPLICATE** | **A18** (source reliability is not a person's badge), **TV-0e** and **TV-2c** (the badge), **A9** (non-stigmatizing copy); "unknown reputation is not silently 'established'" is **census-passport P45**, which §2.B counts there and not here | Re-graded rather than added. One finding it surfaces belongs to TV-2c and is recorded there: `travel-buddy-standalone/app/profile/edit/safety.tsx:35-40#const LEVEL_LABEL: Record<NonNullable<OwnProfile['verificationLevel']>, string> = {` maps `verificationLevel` over `none / basic_verified / trusted_traveler / host_verified / buddy_verified`, while `app/profile/verification.tsx:25-29#const LEVEL_LABELS: Record<VerificationLevel, string> = {` maps the same field over `none / id_verified / id_selfie_verified`. The two client screens disagree about the vocabulary of one column, so whichever the server writes, one of them renders a blank label. **Adds nothing.** |

**The four split rows and two additions:**

| # | Requirement | Verdict | Evidence at `b7f137a4d` |
|---|---|---|---|
| TRV2-03 | Anomalies create only policy-eligible safety candidates, not automatic canonical danger; no suspension or reputation penalty from a crowd spike | **C** | The pipeline ends in a review queue, not an assertion. `routes/adminSafetyCandidates.ts:2-25#Safety candidates — Sensing §16`: each candidate "is FILED as a `moderation_reports` row — subject_type `place`, category `safety_concern`, no reporter", and the header states what it does not do — *"It asserts nothing: no snapshot is written, no notice is projected."* `lib/safetyCandidateStore.ts:7-14#— the platform's existing review — and` records that the queue is the platform's existing review and that the service client writes it. Gated fail-closed on `intel_safety_candidates_enabled` (migration 2803, seeded FALSE) and by `requireAdmin`. No person-trust write exists on that path: `recordTrustEvent` is not imported by either file. Cross-listed with census-sensing, whose lane owns the producer. |
| TRV2-05 | No raw IDs, document numbers, selfies or dates of birth enter Portava **logs** | **C** | Every log statement on the verification path binds only the error object and, at most, a user id: `routes/verification.ts:229#req.log.error({ err }, "verification: provider unavailable");`, `routes/verification.ts:245#req.log.error({ err }, "verification: createSession failed");`, `routes/verification.ts:283#req.log.error({ err: activeErr }, "verification: active-session lookup failed after 23505` , `routes/verification.ts:298#req.log.error({ err: insertError }, "verification: insert failed");`, `routes/verification.ts:419#req.log.error({ err: rowErr }, "verification status: fetch failed");` and `routes/verification.ts:442#req.log.error({ err: profileErr, userId: user.id }, "verification status: profile level fetch failed");`, plus the 503 refusal added this pass at `routes/verification.ts:357#res.sendStatus(503);`. The raw webhook body is never logged — `webhookHandler` passes it to the adapter and discards it (`routes/verification.ts:317#const rawBody = Buffer.isBuffer(req.body)`). No `result`, `patch` or document field is ever a log argument. Insert failure now returns a fixed message at `routes/verification.ts:299#sendError(res, "db_error", "Could not save your verification session");`. |
| TRV2-08 | Restrictions are applied at the actual consuming actions — Compass, Discovery, social and booking paths | **NB** | `getRestrictionState` has exactly five non-Trust callers, and none of them is any of the four: `services/interactionPermissions.ts:365#const restrictionState = await getRestrictionState(sc, viewerId);` (messaging), `lib/calls/callGatewayAdapter.ts:273#const state = await getRestrictionState(sc, userId);` (calls), `routes/trips.ts` (hosting), `routes/tripCrewLocation.ts` (crew live-share), and `services/passport/PassportProjectionService.ts:2200#getRestrictionState(sc, userId),`, which is a PROJECTION for display, not a gate. `src/compass/` and `routes/discovery*.ts` contain no call at all. The booking path enforces a different mechanism entirely — `rent_buddy_city_restrictions` and `rent_buddy_user_limits` (`routes/rentABuddy.ts:1614#let query = sc.from("rent_buddy_city_restrictions").select("*").eq("city", city);` and `routes/rentABuddy.ts:640-646#export async function getUserLimits(client: any, userId: string): Promise<any`) — which is city/category and rate policy, not trust restriction. A user restricted by an admin can still be recommended, discovered and booked. Owner decision **D-RESTRICTION-REACH**. |
| TRV2-09 | Concurrency does not lose active restrictions | **C** | **Corrected in §22 — there IS now one read-then-write on this table, and it still cannot lose an active restriction.** `TrustRestrictionService` applies with a bare `insert` (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:109-119#const { data, error } = await db`) and lifts with a single statement scoped to unlifted rows — `.update({lifted_at, lifted_by}).eq("user_id").eq("restriction_type").is("lifted_at", null)` (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:159-164#const { error } = await db`) — so two concurrent lifts are idempotent and a lift cannot clear a row it did not match. Enforcement reads the timestamps directly rather than a cached flag (`artifacts/api-server/src/lib/stateMachines/registry.ts:931#"lifted_by => expired. Enforcement reads the timestamps directly (getRestrictionState, " +`), so no stale copy can outlive a write. **The expiry sweep is now SELECT-then-UPDATE** (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:432#.from("trust_restrictions")` reads the due ids, `artifacts/api-server/src/services/trust/TrustRestrictionService.ts:433#.update({ lifted_at: nowIso })` lifts them by id), which is literally a read followed by a write and is therefore argued rather than waved away. It cannot lose one, for a reason that is a property of the table and not of the timing: **`expires_at` is written exactly once, by the `insert` at `:111`, and by nothing else anywhere in non-test source** — the four writes to `trust_restrictions` outside `src/test/` are that insert and three `update`s that set `lifted_at`(`/lifted_by`) only — so a row that was due when the ids were read is still due when the lift runs, and no row can become active again in the window. The lift re-asserts `lifted_at IS NULL` (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:439#.is("lifted_at", null)`), so a concurrent admin lift keeps its own `lifted_by` and instant. The sweep also caps at 500 rows a pass and returns `truncated`; that errs toward LEAVING a lapsed row listed, never toward clearing a live one, which is the direction this requirement cares about. **Named rather than hidden:** a lift issued concurrently with an apply of the same type can clear the row the apply just inserted. That is last-writer-wins between two admins acting on the same subject at the same instant, which is the intended admin semantics, not a lost update — and `trust_restrictions` has held 0 rows for the life of production (read 2026-09-13). |
| TRV2-10 | Derived effects of revocation, appeal and account deletion follow **the defined** reversal/retention policy | **CV** | **Correctness is not determinable, because the policy does not exist.** `Portava_Trust_Architecture_Upgrade_v2.md` says so itself: *"Also request unresolved public labels/brand decisions, provider choice and credentials, and retention/reversal policy. The verified-foundation plan's retention values apply to the stated verification records, not automatically to all Trust evidence."* The mechanisms exist and disagree about what should happen: `TrustCapService.liftCapsBySourceEvents:110-128` reverses caps when a moderation finding is reversed (C14), `routes/admin.ts:1658#verification_level: "none",` now clears the verification level (TV-4c), `services/accountDeletion/AccountDeletionService.ts:1121-1126#const verOk = await step(steps, "delete_identity_verifications", async () => {` deletes verification rows — and **nothing defines whether a revoked verification should also reverse the `identity_verified` trust award**, whether an upheld appeal reverses the charge it answers, or how long derived evidence survives a subject's erasure. Grading this `C` would promote whatever the code does today into approved specification, which the v2 document forbids by name. **Exact decision needed: D-REVERSAL (§12.7).** |
| TRV2-11 | No historical stamp, inferred visit or passive contribution becomes a new award absent an explicitly approved backfill policy; test fixtures stay isolated | **C** | No backfill writes trust: the six `src/scripts/backfill*.ts` files contain no reference to `trust_events` or `recordTrustEvent`. No award was manufactured by this pass — the only trust-affecting change is TV-1f, which **removes** awards (it adds a dedup key), and it was measured by counting inserts, not by writing rows. Fixtures are isolated: every test above runs against an injected double (`test/helpers/failClosedSupabase.ts`, `_setTestServiceClient`) against `SUPABASE_URL=http://127.0.0.1:9`, and production carries 5 trust events with the newest dated 2026-08-16 — unchanged by this pass (read-only, 2026-09-13). Migration 2870 was staged and applied to nothing. |

### 12.7 CANNOT-VERIFY, and the owner decisions — stated as decisions, not made

**The CANNOT-VERIFY list is exactly one row.** The missing scoring policy does not reach the
privacy, authorization, idempotency, wiring and Sensing-separation requirements, and those were
all graded normally above.

| Row | Why it cannot be verified | The exact decision needed |
|---|---|---|
| **TRV2-10** | Its correctness is defined by "the **defined** reversal/retention policy", and no approved document defines one. Three mechanisms exist and none of them agrees with the others about scope. | **D-REVERSAL.** For each of (a) admin revocation of a verification, (b) an upheld appeal, (c) account deletion: does the derived trust effect reverse, decay, or persist? If it reverses, by a counter-event or by deletion of the original? And for how long does derived evidence about an erased subject survive — the plan's 90-day verification-record value, or something else? The v2 document states the plan's retention values "apply to the stated verification records, not automatically to all Trust evidence", so answering for verification rows does not answer for `trust_events`. |

**New owner decisions from this pass.** Each blocks a specific row and none was taken here.

| id | Decision | Blocks |
|---|---|---|
| **D-2870-APPLY** | Apply `2870_profiles_verification_level_identity_vocabulary.sql` to production? It widens one CHECK additively, moves no row, and changes nothing a user sees. Until it is applied, **no user can ever become ID-verified**: the write is a 23514 and the provider retries forever. Recommended; applied nowhere by this lane. | TV-1c |
| **D-LEVEL-VOCAB** | Two vocabularies share `profiles.verification_level`: platform standing (`basic_verified` / `trusted_traveler` / `host_verified` / `buddy_verified`, granted by `routes/admin.ts`) and ID-check outcome (`id_verified` / `id_selfie_verified`, written by `routes/verification.ts`). Merge, rank, or split into separate columns? Two client screens already disagree about which set exists. Mapping one onto the other would have closed TV-1c without a migration, and was deliberately not done. | TV-1c, TV-2c, TRV2-12 |
| **D-DOB** | Privacy invariant 2 says Portava never stores a date of birth; production stores one for 7 of 58 profiles and **every** age gate reads it while `is_over_18` is read by none. Honour the invariant (migrate the gates onto the derived boolean, then drop the column) or amend it? This is a privacy commitment, so the amendment is not a lane's to write. | TV-P2, TV-5b |
| **D-MODACTION-SHAPE** | Production `moderation_actions` has no `report_id` and no `expires_at`, so a report cannot be linked to the action that answered it and a time-boxed suspension cannot be recorded there. Add the columns, or ratify the `metadata` jsonb convention as the contract? | TV-0a, TV-4a |
| **D-MODACTION-FK** | `moderation_actions.target_user_id` is `ON DELETE CASCADE` — erasing a subject destroys the enforcement record about them — and `performed_by` is NO ACTION, which blocks erasing a moderator. Invariant 3 says SET NULL and `2138:103` planned it. Converge, or amend the invariant? | TV-P3 |
| **D-SUSPENSION-UX** | The plan specifies a read-only state with an appeal contact for suspended users and sign-out for banned ones; the server returns a blanket 403 for both and the client has no screen for either. Build as specified, or ratify the 403? | TV-4b |
| **D-RESTRICTION-REACH** | Which Compass, Discovery, social and booking actions must enforce trust restrictions? Today **none** do; a restricted user is still recommended, discovered and bookable. This is a product scope decision, not a wiring task. | TRV2-08 |
| **D-BADGE** | The verified badge does not exist in any form. The plan specifies teal = ID verified, gold = ID + selfie, on six surfaces. The v2 document lists "public labels/brand decisions" as unresolved, so the wording and colours are owner-owned. | TV-0e, TV-2c |
| **D-PROVIDER** | Stripe Identity or Persona, with the account, keys, webhook endpoint, signing secret and Replit Secrets. The six concrete steps are written out in TV-6a so no code reading is needed. | TV-6a, TV-6b |

**Two of §5's decisions are RESOLVED, and this census did not know it.** §5 items 1 and 2 ask
whether to apply migrations 2370 and 2371 to production and record "not done". Both were
applied on **2026-09-08** (`supabase_migrations.schema_migrations`: `20260908005407
2370_trust_tables_privileges`, `20260908005514 2371_trust_profiles_evidence`). Measured
read-only 2026-09-13: **zero** privileges to `anon` or `authenticated` on any of the seven
trust tables, and `trust_profiles.evidence_weight` / `evidence_count` both present. A8's
standing caveat — *"Production: not applied — owner decision"*, restated in §5.1 as *"applied
to CI, NOT to production"* — is stale and is corrected here. **D-OVERRIDE is untouched:** §11
pinned it, C22 stays `W`, and nothing in this pass re-opens it.

### 12.8 The existing 52 — re-audited, and what moved

Nine of the fifty `C` rows were re-executed at this commit by opening the object, not the
sentence about it. **No verdict moves.** Two carry corrections to their evidence.

| id | Re-executed | Result |
|---|---|---|
| A6 | production read-only, 2026-09-13 | **Stays `W`, and the remainder is unchanged in every particular.** `trust_events` still holds **5** rows, newest **2026-08-16**; `stamp_verified` count **0**; `identity_verified` count **0**. The emitters are on `main` and have still not reached the production runtime. New this pass: `identity_verified` joins the list of declared-and-unfired types, for a reason that is now named — no identity verification can complete in production at all (TV-1c). |
| A8 | production grants, 2026-09-13 | **Stays `C`, caveat CORRECTED.** Its cell says production was not migrated; migration 2370 was applied 2026-09-08 and the seven trust tables now grant nothing to `anon` or `authenticated`. The `C` is no longer a statement about a migration file — it is a statement about production. |
| A3 | `TrustScoreService`, production columns | **Stays `C`, caveat ADDED.** `measureEvidence` and the two-column persist are present, and 2371 put `evidence_weight`/`evidence_count` in production on 2026-09-08 — but **0 of 2 profiles carry a value**, because no recalculation has run since the columns landed. The measure exists in code and in schema and has never been written in production. Not a code gap; recorded so it is not mistaken for one. |
| A17 | `pnpm check:trust-table-ownership` | **Stays `C`.** *"900 source file(s) scanned; 21 read(s) inside services/trust; 3 file(s) owned elsewhere with a written reason; 0 violation(s)"*, exit 0. |
| A18 | `lib/intelScopedTrustApply.ts:141-151#if (error) throw error;` | **Stays `C`.** `bridgeEventFor` still bridges only a named signal subset into person trust, with its own deltas; scoped trust remains a separate store. |
| A19 | `TrustEventService.ts:460-466#const delta = confidence === "high" ? -8 : confidence === "medium" ? -4 : -1;` | **Stays `C`.** The movement-derived deltas are still −8 / −4 / −1 and there is still no positive one; the positive location events require an explicit geofenced action. |
| C26 | every handler in `routes/trust-admin.ts` | **Stays `C`.** 13 routes at `:107, 147, 168, 257, 278, 305, 338, 366, 399, 421, 442, 459, 556`; `requireAdmin` is the first statement in all 13, checked line by line rather than by counting occurrences. `check:route-auth-gate` exit 0. |
| C30 | `grep` + `artifacts/api-server/src/index.ts:92#process.on("unhandledRejection", (reason) => {` | **Stays `C`, COUNT CORRECTED.** The cell says "the 19 unguarded `void recordTrustEvent(...)` sites"; there are now **22**. The `unhandledRejection` backstop still covers all of them, so the requirement holds and the number in the cell does not. |
| C32 | `pnpm check:trust-event-vocabulary` | **Stays `C`.** *"50 declared type(s); 36 emitted; 26 emitter site(s) with literal fields compared, 14 computed; 0 divergent, 0 undeclared, 14 unemitted with a written reason"*, exit 0. |
| C1 | `TrustEventService.ts:247-275#async function isDuplicate(` | **Stays `C`, CAVEAT SHARPENED.** The dedup mechanism is correct and fails closed on a read error. What it cannot do is defend itself against a caller that passes no `sourceId`: `TrustEventService.ts:255#if (!sourceId) return "new";` returns `"new"` immediately, so an emitter without a key bypasses the window by omission and still receives `{ ok: true }`. That is what TV-1f was. C1 is not downgraded — the contract is about the mechanism, and the mechanism is right — but **no guard covers dedup keys**: `check:trust-event-vocabulary`'s own NOTE says it does not cover non-literal arguments, and it compares types and deltas, never sources. |
| C22 | — | **Stays `W`.** D-OVERRIDE, pinned by §11. Not re-opened. |

### 12.9 What this pass built, and the proof

All in Trust-, verification- and moderation-owned files. No flag added or flipped, no provider
enabled, no migration applied to any database, no backfill run.

| Row | Repair | Files (`file:line`) | Test | RED → GREEN |
|---|---|---|---|---|
| TV-1f | `identity_verified` had no idempotency key, so every provider redelivery charged another +10 | `routes/verification.ts:42#const TRUST_SOURCE_TYPE = "identity_verification";`, `routes/verification.ts:103-108#await recordTrustEvent(client, {` | `test/verificationTrustIdempotency.test.ts` | **RED 3 tests / 1 pass / 2 fail** → **GREEN 3/3**. M3 (revert the two added lines, file restored and diffed): back to **1/2**. |
| TV-1c | the level the service writes is rejected by the live CHECK — migration STAGED, guard added | `migrations/2870_profiles_verification_level_identity_vocabulary.sql`; `db/rollback/2026-09-13-2870-profiles-verification-level-identity-vocabulary-rollback.sql` | `test/verificationLevelVocabulary.test.ts` | **RED 3 / 2 / 1** with the 23514 diagnosis → **GREEN 3/3**. M2 (drop `id_selfie_verified` from the real ADD CONSTRAINT): **2/1**. Row stays `W` — staged is not applied. |
| TV-P5 | the webhook answered 200 when the provider factory refused, discarding every delivery | `routes/verification.ts:357#res.sendStatus(503);` | `test/verificationWebhookProviderUnavailable.test.ts` | **RED 5 / 2 / 3** → **GREEN 5/5**, premise and control green throughout. |
| TV-4c | `unverify` left the one column the booking gate reads | `routes/admin.ts:1658#verification_level: "none",` | `test/adminUnverifyRevokesIdLevel.test.ts` | **RED 5 / 3 / 2** → **GREEN 5/5**. M4 (revert the single added field): back to **3/2**. |

**One mutation stayed GREEN and it found a hole in my own guard, which is reported rather than
buried.** M1 deleted `'buddy_verified'` from 2870's real `ADD CONSTRAINT` and
`verificationLevelVocabulary.test.ts` passed 3/3. The parser matched the constraint NAME and
then the next `ARRAY[...]`, and that name recurs four more times after the definition — twice
inside a `-- REVERSIBLE BY` comment that quotes the *narrowed* five-value array verbatim, and
once in the postcondition's own `c.conname = '…'` lookup, which is followed by a `FOREACH v IN
ARRAY ARRAY[…]` listing all seven. "Last match" was therefore reading the file's assertion
*about itself* instead of the DDL — a guard that agreed with the thing it was checking. Fixed
by anchoring on `CONSTRAINT <name> … CHECK` with `--` comments stripped first (the reasoning is
written into the test at `verificationLevelVocabulary.test.ts`, so the next reader does not
repeat it). **M1 re-run after the fix: RED 2/1.** M2 was then run against the corrected parser
and also goes red, so both directions of drift are covered.

Every mutation was applied to a copy-backed file, the suite run under `timeout`, the file
restored, and the restore verified with `diff -q` (all reported "restored").

**Gates.** `tsc -p tsconfig.json --noEmit` exit 0. `check:migration-prefixes`,
`check:trust-table-ownership`, `check:trust-event-vocabulary`, `check:route-auth-gate`,
`check:enum-literals` all exit 0. Verification and moderation suites **59/59** (48/48 across
four files before this pass; 59/59 across seven after). Trust suites — `trust.test.ts`,
`trust-integration.test.ts`, `trustCensusRepairs`, `trustEmitterWiring`, `trustEventCoverage`,
`trustRestrictionEnforcement`, `trustStampVerified`, `trustChainEndToEnd` — **188/188**. Admin
moderation suites 45/45 runnable; `profileVerificationSelfWriteBoundary.test.ts` refuses to run
here because it is a live-DB test and `KNOWN_PROD_PROJECT_REF` is unset — environmental, and
unchanged by this pass.

**`check:test-registration` is RED by construction and that is not a finding.** `package.json`
is reserved to the integration owner. Four files must be appended to the END of its `test`
script:

```
src/test/verificationTrustIdempotency.test.ts src/test/verificationLevelVocabulary.test.ts src/test/verificationWebhookProviderUnavailable.test.ts src/test/adminUnverifyRevokesIdLevel.test.ts
```

### 12.10 Headline

> **Trust, at `b7f137a4d`: 93 requirements · 69 BUILT-AND-CORRECT · 15 BUILT-BUT-WRONG ·
> 8 NOT-BUILT · 1 CANNOT-VERIFY → CONSTRUCTED 84 / 93 = 90.3 % · CORRECT 69 / 93 = 74.2 %.**
>
> Before this pass, over a denominator that excluded the surface's own specification:
> 52 requirements · 50 / 2 / 0 / 0 → CONSTRUCTED 100.0 % · CORRECT 96.2 %.
>
> **CONSTRUCTED −9.7 points. CORRECT −22.0 points.** Not one of the original 52 verdicts
> changed. The entire movement is 41 rows that were always in scope and had never been read.

| BUILT-AND-CORRECT | **69** |
|---|---|
| BUILT-BUT-WRONG | **15** |
| NOT-BUILT | **8** |
| CANNOT-VERIFY | **1** |

*This is the current headline of this document. The 52-row headline in the Summary table at
the top and in §5.3 is superseded by it under LAST-STATEMENT-WINS, and is left in place
because this file is append-only — it is the BEFORE column of §12.2, not a competing claim.*

The gap is no longer "one deployment and one word". It is a verification flow whose success
path the database rejects, a badge that does not exist, an age gate that reads the column the
privacy invariant forbids and ignores the one it mandates, a moderation queue that can only
grow, a provider that has never been chosen, and a retention job that was never written — plus
one genuine CANNOT-VERIFY where a policy has to be decided before correctness even has a
meaning.

---

## 13. V-7 built — two rows move, 2026-09-13, `f9d0b9a07`

*Same 93-row denominator, same counting rule. Two rows move; nothing else is restated. No
production read, no migration applied, no flag flipped.*

### 13.1 Verdict changes

| id | Was | Now | Evidence at `f9d0b9a07` |
|---|---|---|---|
| TV-7a | W | **C** | Both criteria now hold, in the order the plan states. `services/identityVerification/providerErasure.ts:58-107#export async function requestProviderDeletionForUser(` reads the user's `provider_verification_ref`s and asks the configured provider to redact each; `services/accountDeletion/AccountDeletionService.ts:1107-1127#const provErasureOk = await step(steps, "request_provider_verification_deletion", async ()` runs it as the named step `request_provider_verification_deletion` **before** `delete_identity_verifications`. The ordering is the requirement, not a nicety — after the delete, `provider_verification_ref` is gone and the vendor's copy of the document is unredactable by anyone, permanently — so it is asserted as an ordering (`test/verificationProviderErasure.test.ts`, the `idxRead < idxDelete` assertion) rather than as two independent calls. **Changed 2026-12-18:** a provider that refuses, cannot be reached or is not configured no longer lets a permanent deletion finish. The content steps still run, unless the request itself could not be recorded, and each reference is kept in a service-only journal in `moderation_actions`. The deletion then stops at `services/accountDeletion/AccountDeletionService.ts:1657#"confirm_identity_provider_erasure"`, before the sign-in identity, because removing that identity would remove the journal. The next attempt asks again after a refusal. After silence it does not, and the deletion waits for an owner decision, with everything that only goes with the identity. An erasure of content alone still finishes with a warning that names the refs. The verdict stays: the order this row grades has not changed. An unreadable `identity_verifications` is a different failure in kind and throws, because supabase-js resolves on a read error and an unbound one makes a table that could not be read look exactly like a user who never verified. **RED 6 tests / 5 pass / 1 fail → GREEN 6/6**; M5 (step removed) **5/1**, M6 (step moved after the delete) **5/1**. |
| TV-7b | NB | **C** | `services/identityVerification/retention.ts:52-74#export async function purgeExpiredVerificationRecords(` requires provider confirmation before removing real attempts. Unconfirmed, shared or unrecognized references stay pending. The job deletes `failed` / `expired` rows whose `updated_at` predates a 90-day cutoff, counting what it removed via a chained `.select("id")` rather than assuming; `lib/trustMaintenanceScheduler.ts:635-640#const r = await purgeExpiredVerificationRecords(db);` runs it every pass. Two choices carry the row and each has a dangerous opposite. **The status filter is positive** — exactly the two statuses the plan names. Not `canceled`, which the plan does not mention and which this does not decide for it; and not `verified`, which is not stale data but the standing evidence `lib/travelerVerification.ts` and `routes/rentABuddyRollout.ts` gate in-person introductions on. A negative filter would also sweep in any status added later, so the test asserts the SET (M8 adds `verified` and two tests go red). **It runs above the `trust_engine_enabled` gate** — that flag governs scoring, and below the gate a data-protection promise would be switchable by a scoring feature flag; turning the trust engine off must stop scores moving, not quietly start retaining failed government-ID checks forever (M7 moves it below and the flag-off test goes red). Reuses the existing 6-hourly scheduler rather than adding a second one. Non-fatal but never silent: the purge throws on a database error so the WARN exists, and `verificationRecordsPurged` is `number | null` because "did not run" is not zero. **RED 7 / 5 / 2 → GREEN 7/7.** |

### 13.2 Rows that did NOT move, and why

The remaining eight `NB` and `CV` rows are each blocked on a decision, not on effort, and §12.7
names the decision for every one. **TV-5b** (age gating on `is_over_18`) was not built although
it is small, because building it decides **D-DOB**: the gate would have to stop reading
`profiles.date_of_birth`, which seven live profiles carry and six routes read. **TV-0e / TV-2c**
(the badge) need **D-BADGE**, whose wording and colours the v2 document lists as unresolved.
**TRV2-08** needs **D-RESTRICTION-REACH**, a product scope decision about which Compass,
Discovery and booking actions enforce restrictions. **TV-6b** needs **D-PROVIDER**. **TV-1c**
stays `W` until **D-2870-APPLY**: the migration exists and is applied to no database, and a `C`
on a staged file is the "merged is not deployed" error this census is named for.

### 13.3 Restated headline

> **Trust, at `f9d0b9a07`: 93 requirements · 71 BUILT-AND-CORRECT · 14 BUILT-BUT-WRONG ·
> 7 NOT-BUILT · 1 CANNOT-VERIFY → CONSTRUCTED 85 / 93 = 91.4 % · CORRECT 71 / 93 = 76.3 %.**
>
> Against the pre-pass figure of 52 requirements · 50 / 2 / 0 / 0 → CONSTRUCTED 100.0 % ·
> CORRECT 96.2 %: **CONSTRUCTED −8.6 points, CORRECT −19.9 points.** Six rows were built this
> pass, each red-before and green-after with its mutations logged; not one of the original 52
> verdicts moved in either direction.

| BUILT-AND-CORRECT | **71** |
|---|---|
| BUILT-BUT-WRONG | **14** |
| NOT-BUILT | **7** |
| CANNOT-VERIFY | **1** |

*This supersedes §12.10 under LAST-STATEMENT-WINS. §12.10 is the state before V-7 was built and
is left in place because this file is append-only.*

---

## 14. The webhook signature, the two adapters, and the two decisions — 2026-09-14

*Same **93-row** denominator, same counting rule, same verdict grammar. Measured in the
worktree `/home/user/wt-483` (detached at `7d1f2d498`, PR #483 head plus the v2 spec install),
with six sibling lanes editing other surfaces in the same tree. **No production read this pass**
— every claim below is against files at this tree. No migration applied to any database, no flag
added or flipped, no provider enabled, no backfill run, no entry added to
`IMPLEMENTED_PROVIDERS`.*

### 14.0 Which population every number on this page is against

This census has had two denominators and it is worth being blunt about which one is live,
because the retired one flatters the surface by twenty points.

* **52** — the population before §12. It excluded `docs/trust/verified-foundation-plan.md`,
  which is Trust's own specification, and `Portava_Trust_Architecture_Upgrade_v2.md`. Its final
  headline read **CORRECT 96.2 %**. That number is **retired**. It is preserved in the Summary
  table, in §4, §5.3 and as the BEFORE column of §12.2 only because this file is append-only.
  It is not a current measurement of anything and must not be quoted as one.
* **93** — the population since §12: the original 52, plus 35 rows from the verified-foundation
  plan (5 privacy invariants and 30 over its 29 phase bullets) and 6 from the v2 upgrade
  document. §12.6 records, one line each, why the other six TRV2 requirements add nothing.

**Every figure in §14 is against the 93.** Where a percentage appears it is written with its
denominator beside it.

### 14.1 Verdict changes

Two rows move. Both are in `services/identityVerification/`, which this pass owns end to end.

| id | Was | Now | Evidence at this tree |
|---|---|---|---|
| TV-P5 | W | **C** | Both criteria now hold, and the one that did not is the whole of this row. **Signature verification exists, in every real adapter.** `services/identityVerification/webhookSignature.ts:179#export function verifyTimestampedHmacSignature(input: VerifyWebhookSignatureInput): {` implements the construction both vendors use — header `t=<unix>,v1=<hex>`, signed payload `` `${t}.${rawBody}` ``, HMAC-SHA256, hex — and is bound to each adapter by header name at `services/identityVerification/providers.ts:109#headerName: 'stripe-signature',` and `services/identityVerification/providers.ts:139#headerName: 'persona-signature',`. It **throws** on every failure path and has no boolean return, `services/identityVerification/webhookSignature.ts:86#export class WebhookSignatureError extends Error {`, because a caller that forgets to test a boolean silently accepts and forgetting must fail closed. Five distinct refusals are distinguished so an operator is not sent to the wrong system: `secret_not_configured`, `signature_header_missing`, `signature_header_malformed`, `signature_mismatch`, `signature_timestamp_out_of_tolerance`. **Four things this gets right that are usually got wrong**, each pinned by a test: the raw delivered bytes are signed, never a re-serialized body (verification happens BEFORE `JSON.parse`, so no attacker-chosen field is read first); an unset `IDENTITY_WEBHOOK_SECRET` is a refusal, not a bypass; the digest comparison is `services/identityVerification/webhookSignature.ts:168#return crypto.timingSafeEqual(a, b);` with an explicit byte-length recheck after hex decoding, because `Buffer.from(hex)` truncates silently at the first non-hex character; and a 300 s replay window stops a captured delivery being replayable forever. The invariant is quantified over `services/identityVerification/webhookSignature.ts:69#export const REAL_PROVIDER_NAMES = ["stripe", "persona", "sumsub"] as const;` rather than over a hand-written list, so a third adapter added without signature verification turns the suite red without anyone remembering to extend it. The second criterion, "never silently accepts", was built in §12 (`routes/verification.ts:357#res.sendStatus(503);`) and is unchanged. Proof, mutations and the route-level wiring are §14.2. |
| TV-6b | NB | **W** | Off NOT-BUILT, and **not to C** — the row has three criteria and only the first is now met. **Implemented ✓** — both adapters stopped being stubs. Stripe: `services/identityVerification/stripeIdentity.ts:146#export function normalizeStripeSession(` plus the four REST calls the previously-written TODOs mapped, session create, status poll and `redact`. Persona: `services/identityVerification/persona.ts:174#export function normalizePersonaWebhook(` plus inquiry create, status poll and `redact`. Both were implemented rather than one, which removes this row's dependency on D-PROVIDER for the code half — whichever vendor the owner picks, the adapter is there. **Sandbox-mode end-to-end test ✗** — nothing here has exchanged a byte with either vendor. The signature half needs no account and is proven; the PAYLOAD half (which JSON field carries the session id, the status, the failure code, the country) is written off each vendor's documented shapes and is **unverified against reality**. **Flip staging → production ✗** — and deliberately more than unfinished: `services/identityVerification/readiness.ts:67#const IMPLEMENTED_PROVIDERS = new Set<string>(["mock"]);` is **unchanged**. That set is the single switch that re-opens the Rent-a-Buddy booking gate, and moving it on an adapter that has never spoken to its vendor is precisely the "mocked provider counted as complete" this census exists to catch. What IS closed is that the remaining work is no longer code. See §14.6 for what would turn this row `C`. |

### 14.2 What was built, and the proof

All in `services/identityVerification/` and `src/test/`. Every mutation below was applied to a
copy-backed file, the suite run under `timeout`, the file restored, and the restore verified
with `diff -q`; all reported restored.

| Row | Repair | Files | Test | RED → GREEN |
|---|---|---|---|---|
| TV-P5 | Webhook signature verification, shared by both vendors, bound per-adapter by header name | `services/identityVerification/webhookSignature.ts` (new), `services/identityVerification/providers.ts` | `test/verificationWebhookSignature.test.ts` | **RED 3 pass / 16 fail** → **GREEN 28/28** (23 adapter + 3 route + 2 anti-drift). |
| TV-6b | Stripe and Persona adapters implemented: normalization, REST calls, privacy-preserving age derivation | `services/identityVerification/stripeIdentity.ts` (new), `services/identityVerification/persona.ts` (new), `services/identityVerification/providers.ts` | `test/verificationProviderNormalization.test.ts` | **GREEN 23/23**, with eleven mutations logged below. New module, so there is no meaningful pre-implementation red for the normalization itself; the mutations are the evidence, and they are reported as such rather than dressed as a red-before. |
| C22 · TRV2-10 | Characterization only — no behaviour changed. Nine assertions pinning the D-OVERRIDE precedence/expiry/removal answers (§14.4) and the D-REVERSAL scope (§14.6), so neither owner decision can be taken by accident | `test/trust-integration.test.ts` (appended) | `test/trust-integration.test.ts` | **GREEN 65/65 → 67/67.** Six mutations, all RED: O1–O4 (§14.4) and V1–V2 (§14.6). Both rows stay where they were; a characterization test is not a verdict. |
| TV-6b | The readiness probe described the adapters falsely, and a test pinned the false description | `services/identityVerification/readiness.ts` | `test/rentBuddyKycGate.test.ts` | **RED 11/1** → **GREEN 12/12**. Mutations: R1 (add `stripe` to `IMPLEMENTED_PROVIDERS` — the gate-opening change) **11/1 RED**; R2 (restore any wording containing "stub") **11/1 RED**. |

**Why the red was for the right reason, and why the obvious test would have been worthless.**
The naive TV-P5 test — "send a bad signature, assert it throws" — **passes against the stub**,
because the stub threw `Error('Stripe Identity adapter not configured.')` from every method.
That is §4's trap in its purest form. Every negative case therefore asserts the *reason*
(`WebhookSignatureError` plus a specific `code`), and the observed red was
`expected WebhookSignatureError, got Error: Stripe Identity adapter not configured.` on each —
not a bare failure count.

**The readiness probe was telling operators to do work that was already done.**
`identityProviderStatus()` is the non-throwing probe an operator reads when they ask why KYC is
off, and its answer for stripe/persona was *"that adapter in providers.ts is still a stub (every
method throws). Implement it and add it to IMPLEMENTED_PROVIDERS."* The moment the adapters were
written that sentence became false in the direction that wastes a person's day — and
`test/rentBuddyKycGate.test.ts` asserted `/stub/i` against it, so the stale description was
*pinned by a test*, which is this census's own §4 failure mode committed against a diagnostic
rather than against a behaviour. The message now names the evidence that is actually missing (a
sandbox end-to-end run) and the switch that would then open the gate. **`IMPLEMENTED_PROVIDERS`
is unchanged at `["mock"]`** and the header comment above it no longer says a provider joins the
set "when its adapter stops throwing" — which, after this pass, would have been an invitation to
open the Rent-a-Buddy booking gate on unverified code. The test now asserts both halves:
still not operational, AND the reason names the sandbox requirement.

**Mutations, TV-P5** (`test/verificationWebhookSignature.test.ts`, GREEN 23/23 before the route
block was added, 26/26 after):

| # | Mutation | Result |
|---|---|---|
| M1 | unset secret becomes an early `return` instead of a throw | **21/2 RED** |
| M2 | HMAC taken over the timestamp alone, so the signature no longer covers the body | **14/5 RED** |
| M3 | replay-window check disabled | **17/2 RED** |
| M4 | header lookup made case-SENSITIVE | **18/1 RED** |
| M5 | the verify call removed from the Stripe adapter only | **12/7 RED** |
| M6 | digest comparison accepts a PREFIX of the correct digest | **GREEN 19/19 — SURVIVED** |
| M7 | post-decode byte-length recheck removed | **21/2 RED** (after the M6 fix) |

**M6 survived and it was a real hole, reported rather than buried.** Replacing the length check
with `expected.startsWith(offered)` passed all nineteen assertions, because every negative case
offered a *wrong* digest and none offered a *short but correct* one. A prefix-accepting
comparator is forgeable in about sixteen guesses per byte, so the mutation that survived was the
actual bug: the test, not the code, was wrong. Two cases were added — a prefix of the correct
digest at lengths 2, 8, 32 and n−1, and a 64-character non-hex digest — and **M6 re-run against
the strengthened test: 21/2 RED**, M7 likewise. Both directions of the comparison are covered
now.

**A hole in this pass's own guard, found and closed before it shipped.** The "every real
adapter" suite iterates `REAL_PROVIDER_NAMES`, a hand-maintained list. A third adapter added to
the factory and not to that list would leave the suite passing while claiming to quantify over a
set it no longer matched — the same shape as the migration parser §12.9 reports agreeing with the
thing it was checking. Two cases now check the list against both of its sources of truth: the
declared `VerificationProviderName` union in `types.ts`, and the factory's own dispatch branches
read out of `providers.ts`. Mutations: **D1** add an `onfido` branch to the factory only —
**27/1 RED**; **D2** declare `'onfido'` in the type union only — **27/1 RED**; **D3** shrink
`REAL_PROVIDER_NAMES` to `["stripe"]` — **26/2 RED**.

**Mutations, TV-6b** (`test/verificationProviderNormalization.test.ts`, GREEN 23/23; every one
turned it red):

| # | Mutation | Result |
|---|---|---|
| N1 | `deriveIsOver18` uses the naive elapsed-ms ÷ 365.25 days instead of the exact 18th birthday | 21/2 |
| N2 | an unknown date of birth collapses to `false` instead of `undefined` | 22/1 |
| N3 | the Stripe date of birth is copied into the normalized result | 22/1 |
| N4 | Stripe `requires_input` with no `last_error` read as `failed` | 22/1 |
| N5 | the redaction handle becomes the verification-REPORT id instead of the session id | 21/2 |
| N6 | `document_` tested before `selfie_` in the failure-code map | 22/1 |
| N7 | an unknown Persona status defaults to `verified` | 22/1 |
| N8 | Persona `needs_review` read as `verified` | 22/1 |
| N9 | the Persona `birthdate` is copied into the normalized result | 21/2 |
| N10 | `inquiry.failed` no longer overrides an ambiguous inquiry status | 22/1 |
| N11 | Persona lifecycle events (`inquiry.created` / `.started`) no longer ignored | 22/1 |

**Three of those deserve naming, because they are the ones that would hand out a badge.**
N3 and N9 are the privacy invariants: both vendors return a date of birth on the success path,
the adapters are the only place it is ever in scope, and the test scans the whole serialized
result for the DOB rather than checking named fields — a named-field assertion is exactly the one
§4 records passing while a serializer leaked. N7 and N8 are the dangerous default: a status
mapping has one direction that costs a poll and one that grants a stranger a government-ID badge,
and `services/identityVerification/persona.ts:64#export function mapPersonaStatus(status: unknown): NormalizedVerificationStatus {`
falls to `pending` for anything it does not recognise, including statuses Persona has not
invented yet. N5 is erasure: `requestProviderDeletionForUser` redacts by
`provider_verification_ref`, and both vendors' redact endpoints take the SESSION/inquiry id — a
report id there would have been an unredactable pointer at the document images themselves.

**The refusal is wired to a reachable caller, not merely exported.** Three route-level cases in
the same file drive `webhookHandler` — what `app.ts` mounts at `POST /api/verification/webhook`
behind `express.raw()` — and assert 400 `invalid_signature` for a forged Stripe delivery and for
an unset endpoint secret, with a **control** proving a correctly signed delivery gets *past*
signature verification. Without that control the two refusals would be satisfied by an adapter
that rejects everything.

**Gates.** `tsc -p tsconfig.json --noEmit` exit 0. `typecheck:tests` **864 diagnostics across
116 files, exactly at baseline (864/116)** — this pass adds none. Trust, verification and
moderation suites **204/204** across twelve files. `check:census-integrity`,
`check:census-policy-citations`, `check:census-scope-coverage`, `check:census-row-move-labels`
all exit 0. `check:doc-citations` is red repo-wide for other surfaces' citations and
**census-trust contributes zero failures to it** — see §14.5.

**`check:test-registration` is RED by construction and that is not a finding.** `package.json`
is reserved to the integration owner. Two files must be appended to the END of its `test`
script:

```
src/test/verificationWebhookSignature.test.ts src/test/verificationProviderNormalization.test.ts
```

(The other seven files it names belong to the Layover and Memory lanes, not to this one.)

### 14.3 D-SCORING — the missing scoring policy, as one answerable question

The v2 document says the scoring policy is missing and forbids inventing it. It does not say
what, precisely, is undecided. **It is decidable, and until it is decided none of the following
is approved specification — every one is an implementation detail that has been running in
production since `trust_engine_enabled` went TRUE on 2026-07-17.** Nothing here was changed this
pass; this is an inventory, and the reason the inventory is the deliverable is that a policy
cannot be requested against "the scoring model is missing".

| What is undecided | What the code does today, and where |
|---|---|
| **Category weights** — nine categories summing to 1.00 | `services/trust/TrustScoreService.ts:125#const DEFAULT_SETTINGS: Settings = {`: plan_attendance .180, respect_safety .150, location_honesty .130, host_quality .120, communication .100, and .080 each for content_quality, community_value, guide_accuracy, passport_authenticity. Overridable per-deployment from `trust_settings`; production holds one row at **all defaults**. |
| **Level thresholds** — six public levels | Same constant: building_trust 35, reliable 50, trusted 65, highly_trusted 78, city_trusted 90, below which `new_traveler`. `services/trust/TrustScoreService.ts:359#function scoreToLevel(score: number, s: Settings): PublicTrustLevel {`. These are the numbers a user sees a word for. |
| **Decay** | Exponential, half-life **90 days**, same constant. |
| **Scoring window** | **365 days**, hard-coded, not a setting: `services/trust/TrustScoreService.ts:198#const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();`. Evidence older than a year is invisible to the score — including a confirmed serious finding, whose survival then depends entirely on its cap. |
| **The earn/lose asymmetry** | `services/trust/TrustScoreService.ts:280#const EARN_CONFIDENCE_WEIGHT = 5;`: positive movement is scaled by a confidence ramp so a single good event cannot max a category; negative movement applies at full strength immediately, with no ramp. Slow to earn, instant to lose. That is a **product posture**, not a tuning constant, and no document states it. |
| **Per-event deltas — 50 declared event types** | `services/trust/TrustEventService.ts` `TRUST_EVENT_TYPES`, e.g. `services/trust/TrustEventService.ts:835#IDENTITY_VERIFIED:        { category: "respect_safety" as TrustCategory,  delta: 10, severity: "minor" as TrustSeverity },`. Range +10 (identity_verified, first_event_joined, first_event_hosted) to −20 (behavior_report_confirmed, fake_gps_confirmed). One delta point ≈ 5 score points. |
| **Severity routing** | minor/moderate apply immediately; serious/severe route to `pending_review` and are excluded from the score until an admin adjudicates. Severity does **not** change the delta — it selects the route and the ceiling. |
| **Caps (ceilings) per finding** | `TrustCapService.applyEventCaps`: no_show → 60 for 30 d, behavior_confirmed → 40 **permanent**, fake_gps → 35 permanent, impossible_speed → 55 for 14 d, coordinate_jump → 55 for 7 d, content_removed → 50 for 30 d, message_report → 45 for 60 d. The expiries are where "how long does a finding bite" actually lives, and they were chosen, not ratified. |
| **Earning caps (anti-farming)** | `services/trust/TrustEventService.ts:203#const DEFAULT_EARNING_CAP: EarningCaps = { daily: 10, weekly: 40 };` for every positive type with no explicit bucket; three named buckets at 3/10, 5/20 and 10/40. |
| **Idempotency window** | 24 h for most emitters; `services/trust/TrustEventService.ts:610#dedupWindowHours: 24 * 365,` — a 365-day "pay once, ever" window for the one-shot awards. |
| **Recovery** | `TrustRecoveryService` generates ordered steps toward the neutral 50 from the lowest categories and active caps. What "recovered" means, and whether reaching it should lift anything, is unstated. |
| **Reversals and appeals** | Three mechanisms, no policy — this is D-REVERSAL, kept separate below because it is TRV2-10's blocker and not the scoring model's. |

> **D-SCORING, as one question the owner can answer in one sitting:**
> *Of the twelve parameter families above — weights, thresholds, decay, window, the earn/lose
> asymmetry, the 50 per-event deltas, severity routing, per-finding ceilings and their expiries,
> earning caps, dedup windows, recovery and reversal — **which are hereby RATIFIED as they
> stand, and which require a different value?*** A blanket "ratify current behaviour as v1" is a
> complete and legitimate answer and costs nothing to implement; what is not available is
> leaving it unasked, because today every one of these numbers is a decision that was taken by
> whoever typed it and is being applied to real users.

**Why this is stated and not taken.** The v2 document is explicit: *"Inventory existing
behavior as implementation evidence; do not promote it to approved specification
automatically."* The table above is the inventory. Promoting it would close nothing honestly and
would make the next reader believe a policy exists.

### 14.4 D-OVERRIDE — what the code does, the two candidate semantics, and what differs observably

> **SUPERSEDED IN PART BY §15 (LAST-STATEMENT-WINS).** The owner has since RULED — **CAP now,
> PIN later behind a flag** — and the defect this section describes in its third bullet
> ("never lands at all — there is no window in which it was true") is CORRECTED there: it is
> true only while `recalculateTrustScore` succeeds. The five observable differences, the two
> candidate semantics and the four characterization mutations below all still stand and none
> of their assertions moved. Read §15 for the ruling, the corrected defect and what is
> deliberately left as later work.

C22 stays **W**. This section does not choose; it makes the choice cheap to make by stating the
before-state precisely and pinning it in tests, so that converting one semantics into the other
cannot happen by accident.

**What the code does today.** `services/trust/TrustAdminService.ts:432#const cap = await createCap(db, {` writes a
`trust_caps` row with `ceiling_score = newScore` and `reason_code = 'admin_override'`. It then
upserts `trust_profiles` directly "for immediate effect" — and on its own next line awaits
`recalculateTrustScore`, which recomputes from events and overwrites that upsert before the
function returns. `TrustScoreService.loadCaps` folds caps with `Math.min` and `trust_caps` has
**no floor column at all**. Consequences, measured:

* An override **below** the natural score binds and survives every recalculation.
* An override **above** the natural score never lands at all — not "does not persist": there is
  no window in which it was true.
* It is therefore a **ceiling**, structurally, not because one branch is buggy.
* It is **unwired to any route**: `adminOverrideScore` and `adminRemoveOverride` have no caller
  outside `services/trust/` and the test suite (re-checked this pass by grep over the whole
  package). Nothing live turns on the answer today, which is exactly why it is cheap to decide
  now and expensive later.

**The two candidate semantics.**

* **CAP** — the admin sets a *maximum*. Events may move the score below it; nothing can lift it
  above. An admin can **withhold** standing and cannot **grant** it. This is what is built.
* **PIN** — the admin's number *is* the score until an admin lifts it. Events stop moving that
  category. An admin can both grant and withhold standing.

Both are defensible and they are different products. A pin is a tool for saying "this person is
trustworthy, I vouch"; a cap is a tool for saying "this person may not rise above this while we
watch them". Building either without the decision would be taking it.

**What differs observably — five things, four of them newly pinned this pass** in
`test/trust-integration.test.ts`, under `D-OVERRIDE precedence, expiry and removal —
characterization, not a verdict`. Each assertion records today's answer; each would have to be
rewritten *by name* for the semantics to change, which is the point.

| Observable | Under CAP (today) | Under PIN | Pinned by |
|---|---|---|---|
| Upward override | Discarded; the admin's number appears nowhere | Becomes the score | §11's existing block, re-run this pass |
| Override vs a moderation ceiling in the same category | `Math.min` wins, so an override of 90 against a `behavior_confirmed` ceiling of 40 yields ≤ 40 — **an admin cannot grant relief from another cap** | The pin would override the moderation ceiling, which is a different and much larger authority | new — mutation O2 (fold with `Math.max`) turns it RED |
| Expiry | Never. `adminOverrideScore` passes no `expiresAt`, so the row is permanent until lifted, and `expireOldCaps` cannot sweep a null expiry | A pin plausibly wants a review date | new — mutation O1 (give it an expiry) turns it RED |
| Precedence with restrictions | None. Overriding a user's `respect_safety` to **0** creates no `trust_restrictions` row and changes no eligibility — "override to 0" is **not** a way to withhold access | Same question, and it needs an explicit answer either way | new — mutation O3 (also write a restriction) turns it RED |
| Removal | `adminRemoveOverride` lifts **every** active `admin_override` cap for that user+category, so one admin's removal clears another admin's override; the moderation cap in the same category is correctly untouched | Under a pin, "whose pin was lifted" is a real question | new — mutation O4 (stop filtering on `reason_code`) turns it RED |

> **D-OVERRIDE, as one question:** *Does an admin score override PIN the score (the admin's
> number wins until lifted) or CAP it (the admin sets a maximum and events move it below)? And
> for the chosen answer: does it take precedence over a moderation ceiling in the same category;
> does it expire; and does removal by one admin clear another admin's override?* The first
> clause is the product decision; the other three follow from it and are each a line of code.

### 14.5 Rows found MIS-GRADED, and evidence corrected

Every one of the twenty-two open rows was re-executed against this tree before anything was
built. **No verdict was found wrong in either direction.** Four cells carry evidence that has
drifted, corrected here rather than left to rot.

| Row | Correction |
|---|---|
| TV-0e / TV-2c | The cell says a case-insensitive search for `VerifiedBadge` "returns four hits, all of them inside the two plan documents themselves". At this tree it also matches **four client style keys** — `travel-buddy-standalone/src/components/BuddyCard.tsx` (until December 2026), `travel-buddy-standalone/src/components/compass/CompassTravelerRow.tsx:339#verifiedBadge: {`, `travel-buddy-standalone/src/components/compass/CompassBuddyRow.tsx` (until December 2026), `travel-buddy-standalone/app/(rent-a-buddy)/offers.tsx` (until December 2026). The component still does not exist and neither verdict moves — **but TV-2c's "zero criteria met" understates the problem in the direction that matters.** Buddy cards and Compass traveler rows DO render a verified indicator today, and it is driven by `profiles.verified`, a legacy boolean, not by `verification_level` — `artifacts/api-server/src/compass/CompassTools.ts:1965#verified:     row.verified === true,` and `artifacts/api-server/src/routes/profile.ts:117#verified: r.verified ?? false,`. So the placement surfaces are not merely unaware of verification (which is what the cell says); **they already show a badge sourced from something that is not the ID check.** That is TRV2-12's clause "verified badge reflects actual verification state" failing on a surface that looks finished, which is worse than one that looks empty. Recorded here; the fix is client- and Compass-lane work (§14.7). |
| TV-0a | The cell says `migrations/` "holds 528 files and not one mentions `identity_verifications`". It now holds **529**, and one mentions the identity vocabulary — `migrations/2870_profiles_verification_level_identity_vocabulary.sql`, added by §12 and applied nowhere. The substantive claim is unchanged: no migration in the applied set creates `identity_verifications`; the table still reached production through the baseline. |
| TV-7a / TV-P3 | New, and not previously recorded on either row: `routes/verification.ts`, which then read `patch.provider_verification_ref = result.providerVerificationRef ?? null;`, sits inside `if (result.status === "verified") {`, so `provider_verification_ref` is written **only on success**. A FAILED or EXPIRED attempt left a government ID with the vendor and no handle stored, so `requestProviderDeletionForUser` — which reads exactly that column — can never offer it for redaction. Both new adapters therefore set the redaction handle for **every** state (mutation N5 pins it), which is the half this lane owns; the persist-side condition is in `routes/verification.ts`, which it does not own. Cross-lane request in §14.7. Neither row's verdict moves: TV-7a's two criteria are about the ordered call, which holds. |
| TRV2-10 | The cell's third mechanism is sharpened by a schema read at this tree. `trust_events.user_id` and `trust_profiles.user_id` are **`ON DELETE CASCADE` on `profiles`** (`artifacts/api-server/baseline/20260819_baseline_structure.sql:25389#ADD CONSTRAINT trust_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;`), so an erased subject's derived trust evidence *is* destroyed — by cascade, not by any step `AccountDeletionService` takes (it names no trust table at all). And the same file shows the mirror of D-MODACTION-FK inside Trust's own tables: `trust_events.reviewed_by` and `trust_caps.lifted_by` are plain NO ACTION references to `profiles`, so **erasing a moderator is blocked by the trust rows they adjudicated**. Still `CV`; the retention policy is what is missing, and now the three mechanisms it must reconcile are each measured rather than described. |

**Anchored citations repointed.** Rewriting `providers.ts` invalidated eleven anchored
citations in §12.3, §12.4 and §12.6 that named line ranges inside the old stubs. Each was
re-derived by **searching for the anchor**, never by adding this diff's offset — the failure mode
§2's note records twice. They now resolve line-exact, and `check:doc-citations` reports **zero**
census-trust failures (repo-wide it is red for `census-compass`, `census-passport`,
`census-highlights-memories` and `docs/discovery/ROADMAP.md`, none of which this lane touched).
Two anchors had no successor in `providers.ts` at all — the vendor mapping comments moved into
the new adapter files — and are repointed to
`services/identityVerification/stripeIdentity.ts:28# *   createSession            -> POST /v1/identity/verification_sessions`
and `services/identityVerification/persona.ts:14# *   createSession            -> POST /api/v1/inquiries   (+ one-time link)`.

### 14.6 The twenty rows that did not move, and WHAT WOULD TURN EACH ONE RED

A row left `W`, `NB` or `CV` without saying what evidence would settle it is an excuse. Each
line below names the evidence and **who can supply it** — one of: OWNER (a decision or an
account), DEPLOY (a release or a migration application), or a NAMED LANE (a file this lane does
not own; see §14.7).

| id | V | What would settle it, and who supplies it |
|---|---|---|
| A6 | W | **DEPLOY.** The row is defined as a production measurement, so no code closes it. Settled by: deploying the emitters that merged to `main` on 2026-09-09, then one real stamp award, then a read showing `trust_events` carrying a `stamp_verified` row. Turns red the moment a post-deploy read still shows the count at zero. Second, weaker blocker: production traffic is test accounts, so even a non-zero count measures wiring, not live evidence. |
| C22 | W | **OWNER — D-OVERRIDE**, stated as one question in §14.4. Settled by picking PIN or CAP plus the three follow-ons (precedence over a moderation ceiling, expiry, removal). Implementation after that is a day. Turns red if any of the four characterization assertions in `test/trust-integration.test.ts` starts failing — which is what a silent conversion would do. |
| TV-P2 | W | **OWNER — D-DOB.** A privacy commitment is not a lane's to amend. Settled by: either (a) honour the invariant — migrate the six gates off `profiles.date_of_birth` onto `is_over_18` and drop the column, or (b) amend invariant 2 in writing. Evidence that would turn it red today: production still holds a DOB for 7 of 58 profiles and `is_over_18` is read by **no** gate. Implementation lane: the gates are in `lib/travelerVerification.ts`, `routes/{profile,events,meetups,requests,discovery}.ts` — none owned here. |
| TV-P3 | W | **OWNER — D-MODACTION-FK**, then a MIGRATION the integration owner must number. Settled by converging `moderation_actions.target_user_id` from CASCADE to SET NULL and `performed_by` from NO ACTION to SET NULL, as `migrations/2138_profiles_fk_convergence_prep.sql:103#('moderation_actions','performed_by','SETNULL'),` already intends — or by amending invariant 3. §14.5 adds `trust_events.reviewed_by` and `trust_caps.lifted_by` to the same list. Red today: erasing a subject destroys every enforcement record about them, and erasing a moderator is blocked outright. |
| TV-0a | W | **OWNER — D-MODACTION-SHAPE**, then a MIGRATION. Settled by either adding `report_id` and `expires_at` to `moderation_actions`, or ratifying the `metadata` jsonb convention `lib/moderationAudit.ts` already documents as a workaround. Until then "suspend with expiry" and the report→action link are not expressible in the live columns, which is also half of TV-4a. |
| TV-0e | NB | **OWNER — D-BADGE** (wording and colours are listed as unresolved brand decisions), then the CLIENT LANE. Settled by a `VerifiedBadge` component existing and reading `verificationLevel`. §14.5 sharpens what "not built" means here: a badge already renders from the wrong source. |
| TV-1a | W | **VERIFICATION-ROUTE LANE.** One word. `routes/verification.ts:257#status:` writes `pending` where the plan says `created`; both are legal under the live CHECK and no consumer distinguishes them, so the effect is nil and the criterion is still unmet. Settled by changing that literal to `"created"` and asserting it in `test/verification.test.ts`. Not this lane's file (§14.7). |
| TV-1c | W | **OWNER — D-2870-APPLY**, i.e. DEPLOY. `migrations/2870_profiles_verification_level_identity_vocabulary.sql` is written, reversible, additive, and applied to **no database**. Until it is applied no user can become ID-verified at all: the write is a 23514 and the provider retries the same rejected value forever. Grading `C` on a staged file is the error this census is named for. |
| TV-2a | W | **CLIENT LANE.** Passport entry point exists; the Rent-a-Buddy gate does not route anywhere. Settled by a screen under `app/(rent-a-buddy)/` linking to `/profile/verification`, so a user the server-side gate refuses is given a way to satisfy it. |
| TV-2b | W | **CLIENT LANE** (+ the TV-7c copy). Three of four screens exist. Settled by a "what we never store" section on `app/profile/verification.tsx` — the plan's own bolded clause, and the user-facing half of TV-P1/TV-P2. The server-side facts it would state are now enumerable from `services/identityVerification/types.ts` and the two adapter headers. |
| TV-2c | NB | **OWNER — D-BADGE**, then the CLIENT LANE. Settled by rendering the badge inside `UserIdentityLink` on the six named surfaces, sourced from `verificationLevel` and **not** from `profiles.verified` (§14.5). Also needs TV-1c applied, or every badge is correctly absent. |
| TV-2d | W | **CLIENT LANE.** Settled by human failure copy replacing `failureReason.replace(/_/g,' ')`, and by `underage` taking a distinct branch that does not re-offer the retry CTA. The normalized reasons the client must switch on are fixed and now generated by both real adapters as well as the mock. |
| TV-4a | W | **ADMIN-ROUTE LANE**, gated on D-MODACTION-SHAPE for two of five criteria. Settled by: a category filter on `GET /admin/moderation/reports`; subject snapshots for post/comment/message/event/review/listing, not just `place`; and a route that ACTS on a `moderation_reports` row — today nothing updates `moderation_reports.status`, so the queue can only grow (re-confirmed at this tree by grep). |
| TV-4b | W | **OWNER — D-SUSPENSION-UX**, then the auth and client lanes. Settled by deciding whether a suspended user gets the specified read-only state with an appeal contact or whether the blanket 403 at `artifacts/api-server/src/lib/http.ts:374#if (accountStatus === "suspended") {` is ratified, and whether a banned user is signed out rather than 403'd. `routes/appeals.ts` and `app/appeals.tsx` both exist and nothing points at them from the refusal. |
| TV-5a | W | **CLIENT LANE.** Four of six links present. Settled by adding SOS and community guidelines to `app/profile/edit/safety.tsx`. A repository-wide search still returns no community-guidelines surface at all, so one has to be written before it can be linked. |
| TV-5b | NB | **OWNER — D-DOB** (same decision as TV-P2), then the gate lanes. Settled by the 18+ gates reading `is_over_18` from the latest verified row and showing a "verify to access" gate rather than hiding silently. Cannot be built first: writing the gate decides D-DOB. |
| TV-6a | NB | **OWNER — D-PROVIDER.** Six steps, no code reading needed: (1) choose Stripe Identity or Persona; (2) open the account; (3) obtain `STRIPE_IDENTITY_SECRET_KEY`, or `PERSONA_API_KEY` + `PERSONA_TEMPLATE_ID`; (4) register `POST https://<api-host>/api/verification/webhook`; (5) take the signing secret from that registration as `IDENTITY_WEBHOOK_SECRET` — **the adapters now consume exactly this variable, for both vendors**; (6) set all of it in Replit Secrets with `IDENTITY_PROVIDER` set to the chosen name **in staging first**. ~$1.50–3.00 per attempt at either vendor. |
| TV-6b | W | **OWNER (TV-6a) → then this lane, one session.** The code is written for both vendors, so the choice no longer gates the code. Settled by: a sandbox transcript showing session→hosted flow→signed webhook→`verified` row→`profiles.verification_level` set, which also proves the payload mapping this pass could not; then adding the chosen name to `services/identityVerification/readiness.ts:67#const IMPLEMENTED_PROVIDERS = new Set<string>(["mock"]);`; then the staging flip. **What would turn it red:** a sandbox run in which any documented field this lane guessed — Stripe `verified_outputs.address.country` or `last_error.code`, Persona `attributes.status`, `birthdate`, `country-code`, or the `included[]` check names — is not where it was assumed. That is a likely outcome and is the honest reason this is `W`. |
| TV-7c | NB | **CLIENT LANE.** Settled by a privacy-policy surface existing at all — re-searched at this tree, `travel-buddy-standalone/app` and `src` contain no privacy-policy screen, route or link, and `app/settings/index.tsx` mentions neither identity verification nor a government-ID check. The four matches a search returns are prose inside Passport QR comments. Content is available: invariants 1–5 plus §14.3's inventory. |
| TRV2-08 | NB | **OWNER — D-RESTRICTION-REACH**, then four lanes. A product scope decision, not a wiring task: *which* Compass, Discovery, social and booking actions must refuse a restricted user? Re-confirmed at this tree — `getRestrictionState` still has exactly five non-Trust callers (messaging, calls, hosting, crew live-share, and a Passport PROJECTION that is display, not a gate); `src/compass/` and `routes/discovery*.ts` contain no call. A restricted user is still recommended, discovered and bookable. |
| TRV2-10 | CV | **OWNER — D-REVERSAL.** Not verifiable, because correctness is defined by "the **defined** policy" and none is defined. The three mechanisms, each measured at this tree: (a) admin revocation clears `verification_level` and explicitly does NOT reverse the `identity_verified` +10, with `routes/admin.ts` naming D-REVERSAL as the reason; (b) an upheld appeal emits `appeal_approved` (+2 community_value) at `services/appeals/resolveAppeal.ts:290#eventType:  "appeal_approved",` — it ADDS a small positive and reverses nothing, which is a different mechanism from `revokeModerationTrustConsequences`; (c) account deletion destroys trust evidence by FK cascade while `AccountDeletionService` names no trust table. Settled by answering, for each of revocation / upheld appeal / deletion: does the derived effect reverse, decay, or persist — and if it reverses, by a counter-event or by deleting the original? Plus: how long does derived evidence about an erased subject survive, and is the plan's 90-day verification-record value the answer for Trust evidence too, or not? **The load-bearing half of (a) is now a MEASUREMENT, not a reading**: `test/trust-integration.test.ts`, `D-REVERSAL: revocation reverses moderation consequences and nothing else`, asserts that `revokeModerationTrustConsequences` dismisses the moderation-sourced finding and leaves an `identity_verified` award at `applied`, because it selects on `source_type = 'moderation'` and the award's source type is `identity_verification`. So the two halves of "verified" — the displayed level and the trust award — come apart on revocation, by construction rather than by oversight, and the assertion goes red if that scope silently changes. Mutations: V1 (drop the `source_type` filter) **65/2 RED**; V2 (lift caps by user instead of by source event) **66/1 RED**. |

### 14.7 Cross-lane requests

Each names the file, the change, and why this lane cannot make it.

1. **`artifacts/api-server/package.json`** (integration owner) — append
   `src/test/verificationWebhookSignature.test.ts src/test/verificationProviderNormalization.test.ts`
   to the `test` script. Without it both files exist and never run.
2. **`artifacts/api-server/src/routes/verification.ts:257#status:`** (verification-route lane) — write
   `status: "created"` on insert instead of `"pending"`. Closes TV-1a's fourth criterion. No
   behavioural effect: both are legal under the live CHECK and the client treats
   `created`/`pending`/`processing` identically.
3. **`artifacts/api-server/src/routes/verification.ts`, then reading `patch.provider_verification_ref = result.providerVerificationRef ?? null;`** (verification-route lane) —
   `provider_verification_ref` is written only on `status === "verified"`. A failed or expired
   attempt still left a government ID with the vendor, and `requestProviderDeletionForUser`
   reads that column and nothing else, so those copies can never be offered for redaction.
   Persist the handle for every status. Both adapters already supply it for every status
   (§14.2, mutation N5). Affects TV-7a and TV-P3.
4. **`artifacts/api-server/src/compass/CompassTools.ts:1670`** and
   `travel-buddy-standalone/src/components/{BuddyCard,compass/CompassTravelerRow,compass/CompassBuddyRow}.tsx`
   (Compass and client lanes) — the rendered "verified" indicator is sourced from
   `profiles.verified`, a legacy boolean unrelated to the ID check. Under TRV2-12 ("verified
   badge reflects actual verification state") this is a badge asserting something Portava has
   not measured. Needs D-BADGE before it is re-sourced, so this is a flag, not a patch request.
5. **Migration numbering** (integration owner) — TV-P3 and TV-0a both need a migration this lane
   is not permitted to number. No file was written for either.

### 14.8 Restated headline

> **Trust, at this tree: 93 requirements · 72 BUILT-AND-CORRECT · 14 BUILT-BUT-WRONG ·
> 6 NOT-BUILT · 1 CANNOT-VERIFY → CONSTRUCTED 86 / 93 = 92.5 % · CORRECT 72 / 93 = 77.4 %.**
>
> Against §13.3's 93-row figure of 71 / 14 / 7 / 1 → CONSTRUCTED 91.4 %, CORRECT 76.3 %:
> **CONSTRUCTED +1.1 points, CORRECT +1.1 points.** One row built and certified, one row moved
> off NOT-BUILT and honestly left BUILT-BUT-WRONG.
>
> The retired 52-row headline of CORRECT 96.2 % is **not** comparable to any number on this page
> and is not restated here as a comparison, because comparing a 93-row measurement to a 52-row
> one describes the denominator, not the surface.

| BUILT-AND-CORRECT | **72** |
|---|---|
| BUILT-BUT-WRONG | **14** |
| NOT-BUILT | **6** |
| CANNOT-VERIFY | **1** |

*This supersedes §13.3 under LAST-STATEMENT-WINS. §13.3 is left in place because this file is
append-only.*

**What the remaining gap is, in one paragraph.** Twenty of the twenty-two open rows are blocked
on something no lane can produce: **eight owner decisions** (D-SCORING and D-OVERRIDE, stated as
single answerable questions above; D-DOB, D-MODACTION-SHAPE, D-MODACTION-FK, D-SUSPENSION-UX,
D-BADGE, D-RESTRICTION-REACH, D-PROVIDER, D-REVERSAL), **one migration application**
(D-2870-APPLY, without which no user can ever become ID-verified), **one deploy** (A6, which is
a production measurement by its own wording), and **eight rows in files owned by other lanes**.
Two were code, and both are now written. The honest reading of 77.4 % is not that the surface is
three-quarters finished; it is that the buildable part is nearly exhausted and the rest is
waiting on people, not on engineering.

---

## 15. D-OVERRIDE RULED — **CAP now, PIN later behind a flag** — and the one defect that ruling exposed

This section supersedes §14.4's third bullet under LAST-STATEMENT-WINS. Nothing else in §14.4
moves: the five observable differences, the two candidate semantics and the four characterization
mutations O1–O4 all still hold, and not one of their assertions was rewritten — which is what the
ruling ratifying today's semantics is supposed to look like.

### 15.1 The ruling

> **CAP now, PIN later behind a flag.** Fix the lost upsert so the ceiling actually persists, ship
> that, and keep the relief case as separate later work rather than widening this change.

So, settled, for D-OVERRIDE's first clause: **an admin score override is a CEILING.** The admin
sets a maximum; events move the category below it; nothing lifts it above. An admin can
**withhold** standing and cannot **grant** it. Of the three follow-on clauses, exactly one is
answered and two are explicitly deferred — see §15.5, which names each, says what it would take,
and is written so the follow-up is a read-and-build rather than a rediscovery.

### 15.2 The defect, RE-VERIFIED — and §14.4's description of it was wrong in the direction that mattered

§14.4 asserted that an upward override "never lands at all — not 'does not persist': there is no
window in which it was true." **That is true only while `recalculateTrustScore` succeeds**, and it
is the statement that hid the real defect. Re-executed at this tree, against a client whose
`trust_events` read returns a database error:

| | before the fix | after |
|---|---|---|
| `adminOverrideScore(admin, u, respect_safety, 90)` returns | `{ ok: true }` | **rejects** — `recalculateTrustScore: trust_events read failed` |
| `trust_profiles.respect_safety` (a `behavior_confirmed` ceiling of 40 stands) | **90** | **40** |
| `trust_profiles.overall_score` on the same row | 48.5 — describing the OLD score | 48.5, still agreeing with the category |
| `trust_admin_actions` rows with `action_type='score_override'` | **1**, recording an override the engine never applied | **0** |

`recalculateTrustScore` is deliberately FAIL-CLOSED (`services/trust/TrustScoreService.ts:232#throw new TrustInputUnavailableError("events", describeDbError(error), userId);`),
and `adminOverrideScore` swallowed that throw with `.catch(() => {})` — **after** writing the
admin's raw number straight into `trust_profiles` "for immediate effect". So:

* On the **success** path the raw write is dead. The recalculation overwrites it, which is what
  §14.4 measured and correctly described.
* On the **failure** path the raw write **stood, permanently**. An upward 90 against a
  `behavior_confirmed` ceiling of 40 therefore granted exactly the relief the ruling says an admin
  does not have — bypassing `loadCaps`' `Math.min` entirely rather than losing to it
  (`services/trust/TrustScoreService.ts:266#caps[row.category] = cur !== undefined ? Math.min(cur, row.ceiling_score) : row.ceiling_score;`).
  The row was left internally inconsistent (a category value no `overall_score` or `public_level`
  on it corresponds to), the admin was told `{ ok: true }`, and the audit log — the one record
  whose whole purpose is to be trustworthy — recorded it as applied.
* And in the case the ruling actually cares about, a **downward** ceiling on that same path never
  reached `trust_profiles.overall_score` at all — the weighted number that gates event RSVPs and
  ranks the buddy marketplace and Pulse. Nothing retries it.

**So "an override does not land" was the wrong diagnosis and would have produced the wrong fix.**
A downward ceiling always landed and always survived recalculation; that half was never broken and
`test/trust-integration.test.ts`'s "an override BELOW the natural score survives recalculation" has
been green throughout. What was broken is that whether the ceiling reached the score was never
checked, and a failure was reported and audited as a success.

### 15.3 What was changed — one function, and nothing else

`services/trust/TrustAdminService.ts:432#const cap = await createCap(db, {` still writes the
`trust_caps` ceiling exactly as before; the cap row IS the durable ceiling and it is unchanged.
What changed, in `adminOverrideScore` alone:

1. **The raw `trust_profiles` upsert is gone.** `recalculateTrustScore` is now the only writer of a
   scored column, so no number reaches a category without passing through `loadCaps`' `Math.min`.
2. **The recalculation's failure is no longer swallowed** —
   `services/trust/TrustAdminService.ts:441#const recalculated = await recalculateTrustScore(db, targetUserId);`
   — the same rule `confirmEvent`, `dismissEvent` and `adminResolveReview` already apply to their
   own transitions. No `score_override` audit row is written for an override the engine did not
   apply. The cap row is deliberately NOT rolled back: it is the ceiling, and the next successful
   recalculation applies it.
3. **The persisted value is READ BACK, not computed** —
   `services/trust/TrustAdminService.ts:444#const read = await getTrustProfileResult(db, targetUserId);`
   and `services/trust/TrustAdminService.ts:473#const persistedScore = notScored ? null : Number(rawPersisted);`
   — because `recalculateTrustScore` persists non-fatally: it logs and returns the computed result
   even when its own upsert failed. Returning the computed number would be this function asserting
   a persist it had not observed. A persisted value above the ceiling now throws.
4. **The result and the audit row say what HAPPENED.** `adminOverrideScore` returns
   `{ ok, category, persistedScore, ceilingBinding }` and logs the same, where `ceilingBinding`
   (`services/trust/TrustAdminService.ts:484#const ceilingBinding =`) is true only when the admin's
   number is what is holding the score down — false when the natural score already sits below it,
   and false when a LOWER ceiling (a moderation cap, another admin's override) is the binding one.
   **An upward override reads `false`.** That is CAP semantics reported out loud instead of applied
   silently, and it is the whole of what this change gives an admin that they did not have.

**No scoring parameter was touched.** The nine weights, six level thresholds, 90-day half-life,
365-day window, earn/lose asymmetry and fifty per-event deltas are untouched and unratified, and
`services/trust/TrustScoreService.ts` is byte-identical to its state before this pass. **No
observable score arising from them changes**: on every path where the recalculation succeeds, the
number persisted before and after this change is the same number.

### 15.4 The test, and the mutations that turn it red

`src/test/trust-integration.test.ts:2066#describe("D-OVERRIDE: the ceiling the owner ruled for must PERSIST"` —
three cases, appended to an already-registered suite. **GREEN 67/67 → 70/70**, and all three were
**RED before the fix** (the third with `Missing expected rejection`, i.e. the false success itself).

| # | case | what it asserts |
|---|---|---|
| 1 | `src/test/trust-integration.test.ts:2092#it("a downward ceiling reaches trust_profiles, and the call REPORTS that it bound"` | the ceiling is on the row, `overall_score` fell with it, and `ceilingBinding` is true |
| 2 | `src/test/trust-integration.test.ts:2120#it("an UPWARD override reports that it bound NOTHING — CAP semantics, said out loud"` | `persistedScore` is the natural score and `ceilingBinding` is **false**, in the result AND in the audit metadata |
| 3 | `src/test/trust-integration.test.ts:2142#it("a failed recalculation leaves NO raw admin number on the row, and is never audited as applied"` | **the defect.** With `trust_events` unreadable: rejects, no raw number on the row, the row stays internally consistent, zero `score_override` audit rows, and the cap row stands |

Four mutations, each run and each **RED**:

| id | mutation | goes red |
|---|---|---|
| P1 | restore the raw `trust_profiles` upsert before the recalculation | case 3 |
| P2 | swallow the recalculation failure again (`.catch(() => {})`) | case 3 |
| P3 | report `ceilingBinding` unconditionally `true` | case 2 |
| P4 | invert the ceiling comparison in `recalculateTrustScore` (`services/trust/TrustScoreService.ts:540#if (caps[cat] !== undefined && capped > caps[cat]) {` → `<`) — reverted immediately; the file is unchanged | cases 1 and 2 |

P4 exists because P1–P3 leave case 1 green whatever they do to the implementation, and a case that
cannot fail is worse than no case (§LANE-RULES 4). It also demonstrates that case 1 measures the
ceiling actually binding, not merely a field being returned.

### 15.5 DELIBERATELY NOT BUILT — later work, behind a flag that does not exist yet

Each of these was in scope for the question and is out of scope for this change by the owner's
words. **None of them is built and the flag is NOT created.** Named here with what each would take
so the follow-up is a read-and-build:

| name | what it is | what it would take |
|---|---|---|
| **PIN semantics** | the admin's number IS the score until lifted; events stop moving that category; an admin can GRANT standing, not only withhold it | a `floor_score` column on `trust_caps` (a migration the integration owner must number), a second fold in `TrustScoreService.loadCaps` beside the `Math.min` at `services/trust/TrustScoreService.ts:266#caps[row.category] = cur !== undefined ? Math.min(cur, row.ceiling_score) : row.ceiling_score;`, and a `Math.max` applied AFTER the ceiling in `recalculateTrustScore`. §14.4's five-row table is the rewrite list: each row names the assertion that must change by name |
| **Relief from a moderation ceiling** | an admin override taking precedence over a `behavior_confirmed` cap in the same category | the `Math.min` fold above becoming reason-code aware. **NOT a `Math.max` swap** — that is mutation O2 and it would let ANY cap lift a score. Needs the authority question answered first: today an admin cannot grant relief and §14.4 records that as intended, not accidental |
| **Expiry** | a review date on an override | `adminOverrideScore` passing an `expiresAt` to `createCap`. The sweeper already handles it (`expireOldCaps` filters `expires_at < now`) and cannot sweep the null this function writes. Mutation O1 pins today's permanence |
| **Two admins overriding each other** | whose override wins, and whose removal clears whose | today: ceilings fold with `Math.min` so the LOWER wins regardless of who set it or when, and `adminRemoveOverride` lifts every active `admin_override` in the category, so one admin's removal clears another's. Mutation O4 pins the removal half. Needs a rule before it needs code |

A fifth item, not a semantics question but the reason none of this is urgent: **`adminOverrideScore`
and `adminRemoveOverride` are still unwired to any route.** Re-confirmed at this tree by grep over
the whole package — their only callers are `services/trust/` and the test suite. The
`score_override` string in `routes/trust-admin.ts` belongs to the trust-settings audit write, not to
an override endpoint.

### 15.6 Rows examined, and what moved

| id | before | after | why |
|---|---|---|---|
| C22 | W | **W** | **Part closed, and it is the part the owner settled.** The semantics question is ANSWERED (CAP), the defect it hid is fixed, and three cases plus four red mutations pin it. What keeps the row `W` is unchanged by any of that: **the behaviour is not wired to a reachable caller** — no route calls `adminOverrideScore`, so no admin can perform an override at all, and §LANE-RULES 5 requires a reachable caller before a `W → C`. **What would settle it:** a `POST /admin/trust/users/:userId/score-override` on `routes/trust-admin.ts` behind `requireAdmin`, plus a route test asserting the ceiling on the row. Deliberately not built here — the ruling scoped this change to one defect. Turns red if any of cases 1–3 or the four §14.4 characterization assertions starts failing |
| TRV2-10 | CV | **CV** | Untouched. D-REVERSAL is a different decision and this change reverses nothing |
| A6, TV-*, TRV2-08 | — | unchanged | Not examined; nothing in this change reaches them |

**No headline moves.** §14.8's 93 · 72 · 14 · 6 · 1 stands exactly as written: no row changed
verdict, because a decision plus a defect fix on an unwired function is not a constructed
requirement. Improving the percentage here would mean grading a route that does not exist.

### 15.7 What would turn THIS section's claims red

* Case 3 passing against the pre-fix `adminOverrideScore` — it does not; it fails with
  `Missing expected rejection`.
* A `trust_profiles` write appearing anywhere in `adminOverrideScore` again — P1.
* `adminOverrideScore` resolving when its recalculation threw — P2.
* A route calling `adminOverrideScore` appearing without C22 being re-graded.
* Any of the nine weights, six thresholds, the half-life or the window differing from §14.3's
  inventory — they do not; `TrustScoreService.ts` carries no diff from this pass.

---

## 16. The specs' PROSE was never enumerated — 15 new rows, 2026-09-14

*Measured in `/home/user/wt-483` (detached at `7d1f2d498`), same tree as §14 and §15, with three
sibling compliance lanes editing other surfaces. **No production read this pass.** No migration
applied to any database, no flag added or flipped, no provider enabled, no backfill run, no entry
added to `IMPLEMENTED_PROVIDERS`, no test written, no git write command run. The full clause-by-
clause audit this section summarises is [compliance-v1.md](../trust/compliance-v1.md).*

### 16.1 What the audit found, in one paragraph

§12 admitted the two owner specs and moved the denominator 52 → 93. It enumerated the v2
document's **requirements table** (`TRV2-01`…`TRV2-12`, §12.6) and the plan's **bullets**
(`TV-P1`…`TV-P5`, `TV-0a`…`TV-7c`, §12.3/§12.4). It did not enumerate either document's **prose**.
`docs/specs/upgrades-v2/03-TRUST-v2.md` has four prose sections stating **sixteen** further
obligations — concept separation, no-regression, the scoring-policy request, the fixture programme,
the release deliverable — and `docs/trust/verified-foundation-plan.md` states three more outside its
bullet lists. Twelve of those sixteen and all three of these had no row. The mechanism is worth
naming because it will recur: **a structural enumeration that walks table rows and `-` bullets is
exactly blind to a requirement written as a paragraph.**

`compliance-v1.md` enumerates **66 clauses** across the two documents and names the **14** prose
passages it excluded, with the reason for each. 51 of the 66 map onto rows this census already has.
**15 had no row at all.** They are added below, as new rows — never as a re-grade, because a clause
the census never counted cannot have been mis-graded.

### 16.2 The 15 new rows

Same verdict grammar as the rest of this document: `C` BUILT-AND-CORRECT · `W` BUILT-BUT-WRONG ·
`NB` NOT-BUILT · `CV` CANNOT-VERIFY. A parent with several mandatory criteria cannot be `C` unless
every criterion passes, and the failing criterion is named. Every suite named below was **re-run at
this tree**, not quoted.

| # | Requirement (spec line) | Verdict | Evidence at this tree |
|---|---|---|---|
| (V2-P1 — NOT COUNTED) | Reuse canonical Trust events, score projection, caps, restrictions, admin actions, review queues, repair/scheduling and privacy guards — eight named subsystems (`docs/specs/upgrades-v2/03-TRUST-v2.md:7#Reuse canonical Trust events`) | **C** | *Not a new row — recorded here for completeness because §12 never stated it as a clause; it is carried by A5, A17, C10 and C31 and is NOT counted again below.* |
| TV-U1 | "Keep these concepts separate … **Never merge them into one score**" — verified identity, person Trust, eligibility restrictions, source reliability, signal reliability, world confidence, personal fit, venue quality (`docs/specs/upgrades-v2/03-TRUST-v2.md:9#Keep these concepts separate`) | **W** | Separate for six of the eight: source/signal (A18), restrictions (four booleans), verified identity (a different column); `world confidence` and `venue quality` do not exist as scores at all, so there is nothing to keep apart. **Merged for the seventh.** `personal fit` folds person Trust into one emitted 0–100 number: `artifacts/api-server/src/services/rentBuddy/CompatibilityScoreService.ts:81#  trustScore:         8,` is a weight of 8 in a 14-input weighted sum, applied at `artifacts/api-server/src/services/rentBuddy/CompatibilityScoreService.ts:179#breakdown.trustScore = clamp(buddy.trustScore);`, and it is live — `artifacts/api-server/src/routes/rentABuddyMarketplace.ts:785#toBuddyScoringData(r, trustMap.get(r.user_id) ?? null)`. Until 2027-01-01 a missing value was read as 50 here, the P45 constant-substitution shape a third time; it now earns no points and is not named. **The reading is contestable and is NOT settled here:** A16 already grades "the score as one ranking *input*" as acceptable, and a weighted term inside an emitted score is more than an input. Graded `W`, not `NB` on the strict reading nor `C` on the charitable one. **Owner files:** Rent-a-Buddy's, not this lane's — cross-lane request in §16.6. |
| TV-U2 | Preserve current approved behavior while resolving specification gaps (`docs/specs/upgrades-v2/03-TRUST-v2.md:9#Keep these concepts separate`) | **CV** | **Awaiting D-SCORING**, and unverifiable by construction until it lands: twelve families of scoring parameters run in production and are ratified nowhere (`docs/trust/scoring-parameters-for-ratification.md`), so "current *approved* behavior" names an approval that does not exist. The non-scoring half holds — every suite in §16.5 is green — but a parent cannot be `C` on one criterion. **Evidence that would settle it:** a D-SCORING ruling; "all twelve, ratify as v1" is complete. **Who supplies it:** OWNER. |
| TV-U3 | Before changing scoring behavior, **request** the authoritative policy for event eligibility, category weights, decay, caps, thresholds, serious findings, recovery, reversals and appeals (`docs/specs/upgrades-v2/03-TRUST-v2.md:34#Before changing scoring behavior`) | **C** | The request exists and is specific: `docs/trust/scoring-parameters-for-ratification.md` enumerates twelve families under §1–§12 and closes with *"What a ruling unblocks, precisely"*. No scoring behavior changed — `TrustScoreService.ts` carries no diff from the D-OVERRIDE pass (§15.7). **What would turn it red:** a diff to the nine weights, six thresholds, half-life or window landing without a ratification. |
| TV-U4 | Inventory existing behavior as implementation evidence; **do not promote it to approved specification automatically** (`docs/specs/upgrades-v2/03-TRUST-v2.md:34#do not promote it to approved specification automatically`) | **C** | The inventory marks each family *overridable* or *HARD-CODED* and states its own status: *"Nothing here is a request to change a number"*, and *"Until a ruling lands, the dependent rows in `census-trust.md` stay `W`/`N` … They will not be moved on an assumption."* **Red:** any row moving to `C` citing that document as its specification. |
| TV-U5 | The plan's retention values apply to the stated verification records, **not automatically to all Trust evidence**; do not rewrite unrelated retention rules (`docs/specs/upgrades-v2/03-TRUST-v2.md:38#Also request unresolved public labels`) | **C** | Scoped to one table and two statuses: `artifacts/api-server/src/services/identityVerification/retention.ts:31#export const PURGEABLE_STATUSES: readonly string[] = ["failed", "expired"];` and `artifacts/api-server/src/services/identityVerification/retention.ts:34#export const VERIFICATION_RETENTION_DAYS = 90;`. No trust table is named anywhere in the file. **Red, and it is a real test:** `artifacts/api-server/src/test/verificationRetention.test.ts` asserts the status set *as a set* and that the purge *"never names a verified row, by any spelling of the filter"* — 7/7 green. |
| TV-U6 | Missing scoring policy prevents claiming complete Trust specification or **100 % correctness** (`docs/specs/upgrades-v2/03-TRUST-v2.md:40#Missing scoring policy prevents claiming`) | **C** | §14.8 states CORRECT 72/93 = 77.4 %; §14.0 explicitly retires the 96.2 % figure and forbids quoting it; §16.4 restates against 108. **Red:** `check:census-integrity`, which recomputes per-census counts from the tables — exit 0 at this tree. |
| TV-U7 | Use isolated fixtures spanning caller/subject asymmetry, concurrent duplicate events, projection failure, stale evidence, invalid signatures, unauthorized admins, revoked verification and appeal outcomes — **eight named classes** (`docs/specs/upgrades-v2/03-TRUST-v2.md:44#Use isolated fixtures spanning`) | **C** | All eight present, isolated (every one injects a double) and green, one file each: `artifacts/api-server/src/test/zeroRowTrustAdjudication.test.ts:192#it("does not audit a dismissal another admin made"` · `artifacts/api-server/src/test/verificationTrustIdempotency.test.ts:26#TRV2-06` · `artifacts/api-server/src/test/trustProfileUnreadableDowngrade.test.ts:95#assert.equal(broken.state, "unavailable"` · `artifacts/api-server/src/test/trustAsymmetryAndMaintenance.test.ts:189#describe("TrustScoreService — the earn/lose asymmetry"` · `artifacts/api-server/src/test/verificationWebhookSignature.test.ts:215#REJECTS a replayed webhook whose timestamp is outside tolerance` · `artifacts/api-server/src/test/trust-integration.test.ts:342#it("GET /admin/trust/reviews returns 403 for non-admin"` · `artifacts/api-server/src/test/adminUnverifyRevokesIdLevel.test.ts:5#verified-foundation-plan.md V-4:` · `artifacts/api-server/src/test/appealReversalAffectedRows.test.ts:182#recordTrustEvent`. **Red:** deleting any one of the eight; `check:test-registration` makes that loud. |
| TV-U8 | Test actual consuming routes and **real database constraints/RLS** where applicable (`docs/specs/upgrades-v2/03-TRUST-v2.md:44#Use isolated fixtures spanning`) | **W** | Routes half holds: the signature suite drives `POST /api/verification/webhook` end to end (three route-level cases), the admin suite drives the guarded routes. Database half does not. The one live constraint that was ever measured is the one that **rejects** the write, and its fix is staged and applied nowhere — `artifacts/api-server/src/test/verificationLevelVocabulary.test.ts` is 3/3 green and documents a broken production path rather than exercising a working one. RLS is exercised by no test at all: migration 2370's revocations went to CI only; production is an owner decision (A8). |
| TV-U9 | A mocked provider test certifies only the adapter contract; provider sandbox and production operational evidence remain separate (`docs/specs/upgrades-v2/03-TRUST-v2.md:44#Use isolated fixtures spanning`) | **C** | `artifacts/api-server/src/services/identityVerification/readiness.ts:67#const IMPLEMENTED_PROVIDERS = new Set<string>(["mock"]);` — unchanged with both real adapters written, which is the strongest form of this clause because the temptation was live. **Enforced by a test, not promised:** `artifacts/api-server/src/test/rentBuddyKycGate.test.ts:79#assert.match(stripe.reason, /IMPLEMENTED_PROVIDERS/` requires the refusal reason to name both the sandbox evidence and the switch — 12/12 green. This is the clause that keeps TV-6b honestly `W`. |
| TV-U10 | Preserve report/block journeys, badges, age gates, Safety Center and existing authorized consumers (`docs/specs/upgrades-v2/03-TRUST-v2.md:46#Preserve report/block journeys`) | **C** | A no-regression clause and nothing regressed: TV-3a–TV-3d unchanged; `artifacts/api-server/src/test/ageGate.test.ts` 6/6; TV-5a still incomplete at four of six links but not *broken*; the seven `buildConsumerProjection` variants untouched. **Red:** any of those suites going red beside a Trust change. |
| TV-U11 | Do not enable providers, run historical backfills, alter scoring policy or activate production flags **merely to close a requirement** (`docs/specs/upgrades-v2/03-TRUST-v2.md:46#Preserve report/block journeys`) | **C** | Four checks re-executed: `IMPLEMENTED_PROVIDERS` still `["mock"]`; no backfill writes trust (TRV2-11's grep re-run); `TrustScoreService.ts` carries no diff; no flag added or flipped in this pass or the two before it. |
| TV-U12 | Produce the concrete configuration/release steps and identify the exact remaining owner action (`docs/specs/upgrades-v2/03-TRUST-v2.md:46#Preserve report/block journeys`) | **C** | §12.7's TV-6a row lists six steps, and they were verified **against the code** rather than against the prose: `IDENTITY_WEBHOOK_SECRET` is the single signing-secret variable for both vendors (`artifacts/api-server/src/services/identityVerification/providers.ts:75#  return process.env['IDENTITY_WEBHOOK_SECRET'];`), with `STRIPE_IDENTITY_SECRET_KEY` / `PERSONA_API_KEY` + `PERSONA_TEMPLATE_ID` per vendor. The remaining owner action is named exactly: D-PROVIDER. |
| TV-G1 | Built **provider-agnostic** so the ID-check vendor is a config decision, not an architecture decision (`docs/trust/verified-foundation-plan.md:7#built provider-agnostic so the ID-check`) | **C** | Measured, not asserted: a repository-wide search for `stripeIdentity`, `from './persona'` or `personaCreateSession` returns three files, all inside `services/identityVerification/` plus one test; `routes/verification.ts` names no vendor outside a comment. Selection is one line — `artifacts/api-server/src/services/identityVerification/providers.ts:221#const name = (process.env.IDENTITY_PROVIDER ?? 'mock').toLowerCase();`. **Red, and it is a test:** `verificationWebhookSignature.test.ts` §*"REAL_PROVIDER_NAMES cannot drift from the factory it quantifies over"* asserts coverage of every non-mock branch the factory can return. |
| TV-P0 | The five invariants are *"non-negotiable, **encoded in schema + adapter types**"* (`docs/trust/verified-foundation-plan.md:11#non-negotiable, encoded in schema + adapter types`) | **W** | The *encoding* is a distinct obligation from the invariants, and TV-P1's cell records its absence as a caveat — *"nothing ENFORCES this"* — which is not a graded requirement. Encoded: invariant 1, by the absent column and the absent field (`artifacts/api-server/src/services/identityVerification/types.ts:92#export interface VerificationResult {`), so TypeScript refuses an adapter that returns one. Not encoded: invariant 2 holds on the verification path only while `profiles.date_of_birth` lives outside it; invariant 3 is **contradicted** by the schema (CASCADE, not SET NULL); invariants 4 and 5 are runtime throws, not type or schema constraints. And no guard exists — `grep` over `src/scripts/` and `scripts/` finds no check on `identity_verifications`' shape. |
| TV-6c | **Monitor attempts per verified user** — ">2.0 average means UX friction worth fixing" (`docs/trust/verified-foundation-plan.md:107#monitor attempts`) | **NB** | **The one V-phase obligation with no row**, and the reason it was missed is structural: it sits in V-6's cost paragraph rather than in a `-` bullet, and §12.4 walked bullets. No metric, counter, report or query exists: a repository-wide search returns only an unrelated phone-verification per-hour ceiling (`artifacts/api-server/src/services/phoneVerification/PhoneVerificationService.ts:58#Confirm attempts per user per hour`) and an admin-visuals "avg attempts per success" for a different subsystem. Rate limiting (TV-1e) is the *control*; the plan asks separately for the *measurement*, and without it nobody can tell whether the >2.0 threshold has been crossed. **Blocked on nothing.** |

**Counted:** 15 rows — `TV-U1`…`TV-U12`, `TV-G1`, `TV-P0`, `TV-6c`. `C` 10 · `W` 3 · `NB` 1 · `CV` 1.
The `(V2-P1 — NOT COUNTED)` row above is explanatory and is **not** counted: it is A5/A17/C10/C31
restated, and its id cell is deliberately unparseable so the tallier cannot read it as a row —
the same device §2.B uses for census-passport's P45/P50/P154.

**Ids.** These carry this census's own `TV-` grammar so `check:census-integrity` can read them;
[compliance-v1.md](../trust/compliance-v1.md) numbers the same clauses by their position in the
spec. The map is one line: `TV-U1`=V2-P2 · `TV-U2`=V2-P3 · `TV-U3`=V2-P6 · `TV-U4`=V2-P7 ·
`TV-U5`=V2-P9 · `TV-U6`=V2-P10 · `TV-U7`=V2-P11 · `TV-U8`=V2-P12 · `TV-U9`=V2-P13 ·
`TV-U10`=V2-P14 · `TV-U11`=V2-P15 · `TV-U12`=V2-P16 · `TV-G1`=VF-G1 · `TV-P0`=VF-P0 ·
`TV-6c`=VF-6c. `TV-U*` are the twelve prose clauses of the v2 **U**pgrade document; `TV-6c` joins
the phase series it belongs to, as V-6's third obligation.

### 16.3 Mapping corrections — §12.6 verified against the spec text, not against §12.6

Every one of the twelve dispositions was re-derived from the spec sentence. **No disposition was
found wrong.** Two are incomplete in evidence and one census claim has expired. **No verdict moves.**

| Row | Correction |
|---|---|
| **A19** (TRV2-01's mapping) | §12.6 calls TRV2-01 a duplicate of A19, *"same obligation, stricter wording"*, and that is right. But TRV2-01 also says *"and anonymous contribution"*, and A19's cell cites nothing for it. The substance holds on evidence A19 never named: `artifacts/api-server/src/lib/sensingAnonStore.ts` and `artifacts/api-server/src/lib/sensingCoverageAggregate.ts` contain **zero** occurrences of the string `trust` — measured with `grep -c`, both 0 — so the anonymous contribution path cannot reach person trust at all. **Separately, and this is the finding:** TRV2-01's own stated evidence bar is *"Sensor/aggregate fixtures generate zero person Trust effects"*, and **no such fixture exists**. If `recordTrustEvent` were added to `sensingCoverageAggregate.ts` tomorrow, nothing in the suite would go red. A19 stays `C` for what A19 claims; the missing fixture is §16.6's first cross-lane request. |
| **A18** (TRV2-02's mapping) | §12.6 calls TRV2-02 a duplicate of A18. Correct for the first criterion. The second — *"no reverse lookup of anonymous contributors"* — is a different obligation with different evidence that A18's cell does not carry: migration 2315's postconditions RAISE on **any** foreign key and on any identity-shaped column name, asserted at `artifacts/api-server/src/test/sensingAnonStore.test.ts:89#a stronger postcondition RAISEs on ANY foreign key` (43/43 green at this tree). Evidence added; verdict unmoved. |
| **TV-0e / TV-2c** (TRV2-12's mapping) | §14.5 began this correction and it is completed here. The two `NB`s read as "no badge exists", and the *component the plan specifies* genuinely does not. But a badge **does** render, and it reads the wrong column: `travel-buddy-standalone/src/components/layover/LayoverPeopleSection.tsx:182#{b.verified && <BadgeCheck` is driven by the legacy `profiles.verified` boolean, not by `verification_level`. `travel-buddy-standalone/src/components/interaction/UserIdentityLink.tsx` — the component the plan names as the badge's home — contains the string `verified` **zero** times. So TRV2-12's first criterion is not unbuilt but **wrong**: today's indicator asserts a verification state the identity pipeline cannot produce. Neither `NB` moves. `OWNER — D-BADGE`, then the client lane. |
| **§14.5's citation claim** | §14.5 states *"`check:doc-citations` reports **zero** census-trust failures"*. At this tree it reported **two**, both for one citation: `census-trust.md:738#TV-5b` named a five-line range in `services/media/MediaProjectionService.ts` ending at 112, for a `.select` call whose whole anchor is on line **109**. **Repointed** to line 109 by reading the file, not by adding an offset. A citation defect, not a verdict defect — the read it names is real, at the line it now names. After the repoint, census-trust's contribution is 0 findings again; the repo-wide exit stays 1 for four documents this lane does not own. |

### 16.4 Restated headline — denominator **108**

> **Trust, at this tree: 108 requirements · 82 BUILT-AND-CORRECT · 17 BUILT-BUT-WRONG ·
> 7 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 99 / 108 = 91.7 % · CORRECT 82 / 108 = 75.9 %.**
>
> Against §14.8's 93-row figure of 72 / 14 / 6 / 1 → CONSTRUCTED 92.5 %, CORRECT 77.4 %:
> **CONSTRUCTED −0.8 points, CORRECT −1.5 points.** Ten of the fifteen new rows are `C`, and both
> percentages still fall — because the gap was found by widening the population, not by finding new
> defects. That is the correct direction for a denominator correction and the whole reason the
> figure is restated rather than left at 77.4 %.
>
> The retired 52-row headline of CORRECT 96.2 % is not comparable to any number on this page.

| BUILT-AND-CORRECT | **82** |
|---|---|
| BUILT-BUT-WRONG | **17** |
| NOT-BUILT | **7** |
| CANNOT-VERIFY | **2** |

*This supersedes §14.8 under LAST-STATEMENT-WINS. §14.8 is the state before the specs' prose was
enumerated and is left in place because this file is append-only. §15's "no headline moves" also
stands as written: §15 moved no row, and this section's movement is a denominator correction, not a
re-grade of anything §15 touched.*

**The two CANNOT-VERIFY rows, with the evidence and the supplier, so neither is a parking space:**

| Row | Evidence that would settle it | Who |
|---|---|---|
| TRV2-10 | A written **D-REVERSAL** ruling: for each of admin revocation, upheld appeal and account deletion — does the derived trust effect reverse, decay or persist; if it reverses, by a counter-event or by deleting the original; and how long does derived evidence about an erased subject survive? | OWNER |
| TV-U2 | A **D-SCORING** ruling. "All twelve, ratify as v1" is complete. | OWNER |

**What D-SCORING does and does not block, stated plainly.** Exactly **one** of the 66 enumerated
clauses is blocked on it, and it is the no-regression clause — not because the scoring gap is small
but because *neither authoritative document states a scoring requirement at all* (`03-TRUST-v2.md`
says so in its first paragraph and again at L40). What D-SCORING makes unverifiable is the **policy
correctness of six rows whose structural correctness this census certifies**: C2, C8, C9, C12, C13,
C27. Those six are `C` for doing what the code says they do. None is graded against an approved
policy, because there is not one. They are **not** re-graded here and **not** promoted.

**D-OVERRIDE.** One v2 prose clause (V2-P8 in compliance-v1.md, mapped onto C22 and therefore not counted again here) and C22
itself are graded **against the CAP ruling**, as §15 ruled: ceiling semantics ratified, the lost-
upsert defect fixed and pinned, PIN deliberately not built. Neither is graded against PIN, and none
of §15.5's four LATER-WORK items is counted as a gap — they are the owner's deferral.

### 16.5 Checks, with exit codes

| Check | Exit | Reading |
|---|---|---|
| `check:census-integrity` (`src/scripts/checkCensusIntegrity.ts`) | **0** | Before this section: trust parsed at 93 rows, `C=72 W=14 N=6 X=1`, `0 counted where this tool cannot read`. **After, re-run: 108 rows, `C=82 W=17 N=7 X=2`, denominator 108, `0 counted where this tool cannot read`** — the tallier and §16.4 agree row for row, which is the check §12's own §2.B note exists to force. The first run after this section was written read only 97 rows, because the ids were spelled `V2-P2`/`VF-G1` and `parseIdCell` recognises neither shape; they were renamed into this census's `TV-` grammar rather than the tool being changed, which is not this lane's file. |
| `scripts/check-doc-citations.mjs` | 1 repo-wide, before and after | census-trust contributed **2** findings before this pass (one citation, at `docs/architecture/census-trust.md:738#TV-5b`), **0** after the repoint; repo-wide totals moved 2/125/263 → 2/**124**/**253**. Every citation this section adds is anchored, and the repo-wide UNANCHORED count is **6405 against a ceiling of 6434** with this section and `compliance-v1.md` both in the tree — the ceiling was not raised to fit them. The repo-wide red belongs to `docs/discovery/ROADMAP.md`, `census-compass`, `census-passport` and `census-highlights-memories`, none of which this lane touched. |
| `scripts/check-citation-symbols.mjs` | 0 | 138 symbol-naming citations judged, 0 naming a symbol the cited file lacks, 44 misplaced against a ceiling of 60 — **zero of the 44 are census-trust's**. |

Suites re-executed at this tree, all green: `trust` 45/45 · `trust-integration` 70/70 ·
`trustCensusRepairs` 18/18 · `trustProfileUnreadableDowngrade` 5/5 ·
`verificationWebhookSignature` 28/28 · `verificationProviderNormalization` 25/25 ·
`verificationRetention` 7/7 · `verificationProviderErasure` 6/6 ·
`verificationLevelVocabulary` 3/3 · `verificationTrustIdempotency` 3/3 ·
`adminUnverifyRevokesIdLevel` 5/5 · `intelScopedTrustApply` 19/19 · `sensingAnonStore` 43/43 ·
`rentBuddyKycGate` 12/12 · `ageGate` 6/6.

**No test was written this pass.** That is a scope statement: this lane owns two documents. Every
green claim above rests on a suite that already existed and was re-run here rather than quoted, and
the one clause that needs a test which does not exist (TRV2-01's fixture) is graded on that basis
and handed on rather than decorated into a pass.

### 16.6 Cross-lane requests

1. **A sensor/aggregate zero-trust fixture.** TRV2-01 names it as the required evidence and it does
   not exist. A registered suite asserting that the anonymous sensing contribution and
   coverage-aggregate paths emit no `trust_events` row closes the one criterion behaviour alone
   cannot. New file under `artifacts/api-server/src/test/`; not this lane's to write.
2. **TV-6c (VF-6c), attempts-per-verified-user monitoring.** Blocked on nothing. A count of
   `identity_verifications` rows per user against the verified subset, surfaced where an operator
   reads it, closes the row. Cheapest open clause in either spec.
3. **TV-U1 (V2-P2), the compatibility-score merge.** `services/rentBuddy/CompatibilityScoreService.ts` and
   `routes/rentABuddyMarketplace.ts` are the Rent-a-Buddy lane's files. Whether weighting person
   Trust at 8 inside one emitted 0–100 number is the merge `docs/specs/upgrades-v2/03-TRUST-v2.md:9#Never merge them into one score` forbids, or the
   ranking input A16 already ratifies, is a **reading the owner has** and this lane did not take.

### 16.7 What would turn THIS section's claims red

* Any of the fifteen suites in §16.5 failing at this tree — they were run, not remembered.
* A sixteenth or seventeenth prose obligation being found in either document: the enumeration rule
  and all 14 exclusions are written out in `compliance-v1.md` §1 precisely so a reader can check
  the arithmetic rather than trust it.
* `check:census-integrity` reading anything but 108 rows / `C=82 W=17 N=7 X=2` for trust.
* `sensingAnonStore.ts` or `sensingCoverageAggregate.ts` gaining a `trust` reference — TRV2-01's and
  TRV2-02's substance falls and, which is §16.6's first request, **nothing would fail**.
* `IMPLEMENTED_PROVIDERS` gaining a non-mock entry without a sandbox transcript: `TV-U9` and `TV-U11`
  both fall in the same commit.
* Either spec file changing. The enumeration is against `7d1f2d498`; both sha256s are recorded in
  `docs/specs/upgrades-v2/SOURCE-MANIFEST.json`, which is where a drift would show.

---

## 17. B4 — two rows built, one privacy decision sharpened, 2026-09-14

*Same 108-row denominator and the same counting rule as §16. Two rows move. No migration was
written or applied, no flag flipped, no scoring parameter touched, and no production write was
made. One read-only production query was run and is quoted in §17.3.*

**§16's `TV-7a` reading is superseded and was RE-VERIFIED here, not quoted.** The backlog item
that commissioned this pass (`reconciled-baseline-v1.md` §8, B4) describes `TV-7a` as an open
GDPR erasure hole with `requestProviderDeletion` "called from nowhere". That was true of §12.4
and was closed by **§13.1**, which is the last statement on the row. Re-measured at this tree
rather than accepted: `services/identityVerification/providerErasure.ts:58#export async function requestProviderDeletionForUser(`
is called at `services/accountDeletion/AccountDeletionService.ts:1107#const provErasureOk = await step(steps, "request_provider_verification_deletion", async () => {`,
which runs **before** `services/accountDeletion/AccountDeletionService.ts:1121#const verOk = await step(steps, "delete_identity_verifications", async () => {`,
and `test/verificationProviderErasure.test.ts` is **6/6 green at this tree**. The row stays `C`.
See §17.4 for what that does and does not entitle anyone to say.

### 17.1 Verdict changes

| id | Was | Now | Evidence at this tree |
|---|---|---|---|
| TV-1a | W | **C** | The fourth criterion is met and the other three were re-executed, not quoted. The session insert now writes the status the plan names: `routes/verification.ts:257#status:`. `created` is not an arbitrary pick between two legal values — it is the column default AND the first state of the lifecycle the schema documents in a comment directly above the CHECK (`db/migrations/0161_identity_verification.sql:28#status text not null default 'created'`, `db/migrations/0161_identity_verification.sql:29#check (status in ('created','pending','processing','verified','failed','expired','canceled'))`). Writing `pending` meant no row in the table was ever in the state the schema calls the beginning, so anything later asking how many sessions were opened but never started would measure zero of them forever — including §17.1's own TV-6c metric. **Behaviour is unchanged and this row does not pretend otherwise:** all three of `created`/`pending`/`processing` are live to `uq_identity_verifications_active`, to this route's own 23505 recovery read, to `retention.ts` (which purges neither), and to the client poll. What moves the row is that the stated criterion is now met. **RED 3 tests / 2 pass / 1 fail → GREEN 3/3** (`test/verificationSessionCreatedStatus.test.ts`); reverting the one literal returns it to **2/1**. The suite asserts the value the route actually SENT, read out of the recorded insert rather than out of the source, plus a control requiring that value to be one the route's own active-session recovery looks for — so a status outside the live set fails even though it is not `pending` — plus a no-regression control on the 201 and its `redirectUrl`. |
| TV-6c | NB | **C** | Built. V-6 states two obligations in one sentence and only the control existed; this is the measurement. `services/identityVerification/attemptMetrics.ts:145#export async function computeAttemptsPerVerifiedUser(` computes attempts per verified user, with the plan's figure exported rather than re-typed (`services/identityVerification/attemptMetrics.ts:57#export const ATTEMPT_FRICTION_THRESHOLD = 2.0;`), and it has a **reachable caller** — `routes/admin.ts:3629#router.get("/admin/verification/attempt-metrics", async (req, res) => {`, behind `requireAdmin`. A module with no caller would be the exact defect TV-7a was, so the route is part of the row rather than a follow-up. **The definition is stated because it is a choice:** numerator and denominator are both scoped to users who reached `verified`. The plan calls >2.0 "UX friction worth fixing", and friction is what a user pushes through on the way to a result — including users who never verified would let abandonment (one session, then gone) pull the figure toward 1.0 and make a painful flow read as healthy, which is the wrong direction for a threshold meant to raise an alarm. **Both non-answers are distinguishable from "healthy", which is the whole of the fail-closed work here:** an unreadable table throws (`services/identityVerification/attemptMetrics.ts:124#REFUSING to report an attempts-per-verified-user figure`) and the route answers 503, because supabase-js resolves on a read error and an unbound one would render as `0 attempts, no friction` for as long as the fault lasted; and zero verified users is its own state with `average: null` and `exceedsThreshold: null` (`services/identityVerification/attemptMetrics.ts:167#state: "no_verified_users",`), **not** `0.0`/`false` — which matters on the first reading rather than in theory, because production holds 0 verification rows today (§17.3). **RED 9 tests / 6 pass / 3 fail → GREEN 9/9** (`test/verificationAttemptMetrics.test.ts`). Five mutations: M1 un-mount the route **6/3**; M2 drop the read-error throw **7/2**; M3 report `0.0`/`false` for an empty denominator **8/1**; M4 widen the denominator to all users **7/2**; M5 `>=` for `>` at the threshold **8/1**. |

### 17.2 Headline

> **Trust, at this tree: 108 requirements · 84 BUILT-AND-CORRECT · 16 BUILT-BUT-WRONG ·
> 6 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 100 / 108 = 92.6 % · CORRECT 84 / 108 = 77.8 %.**
>
> Against §16.4's 108 · 82 / 17 / 7 / 2 → CONSTRUCTED 91.7 % · CORRECT 75.9 %:
> **CONSTRUCTED +0.9 points, CORRECT +1.9 points.** Two rows, both built and both pinned by a
> failing-first suite. B4's target of "~90 %" referred to CONSTRUCTED, which was already 91.7 %
> before this pass began; the honest reading of B4 is that **22 of the 24 non-`C` rows did not
> move, and §17.5 names the blocker and the owner for every one of them.**

| BUILT-AND-CORRECT | **84** |
|---|---|
| BUILT-BUT-WRONG | **16** |
| NOT-BUILT | **6** |
| CANNOT-VERIFY | **2** |

*This supersedes §16.4 under LAST-STATEMENT-WINS, and supersedes nothing else: the denominator,
the mapping decisions and every other verdict in §16 stand exactly as written. Only `TV-1a`
(W → C) and `TV-6c` (NB → C) moved, both in §17.1.*

### 17.3 D-DOB — which column should be the single source of truth, and why the decision is not next

**Recommendation: `identity_verifications.is_over_18`. It cannot be implemented next, and the
reason is a second decision the record did not previously connect to it.**

The two columns are not redundant spellings of one fact, which is how §12.4 and §14.6 both read
them. They carry **different claims**:

| | `profiles.date_of_birth` | `identity_verifications.is_over_18` |
|---|---|---|
| Who asserts it | the user, about themselves | the ID-check provider, from a government document |
| How it is written | `PATCH /profile` (`routes/profile.ts:512#dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "dateOfBirth must be YYYY-MM-DD").nullable().optional(),`), validated only for format, past-ness, and a claimed age ≥ 18 (`routes/profile.ts:603#if (ageYears < 18) {`) | `routes/verification.ts:150#is_over_18:     result.isOver18   ?? null,`, on **every** provider result state, not only success |
| Who reads it as a gate | every age gate in the product, e.g. `lib/travelerVerification.ts:66#const dateOfBirth = (row["date_of_birth"] as string` | **nothing** |
| Privacy weight | a full date of birth: directly identifying, and a credential-recovery answer | one derived bit |

Four reasons the verified bit is the right source of truth, in descending order of force:

1. **The self-asserted one gates nothing.** A user types any date that clears "in the past" and
   "≥ 18" and is through. Every 18+ gate in the product — including the Rent-a-Buddy booking
   gate, which pairs strangers in person — is therefore an attestation checkbox wearing a gate's
   clothes. This is the reason, and it does not depend on the invariant at all.
2. **It is what the requirement says.** TV-5b names `is_over_18` "from the latest verified row"
   verbatim.
3. **It is what privacy invariant 2 says**, and `0161_identity_verification.sql:8#We NEVER store date of birth. Age gating stores a derived boolean only.`
   writes it into the schema's own header.
4. **It is the smaller datum.** Honouring the invariant deletes a directly-identifying field and
   replaces it with one bit.

**And it cannot be built next.** A read-only query against production (`ajrurzioarfkagpuxfnb`,
2026-09-14) returns:

| `identity_verifications` rows | verified rows | rows with `is_over_18` set | profiles | profiles with a DOB | profiles at an ID `verification_level` |
|---:|---:|---:|---:|---:|---:|
| 0 | 0 | 0 | 58 | 7 | 0 |

Nothing can produce an `is_over_18` today: `services/identityVerification/readiness.ts:67#const IMPLEMENTED_PROVIDERS = new Set<string>(["mock"]);`
admits only the mock, which the factory refuses in production. So migrating the gates onto the
verified signal now would refuse every 18+ feature to all 58 users, permanently, until a vendor
exists. **D-DOB is therefore sequenced behind D-PROVIDER, and §14.6's TV-P2 and TV-5b rows are
wrong to present D-DOB as independently actionable.** The order is: D-PROVIDER → a provider in
`IMPLEMENTED_PROVIDERS` → users can hold a verified `is_over_18` → migrate the gates → drop the
column. Nothing before the first step changes anything a user can do. Neither row moves.

**A defect on the same columns that no row states, and that does NOT depend on D-DOB.** A
provider result of `is_over_18: false` — `failure_reason: "underage"`, which both real adapters
normalize (`services/identityVerification/stripeIdentity.ts:173#if (result.failureReason === "underage") result.isOver18 = false;`,
`services/identityVerification/persona.ts:134#if (result.failureReason === "underage") result.isOver18 = false;`) — has **no consequence
anywhere in the product**. A repository-wide search at this tree returns, for `is_over_18` outside
tests, only that write and the status route's SELECT list; the client surfaces it as a display
field (`travel-buddy-standalone/src/services/verification.ts:74#isOver18:          raw.is_over_18 ?? null,`)
and no gate consumes it. So a user whose government document proves they are a minor keeps the
adult date of birth they typed and passes every age gate, including the booking gate. That is
true under **either** direction of D-DOB — under (a) `is_over_18` is the gate; under (b) a
verified contradiction of a self-assertion should still win — so closing it decides nothing and
is not blocked on D-DOB. It is **not** built here because the gates live in
`routes/{meetups,requests,events,profile}.ts`, `routes/mediaFeed.ts` and
`services/media/MediaProjectionService.ts`, none of which this lane owns, and because "what
happens to a verified minor" (refuse the gate / suspend / age-restrict the account) is a product
answer, not a wiring one. Cross-lane request in §17.6.

### 17.4 What this section does NOT establish

* **Nothing here is deployed.** Both changes are unmerged commits on a detached HEAD in a
  worktree. `TV-1a` and `TV-6c` are `C` against this tree, not against production.
* **TV-7a's `C` is a statement about the branch.** The erasure ordering holds and is tested
  here; production runs whatever is deployed, and this lane measured deployment nowhere. The
  provider call is also still a no-op in every environment, because the mock is the only
  implemented provider — which is correct (the mock has no copy to redact) and is **not** the
  same as a redaction having been performed at a vendor.
* **The two new suites are not in the curated `test` run.** `check-test-registration` reports
  both as unregistered; `package.json` is outside this lane's ownership. Until the two paths are
  added (§17.6) these suites pass only when run by name, which is how every count in §17.1 was
  produced.
* **No row was closed on a production read.** The §17.3 query informs a recommendation; it grades
  nothing.

### 17.5 The 22 rows that did not move, and whose call each one is

Grouped by blocker. Every one was checked against this lane's ownership before being left.

| blocker | rows | who, and what exactly is needed |
|---|---|---|
| **D-PROVIDER** (O4) | TV-6a, TV-6b | OWNER. A vendor choice, an account, API keys, a webhook secret. Not startable: an adapter that cannot be sandbox-tested is the mock-counted-as-complete this census forbids. **Also now blocks D-DOB** (§17.3), which was not previously recorded. |
| **D-DOB**, behind D-PROVIDER | TV-P2, TV-5b | OWNER, then the gate lanes. §17.3 gives the recommendation and the reasons; the decision is a privacy commitment and is not a lane's to amend. |
| **D-SUSPENSION-UX** (O5) | TV-4b | OWNER. Read-only suspended state vs ratifying the blanket 403; and whether a banned user is signed out. |
| **D-REVERSAL** (O5) | TRV2-10 | OWNER. Correctness is defined by "the **defined** policy" and none is defined; grading it `C` would promote current behaviour to specification. |
| **D-SCORING** (O2) | TV-U2 | OWNER. "Current *approved* behavior" names an approval that does not exist. |
| **D-BADGE** | TV-0e, TV-2c | OWNER (wording, colours), then the client lane. |
| **D-MODACTION-SHAPE** + a migration | TV-0a, and 2 of TV-4a's 5 criteria | OWNER, then the integration owner numbers a migration. `moderation_actions` has no `report_id` and no `expires_at`, so "suspend with expiry" and the report→action link are not expressible. **This lane does not write migrations.** |
| **D-MODACTION-FK** + a migration | TV-P3 | Same. CASCADE→SET NULL convergence. |
| **D-RESTRICTION-REACH** | TRV2-08 | OWNER. A product scope question: which Compass/Discovery/social/booking actions refuse a restricted user. |
| **DEPLOY** | A6, TV-1c, TV-U8 | Owner-run release. TV-1c waits on migration `2870` reaching a database; A6 is defined as a production measurement; TV-U8's database half cannot be exercised until 2870 applies. |
| **CLIENT LANE** (`travel-buddy-standalone/**`) | TV-2a, TV-2b, TV-2d, TV-5a, TV-7c | Not owned here. TV-2b's "what we never store" section is the one with server-side content already enumerable, from `services/identityVerification/types.ts` and the two adapter headers. |
| **RENT-A-BUDDY LANE** | TV-U1 | `services/rentBuddy/CompatibilityScoreService.ts`. Not owned here, and the reading is contestable (§16.2). |
| **TRUST-ADMIN ROUTE LANE** — *newly unblocked* | C22 | **Its decision is already made.** §15.1 ruled D-OVERRIDE (CAP now, PIN later behind a flag) and §15.3 fixed the defect it exposed; what keeps C22 `W` is only that no route calls `adminOverrideScore`. Settled by `POST /admin/trust/users/:userId/score-override` on `routes/trust-admin.ts` behind `requireAdmin`, plus a route test asserting the ceiling. **`routes/trust-admin.ts` is not in this lane's ownership**, so it is a cross-lane request rather than owner-blocked — a correction to its §14.6 classification, which names D-OVERRIDE as the blocker. |
| **ADMIN ROUTE LANE — partially this lane, deliberately not taken** | TV-4a (3 of 5 criteria) | `routes/admin.ts` **is** owned here, and the category filter, the richer subject snapshots and a route that writes `moderation_reports.status` are all buildable without a migration. Not built: the row cannot reach `C` while two of its five criteria wait on D-MODACTION-SHAPE, so the work would be real product value with no verdict move, and this pass was scoped to rows that could honestly close. Flagged rather than silently skipped — the live defect is that **nothing updates `moderation_reports.status`, so the moderation queue can only grow** (re-confirmed by grep at this tree). Recommended as its own item. |
| **TV-P0** — partially buildable, cannot reach `C` | TV-P0 | Invariant 1's encoding holds; invariant 3 is contradicted by the schema (CASCADE) and needs a migration; invariants 4 and 5 are runtime throws, not type or schema constraints. A shape guard for `identity_verifications` could be added under `src/test/` by this lane, but it would close none of the failing criteria, so it is named rather than done. |

### 17.6 Cross-lane requests

1. **`package.json` — register two test files.** Append to the `test` script:
   `src/test/verificationSessionCreatedStatus.test.ts src/test/verificationAttemptMetrics.test.ts`.
   `check-test-registration` names both today. Without this the two suites in §17.1 never run in
   the curated pass. `package.json` is outside this lane's ownership and was not edited.
2. **`routes/trust-admin.ts` — wire C22.** See §17.5. The decision is made; the route is one
   session's work and this lane does not own the file.
3. **Gate lanes — a verified `is_over_18: false` must have a consequence.** See §17.3. Needs a
   product answer for what that consequence is, then the gate files.
4. **`moderation_reports` has no acting route.** See §17.5, TV-4a.

### 17.7 Citation repairs made by this pass, called out rather than buried

Three citations at census lines 719, 1252 and 1275 anchored `routes/verification.ts` line 239 to
the full literal that line used to hold — the `status:` key followed by the old `pending` value.
This pass changed that value, so the anchor text stopped existing. The needle was **narrowed to
`status:`** (the citation now reads `routes/verification.ts:257#status:`), which is genuinely at
line 239, rather than repointed at the new value — repointing would have made three superseded
rows assert something they never said. **The prose of all three rows is unchanged and still describes the pre-fix state, which is
what an append-only census is for.** No verdict cell was touched.

Both source edits were deliberately made **line-count-neutral over every cited region**, because
the first attempt was not: a new import line and a mid-file route insertion in `routes/admin.ts`
shifted 44 anchors in this census and 9 more in `11_API_Specification.md`, `census-sensing.md`,
`trust-unproduced-vocabulary.md` and `compliance-v1.md` — three of which this lane may not edit.
The import was folded onto an existing line and the route appended after the last cited line
(`routes/admin.ts:3629#router.get("/admin/verification/attempt-metrics", async (req, res) => {`), which is why it sits at the end of the file rather than beside the
other moderation routes.

### 17.8 Checks, with exit codes

| check | result |
|---|---|
| `check:census-integrity` | **PASS**. Recomputes per-census counts from the tables. |
| `check:census-row-move-labels` | **PASS**, 0 labels naming another row's object. |
| `scripts/check-doc-citations.mjs` | **2 / 124 / 127 before this pass and 2 / 124 / 127 after** — unresolved / broken-anchor / broken-backticked. **Zero new findings**, and census-trust's own contribution is 55 both before and after. UNANCHORED is 6405 against a ceiling of 6434; the ceiling was not raised. |
| `tsc --noEmit` | No diagnostic in any file this pass touched. |
| Regression suites, re-run at this tree | `verification.test.ts`, `trust-integration.test.ts`, `adminUnverifyRevokesIdLevel.test.ts`, `verificationProviderErasure.test.ts`, `verificationStatusUnreadableProfile.test.ts`, `verificationWritesIssued.test.ts`, `verificationRetention.test.ts`, `ageGate.test.ts` plus both new suites: **131 / 131 green**. |

### 17.9 What would turn THIS section's claims red

* `routes/verification.ts:257#status:` reading anything but `created` — `test/verificationSessionCreatedStatus.test.ts` goes 2/1.
* `computeAttemptsPerVerifiedUser` resolving instead of throwing on a read error, or returning
  `0`/`false` for an empty denominator — M2 and M3.
* The `/admin/verification/attempt-metrics` route disappearing or losing `requireAdmin` — three
  route cases go red.
* A second writer appearing for `profiles.date_of_birth` or a first reader for `is_over_18` as a
  gate — either would change §17.3's measurement and the recommendation that rests on it.
* `IMPLEMENTED_PROVIDERS` gaining a member without TV-6b being re-graded — §17.3's "nothing can
  produce an `is_over_18` today" would no longer hold, and D-DOB would become actionable.
* Either new suite being registered and then failing in the curated run.

---

## §18 — Independent verification of the identity-foundation build. ONE ROW MOVES, and two claims are REFUSED

`head_commit: 608c5aa09`. Written by the integration lead, who is the only author of verdicts
here, and **only after** an independent Verification role re-derived every claim against the code.
Implementation's own report was deliberately withheld from that role.

### 18.1 `C22` moves **W → C** — its own settlement condition, quoted and met

§15 wrote the condition into the row itself:

> *"**What would settle it:** a `POST /admin/trust/users/:userId/score-override` on
> `routes/trust-admin.ts` behind `requireAdmin`, plus a route test asserting the ceiling on the row."*

Both halves are now true, and neither is taken on the builder's word:

- The route is `artifacts/api-server/src/routes/trust-admin.ts:404#router.post("/admin/trust/users/:userId/score/override"` — behind
  `requireAdmin`, mounted at `artifacts/api-server/src/routes/index.ts:238#trustAdminRouter`,
  **awaiting** `adminOverrideScore` and returning the read-back `persistedScore` and
  `ceilingBinding` rather than a bare `ok`.
- Verification re-ran all four of §15.4's named mutations. **All four go red**, including P4
  (inverting the ceiling comparison in `TrustScoreService`), which reddens 16 cases across six
  describe blocks — so the CAP semantics the owner ruled are pinned by behaviour, not by a
  comment.

**One honest discrepancy:** the built path is `/score/override`, the row wrote `/score-override`.
A slash where the row wrote a hyphen. The criterion is the capability and its test, both of which
hold; the spelling difference is recorded rather than smoothed over.

`C22` therefore satisfies §LANE-RULES 5 — a reachable caller now exists. **W → C.**

| id | was | now | evidence |
|---|---|---|---|
| C22 | W | **C** | **The row's own settlement condition, met and independently re-derived.** §15 wrote it in: *"a `POST /admin/trust/users/:userId/score-override` on `routes/trust-admin.ts` behind `requireAdmin`, plus a route test asserting the ceiling on the row."* The route is `artifacts/api-server/src/routes/trust-admin.ts:404#router.post("/admin/trust/users/:userId/score/override"`, behind `requireAdmin`, mounted at `artifacts/api-server/src/routes/index.ts:238#trustAdminRouter`; it **awaits** `adminOverrideScore` and returns the read-back `persistedScore` and `ceilingBinding` instead of a bare `ok`, so a ceiling that did not persist cannot be reported as one that did. An independent Verification role — given the checklist and the code but **not** the builder's report — re-ran all four of §15.4's named mutations and **all four go red**; P4, inverting the ceiling comparison at `artifacts/api-server/src/services/trust/TrustScoreService.ts:266#Math.min(cur, row.ceiling_score)`, reddens 16 cases across six describe blocks, so CAP semantics are pinned by behaviour rather than by a comment. The built path spells `/score/override` where the row wrote `/score-override`; the capability and its test are what the criterion names, and the spelling difference is recorded rather than smoothed over. **Turns red if** any of §14.4's four characterization assertions starts failing, if the route loses `requireAdmin`, if `adminOverrideScore` stops being awaited, or if `ceilingBinding` is reported unconditionally. |

> **Trust, at this tree: 108 requirements · 85 BUILT-AND-CORRECT · 15 BUILT-BUT-WRONG ·
> 6 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 100 / 108 = 92.6 % · CORRECT 85 / 108 = 78.7 %.**
>
> Against §17's 108 · 84 / 16 / 6 / 2 → CONSTRUCTED 92.6 % · CORRECT 77.8 %: **CORRECT +0.9
> points, CONSTRUCTED unchanged**, because the single move is `W → C` and both letters are
> inside CONSTRUCTED. One row, `C22`, on its own stated settlement condition, independently
> re-derived — §18.1.
>
> **This restatement is the document's last statement and the one to quote.** `check:census-integrity`
> caught its absence: §17's headline still read 84 / 16 after §18.1 had moved the row, and the
> tool refused the file with *"a headline that stopped describing the table underneath it"*.
> That is the guard doing exactly what it exists for, on the integration lead's own edit.

| BUILT-AND-CORRECT | **85** |
|---|---|
| BUILT-BUT-WRONG | **15** |
| NOT-BUILT | **6** |
| CANNOT-VERIFY | **2** |

*This supersedes §17.2 under LAST-STATEMENT-WINS and supersedes nothing else: the denominator,
every mapping decision and every other verdict in §17 stand exactly as written. Only `C22`
(W → C) moved, in §18.1.*

### 18.2 Two claims REFUSED, and `TV-5b` stays **NB** because of it

Verification declined to confirm that the verified-minor contradiction rule closes age gating, and
the integration lead re-checked both findings personally before accepting them.

**The rule reaches one route family, not the product.** Round 1 placed it in
`lib/travelerVerification.ts#loadTravelerIdentity` on the stated reasoning that the helper had six
consumers. **That premise is false.** `grep -rln loadTravelerIdentity --include=*.ts` returns four
non-test files and all four are Rent-a-Buddy (since 2026-12-29 only `routes/rentABuddy.ts` and `routes/rentABuddyRollout.ts` still call it; the short booking request reaches it through `enforceBookingCreationGates`). Seven further age gates read
`profiles.date_of_birth` directly and call the helper **zero** times — measured, per file:

| file | `date_of_birth` reads | `loadTravelerIdentity` calls |
|---|---:|---:|
| `routes/meetups.ts` | 4 | **0** |
| `routes/requests.ts` | 2 | **0** |
| `routes/events.ts` | 9 | **0** |
| `routes/mediaFeed.ts` | 2 | **0** |
| `routes/discovery.ts` | 4 | **0** |
| `routes/profile.ts` | 4 | **0** |
| `services/media/MediaProjectionService.ts` | — | **0** |

So a traveller whose government-ID check returned `is_over_18: false` still keeps the adult
birthday they typed and can RSVP to an 18+ meetup, accept an 18+ circle invite, join an
age-restricted event and its waitlist, be served adult media, and appear in age-restricted
discovery. **`TV-5b` stays `NB`.**

**The request route now shares the booking checks.**
The earlier test demonstrated that the request route could accept a verified minor
when no launch control matched. The route at
`artifacts/api-server/src/routes/rentABuddySpec.ts:391#router.post(` now calls
`artifacts/api-server/src/routes/rentABuddySpec.ts:498#if (!await enforceBookingCreationGates({`.
The shared gate checks age and both parties’ eligibility at
`artifacts/api-server/src/routes/rentABuddy.ts:1847#if (!await refuseKnownMinorTraveler(serviceClient, res, userId)) return false;`.
This review covers the server change. It makes no claim about current production data.

### 18.3 A test that did not notice its own mutation

`artifacts/api-server/src/test/trust-integration.test.ts:677#DEFECT` — *"DEFECT 4 — a failed
recalculation is NOT reported as a successful lift"* — **stayed green** when Verification restored
the fire-and-forget call, which is the mutation its own comment names. It passes because the
`trust_profiles` read-back throws on that fixture for an unrelated reason. The property is still
covered — three other cases caught the mutation — but **this case's stated red-condition is a
lie and must not be relied on as the pin.** Queued for repair.

This is the finding that most justifies the three-role split: a builder who writes both the fix
and its pin cannot discover that the pin passes for the wrong reason.

### 18.4 `IDF-53` was mis-classified as blocked by nothing

The Requirements checklist recorded `IDF-53` — the polluted audit vocabulary — as
`Blocked by: NOTHING`. It is blocked on a migration. Implementation declined to build it and was
right to: `trust_admin_actions_action_type_check` admits exactly nine values and `update_setting`
is not among them, **confirmed read-only on production**. Verification added the part that makes
the refusal clearly correct rather than merely cautious: that insert is fire-and-forget with a
swallowed `catch`, and supabase-js **resolves** on a database error rather than throwing — so the
`23514` would not even reach the `.catch`, and the rename would have silently produced *no audit
row at all*.

Nothing anywhere pins the nine-value vocabulary today, so any future edit to an `action_type`
string ships green and drops audit rows in production. A value-level assertion needs no migration
and is queued.

### 18.5 What §18 does NOT claim

Everything above is read against `608c5aa09` on `claude/sweet-fermat-fmx7up`. **BUILT ON BRANCH IS
NOT MERGED.** `main` is `014a25d56`; the 32 migrations `2778–2870` exist in no database;
`IMPLEMENTED_PROVIDERS` admits only `"mock"` and both real adapters throw. `C22`'s `C` is a
statement about this tree, not about a running system, and no user has ever been ID-verified in
production.

---

## §19 — The redaction handle, graded. ONE ROW MOVES; five sentences in this document are now stale

Written by the INTEGRATION OWNER against `fe776c998`, integrating the Sensing/Trust lane.
Old verdicts below are read from `CENSUS_INTEGRITY_DUMP=ALL`, never from the lane's prose —
§16.6's rule, and it mattered here: the lane's report and the dump agreed on both rows, which is
a fact I could only state after checking.

### §19.1 The verdict move

| **ID** | **was** | **now** | why |
|---|---|---|---|
| **TV-5b** | **N** | **W** | The row names two conjuncts: the 18+ gates *"reading `is_over_18` from the latest verified row"* **and** *"showing a 'verify to access' gate rather than hiding silently"*. The first is BUILT and I re-measured it rather than accepting it: `artifacts/api-server/src/lib/gateAge.ts:80#export type GateAge` is a three-state union — `ok` \| `verified_minor` \| `unreadable` — with no common `age` member, and NINE modules cross it (`routes/events.ts`, `meetups.ts`, `requests.ts`, `profile.ts`, `mediaFeed.ts`, `discovery.ts`, `services/media/MediaProjectionService.ts`, `compass/CompassTools.ts`, `compass/CompassSocialEngine.ts`). The second is ABSENT: `grep -rn "age_requirement\|age_verification_unavailable\|verified_minor" travel-buddy-standalone/src travel-buddy-standalone/app` returns **nothing** — not one client file names the refusal the server produces, so a refused verified minor sees whatever a generic error path shows. `travel-buddy-standalone/src/components/AgeGate.tsx:258#Age verification required` is the app's entry DOB wall, collecting a birthdate and calling `onVerified()`; it is not the gate this row asks for and links to no verification flow. Half built is not N and it is not C. |

**Not moved, and the refusal is the point.** The lane raised **TV-7a** as *"C over a half-delivered
column until `fe776c998`"*. Dump says `C`, and `C` it stays: TV-7a grades the ERASURE ORDERING, and
that ordering was correct the whole time. What was broken was the column feeding it — which is
TV-P3's object, and TV-P3 is `W` and remains `W`, because the client half of provider erasure is
still unbuilt. Regrading TV-7a would move a row on evidence belonging to a different row.

### §19.2 What was built, and what it is NOT

`fe776c998` persists `provider_verification_ref` for every session status rather than only
`verified`. `artifacts/api-server/src/services/identityVerification/providerErasure.ts` reads that
column **and nothing else**, so a failed, expired or canceled attempt — which uploaded exactly the
same government ID as a successful one — left a copy at Stripe or Persona that
`requestProviderDeletionForUser` reported as *"nothing to redact"*, permanently, for us and for the
user. Seven tests, written first: RED 7/2 pass/4 fail, GREEN 7/7, five mutations all killed.

The `?? null` was NOT restored under the new condition, and the reason is the distinction this
corpus keeps making: the persist path is webhook-driven, a later event may omit a field an earlier
one carried, and an unconditional `?? null` would let the second event **erase** the handle the
first supplied. ABSENT IS UNKNOWN, NOT "NO REF".

**And this closes nothing in production.** `IMPLEMENTED_PROVIDERS` still admits only `"mock"`;
both real adapters exist but are uncertified; no user has been ID-verified in production, so no
vendor holds a document this column could redact. What changed is that the code would now be
correct if one ever did. BUILT ON BRANCH IS NOT MERGED, and MERGED IS NOT DEPLOYED.

### §19.3 Five sentences in this document are now false, named rather than edited

This document is append-only and last-statement-wins, so the sentences stay where they are and this
section is the later statement. Each was re-measured here, not inherited from the lane.

1. **§14.6, TV-P2** — *"`is_over_18` is read by **no** gate"*. It is read by
   `artifacts/api-server/src/lib/travelerVerification.ts:188#export function verifiedAgeSignalFromRows(`, composed
   at `artifacts/api-server/src/lib/gateAge.ts:112#if (signal.verifiedMinor) return { state: "verified_minor" };`,
   and consumed as a refusal in `routes/rentABuddy.ts` and `routes/profile.ts`. TV-P2 is `W` and
   stays `W` — its client half is the same absent surface TV-5b names — but its stated
   red-condition has half fired.
2. **§14.6, TV-P2** — *"none owned here"* of `lib/travelerVerification.ts`. That file is in the
   Trust lane's owned set.
3. **§14.6, TRV2-08** — *"`getRestrictionState` still has exactly **five** non-Trust callers"*.
   I counted them: **seven** modules — `services/interactionPermissions.ts:354`,
   `services/passport/PassportProjectionService.ts:2200#getRestrictionState(sc, userId),`, `lib/calls/callGatewayAdapter.ts:273#getRestrictionState(sc, userId)`,
   `domain/telegraph/policies/conversationCapabilityPolicy.ts:199`, `routes/tripCrewLocation.ts:485#getRestrictionState(sc, user.id)`,
   `routes/messaging.ts:599#getRestrictionState(sc, user.id)`, and `lib/tripTrustGate.ts:265#getRestrictionState(client, viewerId)` (the hosting check now calls `routes/trips.ts:1238#refuseIfTrustRestricted(`). **TRV2-08 does not move**, and
   I checked the half that decides it rather than the half that is wrong: `grep -rn
   getRestrictionState src/compass src/routes/discovery*.ts` returns **nothing**, so *"`src/compass/`
   and `routes/discovery*.ts` contain no call"* still holds and the row is still `N`.
4. **§14.6, C22** — *"what keeps C22 `W` is only that no route calls `adminOverrideScore`"*. Dump
   says C22 is **`C`**; the route exists in `routes/trust-admin.ts` behind `requireAdmin`. The
   sentence is a superseded row's text, and §16.6 already governs it.
5. **§14.5 and §14.7 item 3** — both argue that `provider_verification_ref` *"is written **only on
   success**"*. `fe776c998` closed that. Both quote the old source line VERBATIM, and a number can
   be repointed where a quotation cannot: the quotations are kept exactly as written and only their
   parseable `file:NNN#` form was removed, so `check:doc-citations` no longer reads a record of a
   past tree as a live pointer. Same treatment as the census-trips reference that records where `SafeReturnService`'s symbol used to sit — a pointer whose whole content is a past line number, which repointing would destroy.

### §19.4 §14.7's cross-lane requests, discharged

| request | state |
|---|---|
| 1 — register the two verification suites | **done before this pass**; `check:test-registration` 1243 registered + 30 allowlisted |
| 2 — `status: "created"` on insert | **done**; `artifacts/api-server/src/routes/verification.ts:257#status:` |
| 3 — persist `provider_verification_ref` on every status | **done by `fe776c998`**, graded above |

`src/test/verificationProviderRefPersisted.test.ts` is now registered in `package.json`'s `test`
script by the integration owner; the lane correctly declined to register its own file and left the
gate red rather than papering it.

### §19.5 What would turn §19 red

TV-5b returns to `N` if `lib/gateAge.ts` stops being crossed by any route; it reaches `C` only when
a client surface renders the `verified_minor` refusal — today the grep for that vocabulary across
`travel-buddy-standalone/` returns zero, and that single number is the whole of the row's
remaining gap. §19.2's claim fails if any write to `provider_verification_ref` reappears that is
conditioned on `status === "verified"`, or if an unconditional `?? null` returns; both are pinned
by mutations M1 and M2. §19.3's item 3 fails the moment `src/compass/` or `routes/discovery*.ts`
gains a `getRestrictionState` call, at which point TRV2-08 must be re-derived rather than left N.

**Declaring an absence honestly is better than defaulting it, and it is still not the capability the
spec asked for.** TV-5b is a `W` for exactly that reason: the server now refuses a verified minor
precisely and says why, and no screen in the product says it back.

### §19.6 Headline, restated from the rows

§18's headline (`108 · 85 / 15 / 6 / 2`) described the table before §19.1. TV-5b's `N → W` moves one
requirement between two non-correct classes, so CONSTRUCTED rises and CORRECT does not move at all —
which is the honest shape of this pass: nothing became correct, one thing stopped being absent.

> **Trust, at this tree: 108 requirements · 85 BUILT-AND-CORRECT · 16 BUILT-BUT-WRONG ·
> 5 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 101 / 108 = 93.5 % · CORRECT 85 / 108 = 78.7 %.**
>
> Against §18's 108 · 85 / 15 / 6 / 2 → CONSTRUCTED 92.6 % · CORRECT 78.7 %:
> **CONSTRUCTED +0.9 points, CORRECT UNCHANGED.** A row that moves from NOT-BUILT to
> BUILT-BUT-WRONG has not been fixed; it has been found. The `+0.9` is the honest measure of
> a half-built gate and must not be read as progress toward correctness.

`head_commit` is NOT re-declared here. This section grades one row and names five stale sentences;
it is not a re-measurement of 108 requirements against HEAD, and declaring one would claim a pass
nobody made.

The headline table, restated from the rows under LAST-STATEMENT-WINS:

| BUILT-AND-CORRECT | **85** |
|---|---|
| BUILT-BUT-WRONG | **16** |
| NOT-BUILT | **5** |
| CANNOT-VERIFY | **2** |

*This supersedes §18's table and supersedes nothing else. The denominator is unchanged at 108, and
`BUILT-AND-CORRECT` is unchanged at 85 — the single move is TV-5b out of NOT-BUILT and into
BUILT-BUT-WRONG. §18's own note records the integration lead being caught by this same guard for
leaving a headline behind a row move; leaving it behind again would be worse for having been
warned.*

---

## §20 — An INDEPENDENT check of this census's ledger arguments at `a97bfdac0`. NO ROW MOVES; one sibling census's statement is corrected and one pre-existing measurement defect is brought out of the JSON

*Written 2026-09-16 by an independent reviewer with no lane in this tree, sent to
check the arguments in `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`
rather than to inherit them. Measured against `a97bfdac0`. **`head_commit` is NOT
re-declared here and the ledger is NOT edited.** §20.4 says what this licenses.*

### 20.1 The five counted files, and the claims checked rather than read

This census's ledger entries cover `routes/messaging.ts`, `routes/discovery.ts`,
`routes/tripCrewLocation.ts`, `routes/profile.ts` and `routes/discoverySearch.ts`,
and each argues per ROW that no Trust verdict can move. **The falsifiable claims
were re-derived at both commits.** Every one holds:

| the claim | how it was checked | result |
|---|---|---|
| `routes/messaging.ts` lines 498-514 — A12's `msgPerms` seam — are byte-identical | `diff` of that range at `1fe72289b` and `a97bfdac0` | **identical** |
| `artifacts/api-server/src/routes/messaging.ts:599#const senderRestrictions = await getRestrictionState(sc, user.id);` — §16's `getRestrictionState` caller — is byte-identical | same | **identical** |
| `routes/messaging.ts` is the same length, so ~49 citations keep their lines | `wc -l` at both commits | **4,081 = 4,081**. (The entry prints "4,082"; the PROPERTY it asserts is true, the number is off by one.) |
| `routes/discovery.ts` gains no `date_of_birth` read and no `loadTravelerIdentity` call | `grep -c` at both commits | **0 and 0 at both** |
| `routes/profile.ts`'s five cited lines are byte-identical | `sed`+compare at both commits for 117, 445, 504, 595, 600 | **all five identical** |
| `routes/profile.ts`'s `date_of_birth` count is unchanged | `grep -c` at both commits | **4 = 4** (file grew 2,176 → 2,330 lines) |

**No Trust verdict moves**, and this reviewer reached that independently rather
than by accepting it. `A12`, `TV-P2`, `TV-5b`, `TV-0e`/`TV-2c` and `TRV2-08` all
stand exactly where §16-§19 left them. The headline is unchanged.

### 20.2 The `routes/profile.ts` retranslation site, cited — and `census-telegraph.md` §27.5 corrected

`census-telegraph.md` §27.5 records, as a live open item, that the second caller
of the shared retranslation gate *"makes the same prior-language read"* as
`routes/messaging.ts` and *"is not closed"*. **Both halves are false at
`a97bfdac0`**, and the cited evidence belongs here because this census is the one
that counts the file.

- **It is not a prior-language read and never was.** The handler performs no
  change detection: the write has already run, so no prior value is in scope —
  `artifacts/api-server/src/routes/profile.ts:962#this branch has no change`
  says so in the file itself. What it reads is the PREFERENCE:
  `artifacts/api-server/src/routes/profile.ts:987#const { data: prefRow, error: prefErr } = await sc`.
- **The blast radius is the OPPOSITE of `messaging.ts`'s.** There, a swallowed
  read looked like a language CHANGE and billed a ~200-message sweep to a paid
  provider on every failing save. Here, a swallowed read looked like "preference
  unknown", which the gate correctly fails closed on — so it SUPPRESSED a sweep
  the user was entitled to, and a user with auto-translate ON silently kept
  old-language translations, permanently, because the sweep is fire-and-forget.
- **It is closed.** The error is bound and the loss reported at
  `artifacts/api-server/src/routes/profile.ts:995#auto_translate_messages unreadable`,
  and the gate call carries an explicit non-error term so the property survives a
  later permissive default. **The ANSWER deliberately does not move**: the write
  has committed, so a 503 would tell a client to retry a save that succeeded.

**This moves no verdict in either census.** It is an ACCOUNTING correction, and
it is recorded because §27.5 hands the next reader a to-do that is done and a
description that would send them hunting the wrong defect.

### 20.3 `§12`/`§14.6`'s "4 `date_of_birth` reads" in `routes/discovery.ts` is ZERO, and has been since before `1fe72289b`

The ledger entry for this census names this and it should not live only in a JSON
file, so it is restated in the document it is about. §12's per-file table scores
`routes/discovery.ts` at **four** `date_of_birth` reads. A literal `grep -c` of
that file returns **zero** — at `a97bfdac0` and at this census's own declared
`head_commit` `1fe72289b`. Discovery reaches the age signal through
`resolveGateAge`, not by naming the column.

**`TV-5b` does not move**, because the load-bearing column of that same table row
is `loadTravelerIdentity: 0`, which is confirmed **0** at both commits. This is an
ACCOUNTING correction to a measurement, owed to the next `census-trust` pass, and
it is **not** caused by anything that changed since `1fe72289b`.

### 20.4 What this licenses

Re-measured here: the six claims in §20.1, the `routes/profile.ts` retranslation
site, and §12's `date_of_birth` count. Not re-measured: the other 108 rows, and
in particular the `routes/tripCrewLocation.ts` membership change, whose Trust-side
argument (it is upstream of the restriction gate, not in it) was read but not
re-derived here.

**This census's `head_commit` CAN truthfully advance to `a97bfdac0`.** Five
counted files changed; four of the five had every Trust claim resting on them
re-derived at both commits, and the fifth — `routes/discoverySearch.ts` — is
covered by the five-hunk enumeration checked independently in
`census-discovery.md` §44. That is a statement about the files that moved, not a
certification of the 108 rows: the declaration starts a clock and certifies no
past.

**Guards at this tree:** `check:census-freshness` **0**,
`check:census-scope-coverage` **0**, `check:census-integrity` **0**,
`check:census-row-move-labels` **0**, `check:doc-citations` **0**,
`check:citation-targets` **0**. `check:write-path-columns`,
`check:missing-live-columns`, `check:authorization-contract`,
`check:media-objects` and `check:rank-events-surfaces` exit **2** without live
credentials — **UNVERIFIED, not green**; no claim above rests on them.

## §21 — The Rent-a-Buddy gate got a door. ONE ROW MOVES, and the refusal it made stops blaming the server

**2026-09-16, product lane.** `head_commit` is **NOT** re-declared here, for §19's reason
unchanged: this section grades one row. It is not a re-measurement of 108 requirements.

### §21.1 What TV-2a asked for, and what the tree answered

TV-2a wants two entry points into identity verification: the Passport profile, and the
Rent-a-Buddy gate. §13's client-lane table settled the second in one sentence — *"Settled by a
screen under `app/(rent-a-buddy)/` linking to `/profile/verification`, so a user the server-side
gate refuses is given a way to satisfy it."*

The gate itself was never in doubt.
`artifacts/api-server/src/routes/rentABuddyRollout.ts:373#verification_required` refuses an
MVP-mode booking from a traveller whose ID is not verified, with an HTTP 403 and that code.

**What the row did not record is that the refusal was worse than a dead end — it was a
misattribution.** `verification_required` appeared in NEITHER map in
`travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts`: not in the feature-closed
set, not in the copy table. So `bookingErrorCopy` fell all the way through to
`GENERIC_BOOKING_ERROR`, and a traveller who had just filled in the entire checkout form — date,
duration, group size, meetup zone, safety preferences, policy acceptance — was shown an alert
reading:

> "Something went wrong on our side and we couldn't complete that. Please try again."

Every clause of which is false. Nothing went wrong. It was not on our side. And trying again
does the same thing forever, because the gate is a fact about the account rather than a transient
failure. The one sentence the person needed — *your ID is not verified, and there is a screen for
that* — was the sentence the mapping could not produce. Meanwhile
`travel-buddy-standalone/app/profile/verification.tsx` had existed the whole time, registered at
`travel-buddy-standalone/src/navigation/portavaRoutes.ts:438#path: 'profile/verification',`,
which is the route TV-2a's Passport half already reaches.

The two `become/apply.tsx` refusals were the same shape in a politer register: one told the
applicant to *"complete your verification first"* and the other to *"contact support to begin the
verification process"*. Support was never the way in. The screen was.

### §21.2 What is built

A THIRD class of refusal, beside the two `rentABuddyBookingErrors.ts` already had:

| class | meaning | treatment |
|---|---|---|
| feature-closed | `isBookingUnavailable` — nothing to do but wait | persistent banner, Book button disabled, "Not available yet" |
| **actionable** | the person can clear this themselves | **persistent banner carrying the route, Book button LEFT ENABLED** |
| genuine failure | something really broke | `Alert`, and "try again" is honest advice |

- The registry: `travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts:94#route: '/profile/verification'`,
  read through `travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts:105#export function bookingRefusalAction(`.
- The three-way decision, which used to be two `if`s inside a screen and is now one function:
  `travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts:168#export function classifyBookingRefusal(`.
  Its ORDER is the behaviour — actionable must beat both of the others — and while it lived in a
  screen nothing could see that.
- The checkout door: `travel-buddy-standalone/app/(rent-a-buddy)/checkout.tsx:495#router.push(actionableRefusal.action.route`,
  a "Verify my ID" button inside the banner, which does **not** disable Booking, because a person
  who verifies and comes back must be able to press Confirm without rebuilding the form.
- The two application doors:
  `travel-buddy-standalone/app/(rent-a-buddy)/become/apply.tsx:34#VERIFY_ACTION.route`,
  which turns both alerts into "Not now" / "Verify my ID" and takes the path from the same registry
  rather than from a literal, so there is one place a wrong route can be.

Executed: `travel-buddy-standalone/src/services/__tests__/rentABuddy.verificationRoute.test.ts:114#V5`
is the case that checks the route against `PORTAVA_ROUTES` rather than against a string in the test —
a path no screen answers is the same dead end, spelled more confidently.

Nine cases, written before the code in two rounds, and each round watched red first: V1, V2, V3 and
V5 against the missing registry, then V6-V9 against the missing classifier. **V4 was green
throughout** and is the one that matters most — it asserts `verification_required` stays OUT of the
feature-closed class, so it was already true and is there to stop the cheap fix. Four mutations, no
survivors: deleting the registry entry kills V2/V5/V6; pointing it at an unregistered route kills
the same three; folding the code into `BOOKING_UNAVAILABLE_CODES` kills V4 **and** the pre-existing
`rentABuddy.bookingUnavailable.test.ts` case that says the set contains exactly five; dropping the
copy lookup kills V1 alone.

### §21.3 Row move

| id | was | now | why |
|---|---|---|---|
| TV-2a | W | **C** | **Entry points: Passport profile, Rent-a-Buddy gate.** The Passport half was already C in the row's own evidence. The Rent-a-Buddy half is now three doors under `app/(rent-a-buddy)/` — the checkout banner and both `become/apply.tsx` refusals — all pointing at `/profile/verification` through one registry, which is exactly what §13's client-lane table said would settle it. |

### §21.4 Headline, restated from the rows

One requirement moves from BUILT-BUT-WRONG to BUILT-AND-CORRECT. CONSTRUCTED does not move at all —
the row was already built — and CORRECT rises by one.

> **Trust, at this tree: 108 requirements · 86 BUILT-AND-CORRECT · 15 BUILT-BUT-WRONG ·
> 5 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 101 / 108 = 93.5 % · CORRECT 86 / 108 = 79.6 %.**
>
> Against §19.6's 108 · 85 / 16 / 5 / 2 → CONSTRUCTED 93.5 % · CORRECT 78.7 %:
> **CONSTRUCTED UNCHANGED, CORRECT +0.9 points.**

| BUILT-AND-CORRECT | **86** |
|---|---|
| BUILT-BUT-WRONG | **15** |
| NOT-BUILT | **5** |
| CANNOT-VERIFY | **2** |

*This supersedes §19.6's table and supersedes nothing else. The denominator is unchanged at 108.*

### §21.5 What this does NOT claim

- **TV-2b, TV-2d, TV-5a and TV-7c are untouched.** §13 files them in the same client lane and this
  pass grades none of them.
- **TV-5b is still `W`, and for the reason §19.5 gave.** The `verified_minor` refusal still has no
  client surface; a grep for that vocabulary across `travel-buddy-standalone/` still returns zero.
  Giving one gate a door does not give another one.
- **Nothing here is rendered-tested.** The classification, the copy, the route and the registry
  check are all executed under `node:test`. The BANNER itself — that pressing "Verify my ID"
  navigates — is verified by the typechecker and by reading, not by a rendering test: driving
  `checkout.tsx` to a submitted booking needs the date picker, the zone picker and the policy
  checkbox, and this lane did not build that harness. The decision the screen makes is pinned; the
  pixels it draws are not.
- **The server still answers 403 `verification_required` with no route in the payload.** The route
  lives on the client, in the registry. A second client would have to know it independently.

## §22 — The restriction-expiry sweep, RE-MEASURED. NO ROW MOVES; one row's evidence was FALSIFIED by the change and is rewritten

**2026-09-22, re-measurement lane (PR #450).** *Numbered §22; sibling branches PR #449 and PR #458
append a §23 and a §24 to this same document, so the three can land without renumbering.*
`head_commit` is **NOT** re-declared here, for §19's and §21's reason unchanged: this section grades the rows that rest on five counted files,
not 108 requirements. The five files are named in
`artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`; that entry answers the
freshness check and points here for the verdicts, it does not argue that nothing happened.

### 22.1 What changed, stated before it is judged

`expireOldRestrictions` was one UPDATE statement returning a bare `number`. It is now a bounded
SELECT-then-UPDATE returning a result object
(`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:339#export interface ExpireRestrictionsResult {`)
that separates three outcomes the old `number` collapsed into one: lifted `n`, lifted nothing,
and **could not tell**. The per-pass cap is
`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:333#export const RESTRICTION_EXPIRY_BATCH = 500;`
and the scheduler carries the failure out of the pass at
`artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:410#restrictionSweepFailed:`.
*(Anchor repointed at the merge of PR #450 into this branch, and the reason is worth a line:
this section quoted the field's DOCSTRING, and the merge replaced that docstring with the
longer one this branch carried — so the anchor text stopped existing anywhere in the file.
It now names the FIELD, which is what the sentence is actually about and which a rewording
cannot move. The merged status also carries a sibling `restrictionSweepTruncated`
(`artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:417#restrictionSweepTruncated:`),
which #450 computed but did not surface; §23 is the section that argues it.)*
The state-machine registry's writer evidence for the `trust_restrictions` sweep was repointed in
the same commit, because the predicate it quoted now reads a hoisted instant
(`artifacts/api-server/src/lib/stateMachines/registry.ts:1009#evidence: ["export async function expireOldRestrictions(", '.lt("expires_at", nowIso)'],`).

### 22.2 The rows that rest on these five files, and what each was measured on

| row | what it turns on | measured at this head | verdict |
|---|---|---|---|
| `C17` | whether `expireOldRestrictions` has a caller and binds its `error` | `git grep` over `artifacts/api-server/src`: the identifier appears on **32** lines, of which exactly **one** is a call in non-test source — `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:679#const sweep = await expireOldRestrictions(db);`. `error` is bound on both halves now instead of one. | **C, unmoved.** Evidence repointed; the bound is named. |
| `TRV2-09` | whether concurrency can lose an active restriction | the sweep IS now a read-then-write, so the row's own opening sentence is false. Re-derived from the table instead: **4** writes to `trust_restrictions` exist outside `src/test/` — one `insert` (`:111`) and three `update`s that set `lifted_at`(`/lifted_by`) only (`:141`, `:156`, `:395`). **Zero of them write `expires_at`.** | **C, unmoved.** Evidence rewritten in the row. |
| `C25` | whether the scheduler is registered and fires | registration is untouched by this change; the pass gains one reported field, not a step it did not run. Its cited suite range `trustAsymmetryAndMaintenance.test.ts:280-400` is unmoved because the new tests are APPENDED at `:466` and after. | **C, unmoved, untouched.** |
| `C4`, `C12`, `C19`, `TV-7b` | cited lines inside `trustMaintenanceScheduler.ts` | every one is above the first edited line or was repointed with an anchor; `check:doc-citations` reads clean over the corpus at this head. | **unmoved.** |
| `C5`, `C27` | `trustCensusRepairs.test.ts` §1/§2/§5 | the only edit to that file is inside §4's single `it` (`artifacts/api-server/src/test/trustCensusRepairs.test.ts:405#const r = await expireOldRestrictions(db);`). No `describe` is added, removed or re-ordered, so the § numbering those two rows cite is unchanged. | **unmoved.** |
| `C9`, `TV-U7` | `trustAsymmetryAndMaintenance.test.ts` | the file gains two `describe` blocks at its END (`artifacts/api-server/src/test/trustAsymmetryAndMaintenance.test.ts:491#expireOldRestrictions`, `artifacts/api-server/src/test/trustAsymmetryAndMaintenance.test.ts:580#reachability`). TV-U7's anchor at `artifacts/api-server/src/test/trustAsymmetryAndMaintenance.test.ts:189#describe(` and C9's unnumbered citation both still resolve, and the eight named fixture classes are still eight — a ninth subject in the same FILE is not a ninth class. | **unmoved.** |

### 22.3 Why `TRV2-09` did not move despite its evidence being wrong

The sentence *"There is no read-modify-write anywhere on the restriction tables"* was the whole
of that row's argument, and this change falsifies it as written. The row survives on a different
and stronger fact, and it is worth separating the two: the danger in a read-then-write is that
the predicate the read selected on stops holding before the write lands. Here the predicate is
`expires_at < now`, and **`expires_at` is immutable after insert** — no code path in non-test
source updates that column, so a row that was due at the read is still due at the write. The
second predicate, `lifted_at IS NULL`, IS mutable, and the write re-asserts it
(`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:439#.is("lifted_at", null)`),
so an admin lift that lands in the window keeps its own `lifted_by` and its own instant.

The batch cap introduces a genuinely new limitation and it points the safe way: at more than 500
due rows a pass, the remainder stays listed as active until the next pass. That is the sweep
failing to CLEAR, never failing to KEEP — the opposite of what TRV2-09 forbids — and it is
reported rather than hidden, so it cannot be read as full coverage.

### 22.4 What this section does NOT claim

- **The other 100 rows are not re-measured.** Only the rows in §22.2 were re-derived.
- **Nothing was run against a database.** Every measurement above is over the tree: `git grep`
  counts, `sed` of the cited lines, and the suites under `node:test`. `trust_restrictions` has
  held 0 rows in production for its whole life, so the sweep has still never lifted anything
  outside a fixture, and this section does not pretend otherwise.
- **The batch size is not graded.** 500 is an owner-set bound, not a measured one; no row of this
  census asks what the number should be.
- **`C15` is not re-graded here, and an earlier draft of this bullet was WRONG about it.** That
  draft read that `C15` "is `W`" on a direct `trust_restrictions` select in `routes/admin.ts`.
  It is not: §2's row is `W`, but §10's move table already carries `C15 | W | C` — *"routes/admin.ts
  names no Trust table in executable code"* — and `check:census-integrity` takes the LAST
  statement, so this census's live verdict for `C15` is `C`. The §2 row is the superseded one.
  The error is recorded rather than quietly deleted because it is the exact failure this document
  keeps warning about: reading a row's first statement as its current one. `routes/admin.ts` is
  not among the five files this section covers, so `C15` is not re-derived here either way.

### 22.5 Guards at this tree, with exit codes

`check:compiler-authentic`, `typecheck`, `typecheck:tests`, `check:frozen-dir`,
`check:async-handlers`, `check:enum-literals`, `check:migration-prefixes`,
`check:schema-references`, `check:test-runner-flags`, `check:writerless-reads`,
`check:doc-citations`, `check:citation-symbols`, `check:citation-targets`,
`check:census-freshness`, `check:census-integrity`, `check:census-row-move-labels`,
`check:census-scope-coverage`, `check:census-policy-citations` — all exit **0**.
`check:citation-targets` is a ratchet and sits **at** its ceiling, 210/210: every citation
this section adds resolves, or it would have gone over.

`trustAsymmetryAndMaintenance.test.ts` + `trustCensusRepairs.test.ts` run together under
`node:test`: **45 pass / 0 fail, exit 0**. No live-DB check was run and none is claimed —
`check:write-path-columns` and `check:migration-ledger` still refuse without
`KNOWN_PROD_PROJECT_REF`, which is environmental and carries no finding either way.

## §23 — Zero evidence stops being persisted as earned trust. NO ROW MOVES, and the blast radius is SMALLER than the change's own comments claim

**2026-09-22, re-measurement lane (PR #449).** `head_commit` is **NOT** re-declared, for §19's,
§20's and §21's reason unchanged: this grades the rows resting on three counted files, not 108
requirements. *Numbered §23 rather than §22 on purpose — sibling branch PR #450 appends a §22 to
this same document, and leaving the gap lets the two land without renumbering either.*

### 23.1 What changed

`recalculateTrustScore` computed a score for a user with no qualifying events — nine neutral
categories, weights summing to 1.000, so exactly 50.00 — and **persisted** it. 50 is
`level_reliable` and `scoreToLevel` compares with `>=`, so that row carried
`public_level: reliable_traveler`. It no longer writes that row
(`artifacts/api-server/src/services/trust/TrustScoreService.ts:621#if (events.length === 0) {`),
and the result now says which it was
(`artifacts/api-server/src/services/trust/TrustScoreService.ts:483#persisted: boolean;`).
The skip is narrow by construction: it applies only when the user has **no** qualifying event,
**no** existing `trust_profiles` row, and **no** `trust_caps` row ever — including a lifted one.

### 23.2 What the absent row does to the next hop, measured rather than reasoned about

| hop | with the fabricated row | with no row |
|---|---|---|
| `getSafeTrustSummary` | `public_level: reliable_traveler` | `new_traveler` — `artifacts/api-server/src/services/trust/TrustPrivacyGuard.ts:112#const publicLevel: PublicTrustLevel = profile?.public_level ?? "new_traveler";` |
| `LEVEL_RANK` | **2** | **0** — `artifacts/api-server/src/services/passport/PassportProjectionService.ts:747#new_traveler: 0,` |
| `canHostTrip` (`rank >= 1`) | granted | withheld — `artifacts/api-server/src/services/passport/PassportProjectionService.ts:765#canHostTrip: !r.hosting && rank >= 1,` |
| `canUseCrewLocation` (`rank >= 1`) | granted | withheld |
| `canContributeLiveIntel` (`rank >= 2`) | granted | withheld |
| the DOMAIN numbers Passport shows | 50, read off the row | 50, substituted for the missing row | 

The last line is the one worth reading twice: **the number a person sees does not change.**
`buildDomainTrust` substitutes the same neutral 50 for an absent profile that it used to read out
of the fabricated one, so census-passport's P45/P50/P154 are untouched by this and stay `W` — see
census-passport §19. What changes is three server-side capability grants.

### 23.3 The rows, and what each was measured on

| row | measured at this head | verdict |
|---|---|---|
| `C8` (persist to `trust_profiles`) | the persist is now conditional, so the row was re-derived instead of carried. **The opposite reading, stated so it can be checked:** §1(c) treats a module header sentence as a requirement, `TrustScoreService.ts:8` promises persistence, and the code now has an exception the header does not name — which is the exact shape that makes `C15` a `W`. **It loses on a measurement:** the persist block is non-fatal (`artifacts/api-server/src/services/trust/TrustScoreService.ts:668#// Persist (non-fatal — return computed result even if persist fails)`), and `git show origin/main:` confirms that comment and that behaviour are unchanged by this branch — so a resolved `recalculateTrustScore` has never implied a row exists. The skip adds a second way for something that was already true, not a first. | **C, unmoved.** Header gap named in the row. |
| `A11` (capabilities derive from Trust Evidence) | this row had exactly one counter-example and it is gone; §23.2 is the measurement. | **C, unmoved, counter-example closed.** |
| `A1`, `A2` | the score is still retained and still scored per category for every user who has one; `A2`'s cited region moved +6 lines and was repointed. | **unmoved.** |
| `A3` (evidence behind the score) | `measureEvidence` and the two-column persist are both still present and both still inside the persisted path; for a skipped user nothing is written, including the evidence columns, which is the same "no row" state `A3` already treats as not-measured. | **unmoved.** |
| `C4`, `C12`, `C19`, `C23`, `C25`, `C26` | cite `trust-integration.test.ts`. That file gains one renamed `it` at `:924` and one appended `describe` at `:1631`; every line these six cite is at or below `:1070` and none of them moved. | **unmoved.** |
| `C5`, `C17`, `C27` | cite `trustCensusRepairs.test.ts`. The only edit is inside one existing `it` in the evidence-round-trip `describe`; no `describe` is added, removed or re-ordered, so the § numbering these three cite is unchanged. | **unmoved.** |

### 23.4 The change's own comments overstate the blast radius, and the correction is the finding

Both the new source comment and the new suite's header say that persisting the fabricated 50
would have promoted **"every user in the system at once"** on the first enable of
`trust_engine_enabled`. **No caller was found that can do that**, and the enumeration is short
enough to be checked: every path that reaches `recalculateTrustScore` in non-test source is one of
the maintenance scheduler's three finders, three `TrustAdminService` paths, two admin-override
paths, and the settings fan-out. `findDirtyUsers`
(`artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:221#.from("trust_events")`) and
`findNeverComputedUsers`
(`artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:322#      .from("trust_events")`) both
start from `trust_events`; `findStaleUsers`
(`artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:380#      .from("trust_profiles")`) and
the settings fan-out
(`artifacts/api-server/src/routes/trust-admin.ts:668#    sc.from("trust_profiles")`) both start
from `trust_profiles`. **Nothing iterates `profiles`.** A user with no event and no row is reached
by none of them.

The population that WAS reachable, and for which the defect was real:

1. **`dismissEvent`** — `artifacts/api-server/src/services/trust/TrustAdminService.ts:305#  await recalculateTrustScore(db, e.user_id).catch(() => {});` runs after the event is dismissed. If that was the user's only event and no profile existed yet, the recalculation saw zero events and wrote the fabricated row.
2. **Events older than the scoring window.** `findNeverComputedUsers` has no age bound; `loadEvents` has a 365-day one (`artifacts/api-server/src/services/trust/TrustScoreService.ts:198#  const since = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();`). A never-scored user whose only events predate it is selected, then scored against an empty list.

That is a narrow population, not the whole table — and it is still a real promotion from nothing,
which is why the change stands and `A11`'s counter-example is worth recording as closed. Stating
the smaller number is the point: a census that repeats a change's own worst-case sentence is
quoting, not measuring.

### 23.5 What this section does NOT claim, and what it did not repoint

- **The other rows are not re-measured.** Only the rows in §23.3.
- **Nothing was run against a database.** Production still holds 2 `trust_profiles` rows of 58
  profiles and 5 `trust_events` (§0), so neither the old defect nor the new refusal has been
  observed live, in either direction.
- **Three citations into `TrustScoreService.ts` were ALREADY stale before this branch and are
  left alone rather than quietly swept in:** `A17`'s `:353-364` (the header sentence it quotes
  lives at line 494), and `C11`'s `:375` / `:376-410` (`getTrustProfile` is at line 654). All three
  were wrong at `origin/main` too — `git show origin/main:…` was read at each — so repointing
  them belongs to the pass that re-grades those rows, not to this one. They are named here so the
  next reader does not have to rediscover them.
- **The per-category gap the change's suite pins is not graded by any row here.** A user with one
  negative event still carries eight fabricated 50s into the weighted overall, because the nine
  columns are `NOT NULL DEFAULT 50.00`. That needs a migration and an owner decision; it is
  reported, not closed.

### 23.6 Guards at this tree, with exit codes

All eighteen of `check:compiler-authentic`, `typecheck`, `typecheck:tests`, `check:frozen-dir`,
`check:async-handlers`, `check:enum-literals`, `check:migration-prefixes`,
`check:schema-references`, `check:test-runner-flags`, `check:writerless-reads`,
`check:doc-citations`, `check:citation-symbols`, `check:citation-targets`,
`check:census-freshness`, `check:census-integrity`, `check:census-row-move-labels`,
`check:census-scope-coverage` and `check:census-policy-citations` exit **0**.
`check:citation-targets` went to **211/210** on this branch before the repoints in §23.5's
siblings — `census-passport.md`'s P46 pointer into `TrustScoreService.ts` (line 276) had become `*/` — and is back
**at** 210 with the citation repointed by reading the claim.

**Suites at this tree:** `trust-integration.test.ts` + `trustCensusRepairs.test.ts` run together
under `node:test` — **112 pass / 0 fail, exit 0**. No live-DB check was run and none is claimed.

### 23.7 A defect that exists only where §23 and §24 meet, found on integration

**2026-09-23, on the merge of this branch into the `main` that already carried §24's
change.** Neither branch was wrong on its own; the pair was.

§23's skip asks `trust_profiles` whether this user has ever been scored
(`artifacts/api-server/src/services/trust/TrustScoreService.ts:622#const { data: existing, error: existingError } = await db`).
That read dropped its `error`, which is the exact defect §24 exists to remove: supabase-js
RESOLVES on a database error, so an unreadable `trust_profiles` answered *"this user has never
been scored"* — indistinguishable from a genuinely new user. The consequence is not a fabricated
score (the branch's whole point is that nothing is written on that path) but an INVISIBLE one:
the function returns `persisted: false` to callers that discard the return value, so a
`trust_profiles` outage would turn every recalculation into a silent no-op with nothing counted
anywhere.

`check:unchecked-supabase-reads` is what caught it, on the integrated tree and not on either
branch —
**1 in-scope read ignores its `.error`**, `securityCheckSuite.test.ts` and
`uncheckedSupabaseReads.test.ts` both red. It now binds `error` and throws, matching the
`trust_caps` history read eleven lines below it, which had already been given that treatment on
this branch for the same reason. Both throws in that block are plain `Error`s rather than §24's
`TrustInputUnavailableError`; converting them together is a coherent follow-up and is NOT done
here, because it would re-decide a convention this branch set.

Measured, not asserted: four cases added to `trustFailureVisibility.test.ts` — the rejection, and
two CONTROLs proving a genuinely never-scored user is still skipped and a capped user is still
persisted. Reverting the fix turns the first one red (1 of 20), which is what makes the other
three mean anything. The one claim NOT pinned by a test is recorded in the file: the scheduler
cannot be driven to this refusal by a table-level failure injection, because its stale-user
enumeration uses the same `.select("user_id")` the existence read does.

**No row moves.** `C11` already grades `getTrustProfile`'s unread `error` as **W** and this is a
different read on a different path; nothing here makes that verdict better or worse.

## §24 — Failure visibility, finished. NO ROW MOVES; three of the new signals reach NOTHING, and that is measured rather than assumed

**2026-09-22, re-measurement lane (PR #458).** `head_commit` is **NOT** re-declared, for §19's,
§20's and §21's reason unchanged: this grades the rows resting on six counted files, not 108
requirements. *Numbered §24 on purpose — sibling branches PR #450 and PR #449 append a §22 and a
§23 to this same document, and leaving the gaps lets the three land without renumbering.*

### 24.1 What changed

Six files, one theme: supabase-js RESOLVES `{ data, error }`, so a failed read and an empty one
arrive identically unless `error` is read, and across the engine each unread `error` became a
confident negative claim. The change gives each of them a distinguishable shape.

| where | the old confident claim | the new signal |
|---|---|---|
| `TrustCapService.liftCapsBySourceEvents` | a failed lift returned `0`, identical to "nothing to lift" | `artifacts/api-server/src/services/trust/TrustCapService.ts:198#failed: boolean;` |
| `TrustAdminService.revokeModerationTrustConsequences` | every failure returned `{0, 0}`, and the dismissal returned `ids.length` whether or not a row moved | `artifacts/api-server/src/services/trust/TrustAdminService.ts:164#incomplete: boolean;` |
| `TrustRecoveryService.getRecoveryStatus` | an unreadable `trust_profiles` produced `onProbation: false` — fail-OPEN on a sanction | `artifacts/api-server/src/services/trust/TrustRecoveryService.ts:45#probationUnknown: boolean;` |
| the same, for caps | `activeCapsCount: 0` meant both "no ceilings" and "could not tell" | `artifacts/api-server/src/services/trust/TrustRecoveryService.ts:50#activeCapsUnknown: boolean;` |
| `GET /admin/trust/users/:userId` | a failed `trust_caps` read rendered to a moderator as an uncapped account | `artifacts/api-server/src/routes/trust-admin.ts:264#capsUnavailable: capsRead.state !== "ok",` |
| the three `recalculateTrustScore` loaders | already threw on `origin/main`; the throw is now a typed class | `artifacts/api-server/src/services/trust/TrustScoreService.ts:46#export class TrustInputUnavailableError extends Error {` |

### 24.2 Where each new signal actually goes — the measurement that matters most here

Consumers were counted, not assumed. `grep -rn` over `artifacts/api-server/src` excluding
`src/test/`:

| signal | non-test consumers | reaches a response body? |
|---|---|---|
| `capsUnavailable` | 1 — the admin dossier that sets it | **yes**, `GET /admin/trust/users/:userId` |
| `incomplete` | **0.** The sole caller is `routes/admin.ts:1852#void revokeModerationTrustConsequences(sc, adminUserId, userId, reason ?? "Account restore`, which DISCARDS the result | no — an ERROR log and the `trust_admin_actions` metadata only |
| `probationUnknown` | `getRecoveryStatus` has exactly ONE consumer, `getSafeTrustSummary`, which has exactly ONE consumer, `artifacts/api-server/src/services/passport/PassportProjectionService.ts:1405#  const summary = await getSafeTrustSummary(sc, userId);` — and that call forwards only `publicLevel`, `strengths` and `profileUnavailable` | **no** |
| `activeCapsUnknown` | same chain, same answer | **no** |

So two of the four new fields are **built and wired to nothing today**, in the sense §6 already
uses for `getTrustMaintenanceStatus` and `adminRemoveOverride`. That is not an argument against
them — the shape has to exist before a consumer can read it, and the alternative shape was a lie
— but a census that recorded "failure is now visible" without saying WHERE it is visible would be
overstating the tree. The visible surfaces today are one admin field, the logs, and one audit
metadata blob.

### 24.3 The rows, and what each was measured on

| row | measured at this head | verdict |
|---|---|---|
| `C14` (every cap a reversed finding created is lifted) | the row this change is FOR. The lift is deliberately non-fatal — *"a reversal must not fail because its bookkeeping did"* — so a failed lift still leaves a `behavior_confirmed` ceiling of 40 with no `expires_at` standing, and nothing else lifts it. What changed is that it can no longer read as "nothing to lift". **The limit, measured:** §24.2 — the sole caller voids the result, so `POST` restore still answers success whatever happened. | **C, unmoved**, limit named in the row. |
| `C11` (a failed profile read is not a missing profile) | last moved to `C` on `getTrustProfileResult` being the read at every consumer. This change extends the SAME three-state discipline to the cap read in the same dossier. | **C, unmoved, strengthened.** |
| `C16` (degraded reads are labelled fail-open vs fail-closed) | `getRestrictionState` is byte-identical; `probationUnknown` is deliberately shaped like `restrictionsDegraded`, set only when true. | **C, unmoved.** |
| `C18` (recovery status) | last moved to `C`, partly on *"the probation read beside it had an unbound error … it is bound"*. It is now also REPORTED, not just bound. | **C, unmoved, strengthened.** |
| `C20` (reporter identity never exposed; raw deltas not returned; `pending_review` invisible to the subject) | the only addition to `SafeTrustSummary` is a boolean about read health. It carries no reporter id, no delta, no internal score and no event. `onProbation` was already in this payload, so a flag saying the probation read FAILED reveals strictly less about the subject than the field it qualifies — and §24.2 shows neither leaves `getSafeTrustSummary`. | **C, unmoved.** Citations repointed. |
| `C21` (every admin write creates a `trust_admin_actions` row) | `logAdminAction` is still called on the reversal path, now with `eventsTargeted` and `incomplete` in its metadata. No admin write loses its row. | **C, unmoved.** Route-level ranges repointed. |
| `C26` (every `/admin/trust/*` route is admin-guarded) | `trust-admin.ts` gains NO route. `const admin = await requireAdmin(req, res);` appears **14** times at `origin/main` and **14** at this head; every site shifted by at most 5 lines. | **C, unmoved.** |
| `C4`, `C8`, `C9`, `C12`, `A3` | the `TrustScoreService` change is confined to the three loaders and a new exception class; the three throws already existed on `origin/main` as plain `Error` and `TrustInputUnavailableError extends Error`, so nothing that catches an `Error` behaves differently. No caller matches on the message, and the two that inspect the outcome count a rejection either way. | **unmoved.** |
| `A2`, `A4`, `A9`, `A15`, `A17` | claims untouched; their citations moved with the files and were repointed to the IDENTICAL source lines, verified by `git show origin/main:` against this head line by line. | **unmoved.** |

### 24.4 What this section does NOT claim, and what it deliberately did not repair

- **The other rows are not re-measured**, and no measurement here was made against a database.
  §3's deployment facts still hold: `trust_admin_actions` is **0** and `TrustAdminService` has
  never been invoked in production, so none of this failure handling has ever run live.
- **Two bare citation LISTS were already stale at `origin/main` and are left alone rather than
  quietly swept in.** `C21`'s `logAdminAction` sites read `:87,184,200,214,247,282,311`; the real
  sites at `origin/main` are `115,193,248,264,278,396,484,585`. `C26`'s guard list has twelve
  entries; there are **fourteen** guarded handlers, at `origin/main` and here alike. Neither was
  caused by this branch — both were checked at `origin/main` — so repointing them belongs to the
  pass that re-grades those two rows. They are named so the next reader does not rediscover them.
- **`A17`'s `:353-364` was shifted, not corrected.** It moved with the file and now points at the
  identical lines it pointed at before; those lines were ALREADY not the header sentence the
  claim quotes, which lives at line 477. Correcting it is a re-grade of `A17`, not a line repair.
- **One citation in a SIBLING census was repaired, and it was this pass's own fault.** Adding the
  scope line above pushed `census-wall.md`'s pointer into `checkCensusFreshness.ts` down six
  lines; `check:doc-citations` named it by anchor and it was repointed from `:1141` to `:1147`,
  the same comment, unchanged. No census-wall verdict is touched and none is claimed.
- **`check:citation-targets` reports 209 against a ceiling of 210 at this tree.** The ceiling is
  NOT lowered here: the gain came in with `origin/main`, not from this branch, and lowering a
  shared ratchet from one branch would redden its siblings.

### 24.5 Guards and suites at this tree

All eighteen of `check:compiler-authentic`, `typecheck`, `typecheck:tests`, `check:frozen-dir`,
`check:async-handlers`, `check:enum-literals`, `check:migration-prefixes`,
`check:schema-references`, `check:test-runner-flags`, `check:writerless-reads`,
`check:doc-citations`, `check:citation-symbols`, `check:citation-targets`,
`check:census-freshness`, `check:census-integrity`, `check:census-row-move-labels`,
`check:census-scope-coverage` and `check:census-policy-citations` exit **0**.
`trustFailureVisibility.test.ts` + `trust.test.ts` under `node:test`: **62 pass / 0 fail,
exit 0**. No live-DB check was run and none is claimed.

## §25 — 2026-09-23 · Two of this census's own citations were pointing at nothing, and one of them was never pointing where it said. **NO ROW MOVES.**

This section records a citation repair, not a measurement. It exists because
`check:citation-targets` went from 178 dead pointers to 179 at the integration of
PR #458, and the one it added was this census's — the ceiling is a ratchet that may
only fall, so a census that adds to it has to answer for it.

### 25.1 How the two were isolated

The pre-merge dead-target list was computed in a throwaway worktree at `a09c6af81`
and diffed against the list at the merged tree. The whole delta is three lines:

```
74d73
< docs/architecture/census-passport.md:271  TrustScoreService.ts line 388
138a138,139
> docs/architecture/census-trust.md:164  trust.test.ts line 125
> docs/architecture/census-trust.md:165  trust-integration.test.ts line 842
```

One repaired by the merge, two created by it. Both created ones are this file's,
on the `C18` and `C19` rows.

### 25.2 C19 — two pointers that had simply drifted

`clearExpiredProbation` lines 138-155 now land on the status-defaults object literal, and
`trust-integration.test.ts` line 842 on a blank line. Neither was repointed by offset.
The claim was read — *"probation ends when `probation_ends_at` passes"* — and the
lines that carry it were found:

- `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:184#clearExpiredProbation(db:` is the sweep, which
  sets `on_probation: false` (`:188#on_probation:`) on every row whose term is past
  (`:190#.lt(`), and `:701#clearExpiredProbation(db);` is the maintenance pass calling it.
- `artifacts/api-server/src/test/trust-integration.test.ts:1534#ends` is `it("ends probation whose term has run")`,
  which seeds `probation_ends_at` a day in the past (`:1442#probation_ends_at:`) and asserts
  the sweep cleared exactly one (`:1447#assert.equal(r.probationCleared,`).

The row stays `C`. It was correct before and it is correct now; what was wrong was
where it pointed.

### 25.3 C18 — a pointer that had never resolved to what it cited

`C18`'s `` `:125` `` is a BARE citation, so it inherits its path from the nearest
preceding citation on the same row. That is `trust.test.ts:726-770`, so the guard
resolved it as `trust.test.ts` line 125 — a line inside the Supabase fake's query builder.
The sentence it sat in is about `getRecoveryStatus` returning the constant 50, which
lives in `TrustRecoveryService.ts`. **The pointer never pointed at the thing it was
cited for**, on this branch or on `main`; it only stopped being caught when the merge
shifted that line from a statement onto `},`.

So it is REMOVED rather than repointed, and the sentence keeps its original wording
with the correction stated beside it. That is the honest form: the sentence was a true
statement when `§W` wrote it, and it is a false statement now, and §24 is where it
stopped being true.

**The claim is dead. `getRecoveryStatus` returns `null` for a user with no profile**
(`artifacts/api-server/src/services/trust/TrustRecoveryService.ts:179#overallProgress:`), asserted by
`artifacts/api-server/src/test/trustNullableScores.test.ts:415#assert.equal(status.overallProgress,`
with the reason spelled in the message: *"no measurement means no progress to report —
0 would be a claim, not an absence"*. That is the Q1 nullable-columns decision, and
§24 already moved `C18` from `W` to `C` on it. **This section moves nothing; it repairs
the pointer that survived the move.**

One statement elsewhere in this file is left standing deliberately: §-line 191's
inventory row says the service *"returns `overallProgress: 50` for them"*. That is a
record of a run taken at a time, not a claim about the current tree, and it is the
kind of measurement a census is supposed to keep.

### 25.4 Result

`check:citation-targets` measures **177** at this tree — one BELOW the 178 it
inherited, because `C19`'s test pointer was dead before this merge too and §25.2
repaired it as well. The ceiling is lowered to 177 in the same commit, which the
guard demands in as many words (*"or this gain is not kept"*) and which a ratchet
that may only fall permits. `check:doc-citations` returns **RESULT clean**.

One unrelated pointer moved with it: adding two paths to this census's sibling
scope block shifted `checkCensusFreshness.ts` by 29 lines, breaking a census-wall
anchor, which is repointed to `artifacts/api-server/src/scripts/checkCensusFreshness.ts:1550#ADDED 2026-09-20 by census-wall §13`
in the same commit.

No verdict in this census changed.

---

---

---

## §26 — 2026-09-22 · The restriction sweep is bounded, and its outcome is told apart at the caller. **NO ROW MOVES.**

**Read this first: no verdict in this document moves, and `head_commit` is NOT re-declared.** The
owner approved the work (decision Q2: *"port the {expired, truncated, failed} result and bounded
processing onto current main while preserving its scheduler wiring"*). The decision authorizes the
CODE. It does not authorize moving a verdict, and acceptance evidence for a row move does not exist
yet. C17 stays `C`, TRV2-09 stays `C`, and every other row is untouched by this section.

### §26.1 What was still owed after C17 went `C`

C17 was settled on two claims and both were true: `expireOldRestrictions` binds its own `error`, and
the maintenance pass calls it. Two things the row never graded were still wrong:

| | The defect | What it cost |
|---|---|---|
| 1 | The signature was `Promise<number>`, and every error path returned `0`. | A FAILED sweep and an IDLE one were the same observation at the call site. A permissions failure, a schema drift or a timeout read exactly like "nothing was due". |
| 2 | The update was UNBOUNDED — one statement against a table that only grows. | A latent outage. `trust_restrictions` has held 0 rows for the life of production, so this has never fired; that is a fact about the table's size, not about the statement. |

### §26.2 What changed

- `artifacts/api-server/src/services/trust/TrustRestrictionService.ts:396#export async function expireOldRestrictions(`
  returns `{ expired, truncated, failed }`. It reads a BOUNDED due set
  (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:333#export const RESTRICTION_EXPIRY_BATCH = 500;`)
  ordered by `expires_at` ascending, then lifts exactly those ids. `error` is bound on BOTH halves.
- The write still re-asserts `lifted_at IS NULL`
  (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:438#// moving the recorded moment a sanction ended. Do not remove this.`),
  which is what stops a concurrent pass overwriting an earlier `lifted_at` with a later instant.
  **That check was not weakened.** TRV2-09's claim is stronger than before, not weaker.
- `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:679#const sweep = await expireOldRestrictions(db);`
  — main's call site, unmoved. It now carries `restrictionSweepFailed` and
  `restrictionSweepTruncated` out on `TrustMaintenanceResult`, and a failed sweep joins
  `lastFailures` so `consecutiveFailures` stops resetting through it.
- `artifacts/api-server/src/lib/stateMachines/registry.ts` — the `active → expired` writer evidence
  is repointed to the same predicate on the same derivation column after the instant was hoisted
  into `nowIso`. `checkStateMachineWriters` passes: 0 MISSING_WRITER, unchanged.

### §26.3 The evidence, and what it does NOT establish

`artifacts/api-server/src/test/trustCensusRepairs.test.ts` §4 and §4b, 18 → 25 assertions, all green.
Five hand-reverts were run and each produced red, which is the only reason to believe the assertions
bite: collapsing `failed` back to `false` → 2 red; removing the batch bound → 3 red; replacing the
`expires_at` ordering → 1 red; dropping the `lifted_at IS NULL` re-assert on the write → 1 red;
having the caller stop surfacing the outcome → 3 red. Restored: 25/25.

**Starvation is proven, at the caller and at the service.** One pass over `RESTRICTION_EXPIRY_BATCH + 1`
due rows reports `truncated`; passes repeat until it does not, and every eligible row ends lifted with
none dropped. Separately, at a batch of 3 over 7 due rows, a NEWLY-lapsed restriction inserted
mid-drain does not overtake the older ones, and the backlog still drains completely.

**What this does NOT claim.** No live database was touched: the suite runs against the file's fake
client, which resolves `{ data, error }` the way postgrest-js does. The `>= limit` truncation test is
therefore a statement about the client contract, not about PostgREST's behaviour at 500 rows under
load. No row is re-graded here and no headline number moves. C17's two citations were repointed to
the lines `check:doc-citations` itself named — by searching for the anchor, not by adding an offset —
and the verdict column of that row is byte-identical.

> **NUMBERING — this section has moved twice, and the reason is worth the line.**
> Written as `§22`, renumbered `§23` when PR #450's `§22` merged, and renumbered
> again to `§26` when PR #449's `§23` merged. PR #450's own `§22` said what was
> coming: *"sibling branches PR #449 and PR #458 append a §23 and a §24"*. Those
> three numbers are `main`'s and are cited by number from `main`, so they are the
> fixed point and this section is the one that moves; `§26` is the first free
> number after this branch's `§25`. Nothing is discarded at any step — four
> sections now describe the same restriction sweep from four angles (#450's
> re-measurement, #449's zero-evidence persist, #458's failure visibility, and
> this one's boundedness), and that is the census working rather than a mess:
> **keep both, renumber one, say so**, the rule the census-sensing `§12`
> collision was settled under.

---

## 18. Re-measured 2026-09-26 — the sensing files stayed out, and §16.7's own tripwire fired

**Re-measured, not acknowledged.** `check:census-freshness` named three counted
files changed since `a97bfdac0` and not covered: `lib/crowdFlowProducer.ts`,
`lib/sensingAnonStore.ts` and `lib/sensingCoverageAggregate.ts`.

**NO VERDICT MOVES on account of those files.** One thing this section DID find
is that a tripwire §16.7 wrote against itself has fired, for a benign reason.

### 18.1 The testable RED WHEN, executed

§16.7 lists: *"`sensingAnonStore.ts` or `sensingCoverageAggregate.ts` gaining a
`trust` reference — TRV2-01's and TRV2-02's substance falls"*. Both files
changed, so the test was run rather than assumed:

```
grep -ci trust src/lib/sensingAnonStore.ts        →  0
grep -ci trust src/lib/sensingCoverageAggregate.ts →  0
```

**Zero, case-insensitive, in both.** TRV2-01 and TRV2-02 stand. The anonymous
contribution store still carries no trust reference and there is still no
reverse lookup of anonymous contributors from a trust surface.

What the two diffs actually are: `sensingAnonStore.ts` (+36) rewrites its header
to stop claiming the store is inert, because the auth-posture decision was taken
on 2026-09-16 and it now has exactly one HTTP writer — a correction to prose
about reachability, not a new coupling. `sensingCoverageAggregate.ts` (+13) adds
one value, `"no_live_publication"`, to a refusal union. `crowdFlowProducer.ts`
adds a refusal type and is cited by no row in this census.

### 18.2 The tripwire that DID fire, and why it is not a defect

§16.7 also lists: *"`check:census-integrity` reading anything but 108 rows /
`C=82 W=17 N=7 X=2` for trust."* Run today:

```
trust   108   86   15   5   2
```

**The row count is unchanged at 108. The distribution is not:** `C=86 W=15 N=5
X=2`, so four rows moved into `C` since §16 wrote that line.

This is census progress, not corruption, and at least §17 is one source of it —
its own opening says *"Two rows move."* This section does not attribute all
four; the integrity tool also reports *"31 row(s) revised by a later recount;
last statement taken"*, which is the mechanism by which a distribution drifts
from any earlier snapshot.

**The tripwire is too brittle as worded**, and that is the finding worth
keeping. Pinning an exact distribution makes the trigger fire on every
legitimate later move, so it cannot distinguish "someone corrupted the census"
from "the census did its job". The durable invariant is the one that held: **108
rows**. A future section restating §16's claims should pin the denominator and
the specific rows §16 rests on, not the whole distribution.

### 18.3 MOVES NOTHING

No verdict moves here. The three counted files were read, the one RED WHEN they
could trigger was executed and did not fire, and the distribution change is
attributed to later sections rather than to them.

## §27 — 2026-09-29 · Reviews lists keep blocks and say when they failed (TM-social lane, TRUST-F13). **NO ROW MOVES.**

Testing-mode lane `lane-tm-social`, branch cut from `main` at `18518e982`. `head_commit` is **NOT**
re-declared: this records a build and grades no row. Controlled evidence only — route and
component tests in this repository; no database was read or written and no flag was touched.

### 27.1 What the flow needed, and what was already there

TRUST-F13 is "read reviews for a place / trip / user, and vote on a place". The catalogue listed
the five routes as having no client caller; measured at this tree that is **stale** — the reviews
list already renders on place, trip, event and gem detail
(`travel-buddy-standalone/app/trip/[id].tsx:942#<ReviewsSection`), the Worth-It vote row on place
and gem detail (`travel-buddy-standalone/app/place/[id].tsx:423#<WorthItVoteRow entityId={canonicalPlace.id} entityType="place" />`),
and host reviews on a profile's About tab
(`travel-buddy-standalone/app/u/[username].tsx:1099#<HostReviewsSummary userId={profile.id} />`).
What was wrong was what those lists did with blocks and with failure.

### 27.2 Server — a block holds on every reviews list

- The place and trip lists drop any review whose author is in a block relation with the viewer,
  in either direction, anonymous reviews included (the server knows the author even when the
  reader does not): `artifacts/api-server/src/routes/reviews.ts:391#const rows = await dropBlockedReviewers(sc, viewerId,`,
  `artifacts/api-server/src/routes/reviews.ts:313#const rows = await dropBlockedReviewers(sc, auth.user.id,`,
  helper `artifacts/api-server/src/routes/reviews.ts:1046#async function dropBlockedReviewers(`.
  An unreadable block list is a 503, never the unfiltered list. An unauthenticated place reader
  has no block relation and is served as before.
- Host reviews refuse a host in a block relation with the viewer outright
  (`artifacts/api-server/src/routes/reviews.ts:454#if (blockedSet.has(id)) { sendError(res, "forbidden", "User not available"); return; }`)
  and drop blocked reviewers from the rows.
- **DV-83 on the aggregates.** The rating aggregate, the hosted-trips/events reads and the event
  reviews read bound only `data`; an outage became "no rating", "no reviews" or a trips-only
  total. Each now fails closed:
  `artifacts/api-server/src/routes/reviews.ts:400#if (countErr) { req.log.error({ err: countErr }, "place reviews aggregate");`,
  `artifacts/api-server/src/routes/reviews.ts:495#if (tripReviewsRes.error || eventReviewsRes.error) {`.
- **Decision (routine, recorded here — this census has no decision register): the aggregate stays
  over every published review.** A count is not content, and recomputing it per viewer would give
  one place a different rating for each reader. Only the rows a viewer SEES are block-filtered.

Tests: `artifacts/api-server/src/test/tmSocialListGuards.test.ts:351#describe("GET /places/:id/reviews`
and the trip/host suites after it (`artifacts/api-server/src/test/tmSocialListGuards.test.ts:415#describe("GET /users/:id/reviews`).
Run against the pre-lane route (`18518e982`): 11 of the 15 reviews cases RED, every healthy twin
green; all green now. Eight mutations (block filter off, unreadable blocks served, each aggregate
/ hosted / event-reviews error unbound, blocked host served) each reddened the suite and were
restored by sha256. `reviews.test.ts` (37), `placeReviews.test.ts` (10) and
`trustEventCoverage.test.ts` (6) stay green.

### 27.3 Client — a failed read is not "No reviews yet"

- `ReviewsSection` swallowed a failed read ("silent — don't block the parent screen") and then
  rendered its empty branch, inviting the reader to "be the first". It now shows
  **Couldn't load reviews · Try again**: `travel-buddy-standalone/src/components/ReviewsSection.tsx:170#if (active) setLoadError(true); // DV-83`,
  `travel-buddy-standalone/src/components/ReviewsSection.tsx:372#function ReviewsLoadError(`.
  Every edit above line 321 is line-neutral, so TV-3a's citation of the review ReportSheet block
  (`:313-321`) still lands on the same, unchanged lines.
- `WorthItVoteRow` rendered its initial `0 · 0` on a failed tally read and let a tap "vote" from
  that unread baseline. It now says it could not load and offers no vote buttons until the
  tallies are real: `travel-buddy-standalone/src/components/WorthItVoteRow.tsx:52#if (active) setLoadError(true);`.
- Host reviews rendered nothing on failure — the same nothing as "never reviewed". Moved verbatim
  into its own module and given an error state:
  `travel-buddy-standalone/src/components/profile/HostReviewsSummary.tsx:41#.catch(() => { if (active) setFailed(true); })`.

Tests, seen red first (6 red, 4 healthy twins green), then green:
`travel-buddy-standalone/src/components/__tests__/ReviewsSection.loadError.component.test.tsx:71#it('place: an unreadable list says so`,
`travel-buddy-standalone/src/components/__tests__/WorthItVoteRow.loadError.component.test.tsx:42#it('an unreadable tally says so`,
`travel-buddy-standalone/src/components/profile/__tests__/HostReviewsSummary.loadError.component.test.tsx:51#it('an unreadable list says so`.
One mutation per fix reddened its suite. The four pre-existing ReviewsSection suites stay green.

### 27.4 What this does not claim, and what would turn it red

- **No row moves.** TV-3a (report entry points) rests on the ReportSheet mounts, which are
  unchanged; no trust event type gains or loses a producer.
- The client relies on the SERVER for block filtering of reviews (the list component also refuses
  to link a blocked author's profile, as before); a stale client blocks context cannot re-show a
  review the server dropped.
- Red if: `dropBlockedReviewers` again returns the rows when the block list is unreadable; an
  aggregate read goes back to binding only `data`; or a reviews list renders its empty branch for a
  failed read.

- NOT-GRADED: travel-buddy-standalone/src/components/profile/HostReviewsSummary.tsx — the host-reviews block moved out of app/u/[username].tsx by §27.3; cited as built work, it carries no Trust verdict
- NOT-GRADED: travel-buddy-standalone/src/components/WorthItVoteRow.tsx — the place/gem vote row, cited in §27.3 for its failure state; votes are not a Trust requirement this census grades
- NOT-GRADED: travel-buddy-standalone/src/components/__tests__/ReviewsSection.loadError.component.test.tsx — §27.3's red-first suite for the reviews list's failure state; no verdict rests on it
- NOT-GRADED: travel-buddy-standalone/src/components/__tests__/WorthItVoteRow.loadError.component.test.tsx — §27.3's red-first suite for the vote row's failure state; no verdict rests on it
- NOT-GRADED: travel-buddy-standalone/src/components/profile/__tests__/HostReviewsSummary.loadError.component.test.tsx — §27.3's red-first suite for host reviews' failure state; no verdict rests on it
- NOT-GRADED: artifacts/api-server/src/test/tmSocialListGuards.test.ts — the TM-social lane's server suite, cited in §27.2 for the reviews-list block and failure rules; no verdict rests on it
- NOT-GRADED: travel-buddy-standalone/app/trip/[id].tsx — cited in §27.1 only to show the reviews list was already mounted; this census grades no trip-screen behaviour
- NOT-GRADED: travel-buddy-standalone/app/place/[id].tsx — cited in §27.1 only to show the vote row was already mounted; this census grades no place-screen behaviour
- NOT-GRADED: artifacts/api-server/src/test/reviews.test.ts — named in §27.2 only as a pre-existing reviews suite that stays green; no Trust verdict rests on it
- NOT-GRADED: artifacts/api-server/src/test/placeReviews.test.ts — named in §27.2 only as a pre-existing place-reviews suite that stays green; no Trust verdict rests on it

## §28 — 2026-09-29 · Safe Return live share reaches the contact (TRUST-F10, lane tm-events). **NO ROW MOVES.**

**Read this first: no verdict in this document moves, and `head_commit` is NOT re-declared.** This
section records testing-mode work package WP-04 (flow TRUST-F10, *"Safe Return live location share
to a contact; contact views it"*). No row of this census grades the live-share recipient path: TV-5a
grades the Safety Center hub's links, and nothing here changes a link that row counts. The evidence
below is CONTROLLED (fake-client route tests and component tests), never production.

### §28.1 What was missing

The sender half was wired; the recipient half was not. `LiveShareRecipientView` was imported by
nothing, so a contact could not open a share in the app; the `location.live_share_started` template
had no emitter, so the contact was never told a share had started; and the view collapsed every
failure — a 503 as much as a 404 — into *"unavailable or has expired"*.

### §28.2 What was built

- **The screen.** `travel-buddy-standalone/app/safe-return/[shareId].tsx:21#export default function SafeReturnLiveShareScreen() {`
  mounts the view at `travel-buddy-standalone/app/safe-return/[shareId].tsx:30#<LiveShareRecipientView shareId={id}`,
  registered at `travel-buddy-standalone/src/navigation/portavaRoutes.ts:2327#key: 'safe-return-live-share',`
  (on the array's closing line, so the file stays line-neutral and the entries censuses cite by line do not move).
- **The notice (server).** A replay returns the original share without another notice. A new share calls
  `artifacts/api-server/src/routes/safeReturn.ts:974#await noticeLiveShareRecipient(`,
  which reaches `artifacts/api-server/src/services/safeReturn/SafeReturnLiveShareNotifier.ts:52#export async function notifyLiveShareRecipient(`.
  It refuses across a block in either direction
  (`artifacts/api-server/src/services/safeReturn/SafeReturnLiveShareNotifier.ts:58#isBlockedBetween(db, sharerId, recipientUserId)`,
  fail-closed through `lib/blockGuard`) and goes through the notification privacy guard with
  `artifacts/api-server/src/services/safeReturn/SafeReturnLiveShareNotifier.ts:69#isLiveShare: true,`,
  so a push preview never carries an area. The template's link is
  `artifacts/api-server/src/services/notifications/NotificationTemplateService.ts:314#actionUrl: ({ shareId })`;
  both the in-app row (`travel-buddy-standalone/app/notifications.tsx:121#const target = normalizeNotificationRoute(notification.actionUrl);`)
  and a push tap (`travel-buddy-standalone/src/hooks/useNotificationHandler.ts:45#return normalizeNotificationRoute(data.actionUrl);`) follow it (`normalizeNotificationRoute` leaves this path as it is).
- **The sharer is told the truth.** The start response carries `recipientNotified`; when it is
  false the sharer sees
  `travel-buddy-standalone/app/(rent-a-buddy)/active.tsx:289#const notice = liveShareNoticeCopy(`,
  whose copy (`travel-buddy-standalone/src/lib/liveShareRecipient.ts:102#export function liveShareNoticeCopy(`)
  says a contact without an account is not on Portava and otherwise says only that the contact was
  not notified. **A block is never disclosed to the sharer.**
- **Failure honesty on the recipient view.** The fetch stays at
  `travel-buddy-standalone/src/components/safeReturn/LiveShareRecipientView.tsx:31#live-share/${encodeURIComponent(shareId)}`
  and checks `travel-buddy-standalone/src/components/safeReturn/LiveShareRecipientView.tsx:33#const outcome = classifyRecipientResponse(res.status, data);`.
  `travel-buddy-standalone/src/lib/liveShareRecipient.ts:44#export function classifyRecipientResponse(`
  keeps the server's three answers apart: 404 = ended (offer the newer link when supplied or retry if its status is unknown), 403 = not shared
  with you, 503 / network / a 200 without a share = Retry. While a share is active the area refreshes
  every three seconds (`travel-buddy-standalone/src/components/safeReturn/LiveShareRecipientView.tsx:57#const REFRESH_MS = 3_000;`);
  a temporary outage keeps the timestamped last area for the same viewer and link until the known deadline
  (`travel-buddy-standalone/src/components/safeReturn/LiveShareRecipientView.tsx:106#if (silent && result.kind === 'error' && result.temporary`).
  A refusal, changed account, background transition or different link retires the area. Reopen checks current access.
  For timed grants with remaining seconds, the area age follows the same server countdown.
  If a local clock suggests a stale observation is current, the stale warning stays visible.

### §28.3 Decisions (routine; recorded here because this census has no decision register)

| ID | Decision |
|---|---|
| TM-SR-01 | The recipient lands on `/safe-return/<shareId>`, the link the notice carries. The screen needs sign-in: the route is recipient-only on the server (`requireSafeReturnRecipient`). |
| TM-SR-02 | The sharer is told when the contact was not notified. The reason is named only for "not on Portava"; blocked, suppressed and failed notices read the same, so a block is not disclosed. |
| TM-SR-03 | While active, the recipient view re-reads every 60 s. A failed re-read keeps the last area and labels its time; only a 404 says the share has ended. |

### §28.4 Tests, red first, and mutations

- Server: `artifacts/api-server/src/test/safeReturnLiveShareRecipientNotice.test.ts` (registered on the
  api-server `test` line) — the template's link, the contact notified with a link to
  `/safe-return/<shareId>`, a contact with no account not notified and reported so, a blocked contact
  not notified. Red before the notifier existed; mutations S-M12 (template link), S-M13 (route emits),
  S-M14 (block check), S-M15 (non-account) all KILLED and restored by sha256.
- Client: `travel-buddy-standalone/src/lib/__tests__/liveShareRecipient.test.ts` (red on the missing
  module first) and `travel-buddy-standalone/app/safe-return/__tests__/safeReturnLiveShare.component.test.tsx`
  (active share; 503 → Retry → reads again; network failure → Retry; 404 → ended with the reason and
  no Retry; 403; a link with no id reads nothing). The screen test is RED against the pre-change
  `LiveShareRecipientView.tsx` (HEAD bytes restored by sha256 afterwards). Mutations C-M13 (a 503
  shown as ended), C-M14 (403 lost), C-M15 (sharer never told) all KILLED and restored by sha256.

### §28.5 What is not done, and what would turn this red

- **Not done.** The moving sharer is a physical signal (GPS mocking in the testing app). The area is
  city-level from `user_location_state`; the recipient view shows the sharer's `profiles.display_name`,
  which the server reads directly rather than through the display-name rule — recorded, not changed
  here. The view's "Message" action stays unwired: the recipient payload carries no sharer id.
- **Red when:** the recipient route starts answering a failed read with a 404 (the view would then say
  "ended" for an outage); the notifier stops checking blocks or stops setting `isLiveShare`; or the
  template's `actionUrl` stops pointing at `/safe-return/<shareId>`.

### §28.6 Cited, not graded

No row of this census grades the files §28 cites for TRUST-F10, so they are declared rather than
added to `CENSUS_SCOPE`: watching them would age this census on changes no verdict rests on.

- NOT-GRADED: travel-buddy-standalone/src/components/safeReturn/LiveShareRecipientView.tsx — the trusted contact's live-share view, cited in §28.2 for the recipient path; no Trust row grades Safe Return live sharing
- NOT-GRADED: artifacts/api-server/src/services/safeReturn/SafeReturnLiveShareNotifier.ts — the recipient notice, cited in §28.2 for its block check and privacy-guard flag; no Trust row grades Safe Return notifications
- NOT-GRADED: travel-buddy-standalone/app/safe-return/[shareId].tsx — the screen that mounts the view, cited in §28.2; TV-5a grades the Safety Center hub's links, not this deep-link target
- NOT-GRADED: travel-buddy-standalone/src/lib/liveShareRecipient.ts — pure response classifier and sharer copy, cited in §28.2 for how the view keeps 404 / 403 / 503 apart
- NOT-GRADED: artifacts/api-server/src/services/notifications/NotificationTemplateService.ts — cited in §28.2 only for the live-share template's actionUrl
- NOT-GRADED: travel-buddy-standalone/app/notifications.tsx — cited in §28.2 only for following a notification's actionUrl
- NOT-GRADED: travel-buddy-standalone/src/hooks/useNotificationHandler.ts — cited in §28.2 only for following a push's actionUrl
- NOT-GRADED: travel-buddy-standalone/app/(rent-a-buddy)/active.tsx — the sharer's screen, cited in §28.2 for the not-notified notice; no Trust row grades it
- NOT-GRADED: artifacts/api-server/src/test/safeReturnLiveShareRecipientNotice.test.ts — §28.4's server suite for the recipient notice
- NOT-GRADED: travel-buddy-standalone/src/lib/__tests__/liveShareRecipient.test.ts — §28.4's suite for the classifier and the sharer copy
- NOT-GRADED: travel-buddy-standalone/app/safe-return/__tests__/safeReturnLiveShare.component.test.tsx — §28.4's screen suite for the recipient view's five states

## §29 (lane tm-rab) — 2026-09-29 · Rent-a-Buddy gates are named when they refuse. **NO ROW MOVES.**

Testing-mode work package WP-01 (flows PLAT-F43, F45, F49, F50, F55, F56) wired
the Rent-a-Buddy booking lifecycle and admin moderation screens. The full record
— what a tester does, what the server writes, decisions, tests and mutations — is
in `docs/ops/testing-mode-flows.md` (section "TM-RAB lane (WP-01)"). This census
records only what touches the gates it already grades (TV-2a, the Rent-a-Buddy
verification door, §21).

**What changed at the gates.** Nothing about WHETHER a Rent-a-Buddy request is
refused. What changed is that a refusal now says WHICH gate refused, so the app
can show it as its own state (the gate's name, and what unblocks it) instead of
an empty list or a generic error:

- the master switch's 403 carries `gate`:
  `artifacts/api-server/src/routes/rentABuddy.ts:330#gate: "rent_buddy_enabled"`;
- the booking kill switches answered the same `feature_disabled` as the master
  switch; each refusal now names the engaged switch through
  `artifacts/api-server/src/lib/featureFlags.ts:179#export async function engagedRabBookingKillSwitch(`,
  which reads through the existing fail-closed `isKillSwitchEngaged` and decides
  nothing;
- the client's single mapping from refusal to sentence is
  `travel-buddy-standalone/src/services/rentABuddyGates.ts:243#export function describeGateRefusal(`.
  `verification_required` there carries the SAME route the §21 door uses
  (`/profile/verification`, from `bookingRefusalAction`), and the node test
  `rentABuddy.gates.test.ts` pins that equality, so the door cannot drift apart
  between the checkout and the new screens.

**Why no row moves.** TV-2a (entry points: Passport profile, Rent-a-Buddy gate)
is already `C` on the checkout and `become/apply` doors (§21); this adds more
screens that show the same actionable refusal, which is more of a met criterion,
not a new one. No Trust score, restriction, verification or report path changed:
the admin verification override (`PATCH /admin/users/:id/verification`) now
answers 5xx when its write fails instead of `ok`, and the new admin screen sends
only the fields the admin chose — neither alters what the override writes when
it succeeds. TRV2-08 (restrictions applied at booking) is unchanged: the booking
path still enforces `rent_buddy_user_limits`, not Trust restrictions.

**Freshness.** `rentABuddyMarketplace.ts` and `rentABuddySpec.ts` changed
line-neutrally (kill-switch refusal body names the switch; offer withdraw is
compare-and-set on `pending`); the per-file argument is in this census's entry in
`CENSUS_STALENESS_ACKNOWLEDGED.json`. The lines this census cites in them — the
marketplace trust-score read behind A16, A17 and TV-U1, and
`rentABuddySpec.ts:391#router.post(` — stayed in place then. The reference now follows the shared booking checks.

**Controlled evidence only.** Route tests on a fake client
(`artifacts/api-server/src/test/rentBuddyTestingModeWiring.test.ts`, RED 22/29 →
GREEN 29/29, 19 mutations all red) and client node/jest tests. Nothing was
applied to any database and no flag was changed.

Cited in this section, graded by no row of this census:

- NOT-GRADED: artifacts/api-server/src/lib/featureFlags.ts — the kill-switch naming helper is Rent-a-Buddy machinery that decides nothing; no Trust row rests on it.
- NOT-GRADED: travel-buddy-standalone/src/services/rentABuddyGates.ts — the client's refusal-to-sentence map; TV-2a's door is graded on the §21 files, which this only mirrors.
- NOT-GRADED: travel-buddy-standalone/src/services/__tests__/rentABuddy.gates.test.ts — test evidence for the section above, not a graded surface.
- NOT-GRADED: artifacts/api-server/src/test/rentBuddyTestingModeWiring.test.ts — test evidence for the section above, not a graded surface.

## §30 (safety lane) — 2026-09-30 · The event viewer gates hold when the read that decides them fails. **NO ROW MOVES.**

Safety lane, branch `claude/testing-mode-safety-gates-20260930` cut from `main` at `cd9a11d92`.
`head_commit` is not re-declared: this records a fix. Controlled evidence only — node:test route suites
over `failClosedSupabase`, which answers a failed read `{ data: null, error }` exactly as supabase-js does.
No flag, no migration, nothing applied to any database. The defects were found by the DV-83 round-14
verifier as S2 and S3 against another branch and re-located on `main`; the sweep in §30.3 is this lane's.

### §30.1 S2 — an unread `events_trust_gates_enabled` switched the age, verified and trust gates off

The flag was read two-state through `isFlagEnabled`, which answers `false` for off, absent AND
unreadable. For a capability flag `false` is the closed answer; for this flag it is the open one,
because `false` means "skip the gates". Three sites on `main` did this:

- `GET /events` — an 18+ event was listed to a provider-verified minor;
- `POST /events/:id/waitlist` — the minor was seated, `201 {"position":1}`;
- the shared `checkEventEligibility` — every caller admitted the minor: RSVP, `GET /events/:id`, join,
  both join-request approvals, invite accept, and outside this router `routes/mapSearch.ts`, the call
  gateway and the media resolver.

All three now read the flag through one three-state helper
(`artifacts/api-server/src/routes/events.ts:7292#eventTrustGatesRun`, over
`readFlagState`): `on` runs the gates, `off` and `absent` skip them exactly as before, and
`unreadable` RUNS them. Running them over an unknown flag can only refuse more — each gate already
fails closed on its own unread input (the trust seam, the age seam, the verified read). Sites:
`artifacts/api-server/src/routes/events.ts:780#eventTrustGatesRun(sc)`,
`artifacts/api-server/src/routes/events.ts:1153#eventTrustGatesRun(sc)`,
`artifacts/api-server/src/routes/events.ts:3441#eventTrustGatesRun(sc)`. These were the only three reads
of the flag in the tree.

### §30.2 S3 — a failed banned-role read was "not banned"

`GET /events` and the waitlist join bound no error on their `event_roles` read, so a failed read listed
an event the viewer is banned from and seated a banned viewer on its waitlist. Both now refuse with the
repository's retryable envelope, `503 degraded_unavailable`, before anything is listed or written
(`artifacts/api-server/src/routes/events.ts:1130#rolesErr`,
`artifacts/api-server/src/routes/events.ts:3437#bannedErrWl`). The list refuses rather than hiding
every event: the same read decides the staff bypass, and an empty list would state "there are no
events", the false answer this route already refuses for an unreadable block list and trust profile.
`checkEventEligibility`'s own ban arm was already closed.

### §30.3 The sweep of `routes/events.ts`

Every gate read in the router was classified by which way a failed read falls:

- **Closed already** (a failed read denies): `isBlocked` (delegates to the fail-closed
  `isBlockedBetween`); `readBlockExclusions` on the list; `checkEventEligibility`'s staff read (unread →
  no bypass → the gates run), its ban read, its verified read (unread → "not verified"), and its trust and
  age seams; `canViewEvent`'s staff, friendship, RSVP, role, circle and trip reads; every
  `getEventRole` caller (each grants on a positive role only); the list's friendship reads
  (unread → `friends_only` events hidden); the private-event join gate's join-request, circle and trip
  reads; the `events_enabled` / `events_waitlist_enabled` / `events_chat_enabled` capability flags
  (unread → off); `disable_media_uploads` (kill switch, unread → engaged).
- **Open, fixed here:** the three flag reads (§30.1), the two ban reads (§30.2), and
  `POST /events/:id/invites/:inviteId/accept`, which ran `checkEventEligibility` only `if (ev && …)` over
  an event read that bound no error — a failed read skipped the gate and still marked the invite
  accepted (`200 {"ok":true,"status":"accepted"}`). It now refuses `503 degraded_unavailable` before any
  write (`artifacts/api-server/src/routes/events.ts:5721#evErr`).
- **Recorded, not changed (not a gate this lane was asked about):** `getGoingCount` answers an unread
  RSVP count as 0, so a capacity check can overbook on an outage; the host safety summary answers an
  unread banned list as `blockedUsers: []`; `POST /events/:id/waitlist/accept` does not re-run the
  eligibility gates at accept time (a ban removes the waitlist row, but that delete's error is not
  checked). None is a failed read admitting a viewer past a block, ban, age, verified or trust gate. All four
  are closed below, in §30.6–§30.9.

### §30.4 Rows

**NO ROW MOVES.** `TV-5b` (age gating) is `W` for its second conjunct — no client names the refusal —
and that is unchanged; this closes a fail-open under its first conjunct, which §-TV-5b records as BUILT,
on the one path where the flag could not be read. `A17` (Trust read through its canonical seam) is
unchanged: no trust read moved, only whether the gate that consumes it runs. Event-level bans are graded
by no row of this census; they are cited here because they sit in the same gate.

### §30.5 Tests (seen RED first) and mutations

`artifacts/api-server/src/test/eventsGateReadsFailClosed.test.ts`, registered in the api-server `test`
script. RED on `cd9a11d92`: EG1, EG1b (list, flag unread), EB1 (list, roles unread), WG1 (waitlist, flag
unread), WB1 (waitlist, ban read unread), RS1 (RSVP through `checkEventEligibility`, flag unread), DT1
(detail, flag unread), IA1 (invite accept, event unread); GREEN after. CONTROLS green on both trees:
EG0, EG0b, EB0, WG0, WB0, RS0, IA0. Byte-identity: H1–H3 pin the healthy list body (flag on / off /
absent) by sha256 with the per-request `sessionId` normalised, H6 the healthy RSVP body, H4, H5 and H7
the exact waitlist and invite bodies — all captured on `cd9a11d92` before the fix. The verifier's probe
`zz-v14-eventsListGatesUnread`: EG1, EB1, WG1, WB1 red → green; EG0, EG0b, EB0, WG0, WB0 green throughout.

Mutations, each applied alone and restored byte-identically (sha256 checked after each), all KILLED:
the helper two-state (EG1, EG1b, WG1, RS1, DT1); the helper running the gates over an ABSENT row (H3,
H5); each of the three sites back to `isFlagEnabled` (RS1+DT1; EG1+EG1b; WG1); the list's roles error
ignored, and refused as `forbidden` instead of the degraded envelope (EB1, EB1); the waitlist's ban error
ignored, and refused as `forbidden` (WB1, WB1); the invite-accept event error ignored (IA1). 10 applied,
10 killed, 0 survivors.

What would turn this red: an 18+ event listed, waitlisted or RSVP'd to a verified minor when the gate flag
cannot be read; a banned viewer listed or waitlisted when `event_roles` cannot be read; an invite accepted
past a gate that did not run.

### §30.6 Waitlist seating runs the join gate — at the offer and at accept

Found by this lane's sweep (§30.3) and closed in the same branch. A waitlisted user reached a seat
through three paths, none of which ran `checkEventEligibility` (block, ban, verified, trust, age):
`POST /events/:id/waitlist/accept`, the route's `promoteNextWaitlisted` (called when a seat frees:
RSVP cancel, leave, attendee removal, an expired or refused offer) and the hourly
`lib/eventWaitlistSweeper.ts`. A user eligible when they queued need not be eligible now — banned since,
blocked by the host, an age signal since verified — and on the pre-fix tree each such user was offered
the seat and seated on accept (`200 {"status":"going"}`).

- **Accept** runs the gate after the visibility re-check
  (`artifacts/api-server/src/routes/events.ts:3551#checkEventEligibility`). A refusal writes nothing:
  the gate's own `403`, or `503 degraded_unavailable` when a gate input could not be read
  (`artifacts/api-server/src/routes/events.ts:7366#sendEligibilityRefusal`). The accept's event read now
  names the gate columns and binds its error (`artifacts/api-server/src/routes/events.ts:3534#evCapErr`;
  a failed read was `404 "Event not found"`, now `503`).
- **Both promoters** offer the seat to the first ELIGIBLE user in queue order through one helper
  (`artifacts/api-server/src/routes/events.ts:7317#eligibleWaitlisted`; the route's call is
  `artifacts/api-server/src/routes/events.ts:695#pickEligibleWaitlisted`, the sweeper's
  `artifacts/api-server/src/lib/eventWaitlistSweeper.ts:261#eligibleWaitlisted`). An ineligible user is
  skipped and their row LEFT: a refusal can come from the fail-closed block read, and deleting over an
  outage would drop an innocent user from the queue for good. An unreadable event, or an unreadable
  verdict, offers nobody at or behind that user — skipping them would jump the queue over someone the
  gate could not judge; the sweeper counts that event `unreadable`.
- To tell "could not read" from "refused", `checkEventEligibility`'s refusals over an unread input carry
  `unavailable: true` (`artifacts/api-server/src/routes/events.ts:737#unavailable`): the ban read, the
  trust seam, the age seam, and the verified read, which bound no error and read a failure as "not
  verified" (`artifacts/api-server/src/routes/events.ts:783#profileErr`; its
  `UNCHECKED_READS_ALLOWLIST.json` entry is deleted). The other callers still send `errorCode`/`message`,
  so no other route's answer changes. The block read still folds a failure into "blocked"
  (`isBlockedBetween`); at accept that is a `403`, not a `503` — closed, but not told apart.

### §30.7 A ban's waitlist delete is checked

Two routes ban: `POST /events/:id/roles {role:"banned"}` and `POST /events/:id/block-user/:userId`. Both
deleted the banned user's waitlist row without binding the error and answered `{ok:true}` over a delete
that failed. Both now bind it and answer `503 degraded_unavailable` ("the ban was recorded, but their
waitlist place could not be removed"); the ban itself is still written, so the leftover row cannot be
offered or accepted (§30.6)
(`artifacts/api-server/src/routes/events.ts:3934#banWlDelErr`,
`artifacts/api-server/src/routes/events.ts:6470#wlDelErrBu`). `block-user`'s ban upsert was unchecked too —
`{ok:true}` over a ban that was not written — and now refuses `db_error` before anything is removed
(`artifacts/api-server/src/routes/events.ts:6467#banErrBu`), as the roles route already did.

### §30.8 An unreadable going-count admits nobody

`getGoingCount` answered a failed `event_rsvps` read as 0. It now answers `null`
(`artifacts/api-server/src/routes/events.ts:365#null`), and every consumer was classified:

- **Capacity checks refuse `503 degraded_unavailable`, writing nothing:** join
  (`artifacts/api-server/src/routes/events.ts:3259#sendCapacityUnavailable`), waitlist accept (row and
  offer left; `artifacts/api-server/src/routes/events.ts:3553#sendCapacityUnavailable`), and both
  join-request approvals, which share one writer
  (`artifacts/api-server/src/routes/events.ts:5540#sendCapacityUnavailable`). The approvals have already
  marked the request approved; the refusal says no seat was given and a retry seats them.
- **`syncEventState` holds the state it has** (`artifacts/api-server/src/routes/events.ts:628#going`). A
  count of 0 reopened a full event to walk-ins; an unknown count now writes no transition either way.
- **No `going_count` write stamps an unread count**: the nine `update({ going_count })` sites are
  conditional on a read count, and the three combined updates send `going_count: undefined`, which
  supabase-js drops from the JSON body.

Residual, not changed: `POST /events/:id/rsvp` and invite accept admit on the event's stored `state`, not
on a count; with the reopen arm closed, that state is the one the last READABLE count produced.
`waitlist_count` beside the ban's count write still reads an unread waitlist as 0 (the §30.3 class that
`recountEventWaitlist` already handles elsewhere); it decides no admission.

### §30.9 The host safety summary does not show an empty list over a failed read

`GET /events/:id/safety-summary` answered each unread list as `[]` — for the banned list, "nobody is
banned". Each list (`reports`, `noShows`, `blockedUsers`) is now `null` when its read failed, and a
`failedSources` array names them (`artifacts/api-server/src/routes/events.ts:6543#blockedUsers`,
`artifacts/api-server/src/routes/events.ts:7387#safetySummaryFailedSources`). The healthy body is
byte-identical — no `failedSources` key. No client consumes this route: a search of every tracked file
(the Expo app, `travel-buddy-standalone`, `lib/`, `packages/`) finds none, and
`docs/architecture/mobile-reachability-ledger.json` classifies it `DEAD ENDPOINT`. There is no screen to
make honest; a future one must render `null` + `failedSources` as "could not be loaded", not as empty.

### §30.10 Rows, tests and mutations for §30.6–§30.9

**NO ROW MOVES.** Waitlist seating, bans, capacity and the safety summary are graded by no row of this
census; `TV-5b` and `A17` are unchanged for the reasons in §30.4 — this runs the existing gate on two more
paths, it moves no trust or age read.

`artifacts/api-server/src/test/eventsWaitlistCapacityFailClosed.test.ts`, registered. RED on the pre-fix
source (38): WA1–WA6, PR1–PR7, SW1–SW4, BD1, BU1, BU2, JN1, WA7, AP1, AQ1, SY1, GC1 ×11 (one per
`going_count` write site), SS1, SS2. GREEN on both (23): WA0, PR0, SW0, BD0, BU0, JN0, JN0b, WA7b, AP0,
AQ0, SY0, GC0 ×11, SS0. Healthy bodies pinned exactly: accept, cancel, ban, block-user, join, both
approvals, and the summary with `generatedAt` normalised. `eventWaitlistSweeper.test.ts`'s
table-agnostic double answers the new eligibility reads as an all-eligible world; its 16 cases are
unchanged and green.

Mutations, each applied alone and restored byte-identically (sha256 checked after each): 44 applied, 44
killed, 0 survivors — the accept gate, its 503 arm, its event-read error and its gate columns; the
promoter's head check, unreadable stop, call site and window; the helper's unavailable stop and `want`;
the four `unavailable` markers; both ban deletes and the block-user ban write; `getGoingCount`'s null,
`syncEventState`'s hold, the four capacity guards, all nine conditional writes and three `?? undefined`
writes; the summary's three `null` arms and `failedSources` both ways; and the sweeper's gate, event-read
error, unavailable count and window. The gate-columns mutation first survived — the double returned
whole rows whatever `.select()` named — and the test world now projects plain column lists on `events`.

What would turn this red: a banned, blocked, under-age or unverified waitlister offered or seated; an
offer made past a user whose eligibility could not be read; `{ok:true}` over a failed ban delete; a
seat given, a full event reopened or `going_count` stamped over an unread count; `[]` for a safety list
that could not be read.

Cited in this section, graded by no row of this census:

- NOT-GRADED: artifacts/api-server/src/test/eventsGateReadsFailClosed.test.ts — §30.5's controlled evidence for the event gate fixes; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/routes/mapSearch.ts — §30.1 names it only as one caller of the shared `checkEventEligibility` whose gates the flag fix keeps on; map search is not a Trust surface this census grades, and the file was not changed.
- NOT-GRADED: artifacts/api-server/src/test/eventsWaitlistCapacityFailClosed.test.ts — §30.10's controlled evidence for the waitlist, ban-delete, capacity and safety-summary fixes; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/lib/eventWaitlistSweeper.ts — §30.6 names it as the second promoter the eligibility gate now covers; waitlist seating is graded by no row of this census.
- NOT-GRADED: artifacts/api-server/src/test/eventWaitlistSweeper.test.ts — §30.10 names it only because its double was taught the new eligibility reads; no Trust verdict moves on it.
- NOT-GRADED: docs/architecture/mobile-reachability-ledger.json — §30.9 cites its `DEAD ENDPOINT` classification of the safety summary as a reachability fact; it is a generated ledger, not a Trust surface.

## §31 (sensing-trust lane) — 2026-10-03 · Five trust reads that granted on a failed read now refuse; the identity-check screen, its failure copy and the verification write are finished. **THREE ROWS MOVE: TV-2b, TV-2d and TV-U8, each W → C.**

Sensing-trust lane, branch `claude/lane-sensing-trust-20261003` cut from `main` at `0fa752ece`.
`head_commit` is **not** re-declared: this section records fixes and grades three rows. It does not
re-measure 108 requirements. The server and client evidence is controlled: node:test route suites over
fakes that answer a failed read `{ data: null, error }` exactly as supabase-js does, and jest component
tests with only the network faked. The one database suite (§31.3) runs on real PostgreSQL carrying the
repository's migration chain, so it certifies the chain and the code, not a deployment. No flag was
touched, no migration was added, and nothing was written to any hosted database. Production
(`ajrurzioarfkagpuxfnb`) was read with aggregate `SELECT`s only, on 2026-10-03:
`profiles_verification_level_check` still holds the five-value list (2870 not applied);
`identity_verifications` 0 rows, `trust_restrictions` 0, `user_interaction_cooldowns` 0, active
`safe_return_sessions` 0, held delayed posts 0, age-limited meetups 0. **No production user was in a
position to be harmed by any fail-open below on that date.** That is a statement about the data, not
about the code: each defect fired the moment its input existed.

### §31.1 Fail-opens closed (the lane's first priority)

Each of these granted access on a read that never answered. Each is now closed, and each was RED on
`0fa752ece` before its fix.

1. **Trust restrictions, two ways** (`TrustRestrictionService.getRestrictionState`).
   (a) Its "table missing" classifier matched `42P01`, `PGRST204` (PostgREST's COLUMN-not-found code)
   and ANY message containing "does not exist". A dropped column (`42703`), an operator drift (`42883`)
   or a missing function was therefore read as "never migrated", and every restriction stopped being
   enforced. The narrow rule now lives in one place,
   `artifacts/api-server/src/lib/absentTableError.ts:42#export function isAbsentTableError(error: unknown): boolean {`:
   `42P01`/`PGRST205`, or a code-less error with the exact table wording, and nothing else.
   (b) Its fail-closed branch closed hosting and messaging but LEFT `private_plan_access` and
   `location_plan_join` OPEN as "low-risk". The second gates the START of a live LOCATION broadcast to
   a trip crew. Measured on `0fa752ece` with `trust_restrictions` unreadable: a restricted user's
   `POST /trips/:id/crew/live-share/start` answered `201` (share started) and
   `POST /trips/:id/accept-invite` answered `200`. All four types now close
   (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:250#canJoinLocationPlans: false,`),
   and both gates refuse retryably BEFORE the restriction message, because an outage is not a
   restriction on this person (`artifacts/api-server/src/routes/tripCrewLocation.ts:487#sendError(res, "degraded_unavailable",`,
   `artifacts/api-server/src/lib/tripTrustGate.ts:267#sendError(res, "degraded_unavailable",`).
2. **Interaction permissions, two ways** (`resolveInteractionPermissions`, the gate 15+ routes call).
   (a) The same broad "does not exist" classifier turned column drift on a DENY table into "nobody has
   one of these". A banned or deleted target became interactable, a suspended viewer was unsuspended,
   an age-restricted target became invitable, a follow or friend-request opt-out was ignored, and a
   `no_one` message privacy was bypassed. It now uses `isAbsentTableError`
   (`artifacts/api-server/src/services/interactionPermissions.ts:165#return isAbsentTableError(error);`).
   (b) `isActiveCooldown` answered `false` on a read error. The engine documented this as a known
   fail-OPEN and left it, so an unreadable `user_interaction_cooldowns` let a viewer inside the 90-day
   post-block cooldown follow and friend-request again. The cooldown is now assumed in force, the
   failure is named in `degradedReads`, and the verdict is marked degraded
   (`artifacts/api-server/src/services/interactionPermissions.ts:552#if ((res as any).error && !isTableMissingError((res as any).error)) return true;`).
   An ABSENT table still means no cooldown exists.
3. **Meetup age gate, create path** (`POST /meetups`). The create path invited from `inviteeIds` and
   applied the trip, circle and friend scope rules, but SKIPPED the age rule that
   `POST /meetups/:id/invites` applies. The invite row is what `canAccessMeetup` admits on. Measured on
   `0fa752ece`: a 19-year-old and a verified minor were both invited into 21+/18+ meetups. Both paths
   now share one batched pre-check through the `lib/gateAge.ts` seam
   (`artifacts/api-server/src/routes/meetups.ts:1449#async function partitionInviteesByAge(`), which
   withholds `verified_minor` and `unreadable`. The `/invites` pre-check was `if (sc) { … }` with no
   else, so a missing service client skipped it; it now refuses `503`. The scope reads now bind their
   errors (`SILENT_SUPABASE_READS_BASELINE.json`: `meetups.ts::S4` 2 → 0).
4. **The verified-minor signal past its scan window** (`readVerifiedAgeSignal`). It read the newest 50
   `identity_verifications` rows. A verified minor who opened 50 undecided sessions after the underage
   result pushed it out of the window, and the read answered "no contradiction": every 18+ gate fell
   back to the adult birthday they had typed. A full window with no decided row is now followed by one
   direct read for the newest decided row
   (`artifacts/api-server/src/lib/travelerVerification.ts:264#.not("is_over_18", "is", null)`), and a
   failure of that read is `unreadable`, never "clean".
5. **Delayed geotag during Safe Return** (`hasActiveSafeReturn`). It answered `false` on a read error
   ("fail open — don't hold post forever"), so an unreadable `safe_return_sessions` PUBLISHED a held
   post, copying its original coordinates to the public columns, for an author who might be mid-Safe
   Return. That is the one window the hold exists to protect. It now answers `null`, and the worker
   holds the post for that tick
   (`artifacts/api-server/src/lib/delayedPostPublisher.ts:153#async function hasActiveSafeReturn(db: any, userId: string): Promise<boolean | null> {`).
   The post stays eligible, and the next tick publishes it once the read answers.

And one client-side fail-open, in the same class:

6. **The client's block list belonged to the wrong account.** `BlockedIdsProvider` loaded once per
   app session, behind a ref that nothing reset. After a sign-out, the next account on the device
   filtered every client-side people list (crew map, circle members, saved people, trips, reviews)
   against the PREVIOUS account's blocks and showed the people it had blocked itself. A slow response
   could also land after a switch, and a failed load looked the same as "you have blocked nobody". The
   lists are now keyed to the signed-in account, superseded responses are dropped, and `loadFailed`
   says when a load did not read both lists
   (`travel-buddy-standalone/src/context/BlockedIdsContext.tsx:50#const requestSeq = useRef(0);`). The
   server still enforces every block; this fixes the client's copy.

### §31.2 Row moves

| **ID** | **was** | **now** | why |
|---|---|---|---|
| TV-2b | W | **C** | The one missing clause was §13's bolded *"what we never store"*. `travel-buddy-standalone/app/profile/verification.tsx:299#function PrivacyDisclosure() {` renders a WHAT WE NEVER STORE list and a WHAT WE KEEP list above the GET VERIFIED buttons (`travel-buddy-standalone/app/profile/verification.tsx:239#<PrivacyDisclosure />`), so they are read before the hand-off. The lists live in `travel-buddy-standalone/src/lib/verificationDisclosure.ts:57#export const VERIFICATION_NEVER_STORED: readonly NeverStoredItem[] = [`. They are facts about the schema, not policy: `verificationDisclosure.test.ts` reads `identity_verifications`' DDL and the server's `VerificationResult` type, and fails if a never-stored item gains a column or a kept item loses one. Hand-off, pending and success/failure were already ✓ in the row's own evidence. |
| TV-2d | W | **C** | Both halves of §13's settlement condition. Human copy: each normalized reason has a sentence (`travel-buddy-standalone/src/lib/verificationDisclosure.ts:100#export function verificationFailureCopy(`), using the plan's own wording for the two it names, and the raw `failureReason.replace(/_/g,' ')` is gone. Underage: a FAILED check whose reason is `underage` does not re-offer either check button (`travel-buddy-standalone/src/lib/verificationDisclosure.ts:113#export function verificationRetryAllowed(`). It routes to a new age-requirements screen (`travel-buddy-standalone/app/profile/verification.tsx:264#AGE REQUIREMENT`, `travel-buddy-standalone/app/profile/age-policy.tsx`, registered in `PORTAVA_ROUTES`), which states only behaviour the server already enforces. The server's rate limit (3 sessions a day) is unchanged, and §13 placed this row in the client lane. |
| TV-U8 | W | **C** | The row's database half, which was the only half missing. `artifacts/api-server/src/test/db/trustVerificationWrite.db.test.ts` runs the route's OWN `persistResult` (and through it `applyVerifiedProfile`) through the real supabase-js client against real PostgreSQL, so every write is answered by the database's CHECKs, unique index, RLS and grants. U8-1 checks that a verified result is stored with the level `toVerificationLevel` returns, for both values. U8-2 checks that an underage failure is stored as the verified-minor evidence without raising the level. U8-3 checks that the constraints refuse an unknown status, an unknown level and a second active session. U8-4 checks RLS: a user reads only their own rows, cannot write any, and anon reads nothing. U8-5 checks that 2370 refuses anon and authenticated every trust table with `42501`. CI's `test:db-local` job replays the chain (2370 and 2870 included; neither is in `KNOWN_UNREPLAYABLE.json`), runs every `src/test/db/*.db.test.ts` and refuses a skipped run, so this is a standing gate, not a one-off. §17's *"TV-U8's database half cannot be exercised until 2870 applies"* is superseded: it can be, and is, on the replayed chain. |

**Not moved, and why.** `TV-5b` stays **W**. Its §19.5 condition now holds: every age refusal the server
sends is named on a client surface. Rent a Buddy checkout gives `age_requirement` a fourth, persistent
`ineligible` class (`travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts:203#export function isBookingIneligible(`).
The meetup screen and the circle-invite pane name `not_verified_adult`
(`travel-buddy-standalone/src/lib/ageRefusal.ts:56#export function ageRefusalPresentation(`), and event
refusals carry the server's own sentence through `json.message`. But §19.5 called that condition
necessary ("only when"), and the row's second conjunct is wider: *"unverified users see a 'verify to
access' gate, not silent hiding"*. `GET /events` still drops `verified_only` and age-limited events,
with no prompt, for a viewer it cannot age or who is unverified. That is the `if (viewerAge == null) return false;`
arm of the list filter in `routes/events.ts`. Changing it is a product decision tied to D-DOB, and the
file is outside this lane's zone. **TV-5b's remaining gap is that one surface.**
`TV-1c` stays **W**: 2870 is still applied to no hosted database, and U8-1 is what will fail there
until it is.

### §31.3 Tests (seen RED first) and mutations

Server, all registered in the api-server `test` script. Each was RED on `0fa752ece` before its fix:
`trustRestrictionEnforcement.test.ts` and `trust.test.ts` (the classifier and the four-type close),
`tripCrewRosterUnreadable.test.ts` T3/T4 and `tripInviteRespond.test.ts` (the two gates; T1, T2 and T5
are controls), `interactionPermissionsReadFailures.test.ts` (7 red, each paired with its readable and
`42P01` controls), `meetups.test.ts` A1–A6 and I1–I3 (6 red), `verifiedMinorGate.test.ts` (2 red, 2
controls), and `delayedGeotag.test.ts` (1 red, 1 control). Client: `verificationDisclosure.test.ts`
(10) and `verification.failureUx.component.test.tsx` (5), red before (raw enum shown, underage
re-offered, no disclosure); `rentABuddy.verificationRoute.test.ts` V10–V14 (4 red);
`ageRefusal.test.ts` (8; the module did not exist); `checkout.ageRefusal` (3 red of 3),
`MeetupDetail.ageRefusal` (2 red of 4), `notifications.ageRefusal` (2 red of 4); and
`BlockedIdsContext.identity` (4 red of 4, plus 2 added for mutation survivors). Database:
`trustVerificationWrite.db.test.ts`, 6/6 on real PostgreSQL. It pins no code fix, so its "red" is the
mutation proof below.

Mutations, each applied alone and restored byte-identically, with sha256 checked after each:

- **Server fixes:** 18 applied, 18 killed.
- **Client fixes:** 30 applied. The first pass left 3 survivors, each a real arm with no test (a
  block-list load that THROWS, a slow response after sign-out, and a code or `API <status>` placeholder
  shown as an age-refusal body). One test each was added, and all 3 are now killed: 30/30.
- **The four booking-error mutations, rerun** after the code moved to keep cited lines at their
  numbers: 4/4 killed.
- **TV-U8:** 8 applied, 8 killed. Code side: the profile write skipped (U8-1), the redaction handle
  dropped (U8-1, U8-2), the level hard-coded (U8-1), and the failure reason dropped (U8-2). Database
  side, on the lane's own database and restored after each: production's pre-2870 five-value CHECK
  (U8-0, U8-1; this is the H5 refusal, reproduced), RLS off on `identity_verifications` (U8-0, U8-4),
  2370 undone for `trust_settings` (U8-0, U8-5), and the one-active-session index dropped (U8-3).

**0 non-equivalent survivors.**

### §31.4 Headline, restated from the rows

Three requirements move from BUILT-BUT-WRONG to BUILT-AND-CORRECT. CONSTRUCTED does not move, because
all three were already built; CORRECT rises by three.

> **Trust, at this tree: 108 requirements · 89 BUILT-AND-CORRECT · 12 BUILT-BUT-WRONG ·
> 5 NOT-BUILT · 2 CANNOT-VERIFY → CONSTRUCTED 101 / 108 = 93.5 % · CORRECT 89 / 108 = 82.4 %.**
>
> Against §21.4's 108 · 86 / 15 / 5 / 2 → CONSTRUCTED 93.5 % · CORRECT 79.6 %:
> **CONSTRUCTED UNCHANGED, CORRECT +2.8 points.**

| BUILT-AND-CORRECT | **89** |
|---|---|
| BUILT-BUT-WRONG | **12** |
| NOT-BUILT | **5** |
| CANNOT-VERIFY | **2** |

*This supersedes §21.4's table and supersedes nothing else. The denominator is unchanged at 108. None
of §31.1's fixes moves a verdict: rows A17, TRV2-08 and TV-P2 grade WHICH reads exist and who calls
them, and none of that changed. What changed is that a failed read no longer grants.*

### §31.5 What this does NOT claim, and what would turn it red

- **Nothing here is production evidence.** TV-U8's database half runs on the replayed chain. Production
  still carries the pre-2870 CHECK, and the verified-profile write U8-1 proves storable here is
  rejected there until 2870 is applied (TV-1c, D-2870-APPLY).
- **The remaining non-C rows are not code-actionable here.** All 19 are owner-gated (D-DOB,
  D-PROVIDER, D-BADGE, D-MODACTION-*, D-SUSPENSION-UX, D-RESTRICTION-REACH, D-REVERSAL, D-SCORING, and
  legal content for TV-5a/TV-7c) or await a deployment (A6, TV-1c), except TV-5b's one surface above.
- **Recorded, not changed (outside this lane's zone or an owner decision):**
  - The identity-verification retention purge removes `failed`/`expired` rows after 90 days, and an
    underage result is a `failed` row. After 90 days, every age gate falls back to the typed date of
    birth for a verified minor. The retention period is an owner decision.
  - `POST /events/:id/waitlist` answers an unreadable age check `403 forbidden` rather than a
    retryable `503`. It is closed, but not told apart (`routes/events.ts`, PR #530's zone).
  - `optionalUser` (`lib/http.ts`) treats a banned account's still-valid token as signed in on the
    optional-auth routes.
  - Other "does not exist" classifiers in other lanes' files have the same breadth that §31.1(1a)
    removed here: `lib/capability/schemaCapability.ts` (where `42703` can fall through to
    table-missing), `lib/liveReferenceMessages.ts` and `lib/wallMomentRead.ts`.
- **Red if:** a restricted user starts a crew location share or accepts a private-trip invite while
  `trust_restrictions` is unreadable; column drift on a DENY table or an unread cooldown lets an
  interaction through; a meetup created with invitees seats an age-ineligible one; an underage result
  older than 50 newer sessions stops refusing; a held post publishes coordinates while
  `safe_return_sessions` is unreadable; the verification screen loses its never-stored list or
  re-offers the check after `underage`; the verification write or the trust tables' grants drift from
  what U8-0..U8-5 pin.

Cited in this section, graded by no row of this census:

- NOT-GRADED: artifacts/api-server/src/lib/delayedPostPublisher.ts — §31.1(5)'s Safe Return hold; the delayed-geotag hold is graded by no Trust row, and the fix moves no verdict.
- NOT-GRADED: travel-buddy-standalone/src/context/BlockedIdsContext.tsx — §31.1(6)'s client block-list copy; the server enforces every block, and no Trust row grades the client's copy.
- NOT-GRADED: artifacts/api-server/scripts/SILENT_SUPABASE_READS_BASELINE.json — §31.1(3) names the lowered `meetups.ts::S4` count; a guard's baseline, not a Trust surface.
- NOT-GRADED: artifacts/api-server/src/test/tripCrewRosterUnreadable.test.ts — §31.3's controlled evidence for the crew live-share gate; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/tripInviteRespond.test.ts — §31.3's controlled evidence for the private-trip invite gate; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/interactionPermissionsReadFailures.test.ts — §31.3's controlled evidence for the interaction-permission fixes; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/meetups.test.ts — §31.3's controlled evidence for the meetup create-path age pre-check; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/verifiedMinorGate.test.ts — §31.3's controlled evidence for the scan-window fix; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/delayedGeotag.test.ts — §31.3's controlled evidence for the Safe Return hold; no Trust verdict moves on it.
- NOT-GRADED: travel-buddy-standalone/src/lib/__tests__/ageRefusal.test.ts — §31.3's suite for the client age-refusal copy; TV-5b does not move on it (§31.2).
- NOT-GRADED: artifacts/api-server/src/lib/capability/schemaCapability.ts — another lane's file, named in §31.5 only as a finding; not changed here.
- NOT-GRADED: artifacts/api-server/src/lib/liveReferenceMessages.ts — another lane's file, named in §31.5 only as a finding; not changed here.
- NOT-GRADED: artifacts/api-server/src/lib/wallMomentRead.ts — another lane's file, named in §31.5 only as a finding; not changed here.

## §32 — 2026-10-04 (re-census, integration): no row moves, and PR #584 is a THIRD entrance to the fail-open §31.1 enumerates as two

**What this section is.** The re-census pass of the 3–4 October merged surfaces, opened on a corpus
measurement rather than a suspicion: `check:census-integrity` returns the same `C` at `f71cfb85f` as
it did at `626b46b7e`, 108 commits and seventeen pull requests earlier. PR #584 —
*"interactionPermissions: a rejected read is unread, never a synthetic 42P01"* — is the one this
census was asked to grade. Scope: the rows whose SUBJECT #584 touched, §31's three moves re-derived,
and all nineteen non-C rows re-read against their own settlement conditions. Nothing else is re-read.

**`head_commit` is NOT re-declared.** 188 counted files are watched here and this pass read four.
Documentation only: no code, no migration, no flag, no schema change, and **this section read no
database** — §31's production readings are quoted as what §31 took.

### 32.1 PR #584 appears nowhere in this census, and the reason is an ancestry fact worth recording

§31 is dated 2026-10-03 and is *"the sensing-trust lane, branch `claude/lane-sensing-trust-20261003`
cut from `main` at `0fa752ece`"*. #584 is dated 2026-10-03 and was merged independently.

**`git merge-base --is-ancestor` of #584's commit against the commit that wrote §31 FAILS.** The two
landed on the same day on separate branches, both are in `f71cfb85f`, and neither knew about the
other. So §31 graded `resolveInteractionPermissions` at a tree where #584's defect was still live,
and this census carries no record of the fix at all.

**Both PRs were fixing the same fail-open in the same function.** §31.1 item 2 enumerates it *"two
ways"*. At `f71cfb85f` there were three.

### 32.2 The third entrance, and why §31's own fix did not close it

§31.1 item 2(a) narrowed the "table missing" classifier to the one correct rule — an absent table
only — because the old one matched a column-not-found code and any message containing *"does not
exist"*, so column drift on a DENY table read as *"nobody has one of these"*
(`artifacts/api-server/src/services/interactionPermissions.ts:165#return isAbsentTableError(error);`).

That narrowing is right and is not withdrawn. **It also cannot help against an error that carries the
absent-table code literally** — and the function was manufacturing exactly that. The gate's reads run
through `Promise.allSettled`, and a REJECTED read (a thrown client error, a dropped connection, an
aborted request) was normalised into a synthetic error object **stamped with the absent-table code**.
Fed to the narrowed classifier, that synthesised code matches, so:

- `user_restrictions` thrown → *"nobody restricts you"*;
- `user_mutes` thrown → *"you have muted nobody"*;
- the failure is **not** entered in `degradedReads`, so the verdict is not marked degraded either —
  the one signal §31.1 item 2(b) added for the sibling case.

#584 replaces the synthetic code with one that means what happened
(`artifacts/api-server/src/services/interactionPermissions.ts:470#: { data: null, error: (r.reason && (r.reason as any).code) ? r.reason : { code: "REJECTED", message: String((r.reason as any)?.message ?? r.reason) } }, // never 42P01: a rejected read is unread, not an absent table`).
A rejected read is now a real error, so it is a degraded read and is named.

**This is the sharper finding, and it is about the guard rather than the code**: 2(a) made the
classifier narrow and correct, which made the SYNTHETIC code more dangerous, not less — a broad
classifier and a fabricated code are two ways to the same wrong answer, and closing one while the
other is still open leaves the hole open. The two fixes are only complete together, and no document
in this repository said so until this section.

### 32.3 Row moves: none, in either direction

**0 up, 0 down.**

**No up move.** Each of the nineteen non-C rows was re-read against the settlement condition its own
cell states, and every one of them names a person or a deployment:
**owner decisions** — TV-P2 (`D-DOB`), TV-P3 and TV-0a (`D-MODACTION-*`, then a migration), TV-0e and
TV-2c (`D-BADGE`), TV-6a (`D-PROVIDER`), TV-4b (`D-SUSPENSION-UX`), TV-U2 (`D-SCORING`), TRV2-08
(`D-RESTRICTION-REACH`), TRV2-10 (`D-REVERSAL`);
**a deploy** — A6 (a production measurement by definition), TV-1c (2870 applied to no database);
**a vendor sandbox** — TV-6b (a transcript through the chosen provider, after TV-6a);
**a client lane** — TV-5a (two links, one of which needs a surface that does not exist), TV-7c (no
privacy-policy surface exists at all), TV-4a (an admin route that acts on a report row);
**a second conjunct on another team's file** — TV-5b, whose remaining gap §31 locates precisely as the
events list filter;
**and TV-P0 and TV-U1**, which grade the ENCODING of invariants and the separation of eight concepts
rather than a behaviour. #584 bears on none of them.

**No down move, checked rather than assumed.** #584 removes a permissive branch and adds a degraded
signal. It introduces no affordance, no new field and no new permission, so there is no prohibition
row for it to falsify.

### 32.4 Two `C` rows that were true at this tree ONLY because #584 merged

No verdict moves. These are recorded because the dates matter: at the commit §31 declared, both cells
were false for the thrown-read case, and §31 could not have known.

| id | V | the row's own claim | what #584 was needed for |
|---|---|---|---|
| A12 | **C** | *"Authorization is server-side: restrictions are enforced at the action seam, not inferred by the client"*, resting on the open-thread seam's *"primary, fail-closed `resolveInteractionPermissions`"* | Fail-closed on a resolved database error: yes, both before and after. Fail-closed on a REJECTED read: no, until #584 — a thrown restriction read was absorbed as an absent table and the seam answered permissively. The word in this cell is *fail-closed*, and it is true of every failure mode for the first time at `f71cfb85f`. |
| C16 | **C** | *"Degraded reads are labelled: fail-open (table missing) vs fail-closed (query error), and callers must never show a restriction message for a failed check"*, with `interactionPermissions` cited among the consumers that honour it | This row's whole subject is the LABELLING, and the synthetic code mislabelled a query failure as a missing table — the precise inversion the row asserts is handled. 2(a) corrected the classifier's reading of real errors; #584 stopped the function inventing a fake one. `C16` holds on both halves only with both fixes in. |

### 32.5 §31's three moves, re-derived — all three HOLD, and none of them depended on #584

Checked, because 32.1 raises the obvious question of whether §31's verdicts were granted on an
incomplete tree. They were not: TV-2b, TV-2d and TV-U8 are about the verification screen's disclosure
lists, its failure copy and the verification write against real PostgreSQL. **None touches
`resolveInteractionPermissions`**, so #584's absence from §31's tree affects none of the three. §31.1
item 2 is in that section's *fail-opens closed* list, on which it moved no row — which is also why
the gap in 32.2 cost no verdict.

### 32.6 Reasons corrected, verdicts unmoved

| id | was | now | the correction |
|---|---|---|---|
| TRV2-08 | N | **N** | The cell's count is stale and its load-bearing clause is not. It says *"`getRestrictionState` still has exactly five non-Trust callers (messaging, calls, hosting, crew live-share, and a Passport PROJECTION that is display, not a gate)"*. Counted at `f71cfb85f` there are **eight**, enumerated below the table. **`N` stands on the clause that decides the row** — the requirement names Compass, Discovery, social and booking paths, and the Compass tree and the discovery routes still hold no caller, which this pass re-executed. The three extra callers are messaging-adjacent and plan-access paths, not the four. `D-RESTRICTION-REACH` is still the blocker. |

**The eight, counted outside `services/trust/` and the service's own file**: the Passport projection
(display, not a gate), the call gateway, the open-thread seam, the hosting gate, the trip
accept-invite gate and the crew live-share gate that §31.1 item 2(b) wired
(`artifacts/api-server/src/lib/tripTrustGate.ts:265#const inviteTrust = await getRestrictionState(client, viewerId);`
and
`artifacts/api-server/src/routes/tripCrewLocation.ts:485#const locTrust = await getRestrictionState(sc, user.id);`),
and the Telegraph conversation-capability policy
(`artifacts/api-server/src/domain/telegraph/policies/conversationCapabilityPolicy.ts:208#const restriction = await getRestrictionState(sc, viewerId);`).
Two of the three additions are §31's own work, which is the ordinary way a count in a cell goes stale:
the section that added the callers did not re-read the row that counts them.

### 32.7 Headline, restated from the rows

Unchanged, and recounted rather than carried forward from §31:
**108 requirements · 89 BUILT-AND-CORRECT · 12 BUILT-BUT-WRONG · 5 NOT-BUILT · 2 CANNOT-VERIFY.**
89 + 12 + 5 + 2 = 108. CONSTRUCTED 93.5 % (101 / 108) · CORRECT 82.4 % (89 / 108).

### 32.8 What would turn this red

- Any later section citing §31.1 item 2 as the complete account of the `resolveInteractionPermissions`
  fail-open: it is two of three, and 32.2 is the third.
- A normalisation layer anywhere in this repository stamping a synthesised error with a real database
  error code. The guard class 32.2 describes generalises past this function, and nothing enforces it.
- A `getRestrictionState` caller appearing under `src/compass/` or the discovery routes: TRV2-08's
  deciding clause falls and the row is a `W` candidate without any owner decision at all.
- 2870 applied: TV-1c is decidable, and §31 names the DB assertion that will fail there first.

## §33 (moderation lane) — 2026-10-03 · Bans and suspensions are one state, `user_account_states`, and every gate reads it. **NO ROW MOVES.**

> **Renumbered at the 2026-10-05 merge of `main` (`e3daeb739`) into PR #580's branch (lane F).** This section and the
> next were written as §32 and §33 on that branch. Main's §32 (the 2026-10-04 integration re-census of PR #584) reached
> `main` first, so they are §33 and §34, and every `§32` / `§33` inside them — and the one in this census's
> acknowledgement entry — was renumbered with them; no other word changed. Both sections and main's §32 move no row.

**The owner's decision (2026-10-03).** `user_account_states` is the canonical source for moderation
bans and suspensions. `profiles.account_status` cannot hold either value: `profiles_account_status_check`
admits `active | deactivated | pending_deletion | deleted`, verified read-only on the testing database and
on portava-ci. So `POST /admin/users/:id/ban` and `/suspend` failed 23514 on every call before their
`user_account_states` upsert ran, the PATCH moderation-action path folded the same failure into a 200,
and every auth gate compared `account_status` with values no row can carry. A ban could not be applied,
and if one had been, no gate would have read it. The CHECK is **not** widened, because a second ban state
is exactly what the decision rules out.

### §33.1 The contract (confirmed against the schema, not assumed)

The table comes from `0063_interaction_foundation.sql` (:155) plus `0130` (`updated_at`). The fields:

- **Key.** One row per `(user_id, state)`, so writers upsert on that key.
- **`user_id`.** A foreign key to `profiles`, `ON DELETE CASCADE`, named `user_account_states_user_id_fkey`
  on the baseline, the testing database and portava-ci.
- **`state`.** Text, with no CHECK.
- **In force.** A `banned` or `suspended` row is in force while `expires_at` is NULL or in the future.
- **Revocation.** An unban sets `expires_at` to the revocation instant and keeps the row, including
  `reason`, `set_by` and `created_at`. `moderation_actions` records who lifted it and why. This needs no
  new column, and the expiry-aware readers (`circleAccessGuard`, `CompassNotificationEngine`) honour an
  unban unchanged.
- **RLS.** A signed-in user may SELECT their own rows and has no write policy, so a banned user cannot
  lift their own ban through PostgREST. `service_role` writes.

No migration was needed. The testing database holds 0 rows.

### §33.2 One read path, every gate

`resolveAccountRestriction` (`lib/accountStateGate.ts`) makes one `profiles` read with
`user_account_states` embedded through that foreign key. It returns `ok` (the account status plus a
restriction of `none`, `banned` or `suspended` with its end) or `unavailable`.

The same answers apply on every path: `requireUser`, `optionalUser`, `requireUserFromToken` (Telegraph
SSE) and the six files of hand-rolled optional-auth sites PR #580 routed.

| Account state | Answer |
|---|---|
| In-force ban | 403 `forbidden`, `reason: account_banned` |
| In-force suspension | 403 `forbidden`, `reason: account_suspended`; the message names the end |
| GoTrue banned refusal | 403 `forbidden`, `reason: account_restricted`, never 401 |
| Unreadable state | 503 `degraded_unavailable`, retryable |

On an optional-auth route a restricted caller is now **refused, not served as anonymous**. This reverses
PR #580's mapping, by the owner's ruling. The deleted, deactivated and pending_deletion behaviour is
unchanged.

TV-4b's cited `requireUser` lines in `lib/http.ts` still hold the statements they quote,
now driven by the user_account_states read. The anchors in that row are therefore still true. What
changed is what feeds them.

### §33.3 Writers

`artifacts/api-server/src/lib/accountModeration.ts` is the only writer, used by `/ban`, `/suspend`, `/restore` and PATCH
moderation-action.

- **Ban.** Upserts the row with no end.
- **Suspend.** Upserts the row with an `expires_at`, which must be in the future. Otherwise the route
  answers 400 before any audit row is written.
- **Restore.** Revokes the in-force rows. It no longer DELETEs them, and no longer writes `account_status`,
  which used to reactivate a deactivated account.

The audit row comes first, as before. Every write's error is checked: a failed restriction write is 500
with "nothing is in force", and a failed unlock is 502. The trust charge now runs only after the restriction
lands.

Each restriction also does two more things:

- **Session lock.** It sets the GoTrue session lock (`ban_duration`), so refresh and sign-in stop and the
  direct PostgREST, Realtime and Storage paths close within one access-token lifetime. The testing database
  has 227 tables with a client write policy. The gate never reads this lock, and a lift clears it.
- **Telegraph streams.** It closes the user's open Telegraph streams.

### §33.4 Surfaces beyond the HTTP gates

| Surface | How it is enforced |
|---|---|
| `GET /telegraph/stream` | Gated at connect. The writer terminates open streams, and the 30-minute max age forces re-auth. |
| `GET /me/notifications/stream` | Re-reads the state every 60 s (`watchAccountRestriction`) and ends with `access.revoked`. |
| Compass ask SSE | Per request, gated by `requireUser`. |
| Websocket upgrades | None exist. |
| `delayedPostPublisher` (publishes on the author's behalf) | Holds a restricted or unreadable author's post until the restriction ends. |
| `profileVisibility` and `interactionPermissions` | Now honour `expires_at` and revocation. Both had ignored them, and `maybeSingle` turned a revoked ban beside a deactivated row into an error. |

### §33.5 Tests and mutations

- **`artifacts/api-server/src/test/moderationAccountState.test.ts`** (61 tests, registered) covers:
  - permanent ban, suspension, expiry and revocation;
  - a token issued before the ban;
  - the GoTrue refusal and unreadable state;
  - deleted, pending_deletion and deactivated controls;
  - the admin writers with an audit row and with write errors;
  - the notification stream, the publisher, profile visibility and interaction permissions.
- **Red before.** Each fixed file, reverted alone to its pre-change source, turns its tests red.
- **`artifacts/api-server/src/test/db/userAccountStatesContract.db.test.ts`** pins the real table's CHECK refusal, key, foreign
  key name, revocation SQL and RLS.
- **Mutations.** 58 mutants, each applied alone and restored byte-identically: 57 killed, 1 equivalent (profileVisibility's non-array guard, whose `.some` on null throws into the catch that already answers `unavailable`).

### §33.6 Rows

- **TV-4a stays W.** Its act criterion concerns `moderation_reports`, untouched here. The user-level
  suspend and ban actions now land.
- **TV-4b stays W.** Middleware on auth is now real rather than nominal. Banned users are locked out of
  refresh by the session lock but are not shown a signed-out state. Suspended users get no read-only state
  and no appeal contact. Owner decision **D-SUSPENSION-UX** stands.

Cited in this section, graded by no row of this census:

- NOT-GRADED: artifacts/api-server/src/lib/accountStateGate.ts — §33.2's single read path and refusals; the gate TV-4b grades is requireUser, whose cited lines stay where they were.
- WATCHED since §35 (lane B, 2026-10-06), no longer NOT-GRADED: `lib/accountModeration.ts` — §33.3's writer for the admin routes TV-4a names; TV-4b's verdict now rests on its GoTrue session lock.
- NOT-GRADED: artifacts/api-server/src/test/moderationAccountState.test.ts — §33.5's controlled evidence; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/db/userAccountStatesContract.db.test.ts — §33.5's database evidence for the table contract; no Trust verdict moves on it.

## §34 (trust lane, PR #580 taken over) — 2026-10-04 · The independent verifier's findings on §33, fixed test-first; the red database job; a missing moderation table is unread. **NO ROW MOVES.**

§33 was verified independently at `9dd3aafc2` and **failed**. Its scenario checks passed; nine things it found did
not. This section records what each was, what closes it, and what a reader of §33 must now read differently.
Nothing here re-grades a row: the lead re-grades after another independent verification.

### §34.1 Fail-open — four findings

- **Four hand-rolled bearer sites still served a banned token.** `routes/discovery.ts` (GET /discovery,
  /discovery/feed, /discovery/community) and `routes/hiddenGems.ts` (`resolveCallerId`) called
  `sc.auth.getUser` themselves; §33.2's "six files of hand-rolled optional-auth sites" did not include them,
  and `handRolledAuthAccountState.test.ts` pinned them as "known open". They now go through `getGatedUser` /
  `optionalUserFromToken`, their catches hand the gate's refusal to `rethrowAccountGateRefusal`, and
  /discovery/community resolves a presented token before it serves (the lookup was lazy, so a banned caller
  whose request never needed a viewer id was served). The pin has **no exemption** any more.
- **A catch that swallowed the refusal.** The same search found `routes/og.ts`'s image route answering a
  banned viewer with the generic card. A source scan now fails on any call that can throw the gate's refusal
  inside a `try` whose `catch` does not rethrow it. (`uncheckedSupabaseReads.test.ts` asserted that
  `routes/discovery.ts` calls `auth.getUser` itself and asked to be revisited if that stopped being true; it
  now asserts the opposite, and points its non-coverage note at the gate.)
- **Suspending an already-banned user shortened the session lock.** `applyAccountRestriction` set GoTrue's
  `ban_duration` from the row it had just written. The lock is now computed from every in-force row of that
  user (`lockForRowsInForce`): permanent if any has no end, otherwise the latest end. If those rows cannot be
  read back the lock is left alone and reported `failed`.
- **`routes/follows.ts` served a banned user's passport.** GET /users/:userId and /users/by-handle/:handle
  guarded on `profiles.account_status`, which cannot hold `banned` or `suspended`. Both now read the target
  through `resolveAccountRestriction`: in force → the unavailable sentinel those routes already send;
  unreadable → 503.
- **A profile row with no restriction embed read as "no ban".** For every client `getServiceClient` builds
  (`lib/supabase.ts` records them) a row without the `user_account_states` key is now `unavailable`: PostgREST
  always returns the key of an embed a select names. Only an injected test double that models the status
  column alone still reads as no rows, and a source scan pins that no other file builds a client.

### §34.2 Wrong answer, integrity and test gaps

- **`routes/passport.ts` answered a confirmed ban, and an unreadable state, as 500 `db_error`** on four
  routes whose catch-all caught the gate's refusal. They now answer the gate's 403 / 503.
- **`/suspend` accepted `"2099"`** (a date to `Date.parse`, not a timestamp to PostgreSQL) and failed after
  the audit row. `parseRestrictionEnd` now requires a full ISO-8601 instant with an offset, in the future,
  and stores it normalised; the writer applies the same rule to every caller.
- **A failed restriction write left an audit row that looked landed.** The routes audit first, so the row
  stays; a second row, `<action>_not_applied`, now names it and carries the write's error. If even that cannot
  be written, the refusal says so.
- **Test gaps closed:** a suspended author in the post publisher (held; published once the suspension is
  lifted) and the GoTrue `user_banned` code check (the code alone decides; other codes at HTTP 403 are 401).

### §34.3 What §33 said that is no longer the whole truth

- **§33.2's table** gains one field: every 403 for a restricted account also carries
  `restriction: { kind, until }` (absent for the auth service's own refusal, which names neither). That is the
  server contract TV-4b's client would need to tell a restricted account from a connection fault; it decides
  nothing about D-SUSPENSION-UX.
- **§33.4's last row.** `profileVisibility` and `interactionPermissions` no longer exempt a **missing**
  `user_account_states`: both now treat it as unread (profile withheld; the resolution refuses). §31's
  absent-table rule was written for Phase-2 tables that may not exist yet. This table stopped being one when it
  became the one moderation state, so "missing" means every ban is unread, not that nobody is banned. Three
  tests that pinned the old answer were changed to pin the stricter one, and say so in place.
- **§33.5's count.** `moderationAccountState.test.ts` is 87 tests and `handRolledAuthAccountState.test.ts` 136, the
  second now driving every optional-viewer route over HTTP rather than two representatives.

### §34.4 The red database job

`api-server · kernel SQL executed on a throwaway database` failed on `9dd3aafc2` because the three database
doubles (`trailPostgrestBridge`, `discoveryVerifyBridge`, `creatorLedgerPsqlClient`) threw on any embedded
select, so the gate's read of `profiles` failed and the gate answered 503. They now translate one level of
FK-hinted embedding against the real foreign key, and answer PGRST200 when the hinted constraint does not link
the two tables. A new database suite pins the gate's read through all three. No assertion in any suite changed.

### §34.5 Rows

- **TV-4a stays W.** No route acts on a `moderation_reports` row; that criterion is untouched.
- **TV-4b stays W.** The middleware is stricter and its refusal is machine-readable. A suspended user still
  gets no read-only state and no appeal contact, and the client still has no branch for either state:
  D-SUSPENSION-UX stands. One fact for that decision: while the session lock is in place the auth service
  refuses the restricted user's token, so the API cannot identify them and no authenticated appeal route can
  be reached by the people it exists for.

Cited in this section, graded by no row of this census:

- NOT-GRADED: artifacts/api-server/src/routes/og.ts — §34.1's one further site where a catch swallowed the gate's refusal; no Trust row grades the share-image route.
- NOT-GRADED: artifacts/api-server/src/test/handRolledAuthAccountState.test.ts — §34.1 and §34.2's controlled evidence for the route-level refusals and the three source scans; no Trust verdict moves on it.

## §35 — 2026-10-06 (lane L, evidence for lane B to carry): TV-4a — three of five criteria built; the row's cell is stale in three places. NO VERDICT MOVES HERE

*Measured on branch `claude/mission-l-lead-residual-20261005` after merging `origin/main`
(`824633ce45`). Numbered §33 on that branch; renumbered §35 when main's §33/§34 (moderation and trust lanes) arrived. This section records evidence only; lane B owns the row and its move.*

### 35.1 What the TV-4a cell says that is no longer true

The cell (§17.5 and its restatement) says the route has **no category filter**, that a reported post,
comment, message, event, review or listing **arrives as a bare UUID**, and that **no route acts on a
`moderation_reports` row**. On this branch:

- **Filter** — `category` is a filter, and an unknown category or status is refused by name rather than
  answered with an empty page (`artifacts/api-server/src/routes/admin.ts:2161#if (category !== "all") query = query.eq("category", category);`).
- **Subject snapshot** — every row carries a `subject_snapshot` for nine subject types, read in one
  error-checked query per type: `ok`, `not_found`, `unavailable` (a failed read — never shown as missing
  content) or `unsupported` (`artifacts/api-server/src/lib/moderationReportSnapshots.ts:141#export async function loadModerationSubjectSnapshots(`,
  `artifacts/api-server/src/routes/admin.ts:2174#subject_snapshot: snap,`).
- **Act** — `POST /admin/moderation/reports/:id/review` moves a report open → reviewing → actioned |
  dismissed (`artifacts/api-server/src/routes/admin.ts:3699#router.post("/admin/moderation/reports/:id/review", async (req, res) => {`).
  For a closing decision the accountable user is resolved before any write (a lookup that cannot run
  is a 503, `artifacts/api-server/src/routes/admin.ts:3743#if (resolution.outcome === "lookup_failed") {`),
  the report is claimed by an update that must affect exactly one row
  (`artifacts/api-server/src/routes/admin.ts:3766#if (rows.length !== 1) {`), and only then is the
  `moderation_actions` row written — a failed audit reverses the claim. The moderator's id and note go
  only into `moderation_actions` (service-role only), never onto the report row the reporter can read.
- **Correction to the cell:** its *"with a client at `travel-buddy-standalone/app/admin/content-reports.tsx`"*
  is false. That screen calls the LEGACY `GET /api/admin/reports` (the `reports` table), through
  `travel-buddy-standalone/src/services/reportsAdmin.ts:68#export async function fetchAdminReports(opts: {`.
  **No admin screen reads `/admin/moderation/reports` or calls the new review route yet.**

Proof: `adminModerationReportReview.test.ts`, 17 / 17, over a fake whose writes persist
(`artifacts/api-server/src/test/adminModerationReportReview.test.ts:276#it("a CONCURRENT close (the claim matches no row) is a 409 and writes NO audit row"`,
`artifacts/api-server/src/test/adminModerationReportReview.test.ts:250#it("actioned: the audit row names the accountable author, the moderator and the note; the report row carries neither"`).
Mutations, each red then restored: category filter dropped; failed snapshot read as empty; deleted
message text shown; one-row claim check dropped; owner-lookup failure ignored; no compensation;
moderator id/note on the report row; unowned subject closed unattributed.

### 35.2 What still keeps TV-4a at W

1. **Act (warn / remove / suspend with expiry / ban)** linked to the report, and **every action writing
   `moderation_actions` with its report**: `moderation_actions` has no `report_id` or `expires_at` column
   (D-MODACTION-SHAPE). The owner decided the substance — OD-TRUST-4 requires the duration be shown,
   OD-TRUST-5 limits a restriction to the duration needed — so what remains is an engineering shape and
   a migration in lane B's area, after PR #580.
2. **A client**: no admin screen consumes the new endpoints.
3. **A product choice recorded for the owner**: the snapshot is a LIVE read, so a reported person who
   deletes the post, comment or message before review removes its text from the moderator's view (the
   report keeps the reporter's own words). Capturing the text at report time would preserve it, at the
   cost of retaining content its author deleted. Lane L recommends capture at report time, restricted
   to moderators and deleted with the report.

### 35.3 Cited, not graded (check:census-scope-coverage)

- NOT-GRADED: artifacts/api-server/src/test/adminModerationReportReview.test.ts — §35's evidence for TV-4a, recorded by lane L for lane B; no verdict moves here, and whoever moves TV-4a on it must add it to this census's watched scope in the same change.
- NOT-GRADED: artifacts/api-server/src/lib/moderationReportSnapshots.ts — §35.1's snapshot reader, recorded as evidence only; the same rule applies when TV-4a moves on it.
- Watched: travel-buddy-standalone/src/services/reportsAdmin.ts — already in this census's freshness scope (CENSUS_SCOPE), so the NOT-GRADED declaration here was redundant and is withdrawn (check:census-scope-coverage, 2026-10-16); no grade changes.

### 35.4 Later the same day (lane L, wave 5): a client for the queue, and the reporter's read closed in the database

- **A client.** §35.1's correction ("no admin screen reads `/admin/moderation/reports`") is no longer
  true. `travel-buddy-standalone/src/services/reportsAdmin.ts:173#export async function fetchModerationReports(opts: {`
  and `travel-buddy-standalone/src/services/reportsAdmin.ts:197#export function reviewModerationReport(`
  call the two routes, and the new "User Reports" screen
  (`travel-buddy-standalone/app/admin/moderation-reports.tsx:178#export default function ModerationReportsScreen() {`,
  linked from Content Reports) lists the queue with each subject snapshot and acts through the review
  route: a refusal changes nothing and says why
  (`travel-buddy-standalone/app/admin/__tests__/ModerationReports.component.test.tsx:196#it('a refusal (409, closed by someone else first) leaves the row unchanged and says why'`),
  8 / 8, four mutations red. *(Corrected the same day after independent verification: as first
  written the screen read preview keys the server never sends — `text`/`body` instead of the
  server's `excerpt` (post, comment, message, review) and `displayName` (buddy listing) — and its
  fixture was invented to match, so a moderator saw "no text to preview" on exactly the reports
  that carry text. The preview now reads each subject type's server keys, and its fixture is
  GENERATED from `loadModerationSubjectSnapshots` and pinned on the server side by
  `adminModerationReportReview.test.ts`, so the two cannot drift silently again. With that fix §35.2's
  item 2 — a client that reads the queue and acts on it — is met on this branch; before it, it was not.)*
- **The reporter's read of `resolver_id` / `resolver_note`, closed at the database** (verifier finding
  6). Migration 3700 replaces the client roles' table-level SELECT with SELECT on the twelve other
  columns (`artifacts/api-server/src/migrations/3700_moderation_reports_resolver_columns_withheld.sql:116#REVOKE SELECT ON TABLE public.moderation_reports FROM anon, authenticated;`);
  service_role (the admin API) still reads both. Proof is live-DB only
  (`artifacts/api-server/src/test/db/moderationReportsResolverColumns.db.test.ts:126#it("MR-1`), not run
  here. 3700 is applied NOWHERE; until it is, the review route writing neither column is what keeps
  them from the reporter.
- **TV-4a stays W**: §35.2's item 1 (D-MODACTION-SHAPE: `report_id` / `expires_at` on
  `moderation_actions`) is unchanged, and item 3 (capture-at-report-time) is still the owner's
  (Q-L23 / D-38a).

- Watched: travel-buddy-standalone/app/admin/moderation-reports.tsx — already in this census's freshness scope (CENSUS_SCOPE), so the NOT-GRADED declaration here was redundant and is withdrawn (check:census-scope-coverage, 2026-10-16); no grade changes.
- NOT-GRADED: travel-buddy-standalone/app/admin/__tests__/ModerationReports.component.test.tsx — §35.4's proof for that client.
- NOT-GRADED: artifacts/api-server/src/migrations/3700_moderation_reports_resolver_columns_withheld.sql — §35.4's column-grant migration; unapplied.
- NOT-GRADED: artifacts/api-server/src/test/db/moderationReportsResolverColumns.db.test.ts — §35.4's live-DB proof for 3700; not run locally.

## §36 (lane B, payments / identity / Trust) — 2026-10-05 · The booking paths now enforce Trust restrictions and identity on BOTH people; six owner decisions land on Trust rows. **ONE ROW MOVES: TRV2-08, N → W.**

*Numbered §35–§37 on lane B's branch; renumbered §36–§38 on 2026-10-07 when main's §35 (lane L's TV-4a evidence) merged first. Lane L's §35 above is untouched. Where text written before 2026-10-07 by lane B names its own §35, §36 or §37, it means §36, §37 or §38. That covers lane reports, commit messages and the lane-B reasons in CENSUS_STALENESS_ACKNOWLEDGED.json.*

Lane B, branch `claude/mission-b-payments-identity-trust-20261005`, cut from `main` at `2e46835263` and
merged with `main` at `800516a2ff`. `head_commit` is **not** re-declared: this section records one build and
grades one row; it does not re-measure 108 requirements. Evidence is node:test suites over fakes that
answer a failed read `{ data: null, error }` as supabase-js does. **No database was read or written**,
production included; no flag was touched; migrations 3930 and 3931 are written and applied nowhere. The
owner's 2026-10-04 answers are cited by their ids in `docs/ops/owner-decisions-20261004.md`.

### 36.1 What was built

1. **Two-sided booking eligibility on all five creation paths** (OD-PAY-10, OD-INPUT-4, OD-TRUST-5).
   `artifacts/api-server/src/lib/rentBuddyIdentityEligibility.ts:151#if (!travelerRestrictions.canJoinPrivatePlans) {`
   refuses a traveller under a `private_plan_access` restriction, telling them where to see it and
   appeal; `artifacts/api-server/src/lib/rentBuddyIdentityEligibility.ts:163#if (buddy.state !== "verified" || !buddy.adult || !buddyRestrictions.canHost || buddyPayments.state !== "ready") return BUDDY_UNAVAILABLE;`
   makes a buddy under a `hosting` restriction (or unverified, not a verified adult, or without payment-provider verification, OD-PAY-10) unbookable, with
   one opaque answer so the traveller learns nothing about why. An unreadable restriction state
   (`fail_closed`) is a 503 "try again", never a restriction message
   (`artifacts/api-server/src/lib/rentBuddyIdentityEligibility.ts:128#if (travelerRestrictions.degradedReason === "fail_closed"`).
   It is called from the shared gate stack
   (`artifacts/api-server/src/routes/rentABuddy.ts:1847#if (!await refuseKnownMinorTraveler(serviceClient, res, userId)) return false; if (!await requireVerifiedBookingParties`).
   The request route uses that same stack
   (`artifacts/api-server/src/routes/rentABuddySpec.ts:498#if (!await enforceBookingCreationGates({`).
   **Which restriction type covers booking is this lane's reading** of OD-TRUST-5's "limit each
   restriction to the actions … needed" (a booked meetup is hosted by the buddy and is a private plan
   for the traveller); it is recorded as a reading, not as an owner ruling.
2. **The defined current verification** (OD-TRUST-3, OD-PAY-10's "real identity verification … no
   sandbox verification key"):
   `artifacts/api-server/src/services/identityVerification/currentVerification.ts:154#if (mode === "test") return { state: "not_verified", reason: "sandbox_verification" };`
   — a sandbox-key approval never counts; the mode is recorded per attempt by migration 3930. The
   verification status route now returns it as the badge state with its criteria and a
   not-an-endorsement statement (`artifacts/api-server/src/routes/verification.ts:461#badge: {`).
   The retired KYC override flag is no longer read
   (`artifacts/api-server/src/lib/rentBuddyKycGate.ts:52#if (status.operational && verificationIsBookingGrade()) return`; since N-1 the module no longer even names the flag, and 3932 deletes its row).
3. **Appeal restoration** (OD-TRIP-1): the ruling is encoded as the approved roles and source
   (`artifacts/api-server/src/services/appeals/adminRestoreParticipant.ts:109#export const APPROVED_RESTORATION_ROLES`)
   and a pure plan (`artifacts/api-server/src/services/appeals/adminRestoreParticipant.ts:166#export function planAppealRestoration`);
   the write refused then on the missing Trip Kernel command (corrected 2026-12-30: `resolveAppeal.ts` restores through that command now, and only a contract test still calls this function)
   (`artifacts/api-server/src/services/appeals/adminRestoreParticipant.ts:326#"ADMIN_RESTORE_COMMAND_ABSENT",`),
   and the queue no longer says it is blocked on a decision
   (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:146#blockedOn: null`).

Proof: `artifacts/api-server/src/test/rentABuddyGateConsolidation.test.ts:697#a buddy under a Trust 'hosting' restriction cannot be booked`
(four paths), `artifacts/api-server/src/test/rentABuddyGateConsolidation.test.ts:677#an UNVERIFIED traveller is refused`,
`artifacts/api-server/src/test/rentBuddyIdentityEligibility.test.ts:59#traveller under a private_plan_access restriction`,
`artifacts/api-server/src/test/currentIdentityVerification.test.ts:1#/**`,
`artifacts/api-server/src/test/appealRestorationPlan.test.ts:1#/**`. Mutations, each RED then restored:
removing the shared-stack call (12 red), removing the spec-path call (2 red), counting a sandbox
approval (2 red), treating an unknown age as adult (1 red), honouring the override again (2 red),
approving `owner` or a policy-default source (4 red each), restoring full membership on an ended trip
(1 red).

### 36.2 Rows

| id | was | now | the evidence |
|---|---|---|---|
| TRV2-08 | N | **W** | The **booking** leg is built: a restricted traveller cannot book and a restricted buddy cannot be booked, on all five creation paths (36.1 item 1, proven in `rentABuddyGateConsolidation.test.ts` and `rentBuddyIdentityEligibility.test.ts`). The owner answered D-RESTRICTION-REACH (OD-TRUST-5: "Enforce restrictions on the server across all relevant APIs and surfaces"), so the row no longer waits on THAT decision; it waits on the mappings. **Which restriction stops which booking is THIS LANE'S READING of OD-TRUST-5's "limit each restriction to the actions … needed", not an owner ruling:** a buddy under `hosting` cannot be booked (a booked meetup is hosted by the buddy); a traveller under `private_plan_access` cannot book (a booking is a private in-person plan); `messaging` and `location_plan_join` stop no booking. Other lanes' legs, on THEIR branches and not on this one: lane L (branch claude/mission-l-lead-residual-20261005 at 5ff1dbd6d5, CompassRestrictionGate.ts) narrowed the Compass leg to `hosting` for the host of a group trip only, at create_proposal and both confirms, and removed the boost door — its own reading, put to the owner as Q-L21 (mapping) and Q-L24 (boost); lane T2 maps `messaging` to a send that starts contact only, also a reading. Four Trips doors still read no restriction (POST /trips/:id/commands CREATE_PROPOSAL, POST /trips/:id/replan, the trip plan-item routes, POST /places/:id/add-to-trip-plan; census-compass §38.3) — lane C's branch at 85bb3c5339 has no restriction read at them. Discovery's consuming actions: none. Stays **W** until the owner confirms the three readings (this lane's, Q-L21, T2's) and every door is covered, with tests. Turns back to N if the booking call is removed. |
| TV-0e | N | **N** | D-BADGE is answered (OD-TRUST-3: "for a defined, current verification state only. Make criteria visible; don't sell the badge or present it as an endorsement"). The SERVER half now exists (36.1 item 2). The row's criterion is the client `VerifiedBadge` component, which still does not exist, and every badge is correctly absent until 2870 is applied (TV-1c). Blocker: the client lane, then OD-TRUST-1's apply. |
| TV-2c | N | **N** | Same decision, same server half. Rendering inside `UserIdentityLink` on the six surfaces is in files other lanes own; and TV-1c. |
| TV-4b | W | **W** | D-SUSPENSION-UX is answered (OD-TRUST-4: show what is restricted, why, for how long, and how to appeal; OD-TRUST-5: "preserve access to appeals and permitted data exports"). **Built 2026-10-06, after #580 merged:** an explicit allow-list (`artifacts/api-server/src/lib/restrictedAccountAccess.ts:57#export const RESTRICTED_ACCOUNT_ROUTES`) admits a banned or suspended account to its appeal, its appeals' state, its data export, its own deletion request and a safety report, matched on exact method and path, inside `requireUser` (`artifacts/api-server/src/lib/http.ts:369#if (accountStatus !== "none" && restrictedAccountMayUse(req))`); every other route keeps the 403, which now also carries `restricted` (scope, summary, what is still available), `why` (`shared: false` — the moderator's free-text reason may name a reporter) and `appeal` (path, status path). Proven in `restrictedAccountAccess.test.ts` (RA1-RA6; mutations T1-T5). **Still W, for three stated reasons:** (1) every restriction also sets GoTrue `banned_until` (`artifacts/api-server/src/lib/accountModeration.ts:39#GoTrue rejects the`), and GoTrue then refuses the access token at `auth.getUser`, before the allow-list is reached — once that lock lands NONE of these routes is reachable; that is an owner/design decision, not a code fix; (2) no appeal target names a ban or suspension (`artifacts/api-server/src/routes/appeals.ts:40#const CreateAppealSchema`; enum `appeal_target_type`), and the response says so (`restrictionIsAppealableTarget: false`); (3) the client screen. The criterion's "read-only state" is not what was built: the allow-list is narrower, as OD-TRUST-5 limits it to appeals and exports. |
| TV-1c | W | **W** | D-2870-APPLY is answered (OD-TRUST-1: "Yes, after migration-state and recovery checks"). Still applied nowhere, so still W, now BLOCKED_ENV. Consequence, stated because 36.1 item 2 makes it load-bearing: the booking gate now requires an identity `verification_level`, which 2870 is what makes writable, so until it is applied **no one can book** — fail-closed, by design. |
| TV-6a | N | **N** | D-PROVIDER is answered: Sumsub, behind the interface, with per-country checks (OD-TRUST-2, OD-PAY-10). The adapter is owner-HELD PR #612. Still owed by the owner: the Sumsub account, keys, the webhook secret and per-launch-market coverage confirmation. A sandbox key may certify the adapter but its approvals do not count for bookings (36.1 item 2). |
| TRV2-10 | CV | **CV** | D-REVERSAL is **partly** answered: an upheld appeal restores what that decision removed (OD-TRIP-1, encoded in 36.1 item 3). Still undecided: whether an admin REVOCATION reverses the `identity_verified` award, and how long derived Trust evidence survives a subject's erasure (the Map/Sensing 12-month audit rule is scoped to that section and is not read across here). Correctness of the row is still not determinable. |

### 36.3 Headline, restated from the rows

| BUILT-AND-CORRECT | **89** |
|---|---|
| BUILT-BUT-WRONG | **13** |
| NOT-BUILT | **4** |
| CANNOT-VERIFY | **2** |

89 + 13 + 4 + 2 = 108. CONSTRUCTED 94.4 % (102 / 108) · CORRECT 82.4 % (89 / 108). This supersedes the
§31 table (restated unchanged by §32.7) and nothing else; the denominator is unchanged at 108.

### 36.4 What would turn this red

- `requireVerifiedBookingParties` removed from the shared gate stack, or that stack from any of the five creation paths: TRV2-08 returns to N. (Until 2026-12-29 the short request path had a call of its own.)
- A Compass or Discovery action refusing a restricted user, with a test: TRV2-08 is a C candidate.
- `provider_mode` defaulted, backfilled or written as `live` for an attempt made with a test key: every
  sandbox approval becomes a booking-grade identity, which is the bypass OD-PAY-10 forbids.

## §37 (lane B, wave 3) — 2026-10-06 · Lead ruling D-24 lands in the restriction sentences; no identity bypass on any booking door; the mock identity provider is test-runner only. **NO ROW MOVES.**

Lane B, same branch, merged with `main` at `ca49bbd286`. `head_commit` is **not** re-declared: this section
records four builds against rows §36 already graded, and re-proves two on the merged tree. No database was
read or written; migration 3932 is written and applied nowhere. Lead rulings are cited as "lead ruling D-nn
(2026-10-06)" (`docs/ops/lead-rulings-20261006.md` once the lead records it).

### 37.1 What was built or re-proven

1. **D-24 / D-24b / D-24c: the sentence is the contract.** The person-facing sentence per restriction type
   (`artifacts/api-server/src/services/trust/TrustPrivacyGuard.ts:82#hosting:             "You cannot host group trips, change a group trip's shared plan, or start or link public Trails.`)
   now names every capability the restriction stops. `hosting` and `messaging` carry the ruling's sentences
   verbatim. `hosting` and `private_plan_access` each add one clause for the booking rows of the mapping
   the ruling CONFIRMS: "being booked as a buddy (B)" and "booking a buddy as a traveller (B)". The
   ruling's own sentences omit them, and its rule ("Anything not named in that sentence must not be
   refused") would otherwise forbid refusals the same ruling confirms. **The lead should confirm this
   reconciliation.** `restrictionSentence` (`artifacts/api-server/src/services/trust/TrustPrivacyGuard.ts:209#export function restrictionSentence(type: RestrictionType): string {`)
   is the one source. The booking refusal for a restricted traveller now shows that sentence
   (`artifacts/api-server/src/lib/rentBuddyIdentityEligibility.ts:158#restrictionSentence("private_plan_access") + " " +`).
   Its previous text pointed at "Safety history", which lists Safe Return sessions, not restrictions.
   The sentences now reach the person on a screen of their own (item 5). The Passport projection, the other
   consumer of `getSafeTrustSummary`, still does not forward `restrictions` (lead's file).
2. **D-24d re-proven on the merged tree.** Block, mute, restrict and report succeed when the restriction
   state cannot be read (`artifacts/api-server/src/test/protectiveActionsUnreadableRestriction.test.ts:121#PA4 — the four safety routes succeed under an unreadable restriction state`).
   Mutations: dropping `{ protective: true }` from any one of the four routes turns PA4 red; an engine
   that ignores `protective` turns 5 of 7 red.
3. **TV-4b re-proven on the merged tree.** The allow-list
   (`artifacts/api-server/src/lib/restrictedAccountAccess.ts:57#export const RESTRICTED_ACCOUNT_ROUTES`)
   passes 31/31. Mutations, all killed:
   - `requireUser` ignoring the list: 13 red.
   - the appeal entry removed: 1 red.
   - the 403 without its guidance: 10 red.
4. **N-1: no identity-verification bypass on any booking door.** The KYC gate module no longer names the
   retired override flag. `routes/admin.ts` HIDDEN_INERT_FLAGS hides it and refuses PATCH. Migration 3932
   deletes its row. All five creation doors refuse with 503 `verification_unavailable` while verification
   is not operational, with the old row seeded TRUE. This holds on a production host, a dev host, a hosted
   deployment and a sandbox identity key
   (`artifacts/api-server/src/test/rentABuddyGateConsolidation.test.ts:871#N-1: every booking door refuses while identity verification is not operational`;
   the spec door is in `rentABuddySpecBookingBypass.test.ts`). The mock identity provider now runs under
   the test runner only, never on a dev host (N-2, lane B's `lib/paymentsMode.ts`, NOT-GRADED below).
5. **A restricted person sees what is restricted, until when, and appeals THAT restriction** (OD-TRUST-4,
   OD-TRUST-5, D-24; migration 3933 adds `appeal_target_type` 'trust_restriction', written and applied
   nowhere). `GET /api/appeals/me/restrictions`
   (`artifacts/api-server/src/routes/appeals.ts:530#router.get("/appeals/me/restrictions"`) lists the
   caller's ACTIVE restrictions. Each carries its D-24 sentence, its end date (or "until it is reviewed")
   and the appeal path. The moderator's free text is never sent. An unreadable table answers 503, never an
   empty list. `POST /api/appeals` accepts the new target only for the caller's own active restriction.
   Approval lifts exactly that restriction
   (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:521#case "trust_restriction": {`), the
   owner's restoration ruling. The mobile Appeals screen (reached from Settings) lists them, with an
   "Appeal this restriction" action.
   Proof: `artifacts/api-server/src/test/appealTrustRestriction.test.ts:170#describe("GET /appeals/me/restrictions`
   (13 cases, including the PATCH whole path) and the mobile `appeals.restrictions.component.test.tsx`
   (R1-R4). Mutations, all killed:
   - expiry not filtered;
   - ownership not checked;
   - a lift that ignores the appellant;
   - a failed read shown as empty;
   - 22P02 surfacing as db_error;
   - on mobile: a failed load shown as empty, the button keeping the default target, and the client
     rewriting the sentence.

Mutations for items 1 and 4 are in the lane report: old messaging sentence; hosting without the Buddy
clause; the booking refusal's old copy; the gate honouring a TRUE override row (23 red); package-book
without the KYC gate; admin.ts forgetting the flag.

- NOT-GRADED: artifacts/api-server/src/lib/paymentsMode.ts — the deployment-mode rule N-2 narrows; it decides whether the mock identity provider may run, and no census-trust verdict rests on it beyond TV-P4, which stays C.
- NOT-GRADED: artifacts/api-server/src/test/protectiveActionsUnreadableRestriction.test.ts — the evidence of lead ruling D-24d (a block, mute, restrict or report is never stopped by an unreadable restriction state); D-24d is a ruling, not a row of this census.
- NOT-GRADED: artifacts/api-server/src/test/rentABuddySpecBookingBypass.test.ts — the fifth booking door's N-1 evidence (no identity bypass); it backs no row of this census, whose booking verdict (TRV2-08) rests on the suites §36 cites.

### 37.2 Rows

| id | was | now | the evidence |
|---|---|---|---|
| TRV2-08 | W | **W** | The OWNER half is closed: lead ruling D-24 (2026-10-06) confirms the mapping that §36 recorded as lane B's reading, and the sentences now name what each restriction stops (37.1 item 1). The row stays W for the doors other lanes own: Trips (lane C; `routes/trips.ts` still refuses ALL trip creation under `hosting`, which D-24a rules out for a solo trip) and Compass (lane L / the lead). The person-facing summary now exists (37.1 item 5). |
| TV-4b | W | **W** | Re-proven on the merged tree (37.1 item 3). §36's three reasons stand: the GoTrue session lock, no appeal target for a ban or suspension, and the client screen. |

### 37.3 Headline

Unchanged from §36.3: BUILT-AND-CORRECT **89** · BUILT-BUT-WRONG **13** · NOT-BUILT **4** · CANNOT-VERIFY **2**
(108). No row moved.

## §38 (lane B, wave 3, verifier fixes) — 2026-10-06 · The verifier's findings on `a183b1439a`, fixed and pinned; three overstatements corrected. **NO ROW MOVES.**

The verifier (Fable 5.1) returned ACCEPT WITH REQUIRED FIXES on `a183b1439a`. This section records what changed for
the rows this census grades, and corrects what §36 and §37 claimed. The payment findings (F1, F2, F10, F11) and the
flag writers (F9) are not rows of this census. They are recorded in the lane report and in the commits.

### 38.1 Corrections to earlier sections (last statement wins)

1. **§36.4, "`provider_mode` … written as `live` for an attempt made with a test key … would turn this red":
   it turned nothing red when §36 was written** (verifier F4: replacing the write with the literal `live` left every
   suite green). It is now true. The session route's INSERTED row is asserted: `test` for a test key, `live` for an
   allowed live key, `local_mock` for the mock under the runner
   (`artifacts/api-server/src/test/paymentsLiveGuard.test.ts:606#describe("F4. POST /api/verification/session records the key's mode on the row it inserts"`).
   The literal-`live` mutant is now killed (2 red).
2. **§37 item 4, "N-1 … refuse … on four non-operational configurations": true, but it did not prove the
   conjunction.** In all four configurations BOTH halves of the gate were false. A LIVE key with live allowed on an
   UNCERTIFIED adapter is booking-grade but not operational, and only `&&` refuses it. That case is now in the gate
   suite
   (`artifacts/api-server/src/test/rentBuddyKycGate.test.ts:217#describe("F3: operational AND booking-grade, never either alone"`)
   and in the N-1 lists for all five doors. `&&` → `||` turns 7 red.
3. **§37 item 5, "Approval lifts exactly that restriction": exact, but it was unattributed.** The lift now records
   the approving moderator
   (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:523#liftedBy: appeal.moderator_id`),
   and a lift with no moderator is refused (F6).
4. **§37 item 4's door enumeration.** The five route doors refuse before their INSERT. The PostgREST door onto
   `rent_buddy_bookings` (a client inserting directly) is closed by migration 3820's REVOKE, and only where 3820 is
   applied. Where it is not applied, the closed-door claim rests on 3820 being applied, not on these routes.
5. **§37 item 1's "The lead should confirm this reconciliation": confirmed.** PR #636 amends lead ruling D-24 with
   the Buddy clauses. The sentences now carry #636's text verbatim, including "change a group trip's shared plan" for
   hosting and "propose changes to a group trip" for messaging. `trust.test.ts` pins each whole sentence by equality.

- NOT-GRADED: artifacts/api-server/src/test/paymentsLiveGuard.test.ts — the evidence that corrects §36.4's claim about the provider_mode write; it backs no row verdict of this census.

### 38.2 Built for rows this census grades

- **TV-4b / the restriction screen (F8).** `GET /api/appeals/me/restrictions` is on the restricted-account
  allow-list
  (`artifacts/api-server/src/lib/restrictedAccountAccess.ts:60#Object.freeze({ method: "GET", path: "/api/appeals/me", why:`).
  A suspended or banned account the auth service still accepts reaches its own list, and RA1/RA2 cover the entry.
- **TRV2-08's booking leg (F7).** Accepting a booking re-runs `requireBookingKyc` and `requireVerifiedBookingParties`.
  A booking requested while both people were verified is not confirmed after either lapses. Since 2026-12-29 the same check also stands before a change of a booking that is already made is asked for, suggested or accepted, unless the change only makes it shorter or cheaper; the restriction sentences name booking, not changing a booking.
- **D-24d (F12b).** `protectiveOnly` is driven with every capability true, and exactly the six safety capabilities
  survive. Adding `canMessage` to the protective set is now killed.

### 38.3 Rows

| id | was | now | the evidence |
|---|---|---|---|
| TRV2-08 | W | **W** | Unchanged blockers: the Trips (lane C) and Compass (lane L / lead) doors. The booking leg now also re-checks at confirmation (38.2). |
| TV-4b | W | **W** | §36's reasons stand: the GoTrue session lock, no appeal target for a ban or suspension, and the client screen. The restriction list is now reachable to a restricted account (38.2). |

### 38.4 Headline

Unchanged: BUILT-AND-CORRECT **89** · BUILT-BUT-WRONG **13** · NOT-BUILT **4** · CANNOT-VERIFY **2** (108).

## §39 — 2026-10-08 (lane L): lead rulings Q-L23 / D-38a (capture at report time) and D-MODACTION-SHAPE (moderation_actions.report_id) are built, behind migration 3705 and a flag seeded FALSE. NO ROW MOVES

*Measured on branch `claude/mission-l-wave6-20261006`. `head_commit` is not re-declared. Lane L records this
for lane B, who owns the Trust rows; it answers §35.2 items 1 and 3.*

### 39.1 What is built

- **Capture at report time (Q-L23 / D-38a, §35.2 item 3).** When `moderation_report_capture_enabled` is
  on AND migration 3705 is present, `POST /api/moderation/report` reads the reported content BEFORE it
  files the report and stores it against the new report
  (`artifacts/api-server/src/routes/moderation.ts:219#const capture = await captureReportedContent(sc, subjectType, subjectId);`).
  The capture is the live snapshot reader's output at that moment, minus the accountable user's id; a
  failed content read is captured as `unavailable`; a capture that cannot be stored never un-files the
  report (`artifacts/api-server/src/lib/moderationReportSnapshots.ts:253#export async function captureReportedContent(`).
  It is stored in `moderation_report_captures`, keyed by the report and deleted with it by the
  database (`artifacts/api-server/src/migrations/3705_moderation_report_capture_and_action_link.sql:83#CREATE TABLE public.moderation_report_captures (`),
  with RLS on, no policy and every client privilege revoked, so neither the reporter nor the reported
  person can read it; it is in no response of the reporter's routes. The moderator's queue shows it as
  `captured_content` — captured / none / unavailable / not_deployed, so an outage or an unapplied
  migration is never read as "nothing was captured"
  (`artifacts/api-server/src/lib/moderationReportSnapshots.ts:307#export async function loadCapturedReportContent(`).
- **The report → action link (D-MODACTION-SHAPE, §35.2 item 1, half).** `moderation_actions.report_id`
  is a real foreign key, SET NULL when the report is deleted, back-filled from `metadata.report_id`
  (`artifacts/api-server/src/migrations/3705_moderation_report_capture_and_action_link.sql:104#ADD COLUMN report_id uuid REFERENCES public.moderation_reports(id) ON DELETE SET NULL;`).
  `logModerationAction` writes it once the database has 3705 — and still writes `metadata.report_id` —
  so the review route's `report_actioned` / `report_dismissed` rows carry the link
  (`artifacts/api-server/src/lib/moderationAudit.ts:39#const linkReport = reportId !== null && (await moderationActionReportLinkReady(sc));`).
  No `expires_at`, by the ruling: a suspension's expiry stays on `user_account_states.expires_at`.

Tests: `artifacts/api-server/src/test/moderationReportCapture.test.ts:135#it("the capture survives the author editing and then deleting the post (the reason it exists)"`
and `artifacts/api-server/src/test/moderationReportCapture.test.ts:289#it("3705 not applied: the old row shape`
(17 / 17, store-backed fake; 12 mutations, each red then restored). The SQL was rehearsed on PGlite
over the baseline's two moderation tables plus 3700; its live-DB proof is
`artifacts/api-server/src/test/db/moderationReportCapture.db.test.ts:2#moderationReportCapture — migration 3705`, not run
here.

### 39.2 Why TV-4a and TV-0a do not move

- **TV-4a** stays **W**: 3705 is applied nowhere; the capture flag is seeded FALSE and is kept off until
  the owner answers D-38b (how long captured evidence is kept) and D-39 (what happens to moderation
  records on a person's erasure) — the capture's fate is its report's, and `moderation_reports` is
  still in `UNCLASSIFIED_BACKLOG`; the warn / suspend / ban routes still take no report id, so only the
  review route's own action is linked; and the mobile moderator screen does not yet show
  `captured_content`.
- **TV-0a** stays **W** for its other reasons (the identity objects are not created by the applied
  migration set). Its D-MODACTION-SHAPE half is settled in the tree by 3705 — `report_id` a column,
  `expires_at` not — and becomes true of a database when 3705 is applied there.

### 39.3 Cited, not graded (check:census-scope-coverage)

- NOT-GRADED: artifacts/api-server/src/migrations/3705_moderation_report_capture_and_action_link.sql — §39's migration; unapplied.
- NOT-GRADED: artifacts/api-server/src/test/moderationReportCapture.test.ts — §39's proof; no Trust verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/test/db/moderationReportCapture.db.test.ts — §39's live-DB proof for 3705; not run locally.

### 39.4 Later the same day: the moderator screen shows the capture

§39.2's last TV-4a blocker ("the mobile moderator screen does not yet show `captured_content`") is no longer true:
the User Reports screen renders "When reported: …" beside the live snapshot, with the same per-subject-type keys,
says so when the capture could not be read, and shows nothing for `none` / `not_deployed`
(`travel-buddy-standalone/app/admin/moderation-reports.tsx:150#export function capturedLine(`;
`travel-buddy-standalone/app/admin/__tests__/ModerationReports.component.test.tsx:245#it('the copy taken WHEN IT WAS REPORTED is shown beside the live view`).
TV-4a still stays **W** for §39.2's other reasons (3705 unapplied; the flag OFF until D-38b/D-39; warn / suspend /
ban take no report id).

### 39.5 After the fourth wave-6 verifier (V-L6d), 2026-10-08

- **The capture's deletion bucket.** `moderation_report_captures` moved from RETAINED_WITH_REASON to
  AWAITING_OWNER_DECISION (D-38b / D-39): its erasure fate is its report's, which is open; what holds it
  open is the FALSE flag (no capture row is written while it is off).
- **A capture whose read failed at report time** is now shown as permanent ("could not be read at that
  moment, so no copy was kept"), not with "reload" advice.
- **A second writer of `moderation_reports` takes no capture:** `fileCandidateReport`, the automated safety
  candidate producer, inserts review-queue rows without a content capture
  (`artifacts/api-server/src/lib/safetyCandidateStore.ts:93#const { data, error } = await sc.from(REPORTS_TABLE).insert(candidateReportRow(candidate)).select("id").single();`).
  Only the person-filed intake (`routes/moderation.ts`) captures.
- **Wording:** §39.1's "an excerpt, never coordinates, contact details or media URLs" is true of the
  snapshot's FIELDS; an excerpt is free text and carries whatever its author wrote (moderators only).


## §40 — 2026-10-10 (wave lane INPUT-MISC): the identity-verified badge, from the defined current verification, behind migration 3706 and a flag seeded FALSE. TWO ROWS MOVE `N → W`

*Measured on branch `claude/wave-input-misc-20261010`, from `main` at `91c8d2c23`. `head_commit` is not re-declared.*

### 40.1 What is built

- **The PUBLIC badge, one definition.** OD-TRUST-3 ("for a defined, current verification state only. Make
  criteria visible; don't sell the badge or present it as an endorsement") is the booking gate's own definition
  (36.1 item 2), now computed for VIEWERS, batched
  (`artifacts/api-server/src/services/identityVerification/verifiedBadges.ts:84#export async function readVerifiedBadges(`):
  the person's latest finished check is `verified`, on a mode that counts (never a test key, never an unrecorded
  mode), and `verification_level` is still an identity level (an admin revocation clears it). A viewer receives
  `identityBadge: { tier: 'id' | 'id_selfie' }` or `null` — never the date, provider, document country or adult fact.
  A badge is a claim, so every doubt — a failed read, a later failed check, an unknown mode — is NO badge. Flag
  `identity_verified_badge_enabled` (3706, seeded FALSE): off, only the flag is read.
- **Served on four of TV-2c's five surfaces:** the profile header (`GET /users/:username/passport`,
  `artifacts/api-server/src/routes/passport.ts:433#...(await readVerifiedBadgeField(sc, targetId))`), reviews
  (trip, place and host; `artifacts/api-server/src/routes/reviews.ts:334#const badges = await readVerifiedBadges(sc, reviewerIds);`),
  Rent-a-Buddy search listings (`artifacts/api-server/src/routes/rentABuddy.ts:1152#const badges = await readVerifiedBadges(serviceClient, rows.map(`)
  and the host's event attendee list (`artifacts/api-server/src/routes/events.ts:4229#readVerifiedBadges(sc, userIds);`).
- **The `VerifiedBadge` component (TV-0e)** draws teal (ID) or gold (ID + selfie) ONLY from `identityBadge`
  (`travel-buddy-standalone/src/components/trust/VerifiedBadge.tsx:63#export function VerifiedBadge(`); a tap shows
  the three criteria and the not-an-endorsement statement, word for word the server's (parity test), and nothing
  offers to buy it. Mounted in `travel-buddy-standalone/src/components/passport/PassportIdentityCard.tsx:429#<VerifiedBadge badge={(profile as PublicProfile).identityBadge}`,
  `travel-buddy-standalone/src/components/ReviewsSection.tsx:85#<VerifiedBadge badge={review.reviewer.identityBadge}`,
  `travel-buddy-standalone/src/components/BuddyCard.tsx:135#<VerifiedBadge badge={buddy.identityBadge}`,
  `travel-buddy-standalone/src/components/events/EventAttendancePanel.tsx:119#<VerifiedBadge badge={r.identityBadge}`,
  and as an optional prop of `UserIdentityLink`
  (`travel-buddy-standalone/src/components/interaction/UserIdentityLink.tsx:141#<VerifiedBadge badge={identityBadge} />`).

Proof: `artifacts/api-server/src/test/identityVerifiedBadges.test.ts:82#it("badges exactly the people`,
`artifacts/api-server/src/test/identityVerifiedBadges.test.ts:177#it("a verified reviewer carries their tier`,
`travel-buddy-standalone/src/components/trust/__tests__/VerifiedBadge.component.test.tsx:37#it('VB3.` and
`travel-buddy-standalone/src/components/__tests__/ReviewsSection.identityBadge.component.test.tsx:42#it('RB1.`.
Mutants killed: the test-key rule, latest-attempt-wins, the identity-level rule, the flag gate, the route field, the
component's tier check, the criteria list, the mount in ReviewsSection. One equivalent mutant survives: the explicit
read-error return (a failed read's `data` is null, which already badges no one).

### 40.2 Rows

| id | was | now | the evidence |
|---|---|---|---|
| TV-0e | N | **W** | The component exists, reads `verificationLevel` only through the defined current state, teal/gold, criteria visible (`travel-buddy-standalone/src/components/trust/VerifiedBadge.tsx:63#export function VerifiedBadge(`). `W`, not `C`: the flag is seeded FALSE (3706) and, until 2870 is applied (TV-1c), no identity level exists, so every badge is correctly absent. |
| TV-2c | N | **W** | Rendered beside the name on the profile header, reviews, Rent-a-Buddy listings and the host's attendee list, from `identityBadge` and never from `profiles.verified` (40.1). Still `W` for the flag and TV-1c, and because the traveler-card surface is not wired, and because "inside `UserIdentityLink`" is met only as an option: none of the five surfaces renders through `UserIdentityLink`. |

### 40.3 Headline, restated from the rows

| BUILT-AND-CORRECT | **89** |
|---|---|
| BUILT-BUT-WRONG | **15** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **2** |

89 + 15 + 2 + 2 = 108. CONSTRUCTED 96.3 % (104 / 108) · CORRECT 82.4 % (89 / 108).

### 40.4 Not moved, and the OWNER DECISIONS they wait on

- **TV-7c (privacy-policy surface): stays N.** The only policy text in the repository is
  `privacy-policy-draft.md` at the root, which calls itself a draft for a lawyer's review with unfilled company,
  contact, address, date and vendor placeholders, and no policy URL is configured anywhere in the app. A screen that
  shows a draft as the policy, or invents one, is a legal decision. OWNER DECISION: the reviewed policy text or its
  published URL; the screen and the Settings link are then a small client change.
- **The legacy `profiles.verified` stamp** (`VerifiedStamp`, §14.5) still renders on many surfaces from a boolean
  the identity pipeline never writes, beside the new badge where both apply. Retiring it, or relabelling it, is a
  product decision about what "Portava Verified" means: OWNER DECISION.
- **Turning on `identity_verified_badge_enabled`** after 2870 is applied: OWNER DECISION (OD-TRUST-1's apply first).

### 40.5 After the verifier (V-IN on `ce51f8477`), 2026-10-10 — NO ROW MOVES

- **F2.** The definition's third clause is now pinned: a live approval whose level is a platform label
  (`basic_verified`, `trusted_traveler`, `host_verified`, `buddy_verified`) never badges
  (`artifacts/api-server/src/test/identityVerifiedBadges.test.ts` "V-IN F2").
- **F6, flag OFF.** With `identity_verified_badge_enabled` OFF, `readVerifiedBadges` returns no map and every route
  adds NO `identityBadge` key, so each response is byte-identical to before the badge existed (pinned on trip
  reviews); the flag value is cached for 30 s, so an OFF flag costs at most one `feature_flags` read per process per
  30 s rather than one per request. Turning the flag on takes up to 30 s to show.


## §41 — 2026-10-14 (wave W, lane w-trust-modlink): an action taken in answer to a moderation report names that report, and a legacy report id can no longer break the audit write once 3705 lands; TRV2-08's last two doors are closed on main. **ONE ROW MOVES: TRV2-08, W → C**

*Measured on branch `claude/wave-w-trust-modlink`, cut from `main` at `9e60178be`. `head_commit` is not re-declared.
No database was read or written, no flag was touched, and 3705 is used as written: it is still applied nowhere.*

### 41.1 TV-4a: every action that can answer a report now carries it (built; the row stays W)

- **One rule, checked before anything is written.** `artifacts/api-server/src/lib/moderationAudit.ts:248#export async function checkActionReportLink(`
  reads an optional `report_id` (a `moderation_reports` id). Absent or null: no link and no read, so the route is
  exactly what it was. Not a uuid: 400, because a link the moderator asked for is never silently dropped. Unreadable:
  503, retryable. Missing: 404. Closed (`actioned` or `dismissed`): 409. A report may be cited only while the review
  route could still close it as `actioned`; a closed decision is final. About someone else, or about no accountable
  user: 409. The accountable user is the one the intake recorded (`subject_user_id`), else the content's live owner,
  which is the review route's own resolution; an owner lookup that cannot run is 503. A link is the metadata
  `{ report_id, report_table: "moderation_reports" }`. `logModerationAction` writes it, and where 3705 is on the
  database (probed) it ALSO writes the `moderation_actions.report_id` column. Without 3705 the row is today's row plus
  the metadata link; the route never answers 500 for it.
- **The doors.** Every user-targeted action in `routes/admin.ts` takes the link: warn
  (`artifacts/api-server/src/routes/admin.ts:1684#const link = await checkActionReportLink(sc, (req.body as any)?.report_id, userId, adminUserId);`),
  restrict, suspend (`artifacts/api-server/src/routes/admin.ts:1736#const auditR = await logModerationAction(sc, userId, adminUserId, "temporary_suspension", reason, link.metadata);`),
  ban, restrict-bio, restrict-messaging, restrict-visibility, hide-posts, avatar and cover removal, and
  `PATCH /admin/users/:userId/moderation-action` (its hand-written insert goes through `reportLinkInsertFields`).
  Removing reported CONTENT takes it too: `POST /admin/media/:id/moderate` (post, post media, hidden gem) and
  `PATCH /admin/events/:eventId/moderate` check the report against the content's owner (an event's host), resolved
  before the content is touched
  (`artifacts/api-server/src/lib/moderationAudit.ts:309#export async function checkContentReportLink(`,
  `artifacts/api-server/src/routes/admin.ts:3036#const link = await checkContentReportLink(sc, (req.body as any)?.report_id, "event", eventId, admin.userId);`,
  `artifacts/api-server/src/routes/adminMedia.ts:701#const link = await checkContentReportLink(sc, (req.body as any)?.report_id, target, id, admin.userId);`).
  Acting does not close the report. The review route still does that, and its own row is linked too, so a report's
  trail reads "suspended (report R)" and then "report_actioned (report R)". Every `routes/admin.ts` and
  `routes/adminMedia.ts` edit is line-neutral, so no citation into either file moved; three anchors in the TV-4a cell
  were shortened by one `);` (noted in the cell).
- **A defect fixed on the way: a legacy report id in the 3705 foreign key.** The legacy routes
  (`/admin/reports/:id/resolve`, `/dismiss`, `/hide-content`) and adminMedia's target `report` record a LEGACY
  `reports` id as `metadata.report_id`. `logModerationAction` wrote any uuid found there to
  `moderation_actions.report_id` once 3705 is present, and that column REFERENCES `moderation_reports`. So from the
  moment 3705 is applied, every legacy resolve and dismiss would fail its audit write (23503) and answer 500. This was
  reproduced on `9e60178be` against a fake that enforces the key: `Audit write failed: insert or update on table
  "moderation_actions" violates foreign key constraint "moderation_actions_report_id_fkey"`. `auditReportAction` now
  labels the id (`artifacts/api-server/src/lib/moderationAudit.ts:138#report_table: LEGACY_REPORTS_TABLE,`), and only
  an unlabelled or `moderation_reports` id reaches the column
  (`artifacts/api-server/src/lib/moderationAudit.ts:217#export function linkableReportId(`). 3705's own back-fill
  already matched only existing `moderation_reports` ids; the runtime writer now agrees with it.
- **Proof.** `artifacts/api-server/src/test/moderationActionReportLink.test.ts:207#with 3705, the row carries report_id as the COLUMN and in metadata`
  runs over a store-backed fake, wrapped so the database's refusals are real: with 3705, a `report_id` that names no
  report is 23503; without 3705, naming the column at all is PGRST204. Result: 56/56. On `9e60178be`, 45 of the 51
  tests that can run there are red (the five that import the new helpers cannot run there). The 6 that are green on
  `9e60178be` are controls: no `report_id` (four), a bad `expires_at` still refused first with 400, and a non-admin
  still refused with 403. 28 mutants were killed: each refusal rule, the recorded-owner precedence, the probe, both
  halves of the legacy label, and each door's link dropped or its refusal ignored. Neighbour suites pass: 537/537
  (moderation, reports, review, capture, admin media, account state), and `adminEventModeration`,
  `adminModeration` and `adminPhase12` 80/80.

### 41.2 Why TV-4a stays W

§39.2 gave four reasons. This section removes one of them: "the warn / suspend / ban routes still take no report id,
so only the review route's own action is linked" is no longer true. §35.1's correction also stands: the category
filter, the subject snapshots and the acting route all exist. TV-4a stays **W** for these reasons:

1. **3705 is applied nowhere.** The link reaches the `report_id` column only where 3705 is applied, so on production
   today the link is in metadata only. Applying 3705 is a production press; this lane does not make it.
2. **The capture flag stays off.** `moderation_report_capture_enabled` is seeded FALSE and is held there by D-38b (how
   long captured evidence is kept) and D-39 (what happens to moderation records on erasure). Both are owner
   questions and both are unchanged.
3. **No admin client sends `report_id` yet.** The User Reports screen acts through the review route, and the
   user-moderation screen's service (`travel-buddy-standalone/src/services/adminUsers.ts`) takes no report. A client
   that carries the report from one screen to the other is still to be built.
4. **"Remove content" covers only some content.** A report can be cited by a removal route for posts, post media,
   hidden gems, events and profile photos only. A reported comment, message, review or buddy listing has no admin
   removal route that writes `moderation_actions` at all, so there is no action to link it to. For those, the
   enforcement left is the user-level action, which does link.

### 41.3 TRV2-08 moves W → C: §37 and §38's two remaining doors are covered on main

§38.3, the row's last statement, holds TRV2-08 at W on "the Trips (lane C) and Compass (lane L / lead) doors". §37.2
names the Trips defect: "`routes/trips.ts` still refuses ALL trip creation under `hosting`, which D-24a rules out for a
solo trip". The owner half was already closed: lead ruling D-24 confirms the mapping, and its amendments add the
Buddy and group-proposal clauses (§37.2, §38.1 item 5). On `9e60178be`:

- **Trips.** Trip creation reads no restriction state, because a new trip is its creator's alone
  (`artifacts/api-server/src/routes/trips.ts:300#// Lead ruling D-24a (2026-10-06): a hosting restriction does NOT stop a solo`).
  What makes a trip a group trip carries the hosting gate: inviting, adding a member and approving a join request.
  Under `hosting`, a group-trip change is refused at every shared-plan door, and a solo trip goes through. The
  shared-plan doors are add, edit, remove, delete and reorder, plus add-to-plan from places, meetups, gems,
  reservations, events, the layover plan and Telegraph suggestions; the first is
  `artifacts/api-server/src/routes/trips.ts:1861#refuseTripActionIfRestricted(`. The proposal doors (`/commands`
  CREATE_PROPOSAL and `/replan`) refuse under `hosting` or `messaging`. Each refusal uses the restriction's own
  sentence.
- **Compass.** The tools' create_proposal and add_to_trip, and both confirms (plan proposal and Autopilot), go through
  one gate, and that gate is the Trips decision
  (`artifacts/api-server/src/compass/CompassTools.ts:1549#const restriction = await checkCompassActionRestriction(sc, userId, t.id, "create_proposal");`,
  `artifacts/api-server/src/routes/compass.ts:2463#const restriction = await checkCompassActionRestriction(sc, user.id, proposal.tripId, "confirm_plan_proposal");`).
- **Discovery.** Each door refuses in the restriction's own words. Under `hosting`: starting or linking a Trail.
  Under `messaging`: attaching or suggesting Trail content, submitting or contributing to a gem, and submitting a
  community place
  (`artifacts/api-server/src/routes/hiddenGems.ts:272#if (await refuseIfTrustRestricted(res, getServiceClient(), auth.user.id, "messaging")) return;`,
  `artifacts/api-server/src/routes/discovery.ts:3199#if (await refuseIfTrustRestricted(res, getServiceClient(), auth.user.id, "messaging")) return;`).
- **Social.** Starting a conversation is refused under `messaging`. The Telegraph send gate refuses a send that
  initiates contact (`artifacts/api-server/src/domain/telegraph/policies/restrictionSendPolicy.ts:133#if (facts.initiatesContact) {`),
  and the legacy message request is refused through the permission engine
  (`artifacts/api-server/src/services/interactionPermissions.ts:378#const viewerMessagingRestricted = !restrictionState.canMessage;`).
  A messaging-restricted author's posts get no boost lift (D-24c,
  `artifacts/api-server/src/services/ranking/boostLiftWithheld.ts:43#if (state.degraded || !state.canMessage) withheld.add(id);`).
- **Booking.** Covered as §36 and §38 record: both people, all five creation paths, and the re-check at confirmation
  (`artifacts/api-server/src/lib/rentBuddyIdentityEligibility.ts:151#if (!travelerRestrictions.canJoinPrivatePlans) {`).

**Tests that fail without the behaviour.** They were re-run on this branch, and §41.1 changes no file they exercise:

| suite | result |
|---|---|
| `artifacts/api-server/src/test/trustRestrictionDoors.test.ts:214#R-${t}. THE POINT: restricted from ${t}` | 189/189 |
| `artifacts/api-server/src/test/compassRestrictionGate.test.ts:139#hosting refuses every Compass door on a GROUP trip` | 26/26 |
| `artifacts/api-server/src/test/telegraphRestrictionSendGate.test.ts:347#1.1 the reading under confirmation` | 159/159 |
| `artifacts/api-server/src/test/messaging.test.ts:561#real-restriction-message` | 26/26 |
| `artifacts/api-server/src/test/rentBuddyIdentityEligibility.test.ts:59#traveller under a private_plan_access restriction` | 18/18 |
| `artifacts/api-server/src/test/discoveryBoostLiftWithheld.test.ts:60#W1. THE POINT` | 19/19 |

Each mutant below was red, then restored (9 of 9 killed):

| surface | mutant | tests red |
|---|---|---|
| Compass | create_proposal gate dropped | 4 |
| Discovery | start-a-Trail gate dropped | 3 |
| Discovery | gem-submit gate dropped | 2 |
| Discovery | community-place gate dropped | 2 |
| Trips | plan-add gate dropped | 3 |
| Social | Telegraph's initiating-contact refusal dropped | 22 |
| Social | permission engine ignores a messaging restriction | 1 |
| Booking | `private_plan_access` ignored | 1 |
| Social | boost lift kept under `messaging` | 6 |

**What this does NOT claim.** Two conversation doors refuse with their own wording, not with
`restrictionSentence("messaging")`:

- The legacy `POST /users/:userId/message-request` refuses a messaging-restricted sender with the permission engine's
  generic "Cannot send a message request to this user". Behind that is its own copy (`artifacts/api-server/src/routes/messaging.ts:609#sendError(res, 'forbidden', 'Your account is currently restricted from sending messages.');`).
- The Telegraph door says "can't start new conversations".

Both refuse exactly the capability the sentence names, starting a conversation, so nobody is refused more than D-24
allows. Their wording is not yet the single-source sentence that D-24's amendment asks every refusing surface to show.
That is recorded for the messaging and Telegraph owners; it is not a TRV2-08 verdict.

### 41.4 Rows

| id | was | now | the evidence |
|---|---|---|---|
| TRV2-08 | W | **C** | Its own closure condition (§36.2: "every door covered, with tests", the readings confirmed; §36.4: "a Compass or Discovery action refusing a restricted user, with a test: TRV2-08 is a C candidate") is met on `9e60178be`. The two doors §37/§38 held it on are closed: trip creation no longer refuses a solo trip (D-24a), and Compass refuses through the shared Trips decision. Discovery, social and booking refuse too, each proven by a suite that goes red when that door's gate is removed (§41.3, 9/9 mutants). The privacy half of the TRV2 clause is graded by A7/C20 (§12.6), not here. Turns back to W if any of §41.3's gates is removed, or if a refusal names a capability its restriction's sentence does not. |
| TV-4a | W | **W** | §41.1 links every report-answerable action to its report: the 3705 column where 3705 is applied, metadata everywhere. A legacy report id can no longer break the audit write once 3705 lands. Still W for §41.2's four reasons: 3705 is unapplied, the capture flag is held by D-38b/D-39, no client sends `report_id`, and comments, messages, reviews and listings have no removal route to link. |

### 41.5 Headline, restated from the rows

| BUILT-AND-CORRECT | **90** |
|---|---|
| BUILT-BUT-WRONG | **14** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **2** |

90 + 14 + 2 + 2 = 108. CONSTRUCTED 96.3 % (104 / 108) · CORRECT 83.3 % (90 / 108). This supersedes §40.3. The
denominator is unchanged.

### 41.6 Watched and cited (check:census-scope-coverage)

- WATCHED since §41, added to this census's scope and named in its acknowledgement: TRV2-08's evidence. That is the
  gates (`lib/discoveryTrustGate.ts`, `lib/tripTrustGate.ts`, `compass/CompassRestrictionGate.ts`,
  `domain/telegraph/policies/restrictionSendPolicy.ts`, `services/ranking/boostLiftWithheld.ts`) and the suites
  above that were not yet watched (`trustRestrictionDoors`, `compassRestrictionGate`, `telegraphRestrictionSendGate`,
  `messaging`, `discoveryBoostLiftWithheld`).
- NOT-GRADED: artifacts/api-server/src/test/moderationActionReportLink.test.ts — §41.1's proof for TV-4a, which stays W; whoever moves TV-4a on it must add it to this census's watched scope in the same change.
- NOT-GRADED: travel-buddy-standalone/src/services/adminUsers.ts — §41.2 cites it only to say the user-moderation screen's service takes no report yet; no Trust verdict rests on it.
- NOT-GRADED: artifacts/api-server/src/routes/adminMedia.ts — census-media's file; §41.1 cites its content-moderation door, and no Trust verdict rests on it.

## §42 — 2026-10-15 (bounded client correction): checkout recognises the current identity refusal and stops offering an age-refused booking. NO ROW MOVES

Baseline: `8b2ce063016b38b9b9d5460ee384908fe0163eef`. This is one existing flow:
Rent a Buddy checkout → booking request → server refusal → verification or an age-requirement state.
It changes neither the server gates nor their deployment prerequisites.

### 42.1 Fresh source findings and correction

§31.2/§32.3 supersede §19.1's claim that no client names an age refusal. Those earlier client fixes
exist. Two checkout defects nevertheless remain at this baseline:

- The shared booking-party gate emits `identity_verification_required` for the traveller, not the
  older `verification_required` understood by the client. The real booking service preserves the code,
  but the classifier answered it as a generic failure. It now offers the existing `/profile/verification`
  screen with copy that asks for a current check, without promising that one check lasts forever
  (`travel-buddy-standalone/src/services/rentABuddyBookingErrors.ts:109#return BOOKING_REFUSAL_ACTIONS[code === 'identity_verification_required'`).
- The age-requirement banner existed, but Request Booking remained enabled. An earlier verification
  action also survived a later age refusal, outage, feature closure or successful booking. Submission
  now clears that stale action, and an age refusal disables and guards further submissions with the
  same age-relevant request context, including the safety-tutorial submission path (see §42.4)
  (`travel-buddy-standalone/app/(rent-a-buddy)/checkout.tsx:318#if (!buddy || reviewedTotalMinor === null || submitting || unavailableReason || ineligibleReason) return;`).

An actionable verification refusal still preserves the form and permits a new explicit request after
visiting verification. Opening verification does not send a booking or claim success. Only a successful
booking response with an ID navigates to that booking. Missing DOB retains its existing profile action;
an unreadable age check retains its retryable failure. No provider, permissions, flags, account setup,
database writes or production actions were exercised.

### 42.2 Bounded offline evidence

- `travel-buddy-standalone/src/services/__tests__/rentABuddy.verificationRoute.test.ts`: 17 tests;
  the new current-code test failed before the fix (`failure`, not `actionable`). It also pins the
  server's traveller-only error contract and keeps buddy refusals and unavailable checks out of that action.
- `travel-buddy-standalone/app/(rent-a-buddy)/__tests__/checkout.ageRefusal.component.test.tsx`:
  initially 9 tests; 7 failed before the fix, all 9 passed after. The added cases use the real booking client and
  classifier with mocked HTTP, not mocked classification. They exercise both identity codes, the real
  verification route, preserved request data, no success navigation on refusal, successful resubmission,
  stale-action replacement and the disabled age-refusal button.

Both production source edits preserve line counts. No full suite, typecheck, live provider, device or
deployed-path verification is claimed. The 2026-10-15 open-PR inventory claims no exact refusal fix;
open #603 independently changes checkout's commission guards. Integration must retain both those
guards and this age-refusal guard, not choose one side of the overlapping lines.

### 42.3 Remaining criteria and scope

TV-5b remains **W**: the events-list silent-filter/verify-to-access condition in §31.2 remains untouched
and needs the recorded product decision. This correction does not establish that the booking-party
gate is currently reachable past production's provider/rollout gates. TV-5a remains **W**: no Safety
hub change, new SOS provider or invented community-guidelines destination/copy is included. The shared
`verification_unavailable` code still conflates deployment closure and an unreadable identity check;
separating those server contracts and their client treatment is outside this bounded correction.
§41.5's totals remain unchanged.

- NOT-GRADED: travel-buddy-standalone/app/(rent-a-buddy)/__tests__/checkout.ageRefusal.component.test.tsx — §42.2's bounded regression proof; no Trust verdict moves on it.

### 42.4 Review correction: age refusals follow the request context, not the whole checkout

Independent review found that §42.1's initial disabling logic also blocked a subsequent city booking
after a nightlife age refusal. The server can apply different minimum ages to those categories
(`artifacts/api-server/src/routes/rentABuddy.ts:1908#const minAge = category === "nightlife"`).

Checkout now records the buddy, service city/country and category associated with an age refusal
(`travel-buddy-standalone/app/(rent-a-buddy)/checkout.tsx:231#const ageRequestContext = JSON.stringify`).
Changing that context clears the refusal; a late response for a different context cannot disable the
current form. Selecting a city package changes its category and permits a new explicit request, not
automatic booking or assumed eligibility. The server still decides that new request. Package-ID-only
changes with the same category, notes, meetup spot and unchanged selections do not clear the block.
The submitting and unavailable guards remain intact. The shared error classifier is unchanged by this
review correction; malformed-envelope behavior remains outside its scope.

Bounded offline evidence: the mounted checkout suite now has 14 tests. Before this correction, the
category-change, package-category-change and late-old-response cases failed on the persistent age
banner (3 failed, 11 passed). Afterward, all 14 pass using the real booking service and classifier with
mocked HTTP. Controls pin unchanged-context blocking, same-category package changes, no duplicate
submission while pending, preserved form data, no navigation before a successful response and an
unavailable refusal that remains blocked across category changes. Source line counts remain unchanged;
no full suite, typecheck, live service or publication was run. §42.3's remaining criteria and W verdicts
are unchanged.

## §43 — 2026-10-15: bounded client corrections, not Trust certification. NO ROW MOVES

Integration base: `5b2a20fdaaafb6805467b4284ae2ac2e63ccdf70`. No new full-census measurement,
`head_commit` change or historical-assertion certification. All fourteen assigned rows remain W:
**A6, TV-P2, TV-P3, TV-0a, TV-0e, TV-1c, TV-2c, TV-4a, TV-4b, TV-5a, TV-5b, TV-6b,
TV-U1, TV-P0**.

### 43.1 What the integrated client actually changes

- TV-2c: `TravelerRow` forwards the optional server identity badge to `UserNameButton`, which uses
  the existing `UserIdentityLink`. It does not manufacture identity verification from the legacy
  verified flag. Blocked/own/disabled/missing-handle navigation retains its existing protections.
  `EventAttendancePanel` wraps the existing attendee name and correctly sized badge in the shared
  link; badge criteria and attendance actions remain separate. These are mounted-client corrections,
  not proof that a live traveler response supplies a badge.
  Source: `travel-buddy-standalone/src/components/TravelerRow.tsx:141#identityBadge={user.identityBadge}`,
  `travel-buddy-standalone/src/components/interaction/UserNameButton.tsx:39#<UserIdentityLink`,
  `travel-buddy-standalone/src/services/follows.ts:199#identityBadge?`.
- TV-5a: the existing Safety & Verification hub now links to the existing verification screen and
  opens the existing SOS help sheet even after profile-status failure
  (`travel-buddy-standalone/app/profile/edit/safety.tsx:98#title="Verification status"`,
  `travel-buddy-standalone/app/profile/edit/safety.tsx:175#title="SOS"`). The sheet receives no guessed
  country/trip, so its emergency number remains unknown. Opening it makes no call, sends no message,
  shares no location and performs no country/trip lookup. This supersedes §14's absence-of-SOS claim;
  approved platform-wide community-guidelines content/destination and device proof remain missing.
- TV-4b: an unread/malformed appeal history now shows failure and retry rather than "No appeals yet"
  (`travel-buddy-standalone/app/appeals.tsx:114#const loadAppeals = useCallback(async () => {`).
  Only a readable empty list is empty; retry does not submit an appeal or erase the independent
  restriction list. Account ban/suspension is still not a Trust-restriction appeal target.

The server follow-ups are now integrated and read in this tree. Search and suggestions attach the
existing flag-gated current-verification projection only after admission, using final traveler IDs
(`artifacts/api-server/src/routes/follows.ts:952#const badges = await readVerifiedBadges`,
`artifacts/api-server/src/routes/follows.ts:1555#const badges = await readVerifiedBadges`). Only the
public tier is projected; legacy verification, ranking, order and private-preview fields are unchanged.
Off/absent/unreadable badge flags omit the key without badge-data reads; failed badge reads withhold
the badge, not the admitted traveler. Mounted fixture coverage is not SQL/RLS or deployed proof.
The exact `POST /api/moderation/report` exception is also admitted alongside the legacy report route
(`artifacts/api-server/src/lib/restrictedAccountAccess.ts:64#path: "/api/moderation/report"`). It
preserves safety reporting only when authentication still accepts the token, not after GoTrue's lock;
wrong methods/neighbors and unreadable account state remain refused.

The final client increment is also integrated: Passport identity, Buddy listing names and review
authors now wrap their existing badges in the shared identity link. Passport/own-review names retain
the shared self destination; anonymous/unavailable reviewers have no identity wrapper. Buddy has no
handle, so the optional `onProfilePress` preserves its existing listing/callback destination rather
than inventing a handle. It stops propagation before checking disabled/bidirectional blocks
(`travel-buddy-standalone/src/components/interaction/UserIdentityLink.tsx:111#function handlePress(event?`).
Badge taps still open criteria only; existing 18/13/12 sizing and unrelated camera/menu/follow/message,
Save/Book and body-report actions are preserved. This is not a whole-card access-control correction
or physical responder/accessibility proof. The increment report's missing-server-producer statement
is superseded by the integrated producer above, not a remaining implementation blocker. Exact paths
and attributed results are in `docs/ops/small-area-corrections-20261015.md`.

### 43.2 Remaining requirements, not new live-state claims

A6 needs a real eligible presence-evidencing stamp award and its deployed Trust event, not planning
credit or fabricated history. TV-0a/TV-1c need owner-run target-schema/recovery/write proof (including
the existing 2870, 3705 and current-session 3930 prerequisites); TV-0e/TV-2c also need a current
qualifying verification, authorized badge activation and device interaction proof; the admitted
producer and named client-surface implementation gaps are code-closed, not remaining code work.
TV-6b's chosen Sumsub adapter is already present, not code to rebuild: configured owner credentials,
market coverage and an authentic isolated-beta provider/webhook transcript must precede certification
and authorized release. No provider readiness was measured here.

TV-P2 still needs the D-DOB storage/gate ruling and an approved transition; TV-P3 needs moderation
retention/erasure and subject-link resolution, not another actor-FK implementation. TV-P0 cannot claim
all invariants encoded while those remain unresolved. TV-4a still needs report-aware client handoff,
missing content-specific audited removal paths, target schema proof and D-38b/D-39 before capture.
TV-4b still needs an authorized auth/appeal-target/restoration design and restricted-account experience:
an allow-list cannot admit a token already rejected by GoTrue. TV-5b still needs an owner-approved,
privacy-safe event eligibility-preview contract before a client can replace silent list omission with
a truthful gate. TV-U1 still needs the owner ruling separating personal-fit scoring, Trust ranking
input and missing-Trust presentation. No policy, score, threshold, flag or grade is changed here.

## §44 — 2026-10-16: bounded report-aware client handoff. NO ROW MOVES

The client owner handed back stable source; this pass read its diff for evidence
maintenance, not independent functional acceptance. TV-4a and all other grades,
counts and `head_commit` remain unchanged. Only §43.2's missing report-aware
client handoff is superseded by this implementation, not its other blockers.

An explicit queue action offers moderation only for an open/reviewing report
with an unambiguous supported accountable user
(`travel-buddy-standalone/src/services/adminUsers.ts:209#export function reportModerationHandoff(report: ModerationReport): ModerationReportHandoff | null {`).
Navigation carries only the user and report identifiers; it neither enforces a
sanction nor closes the report. The destination requires a matching readable
user summary and explicit action/reason/confirmation. Linked choices are limited
to the existing warn/restrict/suspend/ban APIs; they preserve `report_id` rather
than silently retrying without it. Standalone moderation and suspension expiry
remain compatible. Changing/cancelling the target invalidates pending callbacks;
a stale lookup, summary, action result or native confirmation cannot select the
previous report/user again.

The owner reports 59 focused tests passing (45 new handoff and 14 existing queue).
Parent subsequently reports independent acceptance with all 45 new tests passing
and no actionable findings. This remains mocked client/transport evidence, not
an independent rerun by this metadata pass. This note
does not itself certify server authorization, a live sanction, a device or
deployed schema; the accepted independent review above was performed by the
separate reviewer, not by this metadata agent. Current report state and report/user linkage
must still be admitted by the existing server; navigation parameters are not
authority. No auto-close, new sanction, retention decision or flag policy is added.

Content-specific audited removal paths, target-schema proof and D-38b/D-39 before
capture remain open. This note does not close those requirements or promote TV-4a.
The two shifted queue-screen/captured-preview anchors retain their original claims;
earlier no-report-id service descriptions are historical, not a description of
these newly linked calls. No hosted operation, deployment or grade promotion.

## §45 — 2026-10-16: report-linked review removal, bounded local acceptance. NO ROW MOVES

The review-specific removal gap in §44 now has an implemented, independently
reviewed client/API/SQL path. Other content types, target-schema proof and the
existing D-38b/D-39 capture decisions are not closed. TV-4a, all counts and
`head_commit` remain unchanged; migration 3994 is not applied to a hosted database.

The admin queue first reads current linked review/report context, then requires
explicit reason and confirmation. The existing API routes admit fresh admin
authority and validate one normalized operation identity
(`artifacts/api-server/src/routes/reviews.ts:973#router.get("/reviews/:id/reported-removal-context"`,
`artifacts/api-server/src/routes/reviews.ts:998#router.post("/reviews/:id/reported-removal"`).
The new service-only SQL command locks the relevant rows, checks the confirmed
context, removes the review and writes its audit/receipt atomically
(`artifacts/api-server/src/migrations/3994_reported_review_audited_removal.sql:84#CREATE FUNCTION public.remove_reported_review(`).
It reuses the existing moderation log, rejects unknown authority, and preserves
the existing deletion relationships. It does not fall back to the legacy DELETE,
automatically close a report, invent a sanction or change retention policy.

Client recovery preserves the same operation/body after an uncertain result.
Transient authentication failure does not destroy that intent; obsolete session,
focus or request work cannot dispatch a later action or adopt a late result.
The bounded request deadline covers authentication, response and body decoding
(`travel-buddy-standalone/src/services/reportsAdmin.ts:259#async function removalFetch(`).
Leaving the route invalidates current request ownership
(`travel-buddy-standalone/app/admin/moderation-reports.tsx:220#usePrivateFocusEffect(useCallback(() => {`).
This is not cancellation of an already-dispatched server operation or durable
recovery across a process restart.

Parent ran 115 API integration tests, 63 strict native PostgreSQL cases and the
47 mounted client cases, all passing. Independent API review passes seventeen
additional probes. Independent frontend review found three recovery/lifetime
defects; the repairs pass twelve explicit acceptance probes, including successful
same-intent receipt recovery. Its original 34-case probe remains preserved with
one obsolete expectation still red: it expects a new preview/confirmation after
a token failure, whereas the corrected UI retains Retry for the same intent.
The other 33 original probes pass. These overlapping counts are not unique
requirements, device acceptance or a production-readiness claim. Native evidence
uses disposable local PostgreSQL 17.11 only; hosted Linux CI remains unobserved.

## Row moves — 2026-10-17 build and fix (wave 4)

*Measured on branch `claude/wave4-build-20261017` at `40db3ff94` plus uncommitted wave-4 work. No database was
read or written, no flag was touched, no provider was called. `head_commit` is not re-declared. **ONE ROW MOVES:
TV-7c, N → W.** No legal text was written: every sentence the row rests on was already in the tree, and the one
change made here is a test.*

| id | was | now | the evidence |
|---|---|---|---|
| TV-7c the identity-check data flow, documented in the privacy surface | N | **W** | **Built, and mounted.** A Settings → Privacy entry (`travel-buddy-standalone/app/settings/index.tsx:552#accessibilityLabel="Privacy information"`, `travel-buddy-standalone/app/settings/index.tsx:554#router.push('/settings/privacy-policy')`; route `travel-buddy-standalone/src/navigation/portavaRoutes.ts:2181#'settings-privacy-policy'`) opens a screen (`travel-buddy-standalone/app/settings/privacy-policy.tsx:25#export default function PrivacyInformationScreen()`) that documents V-7's data flow end to end: the session and the provider's hosted flow (`travel-buddy-standalone/app/settings/privacy-policy.tsx:68#How an identity check works`); what the check never stores and what it keeps, rendered from the schema-tested lists TV-2b already grades C (`travel-buddy-standalone/app/settings/privacy-policy.tsx:83#VERIFICATION_NEVER_STORED.map(`, `travel-buddy-standalone/app/settings/privacy-policy.tsx:91#VERIFICATION_KEPT.map(`); the erasure ORDER TV-7a grades C (`travel-buddy-standalone/app/settings/privacy-policy.tsx:101#Account deletion includes asking the verification service to delete its copy before` — the code is `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1108#const r = await requestProviderDeletionForUser(sc, userId, undefined, vendorJournal, (ids) =>` before `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1121#"delete_identity_verifications"`); and the 90-day purge TV-7b grades C (`travel-buddy-standalone/app/settings/privacy-policy.tsx:106#The documented cleanup targets failed or expired checks older than 90 days` — `artifacts/api-server/src/services/identityVerification/retention.ts:31#export const PURGEABLE_STATUSES` and `artifacts/api-server/src/services/identityVerification/retention.ts:34#export const VERIFICATION_RETENTION_DAYS = 90;`). **Pinned:** 9 mounted cases in `travel-buddy-standalone/app/settings/__tests__/privacyPolicy.component.test.tsx:77#describe('TV-7c — limited privacy information, not a published policy'` and 3 on the Settings entry in `travel-buddy-standalone/app/settings/__tests__/privacyPolicy.settingsLink.component.test.tsx:55#describe('TV-7c — Settings privacy information entry'` (12/12 jest, run here), plus `travel-buddy-standalone/src/lib/__tests__/verificationDisclosure.test.ts` (10/10) holding both lists to the schema. Mutation-checked here: dropping the kept-list section turns 1 case red; unwiring the Settings entry turns 3 red; rewriting the erasure sentence to drop the order turned **nothing** red, so a case pinning it was added (`travel-buddy-standalone/app/settings/__tests__/privacyPolicy.component.test.tsx:164#describe('TV-7c — the stated erasure order of the identity-check data flow'`), red on that mutant, green on the tree. **Why W and not C — what remains is the owner's:** the December 29 screen links the configured policy when present (`travel-buddy-standalone/app/settings/privacy-policy.tsx:58#externalLink('Read privacy policy', policy)`). Otherwise it explains only identity checks (`travel-buddy-standalone/app/settings/privacy-policy.tsx:60#A full privacy policy is not available here yet.`). The original review required the data flow in the policy itself and found no approved policy. `privacy-policy-draft.md` is a draft for legal review with unfilled company, contact, address, date and vendor fields, and no policy URL is configured (§40.4). The provider is unnamed on purpose and its privacy link is absent, because D-PROVIDER's account is not live (TV-6a). One operational column is not named on the screen: `provider_mode` (3930: `test`/`live`/`local_mock`), which is not personal data. OWNER DECISION: the reviewed policy text or its published URL, which then carries or links this section. That closes the row with a client change of a link. |

### Headline, restated from the rows

| BUILT-AND-CORRECT | **90** |
|---|---|
| BUILT-BUT-WRONG | **15** |
| NOT-BUILT | **1** |
| CANNOT-VERIFY | **2** |

90 + 15 + 1 + 2 = 108. CONSTRUCTED 97.2 % (105 / 108) · CORRECT 83.3 % (90 / 108). The one NOT-BUILT row is
TV-6a (D-PROVIDER: the Sumsub account, keys, webhook secret and per-market coverage; owner-held).

### Correction (2026-10-17, wave 5) — reviews reviewer embed

*Measured on branch `claude/wave4-build-20261017` against the working tree. `head_commit` is not re-declared. The fix
is uncommitted and not deployed, so production keeps the defect below until it ships. **NO ROW MOVES.***

**What was broken, in production.** The three review lists — `GET /trips/:id/reviews`, `GET /places/:id/reviews` and
`GET /users/:id/reviews` — selected `profiles!reviewer_id(...)` from `reviews`. The only foreign key on
`public.reviews` is `reviews_reviewer_id_fkey`, and it runs to `auth.users`, not `public.profiles`. The lead read this
from the production catalog, read-only, on 2026-10-17, and migration 0067 and the 2026-08-19 baseline agree. PostgREST
had no relationship to follow, so it answered PGRST200, and each list answered `db_error` on every call. The embed
is present at the 2026-07-15 import. No suite could see it: fixtures carried a pretend `profiles` object on each
review row, and since the wave-W embed guard, the doubles let this one embed through a one-entry ledger,
`KNOWN_UNBACKED_EMBEDS`.

**What that means for earlier sections.** §27.2's block filter and its fail-closed aggregates were right in the code,
but no production request reached them, because the reviews read failed first. §40.1 says the identity badge is
"served on … reviews (trip, place and host)". The code serves it, but no production response carried it. TV-2c was
`W` for other reasons, and it stays `W`.

**What changed, with no migration.** Each list reads its reviews with no embed. Then ONE batched `.in("id", ids)` read
of `public.profiles` finds the reviewers of the rows being served, and the route joins them in code
(`artifacts/api-server/src/routes/reviews.ts:314#const reviewers = await readReviewerProfiles(sc, rows);`,
`artifacts/api-server/src/routes/reviews.ts:392#const reviewers = await readReviewerProfiles(sc, rows);`,
`artifacts/api-server/src/routes/reviews.ts:529#const reviewers = await readReviewerProfiles(sc, page.map((p) => p.r));`,
helper `artifacts/api-server/src/routes/reviews.ts:1100#async function readReviewerProfiles(`). `profiles.id` is the
auth user id (`profiles_id_fkey` → `auth.users`), so `reviewer_id` is the profile key. The reviewer object keeps
exactly the embed's fields: id, handle, displayName (under the universal display-name rule), avatarUrl,
verificationLevel, and identityBadge when its flag is on. The host list cuts its page from the raw rows first, so its
batch holds at most `limit` ids. Its event reviews, whose embed was keyed, join the same batch, so one standing rule
covers the whole merged list.

**Two decisions (routine, recorded here).**
- *Standing.* A review whose reviewer is not `active` (deactivated, pending_deletion or deleted) is withheld from the
  list, anonymous reviews included (`artifacts/api-server/src/routes/reviews.ts:1112#if ((p.account_status ?? "active") !== "active") continue;`).
  A reviewer with no profile row is standing-unknown and withheld too. This is the allowlist the other lists of people
  already apply: engagement likes, follows search and suggestions, and the discovery community byline. The aggregate
  stays over every published review, as §27.2 decided for blocks. Bans and suspensions (`user_account_states`) are
  not read here, and no other list of people reads them either.
- *Failure.* An unreadable profile read is a 503 `degraded_unavailable`, the same answer as an unreadable block list.
  It is never a list of reviews with blank reviewers, and never a list whose authors' standing went unread.

**The ledger is empty.** `KNOWN_UNBACKED_EMBEDS` held only this entry. Every double now refuses the old embed (PGRST200),
and the guard suite pins the ledger empty and the embed unissued. census-layover's L295 paragraph on the "one-entry
ledger" describes the state before this fix.

**Tests.** `artifacts/api-server/src/test/reviewsReviewerTwoStepRead.test.ts:197#it("answers 200 with the shape it was written to return, naming only live columns"`
(20 cases): each list on the schema-strict double, with live columns and the embed guard on; the exact reviewer key
set, with no other profile column in the response; a failed batch answering 503 on every list, signed in and out; the
standing cases; and both doubles refusing the old select. The four suites that drive these lists
(`reviews.test.ts`, `placeReviews.test.ts`, `identityVerifiedBadges.test.ts`, `tmSocialListGuards.test.ts`) now seed
`profiles` rows instead of pretend embeds; with the guard suite they run 127/127 green. With the ledger empty, the
pre-fix route turns 19 of the 43 new-suite and guard cases red. Nine mutants were each killed and then restored by sha256: the embed restored on each
of the three reads, the batch turned into one read per reviewer, the profile read dropped, a failed read answered as
"no reviewers", the standing check dropped, `account_status` left out of the select, and the host batch made to omit
event reviewers.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-17, wave 5) — admin appeals queue: the appellant embed never resolved in production

*Measured on branch `claude/wave4-build-20261017` against the working tree. `head_commit` is not re-declared. The fix
is uncommitted and not deployed, so production keeps the defect below until it ships. **NO ROW MOVES.***

**What was broken, in production.** The admin queue `GET /api/appeals` selected
`profiles!appellant_id(handle, display_name, avatar_url)` from `appeals`. The only foreign key on
`public.appeals.appellant_id` is `appeals_appellant_id_fkey`, and it runs to `auth.users`, not `public.profiles`. The
lead read this from the production catalog, read-only, on 2026-10-17; migration 0070 and the 2026-08-19 baseline agree.
PostgREST answered PGRST200, so the queue answered `db_error` on every call: no admin could list appeals. The
appellant-facing doors (`POST /api/appeals`, `GET /api/appeals/me`, `GET /api/appeals/me/restrictions`) and the
restoration queue never embedded and were not affected. No Trust row rests on the admin list, so none moves.

**What changed, with no migration.** The page of appeals is read with no embed
(`artifacts/api-server/src/routes/appeals.ts:205#.select("id, appellant_id, target_type, target_id, reason, evidence_url, state, moderator_id, resolution_note, created_at, updated_at"`). Then ONE
batched `.in("id", ids)` read of `public.profiles` finds that page's appellants
(`artifacts/api-server/src/routes/appeals.ts:216#const appellants = await readAppellantProfiles(sc, (data as any[]) ?? []);`,
helper `artifacts/api-server/src/routes/appeals.ts:696#async function readAppellantProfiles(`). The appellant object is
unchanged: handle, displayName, avatarUrl.

**Two decisions (routine, recorded here).**
- *Standing: none applied.* This is an admin queue, and the admin user surfaces (`GET /admin/users`,
  `/admin/users/:id/moderation-summary`) read a profile whatever its `account_status`. A deactivated, pending-deletion
  or deleted account's appeal is still owed a decision, so it stays listed with its appellant's handle. An appellant
  with no profile row is listed with null fields, as the embed rendered a missing row. This differs on purpose from the
  people-list rule the review lists apply.
- *Failure.* An unreadable profile batch answers `db_error`, as an unreadable appeals page does, never a queue of
  nameless appellants.

**Tests.** `artifacts/api-server/src/test/appealsAppellantTwoStepRead.test.ts:137#it("answers 200 with the shape it was written to return, naming only live columns"`
(10 cases: shape and live columns on the schema-strict double, the state filter and page window, the empty queue, the
non-admin refusal, all three non-active states, a missing profile row, the failed batch with its healthy twin, and both
doubles refusing the old select). Red first: 8 of 10 red on the pre-fix route. Four mutants killed and restored by
sha256: the embed put back (10 red, including the static scan below), the batch dropped, a failed batch answered as
"no appellants", one read per appellant.

**A static scan now covers every select.** `artifacts/api-server/src/test/selectEmbedForeignKeyScan.test.ts` reads
every `.select(` under `artifacts/api-server/src` (5,258 resolved; 121 that embed) with
`artifacts/api-server/src/test/helpers/selectEmbedScan.ts` and checks each embed against the declared keys. It found
exactly this defect, `route_plan_members → profiles` (census-trips) and `posts → discovery_places` (census-discovery),
and fails on any new one. Its two other ledgers are reported in the wave-5 handback.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-17, wave 5) — event-page reviews: the reviewer-standing rule the other review lists apply

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**The divergence.** The review-list correction above (reviews reviewer embed) withholds a review whose reviewer is not
`active`, and the host's merged list applies that rule to event reviews too. `GET /api/events/:id/reviews` applied
none: its embed was keyed (`event_reviews_reviewer_id_fkey` → profiles) and it read no `account_status`. A
deactivated reviewer's event review therefore showed on the event page and was withheld from the host's list.

**What changed.** The event page reads its page of `event_reviews` with no embed, then the reviewers in ONE batched
read with `account_status`
(`artifacts/api-server/src/routes/events.ts:4831#readEventReviewerProfiles(sc, (reviews as any[]) ?? []);`),
and withholds a row whose reviewer is not in good standing
(`artifacts/api-server/src/routes/events.ts:7485#async function readEventReviewerProfiles(`, whose standing check is `account_status ?? "active"`): the same
rule, anonymous reviews included, a missing profile row withheld, a NULL status read as active. The reviewer object
keeps its four fields and `account_status` never leaves the route. An unreadable batch is 503
`degraded_unavailable`, as on the other review lists. Withheld rows shorten the page, as on the trip and place lists.

**Not changed here.** The event page's list still applies no block filter, unlike the trip, place and host lists
(§27.2). That is recorded, not fixed.

**Tests.** `artifacts/api-server/src/test/eventReviewsReviewerStanding.test.ts:150#it("answers 200 with the shape it was written to return, naming only live columns"`
(7 cases). Red first: 6 of 7 red on the pre-fix route (the seventh is the NULL-status control). Four mutants killed:
the standing check dropped, `account_status` left out of the select, a failed batch answered as "no reviewers",
rows left unfiltered.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-17, wave 5) — booking reviews: rent_buddy_bookings.buddy_user_id does not exist in production

*Measured on branch `claude/wave4-build-20261017` against the working tree. `head_commit` is not re-declared. The fix
is uncommitted and not deployed, so production keeps the defect below until it ships. **NO ROW MOVES.***

**What was broken, in production.** `POST /api/reviews` with `entityType: "rent_buddy_booking"` checked eligibility with
`.or(traveler_id.eq.U,buddy_user_id.eq.U)`. `rent_buddy_bookings` has no `buddy_user_id`. No SQL in the repository
declares it, and the 2026-09-22 production capture does not have it. The buddy column is `buddy_id`, and it references
`rent_buddy_profiles(id)`, not a user. PostgREST failed the read with 42703, and the result read as "no booking". Both
the traveller and the buddy were refused with `403 review_not_eligible`. `rent_buddy_enabled` was FALSE in production then (Corrected 2026-12-30), so
few users were reached. No row of this census grades booking-review eligibility: its review rows grade the review lists'
reviewer reads and block filters. So no row moves.

**What changed, with no migration.** Eligibility is now two reads. The first reads the completed booking's
`traveler_id` and `buddy_id`
(its `id`, `status`, `traveler_id` and `buddy_id`).
For a caller who is not the traveller, the second reads the buddy profile's `user_id`. A read that
fails means not eligible, as it does for every entity type in the check. The edit is line-neutral, so no citation into
the route moves.

**How it was found.** `artifacts/api-server/src/test/schemaColumnProductionScan.test.ts` (class A: declared by no SQL;
an `.or()` column).

**Tests.** `artifacts/api-server/src/test/reviewsRentBuddyBookingEligibility.test.ts`, as it was then
(6 cases on schemaStrictSupabase). Red first: 5 of 6 are red on the pre-fix route; the stranger control passes. Four
mutants were killed, each restored and checked by sha256: the old column put back in the select, the buddy compared
by profile id, the completed filter dropped, and the traveller refused.

**Superseded on 2026-12-28.** Both reads are gone, because the path itself was a way around the rules: it published at
once and gave a trust credit without a verified service, without moderation and with Rent a Buddy switched off.
`POST /api/reviews` now refuses every `rent_buddy_booking` with `409 review_on_booking` and writes nothing
(`artifacts/api-server/src/routes/reviews.ts:198#const BUDDY_REVIEW_ELSEWHERE`,
`artifacts/api-server/src/test/reviewsRentBuddyBookingEligibility.test.ts:98#is refused for both people, with a code of its own that points to the booking, and writes nothing`).
A Buddy booking is reviewed on the booking, where the database decides who may. Reviews stored here before stay readable,
and their writer can still change or withdraw them.

- NOT-GRADED: artifacts/api-server/src/test/reviewsRentBuddyBookingEligibility.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/test/schemaColumnProductionScan.test.ts — the repository-wide scan that found the defect; no Trust row rests on it.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-17, wave 5) — Rent-a-Buddy earnings summary and fee editor: rent_buddy_fee_rules.platform_fee_basis_points does not exist in production

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**What was broken, in production.** Migration 3601 adds `rent_buddy_fee_rules.platform_fee_basis_points`. It is held
for production (owner hold D-OWNER1004-14), and the 2026-10-17 apply packet excludes it. The fee resolver selects only
that column, so every production read of the schedule fails with 42703. Refusing is right, because the rate cannot be
known there. But the answers were wrong:
- `GET /api/rent-a-buddy/me/earnings/summary` has no `rent_buddy_enabled` check, and it answered `500 db_error` to
  every user with an active buddy profile;
- `PATCH /api/rent-a-buddy/admin/fee-rules` answered `500 db_error`.

No row of this census grades either route. This correction is recorded here because this census watches
`routes/rentABuddyMarketplace.ts`.

**What changed, with no migration.** The resolver marks a read that failed for that column
(`artifacts/api-server/src/lib/rentBuddyFeeSchedule.ts:556#export function isFeeScheduleSchemaAbsent(`). Both routes
now answer `503 degraded_unavailable` and state the reason
(`artifacts/api-server/src/routes/rentABuddyMarketplace.ts:2401#return feeSchedule.schemaAbsent ? sendError(res, 'degraded_unavailable', FEE_SCHEDULE_NOT_DEPLOYED)`,
`artifacts/api-server/src/routes/rentABuddyMarketplace.ts:3040#isFeeScheduleSchemaAbsent(feeErr) ? sendError(res, 'degraded_unavailable', FEE_SCHEDULE_NOT_DEPLOYED_ADMIN)`).
No rate is invented and nothing is written. Any other read failure is still a 500. Both route edits are line-neutral,
so no citation into the route file moves. Both answers clear when 3601 is applied. Two other readers of the column
are behind `rent_buddy_enabled` (FALSE then; Corrected 2026-12-30: do not rely on it) and are unchanged: the dashboard summary in `routes/rentABuddy.ts` and the
earnings ledger.

**Tests.** `artifacts/api-server/src/test/rentBuddyFeeScheduleNotDeployed.test.ts:151#it("answers 503 degraded_unavailable with the reason, and publishes no fee or earnings figure"`
(6 cases on schemaStrictSupabase). Its `rent_buddy_fee_rules` is the live schema's and lacks the column, so the 42703
comes from the real schema. Red first: both 503 cases are red on the pre-fix routes. Four mutants were killed, each
restored and checked by sha256: either route put back to 500, the marker never set, and the marker set for any
missing column.

- NOT-GRADED: artifacts/api-server/src/test/rentBuddyFeeScheduleNotDeployed.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/lib/rentBuddyFeeSchedule.ts — the fee resolver, cited for the marker; no Trust row grades fees, and census-layover is the census that watches this file.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — admin user detail: openReports is never 0 from nothing

GET /admin/users rendered `openReports: count ?? 0` from an inline HEAD count; it now reads `artifacts/api-server/src/lib/moderationCounts.ts:39#export async function countOpenReportsAgainst(` (`artifacts/api-server/src/routes/admin.ts:1395#countOpenReportsAgainst(sc, userId).then((r) =>`, line-neutral), so a count-less, failed or thrown answer refuses the record naming openReports, as the route already did for its other moderation facts — `artifacts/api-server/src/test/adminUserDetailOpenReports.test.ts:192#describe("the admin user detail: a count-less, failed or thrown openReports read refuses the record — never 0"` (25 cases, 8 red before, 12 mutants killed). Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — report status: 'open' reports were invisible to the admin resolve routes

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**What was broken.** `public.reports.status` is text with default `'open'` and no CHECK (production catalog, read
2026-10-18; the table held no rows). Every intake files the default: POST /reports and the thread, message and post
reports. Four admin reads asked only for `'pending'`: the reported-trips queue, trip report-resolve, the
reported-events queue and the event moderate route's report close. Only POST /reviews/:id/report wrote `'pending'`, a
word from the never-applied docs/sql/0071 design (migration 0063, which created the live table, declares open |
reviewed | resolved | dismissed). So no report filed through /reports reached those four reads: trip report-resolve
answered `resolvedCount: 0` for every trip, and hiding an event closed none of its reports. Around them:
- dismiss read only `'open'`, so it refused every in_review report the admin client offers to dismiss, and every review report;
- resolve read anything but `'resolved'`, so a dismissed report could be re-resolved;
- the moderation-action `report_resolved` side effect and hide-content moved a report whatever its status, so a closed
  report was re-resolved or reopened;
- adminMedia's flag on a report wrote `'reviewed'`, which no admin screen lists, so a flagged report left every queue;
- both legacy list routes answered `total: count ?? 0`, and the reported-events queue ignored its events-read error,
  so a failed read became a TypeError in the filter and a bare 500.

**The decision: one vocabulary, no new state.**
`artifacts/api-server/src/lib/moderationCounts.ts:85#export const LEGACY_REPORT_STATUSES = ["open", "in_review", "resolved", "dismissed"] as const;`
These are the four words the admin client already speaks
(`travel-buddy-standalone/src/services/reportsAdmin.ts:29#const ALL_STATUSES = ['open', 'in_review', 'resolved', 'dismissed'] as const;`).
`open` is what production stores by default and what every intake writes. `in_review` is what hide-content wrote and
what the admin client lists and acts on. `'pending'` was a stray synonym of `open`: no definition of the live table
names it, and the admin client never lists it. So reviews now file `'open'`
(`artifacts/api-server/src/routes/reviews.ts:927#status:       "open", // the intake word`), and adminMedia's flag
writes `'in_review'` (`artifacts/api-server/src/routes/adminMedia.ts:880#in_review"; // was "reviewed"`). An
unresolved report is open or in_review
(`artifacts/api-server/src/lib/moderationCounts.ts:87#export const UNRESOLVED_REPORT_STATUSES`). No alias is read for
`'pending'` or `'reviewed'`: production held no reports row, and no migration number was available to normalise one
on another database.

**What changed, with no migration.** Every routes/admin.ts edit is line-neutral, so no citation into the file moved.
- Every reader that means "unresolved" reads that list: the trip queue
  (`artifacts/api-server/src/routes/admin.ts:2683#.in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review (lib/moderationCounts.ts)`),
  trip report-resolve (`artifacts/api-server/src/routes/admin.ts:2809#.in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending'`),
  the events queue (`artifacts/api-server/src/routes/admin.ts:2923#.in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending'`),
  the event moderate close (`artifacts/api-server/src/routes/admin.ts:3075#.in("status", UNRESOLVED_REPORT_STATUSES) // was eq 'pending'`),
  the user detail's openReports (`artifacts/api-server/src/lib/moderationCounts.ts:42#.in("status", UNRESOLVED_REPORT_STATUSES)`)
  and Telegraph's send tier (`artifacts/api-server/src/domain/telegraph/policies/sendRateLimit.ts:195#.in("status", UNRESOLVED_REPORT_STATUSES)`).
- Every transition moves only an unresolved report, checked at the read and again at the write: resolve
  (`artifacts/api-server/src/routes/admin.ts:2261#.in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review`),
  dismiss (`artifacts/api-server/src/routes/admin.ts:2340#.in("status", UNRESOLVED_REPORT_STATUSES) // open or in_review`),
  hide-content (`artifacts/api-server/src/routes/admin.ts:2528#.eq("id", req.params.id).in("status", UNRESOLVED_REPORT_STATUSES).select("id");`),
  the moderation-action side effect (`artifacts/api-server/src/routes/admin.ts:1295#.eq("id", target_ref_id).in("status", UNRESOLVED_REPORT_STATUSES)`)
  and adminMedia (`artifacts/api-server/src/routes/adminMedia.ts:897#if (!(UNRESOLVED_REPORT_STATUSES as readonly string[]).includes(currentStatus)) {`).
  A report closed between the read and the write is a 409, not an overwrite. hide-content answers the status the row
  holds, and the side effect answers `already_closed`.
- Counts are measured. trip report-resolve refuses a write that answers no rows to count
  (`artifacts/api-server/src/routes/admin.ts:2814#resolvedCount: updated.length`). The event moderate route returns
  `reportsResolved`, which is null when the close failed, instead of swallowing the failure. Both legacy list routes
  refuse a page whose total is not an exact count
  (`artifacts/api-server/src/lib/moderationCounts.ts:95#export function exactListCount(`,
  `artifacts/api-server/src/routes/admin.ts:2164#const total = exactListCount(count, data);`,
  `artifacts/api-server/src/routes/admin.ts:2224#const total = exactListCount(count, data);`). GET /admin/reports
  refuses, by name, a status outside the vocabulary
  (`artifacts/api-server/src/routes/admin.ts:2213#if (!(LEGACY_REPORT_STATUSES as readonly string[]).includes(status))`).
- The two ignored reads now refuse: the events queue
  (`artifacts/api-server/src/routes/admin.ts:2935#if (evErr || !Array.isArray(events))`) and, the same class, the trips
  queue (`artifacts/api-server/src/routes/admin.ts:2700#if (tripsErr) { sendError(res, "db_error", tripsErr.message); return; }`).

**Tests.** `artifacts/api-server/src/test/legacyReportStatusLifecycle.test.ts:215#describe("a trip report filed through POST /reports reaches the trip queue and trip report-resolve"`
has 34 cases on schemaStrictSupabase. The double is given the live column defaults of `reports`, because the default
is the defect. Red first on c9c7933db: 26 red, and the 8 controls green. 22 mutants were killed, each restored and
checked by sha256. A source scan in the same file fails if any `reports` statement writes or filters a status outside
the vocabulary, or filters on one literal status. Four existing suites pinned the old words and were corrected.
adminEventModeration seeded `'pending'` reports; with `'open'` seeds, its three resolve cases are red on c9c7933db.
mutationAffectedRows also seeded `'pending'`. adminMediaModerateAudit's fake had no `.in`. adminUserDetailOpenReports
now pins the new filter.

**Not changed, recorded.** Row 4 of docs/architecture/trust-unproduced-vocabulary.md says resolve "accepts anything not
resolved". It now accepts only open and in_review. Hide then uphold is still legal (in_review → resolved); that is what
§6 of the trustEmitterWiring suite pins, and it passes. That record is pinned to its commit and is not edited.

- NOT-GRADED: artifacts/api-server/src/domain/telegraph/policies/sendRateLimit.ts — Telegraph's send tier, cited for the one reports read this correction changed; census-telegraph grades the send limit, and no Trust row rests on it.

Rows: none move. TV-4a is graded on `moderation_reports` (§35), not on the legacy table, and no row of this census
grades the legacy trip or event queues. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — admin moderation surfaces: no zero or empty list from a failed read

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**What was broken.** The two corrections above closed the user detail's openReports and the two legacy report lists,
and listed the rest of the class. Every route below already refused a RETURNED error. Each one still rendered a read
it could not measure as an empty queue or a zero:
- adminMedia's five lists, the trust review queue, the place-image queue and reports list, the place-mismatch list and
  GET /me/reports answered `total: count ?? 0`. gaming-flags answered `total: (data ?? []).length`, the page's length;
- adminMedia's Reported and Wrong Place tabs matched `status` exactly and defaulted to `'open'`. The admin client asked
  for `'open'` too, so every in_review report was in no media tab. A word no report carries answered an empty tab;
- enrichment reads were unchecked. A failed thumbnail read showed a reported post with no media. A failed pending-report
  read showed `reportCount: 0`. A failed user-report read showed no reports. A failed place-mismatch cursor read served
  page 1 again as the next page;
- the Compass dashboard folded every `Promise.allSettled` element to `[]` or `0`. So a failed read showed zero abuse
  flags and zero safety-filter fires. The abuse-flags and safety-filters routes answered `data ?? []`;
- failedModerationReads (the user detail, the summary and the moderation-summary) refused a returned error only. So a
  no-error answer with no list rendered a clean record. The profile read's error, and the user detail's account lookup,
  answered 404 "User not found";
- the reported-trips and reported-events queues DROPPED a report whose trip or event no longer exists, and the trips
  queue read every report with no limit;
- trip report-resolve and the event moderate route's report close wrote no audit row and no reviewed_by. The legacy
  resolve and dismiss, and adminMedia's moderate on a report, wrote the audit row BEFORE the guarded update. So a report
  someone closed in between answered 409 having already recorded an action that never happened;
- POST /admin/trips/:tripId/hide discarded its update and its audit insert, and answered a failed trip read with 404.
  The event moderate route answered a failed event read with 404.

**The convention, per route.** None of these routes has an explicit "unknown" field, and each already refuses with
db_error. So a list or count it cannot measure is refused the same way, naming what could not be read. A status outside
the vocabulary is a 400 that names it. Nothing falls open on moderation or safety data.

**What changed, with no migration.** Every edit to a route file is line-neutral, so no citation into those files moved.
- Totals are measured: `artifacts/api-server/src/lib/moderationCounts.ts:95#export function exactListCount(count: unknown, rows: unknown, offset = 0)`
  now checks a page past the first, and `artifacts/api-server/src/lib/moderationCounts.ts:128#export function listTotalRefusal(`
  names the refusal. It is used by adminMedia (`artifacts/api-server/src/routes/adminMedia.ts:274#const total = exactListCount(count, data, offset);`),
  the trust review queue (`artifacts/api-server/src/routes/trust-admin.ts:148#const total = exactListCount(count, data, (page - 1) * limit);`),
  gaming-flags, which now counts exactly (`artifacts/api-server/src/routes/trust-admin.ts:539#.select("id, user_id, review_type, status, metadata, created_at", { count: "exact" })`),
  place images (`artifacts/api-server/src/routes/adminPlaceImages.ts:77#const total = exactListCount(count, visuals, offset);`),
  place mismatch (`artifacts/api-server/src/routes/adminPlaceMismatch.ts:67#const total = exactListCount(count, data);`)
  and GET /me/reports (`artifacts/api-server/src/routes/reports.ts:289#const total = exactListCount(count, data, offset);`).
- The media tabs read the unresolved set by default
  (`artifacts/api-server/src/lib/moderationCounts.ts:120#export function parseLegacyReportStatusFilter(`,
  `artifacts/api-server/src/routes/adminMedia.ts:260#const status = parseLegacyReportStatusFilter(req.query.status);`),
  and the client tabs ask for that default (`travel-buddy-standalone/app/admin/media/index.tsx:213#getMediaReported({ limit: 50 })`).
- Enrichment reads are checked and named: primaryMedia (`artifacts/api-server/src/routes/adminMedia.ts:287#if (mediaErr || !Array.isArray(media))`),
  reportCount (`artifacts/api-server/src/routes/adminPlaceImages.ts:91#if (repCountErr || !Array.isArray(repRows))`),
  userReports (`artifacts/api-server/src/routes/adminPlaceImages.ts:247#if (userRepErr || !Array.isArray(repRows))`)
  and the mismatch cursor (`artifacts/api-server/src/routes/adminPlaceMismatch.ts:58#if (pivotErr)`), which is a 400 when
  it names no report.
- The Compass dashboard names every unreadable section and refuses
  (`artifacts/api-server/src/routes/adminCompass.ts:245#const unreadable: string[] = [];`,
  `artifacts/api-server/src/routes/adminCompass.ts:379#if (unreadable.length > 0)`;
  `artifacts/api-server/src/lib/moderationCounts.ts:142#export function settledRows(`).
- failedModerationReads requires a list from a list read and a count from a count read
  (`artifacts/api-server/src/routes/admin.ts:1559#.filter(([, r]) => !r || Boolean((r as { error?: unknown }).error) ||`).
  A failed profile read is db_error (`artifacts/api-server/src/routes/admin.ts:1503#if ((profileRes as { error?: { message?: string } | null }).error)`).
- The queues show a report on a deleted parent, marked missing
  (`artifacts/api-server/src/routes/admin.ts:2709#tripId: id, tripMissing: !tripMap[id],`,
  `artifacts/api-server/src/routes/admin.ts:2947#eventMissing: !ev`). The trips queue pages like /admin/reports and states
  its total (`artifacts/api-server/src/routes/admin.ts:2678#const page = Math.max(1, Number(req.query.page) || 1);`).
- Every route that moves a legacy report now CLAIMS it first, then audits it, and undoes the claim if the audit fails
  (`artifacts/api-server/src/lib/legacyReportClose.ts:90#export async function moveLegacyReport(`). The claim is
  guarded on the status read (`artifacts/api-server/src/lib/legacyReportClose.ts:106#.eq("status", from)`). The undo is
  guarded on this request's own stamp (`artifacts/api-server/src/lib/legacyReportClose.ts:150#.eq("reviewed_at", now)`).
  A failed undo is named. The callers are resolve (`artifacts/api-server/src/routes/admin.ts:2279#const moveR = await moveLegacyReport(sc, req, reportRow as LegacyReportRow, {`),
  dismiss (`artifacts/api-server/src/routes/admin.ts:2358#const moveR = await moveLegacyReport(`), adminMedia
  (`artifacts/api-server/src/routes/adminMedia.ts:916#const moveR = await moveLegacyReport(`), trip report-resolve,
  which now writes its `reason` (`artifacts/api-server/src/routes/admin.ts:2812#const moved = await moveLegacyReports(`),
  and the event close (`artifacts/api-server/src/routes/admin.ts:3076#const closed = openErr`).
- Trip hide checks its read, its write and its audit row (`artifacts/api-server/src/routes/admin.ts:2741#if (tripReadErr)`,
  `artifacts/api-server/src/routes/admin.ts:2769#const legacyHide = kernelHidden`,
  `artifacts/api-server/src/routes/admin.ts:2777#if (hideAuditErr)`). The audit row names the trip. The event route's
  failed read is a 503 (`artifacts/api-server/src/routes/admin.ts:3005#if (evReadErr)`).

**Tests.** `artifacts/api-server/src/test/adminListHonesty.test.ts:252#describe("adminMedia: the Reported and Wrong Place tabs list every UNRESOLVED report`
(59 cases) and `artifacts/api-server/src/test/legacyReportClaimThenAudit.test.ts:164#describe("the single-report routes CLAIM the report first, then audit it"`
(32 cases) run on schemaStrictSupabase. Red first on 4140b5ad8 sources: 67 red, 17 controls green, 3 NEW STATE cases
red (the audit-and-undo-fail state the old order could not reach, now named), and 4 units of the new module green.
52 mutants were killed, each restored and checked by sha256. Three existing suites pinned the old shapes and were
corrected. legacyReportStatusLifecycle pinned the queues and trip report-resolve bodies. adminEventModeration counted one
moderation_actions row where hide now writes one per closed report. The reports.test fake answered an awaited
`.update().select()` with the rows as they were, not as updated.

- NOT-GRADED: artifacts/api-server/src/routes/adminPlaceImages.ts — census-media's place-image review queue, cited for its list totals and enrichment reads; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/routes/adminPlaceMismatch.ts — the wrong-place report queue, cited for its total and cursor read; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/routes/adminCompass.ts — the Compass ops dashboard, cited for its abuse and safety-filter sections; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/routes/reports.ts — the report intake and GET /me/reports, cited for that list's total; no Trust row rests on it.
- NOT-GRADED: travel-buddy-standalone/app/admin/media/index.tsx — the admin media tabs, cited for the status they ask for; no Trust row rests on them.

Rows: none move. TV-4a is graded on `moderation_reports` (§35), and none of these surfaces acts on that table. C5 reads
the trust review queue; it stays C, and its total is now measured as well. No row of this census grades the legacy
report queues, the media tabs or the Compass dashboard. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — admin moderation surfaces, the remaining seven

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**What was broken.** The correction above listed seven more defects of the same class and left them. Each one let an
admin queue lose an item, report a page's length as a total, or report an action as done when it was not recorded:
1. GET /admin/venues/reported read the newest `limit` discovery places with a `discovery_place_reports(count)` embed. It
   then DROPPED every row whose count was not above 0. A venue whose embed answered without a count read as "0 reports"
   and vanished from the moderation queue. A reported venue older than the newest `limit` places was never in the queue
   at all, because the limit ran first. `total` was the page's length.
2. adminMedia's parsePagination, and the place-image queue and reports lists, read `Math.max(1, Number(query.page ?? 1))`.
   `?page=abc` is NaN, and NaN survives Math.max. The list served `.range(NaN, NaN)`: an empty page with `page: null`.
   The trust review queue took `?limit=-5` as a negative page size.
3. The place-image queue applied `has_reports` AFTER paging. `total` counted the unfiltered queue, and a filtered page
   came back short or empty. A reported image on a later unfiltered page was on no filtered page a moderator could reach.
4. The Compass dashboard took totals and breakdowns from the length of unbounded reads. PostgREST's row cap cuts such a
   read with no sign, so past the cap the abuse, safety-filter, notification, feedback and cache numbers were
   undercounts. City demand tallied a 500-row sample, and `newUserExposure.count` was a 20-row page's length.
   GET /admin/compass/safety-filters answered `total` as its page's length.
5. The event moderate route's `event_<action>` moderation_actions insert failed OPEN: a warning, then `200 { ok: true }`.
   So an event could be hidden, cancelled or removed with no row in the global audit trail. Its patch was unguarded,
   so an action that lost a race overwrote another admin's decision. Nothing read its row count, so an event deleted
   mid-request answered 200.
6. Place-mismatch resolve cleared the post's place first, then wrote an unguarded status update. Two resolves both
   "won", and an accept could clear a post whose report then read rejected.
7. GET /admin/trust/reviews matched `?status=` and `?type=` exactly, with no validation. A word no review carries
   answered an empty queue.

**The convention, per route.** Each route already refused a returned error with db_error. So a list or count it cannot
measure is refused the same way, naming what could not be read. A filter word outside the column's vocabulary is a 400
that names the parameter. A malformed `?page` or `?limit` takes the house default, as admin.ts /admin/reports does: a
value that is not a positive whole number is the default, and the answer names the page it served. A reversible action
is claimed, then audited, then undone if the audit cannot be written, in lib/legacyReportClose.ts's order.

**What changed, with no migration.** Every edit to a route file is line-neutral except at a file's end:
adminPlaceImages.ts gains a helper after its last handler, and adminPlaceMismatch.ts's last handler grows by three lines.
No line that any citation names moved. The fixture unappliedSchemaReads.json had its admin.ts line numbers updated in
its prose.
- The venue queue starts from the REPORTS
  (`artifacts/api-server/src/lib/reportedVenueQueue.ts:72#export async function readReportedVenueQueue(`). Every report
  row is read and grouped by place, so a venue's count is its report rows
  (`artifacts/api-server/src/lib/reportedVenueQueue.ts:87#g.reportCount++;`). A place removed mid-read is kept, flagged
  (`artifacts/api-server/src/lib/reportedVenueQueue.ts:131#venueMissing: true as const`). A failed read refuses the page
  (`artifacts/api-server/src/routes/admin.ts:466#if (!queue.ok)`), and `total` counts every reported venue
  (`artifacts/api-server/src/routes/admin.ts:473#const total = queue.venues.length;`).
- One reader pages past the row cap
  (`artifacts/api-server/src/lib/moderationCounts.ts:185#export async function readEveryRow(`). It refuses, never
  shortens, when the count falls mid-read
  (`artifacts/api-server/src/lib/moderationCounts.ts:203#if (r!.data.length === 0 && rows.length < c)`).
- `?page` and `?limit` use the house default
  (`artifacts/api-server/src/lib/moderationCounts.ts:225#export function parseListPage(`): in adminMedia
  (`artifacts/api-server/src/routes/adminMedia.ts:201#return parseListPage(query, 20, 100);`), in the place-image queue
  and reports list (`artifacts/api-server/src/routes/adminPlaceImages.ts:50#parseListPage(req.query, 20, 100)`,
  `artifacts/api-server/src/routes/adminPlaceImages.ts:130#parseListPage(req.query, 20, 100)`), and in the trust review
  queue (`artifacts/api-server/src/routes/trust-admin.ts:126#parseListPage(req.query, 50, 100)`).
- `has_reports` chooses the page and the total before paging
  (`artifacts/api-server/src/routes/adminPlaceImages.ts:76#await queuePageFilteredByReports(`,
  `artifacts/api-server/src/routes/adminPlaceImages.ts:702#async function queuePageFilteredByReports(`). It is keyed on
  the image's (url, place) pair, as reportCount is
  (`artifacts/api-server/src/routes/adminPlaceImages.ts:732#reported.has(`).
- The Compass dashboard reads every row of each section it tallies
  (`artifacts/api-server/src/routes/adminCompass.ts:115#const everyRow = (build: () => any, key: string) => readEveryRow(`).
  `newUserExposure.count` is the exact count
  (`artifacts/api-server/src/routes/adminCompass.ts:346#const newUserCount = exactListCount(settledCount(newUsersRes), newUserRows)`).
  The safety-filters route measures its total and reasons over every matching log
  (`artifacts/api-server/src/routes/adminCompass.ts:973#const every = await readEveryRow(`,
  `artifacts/api-server/src/routes/adminCompass.ts:978#total: every.data.length`).
- The event moderate route claims, audits, then undoes
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:90#export async function applyEventModeration(`). The claim is
  guarded on each column it writes (`artifacts/api-server/src/lib/eventModerationClaim.ts:101#q = guard(q, c, prior[c]);`),
  and zero rows is a conflict with nothing written
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:113#if (claimed.length === 0)`). The audit row is required
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:169#const r = await opts.writeAudit();`). The undo is guarded
  on this request's own stamp (`artifacts/api-server/src/lib/eventModerationClaim.ts:125#.eq("updated_at", opts.now)`),
  and it removes the activity row this request wrote
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:140#.from("event_activity_log").delete()`). The route still
  writes both audit rows with literal bodies (`artifacts/api-server/src/routes/admin.ts:3058#: sc.from("moderation_actions").insert({ // null: its organizer deleted the account`).
  It answers 409 or a named 500 (`artifacts/api-server/src/routes/admin.ts:3066#if (moveE.outcome === "conflict")`,
  `artifacts/api-server/src/routes/admin.ts:3067#if (moveE.outcome === "failed")`).
- Place-mismatch resolve claims the report first, guarded on the status it read
  (`artifacts/api-server/src/routes/adminPlaceMismatch.ts:137#.eq("status", (report as any).status)`). Zero rows is a
  409 with the post untouched (`artifacts/api-server/src/routes/adminPlaceMismatch.ts:141#if (claimed.length === 0)`).
  A post that cannot be cleared undoes the claim, guarded on this request's stamp
  (`artifacts/api-server/src/routes/adminPlaceMismatch.ts:155#.eq("resolved_at", now)`).
- The trust review queue refuses an unknown status or type by name
  (`artifacts/api-server/src/routes/trust-admin.ts:129#parseVocabularyFilter(req.query.status, "status", TRUST_REVIEW_STATUSES)`,
  `artifacts/api-server/src/lib/moderationCounts.ts:248#export const TRUST_REVIEW_STATUSES`). The vocabularies are the
  columns' CHECK constraints in the 2026-08-19 baseline, and no later migration alters them.

**Tests.** `artifacts/api-server/src/test/adminModerationRemainingSeven.test.ts:254#describe("1. GET /admin/venues/reported`
runs 51 cases on schemaStrictSupabase. It adds a row cap that cuts every list answer as PostgREST's max-rows does,
while `count` stays the whole match. The suite was run red first against the 99fe25cf3 route sources, with the new lib
code in place. 32 cases were red. Two NEW STATE cases were red too: an undo that fails, and an undo that must not
overwrite a later write, which the old order could not reach. 10 controls and 7 units of the new readers and the new
module were green, and every label held. 43 mutants were each applied alone, restored from a repo-relative backup and
checked by sha256. 41 were killed (two by a test that never finished: the guards they remove are what stop a read
from looping). The other two are equivalent: readEveryRow never answers no error with no list, so dropping that second
check changes nothing. Three
existing suites pinned the old shapes and were corrected. adminEventModeration pinned the fail-open as a 200. The
postWrongPlace fake answered an awaited `.update().select()` with no rows. adminCompassAbuseFlagsWindow ran the
dashboard on a double with no `.range`; that file is line-neutral, so its census-compass anchor holds.

What this does not prove: the venue queue's old read cannot run on the double. Its `.gt("discovery_place_reports.count", 0)`
filter is read as a column of discovery_places (42703). Whether PostgREST accepts a filter on an aggregate embed was not
measured. So the old statement's answer is staged as PostgREST would give it under the most charitable reading. The
double compares `null` with `eq` as equal, so the claim's `.is(col, null)` guard for a null column is not proven here.
Nothing here ran against a live PostgREST.

Rows: none move. TV-4a is graded on `moderation_reports` (§35), and none of these surfaces acts on that table. C5 reads
the trust review queue. It stays C; its filter words are now validated as well. No row of this census grades the venue
queue, the place-image queue, the Compass dashboard, the event moderate route's own audit row or place-mismatch resolve.
Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5, honesty 3) — events.state: a moderator's change goes through the transition authority

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**Why it is recorded here.** No census grades the events lifecycle as rows. census-discovery says it grades none of
routes/events.ts's routes; census-trips and census-media declare routes/events.ts graded elsewhere; census-telegraph
watches it only for the shared-rail cancellation notice (T264), which reads `events.state` and does not write it.
This census watches routes/events.ts, routes/admin.ts, lib/eventModerationClaim.ts and
services/appeals/resolveAppeal.ts, and carries every earlier correction to the event moderate route. So the
correction is here.

**What was broken.** lib/eventLifecycle.ts's EVENT_STATE_TRANSITIONS is the one answer to "may this event go from A
to B", and every host route writes through writeEventState, which asks it. Two writers did not ask:
1. PATCH /admin/events/:eventId/moderate put `state` straight into its claim. `cancel` wrote `cancelled` over a
   `completed` event and over an `archived` one. `restore` wrote `open` over every cancelled or archived event,
   including the host's own cancellations, and a moderator-cancelled draft came back published.
2. An approved event appeal wrote `state: "open"` over every state.

A moderator's cancel also told no attendee; the host's cancel pushes "Event cancelled" to the going and maybe RSVPs.

**What changed, with no migration.** The edits to admin.ts, eventModerationClaim.ts (top 175 lines) and
resolveAppeal.ts are line-neutral; new code is appended at the files' ends.
- `cancel` and `remove` are put to decideEventTransition unchanged
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:242#const d = decideEventTransition(ev.state, intent.to);`).
  A refusal is a 409 `invalid_state_transition` with nothing written. An event already in the target state is no state
  change; the action still applies its other columns and is audited.
- `restore` is the one move a host may never make, so it is a moderator-only arrow in the authority
  (`artifacts/api-server/src/lib/eventLifecycle.ts:493#export function decideEventModerationReversal(`). It reverses
  only the newest RECORDED moderation, back to the state that moderation found
  (`artifacts/api-server/src/lib/eventLifecycle.ts:513#return { allowed: true, from: cur, to: from as EventState, moderatorOnly: true };`),
  and only while the event still holds the state the record left it in
  (`artifacts/api-server/src/lib/eventLifecycle.ts:505#recorded.to_state !== cur`). Its targets are derived from
  the table, never restated (`artifacts/api-server/src/lib/eventLifecycle.ts:484#export function eventModerationReversalTargets(`).
  The host's table is unchanged: a host still cannot leave `cancelled` (except to archive) or `archived`.
- Why the newest record is enough: from `cancelled` a host can only archive, and from `archived` nothing moves. So no
  host path leaves one of these states and returns to it. Every moderation-side state change writes a record, so a
  record whose `to_state` is the current state means nothing has moved the event since.
- The record is the moderation's own event_activity_log row. When the state changed, its metadata carries
  `from_state` / `to_state` (`artifacts/api-server/src/lib/eventModerationClaim.ts:162#await opts.writeActivity(stateChangeOf(changes, prior));`).
  It is written in the claim, audit, undo order. The read pages past the row cap and passes over rows that changed
  no state (`artifacts/api-server/src/lib/eventModerationClaim.ts:275#m.from_state !== m.to_state`). event_activity_log.metadata
  is jsonb, and its (event_id, created_at DESC) index serves the read.
- The claim takes `state` only as an allowed decision taken from the state this request read. A raw `state` change
  is refused (`artifacts/api-server/src/lib/eventModerationClaim.ts:209#hasOwnProperty.call(opts.changes, "state")`),
  as is a decision taken from another state (`artifacts/api-server/src/lib/eventModerationClaim.ts:214#d.from !== String(ev.state ?? "")`).
  The claim stays conditional on that state, as writeEventState's UPDATE is.
- The route hands an intent to the authority and patches no state
  (`artifacts/api-server/src/routes/admin.ts:3053#const decidedE = await decideModeratedEventState(sc, ev as ModeratedEventRow, stateIntent);`).
  The answer names the change (`artifacts/api-server/src/routes/admin.ts:3079#state: { from: decidedE.decision.from, to: decidedE.decision.to }`).
- The appeal goes through the same reversal
  (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:427#const r = await reverseModeratedEventOnAppeal(sc,`).
  With no recorded moderation to reverse, the restoration is deferred to a person
  (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:434#return deferRestoration(appeal, r.message);`, and since 2026-12-25 only while something withholds the event).
  The reversal is recorded as `admin_restore` with `via: "appeal"`, and it is undone if that record cannot be written.
- A change to `cancelled` pushes "Event cancelled" to the going and maybe attendees and, since 2026-12-29, to people who have the event ahead of them in the plan of a trip and could open it, as the host's does, only after
  the change and both audit rows stand (`artifacts/api-server/src/lib/eventModerationClaim.ts:174#if (changes.state === "cancelled") notifyAttendeesOfModeratedCancel(sc, req, ev);`).
  Every read it makes is checked and paged. The host-cancel trust charge is not emitted, because a moderator's cancel
  is not the host's act.

**The one exception.** The undo writes `prior` back over the claim
(`artifacts/api-server/src/lib/eventModerationClaim.ts:125#.eq("updated_at", opts.now)`). It is compensation, not a
transition. It runs only when this request's own audit row failed. It is guarded on the values this request wrote and
on its own stamp, so a later writer's change is never undone. No side effect has fired by then.

**Proof.** `artifacts/api-server/src/test/eventModerationStateAuthority.test.ts:280#describe("B. structural`
scans every `.from("events")` chain under src/ (181 chains, 33 writes). Comments and string contents are blanked
first. The only writes that can set `state` are three listed writers that ask the authority (writeEventState, the
start scheduler, the moderation claim), the one exception, and three patches it proves state-free. A fourth writer,
or a state key anywhere else, fails it. No migration or baseline function UPDATEs `events.state`.
The suite has 31 cases. On the 929b2599b sources, with the new tests in place, 24 cases were red and 7 controls were
green. The appeal and moderation route cases run on schemaStrictSupabase
(`artifacts/api-server/src/test/helpers/adminModerationDouble.ts:36#export function installModerationDouble(`).
35 mutants, each applied alone, were restored from a repo-relative backup and checked by sha256. All 35 were
killed. 33 of them are also killed with the structural cases skipped, so no guard rests only on a source-text
assertion. Two of the 35 add a new bypass elsewhere (a state key in admin.ts's hide-content write, a spread in
events.ts's close-rsvps write); the structural scan kills both.
Two existing suites pinned the old behaviour and were corrected:
- appealReversalAffectedRows seeded an event with `state: "removed"`, which is no event_state label; the raw write
  accepted it. Its fake now answers `count` to a read.
- adminModerationRemainingSeven's readEveryRow "fell" case now expects the count-once refusal; see the next correction.

**What this does not prove or change.**
- `restore` still sets visibility `public`, whatever the event's visibility was before the hide. A `friends_only` or
  `circle` event comes back public. An appeal does not restore visibility at all.
- `remove` from a live state tells nobody, as the host's archive tells nobody.
- lib/stateMachines/registry.ts does not list the moderator-only arrows; it did not list the raw writes they replace
  either. Its evidence rule needs the target state written literally in the writer's code, and the reversal's target
  is computed. Registering them needs a decision on the registry's shape.
- A moderated event from before this change has no record, so its restore is refused. Production was not measured.
- The double sorts on one order key, so fixture ids sort as their times do. Nothing here ran against a live PostgREST.

Rows: none move. No row of this census grades `events.state` transitions, the moderate route's state, or an appeal's
event restoration (TRV2-10 is the owner's reversal-policy question about trust effects). Headline unchanged:
90 / 15 / 1 / 2 of 108.

- NOT-GRADED: artifacts/api-server/src/lib/eventLifecycle.ts — the event transition authority, cited for the moderator-only reversal this pass adds to it; no Trust row grades the events lifecycle.

### Correction (2026-10-18, wave 5, honesty 3) — the place-image reports filter, the reportCount read, and a count asked once

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

The "remaining seven" correction listed three more items on these lists and left them.
1. GET /admin/place-images/reports matched `?status=` exactly and unvalidated. A word no report carries answered an
   empty list, and a repeated `?status` reached the filter as an array. It is now validated against the column's CHECK
   vocabulary plus the route's `all`, and anything else is a 400 naming `status`
   (`artifacts/api-server/src/routes/adminPlaceImages.ts:132#parseVocabularyFilter(req.query.status, "status", PLACE_IMAGE_REPORT_STATUS_FILTERS)`,
   `artifacts/api-server/src/lib/moderationCounts.ts:273#export const PLACE_IMAGE_REPORT_STATUSES`). An empty
   `?status=` is the default, `pending`; it had matched the empty string.
2. The place-image queue's reportCount read was not paged. The page bounds its images (at most 100), not their
   reports. place_image_reports has no unique reporter and image key, and POST /places/:id/image-report never
   dedups, so one image's pending reports are unbounded. Past PostgREST's db-max-rows (1000 hosted) the read was cut
   with no sign and reportCount undercounted. It is now paged
   (`artifacts/api-server/src/routes/adminPlaceImages.ts:86#await readEveryRow((from, to, count) => sc`).
3. readEveryRow asked for `count=exact` on every page. The first page now asks, and the count is passed through: no
   later page asks for it or is read for one
   (`artifacts/api-server/src/lib/moderationCounts.ts:196#expected === null ? "exact" : undefined`). Every caller
   passes the count to its select. The cut detection still refuses rather than shortens: a fall shows as the pages
   running out short of the count (`artifacts/api-server/src/lib/moderationCounts.ts:203#if (r!.data.length === 0 && rows.length < c)`).
   One case is stronger than before. A row removed behind the read position shifted a later page past a row, and the
   old per-page count fell by exactly what that page lost, so the old read answered a set missing a live row. Rows
   added mid-read that a later page answers are kept, as before.

**Repoint.** The "remaining seven" correction cited line 201 of lib/moderationCounts.ts as where a fall mid-read
is refused. Line 201 is now the first page's own-count check, so that citation now points at line 203, which holds
the refusal its prose describes. Its words are unchanged.

**Tests.** `artifacts/api-server/src/test/adminModerationListsCountOnce.test.ts:118#describe("2. GET /admin/place-images/reports`
has 19 cases on the same double. On the 929b2599b sources, 13 were red and 6 controls were green. The count is
counted per statement: the venue queue, the place-image reportCount read, each tallied Compass section and the
safety-filter totals each ask once under a 2-row cap.
14 mutants, each applied alone, were restored from a repo-relative backup and checked by sha256. All 14 were
killed. One was killed by a hang: it removes the empty-page refusal, which is also what ends a read that runs
short of its count.
adminModerationRemainingSeven's "one that falls is refused" case pinned the per-page count's message. It now expects
the count-once refusal, on the same line.

Rows: none move. C5 reads the trust review queue and is not touched here. No row of this census grades the
place-image lists or readEveryRow. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — moderator restore never widens an event's visibility

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**Why it is recorded here.** The honesty-3 correction above listed it as not changed: `restore` set visibility `public`
whatever the event held before the hide, and an approved appeal never restored visibility at all. This census
watches the moderate route, lib/eventModerationClaim.ts and services/appeals/resolveAppeal.ts, so the fix is here.
The same pass fixes the host cancel push's attendee read, which that correction also listed (routes/events.ts).

**What was broken (privacy).** `hide` writes visibility `invite_only`; `remove` writes `invite_only` and archives.
`restore` wrote `public` over every event. So:
- a `friends_only` or `circle` event, hidden and then restored, came back public, to every feed and search;
- an event a moderator only cancelled (visibility untouched) came back public on its restore;
- a host's own `invite_only` event came back public;
- an approved appeal of a hidden event left it hidden, and an appeal of a removed event reopened it hidden.

**What changed, with no migration.** The edits to admin.ts, eventModerationClaim.ts (above its appended code) and
resolveAppeal.ts are line-neutral.
- The record. Every action that writes visibility records, on its own event_activity_log row, the value it found and
  the value it wrote: `from_visibility` / `to_visibility`, equal when nothing changed
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:450#{ from_visibility: prior.visibility, to_visibility: changes.visibility }`).
  It goes beside the state record, in the same claim, audit, undo order
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:221#...visibilityRecordOf(changes, prior)`).
  The column is jsonb.
- The route's restore no longer writes a literal
  (`artifacts/api-server/src/routes/admin.ts:3022#// visibility: back ONLY to what the recorded hide / remove found`).
  It asks `decideRestoredEventVisibility` and writes only its decision
  (`artifacts/api-server/src/routes/admin.ts:3054#if (decidedV?.decision) changes.visibility = decidedV.decision.to;`).
  The answer names the change (`artifacts/api-server/src/routes/admin.ts:3079#visibility: { from: decidedV.decision.from, to: decidedV.decision.to }`).
- The reversal. The newest visibility moderation decides, read paged and newest first; a row that changed nothing is
  passed over (`artifacts/api-server/src/lib/eventModerationClaim.ts:481#if (m.from_visibility !== m.to_visibility)`).
  - A recorded hide or remove whose value the event still holds goes back to exactly the value it found
    (`artifacts/api-server/src/lib/eventModerationClaim.ts:499#if (recorded.to === cur) return { kind: "reverse", from: cur, to: recorded.from };`).
  - Nothing to reverse (no moderation changed the visibility, or the newest one is a restore) leaves the visibility
    as it is (`artifacts/api-server/src/lib/eventModerationClaim.ts:497#if (recorded.action === "admin_restore")`).
  - Only an event reading `invite_only`, the one value hide and remove write, can hold a hide to reverse. Any other
    value is the host's own and is not read (`artifacts/api-server/src/lib/eventModerationClaim.ts:518#if (ev.visibility !== EVENT_HIDDEN_VISIBILITY)`).
- No record. A hide or remove whose row does not record what it found (it predates the record) is refused, 409
  `invalid_state_transition`, with nothing written
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:523#if (d.kind === "unknown") return { ok: false, code: "invalid_state_transition"`).
  The prior value cannot be known, and any guess can only widen. So the event keeps `invite_only`. Of
  event_visibility's labels (`artifacts/api-server/baseline/20260819_baseline_structure.sql:189#CREATE TYPE public.event_visibility AS ENUM (`:
  public, friends_only, invite_only) it is the most restrictive. No feed or search reads it (they read `public` and
  `friends_only`), and the public-read policy admits `public` only. The API's `circle` and `trip` are not stored
  (census-discovery §64.10).
- The appeal reverses the same two records through the same deciders
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:379#const vis = await decideRestoredEventVisibility(sc, ev);`,
  `artifacts/api-server/src/lib/eventModerationClaim.ts:385#changes: vis.decision ? { visibility: vis.decision.to } : {}`).
  A hide with no record, or nothing to reverse, is deferred to a person with nothing written
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:381#if (!stateDecision && !vis.decision) {`). A read failure
  holds the appeal (noop). The reversal row carries both records, `via: "appeal"`.

**The host cancel push (routes/events.ts).** getAttendeeRecipients feeds the host's cancel push (POST /events/:id/cancel
and DELETE /events/:id), and also the postpone, details-updated and pinned-update pushes. It read the going and maybe
RSVPs, then their push tokens, unpaged, keeping `data` only.
- Past db-max-rows (1000 hosted) the read was cut, and the attendees past it were never told.
- A failed read became "nobody is going". Nobody was told, and nothing said so.

Both reads now go through readEveryRow, ordered on a unique key
(`../../artifacts/api-server/src/routes/events.ts:841#const rsvps = await readEveryRow((from, to, count) => sc`). The token
read takes chunks of 100 ids. A failed read throws
(`artifacts/api-server/src/routes/events.ts:846#if (rsvps.error || !rsvps.data) throw new Error(`)
into the caller's own catch, which logs it at WARN with the event id. That is the house fan-out convention, the one the circle routes'
logCircleFanoutFailure follows: a failed recipients read raises and is logged. The details-updated push's bare
catch now logs (`artifacts/api-server/src/routes/events.ts:2817#"event-updated push notify failed"`). The host cancel's
log was labelled "admin-cancel"; it now says what it is
(`artifacts/api-server/src/routes/events.ts:5079#"event-cancelled push notify failed"`). The cancel itself is written and
answered exactly as before, and the push stays fire-and-forget.

**Tests.** `artifacts/api-server/src/test/eventModerationVisibilityRestore.test.ts:169#describe("B. PATCH /admin/events/:eventId/moderate — restore never widens"`
has 23 cases on the moderation double: the decision, the route and the appeal. Friends-only and circle events,
hidden then restored, come back friends-only and circle. An event with no record never becomes public. The appeal
does the same.
`artifacts/api-server/src/test/eventAttendeePushRecipients.test.ts:139#describe("A. the host's cancel push reads every going / maybe attendee, past the row cap"`
has 12 cases over the real events router. Under a row cap every attendee is told, and each token read names at
most 100 ids. A failed RSVP or token read is logged at WARN through all five doors, and nobody is told.
On the 6f0eea215 sources, with the new tests in place, 30 cases were red for the stated reasons and 5 controls were
green. 26 mutants, each applied alone, were restored from a repo-relative backup and checked by sha256; all 26 were
killed.
Two existing cases pinned the old behaviour and were corrected on the same line:
- adminEventModeration's audit-failure case for `restore` now expects "nothing was applied". A restore of that
  suite's open, public, unmoderated event changes nothing.
- eventModerationStateAuthority's "removed completed event" case now seeds a remove that recorded its visibility.
  One that did not is refused (above).

**What this does not prove or change.**
- A host may change visibility through PATCH /events/:id, which writes no record. A host who moved a hidden event
  away from `invite_only` and back is not seen, and its restore puts back the host's own value from before the hide.
  Nothing stops a host from un-hiding a moderator-hidden event that way; that is a separate gap.
- A hide or remove from before this change has no record, so its restore is refused. Production was not measured.
- `circle` and `trip` cannot be stored (census-discovery §64.10). The cases prove that a restore puts back whatever
  value was recorded; they do not make those values storable.
- countCommittedAttendees (the host-cancel trust charge) still reads RSVPs unpaged. It decides "at least one", so a
  cut read cannot change its answer.
- Nothing here ran against a live PostgREST.

Rows: none move. No row of this census grades the moderate route's visibility, an appeal's event restoration
(TRV2-10 is the owner's question about trust effects), or the cancel push. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5) — a host cannot undo a moderator's hide

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**Why it is recorded here.** The correction above listed it as not changed: a host could change an event's visibility
through PATCH /events/:id with no guard and no record, so a moderator's hide lasted only until the host undid it. This
census watches the moderate route and lib/eventModerationClaim.ts, so the fix is here. The same pass fixes the event
reads that answered "not found" or "not allowed" when they failed (the two host cancel routes and getEventRole), which
that correction also listed.

**What was broken (safety).**
- `hide` writes visibility `invite_only`; `remove` also archives. The host's PATCH /events/:id wrote any other
  visibility straight back, and recorded nothing. POST /events/:id/link-circle did the same with `setCircleVisibility`.
  A removed (archived) event could be widened the same way.
- A report's hide-content hid an event with a raw update that wrote no event_activity_log row. Nothing could tell
  that the hide held, and no restore could reverse it.
- From `cancelled` the transition authority lets a host archive. Archiving a moderator-cancelled event made the cancel
  irreversible: the restore and the appeal refuse a record the event no longer holds.
- getEventRole discarded both of its reads' errors, so a failed read was "no role": a 403. DELETE /events/:id and
  POST /events/:id/cancel discarded the event read's error, so a failed read was a 404. PATCH's own event read and the
  archive route's read did the same.

**What changed, with no migration.** The edits to routes/events.ts (7139 lines before and after) and routes/admin.ts
(3747 before and after) are line-neutral. lib/eventModerationClaim.ts and lib/eventViewAccess.ts are appended to; their
cited lines are unchanged. lib/http.ts adds one code on its existing lines.
- The hold. While the newest moderation of a column still holds, the host may not write that column: 409
  `event_under_moderation`, with nothing written
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:611#export async function refuseHostWriteUnderModeration(`).
  A moderator's restore or an approved appeal (each writes an `admin_restore` row) releases it. Whether a moderation
  holds is read from the moderation record, never from a column the host can write. The read is paged and newest first
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:587#export async function readEventModerationHold(`).
  - Visibility: the newest admin_hide, admin_remove or admin_restore row decides
    (`artifacts/api-server/src/lib/eventModerationClaim.ts:577#visibility = action === "admin_restore" ? null : action;`).
    A hide that changed nothing (the host had already chosen `invite_only`) still holds; passed over, as the restore's
    reader passes it, it would let the host widen the event the moment after it was hidden. A hide that recorded
    nothing (it predates the record) holds too. The host's own rows are not read.
  - State: the newest recorded moderation state change decides, which is the record the restore reverses
    (`artifacts/api-server/src/lib/eventModerationClaim.ts:580#state = action === "admin_restore" ? null : action;`).
    A cancel or remove holds. Only a cancelled or archived event can be under one, so a write from any other state
    reads nothing (`artifacts/api-server/src/lib/eventModerationClaim.ts:612#const state = write.stateFrom !== null`).
  - A record that cannot be read refuses the write, 503
    (`artifacts/api-server/src/lib/eventModerationClaim.ts:615#if (!read.ok) return { ok: false, code: "degraded_unavailable"`).
- Where it is asked. Every host write of a moderated column asks first:
  - PATCH /events/:id, before its state write and before any other write
    (`artifacts/api-server/src/routes/events.ts:2739#refuseHostWriteUnderModeration(sc, id,`);
  - POST /events/:id/link-circle with `setCircleVisibility`
    (`artifacts/api-server/src/routes/events.ts:6888#refuseHostWriteUnderModeration(sc, id, { visibility: true, stateFrom: null })`);
  - POST /events/:id/archive (`artifacts/api-server/src/routes/events.ts:5300#archHold = await refuseHostWriteUnderModeration(`).
  Every other host write to `events` sets counters, RSVP closure, the chat thread or a cover image, none of them a
  column a moderation sets. Every writeEventState call that can leave `cancelled` is PATCH or archive; syncEventState
  starts only from open, full or waitlist. The new suite's structural section pins both lists.
- The host's own change. On an event that nothing holds, the visibility write is conditional on the visibility the
  host read. Unless the same request wrote state, it is also conditional on the `updated_at` read, which a moderator's
  claim stamps. A hide that lands between the hold read and the write therefore wins, and the host gets 409 `conflict`
  (`artifacts/api-server/src/routes/events.ts:2796#visGuard && (error as any).code === "PGRST116"`).
  The change is recorded: a `visibility_changed` row with from and to
  (`artifacts/api-server/src/routes/events.ts:2798#recordHostVisibilityChange(sc, { eventId: id, actorId: user.id`).
  The restore's reader reads that row as the host's own value since, and never reverses past it
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:496#if (recorded.action === EVENT_HOST_VISIBILITY_ACTIVITY)`).
  This closes the case the correction above stated: a host who moved a hidden event away from `invite_only` and back.
- The report's hide. hide-content's event branch is now the moderate route's hide. It is claimed, recorded
  (`admin_hide`, from and to, `via: "report"`), and undone if the record cannot be written
  (`artifacts/api-server/src/routes/admin.ts:2483#applyEventModeration(sc, req, hEv as ModeratedEventRow`).
- Failed reads. getEventRole now throws EventAccessUnavailableError. The global error handler answers it 503
  `degraded_unavailable`, the device TripAccessUnavailableError uses
  (`artifacts/api-server/src/routes/events.ts:260#throw new EventAccessUnavailableError("events", evErr)`,
  `artifacts/api-server/src/routes/events.ts:268#throw new EventAccessUnavailableError("event_roles", rErr)`).
  The two cancel routes, PATCH and archive answer a failed event read with 503 `degraded_unavailable`, nothing written
  (`artifacts/api-server/src/routes/events.ts:2912#evErr } = await sc.from("events").select("title, state, starts_at")`,
  `artifacts/api-server/src/routes/events.ts:5047#evErr } = await sc.from("events").select("title, state, starts_at")`). An event that is
  not there answers as before. UNCHECKED_READS_ALLOWLIST.json loses getEventRole's two entries, which are fixed.

**Tests.** `artifacts/api-server/src/test/eventHostModerationHold.test.ts:195#describe("B. PATCH /events/:id — a moderator's hide holds the host off"`
is one suite of 42 cases over the real admin and events routers, the real global error handler, and the moderation
double:
- A: the hold, pure;
- B and B2: PATCH and archive, including a hide that changed nothing, an unrecorded hide, a remove, a cancel, a
  release by restore and by an approved appeal, an unreadable record, two races, and a read past the row cap;
- C: link-circle; D: hide-content; E: the failed reads;
- F: the structural lists.
On the cf5a3c6cd sources, with the new suite in place, 33 cases were red for the stated reasons and 9 controls were
green; the label check found 0 violations. 33 mutants, each applied alone, were restored from a repo-relative backup
and checked by sha256; all 33 were killed. No existing case had to change.

**Behaviour changes.**
- PATCH /events/:id (visibility or state), POST /events/:id/link-circle (`setCircleVisibility`) and POST
  /events/:id/archive answer 409 `event_under_moderation` while a moderation of that column holds. A new error code,
  409, in lib/http.ts.
- A host's own visibility change writes a `visibility_changed` activity row. One that loses a race is 409 `conflict`.
- hide-content on an event writes an `admin_hide` row. When that row cannot be written, the hide is undone and the
  answer is 500 `db_error`; it used to stand unrecorded. A failed event read there is 503.
- A failed getEventRole read is 503 on every route that uses it (about 45); it was a 403.

**What this does not prove or change.**
- Every hide or remove from before the visibility record (cf5a3c6cd), which is every one in production today, holds the
  host off, and its restore is refused (the correction above). Such an event stays `invite_only` until a person acts:
  no route releases it. Production was not measured.
- A hide-content on an event from before this change wrote no row, so it does not hold, and the host can still widen it.
- A PATCH that changes state and visibility together is conditional on the visibility read but not on `updated_at`,
  because its own state write stamps that. A hide that changed nothing, landing in that instant, is not seen. When that
  write loses its race, the state change already stands.
- A host may still cancel or archive a hidden event; the hide holds visibility only. A restore of a host-cancelled event
  is refused whole, so that event's hide cannot then be restored by the route either. It stays cancelled and hidden.
- When the host's `visibility_changed` row cannot be written, the failure is logged and the change stands unrecorded.
  No decision rests on that row: the hold reads moderation rows only, and every hide records what it found.
- 41 other event-row reads in routes/events.ts still discard their error, among them publish, postpone and complete.
- `circle` and `trip` cannot be stored (census-discovery §64.10), so link-circle's visibility write still fails there.
- Nothing here ran against a live PostgREST.

Rows: none move. No row of this census grades a host's write of a moderated column, the report's hide, or these reads;
§30.3's "every getEventRole caller grants on a positive role only" still holds. Headline unchanged: 90 / 15 / 1 / 2 of
108.

### Correction (2026-10-18, wave 5) — event reads: a failed read is never not-found, not-allowed or a default

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.***

**What was broken.** supabase-js resolves on a database error, so `const { data: ev } = await …maybeSingle()` and then
`if (!ev) 404` answered "Event not found" for a read that never answered. routes/events.ts held 152 reads that bound
`data` only (checkUncheckedSupabaseReads, judged at every tier: 149 out of its enforced scope, 3 ledgered), and eleven
more places bound the error and then folded it into the negative answer. The correction above named 41 of them; the
whole file is covered here. A read that failed became:
- 404 "Event not found" on publish, postpone, complete, rsvp, join, the drafts, the share-link preview, the detail, the
  reviews, reminders, add-to-trip, telegraph-thread and the rest (49 sites);
- 403 on the participant gates — "you must have a Going RSVP", "only open to circle / trip members", "requires host
  approval", "for verified users only", and a gate's own "temporarily unavailable" sent as `forbidden` (21 sites, plus
  the folds below);
- an event silently missing from a list: an unread friendship, block, eligibility or view-access input dropped it from
  the feed, city, nearby, search, circles, near-trip and following lists;
- a wrong default stated as fact: `myRsvp: null`, `isSaved: false`, `goingCount: 0`, `waitlistCount: 0`, "not checked
  in", `event: null` on an invite;
- a WRITE from nothing: `waitlist_count` stamped 0 over the real queue (waitlist accept, waitlist leave, the ban, block-
  user), `avg_rating` / `review_count` rewritten from no ratings, and a first-event trust bonus (+10, deduped for ~11
  years) awarded to a veteran host whose prior events could not be read;
- at waitlist accept, the worst: the join gate's unread request read as "not approved", and the refusal DELETED the
  user's queue place and offered their seat to the next person.

**The rule, by class.** Every read in the file is now one of three
(`artifacts/api-server/src/routes/events.ts:7517#Every read in this file now falls in one of three classes`):
- (a) an authorization or existence gate — 79 sites and the folds: refused with EventAccessUnavailableError, which the
  global handler answers 503 `degraded_unavailable`, retryable, logged at error. Never 404, never 403, never "allowed",
  and nothing is written after it.
- (b) data the response states as fact — 34 sites: refused the same way (23), or, for a list route's PRIMARY read, 500
  `db_error` as that route's sibling reads already answer (11).
- (c) best-effort side data — 39 sites (names and avatars, ranking signals, push tokens, fire-and-forget fan-out, the
  live-count refresh, the feed's saved flag): it degrades and is LOGGED; it never widens access, never claims success, and never writes a value
  derived from the failed read. An unread recount leaves the stored count alone; the feed serves the stored
  `going_count`, never 0, and an unread saved state as `isSaved: null` (unknown, never false), keeping the feed (lead
  ruling: a bookmark is side data).

**The folds.**
- isBlocked answered "blocked" when `blocks` could not be read. It now reads lib/exclusionSet's three-state pair read
  and refuses (`artifacts/api-server/src/routes/events.ts:355#EventAccessUnavailableError("blocks", pair.reason)`).
- checkEventEligibility (exported; mapSearch, collections, the call gateway and the sweeper ask it too) never throws.
  Its unread staff role and unread block are now `unavailable`, and every `unavailable` refusal carries
  `degraded_unavailable` instead of `forbidden`, so each route that sends `errorCode` answers 503
  (`artifacts/api-server/src/routes/events.ts:755#if (staffErr) return { ok: false, errorCode: "degraded_unavailable"`).
  Its callers outside this file still read `!ok` as "not eligible", as before.
- The six list loops and the detail no longer drop an event, or 404, on an `unavailable` eligibility.
- canViewEvent folds readEventViewAccess's `unavailable` into `false`. It stays exported unchanged for the other surfaces
  that ask it; the four route sites here ask viewableOrThrow
  (`artifacts/api-server/src/routes/events.ts:7534#async function viewableOrThrow(`).
- isTripEventMember, isGoingAttendee and isCircleMember answered "not a member" on an unread row; each now refuses.
- The waitlist join's own trust and age gates sent "temporarily unavailable" as 403; now 503.
- chat/join answered 404 "Event chat not found" when it lost the thread claim and the winning thread could not be read;
  that case is now 503.

**Item 3: a host may cancel a hidden event; the restore no longer sticks on it.** Whether the hold should also stop a
host's own cancel is an open owner ruling (docs/ops/wave5-owner-decisions-20261018.md §2), so the host keeps that power:
a host may always stop their own event, the hide holds visibility only, and cancelling undoes no moderation (a
moderator's cancel already holds the state; a moderator's remove leaves nothing a host can move). The defect was the
restore. It read no recorded moderation state change on the cancelled event — the host made it — and refused WHOLE,
so the hide it could reverse was never reversed: cancelled and hidden for good, the hold never released, by the route
or by an appeal.
- The rule. A restore reverses what a moderation RECORDED. A state that no recorded moderation put there (or that
  something moved since) is the host's: it is KEPT, the answer says why (`stateKept`), and the visibility is still
  reversed. Nothing to reverse at all is refused exactly as before, with the state's own message; an unreadable record
  still refuses
  (`artifacts/api-server/src/lib/eventModerationClaim.ts:252#return keepHostStateOnRestore({ ok: false, code: "invalid_state_transition"`).
  The route and the appeal both take it.
- Why it is safe. It never widens: the visibility part is decideRestoredEventVisibility, unchanged — back to exactly
  what the recorded hide found (a friends-only event comes back friends-only), never past a host's later recorded
  change, refused for a hide that recorded nothing. It never moves the state. It never releases a moderator's STATE
  hold: its `admin_restore` row records no state change, and the hold reads only state changes, so a recorded cancel
  or remove still holds. A moderator's own recorded cancel or remove is reversed exactly as before.
- For the owner: (1) should the hold also stop a host's cancel of a hidden event (today: allowed)? (2) the rule above
  is a restore-semantics change: a restore of a host-cancelled, moderator-hidden event now answers 200 with the hide
  reversed and `stateKept`, where it answered 409.

**What changed, with no migration.** routes/events.ts: 244 lines edited in place and 30 appended, line-neutral (7139 lines before;
the helpers and this rule's comment appended at the foot, so no cited line moves). routes/admin.ts: two lines, line-
neutral. lib/eventModerationClaim.ts: eight lines in place (:228 :237 :252 :338 :373 :377 :382 :389) and an appendix. UNCHECKED_READS_ALLOWLIST.json loses the
three routes/events.ts entries (shrink-only); SILENT_SUPABASE_READS_BASELINE.json loses routes/events.ts S2 (8) and
S4 (2), which check:silent-supabase-reads demanded. Two existing cases pinned the old answers and were updated:
eventAgendaItems (an unread RSVP is now 503, still no items) and eventsFailClosedAuthorization (an unread blocks table
is `unavailable`, still not ok).

**Tests.** `artifacts/api-server/src/test/eventFailedReads.test.ts:311#describe("A. the feed, the city / nearby / search`
is one suite of 134 cases over the real events and admin routers, the real global error handler, and the schema-strict
double with a real `.or()`, `.range()` and read faults: at least one case per route touched (74 routes), each class's
answer, the item-3 restore, checkEventEligibility, and four structural pins (no read in the file ignores its error at
any tier; no route asks canViewEvent; no list loop drops an unavailable verdict; no fold is back). On the 54abd5f2e
sources, 123 cases were red for the stated reasons and 11 controls green; the label check found 0 violations.
118 mutants, each applied alone (backed up at its repo-relative path, restored, sha256-checked), were all killed
by at least one behavioural case, and so were 6 more on the saved-state lines after the lead's ruling. One (the city
list's friendship read) was first killed only by a structural pin; a case was added and it is now killed
behaviourally.

**Behaviour changes.** Every route above answers 503 `degraded_unavailable` (retryable) where it answered 404 / 403 /
an empty or defaulted body on a failed read; the list routes' primary reads answer 500 `db_error`. The feed refuses
when the viewer's RSVP or queue place cannot be read (it used to default them); an unreadable saved state is
`isSaved: null` and the feed is kept. The client's feed item type admits that null, and no client screen reads the
feed's `isSaved` — the events tab draws its bookmarks from GET /events/saved — pinned by
`travel-buddy-standalone/src/services/__tests__/eventsFeedIsSavedUnknown.component.test.ts:38#never becomes a bookmark claim`. A removed attendee whose
event chat could not be read answers `{ ok: true, chatRemoved: false }` (a 503 would invite a retry that offers the
freed seat twice); a ban whose chat could not be read answers 503 "the ban was recorded". Restore: as item 3.

**What this does not prove or change.**
- Capability-flag reads (isFlagEnabled: events_enabled, events_waitlist_enabled, events_chat_enabled) still read an
  unread flag as off; their polarity is check:flag-polarity's, not this file's. events_trust_gates_enabled is already
  three-state.
- lib/publicIdentity nameVisibilitySet and the verified-badge read still fall back to "no name / no badge" without a
  log; both hide, never widen.
- The writes these routes make without reading their result (the unchecked deletes and upserts) are
  check:silent-supabase-writes territory and are unchanged.
- The legacy-hide limits of the correction above stand: a hide from before the record is still refused by restore.
- Nothing here ran against a live PostgREST.

Rows: none move. No row of this census grades these reads; §30.3 ("every getEventRole caller grants on a positive role
only") and §30.6's `unavailable` still hold — an unread input still grants nothing. Headline unchanged: 90 / 15 / 1 / 2
of 108.

### Correction (2026-10-18, wave 5, follow-ups) — a kept state is recorded; an unreadable waitlist flag holds the seat; the promoted person is told

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.** It closes three items the event-reads
correction above left open, after the independent verification pass on c37a4d7e1.*

**A kept state was recorded as a full restore.** A restore that reversed a moderator's hide and kept the host's own
state said so in the route's HTTP answer only. The `admin_restore` activity row (appeal and route), the route's
`event_restore` moderation_actions row and the appeal itself all read as a full restore of an event still cancelled by
its host. Now every one of those records carries `state_kept` in its jsonb metadata, written by `stateKeptRecordOf`
(lib/eventModerationClaim.ts:697), never as `from_state` / `to_state`, so the record releases no moderator's STATE hold
and is never what a later restore reverses. An approved appeal closes as `event_visibility_restored_state_kept`
(services/appeals/resolveAppeal.ts:433); a full restore still closes exactly as `event_restored`. The appellant's
notice (routes/appeals.ts:404-405) no longer says "the action has been reversed" of a cancellation that stands. It says
the event is visible again and its status was not changed, with or without a moderator's note. Its metadata carries
`stateKept` (:410). Tests: `artifacts/api-server/src/test/eventRestoreStateKeptRecord.test.ts`, 17 cases, 9 red on the
old code, 8 controls; 13 mutants, all killed.

**An unreadable waitlist flag gave the freed seat to a walk-in.** `isFlagEnabled` answers false on a read error, so
DELETE /rsvp, POST /leave and DELETE /attendees skipped promotion when `events_waitlist_enabled` could not be read, and
`syncEventState` then reopened the event to walk-ins ahead of the queue: a failed read became a write. Now the three
doors read the flag through `readWaitlistFlagForFreedSeat` (routes/events.ts:7367, on top of the existing four-state
`readFlagState`): on promotes, off and a missing row behave as before, and an unreadable flag promotes nobody and HOLDS
the seat. `syncEventState` takes the hold and leaves the state as it was, logged at warn (routes/events.ts:622). The
leave itself still succeeds.

**A promoted person was told by one push.** A push that found no token, or failed to read one, left the person holding
an offer they never learned of; it lapsed in 24 hours. Promotion now writes a durable in-app notice through the
existing notifications path (`notifyWaitlistOffer`, routes/events.ts:7396) only after the offer is claimed. The notice
expires with the offer and carries no event title. A failed notice never undoes or repeats the offer. The push now
opens the event.

**Silent hides log.** `nameVisibilitySet` (lib/publicIdentity.ts) and `readVerifiedBadges`
(services/identityVerification/verifiedBadges.ts) hid a name or badge on a failed read without a word. They now log
it; their answers are unchanged.

Tests: `eventsWaitlistHeldSeatAndOfferNotice.test.ts` (23) and `identityHideFailureLogs.test.ts` (9), 13 red on the
old code; 15 mutants, all killed. The 41 event, appeal, waitlist and identity suites: 1096 / 1096 on the integrated
tree.

**Still open, stated:** a held seat has no guaranteed release to the queue: the next ordinary state sync opens it to
walk-ins. The sweeper's promotions (lib/eventWaitlistSweeper.ts) still tell nobody and do not read
`events_waitlist_enabled`. With the flag ON, a promotion whose eligibility read or offer write failed still reopens the
seat. Several routes free a seat without promoting anyone: a going → maybe change, PATCH attendee status, a ban,
block-user, and an offer holder leaving the queue. DELETE /attendees promotes even when the removed person was not
going.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5, follow-up B2) — a freed seat goes to the queue on every path; the sweeper tells, and reads its flag

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.** It closes the "Still open" paragraph of
the correction above, and Fable pass 8's C2 and C3.*

**One catch-up step, before any reopen.** `syncEventState` (routes/events.ts:623, in place) now offers a free seat to
the QUEUE before the reopen at :574-581 can give it to walk-ins. Those lines are byte-identical, and
lib/stateMachines/registry.ts still quotes them. The step is `offerFreedSeatToQueue` (routes/events.ts:7461, appended).
It runs only on a pass that could reopen: going < max, state full or waitlist.
- Flag unreadable: the seat is held, logged at warn.
- Flag off or absent: exactly as before.
- Flag on, with a live offer: nothing is written.
- Flag on otherwise: `promoteNextWaitlisted`. Promoted or contended counts as reserved; an empty or stranded queue
  reopens as before; a failed read or write HOLDS the seat (`freedSeatAfterPromotion`, :7318).

One offer is made at a time while an event stays full or waitlisted, so there a capacity raise of N is offered a seat at a time. (Two exceptions since 2026-12-29, with the waitlist flag on: when a request to leave or to remove somebody is repeated after the place is already gone, and when two requests offer a freed place to the same person at the same moment, every place that is still free is offered, also while another offer is live.) (Since 2026-12-29: a full or waitlisted event whose limit is taken away opens first, and with the waitlist flag on the eligible people in its queue are then offered a place one after the other. With the flag on, and when a limit is saved and the event is open afterwards, as many places are offered as are free (`artifacts/api-server/src/routes/events.ts:8521#async function offerEachPlace(`). Such a run stops early when a read or a write fails, and after 500 steps. That no seat is offered twice, also by two passes in the same instant, is certain only where migration 3906 is installed, as the correction on the waitlist race below says. No row verdict changes.) The three
leave doors still make their own offer and pass `"offered"`, so their sync never offers the same seat twice.

Every seat-freeing path is now covered:
- an RSVP from going to maybe;
- PATCH attendee status;
- the ban;
- block-user;
- DELETE /waitlist, which did not sync before;
- PATCH /events/:id `maxAttendees`, which did not sync before;
- a seat held on an earlier pass;
- waitlist accept with several free seats;
- account-deletion cascades, at the next sync.

**DELETE /attendees** reads the removed person's prior status first. A failed read is 503 and removes nothing. It offers
or holds a seat only for a going seat; a removed "maybe" frees none.

**The sweeper** (lib/eventWaitlistSweeper.ts) reads `events_waitlist_enabled` once per pass through `readFlagState`.
- On: promotes as before, and now tells the promoted person through `notifyWaitlistOffer`.
- Off or absent: expires the lapsed offer and promotes nobody (`held` counted).
- Unreadable: the same, plus `unreadable` is counted, so the pass is not clean.

**The verified-badge flag** is read with `readFlagState`. An unknown answer logs a warning; the answer (no badge) is
unchanged.

Tests:
- `artifacts/api-server/src/test/eventsWaitlistFreedSeatToQueue.test.ts`: 44 cases.
- `artifacts/api-server/src/test/verifiedBadgeFlagUnreadableLog.test.ts`: 6 cases.
- HS5 (Fable's C2), added to eventsWaitlistHeldSeatAndOfferNotice.test.ts; it alone kills the surviving mutant M11.
- HS2 now expects no state write. It had pinned the reopen this correction removes.
- The sweeper suite's fixture answers the flag ON. It had no flag rows, so the sweeper now promoted nobody.

Red-first: 36 of 74 fail on the old code (the 35 new cases and HS2). 24 mutants, all killed. The builder's enumerated 33-file set (its handback): 1151 / 1151; the independent verifier's 58 registered suites: 1575 / 1575.

**Still open, stated:**
- Two passes in the same instant can each offer one person for one seat. Waitlist accept's capacity check does NOT stop a double
  seat (corrected 2026-10-18: two accepts in the same instant can both be seated; 3906 closes it, unapplied), and its spot-filled branch then offered the next person a seat that does not exist (closed by B3).
- The accept route's three re-offer branches ignore the flag.
- Join-request approvals and PATCH status `{going}` admit on the live count, without regard to a held or offered seat.
- The sweeper sends an in-app notice, but no push.
- No reconciling sweep exists for a held seat on an event that never syncs again.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5, follow-up B3) — accept re-offers read the flag; approvals respect a reserved seat; the spot-filled loop is gone

*Same branch and tree. Committed on this branch; undeployed. **NO ROW MOVES.** It closes three items of follow-up B2's
"Still open" list above.*

**The spot-filled loop.** When POST /waitlist/accept found the spot already filled, it withdrew the accepter's offer and
re-offered. The accepter keeps their queue position, so the re-offer usually went back to the same person: a new
in-app notice and push on every tap. It now syncs instead (routes/events.ts:3424, in place), and the catch-up offers a
seat only when one is really free. The 403 the accepter gets is unchanged and is now true: the offer is withdrawn, they
keep their place, and nobody is re-offered. The withdraw write used to discard its error, leaving the offer standing
under that same 403; a failed write now answers 503 (`sendSpotFilledOfferStands`, appended at :7344).

**The accept route's three re-offer branches** (expired, visibility-refused, spot-filled) now go through
`syncEventState`'s flag-aware catch-up:
- flag unreadable: the seat is held;
- flag off or absent: nobody is promoted;
- flag on: the queue head is offered only when a seat is really free.
A failed delete of a lapsed row now offers nobody. The sweeper releases that seat once; before, the route and the
sweeper could each offer it.

**Host approvals** (the two join-request approvals, :3609 and :5235, in place) treat the event as full when going ≥ max
or the state is full or waitlist (`freeSeatHeldForQueue`, appended at :7367). A seat held for the queue, or reserved by a
live offer, is no longer given to a host's pick: the requester joins the back of the queue, or answers
`approved_pending_capacity` when the event's own waitlist is off. An open event with room seats them as before.

Tests: `artifacts/api-server/src/test/eventsWaitlistAcceptAndHostSeat.test.ts`, 31 cases, 23 red on the old code;
14 mutants, all killed. 93 event, waitlist and sweeper files: 2724 / 2724.

**Still open, stated:**
- **The two-passes race** has no code-only fix: a guard across two tables in the claim's own statement is beyond
  PostgREST's filters. It needs a database function that locks the event row and counts going plus live offers before
  claiming, which is a migration. Fix 1 bounds it: the second accepter is told the spot was filled, and nobody else is
  offered.
- **PATCH /attendees/:userId/status `{going}`** has no capacity check and no eligibility gate. Whether a host may seat
  someone past capacity, or ahead of the queue, is owner question Q-B3-1. Today's behaviour is pinned as stated, not
  endorsed.
- On an `open` event, an expired or refused offer does not itself offer the next queued person; since 2026-12-29 the hourly sweep does, for every open event that has not begun and still takes answers, while the waitlist flag is on (the catch-up runs only on
  full or waitlist).

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5, waitlist race) — one seat, one offer, one accept, under the event row's lock (3906, unapplied)

*Same branch and tree. Committed on this branch; the migration is unapplied everywhere. **NO ROW MOVES.** It closes, on
the press, the first "Still open" bullet of both follow-up B2 and B3 for the route paths.*

**The race, reproduced.** Two promotion passes in the same instant could each offer one person for one seat, and two
accepts for the last seat could both be seated. B2's sentence that accept's capacity check stops a double seat was wrong
under concurrency, and is corrected above. A test drives the real router on PGlite and forces the worst interleaving:
without 3906, it gets two offers and three going in two seats.

**The fix.** `artifacts/api-server/src/migrations/3906_event_waitlist_seat_under_event_lock.sql` adds two functions:
- `claim_waitlist_seat(p_event_id, p_user_id, p_offer_expires_at)` locks the event row (`FOR NO KEY UPDATE`, which
  serialises every update of the row but not the foreign-key lock an RSVP insert takes). It then counts going RSVPs plus
  live offers against `max_attendees`, and only below that claims the named person's queue row.
- `accept_waitlist_seat(p_event_id, p_user_id)` takes the same lock and seats the person only if a seat is free.

Both are SECURITY INVOKER, with search_path pinned to `pg_catalog`, execute for service_role only, and they refuse to run
outside READ COMMITTED (the house's locked-decision shape: 3415 `trail_propose`, 3977 `trail_review_decide`).

`routes/events.ts` uses them only after a probe has seen them answer. A missing function (PGRST202 / 42883), or an
unclear probe, runs today's statements unchanged. A present function whose call fails holds the seat (claim) or answers
503 (accept), never falling back to the unlocked path, because a lost answer may already have committed. The migration
is order-independent of the 32 files above it; the grep evidence is in the lane's handback.

Tests:
- `artifacts/api-server/src/test/eventsWaitlistSeatLockRace.test.ts` (33 after pass 12);
- `artifacts/api-server/src/test/eventWaitlistSeatLockMigration.test.ts` (24);
- `artifacts/api-server/src/test/db/eventWaitlistSeatLock.db.test.ts` (5, for CI's local-db job; its two lock-wait cases
  need two real sessions, so CI is their first run).

20 of 48 are red on the old routes, and all 24 migration cases are red with 3906 emptied. 35 mutants, all killed. The
unapplied-schema ledger records the probe as fail-soft.

**Pass 12.** The probe's verdict is process-wide, per database URL (events.ts:7505; pinned with clients built by getServiceClient()). A resolved non-envelope is a failed call: before this, it answered 500 after an RSVP was already removed (events.ts:7434; six new cases: three, each for a resolved undefined and a resolved null). The locked accept's `no_seat` is the answer, with no unlocked recount (mutant P5 now killed). The schema-capability memo shared the same per-request lifetime and held every probing client strongly (a leak). It is now per database URL too, with nothing holding a client (`artifacts/api-server/src/test/schemaCapabilityMemoPerUrl.test.ts`, 5 cases, 2 red on the old code).

**On the press,** a promotion with no free seat stops offering anyone. The sweeper's own claim now takes the same lock
(closed on the press; correction below).

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-10-18, wave 5, sweeper lock) — the sweeper's claim takes the same lock (3906, unapplied)

*Same branch and tree. Committed on this branch; the migration is unapplied everywhere. **NO ROW MOVES.** It closes, on
the press, the sweeper half of the waitlist race above.*

**The defect, wider than stated.** The sweeper offered a lapsed offer's seat with its own unlocked UPDATE, which counts
nothing. A route's catch-up treats a lapsed offer as no offer. So a route that had already offered the seat to the queue
head was followed by a sweeper pass that deleted the lapsed row and offered the same seat to the next person. That needs
no concurrency: one after the other gives two offers for one seat too. The tests reproduce it through the real router
and the real sweeper on PGlite, in sequence and in two forced interleavings. Each gives two offers without the lock. With
3906 present but today's sweeper, each still gives two: the route's lock cannot see an unlocked claim.

**The fix.** When 3906 is established, the sweeper claims each pick through `claim_waitlist_seat`, one person per call,
in queue order (`artifacts/api-server/src/lib/eventWaitlistSweeper.ts:395#async function promoteUnderEventLock(`, through
`artifacts/api-server/src/routes/events.ts:7911#export async function claimWaitlistSeatForSweeper(`). It uses the routes' own probe and process-wide memo: a route's verdict serves the sweeper, and the
other way round. Each answer:
- claimed: the person is offered and told (in-app, as before).
- no free seat, or the row was not claimable: nothing is written. This counts as `contended` (neither stranded nor a
  failure), and the next pick is tried.
- the event is gone: stranded.
- a failed call (an error, a lost answer, a throw, a non-envelope): the seat is HELD, and `failed` and `held` count it.
  Nobody further is offered, and the unlocked UPDATE never runs after it.
- a call answering PGRST202 / 42883 ran nothing: that pick and the rest use today's UPDATE.
The flag still decides first:
- off or absent: the offer is expired and nobody is promoted;
- unreadable: the same, and the pass is counted.
With the function absent (production today), the sweeper's statements are byte-identical to before (statement trace
over six scenes). The probe is the only addition: at most once per process per 30 s, shared with the routes.

Tests:
- `artifacts/api-server/src/test/eventsWaitlistSeatLockRace.test.ts`: 58 (25 new, from :703);
- `artifacts/api-server/src/test/eventWaitlistSweeper.test.ts`: 18 (2 new, :444).
23 of the 27 new cases are red on the old sweeper (19 on behaviour alone). The 4 that pass are the three anti-vacuity
cases and one control. 17 mutants, all killed. 66 event, waitlist, scheduler and ledger files: 2051 / 2051 before,
2078 / 2078 after.

**Still open:**
- Admissions that take a seat without the queue count outside the lock (Q-B3-1).
- A seat a failed sweeper claim holds waits for that event's next sync; no reconciling sweep exists (as stated in B2).
- The sweeper's notice is in-app only, with no push (unchanged).

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

3906's own header (lines 70–74) still says the sweeper claims unlocked. It is left as it is, because editing the migration
would change the checksum the production addendum records for its copy.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### 2026-11-05 release evidence reconciliation

HiddenGemService now respects current canonical-place moderation; ThreadSafetySheet exposes existing safety actions through the updated conversation surface. These changes do not ratify Trust scoring, grant identity-provider status, alter sanction policy, supply legal policy/contact details or establish an actual verification/stamp award. The Trust report explicitly preserves 90 C / 15 W / 1 N / 2 X as its historical measurement, not a new production certification.

No row, total, scope-coverage floor or citation threshold is promoted by this reconciliation. The original head_commit remains the measured baseline. Source citations were relocated using unchanged source identity or exact anchors; changed claims are explicitly qualified where reconciled. The named-file acknowledgement ledger records this bounded review. Read the linked release evidence for current implementation and its remaining boundaries.

### November 9 release evidence

Request decisions respect current trip expiry and authorization. Shared media checks the author’s restrictions and original permissions. A recording receipt binds the exact stored upload to one publication and is separate from identity verification, proof of presence, or reputation scoring. Native replay/role checks provide engineering evidence for that limited boundary.

### Correction (2026-12-25) — an approval says what it took back, and an owed event is listed

*No migration and no switch. **NO ROW MOVES.***

**An approval claimed a reversal that did not happen.** PATCH /api/appeals/:id answered `restored: true` and wrote "the
action has been reversed" to the person whenever the reversal was not deferred. That was untrue of a warning, which no
approval takes back, of a member who was never gone, and of a post, highlight, memory, review, trust event, no-show or
trip whose decision was not in force: an UPDATE matches such a row as well. The row is read first now
(`artifacts/api-server/src/services/appeals/resolveAppeal.ts:737#export async function resolveAppeal(`). These approvals answer `restored: false`, owe nothing, and have a
sentence of their own (`artifacts/api-server/src/services/appeals/resolveAppeal.ts:714#export const NOTHING_TAKEN_BACK`). What a reversal writes is unchanged. (corrected 2026-12-30: except for a trip. Its approval writes nothing any more and says that the trip was not changed.)

**An owed event was on no list.** The restoration of an event that is deferred to a person (above) is now in
GET /api/appeals/restorations/pending. The approval and the list ask one judgement
(`artifacts/api-server/src/services/appeals/eventRestoration.ts:77#export function classifyEventRestoration(`), which reads the event as the approval left it. It is owed while a
hide, cancel or remove from before the approval stands without a later restore, or while nothing on record explains why
the event is hidden, cancelled or archived. A restore settles it whenever it is made. An event that no moderator holds
back is no longer deferred: the approval answers `event_not_withheld` and tells the person that there was nothing to restore.

Tests: `artifacts/api-server/src/test/appealRestoreDeferredNotice.test.ts` (what is told) and
`artifacts/api-server/src/test/appealEventRestorationOwed.test.ts` (what is owed). Every defect put back turned one red.

- NOT-GRADED: artifacts/api-server/src/test/appealRestoreDeferredNotice.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/test/appealEventRestorationOwed.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/services/appeals/eventRestoration.ts — what an approved event appeal still owes; no Trust row rests on it.

### Correction (2026-12-25) — an administrator can clear an event that is still owed

*No migration and no switch. **NO ROW MOVES.** Rulings of the owner of the same day.*

**An owed event stayed on the list for good.** Only a restore of the event cleared it. No page could make one, and nothing
could for an event that is deleted, or that was cancelled without a record. An administrator clears it from the appeals page now
(`artifacts/api-server/src/services/appeals/owedEvents.ts`), in one of two ways, and the list offers exactly one of them:

- **Restore**, where a moderator's recorded decision from before the appeal can be taken back. The deciders are those of the
  approval, and the `admin_restore` row clears the entry.
- **Close**, where nothing can be restored. What the administrator found is a row in `moderation_actions`
  (`appeal_restoration_closed`), and that row clears the entry. The event is not touched, so a cancelled one stays cancelled.

Whether an event is owed stays the judgement of the correction above. Closing is refused while a restore is possible. The person is told what came of it; what the administrator wrote stays with
the staff. The list is still derived: nothing is written when a restoration is deferred, and a record that cannot be
written leaves the event owed.

**An approval undid what the appeal was not about.** It reversed the newest decision on record, also one that a moderator
made after the appeal. Such a decision stands now, for the approval and for the restore above alike
(`artifacts/api-server/src/services/appeals/eventRestoration.ts`, `laterDecisionOn`). Nothing is taken back beside it, the
person and the administrator are told, and the entry is closed as above.

Tests: `artifacts/api-server/src/test/appealOwedEventClearing.test.ts` (every kind of owed event) and
`travel-buddy-standalone/app/admin/__tests__/AdminAppeals.component.test.tsx` (what the page offers and says). Every
defect put back turned one red.

- NOT-GRADED: artifacts/api-server/src/test/appealOwedEventClearing.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/services/appeals/owedEvents.ts — how an owed event is cleared; no Trust row rests on it.
- NOT-GRADED: travel-buddy-standalone/app/admin/__tests__/AdminAppeals.component.test.tsx — this correction's own test; no Trust row rests on it.

### 2026-12-24 a lower start after a ban, and an objection that also lifts the limit

The owner decided that somebody who was banned and signs up again begins with a lower trust score (`docs/qualification/returning-after-ban/README.md`). It is switched off with `ban_return_enabled`, and its migration 4422 is installed nowhere. While it is off, no score, event or limit comes from it.

One part works at once. TRV2-10 (b) above says that an upheld objection adds a small positive and reverses nothing. Since this change it also lifts the limit that the dismissed event had brought, by its source event, and the score is worked out again (`undoDismissedEvent` in `services/trust/returningStart.ts`). The rest of the question stays with the owner: what a revoked verification does to its award, and how long evidence about an erased person is kept. So TRV2-10 stays CV.

Rows: none move. Headline unchanged: 90 / 15 / 1 / 2 of 108.

### Correction (2026-12-25) — an appeal about a place at an event can be approved while the RSVP exists

*No migration and no switch. **NO ROW MOVES.***

An approval wrote `attending` to `event_rsvps.status`, whose labels are going, maybe, interested and cant_go. The database
refuses that, so PATCH /api/appeals/:id answered 422 every time the person had an RSVP. The write is gone. The owner decided
on 2026-12-25 that an RSVP which still exists stays as it is, whatever it answers: "going" could overrule the person's own
answer and the capacity of the event. The approval reads the row and answers `event_membership_already_present`
(`artifacts/api-server/src/services/appeals/resolveAppeal.ts:345#return { ok: true, action: "event_membership_already_present" };`): nothing restored, nothing owed, and the person is told that their RSVP
stands. An RSVP that is gone is deferred to a person, as before.

**The row alone does not say what is owed** (2026-12-26). A person who withdrew after the approval looked the same as one
who was removed before it. And a host can change somebody's answer without removing them
(`artifacts/api-server/src/routes/events.ts:5362#router.patch("/events/:id/attendees/:userId/status"`), which looked like the person's own answer. The approval and the
list now read the event's activity log as well (`artifacts/api-server/src/services/appeals/eventPlace.ts:60#export function historyOf(`):

- An answer that a host changed before the approval is owed, until the person answers or it is given back. "Going" owes nothing.
- What became of an RSVP after the approval is no debt. One that was gone at the approval stays owed until there is one again.

For this, every door that ends or changes an RSVP records it, with the answer that was there before. Withdrawing through
DELETE /events/:id/rsvp and a ban through POST /events/:id/roles left no record until now. A record that fails twice is
reported in the server's log. An end that is on no record keeps an appeal on the list, so that a person looks.

Tests: `artifacts/api-server/src/test/appealReversalAffectedRows.test.ts` (what is written),
`artifacts/api-server/src/test/appealRestoreDeferredNotice.test.ts` (what is told),
`artifacts/api-server/src/test/appealRestorePendingQueue.test.ts` and
`artifacts/api-server/src/test/appealEventPlaceOwed.test.ts` (what is owed). Every defect put back turned one red.

- NOT-GRADED: artifacts/api-server/src/test/appealRestorePendingQueue.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/test/appealEventPlaceOwed.test.ts — this correction's own test; no Trust row rests on it.
- NOT-GRADED: artifacts/api-server/src/services/appeals/eventPlace.ts — what an approved appeal about a place at an event still owes; no Trust row rests on it.

## Review of the changed files (2026-12-27): statements that are out of date — NO ROW MOVES

Every file this report counts and that changed since its last review was read against the rows that rest on it.
No verdict and no count changes. The earlier text stays as it was written; the sentences below replace it where they differ.
Nothing was run on a device or in production for this review.

- Line 773. It is no longer true that one of the two screens shows a blank label whichever level the server writes: the safety page now also names the two identity-check levels, so a finished identity check has a label on both screens. Only a platform level such as Trusted Traveler still has no label on the verification screen, and whether both vocabularies should share one column is still open (D-LEVEL-VOCAB).
- Line 3864. TV-4a (2026-12-27): the code now reads a snapshot for thirteen kinds of reported content, not nine; story, highlight, memory and shared moment were added. No numbered migration lets the database store a report of these four kinds yet, so the server answers such a report as temporarily unavailable and stores nothing; the row stays W.
- Line 4201. The committed production schema captures from 2026-10-24 on already contain what migrations 3705 and 3994 create, so the statements that neither is applied are out of date. The capture flag was still off in the last capture (2026-11-14), so TV-4a stays W.
- Line 4467. TV-4a (2026-12-27): it is no longer true that reported comments, messages and listings have no removal route. An administrator can now remove a reported post, comment, message, media item or event, or suspend a reported listing, with an audit record linked to the report (`artifacts/api-server/src/routes/reportedContentRemoval.ts`, migration 4004), and the committed production schema capture of 2026-11-09 already lists its database function; the row stays W because the capture flag is still held off by D-38b and D-39.
- Line 4778. The Discovery community list now also leaves out places whose submitter is suspended or banned, so it is no longer true that no other list reads bans and suspensions. The review lists still check only whether the reviewer's account is active.

## Review of the changed files (2026-12-28): statements that are out of date — NO ROW MOVES

Every file this report counts and that the repairs of December 28 changed was read against the rows that rest on it.
No verdict and no count changes. The earlier text stays as it was written; the sentences below replace it where they differ.
Nothing was run on a device or on a hosted database for this review.

- Line 6038. Every door that ends an RSVP, or lets a host change one, records it. When a host removes or bans somebody or sets another answer, the record also names the answer that was there before, if it could be read; an approved join request is recorded as an approval, without the earlier answer; when a person withdraws, the record says only that they left. Withdrawing (DELETE /events/:id/rsvp, POST /events/:id/leave) and leaving the queue now go through `artifacts/api-server/src/routes/events.ts:3846#async function leaveEvent(`. Where migration 4470 is installed, the place and its record change in one step (`artifacts/api-server/src/migrations/4470_meetup_confirm_and_invite_link.sql:286#CREATE OR REPLACE FUNCTION public.leave_event(`), so when the record cannot be written the person has not left and the request is refused; the seat or queue place that an approval gives is recorded in one step in the same way. Only without those functions, and when a host removes or bans somebody or sets another answer, does a record that fails twice leave the change standing and a line in the server's log (`artifacts/api-server/src/routes/events.ts:8270#async function recordPlaceChange(`).
- Line 3261. The two join-request approvals now share one write of the count (`artifacts/api-server/src/routes/events.ts:5562#if (going !== null) await sc.from("events").update({ going_count: going })`), so eight such writes stand in the routes, not nine, and two more in shared helpers (`artifacts/api-server/src/routes/events.ts:523#if ((ev as any).going_count !== going)`, `artifacts/api-server/src/routes/events.ts:532#going !== null && (ev as any).going_count !== going`); every one is still made only from a count that was read.
- Line 5935 (also 5850 and 3265). Where migration 4337 is installed, an admission that takes a seat without the queue no longer counts outside the lock. The database checks every new going RSVP under the event's lock (`artifacts/api-server/src/migrations/4337_event_admission.sql:80#CREATE TRIGGER event_admission_seat`) and refuses one past capacity, counting live offers as taken seats (corrected 2026-12-30: except for somebody who takes up their own live offer, for whom only the going answers count) (`artifacts/api-server/src/migrations/4357_event_offer_holder_seat.sql:71#RAISE EXCEPTION 'Seat unavailable'`), or one without a live offer while the event is full or has a queue (`artifacts/api-server/src/migrations/4357_event_offer_holder_seat.sql:53#RAISE EXCEPTION 'No current offer'`). This also binds an approval, an accepted invite and a host who sets somebody to going. No row verdict changes.
- Line 5937. The sweeper now also sends a push for each offer it makes, after the in-app notices for that event's offers have been attempted (`artifacts/api-server/src/lib/eventWaitlistSweeper.ts:422#await pushWaitlistOffer(sc, eventId, userId, logger, offerExpiresAt)`, tested in `artifacts/api-server/src/test/eventsWaitlistSeatLockRace.test.ts:727#the sweeper pushes the offer it makes`), so the open point about a missing push, here and on line 5812, is closed. No row verdict changes.
- Line 1994. `routes/requests.ts` no longer uses `lib/gateAge.ts` itself: accepting a circle invitation goes through `artifacts/api-server/src/routes/requests.ts:476#const refused = await acceptCircleInvite(`, and the age limit is checked in `artifacts/api-server/src/lib/circleAge.ts:41#const age = gateAgeFrom(dob, ageSignal);`, so a verified minor is still refused by a circle whose owner has switched an age limit on. Eleven modules outside the tests now import `lib/gateAge.ts`: `routes/events.ts`, `routes/meetups.ts`, `routes/profile.ts`, `routes/mediaFeed.ts`, `routes/discovery.ts`, `routes/wall.ts`, `routes/roamOutings.ts`, `lib/circleAge.ts`, `services/media/MediaProjectionService.ts`, `compass/CompassTools.ts` and `compass/CompassSocialEngine.ts`. TV-5b stays W.

## Source review, 29 December 2026

The host visibility guard can exclude a state that changed while a decision was pending. Events that have started refuse new RSVPs. A repeated invitation response can return before any newer pending request is closed. See `artifacts/api-server/src/lib/eventModerationClaim.ts:627#if (g.notState)`, `artifacts/api-server/src/routes/events.ts:8396#const ALREADY_STARTED =` and `artifacts/api-server/src/routes/requests.ts:597#if (r.duplicate)`.

With migration 4485 the server can store the Buddy application decision, page change and decision record together. A self-paused page stays closed. Resuming a city respects its earlier stage and checks readiness or the override reason before opening to everyone. Neither decision alone authorizes a booking. See `artifacts/api-server/src/routes/rentABuddy.ts:10663#callDecision(client, "rab_decide_application"` and `artifacts/api-server/src/routes/rentABuddyRollout.ts:1561#function whereToResume`.

## Buddy decision review, 30 December 2026

On original 4485, the server returns a retryable HTTP 503 before writing a changed note on the same decision. It also defers a page status repair when an approval or rejection has a review time but no audit record. Deferring the note preserves the reviewer and review time so the old approval cannot earn trust again. Deferring the repair keeps a missing notice recoverable after a lost response. New decisions and ordinary retries with identical notes can proceed. The isolated companion advertises support for these writes in the state the database checks. See `artifacts/api-server/src/routes/rentABuddy.ts:10659#if (needsNoticeUpgrade`, `artifacts/api-server/src/routes/rentABuddy.ts:10691#function needsNoticeUpgrade` and `artifacts/api-server/src/routes/rentABuddy.ts:10663#const held = await callDecision`.

## Joined source review, 30 December 2026

TRV2-03 still requires human review. The administrative scan refreshes the list of released scopes for each subject and can create a safety candidate. It has no authority to impose a restriction.

TRV2-08 retains its confirmation check. Refreshing live evidence for Ask or a stored tool response leaves the restriction decision and trust event rules intact. See `artifacts/api-server/src/routes/adminSafetyCandidates.ts:135#forgetReleasedScopes()`, `artifacts/api-server/src/routes/compass.ts:2463#await checkCompassActionRestriction` and `artifacts/api-server/src/compass/CompassTools.ts:2476#forgetReleasedScopes()`.


### Buddy eligibility and availability · December 30

- Line 1994, for TV-5b. Since 2026-12-30 Rent a Buddy asks `lib/gateAge.ts` as well, and no longer only the result of an identity check: whoever is under 18 by that result or by the date of birth on record (`artifacts/api-server/src/lib/gateAge.ts:275#export function isKnownMinor`) can neither book or post a request (`artifacts/api-server/src/routes/rentABuddy.ts:1742#export async function refuseKnownMinorTraveler`) nor apply, be approved or be reactivated as a Buddy (`artifacts/api-server/src/routes/rentABuddy.ts:10796#export async function refuseMinorAsBuddy`). An unknown date of birth refuses nobody; staff see that it is not known. No verdict moves in this review.

## Source review, 30 December 2026

**C17.** The API now refuses new requests during shutdown and tracks a maintenance tick already in progress. The tick still calls `expireOldRestrictions` and records sweep failures. Shutdown adds no guarantee that a sweep will finish before the deadline. See `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:919#apiShutdown.job` and `artifacts/api-server/src/lib/trustMaintenanceScheduler.ts:679#await expireOldRestrictions(db)`.

**TRV2-08.** Compass Ask, its tools and the administrative safety scan now clear cached releases before reading live evidence. This changes which claims can support an answer or a report. The proposal restriction check remains at `artifacts/api-server/src/routes/compass.ts:2463#await checkCompassActionRestriction`. The Trips and Requests routes now track chat membership and host notification work after acceptance. They leave the admission checks in place.

With the original 4485 procedures, a changed note on an existing decision or a page repair with a review time but no decision record can return a retryable 503 before any write. The route checks the notice capability again on retry at `artifacts/api-server/src/routes/rentABuddy.ts:10659#if (needsNoticeUpgrade(state, press, step))`. That protects the original review time. It leaves booking restrictions, verification and the Buddy’s own pause intact. No grade changes.

The native trip recovery test now evaluates dispatch and departure at the reviewed plan’s time. The event read-fault cases in the same file at `artifacts/api-server/src/test/eventFailedReads.test.ts:311#describe("A. the feed, the city / nearby / search` are unchanged. This test adjustment leaves the historical Trust grades unchanged.

The embedded event-menu test keeps the API and database at the same simulated pre-departure time from receipt issuance through the funding decision. It checks that both timestamps match on Pulse and Trip Plan and still rejects an expired proposal. Production expiry rules and access checks are unchanged.

## Review of the changed files (2026-12-31): NO ROW MOVES; TV-5a stays `W` with a new reason

Forty-nine counted files changed, most of them with the December 2026 redesign. Each was read from its last reviewed version to today and compared with the rows that rest on it.
The earlier text stays as it was written; the sentences below replace it where they differ. Everything was judged from the code. Nothing was run on a device or on a hosted database for this review.

### The row with a new reason

| id | was | now | why |
|---|---|---|---|
| TV-5a | W | **W** | The plan asks for a Safety Center with links to six things. Line 1260 waited for two of them, and both are there now: community guidelines (`travel-buddy-standalone/app/profile/edit/safety.tsx:170#router.push('/settings/community-guidelines')`), with a page of their own since 2026-11-05, and SOS (`travel-buddy-standalone/app/profile/edit/safety.tsx:175#title="SOS"`). Verification status (`travel-buddy-standalone/app/profile/edit/safety.tsx:98#title="Verification status"`), blocked users (`travel-buddy-standalone/app/profile/edit/safety.tsx:124#title="Blocked Users"`) and the reports somebody made (`travel-buddy-standalone/app/profile/edit/safety.tsx:148#title="Your Reports"`) are there as before. This replaces "neither appears on the screen" in line 737 and "no community-guidelines surface at all" in line 1260. The sixth link does not lead to Safe Return. The entry with that name opens the page for location (`travel-buddy-standalone/app/profile/edit/safety.tsx:191#router.push('/profile/edit/location' as any)`), which holds one switch for it. The switch is saved, and no code was found that acts on it. The timer and its history are on the page `/safety-history`, which the Settings open and this page does not. Line 737 had accepted the link to the location page; read on its own, a link to Safe Return has to reach it. Two limits stay beside that: SOS opens the help sheet without a country or a trip (`travel-buddy-standalone/app/profile/edit/safety.tsx:195#<EmergencyHelpSheet visible onClose`), so it never shows a number there, and the proof on a device that line 4595 names is still missing. **What closes it:** Safe Return on this page opens the page with the timer. This review first moved the row to `C`; a second check on the same day took that back. |

### Headline, restated from the rows

| bucket | 2026-10-17 | 2026-12-31 |
|---|---:|---:|
| BUILT-AND-CORRECT | 90 | **90** |
| BUILT-BUT-WRONG | 15 | **15** |
| NOT-BUILT | 1 | **1** |
| CANNOT-VERIFY | 2 | **2** |

90 + 15 + 1 + 2 = 108. CONSTRUCTED 105 / 108 = 97.2 %, CORRECT 90 / 108 = 83.3 %, both unchanged.

### Statements that are out of date, verdicts unmoved

- Lines 4262 and 4284. The badge is no longer teal and gold. It is a shield with an outline of ink, filled white for an ID check and orange for ID and selfie (`travel-buddy-standalone/src/components/trust/VerifiedBadge.tsx:41#id: brand.paper,`, `travel-buddy-standalone/src/components/trust/VerifiedBadge.tsx:42#id_selfie: brand.orange,`). It still comes from `identityBadge` only, and a tap still shows what was checked. The plan names teal and gold, so this is a second reason why TV-0e stays W, beside the flag and migration 2870. The owner has to accept the new colours, or the old ones have to return.
- Lines 4584, 4614 and 4631. For TV-2c there is code work left. `TravelerRow` passes the badge on, but no screen draws `TravelerRow`. The cards of travelers that people see show the older verified mark (`travel-buddy-standalone/src/components/compass/CompassTravelerRow.tsx:204#<VerifiedStamp size="md" />`). Since the redesign the Buddy pages draw a Buddy as a tile or a pass, where the badge stands outside the identity link, or as a row in a list, which shows no identity badge. Only the card of a Buddy on the marketplace and on the event page has the badge inside the link (`travel-buddy-standalone/src/components/BuddyCard.tsx:127#<UserIdentityLink groupIdentityText`). TV-2c stays W.
- Line 4619. The badge is 17 points on a review and 14 on the list of attendees (`travel-buddy-standalone/src/components/ReviewsSection.tsx:85#<VerifiedBadge badge={review.reviewer.identityBadge} size={17} />`, `travel-buddy-standalone/src/components/events/EventAttendancePanel.tsx:119#<VerifiedBadge badge={r.identityBadge} size={14} />`). No row asks for a size.
- Line 3407. The headings now read "What we never store", "What we keep" and "Get verified" (`travel-buddy-standalone/app/profile/verification.tsx:302#title="What we never store"`, `travel-buddy-standalone/app/profile/verification.tsx:310#title="What we keep"`, `travel-buddy-standalone/app/profile/verification.tsx:243#title="Get verified"`). The order is the same. TV-2b stays C.

## Review of pull request 867 (2026-12-31): statements that are out of date — NO ROW MOVES

Pull request 867 makes what an administrator sets on the user moderation page hold until an administrator lifts it: a private profile, hidden posts, a cleared bio and restricted messaging. Six counted files changed with it. Each was read from the version of the review above to today and compared with the rows that rest on it.
The earlier text stays as it was written; the sentences below replace it where they differ. Everything was judged from the code and its tests. Nothing was run on a device or on a hosted database for this review.

Headline unchanged: 90 BUILT-AND-CORRECT, 15 BUILT-BUT-WRONG, 1 NOT-BUILT, 2 CANNOT-VERIFY of 108.

### Statements that are out of date, verdicts unmoved

- Line 152 (C6). `applyRestriction` has three callers outside the tests, not one. "Restrict messaging" on the moderation page is the new one, and it runs only after the check for an administrator (`artifacts/api-server/src/routes/admin.ts:3979#await applyRestriction(sc, { userId, restrictionType: "messaging", reason: BY_USER_MODERATION })`). The other is older than 867: since 24 December the check for accounts that return after a ban sets limits while the team looks (`artifacts/api-server/src/services/trust/returningStart.ts:55#await applyRestriction(db, { userId, restrictionType, reason: RETURNING })`). No administrator starts that one, and it is switched off with `ban_return_enabled`. Neither of the two bans anybody. C6 stays C.
- Line 190. The Trust page for administrators is no longer the only writer. The moderation page sets and lifts the messaging restriction, an upheld appeal lifts one, and the check for returning accounts sets and lifts its own. How many rows production holds was not read again.
- Lines 782 and 2356 (TRV2-09). Outside the tests there are one `insert` and six `update`s on `trust_restrictions`, not three. One of them is new with 867 (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:615#export async function liftModerationMessaging(`). It sets `lifted_at` and `lifted_by` only, on rows that are not lifted yet, and only for this person, this type and the reason of the moderation page, so it ends no other restriction (`artifacts/api-server/src/test/telegraphRestrictionSendGate.test.ts:1195#lifting ends only what was set here`). `expires_at` is still written by the `insert` alone. TRV2-09 stays C.
- Line 111 (A12). "Restrict messaging" used to store only who may write to the person, and no way to send a message asks for that. It now sets the `messaging` restriction, which the server checks where a conversation begins (`artifacts/api-server/src/test/telegraphRestrictionSendGate.test.ts:1156#a first message is refused until it is lifted, a reply never`). A12 stays C.
- Line 411 (C15). `routes/admin.ts` still names no Trust table in executable code. It goes through the service. C15 stays C.
- Line 4340. The new route that lifts these restrictions takes a reason and no report, like `/restore` (`artifacts/api-server/src/routes/admin.ts:3956#router.post("/admin/users/:userId/lift-profile-restrictions"`). The routes named there still take one. TV-4a stays W.
- Line 4157 (TV-4b). A messaging restriction from the moderation page is in the list that the restricted person sees, and can be appealed (`artifacts/api-server/src/test/telegraphRestrictionSendGate.test.ts:1183#it is stored once, without the administrator's words, and can be appealed`). When the appeal is upheld, the hold on the setting ends with it (`artifacts/api-server/src/services/trust/TrustRestrictionService.ts:625#export async function moderationMessagingEnded(`). The reasons named there stand, and TV-4b stays W.

The passages of `routes/profile.ts` that this census cites, on age, the verified mark and translation, did not change.

## Privacy information before sign-in, 2 January 2027

TV-7c remains **W**. The identity-check explanation is accessible from sign-in, Edit & Settings and
Settings. A configured policy link changes the entry text. Without it, readers still see what Rumazi
keeps, the order of the deletion requests and which failed or expired checks the 90-day cleanup targets.
The page offers configured public support and deletion links before sign-in. It reserves personal
settings for signed-in readers.

The public policy page still carries its draft notice, and its new text and the public support and deletion
pages are not in this version. The component tests use example destinations. None of this establishes
publication of an approved policy containing the identity-check disclosure.
