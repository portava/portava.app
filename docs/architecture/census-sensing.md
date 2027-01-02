# Census — Sensing + World / Experience Intelligence (v1.0, Sept 2026)
> **2026-11-05 release status:** The grades and percentages below are historical, not a newly measured current architecture percentage. PR822 changes are recorded in [completion-20261105.md](../sensing/completion-20261105.md); named-path reconciliation preserves the prior grades without certifying the new release against every requirement.
> ## CORRECTION HEADER — added 2026-09-07 after independent re-measurement
>
> A later pass queried both databases and re-derived this census. 127 is
> internally consistent (per-section counts sum to 127 and every S-id range
> matches its section) and there is no section miscount. Several other things
> below are wrong; the body is unedited and these take precedence.
>
> **This census was already STALE when it was committed.** It records
> `lib/sensingAnonStore.ts` as "absent from the worktree". The store landed at
> 06:55:03 (`e7769a45`); this census was committed at 06:57:22 — two minutes
> later, and its own commit amended that store's tripwire test. S18 was BUILT,
> not NOT-BUILT.
>
> **Production readings that are wrong.** This census says "Database: not
> queried" and inherited its facts from a brief.
> - There is no flag named `intel_retention`. `intel_retention_sweep_enabled`
>   is **TRUE in production**; `intel_contribution_retention_enabled` is FALSE
>   but PRESENT; `intel_coverage` is present-and-false, not absent.
> - Not three intel flags are TRUE in production but **eight**:
>   capture_quick_signal, claim_projection_crowd, limited_live,
>   live_label_crowd, missions, retention_sweep_enabled, rewards,
>   trail_followup.
> - Because `intel_limited_live` and `intel_live_label_crowd` are ON while
>   `intel_live_promoted_scopes` has 0 rows and no writer, `liveClaimRead.ts:317`
>   returns `[]` for every subject in production.
> - Production has **no `schema_migration_ledger` table at all**.
>
> **S39 cites the wrong object.** `presence/domain/types.ts:88
> PresenceObservation` is one device's *identifiable* raw observation
> (sessionId, subjectEphemeralId, point) — the opposite of §19's aggregate. A
> name collision, not evidence.
>
> **Attribution: 0.0 % is right for the store and wrong for the tree.** By
> dating, PR #475 landed at 01:32 UTC, five hours BEFORE the spec entered the
> tree at 06:34 UTC, so the store implements an owner ruling rather than the
> document. But `LiveForYouService.ts:117` and
> `wallProjection.ts:136-164,214,307-314,502-508` cite "Sensing §108 / §5.1 /
> §2" and were committed at 08:15 UTC — spec-attributable work this census
> predates.
>
> > **RESTATED 2026-09-14 — the two halves of this paragraph have different standing.**
> > The SECOND half is positive evidence and stands: those files name the Sensing spec and
> > its sections in their own text, so they are attributable to this spec. The FIRST half is
> > the ruled-out inference — a five-hour gap between a PR landing and the spec file being
> > committed says nothing about what the PR's author was working from, because a spec can be
> > read long before it is uploaded. Record PR #475's store as **attribution unknown**, not
> > as "an owner ruling rather than the document". What would settle it: a section citation in
> > `sensingAnonStore.ts`, or the owner ruling itself naming what it was derived from.
> > See `docs/architecture/attribution-method.md`.
>
> **CORRECTION TO A CLAIM MADE FROM THIS CENSUS, not to the census itself.**
> On its strength I told the owner that Sensing cannot reach 100 % because S17
> (TLS in transit / at rest) is a deployment fact no code can close. The
> conclusion holds; the reason was wrong and it was the least important cap.
> S17 is HALF code-answerable — `app.ts:27` `helmet()` sets HSTS, and the
> store's at-rest control is application-level (peppered HMAC tokens, the
> device secret never stored). What actually caps Sensing is
> **`intel_observations.actor_id NOT NULL REFERENCES profiles(id)`**
> (`2130:142`), which is what S19/S118/S125 run into.
>
> I also said 11 steps need owner decisions. **Eight do.** Pepper provisioning
> is no longer a decision — `e7769a45` made a dedicated pepper mandatory in
> code, so it is an ops task. "Enabling any flag" has no object: no sensing flag
> exists, and the tripwire asserts none was invented. The abuse budget is half
> engineering — per-credential replay is code (§4.3 names it) and is now built;
> only the per-device rate budget and its key remain a decision.
>
> **`sensing-s0-reuse-map.md` does not summarise itself correctly.** Its own
> table marks **five** contracts truly missing, not four — the summary omits
> `ExperienceSession` — so the split is 5 missing / 6 reusable / 1 blocked, not
> 4 / 5 / 3. Two of its mappings are also wrong: `PresenceObservation → EXTEND
> intel_observations` points at the very table whose `actor_id` FK is the
> blocker, and `CrowdState → REUSE crowdFlowProducer` contradicts this census's
> own S40.
>
> **Recomputed after the completion pass: CORRECT 78/127 = 61.4 %** (was
> 51.2 %), CONSTRUCTED 110/127 = 86.6 %, spec-attributable 12/127 = **9.4 %**
> (was 0.0 %). Under a strict reading where callerless contracts do not count:
> 74/127 = 58.3 %. **Realised in production: still 0.0 %** — there is no sensing
> table, no route, and the pepper without which every write refuses is optional
> at boot.


*Measured against the repository at branch `claude/portava-continuation-uqta94`, HEAD `0177f0be`,
on 2026-09-07. Specification: `docs/specs/Portava_Sensing_World_Experience_Intelligence_Upgrade_Architecture_v1.txt`.*

**The .txt and the .docx are byte-identical after whitespace normalisation** (extracted
`word/document.xml`, stripped tags, compared line-by-line: `IDENTICAL`). Nothing in this census
rests on a transcription difference, and the .docx authority clause never had to be exercised.

Paths are relative to `artifacts/api-server/` unless prefixed `travel-buddy-standalone/`,
`docs/` or `pr/475:`.

---

## Declaration

| Field | Value |
|---|---|
| `head_commit` | `1fe72289b` — RE-DECLARED 2026-09-15 at the squash merge of PR #482, replacing `42aeac38`. **This census is a different case from the other ten re-declared in the same pass.** `42aeac38` was a VALID ancestor of `main`, not an orphan; this census was not broken by the squash. It was STALE in the ordinary way — counted files had changed since `42aeac38` — and that staleness was covered by an entry in CENSUS_STALENESS_ACKNOWLEDGED.json whose per-file argument is preserved under `retired`. That entry was retired in this pass because the squash spent every acknowledgement in the file at once, so the re-declaration now does its job: at `1fe72289b` zero counted files have changed. Nothing was re-measured and NO verdict moves. The prior declaration follows. — DECLARED 2026-09-11. It **starts a clock; it does not certify a past.** Read the next row before quoting it. |
| **What that declaration does and does not say** | `42aeac38` is #476's squash — the commit where this document itself reached `main`. Its verdicts were taken at a pre-squash working tree that **exists nowhere**: verified against FULL history (`git fetch --unshallow`, 4,300 commits, then `git cat-file -e`), not assumed — a shallow clone had made every such commit look unresolvable for the wrong reason. So nobody can diff that tree against `42aeac38`, and this declaration **does not claim that interval was empty**. What it claims is mechanically checked: `git diff --name-only 42aeac38..HEAD` over the paths in `CENSUS_SCOPE` returns **0 files**, and from here any change to one of them ages this census. Before it, `check:census-freshness` reported this document as CANNOT BE CHECKED — the weakest of the three states, not the safest. FRESH means *no counted file has moved since `42aeac38`*; it does **not** mean the rows were re-read, and none has been. Declared by the Trips lane while recounting the sibling census; if this lane disagrees, reverting costs only the check. |
| **Note specific to this census** | This document's own CORRECTION HEADER records that it was **already stale when it was committed** — `lib/sensingAnonStore.ts` landed two minutes before it. That file is the first path in this census's scope, so the very defect the header describes by hand is now the one a machine would catch. |
| **§1 (2026-09-12, the Sensing lane)** | The first pass that re-derived rows against the code. `head_commit` stays `42aeac38`: a commit on `claude/sensing-lane` would be an ancestor of nothing once squashed (handoff §0, trap 1), so the files §1 added and the one counted file that changed are acknowledged in `CENSUS_STALENESS_ACKNOWLEDGED.json` against `42aeac38`, per file, and the scope was widened from 85 to the files §1 cites. FRESH after this still means *no counted file has moved since `42aeac38`* — and, for the twenty-eight rows §1 names, that they were re-read on 2026-09-12. |

---

## Headline

| Measure | Value |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **113** |
| BUILT-BUT-WRONG | **13** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **126 / 127 = 99.2 %** |
| **CORRECT%** (raw) = C/127 | **113 / 127 = 89.0 %** |

> **RE-AUDITED 2026-09-26, §27: every non-C row checked against its acceptance criterion; none moves, so the figures above stand.** **HEADLINE RESTATED 2026-09-26 (§26: S21, S28, S29, S42, S51 and S52 moved to C on the client build and 3312 — C 113 / W 13 / N 0 / X 1, CORRECT% 89.0 %; every C added this pass is deployment-capped and says so), earlier the same day (§25: S3 and S106 W→C; C 107 / W 17 / N 2 / X 1, CORRECT% 84.3 %) AND 2026-09-16 FROM THE ROWS, not the other way round.** Before §25 it read C 105 / W 19 from §24; before §24, C 103 / W 21 from §11. Earlier, it read
> C 98 / W 26 until §11 moved S20, S25, S30, S33 and S35 from W to BC on the owner's
> Option B posture decision. `check:census-integrity` caught the drift the moment it
> appeared — *"a headline that stopped describing the table underneath it"* — which is
> the failure mode that check exists to make harder, and four of thirteen censuses
> already carry a correction header for having missed it. CONSTRUCTED% is unchanged
> because C+W is unchanged: these five rows moved WITHIN the built population, they
> were not newly built. **81.1 % correct is not a claim that Sensing observes
> anything** — §11's closing list names the four things that still block it, three of
> which are not code.
| **CORRECT% (spec-attributable)** | **UNSUPPORTED — see the note below; read the body's figures instead** |

> **ATTRIBUTION ROW WITHDRAWN 2026-09-14 — it had no method and it was arithmetically the
> wrong column.** This row read **"26 of the 98 — 20.5 %"**. Nothing in this document derives
> it: 26 is the BUILT-BUT-WRONG count and 26/127 = 20.5 % is the CONSTRUCTED–CORRECT distance
> that §8 names in its own title (*"why the 26 BUILT-BUT-WRONG rows are wrong"*, and again at
> §9.4: *"the distance still 20.5 points and still the W column"*). It is the W figure copied
> into the attribution row, and "26 of the 98" is not a subset any section identifies.
> **No verdict and no other figure changes**; only this row's claim is withdrawn.
>
> **The figures this document actually derives, each with its method, are:**
> · **0 / 127** in the Attribution section below — every BUILT-AND-CORRECT verdict traced to one
> of four *other* programmes, each naming its own spec in its own file headers. That is positive
> evidence of attribution ELSEWHERE and it stands.
> · **12 / 127 = 9.4 %** in the completion-pass note above, and **2 / 127 = 1.6 %** for the
> PR #475 delta — later passes, not reconciled with each other here.
> · Rows resting on artifacts that name the Sensing spec in their own text are attributable to
> THIS spec; rows resting on artifacts naming another are attributable elsewhere; **every other
> row is attribution UNKNOWN**, which is the default and not a failure.
> See `docs/architecture/attribution-method.md`.

> **RECOUNTED 2026-09-12 BY THE INTEGRATOR, from the rows and not by addition.**
> §6 and §7 were written concurrently in two worktrees, neither of which could
> see the other's moves. Each closed with its own tally of the table IT could
> see — §6 with C=95 and §7 with C=90 — and each said in its own words that the
> integrator must recount once both were merged rather than add one section's
> moves to the other's headline. This is that recount:
> `check:census-integrity` over the merged document reads **C=98 W=26 N=2 X=1**,
> which is what the four numbers above now state. Neither section's closing
> tally was wrong about its own worktree; neither describes this document.

> **RESTATED 2026-09-12 (§7), from the rows and not by addition.** §7 moves four
> rows into C (S68, S70, S72, S85) and one OUT of it (S97, C → W, because the
> evidence it rested on was a grep that is no longer true). **S66 is built on
> three more surfaces and stays W** — it is a prohibition, and on a default
> deployment none of the three refusals runs; §7.4 gives the reasoning and says
> what a reader who disagrees should do with the other four. These four
> numbers are `check:census-integrity`'s count of the table underneath them in
> THIS worktree, which does not contain the concurrent §6. **The integrator must
> recompute this table after merging §6 and §7 together; do not carry it
> forward by adding one section's moves to the other's headline** — that is the
> failure `check:census-integrity` exists to catch.

> **RESTATED 2026-09-12 (§1): 65 → 77 CORRECT, 39 → 36 WRONG, 22 → 13
> NOT-BUILT. CONSTRUCTED 81.9 % → 89.0 %, CORRECT 51.2 % → 60.6 %.** §1 is the
> first pass to read a verdict in this document against the code. It executed
> the anonymous store on a database (13 cases, two rollback rehearsals) and
> re-derived twenty-eight rows under the bar `census-trips.md` §40 set: twelve
> move into C — the Map behind migration 2350's three FALSE flags, the Wall's
> §5.1 vocabulary, the Experience fold, the mutation-proof list, the S0 map,
> and one prohibition — five move N → W, and thirteen built, tested,
> mutation-proven, database-executed rows on the anonymous ingest path are
> graded **W** because nothing may reach them until the owner decides
> `SENSING_AUTH_POSTURE`. The CORRECTION HEADER's 78 and 83 were counted under
> this document's looser original convention and were never re-derived; this
> is the like-for-like figure under the stricter one. Every verdict moved was
> watched go red under a mutation named beside it. Nothing here is deployed,
> enabled or production-realised: production still holds no sensing table
> and zero rows in every intel table.

> **RESTATED 2026-09-12 (§2): 77 → 80 CORRECT, 13 → 10 NOT-BUILT. CONSTRUCTED
> 89.0 % → 91.3 %, CORRECT 60.6 % → 63.0 %.** §2 is the first section that
> BUILDS rather than re-reads: §10's decision (GO NOW · GO SOON · WAIT · STAY
> · SWITCH · SKIP · RETURN), the switching cost of the current experience and
> §11's peak interception, as a pure engine over the one live read path and a
> route behind `compass_decision_enabled` (2800, seeded FALSE). Three N rows
> into C, S79 re-derived and held; twelve mutations and one database
> rehearsal red then green. Same caveat: built on a branch, not merged, the
> flag the owner's, and nothing to decide on in production while every intel
> table holds zero rows.

> **RESTATED 2026-09-12 (§3): 80 → 84 CORRECT, 36 → 35 WRONG, 10 → 7 NOT-BUILT.
> CONSTRUCTED 91.3 % → 94.5 %, CORRECT 63.0 % → 66.1 %.** §3 builds §9's
> WallMoment — a transition between the current live claim and the
> projection's own previous version, never a repeated snapshot — and §15's
> Attention Engine, which every moment the new Wall route serves passes
> through (relevance, novelty, urgency, half-life, availability,
> interruption cost, attention budget → NOTIFY / WALL / SILENT / IGNORE),
> behind `wall_enabled` and `wall_moments_enabled` (2801, seeded FALSE).
> S73, S74, S102 N → C and S76 W → C; thirteen mutations and one database
> rehearsal red then green. NOTIFY is a routing decision on the wire; no
> dispatcher consumes it, and the section says so. Same caveat as before.

> **RESTATED 2026-09-12 (§4): 84 → 86 CORRECT, 35 WRONG unchanged, 7 → 5 NOT-BUILT.
> CONSTRUCTED 94.5 % → 95.3 %, CORRECT 66.1 % → 67.7 %.** §4 builds §12: a
> conversation shares a CANONICAL REFERENCE to a server-built live object —
> subject, kind, snapshot id, version id, value at share time, truth block,
> and a human line that carries no value — as one `messages` card, and a
> shared reference resolves against the current state with
> `changedSinceShare` on the answer (NULL, never false, when the state cannot
> be read), behind `telegraph_live_references_enabled` (2802, seeded FALSE).
> S87, S88 N → C; S89's vacuity lifted (five `⌀` rows now, strict reading
> 81 / 127 = 63.8 %). Eighteen mutations and one database rehearsal red then
> green. Opportunity is refused as a kind by name because S56 has no object.
> Same caveat as before.

> **RESTATED 2026-09-12 (§5): 86 → 87 CORRECT, 35 → 34 WRONG, 5 NOT-BUILT unchanged.
> CONSTRUCTED 95.3 % unchanged, CORRECT 67.7 % → 68.5 %.** §5 builds §16's
> two missing stages: an anomaly detector over served envelopes and the
> projection's own record (density rising past capacity, material conflict
> at capacity, a rapid density rise; the assertion itself never a
> candidate), filing each new candidate into the EXISTING review queue —
> a `moderation_reports` row, place / safety_concern, no reporter — behind
> `intel_safety_candidates_enabled` (2803, seeded FALSE) and requireAdmin.
> S103 W → C. Eighteen mutations and one database rehearsal red then green.
> Operator-triggered, not scheduled; asserts nothing. Same caveat as before.

**I disagree with commit `0597a245`'s CONSTRUCTED 56.4 % / CORRECT 32.1 %.** I land materially
higher on both — roughly +25 points constructed and +19 points correct. I agree exactly with its
attribution finding: **zero** implemented items are attributable to this specification.

Two sub-scores matter more than the headline and are given because the headline is misleading on
its own:

| Sub-score | Denominator | CONSTRUCTED | CORRECT |
|---|---|---|---|
| **Sensing input + inference core** (§3, §4, and the Vibe/Experience/Forecast/Opportunity/Session engines: S17–S38, S42–S46, S51–S54) | 31 | 87.1 % (was 64.5 %) | **35.5 %** (was 22.6 %) |
| Everything else (invariants, reuse directives, surface integration) | 96 | 99.0 % (was 87.5 %) | 79.2 % (was 60.4 %) |

The high headline is a property of the specification, not a compliment to the tree. This spec is
titled *UPGRADE, DO NOT REBUILD*; §19 says outright *"Do Not Blindly Materialize"*; and a large
fraction of its testable content is **prohibitions and reuse directives** that Portava's
pre-existing intel and map work already satisfies with unusual care. Score the part of the spec
that asks for something *new* — a device sensing boundary, a privacy-reduced ingest, Vibe
inference, ExperienceState, ExperienceSession — and the correct column falls to 35.5 % (22.6 % before §1).

### The caveat that outranks every number here

**Every intel table in production holds zero rows.** `docs/architecture/intel-spine-liveness.md`
measured production directly: `intel_observations`, `intel_claims`, `intel_evidence`,
`intel_state_snapshots`, `intel_coverage_snapshots`, `intel_reward_ledger` and
`intel_contribution_consent` are all `count(*) = 0`, with `intel_capture_quick_signal`,
`intel_claim_projection_crowd` and `intel_rewards` all **TRUE** in production. The gates are open,
the schedulers run, the capture route is reachable from a live client screen, and nothing has ever
entered it.

So the 65 BUILT-AND-CORRECT verdicts below are verdicts about **code that is correct and would
run**. They are not evidence that anything has run. A reader who wants "correct *and*
demonstrated in production" should read the CORRECT column as an upper bound whose realised value
is currently, so far as production rows go, **zero**.

A second liveness fact, from `docs/architecture/sensing-surface-inventory.md`: the migration chain
declares 15 `intel_*` tables and production has 10. `intel_state_snapshot_versions` (2273),
`intel_presence_verifications` (2276), `intel_attributions` (2277), `intel_scoped_trust` (2278)
and `intel_historical_patterns` (2279) exist only in `portava-ci`. Several verdicts below cite
code that targets those tables; where that matters I say so in the row.

---

## Denominator — how 127 was decided

A line of the spec is a **testable requirement** when it asserts a property, artifact or
prohibition that could be *falsified by reading this tree*. Concretely:

**Counted.** Every bullet that asserts a required property (§1's eight directives, §2's ten
semantic separations, §3's nine security properties, §4's boundary/session/ingest/aggregation
rules, §7–§17's per-surface bullets, §18's platform clauses, §20's invariants, §22's repo-safety
rules). Every row of §5's engine table (each row asserts an engine, an output and a forbidden
claim — one requirement). §5.1/§5.2/§5.3/§5.4's contracts. One requirement from §21 for the S0
audit artifact and one for S11 shadow calibration.

**Not counted, and why.**
- **§23 (Paste-Ready Directive)** is a verbatim restatement of §1–§21. Counting it would
  double-score the whole spec. Excluded entirely.
- **§19's twelve logical contracts** are explicitly *"names describ[ing] responsibilities"* that
  Claude *"must first inspect existing tables/types/services and map … before deciding whether a
  new table/type is needed."* Eleven of the twelve are already counted as §4/§5 engine or contract
  requirements. Only `ExperienceOutcome` is not, so §19 contributes exactly **1**.
- **§24's checklist** restates §3/§5/§9/§10/§13/§20. Only *"Location contribution and social
  live-location permissions are separate"* is not already counted; §24 contributes **1**.
- **Diagrams, ASCII pipelines, prose rationale, and process rules** (§21's S0–S11 ordering,
  §22's "one responsibility per PR") are not falsifiable from a tree. Excluded.
- **Duplicates are merged to a single id** where the same assertion appears twice (e.g. §2
  *"Crowded ≠ unsafe"* and §16 *"Crowded remains ordinary intelligence unless…"* are one
  requirement, S8; §14 and §18.3 both forbid nearest-place snapping — one requirement, S97).

Per-section contribution: §1 6 · §2 10 · §3 11 · §4 11 · §5 16 · §6 3 · §7 10 · §8 5 · §9 5 ·
§10 5 · §11 4 · §12 4 · §13 4 · §14 4 · §15 4 · §16 3 · §17 4 · §18 3 · §19 1 · §20 6 · §21 2 ·
§22 5 · §24 1 = **127**.

### The rule for prohibitions

Most of §2 and §20 are prohibitions. The rule applied here, uniformly:

- A prohibition is **BUILT-AND-CORRECT** when a concrete artifact makes the violation
  unrepresentable or refuses it — a type, a CHECK constraint, an explicit refusal list, a
  fail-closed branch. Citation required.
- A prohibition whose forbidden path simply **does not exist**, with nothing guarding against it
  being added, is **NOT-BUILT** — annotated *unguarded absence*. The guarantee is not
  constructed; it is merely currently unviolated.

Five BUILT-AND-CORRECT verdicts are **vacuous or partly vacuous** (the guard is real but the path
it guards is empty): S90, S91, S105, S22, and — since §1 — S9. They are flagged `⌀` in the
table or in §1.3; S89 carried the mark until §4 gave Telegraph a real live-intelligence consumer
and pinned that it exposes no contributor. A reader who rejects vacuous satisfaction should
subtract them: CORRECT% becomes **82 of 127 = 64.6 %** (60 of 127 = 47.2 % before §1).

---

## Attribution — testing commit `0597a245`'s claim

`0597a245` claims that of the items its census counted implemented, **zero** were attributable to
this specification. **That claim is correct, and I can strengthen it: no artifact in this tree
cites this spec at all.**

```
grep -rliE "Sensing \+ World|Sensing/World|World / Experience Intelligence|Sensing World Experience" \
  --include=*.ts --include=*.sql --include=*.md artifacts/api-server/src travel-buddy-standalone/src docs
→ (no matches)
```

Every BUILT-AND-CORRECT verdict below traces to one of four *other* programmes, each of which
names its own spec in its own file headers:

| Programme | Evidence it is not this spec | What it produced |
|---|---|---|
| **Intelligence Gathering (IG-01…IG-10)** | `docs/intelligence-gathering-buildout.md:1` — *"Implementation of the Intelligence Gathering Implementation Specification … (23 Aug 2026)"*, with a unit→file→migration table | `intelContracts`, `2130_intel_storage`, `privacyGate`, `confidenceScore`, `intelProjection`, `liveClaimRead`, `intelIndependence`, coverage, rewards, outcomes |
| **Map spec Phase 7 / §10 / §17 / §24 / §31 / §36 / §37** | Section numbers cited in-file: `mapProducers/worldPulseProducer.ts:2` (*"Map spec §36 Phase 7"*), `crowdFlowProducer.ts:5` (*"Map spec §10"*), `protectedLocations.ts:2` (*"Map spec §24"*) | `world_pulse`, `crowd_flow`, `traveler_flow`, `city_model`, semantic-zoom bands, `protected_zones` |
| **Wall spec §4/§5/§14/§22** | `LiveForYouService.ts:2` (*"spec §4"*), `FollowingFeedService.ts:2` (*"spec §5 / TABLE 1"*) | Live For You strip, chronological Following lane, Wall projection |
| **Global Input Intelligence / Presence Network / Compass phases** | `docs/architecture/input-intelligence-certification.md`; `presence/domain/types.ts:2` (*"spec §56 Phase 0"*) | `liveSuggestions`, precision ladder, Compass Home/Sense/Live |

**Spec-attributable CORRECT% = 0/127 = 0.0 %.** The only artifact in existence that was built
*for* this spec is PR #475 (`0597a245`), which is **not in HEAD**
(`git merge-base --is-ancestor 0597a245 HEAD` fails; `src/lib/sensingAnonStore.ts` is absent from
the worktree) and is inert even where it is applied. See "PR #475 delta" below.

> **ATTRIBUTION METHOD NOTE, 2026-09-14 — this section is the good kind and it is kept; two of
> its four rows are weaker than the other two.** The method here is positive evidence of
> attribution ELSEWHERE: an artifact's own header naming a different programme. Rows 1 and 2
> meet that fully — the Intelligence Gathering buildout doc names its own specification and
> dates it, and the Map rows carry the document's NAME as well as a section
> (`artifacts/api-server/src/lib/mapProducers/worldPulseProducer.ts:2#worldPulseProducer`).
> Rows 3 and 4 rest on citations of the form *"spec §4"* and *"spec §56 Phase 0"*, which name a
> SECTION but not a DOCUMENT — for example
> `artifacts/api-server/src/services/wall/LiveForYouService.ts:2#LiveForYouService`.
> The programme is being read off the directory the file sits in, which is a good inference and
> not the same thing as a citation. Rows resting on those two families are better recorded as
> **attribution likely-elsewhere, unconfirmed** than as settled. What would settle them: the
> spec's path or name in the header, as rows 1 and 2 carry.
> See `docs/architecture/attribution-method.md`.

---

## Requirement-by-requirement

Legend: **BC** BUILT-AND-CORRECT · **BW** BUILT-BUT-WRONG · **NB** NOT-BUILT · **CV** CANNOT-VERIFY ·
`⌀` vacuous satisfaction · all BUILT verdicts carry a file:line I opened.

### §1 Non-Negotiable Upgrade Directive

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S1 | No second intelligence truth store or second lifecycle | **BC** | `src/migrations/2130_intel_storage.sql:15-26` declines four tables the IG spec listed *"because each would duplicate a system that already exists — the spec's own 'no duplicate truth store' rule applied to its own table list"*. One lifecycle: observations → claims → snapshots. |
| S2 | No second place identity | **BC** | `2130:142-146` — `subject_id uuid NOT NULL REFERENCES public.places(id)`; the discovery id space is bridged, not forked (`src/lib/coverageAssembly.ts:10-17`). |
| S3 | No second social presence model | **BW** | Four coexist: `circle_presence`, `trip_crew_location_sessions`, `locateFriendsSession`, and the map's `social_zone`/`buddy_zone`/`crew_member` kinds. `src/presence/domain/types.ts` declares the intended single architecture but is *"Phase-0 types and a transport selector; no store, no fusion layer"* (`src/lib/crowdFlowProducer.ts:383`) and only `locateFriends` consumes it. |
| S4 | Preserve null/unknown when canonical fact is unavailable | **BC** | `src/lib/mapObjects.ts:370-386` — `sourceClass` optional and the optionality documented as load-bearing (*"Every candidate default is a lie"*). `artifacts/api-server/src/lib/mapProjection.ts:710#claims.length === 0) return obj` returns the object untouched when there are no claims. |
| S5 | Do not weaken existing privacy / authz / safety / GPS stripping | **BC** | No weakening found; five standing ratchets: `src/scripts/checkLocationPurposes.ts`, `checkDataRights.ts`, `auditStorageExif.ts`, `checkAuthorizationContract.ts`, `checkSilentSupabaseWrites.ts`. |
| S6 | Existing Map/Discovery/Wall/Compass keep functioning while new projections are partial or gated | **BC** | Every new producer is flag-gated fail-closed with the legacy path intact: `src/routes/mapProjection.ts:1061`, `src/lib/mapProducers/worldIntelligence.ts:62`, `2295_map_world_intelligence_flag.sql:93-95` (postcondition *refuses* to commit if the flag were seeded ON). |

### §2 Hard semantic separations

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S7 | Busy ≠ good | **BC** | Activity and Trend are separate axes (`mapObjects.ts:243-251`, `:233-241`); `mapProjection.ts:903-910` refuses `packed → peak` because *"peak claims the place is at ITS OWN apex … publishes an inference the contributor never made"*. No enabled path converts activity into a desirability score (`discoveryModifiers.ts:60` momentum is behind `discovery_ranking_modifiers_enabled`, absent in production). |
| S8 | Crowded ≠ unsafe | **BC** | `intelContracts.ts:257` `SPECIALIST_ONLY_CROWD_LEVELS = ['unsafe_density']`; `quickSignal.ts:110,170` refuses to emit or validate it from a contributor surface; `mapProjection.ts:909` maps it to `null` activity — *"rendering a dangerous crush as 'Peak' would advertise it as the place to go"*. |
| S9 | Rapid movement ≠ dancing | **NB** | *Unguarded absence.* No motion signal, no periodicity, no `dance_likelihood` anywhere. `VIBE_STATES` (`intelContracts.ts:303`) come only from a human tap in `quickSignal.ts`. Nothing would refuse a motion→vibe inference if one were added. |
| S10 | Inference ≠ observation | **BC** | `crowdFlowProducer.ts:60-73`: `event_context` is rejected at intake (`cause_is_not_observation`); a `CauseHypothesis` has *"no `actorId`, no `groupKey` and no count field"*; cause confidence capped at the observation's own band. Mirrored in types at `presence/domain/types.ts:5-12` (`PresenceObservation` vs `PresenceEstimate`). |
| S11 | Prediction ≠ current truth | **BC** | `mapProjection.ts:700-704` — freshness is gated on source class, not timestamp: a `portava_prediction` two minutes old is capped at `recent`, never `live`. `mapObjects.ts:113` `FORECAST_KINDS`. `worldPulseProducer.ts:54-59` refuses `prediction` as pulse input. |
| S12 | No coverage ≠ quiet | **BC** | `mapProjection.ts:685` — `if (!claims || claims.length === 0) return obj;`. An unobserved place carries no activity level at all, rather than `very_quiet`. |
| S13 | One device ≠ a crowd | **BC** | `src/lib/privacyGate.ts:80-128` with `PRIVACY_THRESHOLD_V1` (`intelContracts.ts:732-739`): ≥15 distinct actors, ≥5 independent groups, ≤20 % single-group share, 10-minute publication delay. A missing group count is a refusal, not an exemption (`privacyGate.ts:101-106`). *(CORRECTED 2026-09-22 by the S2 safety-publication lane — verdict UNCHANGED, evidence extended rather than repointed; the measurement is §12.)* The gate module and its four numbers are untouched and its default is still this threshold (`artifacts/api-server/src/lib/privacyGate.ts:82#PRIVACY_THRESHOLD_V1,`). What moved is the CALLER. `projectClaim` no longer asks the gate with one threshold: for a `crowd.level` claim whose value is `unsafe_density` it routes through the safety policy first (`artifacts/api-server/src/lib/intelProjection.ts:399#isSafetyAssertion(input.claimType,`), and an assertion carrying a recorded `admin_review` decision is gated on `SAFETY_REVIEWED_THRESHOLD` — 1 actor, 1 group, share 1, no publication delay (`artifacts/api-server/src/lib/safetyPolicy.ts:156#SAFETY_REVIEWED_THRESHOLD`) — with the cohort numbers floored to 1 for that ask alone (`artifacts/api-server/src/lib/intelProjection.ts:428#reviewerBackstop`). So the sentence above, *"a missing group count is a refusal, not an exemption"*, is still TRUE of the gate and is now FALSE of the reviewed safety lane, which supplies the missing 1. THE VERDICT HOLDS because one device still cannot make a crowd: the lane is reachable by exactly one value of one claim type (`artifacts/api-server/src/lib/intelContracts.ts:257#SPECIALIST_ONLY_CROWD_LEVELS` is a one-element array), only from status `active` (`artifacts/api-server/src/lib/safetyPolicy.ts:197#SAFETY_SERVABLE_CLAIM_STATUSES`), only against a canonical place, and only on an authority read from the `intel_claim_reviews` audit trail and from nothing else (`artifacts/api-server/src/lib/intelProjectionAggregator.ts:639#safetyAuthority`) — a table whose only writer re-checks the reviewer capability. A contributor cannot set it, and the no-reviewer lane is `SAFETY_COMMUNITY_THRESHOLD`, which is STRICTER than `PRIVACY_THRESHOLD_V1` on independent groups, never weaker on any dimension (`artifacts/api-server/src/lib/safetyPolicy.ts:173#SAFETY_COMMUNITY_THRESHOLD`). The reviewer is the principal, not a device, and the snapshot still records the honest observation count. |
| S14 | Promotional claim ≠ observed reality | **BC** | `intelContracts.ts:44-56` separates `sponsored` / `official_signed` / `imported_owned` from firsthand classes; `:74` `NON_OBSERVATION_SOURCE_CLASSES`; `2130:157` `commercial_disclosure` CHECK (`none…paid`). |
| S15 | World anomaly ≠ safety incident | **BC** | `mapProducers/safetyNoticeProducer.ts:22-32` refuses the allowed fallback of projecting `protected_zones` as safety notices, and reads only the specialist-reviewed `unsafe_density` claim. There is no anomaly→notice path. |
| S16 | User dislike ≠ bad venue | **BC** | The only writer of `intel_claims`/`intel_state_snapshots` is `intelProjection.ts:3-8`, whose inputs are observations, not personal feedback. Compass feedback lands in `compass_*` tables via `CompassFeedbackEngine`; no path reaches a claim. |

### §3 Privacy and identity architecture

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S17 | TLS in transit and encrypted storage at rest | **CV** | `src/app.ts:26` `app.use(helmet())` sets headers, but TLS termination, HSTS enforcement and Supabase at-rest encryption are deployment facts not present in the tree. |
| S18 | Short-lived rotating contribution identifiers; no stable anonymous tracking id | **NB** | Every contribution carries `actor_id`. `presence/domain/transport.ts:35` declares a `subjectEphemeralId` — *"Rotating ephemeral id … never a persistent user id"* — but the module is interface-only with no implementation. |
| S19 | World-intelligence contribution records carry no permanent `profiles.id` / user FK | **BW** | **The spec's named prohibition, violated by the only contribution table.** `2130_intel_storage.sql:142` — `actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`; same on `intel_evidence:236` and `intel_confirmations:265`. |
| S20 | Separate contribution eligibility from ingest; ingest receives an opaque short-lived credential | **NB** | `routes/intel.ts` capture authenticates with the ordinary session (`requireUser`) and the actor id *is* the storage key. No credential concept exists. |
| S21 | Raw precise location reduced on-device or in a narrow trusted boundary as early as practical | **BW** | The store is right, the boundary is wrong. `2130:159-163` stores a derived `presence_attestation`, *"never a pointer to a coordinate row"* — good. But the reduction happens **server-side**, in `services/intel/PresenceVerifier.ts:252,279`, reading identity-linked precise `location_snapshots` rows. Nothing is reduced on the device. |
| S22 `⌀` | Sensitive-location suppression | **BC** | `src/lib/protectedLocations.ts:13-27` — server-side, last gate before serialization, fail-closed on unparseable geometry on *both* sides. Caveat: the policy table ships empty by design (`scripts/checkWriterlessReads.ts:163-171`, quoting migration 2217 *"SHIPS EMPTY BY DESIGN"*), so the correct code currently suppresses nothing. |
| S23 | Cohort thresholds and minimum independence requirements | **BC** | `privacyGate.ts:94-112` plus `intelIndependence.ts:1-46` — shared media, common source and 30-second synchronised-value detectors MERGE units, and *"Merging only ever REDUCES the independent-group count … It can suppress a real signal but can never inflate one."* |
| S24 | Anti-differencing controls and rare-path suppression | **BW** | Rare-path suppression is real: every flow edge is independently k-gated, so *"a chain A→B→C made by one traveller cannot be read back out"* (`crowdFlowProducer.ts:29-33`). Anti-differencing as such is absent — no query-set-size auditing, no noise, no repeated-query budget. The 10-minute publication delay is the nearest thing. |
| S25 | Purpose-scoped authorization: collect / retain / aggregate / infer / personalize / surface / share are distinct permissions | **BW** | `src/lib/locationPurposes.ts:1-25,102-314` is a genuine registry — twelve purposes, each with lawful basis, precision class, retention bound, visibility and deletion behaviour. But the seven **verbs** are not distinct permissions: contribution consent is one boolean (`2172_intel_contribution_consent.sql:31-50`, `intelConsent.ts:42`). |
| S26 | Raw contribution retention short; aggregate retention per explicit policy | **BW** | Both halves exist and both are qualified. Aggregate: `2133` + `intelRetentionScheduler.ts:1-16`, flag-gated. Raw: `2173_intel_contribution_retention.sql:1-3` — *"180-day age-based retention … DISABLED by default"*, and the flag `intel_retention` is **absent from production** (`sensing-surface-inventory.md`). 180 days of actor-linked raw contributions is also not "short" in this spec's sense. |
| S27 | Social location never silently becomes anonymous crowd intelligence, and vice versa | **BC** | `crowdFlowProducer.ts:317-321` defines `purpose_mismatch` as a first-class blocker — *"the source is written, but its declared lawful basis does not cover publication into a public aggregate"* — and `:1015` empties the cohort on a consent-read failure. `route_flow_contribution_consent` is a separate consent scope from `intel_contribution_consent`. |

### §4 Sensing system architecture

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S28 | On-device feature extraction: spatial/temporal bucket, movement_state, motion_energy, periodicity, dwell_bucket, transitions, transport-mode, sensor health | **NB** | No `expo-sensors`, `DeviceMotion`, `Accelerometer`, `Gyroscope` or `Pedometer` anywhere in `travel-buddy-standalone/`. `expo-location` is used for foreground place pickers and geo filters only. None of the nine named features exists. |
| S29 | Coarse acoustic energy/rhythm only under separate explicit permission | **NB** | No acoustic capture and no permission scaffold for one. |
| S30 | `IntelligenceContributionSession`: rotating credential, purpose_scopes, precision_ceiling, sampling_policy, retention_policy, privacy_budget, expiry, revocation | **NB** | `intel_contribution_consent` is a per-account boolean with a version stamp (`2172:31-50`). None of the eight session properties is represented. |
| S31 | Search for and extend existing consent/session/device-authorization structures rather than duplicating | **BC** | This was actually done, and documented: `2130:15-26` declines four duplicate tables; `intelConsent.ts:4-8` routes through `locationPurposes`' `intel_claim` purpose; `privacyGate.ts:4-14` is deliberately generic *"because building the spec's threshold as a new intel-only module would leave that path publishing at k=1 forever"*. |
| S32 | Signal Ingest API with schema validation | **BW** | `routes/intel.ts` + `services/intel/IntelCaptureService.ts` + `intelClaimValidators` is a validated capture API — but it ingests **human claims under session identity**, not privacy-reduced device signal features. There is no signal ingest. |
| S33 | Replay/idempotency protection and rate limiting per credential/device boundary | **BW** | Both exist, both keyed on the account: unique `(actor_id, idempotency_key)` (`2130:196-197`) and `src/lib/intelThrottle.ts`. Per-credential/device is impossible without S18/S20. |
| S34 | Ingest fails explicitly; never returns a plausible empty world | **BC** | Refusal taxonomies rather than empty returns: `crowdFlowProducer.ts:1067` (`ReadCrowdFlowSignalsResult.refusal` + per-family `familyRefusals`, and *"a caller can tell 'we looked and found nothing' from 'we declined to look'"*), `intelRetentionScheduler.ts:50-59` (`reason: disabled\|no_client\|error`). |
| S35 | Reject impossible timestamps, malformed precision, invalid purpose scopes, stale credentials | **BW** | Timestamps: `intelContracts.clampObservedAt` plus the DB backstop `CHECK (observed_at <= received_at + interval '60 seconds')` (`2130:186-190`). Malformed values: `intelClaimValidators`. Purpose scopes and credentials: **do not exist**, so two of the four rejections are unimplementable. |
| S36 | No precise GPS in canonical event payloads | **BC** | `2130:159-163` (attestation, not a coordinate pointer); `2130:230-233` on `intel_evidence.reference` — *"Never raw coordinates: EXIF is stripped upstream and this table must not become a second location store"*; `dataRights.ts:144` marks `distinct_actors` restricted. |
| S37 | A crew / tour group / bus / duplicated devices are not independent confirmations | **BC** | `intelIndependence.ts:15-46` — units, not actors; three merge detectors; `SYNC_WINDOW_SECONDS = 30` (`:55`). `crowdFlowProducer.ts:41-49`: `maxGroupShare` uses the **union** denominator so *"an actor in several crews cannot dilute the dominant group's share"*. |
| S38 | Track coverage separately from estimated activity | **BW** | Coverage exists, but as a *mission-gap priority* (`coverageScore.ts:2-13`, `coverageAssembly.ts`, `intel_coverage_snapshots`), not as metadata on published state. `MapObject` (`mapObjects.ts:362-398`) has `freshness`, `confidence`, `activity`, `sourceClass`, `provenance` — and **no coverage field**. |

### §5 Intelligence engines

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S39 | Presence engine → `PresenceObservation` + coverage; must not claim public person identity | **BW** | The *types* exist and are careful (`presence/domain/types.ts:88,114`); there is no engine. What actually feeds aggregates is human observation counts. No per-zone `PresenceObservation` is ever produced. |
| S40 | Crowd engine → `CrowdState` (density, momentum, arrival-departure balance); must not claim safety or quality | **BW** | The vocabulary is there — `CROWD_LEVELS`, `TRAJECTORIES`, `CROWD_DIRECTIONS` (`intelContracts.ts:246,259,286`), `activityForCohort` (`mapAggregation.ts:535#const kind: MapPresenceKind = obj.kind;`) — and the must-not-claim half is enforced (S8). But there is no `CrowdState` object: density is a claim value, momentum is a trend label, and arrival/departure balance is a human tap, not a computed balance. |
| S41 | Flow engine → `FlowState`/edges; must not claim individual trajectory | **BC** | The strongest item in the census. `crowdFlowProducer.ts:17-33` — *"There is no per-actor path type, anywhere. The input unit is ONE HOP … so a path cannot be assembled even internally"*; actor ids enter a `Set` and never leave it; `src/test/crowdFlowProducer.test.ts` walks the serialized output for sentinel ids. `deriveCrowdFlow` (`mapAggregation.ts:1115`) applies four gates; geometry is a `LineString` between zone centroids (`:1192,1236-1237`). |
| S42 | Vibe engine → `VibeState`; must not claim literal behaviour without sufficient evidence | **BW** | `vibe.state` exists as a five-value human claim (`intelContracts.ts:303`) with a live-label ruling (`:587`). There is no inference engine and no `VibeState`. |
| S43 | Experience engine → `ExperienceState`; must not treat personal preference as world truth | **NB** | No `ExperienceState` under that or any equivalent name. `grep -ri experience_state\|ExperienceState src/` → nothing. |
| S44 | World Dynamics → `WorldState`/`WorldMoment` (change, anomalies, hotspots, rhythm); must not claim cause when unknown | **BW** | Hotspots and rhythm exist and the must-not-claim half is enforced: `world_pulse` (`worldPulseProducer.ts`), `city_model`, `traveler_flow`, and cause hypotheses structurally separated (S10). **Change** and **anomalies** do not exist — there is no `WorldMoment`, no transition object and no anomaly detector. |
| S45 | Forecast → `ForecastState` with calibration; must not be presented as observed current fact | **BW** | The must-not half is enforced (S11); the engine is thin. `prediction` is a map kind and `portava_prediction` a source class, with `src/lib/temporalProjection.ts` producing time-shifted projections — but no horizon field, no calibration attached to a forecast, and no `ForecastState`. |
| S46 | Opportunity → `OpportunityProjection`; must not claim canonical world truth | **BW** | Wall has a `contextual_opportunity` object type (`services/wall/WallProjectionService.ts:59`) and Compass has recommendations, but each surface builds its own; there is no shared Opportunity engine or projection. |
| S47 | Product surfaces consume projections; they do not reimplement engine logic | **BC** | `src/lib/liveClaimRead.ts` supplies display claims to Trips, Map (`mapProjection.ts:98`), Wall (`ContextThreadService.ts:46`), Compass (`CompassMediaContext.ts:58`), Media (`MediaProjectionService.ts:50`), Input (`inputAssistance/liveSuggestions.ts:39`) and Trails (`trailLiveIntel.ts:27`). `LiveForYouService.ts:37-40` reuses `loadNearbyEvents` explicitly so *"The Wall must not implement a second place-state system"*. |
| S48 | Canonical truth classes: OBSERVED / CORROBORATED / INFERRED / PREDICTED / CONFLICTING / STALE / UNKNOWN | **BW** | `grep -ri truth_class\|truthClass` → **nothing**. The concept is spread across four unrelated vocabularies: `SOURCE_CLASSES` (`intelContracts.ts:44`), `CLAIM_STATUSES` (`:138`, has `conflicting`/`expired`), `CONFIDENCE_BANDS` (`:410`) and `FRESHNESS_STATES` (`mapObjects.ts:121`). `presence/domain/types.ts:67-71` `ESTIMATE_STATES` is the closest single vocabulary but is presence-scoped. **CORROBORATED has no representation.** |
| S49 | Every server-built state consumed by Map/Discovery/Wall/Compass carries truth class, confidence, freshness **and coverage** | **BW** | Three of four. `MapObject` (`mapObjects.ts:362-398`) carries `freshness`, `confidence`, `sourceClass` and `provenance`; it carries **no coverage**, and no truth class per S48. |
| S50 | Prediction never rendered indistinguishably from observation | **BC** | Server: `mapProjection.ts:700-704`. Client mirror: `travel-buddy-standalone/src/types/mapObjects.ts:113-117` `FORECAST_KINDS` with the same §37 comment. |
| S51 | Vibe inferred from motion energy, periodicity, bounded movement, dwell, arrival/departure velocity, density, venue context | **NB** | None of the seven candidate signals exists to infer from. |
| S52 | `VibeState` carries energy, sociality, dance_likelihood, volatility, momentum + confidence/coverage/freshness/provenance | **NB** | No such structure. |
| S53 | `ExperienceState` composite: Crowd / Vibe / Behavior / Friction / Dynamics / Truth | **NB** | Absent. Friction (queue/access/wait/transport) exists only as four unrelated claim types (`queue.wait`, `access.walk_in`, `access.reservation`, `transit.condition` — `coverageScore.ts:26-38`); nothing composes them. |
| S54 | `ExperienceSession` bridges opportunity → action → outcome without being a tracking history | **NB** | No such object. `CompassLiveEngine.ts:1-27` is a plan-timing companion session; `LayoverSessionService` is layover-scoped. Neither bridges a world opportunity to an outcome. |

### §6 Platform integration contract

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S55 | Context Kernel assembling canonical entities + world/experience state + user/trip/social + safety/policy, with the nine §18.1 contexts | **BW** | `src/compass/CompassContextEngine.ts:1-19` is an 11-state context machine (safety/booking/arrival/trip/night/private/creator/budget/planning/exploring/normal). It is Compass-local, is not consumed by Map, Wall or Discovery, and has no World, Experience or Attention context. |
| S56 | Opportunity Engine downstream of the kernel, feeding feature-specific projections | **NB** | No such stage; each surface builds candidates directly. |
| S57 | Feature clients and React components must not independently calculate crowd, vibe, safety, opportunity, experience value or world-change state | **BC** | The client mirrors the server vocabulary as **data** and computes none of it: `travel-buddy-standalone/src/types/mapObjects.ts` re-declares the kind/priority/source-class tables; per the input-intelligence certification, `components/freshnessDisplay.ts` *"never synthesizes a label the server did not send (mutation-proofed)"*. The only client-side derivation found is `hooks/useActiveLocation.ts:116#function computeFreshness`, which is the viewer's own location, not world state. |

### §7 Required tweaks: Map

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S58 | Keep current layer census and fallback; do not rewrite the gateway | **BC** | The gateway is intact; every Phase-7 kind is additive behind `map_world_intelligence_enabled` (`mapProducers/worldIntelligence.ts:62`, `routes/mapProjection.ts:1061`). |
| S59 | Add server-built `ExperienceState` to place/event projections rather than separate overlapping vibe pins | **BW** | The **shape** is right and the payload is wrong: `mapProjection.applyLiveClaims` (`:676-701`) folds live claims onto the place object instead of emitting parallel vibe pins — exactly what the spec asks — but what it folds on is individual claims, not an ExperienceState. |
| S60 | Promote `world_pulse` into transient world-change projections: heating up, forming, moving, clearing, unexpected activity, event spillover, traveler surge | **BW** | `world_pulse` exists and is well built (`worldPulseProducer.ts`), but it is an **activity-concentration cell** with `payload.basis = 'observed_aggregates'` — a *level*, not a *change*. None of the seven named change types exists. `TREND_STATES` (`mapObjects.ts:233`) attach to places, not to world objects. |
| S61 | Render crowd_flow / traveler_flow as privacy-safe directional geometry, not ordinary pins | **BC** | `mapAggregation.ts:1192,1236-1237` — a `LineString` between two zone centroids, with `:982` recording *"deliberately NO per-person field and no route geometry"*. `travelerFlowProducer.ts:277` runs its own privacy gate. |
| S62 | `TemporaryWorldObject` only if no canonical contract exists; no fake permanent Place rows for transient clusters | **BC** | Transient clusters are emitted as synthetic map objects with cell/edge geometry and no `places` row: `mapAggregation.ts:675` (`cellPolygon`), `lib/mapAggregation.ts:1457#geometry: {` (flow edge), `meetingPointProducer`. No code inserts a `places` row from activity — the only writer is the manual `scripts/backfill-canonical-places.ts`. |
| S63 | Semantic zoom: city→neighborhood/world dynamics; district→hotspots/flows; place→vibe/crowd/queue | **BC** | `mapAggregation.ts:202-244` — five bands with explicit content ladders, `AGGREGATING_BANDS = ['world','city']`, fail-closed to `world` on a bad zoom. Enforced, not just documented: `worldPulseProducer.ts:280` returns nothing when `!bandCarriesWorldIntelligence(band)`. |
| S64 | Truth/freshness/coverage metadata, and predicted visually distinguished from observed | **BW** | Freshness, confidence, source class, provenance and the predicted/observed split are all present and mirrored on the client. **Coverage is absent from `MapObject`** (`mapObjects.ts:362-398`). |
| S65 | Display resolver / clutter budget so safety, mode, zoom, user intent and relevance decide what renders | **BW** | What exists is a priority sort plus a page cap: `rankObjects` (`mapProjection.ts:1169`), `compareByRenderingPriority` (`mapObjects.ts:420`), `paginate` with `Math.min(200, …)` (`mapProjection.ts:1229`), `filterKinds`. Zoom decides aggregation. **Mode, user intent and relevance decide nothing**, and no budget is allocated across classes. |
| S66 | Safety constraints outrank opportunity/vibe; a dangerous place is never simultaneously promoted as "best move now" | **BW** | True *within the map*: `RENDERING_PRIORITY.safety = 120` (`mapObjects.ts:281`) and `unsafe_density → null` activity. **False across surfaces**: nothing stops Compass or Discovery recommending a place carrying a safety claim. `compass/CompassSafetyFilter.ts:159-197` filters by author/content state (blocks, mutes, moderation) — nineteen rules, none of which reads world safety state. |
| S67 | Map remains a projection consumer, never an owner of world truth | **BC** | Every map producer is pure or read-only; the sole writer of `intel_state_snapshots` is `intelProjection.ts:3-8`. `worldPulseProducer.ts:11-14` — *"This module is PURE and takes `MapObject[]` … it has no database access, so there is no path by which it could reach a presence row"*. |

### §8 Required tweaks: Discovery

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S68 | Rank using live ExperienceState, forecast, travel time, friction, compatibility, freshness, safety and Opportunity value | **NB** | `discoveryPde` ranks on taste, graph, behaviour and trails. The one live-ish input, `localMomentum`, is behind `discovery_ranking_modifiers_enabled` (`discoveryModifiers.ts:60`), which is **absent from production**. No live state, no forecast, no friction, no travel time reaches the ranker. |
| S69 | Keep search/retrieval truth separate from recommendation ranking; a quiet venue still exists in search | **BC** | `routes/discoverySearch.ts:1-35` is lexical/entity retrieval with visibility and block filters only; ranking lives in `lib/discoveryPde.ts` / `services/ranking/`. Two separate paths. |
| S70 | Server-built `DiscoveryCandidate` with why-now, why-for-user, confidence, freshness and truth class | **BW** | Reasons exist — `compass/CompassExplanationEngine.ts`, `rank_events.features` — but there is no DiscoveryCandidate projection and none of the five fields is carried as a contract. "Why-now" in particular has no producer (`grep -ri why_now\|whyNow` → nothing). |
| S71 | Strengthen Hidden Gems with behavioural evidence; create candidates, not automatic canonical gems | **BC** | `services/hiddenGems/HiddenGemContributionService.ts:1-12` — *"A contribution is an OBSERVATION … it never touches the gem's canonical status"*; state and confidence are derived at read time from `lib/hiddenGemState`. Candidacy is a real lifecycle: `status='pending'` → admin review → `active` (`HiddenGemModerationService.ts:198-206,265-283`). |
| S72 | Intent modes — Right Now, Tonight, Explore, Quiet, Social, High Energy, Nearby, Trip — on the same shared intelligence | **BW** | Nine modes exist (`compass/CompassIntentModeEngine.ts:1-22`) but the vocabulary is different (safety/arrival/creator/budget/private/plan_ahead), they are derived from `CompassContext` rather than from shared live intelligence, and Quiet / High Energy / Nearby / Right Now have no representation. |

### §9 Required tweaks: Wall

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S73 | Wall consumes meaningful state transitions, not repeated snapshots of unchanged state | **NB** | `grep -niE "transition\|warming\|heating\|peaking" services/wall/*.ts lib/wallProjection.ts` → nothing. The Wall consumes posts, shared moments and contextual opportunities; it has no transition concept. |
| S74 | Server-built `WallMoment` with subject, transition, occurred_at, relevance window, reason, truth class, freshness, expiry | **NB** | Absent. |
| S75 | Preserve Wall as chronological/current-life architecture; do not turn it into an opaque engagement-maximizing ranking feed | **BC** | The chronological lane is preserved by contract: `services/wall/FollowingFeedService.ts:1-14` — *"strict reverse-chronological … relevance reordering — there is NONE here, by contract"*. The For You lane is ranked but not opaque: `WallRankingService.ts:1-28` publishes the §14 term→signal mapping and wraps the canonical ranker rather than growing a second one. (Tension noted: the Wall does now carry a ranked surface at all.) |
| S76 | Live Now strip consumes current projections; chronological Wall records transitions/history; do not duplicate both | **BW** | Half built. The strip is exactly right — `LiveForYouService.ts:1-27`: reads only `readLiveClaimEnvelopes`, caps at 4 (`:69`), dedupes against the feed. The other half does not exist: the Wall records no transitions (S73). |
| S77 | Personalization controls whether a canonical world event matters to a user; it must not rewrite the world event | **BC** | `WallProjectionService.ts:7,306-310` projects canonical objects; personalization is selection and diversity (`WallDiversityService`, `WallCandidateLoaders`), never mutation of the projected object. |

### §10 Required tweaks: Compass and Home

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S78 | Compass emits a decision: GO NOW · GO SOON · WAIT · STAY · SWITCH · SKIP · RETURN | **NB** | `grep -riE "GO_NOW\|go_now\|goNow\|switch_experience"` → nothing. Compass returns ranked items and nudges, not decisions. |
| S79 | Compass must ground natural-language claims in structured truth (low-confidence dance_likelihood cannot become "everyone is dancing") | **BW** | The *input* is structured and privacy-guarded (`compass/CompassStructuredContext.ts:1-20` — no coordinates, UGC delimiters, blocked users filtered) and `makeConfidence('ai_inference')` labels model output honestly (`routes/telegraph.ts:56-57`). But **nothing constrains the generated language to the confidence band of its inputs** — there is no grounding check on the model's claims, only a shape sanitizer (`routes/telegraph.ts:44-58`). |
| S80 | Current Experience value introduces switching cost | **NB** | `grep -riE "switchingCost\|switching_cost\|currentExperience"` → nothing. |
| S81 | Home consumes a server-assembled `UserNowProjection` / equivalent rather than the client querying many domains | **BC** | `routes/compassHome.ts:1-20` — one endpoint assembling bestNextMove, circleActivity, startingSoon, tonightVibe and weatherWindow server-side, with *"every section is backed by real data or omitted (null) — no template cards, no fabricated content"*. The client makes one call. |
| S82 | Home answers "what matters right now"; Compass answers "what should I do about it" | **BC** | Two distinct surfaces: `routes/compassHome.ts` versus `/compass/ask` (`routes/compass.ts`) with its own pipeline. |

### §11 Required tweaks: Trips and Layover

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S83 | `TripWorldContext` projection: current world state, nearby opportunities, disruptions, ExperienceSessions, crew context | **BW** | `compass/CompassTripContext.ts:1-18` is *trip grounding* — day N of M, today's plan items, tomorrow's count. No world state, no opportunities, no disruptions, no sessions. |
| S84 | World Intelligence may propose Trip changes but may not mutate canonical Trip plans; consequential changes pass through Trip Kernel | **BC** | No intel module writes any `trip_*` table; the intel lane's writes are enumerated in `2130:355-360` (grants) and none reaches trips. Trip mutation stays in `services/tripCrew/`, `routes/trips`. |
| S85 | Layover Temporal Freedom Engine intersects feasibility with live Experience value, forecast, friction and safe-return | **BW** | `services/airport/LayoverRecommendationService.ts` + `LayoverSafetyEngine.ts` do feasibility and safe-return. Neither reads `liveClaimRead` (`grep -rn liveClaimRead services/airport/` → nothing), so live experience value, forecast and friction are absent from the intersection. |
| S86 | Peak interception: can the user reach the experience before its useful window decays? | **NB** | No decay-window or interception arithmetic anywhere. |

### §12 Required tweaks: Telegraph

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S87 | Share canonical references to ExperienceState / Opportunity / WorldMoment / SafetyNotice rather than copying stale prose | **NB** | The one Telegraph surface is `POST /telegraph/recommend` (`routes/telegraph.ts:64`), which returns **model-generated prose** — title, reason, locationContext as free strings, with no canonical entity id (`sanitizeRec`, `:44-58`). This is the copied-prose shape the spec forbids. |
| S88 | Shared live objects may indicate that state changed since sharing | **NB** | No shared-object record exists, so nothing can carry a change indicator. |
| S89 `⌀` | Telegraph coordination may consume live intelligence but must not expose anonymous contributors | **BC** | Structurally impossible via the only read path: live envelopes carry *"decision-exposure fields only (no coordinates, contributor ids, or exact cohort counts)"* (`LiveForYouService.ts:18-20`), and `dataRights.ts:144` marks `intel_state_snapshots.distinct_actors` `restricted_no_redistribution`. Vacuous in the sense that Telegraph consumes no live intelligence today. |
| S90 `⌀` | Nearby & Available remains separate from anonymous contribution sensing | **BC** | Separate table family and separate code path: `2260_availability_windows.sql` and `services/rentBuddy/`, which read no intel table (`grep -rn "intel_observations\|liveClaimRead" services/rentBuddy/` → nothing). Vacuous in that anonymous contribution sensing does not exist. |

### §13 Required tweaks: Memories and Passport

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S91 `⌀` | Raw passive sensing must never automatically become Memory | **BC** | Memory is projected from an **enumerated** source set — canonical facts plus `compass_graph_edges` — by `project_all_memory()` (migrations 2184/2186), driven by `lib/memoryProjectionScheduler.ts:4-9`. There is no open ingest into memory. Vacuous in that no passive sensing exists to be excluded. |
| S92 | Bridge through ExperienceSession and outcome/significance eligibility | **BW** | Eligibility and decay exist (`memory_projections`, `memory_sweep_expired()`, `memoryProjectionScheduler.ts:7-9`), but the bridge is a graph-edge projection, not an ExperienceSession — because S54 does not exist. |
| S93 | Passport consumes meaningful visited/experienced outcomes, not raw movement logs | **BC** | `services/passport/PassportProjectionService.ts` and the stamp services project from canonical events and stamps; no passport service reads `location_snapshots`, `location_sessions` or `journey_observations`. |
| S94 | World Intelligence, personal Memory and social location remain separate retention/permission domains | **BC** | `locationPurposes.ts:102-314` — `intel_claim` (consent, derived, 180 d), `aggregate_live_state` (legitimate interest, aggregate, registry TTL), `live_session_sharing`, `journey_observation` (consent, precise, 24 h) and `derived_traveler_state` each carry their own basis, retention, visibility, deletion behaviour and separate-control flag. |

### §14 Required tweaks: Places, Events and Hidden Gems

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S95 | Do not bloat durable `places` rows with current_vibe / current_crowd / current_energy; keep dynamic state in projections | **BC** | `grep -rn "current_vibe\|current_crowd\|current_energy" src/` → **zero hits**, in TypeScript and in SQL. Dynamic state lives in `intel_state_snapshots` (`2130:283-308`) with its own TTL. |
| S96 | Events may expose runtime inferred/official phases, but source classes and truth classes remain distinct | **BC** | `mapProducers/eventContextProducer.ts:124` `eventPhaseAt` derives ongoing/upcoming/ended at read time; `event.status` is a separate contributor claim with its own source class; and the module keeps observed movement and inferred cause in different types (`crowdFlowProducer.ts:60-73`). |
| S97 | Temporary activity must not be forced onto the nearest place ID when ownership is unknown; never assign to the nearest place merely to satisfy a foreign key | **BC** | No nearest-place snapping exists (`grep -riE "nearest place\|nearestPlace\|snap to place"` → nothing). Transient activity is keyed on `zone_id` (a plain text field) and emitted as cell/edge geometry with no place row. |
| S98 | `HiddenGemCandidate` distinct from canonical Hidden Gem approval where the repo already separates candidates/review | **BC** | It does: `hidden_gems.status ∈ {pending, active, hidden, …}` with a real admin queue and duplicate-candidate scoring (`HiddenGemModerationService.ts:198-206,265-305`). |

### §15 Required tweaks: Search, Create and Attention

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S99 | Search can use live state as ranking context while preserving lexical/entity correctness | **BC** | `lib/inputAssistance/liveSuggestions.ts:1-11` attaches a freshness projection and *"nudges the entity's rank slightly via the §15 Freshness component. Nothing else about the suggestion changes"*; canonical entities always outrank `ai_suggestion`. Lexical correctness is owned separately by `dispatchSearch`. |
| S100 | Autocomplete may surface live/inferred suggestions but must label them as current intelligence, not durable metadata | **BC** | `liveSuggestions.ts:12-23` — *"A live label is NEVER manufactured … When live intelligence is off/stale/unavailable/unpromoted, that read returns [] and this attaches NO freshness"*. Eligibility is restricted to place/gem entities (`:24-31`). |
| S101 | Create content and structured intelligence observation must be separate commands; a post saying "dead" cannot mutate CrowdState | **BC** | Two commands: `lib/quickSignal.ts:1-12` maps a chosen option to a canonical claim server-side *"so the client never invents canonical vocabulary"*, reaching `intel_observations` via `IntelCaptureService`. Posts write `posts` and have no path to a claim. |
| S102 | Attention Engine is mandatory: world changes route through relevance, novelty, urgency, half-life, availability, interruption cost and attention budget before NOTIFY / WALL / SILENT / IGNORE | **NB** | No world change produces a notification at all (`grep -rn notif lib/intel*.ts services/intel/ lib/mapProducers/` → nothing). What exists instead is a ten-level notification priority stack with quiet hours and mutes (`compass/CompassNotificationEngine.ts:1-27`) plus dedup/throttle (`services/notifications/NotificationDeduplicationService.ts:16,59`) — a send/suppress filter, not an attention budget, and with no WALL routing option. |

### §16 Required tweaks: Safety and Trust

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S103 | World intelligence evidence/anomaly → SAFETY CANDIDATE → existing safety policy/review → canonical safety assertion | **BW** | The last two stages exist: `safetyNoticeProducer` projects only the already-specialist-reviewed `unsafe_density` claim, and refuses the tempting shortcut of projecting `protected_zones` (`:22-32`). The first two do not: there is **no anomaly detector and no candidate stage**, so nothing ever enters the pipeline. |
| S104 | Source reliability / signal reliability are not the same as person Trust Score | **BC** | `lib/intelScopedTrust.ts:9-22` — a per-scope calibration ledger *"named for what it is … not a ladder, not a public score"*, bridged into the one user-level trust engine as a `trust_events` row under an existing category rather than competing with it. (Liveness caveat: `intel_scoped_trust` (2278) is not in production.) |
| S105 `⌀` | Do not score a user as trustworthy because their passive movement looks "normal" | **BC** | Scoped-trust updates derive from outcome attributions (`intelScopedTrust.ts:26`, `intelOutcomes.ts:1-22` — outcomes are canonical_events with a claim/snapshot envelope), never from movement. `PresenceVerifier` output affects a claim's confidence, not the actor's trust. Vacuous in that passive movement does not exist. |

### §17 Required tweaks: Presence, Rent-a-Buddy, Locate My Friends

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S106 | Shared platform Presence architecture keeping private device / aggregate intelligence / social / trip crew / buddy / public discovery classes distinct | **BW** | The architecture is *declared* and is good — `presence/domain/types.ts:19-52`: a seven-rung precision ladder, `narrowestPrecision` with *"deliberately no `widen` counterpart"*, and per-feature ceilings (`crowd_intelligence: 'presence_only'`, `crew: 'precise'`). But it has no store and no fusion layer (`crowdFlowProducer.ts:383`), only `locateFriends` consumes it, and four other presence models run alongside it (S3). |
| S107 | Reuse low-level sensor/proximity infrastructure where possible, not consent/policy semantics | **BC** | `presence/domain/transport.ts:1-17` is interface-only *"so a transport can be added, swapped, or absent without a feature noticing"*, with `CURRENT_STACK_CAPABILITIES` (`types.ts:148`) stating truthfully that BLE does not exist. Consent stays per-purpose in `locationPurposes.ts`. |
| S108 | LMF may use identity/relay/checkpoints under group permissions; anonymous World Intelligence may not reverse-resolve contributors | **BC** | `lib/locateFriendsSession.ts:61,76` takes its ceiling from `FEATURE_PRECISION_CEILING` rather than re-declaring one (pinned by `test/locateFriendsSession.test.ts:443`). Reverse resolution is blocked on the intel side by envelopes carrying no contributor id and `dataRights.ts:144`. |
| S109 | RAB may consume public/aggregate area intelligence and authorized Buddy presence, but never infer or expose individual anonymous contributors | **BC** | RAB reads no intel table at all (`grep -rn "intel_observations\|intel_state_snapshots\|liveClaimRead" services/rentBuddy/ routes/rentABuddy*.ts` → nothing); the Wall's RAB producer goes through the master gate `services/wall/wallRabGate.ts`. |

### §18 Required platform tweaks

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S110 | Shared temporal semantics: observed_at, effective_from, effective_until, expires_at, freshness, predicted_for | **BW** | Four of six. `observed_at`, `expires_at` (plus `hard_expires_at`) and `captured_at`/`received_at` on `2130:172-179`; `freshness` as a derived state (`mapObjects.ts:121`). **`effective_from`, `effective_until` and `predicted_for` do not exist** — which is why a forecast has no horizon (S45). |
| S111 | Entity reconciliation: observed cluster → Place? Event? Temporary world object? Unknown? | **BW** | Two of four outcomes are representable. `subject_id` is `NOT NULL REFERENCES places(id)` (`2130:142`), so an activity cluster whose owner is **unknown** cannot be stored at all, and there is no temporary-world-object subject class. The prohibition half is honoured (S97); the reconciliation half is not built. |
| S112 | Revocation / lineage: define what revocation removes, expires, prevents and may retain as genuinely de-identified aggregate | **BW** | The first link is exemplary: `erase_intel_for_actor()` (`2130:398-455`) is a single narrow SECURITY DEFINER path, and `2130:449-452` states the retention decision explicitly — derived claims and snapshots survive because *"Deleting them here would destroy other people's contributions"*. The chain past that is undefined because the stages do not exist, and `2130:452` defers recomputation-after-erasure to *"IG-04's responsibility"*. |

### §19 Suggested logical contracts

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S113 | `ExperienceOutcome`: result / calibration / optional feedback | **BW** | `lib/intelOutcomes.ts:1-22` maps outcomes onto `canonical_events` with an exact `payload.intel` envelope, and `intelCalibrationScheduler.ts:1-12` runs a read-only daily calibration report. But the attribution table it feeds (`intel_attributions`, 2277) **is not in production**, and there is no ExperienceSession for an outcome to close. |

### §20 Failure semantics and invariants

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S114 | Schema/permission/infrastructure failure ≠ no activity | **BC** | Refusals are typed and distinguishable everywhere: `crowdFlowProducer.ts:1067` (`SignalReadRefusal` + `familyRefusals`), `intelRetentionScheduler.ts:50-59` (*"an error and a disabled flag both used to return `{purged:0, skipped:true}`, which made a persistently failing sweep indistinguishable from one nobody had switched on"*), `discoveryServePointReport.ts`. |
| S115 | Expired/stale state ≠ current | **BC** | `intel_state_snapshots.expires_at NOT NULL` (`2130:300`) with the reader filtering on it; `MIN_BAND_FOR_LIVE_STATE` (`intelContracts.ts:444`); `FRESHNESS_THRESHOLDS_SECONDS` (`mapObjects.ts:138`); `mayRenderAsLive` (`:126`). |
| S116 | Inference confidence may only decrease through conflict unless new evidence supports an increase | **BC** | `mapAggregation.ts:438-455` takes the **weakest** contributing band and treats a missing band as the weakest — *"silence must not be read as agreement"*; `mapProjection.ts:668-673` — *"a claim can only ever ADD … never overwrite a value the source already asserted with a weaker one"*; conflict caps via `intelConflict.capForConflict` / `MATERIAL_CONFLICT_BAND_CEILING`. (Liveness caveat: the `conflict_state` column comes from 2275, not in production.) |
| S117 | No product surface may fabricate world state to make UI look complete | **BC** | `liveSuggestions.ts:12-19` (no manufactured labels), `LiveForYouService.ts:14-18` (no stale labels, `[]` when not servable), `routes/compassHome.ts:12-14` (*"every section is backed by real data or omitted (null)"*), `worldPulseProducer.ts:47-52` (a sub-k cell and an empty cell serialize byte-identically). |
| S118 | Anonymous intelligence may not be reverse-linked to a Portava account | **BW** | The *published* side is right — aggregates are k-gated and carry no contributor id. The *stored* side fails the §24 checklist item outright: every contribution carries `actor_id uuid NOT NULL REFERENCES public.profiles(id)` (`2130:142`), so the store resolves a contribution to an account trivially, by design. |
| S119 | All consequential canonical mutations use existing command/service/RLS patterns, not client direct writes | **BC** | `2130:352-372` — `authenticated` gets `SELECT` on own rows only and nothing at all on derived state; `intel_state_snapshots` is `service_role` only; the two policies are `USING (actor_id = auth.uid())`. Ratcheted by `scripts/checkSilentSupabaseWrites.ts` and `scripts/rlsDispositions.ts`. |

### §21 Incremental implementation sequence

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S120 | S0: produce a reuse map inventorying consent, contribution, device/session, map projections, intel storage, Wall, Discovery, Compass, schedulers, RLS, outbox and flags | **NB** | No S0 artifact exists **for this spec**. `docs/intelligence-gathering-buildout.md` is the equivalent artifact for the *Intelligence Gathering* spec. (`docs/architecture/sensing-surface-inventory.md` and `intel-spine-liveness.md` were written by sibling agents **during this session, 2026-09-07**, after the tree under census; both state explicitly that no spec was available to them.) |
| S121 | S11: run forecast/vibe in shadow mode and calibrate before aggressive surfacing | **BC** | The discipline is real and repo-wide: `intelCalibrationScheduler.ts:1-12` — a read-only daily report that *"can never certify the gate while any input is uninstrumented … not a green light"*; `lib/qiuShadow.ts`, `lib/discoveryShadow.ts`; per-scope promotion via `intel_live_promoted_scopes`, which has **no writer anywhere** and is documented as a deliberately empty human allowlist (`scripts/checkWriterlessReads.ts:172-181`). |

### §22 PR / repo safety strategy

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S122 | Additive migrations with postconditions; no destructive migration unless separately reviewed | **BC** | Every intel migration read here opens with preconditions and closes with `DO $$ … RAISE EXCEPTION 'POSTCONDITION FAILED'` (`2130:24-64`, `:457-480`; `2295:86-96`). Ratcheted by `scripts/certifyMigrations.ts` and `scripts/checkMigrationLedger.ts`. |
| S123 | Every new server contract gets positive tests, RLS/authz negatives, stale/unknown cases and malformed input cases | **BC** | 40+ intel test files (`src/test/intel*.test.ts`, `crowdFlowProducer.test.ts`, `mapWorldIntelligenceLayer.test.ts`, `crossSystemPrivacy.test.ts`) plus `scripts/rlsDispositions.ts` and `scripts/checkAuthorizationContract.ts` as the authz-negative ratchets. |
| S124 | Use static ratchets for forbidden direct writes, identity joins or bad literals | **BC** | Roughly forty `src/scripts/check*.ts` ratchets, including `checkSilentSupabaseWrites`, `checkWriterlessReads`, `checkEnumLiterals`, `checkNotNullWrites`, `checkLocationPurposes`, `checkDataRights`, `checkSchemaReferences`. |
| S125 | Mutation-prove: no permanent identity link, no single-device crowd, no prediction-as-observation, no anomaly-as-safety, no client-computed vibe | **BW** | Three of five are mutation-proven (`crowdFlowProducer.test.ts` walks serialized output for sentinel actor ids; `privacyGate` k-floor tests; client `freshnessDisplay.test.ts`). **"No permanent identity link" cannot be proven because the link exists** (S19), and "no client-computed vibe" has no vibe to compute (S42). |
| S126 | Feature flags allow shadow/read-only rollout; do not claim LIVE until gate, schema, policy, scheduler, data dependency and production path are satisfied | **BC** | The *mechanism* is exemplary — `2295:93-95` makes it a postcondition failure to seed the flag ON, `check-flag-polarity` classifies every non-`_enabled` flag, and `intelLiveScope` requires per-scope promotion after a density gate. Note the finding this does **not** prevent: `sensing-surface-inventory.md` measured `intel_capture_quick_signal`, `intel_claim_projection_crowd` and `intel_rewards` all TRUE in production against tables that hold zero rows, and four schedulers running against tables that do not exist in production. The rule is built; it was overridden operationally. |

### §24 Developer completion checklist

| id | Requirement | V | Evidence / divergence |
|---|---|---|---|
| S127 | Location contribution and social live-location permissions are separate | **BC** | Four independent controls, each `requiresSeparateControl: true` in `locationPurposes.ts`: `intel_contribution_consent` (2172), `route_flow_contribution_consent`, `user_location_preferences.journey_observation_enabled` (`locationPurposes.ts:268`), and `live_session_sharing` (`:118`). |

---

## PR #475 delta — the only sensing-attributable work that exists

`0597a245` is **not in HEAD** and none of its files is in the worktree, so it contributes nothing
to the numbers above. Read from the ref (`git show pr/475:<path>`), it is real and well-built:
`sensing_anon_contributions` has **zero foreign keys of any kind**, `expires_at NOT NULL` with
`CHECK (expires_at <= created_at + interval '72 hours')` so a long-lived row is unrepresentable,
a server-peppered rotating `contributor_token` per `rotation_epoch`, an ordinal `signal_bucket`
with no `value`/`claim_type`/free text, and three apply-time postconditions that fail the
migration if a FK, an account-shaped column name, or a lifecycle column name appears
(`pr/475:src/migrations/2315_sensing_anon_contributions.sql:107-193, :302-400`).

**If it were merged and applied**, it would move exactly four verdicts, and would not move CORRECT%
by much:

| id | Now | With #475 | Why |
|---|---|---|---|
| S18 rotating contribution ids | NB | **BC** | `sensingAnonStore.ts:38-55` — epoch secret → commitment → server-peppered token; stable within an epoch, unlinkable across. |
| S19 no permanent user FK | BW | BW (unchanged) | The store carries no FK, but `intel_observations.actor_id` is untouched and remains the only contribution table with a writer. The ruling permits both to coexist. |
| S26 raw retention short | BW | **BC** for the anon store | 72 h structural cap. Unchanged for `intel_observations`. |
| S112 revocation/lineage | BW | BW (improved) | `purge_sensing_contributions_for_token()` proves ownership cryptographically without an identity — a genuinely new capability — but the lineage past aggregate still has no stages. |

Net: **+2 BC, −2 NB** → CORRECT% 67/127 = 52.8 %, CONSTRUCTED% unchanged at 81.9 %,
spec-attributable CORRECT% = **2/127 = 1.6 %**.

`docs/architecture/sensing-input-gap.md` enumerates the thirteen layers between a device and a
stored anonymous contribution and finds **none of layers 1–8 exists**: no device secret custody,
no client hash primitive, no reduction pipeline, no HTTP route (ingest, revoke or read), no auth
posture decision, no abuse budget that is not keyed on an identity, no `groupTag` producer, no
feature flag, no scheduler calling the TTL sweep, and no consumer of a cohort aggregate. That is
why the delta is two rows and not twenty.

---

## Why I disagree with 56.4 % / 32.1 %

I cannot reproduce those numbers and neither can anyone else — no denominator, no requirement
list, no citations were recorded, and `sensing-surface-inventory.md` says the same independently.
Reconstructing backwards from the commit message (35 items counted implemented, CORRECT 32.1 %)
implies a denominator near **109** and roughly 62 constructed. Mine is 127 / 104 / 65. So the
disagreement is not mainly about the denominator — it is about **19 requirements' worth of
verdicts**.

The three places I believe the old number was too harsh:

1. **It appears not to have credited the prohibition-style requirements.** §2, §16, §20 and much
   of §7 are things the system must *never* do, and Portava's map and intel layers enforce a
   striking number of them structurally — cause hypotheses that cannot carry a count, a freshness
   function gated on source class rather than timestamp, a crowd level that maps to `null`
   activity, an empty cell and a sub-k cell that serialize byte-identically. Twenty-three of my 65
   BUILT-AND-CORRECT verdicts are prohibitions with a real enforcing artifact.

2. **It appears to have scored the surface sections against the spec's vocabulary rather than its
   responsibilities**, when §19 explicitly says the names *"describe responsibilities"* and warns
   against blind materialisation. `ExperienceState` does not exist and I scored that NOT-BUILT —
   but "Home consumes a server-assembled projection rather than the client querying many domains"
   is satisfied by `compassHome`, and "HiddenGemCandidate distinct from approval" is satisfied by
   `hidden_gems.status`, and those are the requirement, not the noun.

3. **It counted 35 items and I count 65 — but it also counted the same machinery.** The gap is
   mostly items 1 and 2, not a disagreement about `crowdFlowProducer` or `privacyGate`.

Where I agree with it completely, and would put more weight on than either percentage:

- **Attribution is zero.** Not one artifact in the tree cites this spec. Every correct verdict is
  work done for the Intelligence Gathering, Map, Wall, Input-Intelligence or Presence programmes.
- **The real gap is the input layer**, and that judgement survives my higher number intact:
  the sensing input + inference core scores **22.6 % correct**, and §4.1's device boundary,
  §4.2's contribution session, §5.2's Vibe inference, §5.3's ExperienceState and §5.4's
  ExperienceSession are all NOT-BUILT with nothing partial behind them.
- **`intel_observations.actor_id NOT NULL REFERENCES profiles(id)` is the spec's named
  prohibition, violated by the only contribution table with a writer.** Both S19 and S118 turn on
  that one line.

And one thing neither number said, which I would put above both of them: **the machinery that the
correct column counts has, in production, never produced a row.**

---

## What could not be verified, and why

Only **one** requirement is CANNOT-VERIFY as a requirement:

| id | Requirement | Why it cannot be settled from the tree |
|---|---|---|
| **S17** | TLS in transit and encrypted storage at rest | `app.ts:26` sets security headers via `helmet()`, but TLS termination, HSTS enforcement and Supabase's at-rest encryption are properties of the deployment and the managed platform. Nothing in the repository can prove or disprove them. Settling it needs the hosting configuration and the Supabase project settings, not a file. |

Beyond that single requirement, **eleven verdicts are code-correct but carry an unresolved
production-data or production-schema caveat**. These are *not* folded into CANNOT-VERIFY — the
code question is settled — but the effect of the code is not:

| Verdict | What is unresolved | What would settle it |
|---|---|---|
| S22 sensitive-location suppression (BC) | `protected_zones` ships empty by design; the correct gate currently suppresses nothing | a production row count of `protected_zones` |
| S13, S23, S37 privacy/independence gates (BC) | never exercised — all intel tables hold zero rows | any production observation |
| S41 flow engine (BC) | `route_flow_contribution_consent` has no writer and no opt-in endpoint, and `MIN_SIGNAL_FAMILIES = 2` with only two families wired, so `crowd_flow` cannot publish today (`checkWriterlessReads.ts:181-190`) | a privacy-policy decision, then an opt-in surface |
| S104 scoped trust, S113 ExperienceOutcome (BC/BW) | target `intel_scoped_trust` (2278) and `intel_attributions` (2277), **absent from production** | applying 2277–2279, or removing the schedulers |
| S116 confidence monotonicity (BC) | the conflict cap reads `conflict_state` from 2275, **absent from production** | applying 2275 |
| S121 shadow calibration (BC) | `intel_calibration_report` flag is absent from production; the daily report never runs there | seeding the flag |
| S126 flag discipline (BC) | the mechanism is right and was overridden: three flags are TRUE in production against migrations that seed them false | an operator record of who flipped them |
| S1, S2 no-second-store (BC) | verified against the migration chain, which declares 15 `intel_*` tables where production has 10 | reconciling CI and production schema |

Three structural limits on this census, stated so a re-run can improve on them:

1. **Static writer attribution is incomplete, by the repo's own analyzer's admission.**
   `scripts/checkWriterlessReads.ts:39-41`: *"A dynamic `.from(expr)` anywhere makes attribution
   incomplete, and the run says so rather than pretending otherwise."* Every "nothing writes X" or
   "nothing reads X" claim here inherits that caveat. A `from("table")` grep misses variable and
   RPC access — I used it only to *find* candidates, never to conclude absence without also
   reading the module.

2. **Client-side behaviour is asserted from code, not from a device.** S57 (clients compute no
   world truth) and S28/S29 (no device sensing) were established by reading
   `travel-buddy-standalone/src` and its dependency manifest. A native module reached through a
   dynamic import from a path I did not open would not appear.

3. **No database was queried by me.** Production facts in this document come from the supplied
   ground truth and from the two sibling documents that did measure it
   (`intel-spine-liveness.md`, `sensing-surface-inventory.md`). Where those two disagree with a
   migration's seed value, they win — a migration file is not evidence of live state.

---

## 1. The rows the tree had already earned, re-derived — and the anonymous store executed

**Read against the branch `claude/sensing-lane` (from `802fee52` on
`claude/sweet-fermat-fmx7up`), 2026-09-12, by the Sensing lane.** This is the
first pass that has read a verdict in this document against the code. The
CORRECTION HEADER above records that the tree had moved before the body was
committed and that a later "completion pass" recomputed **78** and then **83**
BUILT-AND-CORRECT without editing a row. Those figures were sentences about
the objects; none of them was re-derived, and they were counted under this
document's original convention — *"code that is correct and would run"*. This
section re-derives every row that convention would have moved, and one
cluster of rows it never looked at (the Map behind migration 2350, the
Discovery candidate behind 2361, the Wall's §5.1 vocabulary), and grades them
under the bar `census-trips.md` §40 states and every Trips section since has
held to:

> a row is **C** when the thing it names is built, pinned by a test that was
> watched go red under a mutation of the code it pins, and **reached** — from a
> registered surface (behind a flag seeded FALSE is fine), from a registered
> scheduler, or, for a prohibition, by an artifact that refuses the violation.
> A row whose thing is built, tested and mutation-proven but reached by
> **nothing**, and cannot be reached without an owner decision, is **W** with
> that stated — exactly as Trips graded TR334, TR342 and TR416.

That bar is stricter than the one the body used, which is why this section
lands at **77** and not 83: the anonymous ingest path (store → policy →
session → aggregate → presence / vibe / differencing / lineage) is built end to
end, proven on a database below, and reached by nothing on both ends — no
route may write it and no surface may read an aggregate until the owner
decides `SENSING_AUTH_POSTURE`
(`docs/architecture/sensing-auth-posture-decision.md`, decisions #1, #2 and
#9 of `sensing-input-gap.md` §3.2). Thirteen rows on that path are graded **W**
here with that reason, twelve of which the completion pass had called C. Every
mutation named below was applied to a backup-restored file and the suite run
red and then green; the two database rehearsals are apply → rollback → red →
apply → green on the lane's own replica (`portava_sensing`), never on
portava-ci and never on production.

### 1.1 What was built, and where

- **The anonymous store, executed** —
  `test/db/sensingAnonStore.db.test.ts:134#foreign` runs 2315, 2340 and 2480
  on the local replica as the roles the grants name. The catalog holds no
  foreign key and no identity-shaped column and RLS is on with no user policy
  (`migrations/2315_sensing_anon_contributions.sql:343#installation_id`); a
  user role cannot read the table and service_role cannot UPDATE a row
  (`test/db/sensingAnonStore.db.test.ts:144#UPDATE`;
  `migrations/2340_sensing_anon_replay_and_time_bounds.sql:137#service_role`);
  a row past 72 hours is unrepresentable
  (`migrations/2315_sensing_anon_contributions.sql:171#sensing_anon_contributions_ttl_check`).
  A replay of one (cohort, contributor) is a unique violation on exactly the
  replay index and the second row never exists
  (`test/db/sensingAnonStore.db.test.ts:168#replay`;
  `migrations/2340_sensing_anon_replay_and_time_bounds.sql:107#sensing_anon_contributions_replay_idx`);
  forty writes from one device are one row, and the aggregate over what the
  database returned is one contributor, below k
  (`test/db/sensingAnonStore.db.test.ts:178#forty`). A bucket two minutes
  ahead of, or 73 hours behind, its `created_at` is a check violation and the
  edge of the window is accepted
  (`test/db/sensingAnonStore.db.test.ts:193#bucket`;
  `migrations/2340_sensing_anon_replay_and_time_bounds.sql:123#sensing_anon_contributions_time_bounds_check`).
  One device in two epochs is two unrelated tokens — the device folds the
  epoch into its secret and the server folds it into the token, each pinned on
  its own (`test/db/sensingAnonStore.db.test.ts:220#oneCommitment`;
  `lib/sensingAnonStore.ts:192#deriveEpochSecret(`;
  `lib/sensingAnonStore.ts:211#deriveContributorToken(`) — and revealing one
  epoch's secret revokes that epoch only, through the SQL function that sees an
  epoch and a token and nothing else
  (`test/db/sensingAnonStore.db.test.ts:209#epochs`;
  `migrations/2315_sensing_anon_contributions.sql:239#revoke_sensing_contributions(`);
  both functions refuse `authenticated`
  (`test/db/sensingAnonStore.db.test.ts:241#service_role`). The purge takes its
  instant and a second pass deletes nothing
  (`test/db/sensingAnonStore.db.test.ts:250#purge`;
  `migrations/2315_sensing_anon_contributions.sql:216#purge_expired_sensing_contributions(`).
  Then the part no unit suite could do: **k** contributors in six parties
  written fifteen minutes ago, read back from the database, clear the real
  privacy gate, and k − 1 do not; the presence state built from the real
  aggregate is `observed` with an unlabelled ordinal and `few` coverage at k
  and `unknown` on every axis below it, and nothing the database returned
  appears in it (`test/db/sensingAnonStore.db.test.ts:264#privacy`;
  `lib/sensingCoverageAggregate.ts:295#aggregateSensingCohort(`;
  `lib/sensingPresenceState.ts:133#buildSensingPresenceState(`); one more
  contributor is not a new publication and the previous value is served
  (`test/db/sensingAnonStore.db.test.ts:320#evaluateDifferencing(agg,`); the
  in-memory revocation model predicts exactly what the SQL function does to a
  fresh read (`test/db/sensingAnonStore.db.test.ts:330#modelSensingRevocation(readCohort(cohortKey),`);
  fifteen contributors with no party tag earn no group credit on the database
  either (`test/db/sensingAnonStore.db.test.ts:340#derived,`). And 2480's
  sessions: a session stores only the bearer's HMAC, its budget is consumed
  atomically in SQL and refused at zero, `unknown` / `not_started` / `expired`
  / `revoked` are told apart, UPDATE is not a path, and the purge removes the
  revoked and the expired (`test/db/sensingAnonStore.db.test.ts:360#budget`;
  `migrations/2480_sensing_contribution_sessions.sql:126#sensing_session_consume(`);
  a scope outside §3's seven verbs and a lifetime past 72 hours are check
  violations, and the contribution store carries no session column
  (`test/db/sensingAnonStore.db.test.ts:408#seven`;
  `migrations/2480_sensing_contribution_sessions.sql:113#sensing_contribution_sessions_scopes_check`).
  The replica carries 2481 because the harness replays every file, so a
  session row names an issuing profile there and an anonymous one is
  unrepresentable — the harness's state, recorded as such, not a posture
  decision. **Rehearsed:** `db/rollback/2026-09-07-2340-sensing-anon-replay-and-time-bounds-rollback.sql`
  applied → the replay, one-device and time-bounds cases red (3) → 2340
  re-applied → 13 / 13; `db/rollback/2026-09-07-2481-sensing-sessions-option-a-issuer-rollback.sql`
  then `db/rollback/2026-09-07-2480-sensing-contribution-sessions-rollback.sql`
  applied → the two session cases red → 2480 and 2481 re-applied → 13 / 13.
  The suite cleans both tables and its seeded profile after itself (0 rows
  either side, measured).
- **Two pins no suite held** — `test/sensingCensusRederivation.test.ts:36#server`
  pins the server-side epoch fold separately from the device-side one: the
  first mutation of the server fold stayed **green** (46 / 46) because the
  device layer already rotates the commitment, so the layer was unpinned and
  is now pinned on its own; `test/sensingCensusRederivation.test.ts:54#viewer,`
  pins that the Map's Experience fold names no viewer, user, profile,
  preference or taste and that a preference-shaped field on its input changes
  nothing in the state.
- **The S0 map's summary, corrected** —
  `docs/architecture/sensing-s0-reuse-map.md:220#CORRECTION`: the §13 table
  counts five contracts truly missing, six reusable or extendable and one
  blocked; the sentence beneath it said four / five / three, and two of its
  rows name the wrong object (recorded beside them, not rewritten).

### 1.2 What was re-derived, row by row

**(a) The anonymous path — built end to end, proven on the database, reached by nothing until the owner decides.**
`lib/sensingAuthPosture.ts:45#undecided` is the owner's switch (it read `undecided` when this was written; **it reads `anonymous_capable` since 2026-09-16 — see §17**) and
`lib/sensingAuthPosture.ts:118#sensingEligibility(` refuses every caller while
it reads that; `test/sensingAnonStore.test.ts:643#route` asserts no route
touches the store — **superseded 2026-09-25**: that assertion is now a preserved
QUOTATION in the file's own header, and what the suite asserts in its place is the
stronger property that EXACTLY ONE route reaches the store and it is the registered
ingest route (`test/sensingAnonStore.test.ts:705#exactly`; §27.3 re-aimed it when the session issuer became the one other route importing a store module, for pure helpers only — the case now asserts exactly one route WRITES), which zero also fails. So: **S18** (rotating identifiers, N → W): the derivation
exists at two layers and is executed on the database; no writer is registered.
**S20** (eligibility separated from ingest; opaque credential, N → W): the
separation is code — eligibility in one module, the credential in another
(`lib/sensingContributionSession.ts:105#buildSensingSessionRow(`), the row
shape in 2480 with no identity column — and it admits nobody. **S30**
(`IntelligenceContributionSession`, N → W): all eight §4.2 properties are
bound to the primitive that owns each
(`lib/sensingContributionPolicy.ts:66#CONTRIBUTION_PURPOSE_SCOPES`) and the
issued half is a table with a budget consumed in SQL; nothing issues one.
**S25** (seven distinct permissions, W → W): the verbs are distinct in the
policy, in the session row's scope CHECK and in admission
(`lib/sensingContributionPolicy.ts:275#scope_not_granted`), and the ingest
that would enforce them does not exist; the intel human-claim consent stays
one boolean by design. **S33** (replay and rate limit per credential, W → W):
both now keyed on the credential, not the account — the replay index and the
session budget, both executed — and the ingest they guard is the owner's.
**S35** (impossible timestamps, malformed precision, invalid scopes, stale
credentials, W → W): all four rejections exist and three are executed on the
database (`lib/sensingAnonStore.ts:524#observed_at_in_future`;
`lib/sensingContributionSession.ts:153#validateSensingSession(`); the row's
"two of the four are unimplementable" no longer holds, and the ingest does
not. **S39** (Presence engine → aggregate + coverage, W → W): the engine
builds an observed / unknown state from the real gate's decision, names no
person (`lib/sensingPresenceState.ts:69#presence:`), and no surface consumes
it (decision #9). **S24** (anti-differencing, W → W): the control the row
called absent exists (`lib/sensingDifferencingGate.ts:63#minDelta`) and holds
over two real reads; rare-path suppression stays where it was; nothing
publishes an aggregate for the gate to guard. **S111** (four reconciliation
outcomes, W → W): all four are representable and proximity is never ownership
(`lib/sensingSubjectReconciliation.ts:55#OWNERSHIP_EVIDENCE`;
`lib/sensingSubjectReconciliation.ts:104#temporary_world_object`); the
canonical `subject_id NOT NULL` stands and the resolver has no caller.
**S112** (revocation lineage, W → W): defined per stage as data
(`lib/sensingRevocationLineage.ts:60#SENSING_REVOCATION_EFFECT`), executable,
and proven to match the SQL on a real cohort; the stages past aggregate exist
now and the session and memory stages are "prevented" because S54 does not
exist. **S42 / S51 / S52** (the Vibe engine, its signals, its state): the
engine is guarded and pinned (`lib/vibeInference.ts:179#inferVibe(`), its
output carries every §5.2 field, and **not one of its seven candidate signals
has a producer** — client capture is decision #6 — so S42 stays W, and S51
and S52 move N → W: a state nothing can populate is built, not correct.

**(b) The prohibition the engine enforces.** **S9** (rapid movement ≠
dancing, N → **C** `⌀`): high energy with arrhythmic or unbounded motion cannot
raise dance likelihood and unknown periodicity yields null
(`lib/vibeInference.ts:293#VIBE_MIN_PERIODICITY_FOR_DANCE`;
`test/vibeInference.test.ts:51#arrhythmic`), the artifact this document's own
rule for prohibitions asks for. Vacuous in the sense S22 is: the engine it
guards is called by nothing.

**(c) The shared truth vocabulary — on live wires.** **S48** (seven truth
classes, W → **C**): `lib/truthClass.ts:47#TRUTH_CLASSES` is the vocabulary
verbatim with CORROBORATED representable and a fail-weak combinator
(`lib/truthClass.ts:99#weakestTruthClass(`); the Wall serves a class and a
coverage on every Live For You item today
(`services/wall/LiveForYouService.ts:278#truthClass:`;
`test/wallTruthClass.test.ts:229#EVERY`) and derives `corroborated` from
independent sources (`test/wallTruthClass.test.ts:56#corroborated`); the Map
stamps the same class behind 2350's flag. **S110** (six temporal semantics,
W → W): the shared envelope carries all six and enforces `predicted_for` iff
`predicted` (`lib/experienceTruth.ts:66#TemporalEnvelope`;
`lib/experienceTruth.ts:102#predicted_for_without_predicted_class`), and
`predicted_for` reaches the wire on the temporal route; `effective_from` and
`effective_until` are carried only by the callerless sensing states, so four
of six are served, up from four of six declared. **S49** (every consumed
state carries all four fields, W → W): Wall yes, Map yes behind the flag,
Discovery's candidate carries truth class, confidence and freshness and **no
coverage** (`lib/discoveryCandidate.ts:151#DiscoveryCandidate`), Compass's
states carry none of the four.

**(d) The Map behind migration 2350 — three flags seeded FALSE, wired, route-tested.**
`migrations/2350_map_sensing_projection_flags.sql:74#INSERT` seeds
`map_experience_state_enabled`, `map_world_moments_enabled` and
`map_display_resolver_enabled` FALSE and refuses to commit them ON;
`routes/mapProjection.ts:543#map_experience_state_enabled` reads all three
fail-closed, and `test/mapSensingProjectionGates.test.ts:131#ABSENT` proves
that with every flag absent — production's state — not one new field reaches
the wire while the live claims still flow. **S43** (Experience engine, N →
**C**) and **S53** (the §5.3 composite, N → **C**):
`lib/mapExperienceState.ts:220#buildExperienceState(` folds the claims the
gateway already reads into the spec's six-branch tree, each populated leaf
from one claim type and every leaf without a producer null, never a default
(`test/mapExperienceState.test.ts:147#null`); the fold reads no personal
preference (§1.1's pin); it is served on `payload.experienceState` behind the
flag (`lib/mapProjection.ts:788#experienceState`;
`routes/mapProjection.ts:1012#experienceState:`;
`test/mapSensingProjectionGates.test.ts:165#map_experience_state_enabled`).
**S59** (ExperienceState on the place object, not separate pins, W → **C**):
the same fold, onto the same object, and no new kind. **S64** (truth /
freshness / coverage metadata; predicted visibly distinct, W → **C**): the
object carries `truthClass` and `coverage` (`lib/mapObjects.ts:456#truthClass?:`;
`lib/mapProjection.ts:807#truthClass:`) and every forecast object on the
temporal route is stamped `predicted`
(`routes/mapProjectionTemporal.ts:660#predicted`;
`test/mapSensingProjectionGates.test.ts:335#predicted`). **S60** (world_pulse
promoted into the seven change types, W → **C**) and **S44** (World Dynamics
— change, anomalies, hotspots, rhythm; no cause when unknown, W → **C**):
`lib/mapProducers/worldMomentProducer.ts:71#WORLD_CHANGES` is the spec's seven
verbatim; each rides its own published evidence and carries the truth class it
earns — event spillover rests on an inferred cause block and is `inferred`,
never observed (`lib/mapProducers/worldMomentProducer.ts:109#WORLD_CHANGE_TRUTH`;
`test/mapWorldMoments.test.ts:193#INFERRED`); anomaly is `unexpected_activity`
(`test/mapWorldMoments.test.ts:183#unexpected`); hotspots are the pulse and
rhythm is `city_model` (`lib/mapProducers/cityModelProducer.ts`); a sub-floor
cell and a quiet cell serialize identically; wired at
`routes/mapProjection.ts:1303#attachWorldMoments(pulses,` and served with
`moment: null` when nothing changed
(`test/mapSensingProjectionGates.test.ts:272#map_world_moments_enabled`).
**S65** (display resolver — safety, mode, zoom, intent, relevance, W → **C**):
`lib/mapDisplayResolver.ts:268#resolveDisplay(` runs between ranking and
paging, the band sets the budget, the mode allocates it across classes, the
intent reorders within a tier, safety notices are never budgeted, and every
drop is counted by kind (`routes/mapProjection.ts:1325#resolveDisplay(ranked,`;
`test/mapSensingProjectionGates.test.ts:195#map_display_resolver_enabled`).
**S38** (coverage tracked separately from activity, W → **C**): the Map
object now carries `coverage` beside `activity` (`lib/mapObjects.ts:457#coverage?:`),
folded from the read path's own cohort bucket
(`lib/mapExperienceState.ts:164#foldCoverage(`), the Wall carries it beside
its state, and the sensing presence state carries it beside an ordinal.
**S66** (safety outranks opportunity across surfaces, W → W): on the Map an
object at or within 100 m of a notice loses its promotion
(`lib/mapDisplayResolver.ts:226#applySafetyPrecedence(`), and Compass now
EXCLUDES a Live `unsafe_density` subject before ranking behind an env gate
(`compass/CompassLiveConstraints.ts`;
`test/compassCensusGates.test.ts:263#unsafe_density`); Discovery's ranker
still reads no safety state, so a noticed place can still rank there. **S40**
and **S45** stay W: crowd momentum is still a human trajectory tap, not a
computed arrival/departure balance, and a forecast now has a horizon and a
class but no calibration attached.

**(e) Discovery behind 2361.** **S70** (DiscoveryCandidate with why-now,
why-for-user, confidence, freshness, truth class, W → W): built and wired
into `GET /discovery` behind `discovery_candidate_projection_enabled`
(`lib/discoveryCandidate.ts:140#DISCOVERY_CANDIDATE_PROJECTION_FLAG`), and
`whyNow` is always null (`lib/discoveryCandidate.ts:159#whyNow:`) because no
live producer exists for a place on that surface — the module says so itself.
Built, wrong on the one field the row is named for.
*(Re-anchored 2026-09-12 by §7: both line numbers drifted when §7 gave the
field a producer. **SUPERSEDED BY §7** — `whyNow` is no longer always null;
`lib/discoveryLiveRank.ts` produces it and `lib/discoveryCandidate.ts:241` copies
it. The sentence is left standing as §1 measured it; §7.2 moves the row.)*

**(f) The mutation list, and the audit artifact.** **S125** (W → **C**):
all five invariants the row names are mutation-proven now — no permanent
identity link on the World Intelligence store (2315's postconditions, the
catalog case, the tripwire; the canonical intel FK is for human claims and is
the owner's ruling), no single-device crowd (forty writes → one contributor
on the database; the replay key rolled back → red), no prediction as
observation (`test/truthClass.test.ts:41#CORROBORATED`'s property tests and
the temporal stamp, both red under mutation), no anomaly as safety
(`lib/mapProducers/safetyNoticeProducer.ts:22-32` refuses the fallback and
`experienceTruth` has no safety member), no client-computed vibe
(`test/vibeInference.test.ts:200#client` walks the client tree; a planted
probe turned it red). **S120** (the S0 reuse map, N → **C**):
`docs/architecture/sensing-s0-reuse-map.md` inventories consent, route-flow
contribution, device/session, map projection, intel storage, Wall, Discovery,
Compass, schedulers, RLS, outbox and flags — every item the row lists — and
its summary arithmetic is corrected in §1.1. A document is falsified by
reading, not by a test; none applies.

### 1.3 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S9 Rapid movement ≠ dancing | N | **C** | `⌀` The Vibe engine caps dance likelihood at 0.1 under arrhythmic or unbounded motion and answers null under unknown periodicity; mutation M5 (the contradicted branch removed) turned two cases red. Vacuous: the engine is called by nothing. |
| S18 Short-lived rotating contribution identifiers | N | **W** | Two-layer rotation built and executed on the database, revocation by epoch secret executed; no writer is registered and none may be until `SENSING_AUTH_POSTURE` is decided. Mutations M1 and M1b each red. |
| S20 Eligibility separated from ingest; opaque credential | N | **W** | Eligibility, credential and session are three modules and a table with no identity column; eligibility refuses everyone while the posture reads `undecided` (M12 red). Built, and admitting nobody by owner decision. |
| S24 Anti-differencing and rare-path suppression | W | **W** | The anti-differencing gate the row called absent exists and holds over two real reads (M4 red); rare-path suppression stands; nothing publishes an aggregate for it to guard. |
| S25 Seven verbs as distinct permissions | W | **W** | Distinct in the policy, the session's scope CHECK and admission (M10 red, the scope CHECK executed); the ingest that would enforce them is the owner's; intel human-claim consent stays one boolean. |
| S30 `IntelligenceContributionSession` | N | **W** | All eight §4.2 properties bound to their owning primitives and the issued half a table whose budget is consumed in SQL (M11 red; 2480 rolled back → red); nothing issues a session. |
| S33 Replay and rate limit per credential | W | **W** | Both keyed on the credential now — the replay index (M2 red; rolled back → red) and the session budget (M11 red) — and the ingest they protect does not exist. |
| S35 Reject impossible timestamps, malformed precision, invalid scopes, stale credentials | W | **W** | All four rejections exist (M3, M10, M11 red; the time-bounds CHECK executed and rolled back → red); the row's "two are unimplementable" is false now, and there is no ingest to reject anything. |
| S38 Track coverage separately from activity | W | **C** | `coverage` beside `activity` on the Map object behind 2350 (M15 red through the route), beside the state on every Wall item (M19 red), beside the ordinal on the sensing presence state (M8 red, executed on real rows). |
| S39 Presence engine → aggregate + coverage; no person identity | W | **W** | Built from the real gate's decision, observed / unknown only, names no person (M8 red; executed on k and k − 1 real contributors); no surface consumes it (decision #9). |
| S42 Vibe engine → VibeState; no literal behaviour without evidence | W | **W** | The engine and its guards exist and are pinned (M5 red); none of its inputs has a producer. |
| S43 Experience engine → ExperienceState; no personal preference as world truth | N | **C** | The fold over the gateway's live claims, six branches, null where no engine exists, reading no viewer preference (M20 red); served behind `map_experience_state_enabled` and route-tested. |
| S44 World Dynamics → WorldMoment; no cause when unknown | W | **C** | Change (seven moments), anomaly (`unexpected_activity`), hotspots (`world_pulse`), rhythm (`city_model`); cause only from an inferred block, classed `inferred` (M18 red); behind `map_world_moments_enabled`, route-tested. |
| S48 Seven canonical truth classes | W | **C** | One vocabulary, CORROBORATED representable and produced, fail-weak composition (M9 red); on the Wall's wire today and on the Map's behind the flag. |
| S51 Vibe inferred from motion energy, periodicity, … | N | **W** | The inference over exactly those signals exists and is guarded; not one signal is produced anywhere (S28, decision #6). |
| S52 `VibeState` carries energy, sociality, dance_likelihood, volatility, momentum + truth metadata | N | **W** | The state carries every field named, with truth class always `inferred` and a band below the live floor; nothing can populate it. |
| S53 `ExperienceState` composite | N | **C** | Crowd / Vibe / Behavior / Friction / Dynamics / Truth in the spec's shape on `payload.experienceState`; leaves with no producer are null, never fabricated (M15 red through the route). |
| S59 Server-built ExperienceState on place/event projections, not separate vibe pins | W | **C** | The same fold onto the same object, no new kind (M15 red). |
| S60 world_pulse promoted into seven change types | W | **C** | Heating up, forming, moving, clearing, unexpected activity, event spillover, traveler surge — each from its own published evidence, a quiet cell and a sub-floor cell identical (M18 red). |
| S64 Truth / freshness / coverage metadata; predicted visually distinct | W | **C** | `truthClass` and `coverage` on the object, `predicted` stamped on every forecast object (M15, M16 red through both routes). |
| S65 Display resolver / clutter budget | W | **C** | Safety never budgeted and constraining, band budget, mode shares, intent affinity within a tier, drops counted by kind (M17 red through the route and the unit suite). |
| S66 Safety outranks opportunity; never "best move now" | W | **W** | Map: promotion stripped near a notice (M17 red). Compass: a Live `unsafe_density` subject excluded before ranking, env-gated. Discovery: the ranker reads no safety state. Two of three surfaces. |
| S70 Server-built DiscoveryCandidate | W | **W** | Wired into `GET /discovery` behind 2361's flag with truth class, confidence, freshness and why-for-user; `whyNow` is null on every row because no live producer exists for a place there. |
| S110 Six shared temporal semantics | W | **W** | The shared envelope carries all six and enforces `predicted_for` iff `predicted` (M7 red); `predicted_for` is on the temporal wire; `effective_from` / `effective_until` are carried by callerless states only. |
| S111 Reconciliation: Place / Event / Temporary world object / Unknown | W | **W** | All four representable and proximity never ownership (M6 red); the canonical `subject_id NOT NULL` stands and the resolver has no caller. |
| S112 Revocation lineage | W | **W** | Defined per stage, executable, and proven to match the SQL on a real cohort (M14 red; revocation executed); the session and memory stages are prevented only because nothing bridges to them. |
| S120 S0 reuse map | N | **C** | `sensing-s0-reuse-map.md` exists for this spec and inventories every item the row lists; its summary arithmetic corrected. No test applies to a document. |
| S125 Mutation-prove the five invariants | W | **C** | All five proofs exist and each was watched red: identity link (catalog, tripwire), single-device crowd (forty writes, replay key rolled back), prediction-as-observation (M9, M16), anomaly-as-safety (refused producer, no safety member), client-computed vibe (planted probe, M13). |

**Held, with the reason.** **S17** stays X: the code half is answerable and
built (HSTS via `helmet()`, peppered tokens, the pepper mandatory before any
write); the deployment half is not a file. **S19** and **S118** stay W:
`intel_observations.actor_id NOT NULL REFERENCES profiles(id)` is the owner's
ruling for human claims, the anonymous store carries no FK, and which of the
two postures makes the World Intelligence path FK-free "without exception" is
the undecided decision. **S21**, **S28**, **S29** and **S32** stay as they
are: on-device reduction, the nine device features, acoustic capture and the
signal ingest are decisions #1, #2 and #6, and this lane does not take them.
**S26** stays W: the anonymous half is closed (72 h structural, the sweep
registered at `src/index.ts:164#startSensingRetentionScheduler();`) and the
intel raw purge is behind `intel_contribution_retention_enabled`, FALSE in
production, at 180 days. **S3** and **S106** stay W: `src/presence/domain/`
is unchanged since Phase 0 — types and a transport interface, no store, no
fusion layer. **S40**, **S45**, **S46**, **S49**, **S55**, **S56**, **S66**,
**S68**, **S70**, **S72**, **S73**, **S74**, **S76**, **S78**–**S80**,
**S83**, **S85**–**S88**, **S92**, **S102**, **S103**, **S113** and **S54**
hold for the reasons their rows give; §1.2 re-derives S40, S45, S49, S66 and
S70 and moves none. **S22**, **S89**–**S91** and **S105** hold C and stay
vacuous. **S97** holds C with stronger evidence: the absence the row rested on
is now guarded by a resolver with no distance threshold
(`test/sensingSubjectReconciliation.test.ts:27#PROXIMITY`).

### 1.4 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| M1 | S18 | `lib/sensingAnonStore.ts` | the epoch dropped from the server token HMAC — **stayed green (46 / 46) on the first run**, because the device layer already rotates the commitment; pinned separately, then 1 red | 1 | 0 |
| M1b | S18 | `lib/sensingAnonStore.ts` | the epoch dropped from the device epoch-secret HMAC | 1 | 0 |
| M2 | S33, S125 | `lib/sensingAnonStore.ts` | 23505 no longer a duplicate | 2 | 0 |
| M3 | S35 | `lib/sensingAnonStore.ts` | a future observation accepted | 2 | 0 |
| M4 | S24 | `lib/sensingDifferencingGate.ts` | the minimum delta lowered to 1 | 4 | 0 |
| M5 | S9, S42 | `lib/vibeInference.ts` | the contradicted-evidence branch removed | 2 | 0 |
| M6 | S111 | `lib/sensingSubjectReconciliation.ts` | proximity made ownership | 4 | 0 |
| M7 | S110 | `lib/experienceTruth.ts` | the `predicted_for` iff rule dropped | 1 | 0 |
| M8 | S38, S39 | `lib/sensingPresenceState.ts` | a sub-k cohort rendered observed | 4 | 0 |
| M9 | S48, S125 | `lib/truthClass.ts` | strongest class instead of weakest | 5 | 0 |
| M10 | S25, S30 | `lib/sensingContributionPolicy.ts` | an ungranted scope admitted | 1 | 0 |
| M11 | S30, S33, S35 | `lib/sensingContributionSession.ts` | the budget not refused at zero | 2 | 0 |
| M12 | S20 | `lib/sensingAuthPosture.ts` | the undecided posture admitting a profile | 1 | 0 |
| M13 | S125 | `travel-buddy-standalone/src/` | a client file deriving dance likelihood from motion, planted then removed | 1 | 0 |
| M14 | S112 | `lib/sensingRevocationLineage.ts` | the identity detector blinded | 1 | 0 |
| M15 | S38, S43, S53, S59, S64 | `lib/mapProjection.ts` | the experience state never folded | 14 | 0 |
| M16 | S64, S125 | `routes/mapProjectionTemporal.ts` | the `predicted` stamp dropped | 1 | 0 |
| M17 | S65, S66 | `lib/mapDisplayResolver.ts` | safety precedence never constraining | 4 | 0 |
| M18 | S44, S60 | `lib/mapProducers/worldMomentProducer.ts` | unexpected activity never detected | 1 | 0 |
| M19 | S38, S48 | `services/wall/LiveForYouService.ts` | an unstated class defaulting to `observed` | 1 | 0 |
| M20 | S43 | `lib/mapExperienceState.ts` | the fold reading a viewer preference | 1 | 0 |
| DB-1 | S33, S35, S125 | replica | 2340 rolled back, then re-applied | 3 | 0 |
| DB-2 | S30, S33, S35 | replica | 2481 then 2480 rolled back, then re-applied | 2 | 0 |

### 1.5 The ceiling

Nothing here is deployed, enabled or production-realised, and the section's
arithmetic says so twice. The anonymous path is owner-gated at both ends:
`SENSING_AUTH_POSTURE` reads `undecided`, the tripwire forbids a route, and
publishing any aggregate is decision #9 — so **thirteen built, tested,
mutation-proven and database-executed rows are W**, and will be until a
decision this lane cannot take is taken. 2315 and 2340 exist in portava-ci
and nowhere else; 2480 and 2481 exist only on this lane's replica and were
dry-run on portava-ci inside a rolled-back transaction by the pass that wrote
them; production holds no sensing table and no `SENSING_CONTRIBUTOR_PEPPER`
is known to be set. The twelve rows that moved to C ride surfaces that are
live today (the Wall's truth class and coverage) or are seeded FALSE in every
database (2350's three flags, 2361's one) — and every intel table in
production still holds zero rows, so the Map's fold serves nothing there
whatever its flag says. **Realised in production: 0.0 %**, unchanged.

## 2. The decision Compass emits, the cost of leaving, and the window a traveller can still reach

**Read against the branch `claude/sensing-lane`, 2026-09-12, by the Sensing
lane.** Three N rows whose gap was a whole thing: §10's decision — *GO NOW ·
GO SOON · WAIT · STAY · SWITCH · SKIP · RETURN* — which Compass never emitted
(S78), the switching cost a current experience introduces so Compass does
not keep telling a traveller to abandon a good one (S80), and §11's peak
interception — can the user reach the experience before its useful window
decays (S86). One migration, 2800, seeds a flag FALSE; no table, no column,
no write path. The engine is pure and consumes the ONE live read path every
surface already uses; the route sits in its own file so `routes/compass*.ts`
and `src/compass/**` are untouched. Every rule went red under a mutation
before its commit; the mutations are listed in §2.3.

### 2.1 What was built, and where

- **§10 the decision (S78)** — `lib/compassDecision.ts:81#COMPASS_DECISIONS`
  is the spec's seven words verbatim, and `lib/compassDecision.ts:366#decideCompass(`
  runs the rules in the order the spec's precedence implies: safety outranks
  opportunity — a Live-qualified `unsafe_density` is SKIP for every viewer,
  whatever the intent, ETA or current experience
  (`lib/compassDecision.ts:393#safety_outranks_opportunity`); already at the
  candidate is STAY; without a READING the engine cannot say GO — a reading
  is a claim Compass's own rule Live-qualifies
  (`compass/CompassLiveConstraints.ts:268#isLiveConstraintEligible(`) AND the
  Wall's §5.1 derivation classes as an observation
  (`lib/compassDecision.ts:253#isReading(`), so a sponsored "busy" is
  `inferred` and a materially conflicting one `conflicting` and neither backs
  GO (§2 promotional claim ≠ observed reality); a read the gates refused is
  WAIT with `live_intelligence_unavailable`, nothing served is WAIT with
  `no_live_evidence`, live-but-not-observational evidence is WAIT with
  `evidence_not_observational` — three different facts, three reasons
  (`lib/compassDecision.ts:400#live_intelligence_unavailable`); an emerging,
  building candidate is GO SOON, labelled below the live floor; a refused
  walk-in is SKIP and a queue past the tolerance is WAIT; a candidate at the
  intent floor is SKIP; then interception, RETURN, the switching cost, and GO
  NOW. Every decision carries its grounding — the §5.1 block composed
  weakest-on-every-axis over the claims it rests on
  (`lib/compassDecision.ts:244#truthOf(`; `lib/experienceTruth.ts:159#composeTruth(`) — and a sentence built from templates
  over the claim values with the truth class always in it, a vibe only as
  "reported as", and no template with a behaviour verb, so the engine cannot
  produce "everyone is dancing" (`lib/compassDecision.ts:460#summariseDecision(`;
  `test/compassDecision.test.ts:305#everyone`). Experience value is
  intent-relative — quiet, social, high energy — and UNKNOWN with no intent:
  the engine does not read busy as good (`lib/compassDecision.ts:324#experienceValue(`;
  `test/compassDecision.test.ts:152#intent-relative`). The route
  `GET /api/compass/decision` (`routes/compassDecision.ts:53#router.get(`)
  reads the flag fail-closed (`routes/compassDecision.ts:63#compass_decision_enabled`),
  the place for a walking ETA when the client sends none
  (`lib/compassDecisionAssembly.ts:80#haversineKm(q.lat,`), asks the Live gates
  whether it may look (`lib/compassDecisionAssembly.ts:93#liveLabelsServable(sc)`),
  reads the candidate and the current experience through
  `readLiveClaimEnvelopes`, and answers the decision with its reasons,
  grounding, interception and switching-cost report; it writes nothing and
  computes no truth of its own. Registered at the tail of `routes/index.ts:378#compassDecisionRouter`, so no line the other censuses cite in that file moved.
  2800 seeds the flag FALSE and refuses to commit a TRUE row
  (`migrations/2800_compass_decision_flag.sql:34#INSERT`;
  `migrations/2800_compass_decision_flag.sql:47#reads`); the rollback refuses
  over a TRUE row (`db/rollback/2026-09-12-2800-compass-decision-flag-rollback.sql:23#DELETE`)
  and was rehearsed apply → rollback → apply on the lane's replica. The route
  suite drives the real handler over the fake PostgREST double: flag absent
  (production's state), false and unreadable all answer `feature_disabled`
  and read no place and no claim (`test/compassDecisionRoute.test.ts:94#ABSENT`);
  unauthenticated, malformed and unknown place refused; GO NOW with
  corroborated grounding and the interception margin
  (`test/compassDecisionRoute.test.ts:117#GO`); SKIP on `unsafe_density`;
  STAY under the switching cost with the current experience read through the
  same seam; WAIT with `live_intelligence_unavailable` when the pilot is
  closed and `no_live_evidence` when the gates are open and nothing is served
  — production's state, where every intel table holds zero rows
  (`test/compassDecisionRoute.test.ts:155#CLOSED`;
  `test/compassDecisionRoute.test.ts:163#NOTHING`). Nothing person-shaped is
  on the wire: no contributor, coordinate or count.
- **§10 the switching cost (S80)** — `lib/compassDecision.ts:92#SWITCHING_COST`
  is the cost (0.25 of the 0..1 value, a documented tunable; the SHAPE is the
  requirement); with a current experience whose value is known the candidate
  must beat it by more than the cost to be SWITCH, else STAY
  (`lib/compassDecision.ts:424#better_by_more_than_switching_cost`); with a
  current experience whose value is UNKNOWN — no intent, or no reading where
  the traveller is — the engine has no basis to tell them to leave and says
  STAY for that reason, inventing neither a cost nor a preference
  (`lib/compassDecision.ts:422#current_value_unknown`); dwell is revealed
  preference and can only raise a KNOWN current value, bounded
  (`lib/compassDecision.ts:337#currentExperienceValue(`), so an hour at a
  moderate place turns a SWITCH into a STAY
  (`test/compassDecision.test.ts:228#dwell`), and creates no value
  (`test/compassDecision.test.ts:237#creates`). The report says whether the
  cost was applied and both values.
- **§11 peak interception (S86)** — `lib/compassDecision.ts:347#interceptPeak(`:
  arrival = now + ETA against the EARLIEST horizon of the claims that
  qualified — min(`validUntil`, `observedAt` + the family's TTL), the rule
  Compass's arrival forecast already uses
  (`compass/CompassLiveConstraints.ts:505#forecastArrival(`) — reachable when
  arrival precedes it, with the margin in minutes either way; arrival after
  the horizon is WAIT with `window_may_decay_before_arrival` and the sentence
  says by how much (`lib/compassDecision.ts:414#window_may_decay_before_arrival`);
  an unknown ETA is an unknown interception, stated, never assumed reachable
  (`test/compassDecision.test.ts:190#unknown`;
  `test/compassDecision.test.ts:179#EARLIEST`). The route derives the ETA at
  walking speed from the viewer's position when the client sends none, and a
  viewer fifteen kilometres away is told to wait
  (`test/compassDecisionRoute.test.ts:135#walking`).

### 2.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S78 Compass emits a decision: GO NOW · GO SOON · WAIT · STAY · SWITCH · SKIP · RETURN | N | **C** | The seven-word vocabulary verbatim, a pure engine whose rules run safety-first over the one live read path with a reading defined as Live-qualified AND observational, served on `GET /api/compass/decision` behind 2800's FALSE flag with its grounding; route-tested through the real handler; mutations B2-M1 to B2-M4 and B2-M10 to B2-M12 red. |
| S80 Current Experience value introduces switching cost | N | **C** | A cost the candidate must beat, applied only when the current value is KNOWN and intent-relative — never busy = good — with dwell raising a known value and creating none; STAY with the reason when the value is unknown; B2-M7, B2-M8, B2-M9 red. |
| S86 Peak interception: can the user reach the experience before its useful window decays? | N | **C** | Arrival against the earliest qualifying horizon, the margin either way, WAIT when the window would decay first, unknown when the ETA is; the route derives a walking ETA when none is sent; B2-M5, B2-M6 red. |
| S79 Compass must ground natural-language claims in structured truth | W | **W** | The decision surface's language is grounded by construction — templates over claim values with the truth class in every sentence and no behaviour verb, so it cannot say "everyone is dancing" (B2-M11 red) — and the conversational `/compass/ask` and Telegraph model paths are still constrained only by shape sanitizers. One surface of two. |

**Held, with the reason.** **S66** stays W with a narrower gap: the Map
strips promotion near a notice (§1), Compass's ranking excludes a Live
`unsafe_density` subject, and now its decision is SKIP on one — Discovery's
ranker still reads no safety state. **S72** stays W: the intent modes the
decision accepts (quiet, social, high energy, explore) are the engine's, and
`compass/CompassIntentModeEngine.ts` is another unit's file with its own
vocabulary; the shared-intelligence half of the row is not built here.
**S81** and **S82** hold C: Home still answers "what matters right now" and
this route is the first place Compass answers "what should I do about it"
with a decision rather than a ranked list. **S83** stays W: a
`TripWorldContext` belongs to the Trips lane's files and this lane does not
enter them. **S85** stays W: the Layover engine still reads no live seam.

### 2.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B2-M1 | S78 | `lib/compassDecision.ts` | safety no longer outranks | 2 | 0 |
| B2-M2 | S78 | `lib/compassDecision.ts` | no live evidence answered GO NOW | 4 | 0 |
| B2-M3 | S78 | `lib/compassDecision.ts` | a sponsored claim counted as a reading | 3 | 0 |
| B2-M4 | S78 | `lib/compassDecision.ts` | "could not look" collapsed into "saw nothing" | 2 | 0 |
| B2-M5 | S86 | `lib/compassDecision.ts` | interception never fails | 4 | 0 |
| B2-M6 | S86 | `lib/compassDecision.ts` | the horizon taken as the latest, not the earliest | 1 | 0 |
| B2-M7 | S80 | `lib/compassDecision.ts` | the switching cost set to zero | 1 | 0 |
| B2-M8 | S80 | `lib/compassDecision.ts` | dwell ignored | 1 | 0 |
| B2-M9 | S80 | `lib/compassDecision.ts` | an unknown current value defaulted to 0.5 | 2 | 0 |
| B2-M10 | S78 | `lib/compassDecision.ts` | busy read as good with no intent | 2 | 0 |
| B2-M11 | S78, S79 | `lib/compassDecision.ts` | a vibe described whether or not Live-qualified | 2 | 0 |
| B2-M12 | S78 | `routes/compassDecision.ts` | the flag read ignored | 3 | 0 |
| DB-3 | S78 | replica | 2800 applied, rolled back (row gone), applied (FALSE) | — | — |

### 2.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2800 exists on
the lane's replica and nowhere else; `compass_decision_enabled` is seeded
FALSE and is the owner's to turn on — it opens a new user-facing surface.
Behind it the Live gates still decide what is served, and in production
every intel table holds zero rows and `intel_live_promoted_scopes` is empty,
so the route there answers WAIT with `no_live_evidence` for every place: a
decision engine with nothing to decide on, and honest about it. No client
calls the route. **Realised in production: 0.0 %**, unchanged.

## 3. The Wall's moments, and the engine that decides who is interrupted

**Read against the branch `claude/sensing-lane`, 2026-09-12, by the Sensing
lane.** Three N rows and one W row on the Wall side of the spec: §9's
demand that the Wall consume meaningful state transitions rather than
repeated snapshots (S73), the server-built `WallMoment` with subject,
transition, occurred_at, relevance window, reason, truth class, freshness
and expiry (S74), the split between the Live Now strip and a chronological
record of transitions (S76), and §15's mandatory Attention Engine — world
changes routed through relevance, novelty, urgency, half-life, availability,
interruption cost and an attention budget before NOTIFY / WALL / SILENT /
IGNORE (S102). One migration, 2801, seeds a flag FALSE; no table, no column,
no write path, and the engine sends nothing. The Wall's own route file is
untouched; the new route sits beside it behind the Wall's master flag. Every
rule went red under a mutation before its commit; the mutations are listed
in §3.3.

### 3.1 What was built, and where

- **§9 a moment is a change (S73, S74)** — `lib/wallMoments.ts:41#WALL_TRANSITIONS`
  is §9's place-state family: warming, building, peaking, cooling, crowd
  shift, vibe change, queue change, a safety notice activated or cleared.
  `lib/wallMoments.ts:140#detectTransitions(` compares each CURRENT envelope
  — from `readLiveClaimEnvelopes`, the one gated read path — against the
  PREVIOUS readings of the same claim type from the projection's own
  append-only record, and emits a transition only when the value changed:
  the same value projected again is not a moment, and a first reading with
  nothing on record to change from is not a change
  (`lib/wallMoments.ts:161#record`; `test/wallMoments.test.ts:70#same`;
  `test/wallMoments.test.ts:74#first`). The transition is dated when the
  current value BECAME current — the first version that carried it after the
  last differing one — not when it was last observed
  (`lib/wallMoments.ts:165#becameCurrentAt`; `test/wallMoments.test.ts:77#dated`).
  A safety activation comes only from a served `unsafe_density`, the
  specialist-only level no contributor surface can emit
  (`lib/wallMoments.ts:125#safety_notice_activated`;
  `test/wallMoments.test.ts:105#ONLY`); trajectories map emerging → warming,
  building, peaking, declining → cooling, and stable to no moment.
  `lib/wallMoments.ts:189#buildWallMoment(` carries §9's eight fields and the
  §5.1 block of the envelope that evidences it, through the same derivation
  the Compass decision uses (`lib/liveEnvelopeTruth.ts:16#truthOfEnvelope(`),
  so a sponsored change is `inferred` and a stale one `stale`
  (`test/wallMoments.test.ts:136#carries`; `test/wallMoments.test.ts:153#sponsored`);
  the id names the subject, the claim type, the instant and the value, so a
  client can say it has seen it. `lib/wallMoments.ts:208#buildWallMoments(`
  drops the expired and orders newest change first. Nothing person-shaped is
  in a moment (`test/wallMoments.test.ts:157#contributor`).
- **§9 the previous side is a baseline, never a value served (S76)** —
  `lib/wallMomentRead.ts:35#readPreviousReadings(` reads
  `intel_state_snapshot_versions` (2273; present in the 2026-09-08 production
  snapshot) for one subject, privacy-eligible rows only
  (`lib/wallMomentRead.ts:51#privacy_eligible`) — a sub-k version is never
  read, so nothing the gate withheld can leak through a comparison — and
  reports a failed read as a NAMED refusal: an absent table is
  `versions_unavailable`, anything else `error`, never an empty list
  (`lib/wallMomentRead.ts:56#versions_unavailable`;
  `test/wallMomentsRoute.test.ts:167#REFUSAL`;
  `test/wallMomentsRoute.test.ts:163#sub-k`). The Live Now strip is
  untouched and keeps consuming current projections
  (`services/wall/LiveForYouService.ts:213#buildLiveForYou(`); the record of
  transitions is a different object on a different route, so neither
  duplicates the other.
- **§15 the Attention Engine (S102)** — `lib/attentionEngine.ts:45#ATTENTION_ROUTES`
  is NOTIFY / WALL / SILENT / IGNORE, and `lib/attentionEngine.ts:146#routeAttention(`
  decides one moment for one viewer with every factor the row names on the
  decision (`test/attentionEngine.test.ts:63#factor`): novelty first — a
  moment the viewer has seen is IGNORE whatever else is true, a safety
  activation included (`lib/attentionEngine.ts:177#already_seen`;
  `test/attentionEngine.test.ts:70#seen`); half-life — past its relevance
  window IGNORE, most of the way through it stale news
  (`lib/attentionEngine.ts:183#decayed`; `test/attentionEngine.test.ts:86#stale`);
  relevance — none is IGNORE, a saved place or trip stop may be interrupted
  for, a followed place reaches the Wall, merely nearby only when urgent
  (`lib/attentionEngine.ts:60#NOTIFY_RELEVANCE_FLOOR`;
  `lib/attentionEngine.ts:64#RELEVANCE_WEIGHT`;
  `test/attentionEngine.test.ts:102#followed`); urgency from the transition
  kind (`lib/attentionEngine.ts:72#URGENCY_OF`); availability — quiet hours
  or push off defer an urgent change to the Wall, and UNKNOWN availability is
  not availability: an unreadable consent defers too, it is never read as
  consent (`lib/attentionEngine.ts:186#availability_unknown_deferred_to_wall`;
  `test/attentionEngine.test.ts:122#UNKNOWN`); interruption cost against the
  attention budget — the interruptions already delivered in the window
  exhaust it (`lib/attentionEngine.ts:188#budget_exhausted_deferred_to_wall`;
  `lib/attentionEngine.ts:52#ATTENTION_BUDGET_PER_WINDOW`;
  `test/attentionEngine.test.ts:127#budget`); and the safety override — an
  activation for a saved place or trip stop is NOTIFY through quiet hours,
  through an unknown consent read and past the budget, the same override the
  notification path's safety category has, and never past novelty
  (`lib/attentionEngine.ts:181#safety_override`;
  `test/attentionEngine.test.ts:139#through`). The engine reads no clock and
  no database and sends nothing (`test/attentionEngine.test.ts:58#sends`).
- **The route** — `GET /api/wall/moments` (`routes/wallMoments.ts:94#router.get(`)
  reads `wall_enabled` and then `wall_moments_enabled` fail-closed
  (`routes/wallMoments.ts:104#wall_enabled`;
  `routes/wallMoments.ts:108#wall_moments_enabled`), takes the subjects the
  client names — its saved places, its trip stops, the places it is near, a
  viewer-relevant bounded set as the Live For You rule requires — with the
  relevance the client declares and the moment ids it has shown; per subject
  it reads the current claims through the seam
  (`routes/wallMoments.ts:132#readLiveClaimEnvelopes(sc`), the previous
  readings from the record (`routes/wallMoments.ts:137#readPreviousReadings(sc`),
  builds the moments and routes each one for this viewer
  (`routes/wallMoments.ts:144#routeAttention(`) with availability from the
  viewer's notification preferences — quiet hours, push — and the hour's
  delivered notifications as the interruption cost
  (`routes/wallMoments.ts:69#viewerAvailability(sc`;
  `routes/wallMoments.ts:79#notifiesInWindow(sc`); an unknowable count is
  treated as the budget spent. It answers newest change first with a report
  per subject that tells "no moments" from "could not look" and "no versions
  to compare". It writes nothing and sends nothing. Registered at the tail
  of `routes/index.ts:383#wallMomentsRouter`. 2801 seeds the flag FALSE and
  refuses to commit a TRUE row (`migrations/2801_wall_moments_flag.sql:41#INSERT`;
  `migrations/2801_wall_moments_flag.sql:54#reads`); the rollback refuses
  over a TRUE row (`db/rollback/2026-09-12-2801-wall-moments-flag-rollback.sql:23#DELETE`)
  and was rehearsed apply → rollback → apply on the lane's replica. The route
  suite drives the real handler over the fake PostgREST double: the flag
  absent (production's state) or false, or the Wall's master off, answer
  `feature_disabled` and read nothing (`test/wallMomentsRoute.test.ts:99#ABSENT`;
  `test/wallMomentsRoute.test.ts:104#master`); a changed value is a moment
  with its transition, occurred_at, truth and a route for the viewer
  (`test/wallMomentsRoute.test.ts:113#changed`); an unchanged value is not
  (`test/wallMomentsRoute.test.ts:127#UNCHANGED`); a safety activation for a
  saved place is NOTIFY in quiet hours and IGNORE once seen
  (`test/wallMomentsRoute.test.ts:132#safety`); a peak for a saved place is
  deferred to the Wall when the hour's three notifications have spent the
  budget (`test/wallMomentsRoute.test.ts:146#urgent`); the Live pilot closed
  refuses every subject by name, and nothing served for a place — production's
  state — is no moment and no refusal (`test/wallMomentsRoute.test.ts:172#CLOSED`;
  `test/wallMomentsRoute.test.ts:177#nothing`). Nothing person-shaped
  reaches the wire.
- **One module shared, one refactor** — `lib/liveEnvelopeTruth.ts:16#truthOfEnvelope(`
  is the §5.1 block of one live envelope through the Wall's derivation;
  `lib/compassDecision.ts` now imports it instead of defining it, with its
  behaviour unchanged — its two suites pass unmodified (43 / 43), which is
  the re-derivation of S78, S80 and S86 on the refactored file. The
  refactor shortened the file, so every §2 citation into it was re-anchored
  in this section's commit (`check:doc-citations` reported all fourteen and
  is clean again); the code each anchor names did not change.

### 3.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S73 Wall consumes meaningful state transitions, not repeated snapshots of unchanged state | N | **C** | A transition is a change between the current live claim and the projection's own previous version; the same value again is not one and a first reading is not a change (B3-M1 red); served newest-first on `GET /api/wall/moments` behind 2801's FALSE flag and the Wall's master, route-tested (B3-M13 red). |
| S74 Server-built `WallMoment` with subject, transition, occurred_at, relevance window, reason, truth class, freshness, expiry | N | **C** | All eight fields on every moment, occurred_at the instant the value became current (B3-M2 red), a safety activation only from a served `unsafe_density` (B3-M3 red), the expired dropped (B3-M4 red), the truth block the evidencing envelope's own. |
| S76 Live Now strip consumes current projections; chronological Wall records transitions/history; do not duplicate both | W | **C** | The strip is untouched and consumes current envelopes; the moments route is the chronological record of transitions — a different object, with the previous side a privacy-eligible baseline never served (B3-M10, B3-M11 red) — so neither duplicates the other. The Following lane does not interleave moments; a client composes the two. |
| S102 Attention Engine is mandatory: world changes route through relevance, novelty, urgency, half-life, availability, interruption cost and attention budget before NOTIFY / WALL / SILENT / IGNORE | N | **C** | Every moment the route serves passes through the engine (B3-M12 red when skipped) and every factor is on the decision; novelty, half-life, unknown availability, the budget and the safety override each red under their own mutation (B3-M5 to B3-M9). NOTIFY is a routing decision on the wire: no server dispatcher consumes it, and no world change reaches a notification by any other path. |

**Held, with the reason.** **S75** and **S77** hold C: the Following lane is
still strict reverse-chronological and the moments route is a record, not a
ranking; personalization decides whether a moment matters to the viewer and
rewrites nothing in it. **S89** holds C and is less vacuous than it was:
Telegraph still consumes no live intelligence, but the Wall now serves
moments that carry no contributor either. **S87** and **S88** stay N: a
moment is now a canonical object with an id a Telegraph share could
reference, and nothing shares one. **S60** and **S44** hold C: the Map's
world moments are cell-level changes over published aggregates; the Wall's
are place-level changes over projected claims; the two do not overlap and
neither reads the other. **S49** stays W: the Wall's moments carry all four
fields, and Discovery's candidate and Compass's states still do not.

### 3.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B3-M1 | S73 | `lib/wallMoments.ts` | an unchanged value emitted as a moment | 2 | 0 |
| B3-M2 | S74 | `lib/wallMoments.ts` | occurred_at taken from the observation, not the change | 4 | 0 |
| B3-M3 | S74 | `lib/wallMoments.ts` | a safety activation from an ordinary crowd change | 4 | 0 |
| B3-M4 | S74 | `lib/wallMoments.ts` | expired moments served | 1 | 0 |
| B3-M5 | S102 | `lib/attentionEngine.ts` | seen moments not ignored | 2 | 0 |
| B3-M6 | S102 | `lib/attentionEngine.ts` | unknown availability read as available | 1 | 0 |
| B3-M7 | S102 | `lib/attentionEngine.ts` | the budget ignored | 2 | 0 |
| B3-M8 | S102 | `lib/attentionEngine.ts` | the half-life ignored | 1 | 0 |
| B3-M9 | S102 | `lib/attentionEngine.ts` | the safety override dropped | 2 | 0 |
| B3-M10 | S76 | `lib/wallMomentRead.ts` | a sub-k previous version read | 1 | 0 |
| B3-M11 | S76 | `lib/wallMomentRead.ts` | a missing versions table read as "no moments" | 1 | 0 |
| B3-M12 | S102 | `routes/wallMoments.ts` | the engine skipped on the route | 2 | 0 |
| B3-M13 | S73 | `routes/wallMoments.ts` | the flag read ignored | 2 | 0 |
| DB-4 | S73 | replica | 2801 applied, rolled back (row gone), applied (FALSE) | — | — |

### 3.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2801 exists on
the lane's replica and nowhere else; `wall_moments_enabled` is seeded FALSE
behind a `wall_enabled` that is itself FALSE, and both are the owner's. In
production every intel table holds zero rows and `intel_live_promoted_scopes`
is empty, so the route there serves no moment for any place; the versions
table it compares against is in the 2026-09-08 production snapshot, so
where it will refuse is the pilot, not the schema. NOTIFY is a decision no
dispatcher consumes. No client calls the route. **Realised in production:
0.0 %**, unchanged.

## 4. What a conversation shares, and whether it is still true

**Read against the branch `claude/sensing-lane`, 2026-09-12, by the Sensing
lane.** The two N rows of §12: Telegraph must share canonical references to
ExperienceState / Opportunity / WorldMoment / SafetyNotice rather than
copying stale prose (S87), and a shared live object may say that its state
changed since it was shared (S88). One migration, 2802, seeds a flag FALSE;
no table, no column. The write path is ONE `messages` row per share, and
the reason it is the service client's is a fact read off the object, not
the sentence: `public.messages` carries `msg_insert … WITH CHECK (false)`
(`baseline/20260819_baseline_structure.sql:29369#msg_insert`; the same row
on the lane's replica of the 2026-09-08 snapshot, pinned in
`test/db/telegraphLiveReferences.db.test.ts:109#msg_insert`), so an
authenticated member cannot INSERT a message through PostgREST at all.
Telegraph's own route files are untouched; the new router sits beside them.
Every rule went red under a mutation before its commit; the mutations are
listed in §4.3.

### 4.1 What was built, and where

- **§12 a reference, not prose (S87)** — `lib/liveReference.ts:106#LiveReference`
  is what a conversation shares: the subject (a place, id and name), the
  kind, and per claim the snapshot id lib/liveClaimRead already serves as
  provenance, the projection's own version id at share time when the record
  could be read, the comparable VALUE at share time as the baseline "changed
  since" is measured from, the observation time, the validity horizon, and
  the §5.1 truth block composed weakest-wins over the claims
  (`lib/liveReference.ts:82#LiveReferenceClaim`; `lib/liveReference.ts:206#buildLiveReference(`;
  `test/liveReference.test.ts:113#carries`). The ONE human line names the
  subject and the kind and nothing of the state
  (`lib/liveReference.ts:220#referenceText`; `lib/liveReference.ts:76#KIND_WORD`),
  so a client that renders only the line can never present the value as it
  was at share time as if it were current — the test walks every claim's
  value and asserts it is absent from the line
  (`test/liveReference.test.ts:136#text must not carry`;
  `test/telegraphLiveReferencesRoute.test.ts:280#includes`). A sender's own
  note is bounded and never the state's words (`lib/liveReference.ts:197#NOTE_MAX`).
  The kinds are exactly the three objects the tree has a canonical producer
  for — `experience_state` (lib/mapExperienceState, S53), `world_moment`
  (lib/wallMoments, S74), `safety_notice` (lib/mapProducers/safetyNoticeProducer,
  S103's last stage) — and the fourth object §12 names, Opportunity, is
  refused BY NAME because no canonical Opportunity object exists (S56, N):
  `lib/liveReference.ts:61#UNREFERENCEABLE_SPEC_OBJECTS`,
  `lib/liveReference.ts:27#THE FOURTH OBJECT`, `test/liveReference.test.ts:79#opportunity`.
  What each kind points at is fixed: the experience kinds are evidenced by
  the Wall's claim set (`lib/liveReference.ts:64#EXPERIENCE_REFERENCE_CLAIM_TYPES`,
  asserted equal to `routes/wallMoments.ts` at `test/liveReference.test.ts:82#Wall`),
  a safety reference only by the specialist-reviewed `unsafe_density` claim
  (`lib/liveReference.ts:66#SAFETY_REFERENCE_CLAIM_TYPE`, asserted equal to the
  map producer's pair at `test/liveReference.test.ts:82#producer`), a world
  moment only by a transition lib/wallMoments detected
  (`lib/liveReference.ts:145#selectReferenceEnvelopes(`; `test/liveReference.test.ts:104#transition`).
  Nothing to point at is a named refusal, never an empty reference
  (`lib/liveReference.ts:208#nothing_to_reference`; `test/liveReference.test.ts:141#refusal`).
  A version pins ONLY when its value is the served value; a record that has
  not caught up pins nothing rather than a version that says something else
  (`lib/liveReference.ts:168#pinVersionId(`; `test/liveReference.test.ts:175#caught up`).
  The stored body parses back and a foreign body does not
  (`lib/liveReference.ts:273#parseLiveReference(`; `test/liveReference.test.ts:193#refuses`).

- **§12 changed since sharing (S88)** — `lib/liveReference.ts:366#compareLiveReference(`
  measures the shared reference against the CURRENT envelopes the caller
  read through the gate. Per shared claim: the same value on the same
  evidence is `unchanged`, the same value on newer evidence `reaffirmed`
  (`lib/liveReference.ts:354#reaffirmed`), a different value `changed`, no
  current claim `expired` past the shared horizon and `withdrawn` before it
  (`lib/liveReference.ts:350#expired`; `test/liveReference.test.ts:234#withdrawn`;
  `test/liveReference.test.ts:237#expired`); a current claim of a type the
  reference did not carry, within the kind's types, is `added`
  (`lib/liveReference.ts:385#added`; `test/liveReference.test.ts:248#added`).
  `changedSinceShare` is true when any claim is changed / expired /
  withdrawn / added (`lib/liveReference.ts:292#CHANGES_THAT_DIFFER`;
  `lib/liveReference.ts:403#changedSinceShare`). A world-moment reference
  additionally says whether the transition's value is still current
  (`lib/liveReference.ts:398#momentStillCurrent`; `test/liveReference.test.ts:269#momentStillCurrent`).
  When the current state cannot be read the answer is NULL with the
  refusal on it — never false, which would read as "still true"
  (`lib/liveReference.ts:331#refusedComparison(`; `test/liveReference.test.ts:278#null`).

- **the routes** — `routes/telegraphLiveReferences.ts:105#router.post(` is
  `POST /api/telegraph/threads/:threadId/live-references`: requireUser, the
  flag read fail-closed (`routes/telegraphLiveReferences.ts:116#isFlagEnabled`),
  membership by the predicate `authz.is_active_thread_member` uses — a
  present member row with `left_at IS NULL`
  (`lib/liveReferenceMessages.ts:40#isActiveThreadMember(`;
  `lib/liveReferenceMessages.ts:52#left_at`;
  `routes/telegraphLiveReferences.ts:136#forbidden`) — an ACTIVE, unmerged
  place (`routes/telegraphLiveReferences.ts:78#readReferenceablePlace(`), then
  `liveLabelsServable` and `readLiveClaimEnvelopes` — the one gated read
  path, with live intelligence not servable a refusal and not a card
  (`routes/telegraphLiveReferences.ts:147#liveLabelsServable`;
  `routes/telegraphLiveReferences.ts:152#readLiveClaimEnvelopes`;
  `test/telegraphLiveReferencesRoute.test.ts:353#live_intelligence_unavailable`).
  A world moment takes the newest transition lib/wallMoments detects against
  the previous readings (`routes/telegraphLiveReferences.ts:99#readPreviousReadings`;
  `routes/telegraphLiveReferences.ts:97#detectTransitions`). The newest
  privacy-eligible version per claim type is read to pin to, newest-first
  asserted in code as well as asked of the query
  (`lib/liveReferenceMessages.ts:78#readLatestVersions(`;
  `lib/liveReferenceMessages.ts:95#sort`), and an unreadable record is a pin
  withheld, not a share refused (`routes/telegraphLiveReferences.ts:169#versions`;
  `routes/telegraphLiveReferences.ts:195#versionsPinned`). The card is
  written as the service client — `card` / `live_reference`, the body the
  reference — after membership is established, for the reason in the
  module header (`lib/liveReferenceMessages.ts:7#WHY THE WRITE`;
  `lib/liveReferenceMessages.ts:118#insert(`; `lib/liveReferenceMessages.ts:122#msg_type`;
  `test/telegraphLiveReferencesRoute.test.ts:263#rows.length`;
  `test/telegraphLiveReferencesRoute.test.ts:276#ver-now`). Nothing to
  reference is the same named refusal on the wire and no card
  (`routes/telegraphLiveReferences.ts:175#refusal`;
  `test/telegraphLiveReferencesRoute.test.ts:318#nothing_to_reference`).
  `routes/telegraphLiveReferences.ts:201#router.get(` is
  `GET /api/telegraph/live-references/:messageId`: the card by id — absent,
  deleted or another subtype reads as not found
  (`lib/liveReferenceMessages.ts:167#subtype`) — membership on ITS thread,
  a non-member answered exactly as an absent card so membership is not
  disclosed (`routes/telegraphLiveReferences.ts:223#not_found`;
  `test/telegraphLiveReferencesRoute.test.ts:531#absent`), the stored body
  parsed, then the current envelopes through the same gate and the
  comparison (`routes/telegraphLiveReferences.ts:246#compareLiveReference`;
  `routes/telegraphLiveReferences.ts:247#current`), or the refused
  comparison when live intelligence is not servable
  (`routes/telegraphLiveReferences.ts:243#refusedComparison`;
  `test/telegraphLiveReferencesRoute.test.ts:526#null`). The wire carries
  the current claims only through that gate; nothing person-shaped is on it
  (`test/telegraphLiveReferencesRoute.test.ts:305#forbidden`). Registered at
  the tail of `routes/index.ts:388#telegraphLiveReferencesRouter`.

- **2802 and its rollback** — `migrations/2802_telegraph_live_references_flag.sql:47#INSERT`
  seeds `telegraph_live_references_enabled` FALSE, one row, `ON CONFLICT DO
  NOTHING`, with a precondition that `messages` and `message_thread_members`
  exist (`migrations/2802_telegraph_live_references_flag.sql:37#messages`)
  and a postcondition refusing a TRUE row
  (`migrations/2802_telegraph_live_references_flag.sql:60#reads TRUE`).
  `db/rollback/2026-09-12-2802-telegraph-live-references-flag-rollback.sql:28#DELETE`
  removes the FALSE row and refuses over a TRUE one
  (`db/rollback/2026-09-12-2802-telegraph-live-references-flag-rollback.sql:23#reads TRUE`);
  it deletes no card, because a flag removed does not unsend a conversation.
  Rehearsed on the lane's replica: apply → rollback (row gone) → apply
  (FALSE); then the row set TRUE by hand, and BOTH files refused (exit 3
  each), then FALSE restored (DB-5).

- **executed on a database** — `test/db/telegraphLiveReferences.db.test.ts:64#real database`
  runs against the replica as the roles the policies name: the
  `msg_insert` policy reads `false` in `pg_policies` and an authenticated
  active member's INSERT is refused with 42501
  (`test/db/telegraphLiveReferences.db.test.ts:110#msg_insert`;
  `test/db/telegraphLiveReferences.db.test.ts:122#42501`); the service role
  writes the card and the body the database holds parses back as the
  reference (`test/db/telegraphLiveReferences.db.test.ts:126#service role`);
  The ordinary message rule from
  `migrations/2402_telegraph_membership_rls_recursion.sql:176#msg_select`
  still grants access to the active member alone
  (`test/db/telegraphLiveReferences.db.test.ts:142#msg_select`).
  Migration 4324 adds a restrictive read policy for the stored live reference
  (`migrations/4324_telegraph_live_reference_visibility.sql:15#messages_live_reference_service_read`).
  Even an active member must use the service for these claims. A retained
  reference prevents removing that protection during rollback
  (`test/db/telegraphLiveReferences.db.test.ts:152#authorized service reader`,
  `test/db/telegraphLiveReferences.db.test.ts:161#rollback`).
  The membership predicate agrees with the database for all three roles
  (`test/db/telegraphLiveReferences.db.test.ts:178#is_active_thread_member`).
  The service also applies the conversation's time and sequence bounds and
  checks blocks in both directions (`lib/liveReferenceMessages.ts:57#withinSequenceWindow`,
  `lib/liveReferenceMessages.ts:185#readPairExclusion`). It checks again after
  resolving the claims (`routes/telegraphLiveReferences.ts:251#currentMessage`).

- **what is NOT here** — no Opportunity kind (S56 has no object); no
  dispatcher, no push, no unread count; no change to `routes/telegraph.ts`,
  `routes/telegraphChat.ts` or any Telegraph census file; no read of
  `intel_observations`, `distinct_actors` or `source_count` — the reference
  carries a coarse source class and a band, and the S89 pin walks the
  stored body for every count- or person-shaped key
  (`test/telegraphLiveReferencesRoute.test.ts:305#forbidden`). A ceiling the
  header states outright (`lib/liveReference.ts:35#SAME GATE`): a safety
  reference resolves through lib/liveClaimRead, which applies the per-scope
  pilot allowlist that the map's `readSafetyNotices` deliberately skips, so
  a specialist-reviewed safety claim at a venue outside the promoted scopes
  is visible on the map and not referenceable from a conversation. That is
  recorded rather than hidden behind a bypass of the gateway guard.

### 4.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S87 Share canonical references to ExperienceState / Opportunity / WorldMoment / SafetyNotice rather than copying stale prose | N | **C** | A share is a `card` whose body is subject, kind, snapshot id, version id, value at share time and the truth block, and whose one human line carries no value (B4-M1 red); three kinds for the three objects with a producer, Opportunity refused by name because S56 has no object (B4-M3 red); a version pins only when its value is the served value (B4-M2 red); reached from `POST /api/telegraph/threads/:threadId/live-references` behind 2802's FALSE flag (B4-M13 red), members only (B4-M14 red), through the gated live read (B4-M16 red). |
| S88 Shared live objects may indicate that state changed since sharing | N | **C** | `GET /api/telegraph/live-references/:messageId` resolves the stored reference against the current state and answers per claim unchanged / reaffirmed / changed / expired / withdrawn / added and `changedSinceShare` (B4-M6, B4-M7, B4-M9 red), NULL with the refusal — never false — when the current state cannot be read (B4-M8, B4-M17 red); the newest version is the one pinned (B4-M10 red). |
| S89 Telegraph coordination may consume live intelligence but must not expose anonymous contributors | C | **C** | No longer vacuous: Telegraph now consumes live intelligence through the reference, and the stored body carries no count, cohort, contributor, device or user key (B4-M18 red on the sender id copied in); the current claims reach the wire only through the gated read (B4-M17 red). The `⌀` is lifted. |

**Held, with the reason.** **S90** and **S91** hold C and stay `⌀`: Nearby
& Available and the other coordination paths still read no intel table.
**S56** stays N: refusing to name an Opportunity kind is the correct
consequence of its absence, not a step toward it. **S103** stays W: the
safety reference points at the last stage of the pipeline and adds no
candidate stage. **S54** stays N and **S92** W: a share is not an
ExperienceSession and closes no outcome. **S74** holds C: a world-moment
reference carries the transition exactly as lib/wallMoments detected it and
detects nothing of its own. The observation that the hidden-gem and meetup
card writes in `routes/hiddenGems.ts` and `routes/meetups.ts` go through
the user client against the same `msg_insert … WITH CHECK (false)` is
recorded for the Telegraph lane and grades nothing here: this census counts
no Telegraph row, and whether those writes succeed in production is not
something the replica can say.

### 4.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B4-M1 | S87 | `lib/liveReference.ts` | the human line copies the values | 3 | 0 |
| B4-M2 | S87 | `lib/liveReference.ts` | a version pinned whose value is not the served value | 1 | 0 |
| B4-M3 | S87 | `lib/liveReference.ts` | Opportunity admitted as a kind with no producer | 2 | 0 |
| B4-M4 | S87 | `lib/liveReference.ts` | a safety reference to any crowd claim | 3 | 0 |
| B4-M5 | S87 | `lib/liveReference.ts` | a foreign body parsed as a reference | 2 | 0 |
| B4-M6 | S88 | `lib/liveReference.ts` | a different value read as reaffirmed | 3 | 0 |
| B4-M7 | S88 | `lib/liveReference.ts` | expired and withdrawn swapped | 1 | 0 |
| B4-M8 | S88 | `lib/liveReference.ts` | an unreadable current state read as "unchanged" | 2 | 0 |
| B4-M9 | S88 | `lib/liveReference.ts` | an added facet not a change | 2 | 0 |
| B4-M10 | S88 | `lib/liveReferenceMessages.ts` | the pinned version not the newest | 1 | 0 |
| B4-M11 | S87 | `lib/liveReferenceMessages.ts` | a member who left still a member | 1 | 0 |
| B4-M12 | S88 | `lib/liveReferenceMessages.ts` | a card of another subtype read as a reference | 1 | 0 |
| B4-M13 | S87, S88 | `routes/telegraphLiveReferences.ts` | the flag read ignored on both routes | 2 | 0 |
| B4-M14 | S87 | `routes/telegraphLiveReferences.ts` | a non-member may share | 2 | 0 |
| B4-M15 | S88 | `routes/telegraphLiveReferences.ts` | a non-member may resolve another thread's card | 1 | 0 |
| B4-M16 | S87 | `routes/telegraphLiveReferences.ts` | live gates closed, the share proceeds | 1 | 0 |
| B4-M17 | S88, S89 | `routes/telegraphLiveReferences.ts` | live gates closed, the resolve compares against nothing | 1 | 0 |
| B4-M18 | S89 | `routes/telegraphLiveReferences.ts` | the sender id copied into the reference | 2 | 0 |
| DB-5 | S87 | replica | 2802 applied, rolled back (row gone), applied (FALSE); over a TRUE row both files refused | — | — |

### 4.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2802 exists on
the lane's replica and nowhere else; `telegraph_live_references_enabled` is
seeded FALSE and is the owner's, and it opens a surface that WRITES a
members' message, which is a heavier decision than the read-only surfaces of
§2 and §3. In production every intel table holds zero rows and
`intel_live_promoted_scopes` is empty, so a share there answers
`live_intelligence_unavailable` or `nothing_to_reference` for every place
and writes nothing. Generic previews now show a neutral sentence.
The dedicated card reader is available through the API. A dedicated client
renderer remains unverified. The Opportunity kind does not exist because the Opportunity object
does not (S56). The safety ceiling in §4.1 stands. And the comparison is
stateless by design — the reference carries its own baseline — so nothing
here records that a recipient ever resolved it; "changed since sharing" is
answered when asked, not pushed.

## 5. What enters the safety pipeline

**Read against the branch `claude/sensing-lane`, 2026-09-12, by the Sensing
lane.** One W row of §16: world-intelligence evidence / anomaly → SAFETY
CANDIDATE → the existing safety policy / review → the canonical safety
assertion (S103). The row's own finding stands: the last two stages exist
— the specialist-reviewed `crowd.level = unsafe_density` claim is the one
assertion, projected by `lib/mapProducers/safetyNoticeProducer.ts` and
unreachable from every contributor surface — and the first two did not,
so nothing ever entered the pipeline. This section builds the first two
and feeds the third rather than replacing it: a candidate is FILED into the
review queue the platform already has, `moderation_reports`, as a
system-originated `place` / `safety_concern` row — the queue
`routes/admin.ts:2128#/admin/moderation/reports` already serves — and
asserts nothing. One migration, 2803, seeds a flag FALSE; no table, no
column. Every rule went red under a mutation before its commit; the
mutations are listed in §5.3.

### 5.1 What was built, and where

- **§16 the anomaly, and what is never one (S103)** —
  `lib/safetyCandidate.ts:151#detectSafetyCandidates(` reads a subject's
  SERVED envelopes (from `readLiveClaimEnvelopes`, the one gated path) and
  the projection's own previous readings, and emits at most one candidate
  per shape (`lib/safetyCandidate.ts:55#SAFETY_CANDIDATE_REASONS`;
  `lib/safetyCandidate.ts:20#WHAT IS AN ANOMALY`): density rising past
  capacity — `packed` with a `building` / `peaking` trajectory
  (`lib/safetyCandidate.ts:64#CANDIDATE_TRAJECTORIES`;
  `test/safetyCandidate.test.ts:85#rising`); material conflict at capacity
  — `packed` with the cohort in MATERIAL conflict, which
  safetyNoticeProducer's own reading of §10 calls safety information
  (`lib/safetyCandidate.ts:187#material`; `test/safetyCandidate.test.ts:96#material`);
  a rapid density rise — `packed` with a reading at most `moderate` that
  became current inside thirty minutes of the observation
  (`lib/safetyCandidate.ts:127#rapidRiseFrom(`; `lib/safetyCandidate.ts:140#floor`;
  `lib/safetyCandidate.ts:66#RAPID_RISE_WINDOW_MINUTES`;
  `test/safetyCandidate.test.ts:103#rapid`). Never a candidate: the
  assertion itself, because `unsafe_density` is where the pipeline ends
  (`lib/safetyCandidate.ts:63#ASSERTED_CROWD_LEVEL`, asserted equal to the
  map producer's level at `test/safetyCandidate.test.ts:68#producer`;
  `lib/safetyCandidate.ts:160#CANDIDATE_CROWD_LEVEL`;
  `test/safetyCandidate.test.ts:122#assertion`); anything below `packed`;
  and any envelope whose class is not an independent observation — a
  historical pattern, a prediction, or one party talking about itself —
  admitted by source class through lib/intelContracts' own predicates and
  deliberately NOT by truth class, because a cohort in material conflict
  derives a non-observational truth class and is exactly the second shape
  (`lib/safetyCandidate.ts:104#evidenceAdmissible(`;
  `test/safetyCandidate.test.ts:129#non-observational`).

- **§16 the candidate carries evidence and no one** — a candidate is the
  subject, the reason, the snapshot ids and values it rests on, the §5.1
  truth block of that evidence, the instant of detection and the evidence's
  own horizon (`lib/safetyCandidate.ts:86#SafetyCandidate`;
  `lib/safetyCandidate.ts:75#SafetyCandidateEvidence`). Its stored form
  refuses, at write, every count-, cohort-, contributor-, device- or
  user-shaped key (`lib/safetyCandidate.ts:200#CANDIDATE_FORBIDDEN_KEYS`;
  `lib/safetyCandidate.ts:223#must not carry`;
  `test/safetyCandidate.test.ts:159#never a count`) — the rule the safety
  notice keeps ("no presence payload"), because a specialist reading the
  queue is still a reader. It parses back, and a person's own report does
  not parse as the detector's (`lib/safetyCandidate.ts:229#parseCandidateDetails(`;
  `lib/safetyCandidate.ts:235#reason`; `test/safetyCandidate.test.ts:171#did not write`).

- **§16 into the EXISTING review, not a parallel one** —
  `lib/safetyCandidate.ts:246#candidateReportRow(` is the row a candidate is
  filed as: `moderation_reports`, `reporter_id` NULL (the reporter is the
  detector), `subject_type` `place`, `category` `safety_concern`, `status`
  `open`, the candidate in `details` under its own prefix
  (`lib/safetyCandidate.ts:256#reporter_id`; `lib/safetyCandidate.ts:260#category`;
  `lib/safetyCandidate.ts:72#SAFETY_CANDIDATE_DETAILS_PREFIX`;
  `test/safetyCandidate.test.ts:141#no reporter`). That is the queue
  `routes/admin.ts:2128#/admin/moderation/reports` serves to reviewers
  today, with its `place` filter; the row shape is one the table already
  admits, verified on the object rather than assumed — 2803's preconditions
  read the table's own CHECK constraints and the column's nullability and
  refuse to seed a flag for a stage that would fail on its first write
  (`migrations/2803_intel_safety_candidates_flag.sql:51#safety_concern`;
  `migrations/2803_intel_safety_candidates_flag.sql:56#place`;
  `migrations/2803_intel_safety_candidates_flag.sql:61#reporter_id`;
  `migrations/2803_intel_safety_candidates_flag.sql:22#NO TABLE`). The
  service client writes it (`lib/safetyCandidateStore.ts:90#fileCandidateReport(`;
  `lib/safetyCandidateStore.ts:93#insert(`); a candidate already open or
  reviewing for the same subject and reason is not filed again, and a
  reviewer's dismissed or actioned row does not block a fresh one
  (`lib/safetyCandidateStore.ts:64#openCandidateReasons(`;
  `lib/safetyCandidateStore.ts:31#OPEN_REPORT_STATUSES`;
  `lib/safetyCandidateStore.ts:73#status`;
  `test/adminSafetyCandidatesRoute.test.ts:250#not filed again`;
  `test/adminSafetyCandidatesRoute.test.ts:265#DISMISSED`).

- **the routes** — `routes/adminSafetyCandidates.ts:94#router.post(` is
  `POST /api/admin/intel/safety-candidates/scan`: requireAdmin
  (`routes/adminSafetyCandidates.ts:97#requireAdmin(`), the flag read
  fail-closed (`routes/adminSafetyCandidates.ts:104#isFlagEnabled`), live
  intelligence servable or a refusal before anything is read
  (`routes/adminSafetyCandidates.ts:115#liveLabelsServable`;
  `test/adminSafetyCandidatesRoute.test.ts:304#not servable`); the subjects
  the caller names (≤ 50) or, absent, the bounded sweep of every place
  whose current `crowd.level` is served as `packed` — privacy-eligible and
  unexpired, the safety notice read's own two per-row gates, choosing only
  WHERE to look (`routes/adminSafetyCandidates.ts:122#listSweepSubjects(`;
  `lib/safetyCandidateStore.ts:41#listSweepSubjects(`;
  `lib/safetyCandidateStore.ts:50#packed`;
  `test/adminSafetyCandidatesRoute.test.ts:294#sweep`); per subject the
  current envelopes through the gate and the previous readings from the
  record (`routes/adminSafetyCandidates.ts:135#readLiveClaimEnvelopes`;
  `routes/adminSafetyCandidates.ts:137#readPreviousReadings`), a history
  that cannot be read a per-subject REFUSAL and never "no candidate"
  (`routes/adminSafetyCandidates.ts:139#refusal`;
  `test/adminSafetyCandidatesRoute.test.ts:317#REFUSAL`), detection
  (`routes/adminSafetyCandidates.ts:142#detectSafetyCandidates(`), the
  dedupe against the queue (`routes/adminSafetyCandidates.ts:151#open.reasons`)
  and the filing, a refused write named on the answer
  (`routes/adminSafetyCandidates.ts:157#queue_write_failed`;
  `test/adminSafetyCandidatesRoute.test.ts:332#refuses the write`). One row
  per new candidate and nothing else on the wire
  (`test/adminSafetyCandidatesRoute.test.ts:216#ONE report`).
  `routes/adminSafetyCandidates.ts:174#router.get(` is
  `GET /api/admin/intel/safety-candidates`: the detector's own rows still
  open or reviewing, newest first, parsed — a person's report is not among
  them (`lib/safetyCandidateStore.ts:112#listOpenCandidates(`;
  `lib/safetyCandidateStore.ts:121#reporter_id`;
  `test/adminSafetyCandidatesRoute.test.ts:341#not a person`). A non-admin
  is refused before the flag is read
  (`test/adminSafetyCandidatesRoute.test.ts:205#non-admin`). Registered at
  the tail of `routes/index.ts:393#adminSafetyCandidatesRouter`;
  `routes/admin.ts` and `routes/moderation.ts` are untouched.

- **2803 and its rollback** — `migrations/2803_intel_safety_candidates_flag.sql:70#INSERT`
  seeds `intel_safety_candidates_enabled` FALSE, one row, `ON CONFLICT DO
  NOTHING`, with the preconditions above and a postcondition refusing a
  TRUE row (`migrations/2803_intel_safety_candidates_flag.sql:83#reads TRUE`).
  `db/rollback/2026-09-12-2803-intel-safety-candidates-flag-rollback.sql:28#DELETE`
  removes the FALSE row and refuses over a TRUE one
  (`db/rollback/2026-09-12-2803-intel-safety-candidates-flag-rollback.sql:23#reads TRUE`);
  it withdraws no candidate already before a reviewer. Rehearsed on the
  lane's replica: apply → rollback (row gone) → apply (FALSE); then the row
  set TRUE by hand, and BOTH files refused (exit 3 each), then FALSE
  restored (DB-6).

- **executed on a database** — `test/db/safetyCandidate.db.test.ts:55#real database`
  runs against the replica: the row the module builds is accepted by the
  queue's own CHECK constraints when the service role writes it, and the
  details the database holds parse back as the candidate
  (`test/db/safetyCandidate.db.test.ts:76#admits`); a category or subject
  type outside the queue's vocabulary is refused by the same CHECKs
  (`test/db/safetyCandidate.db.test.ts:97#CHECK`); no client role reads a
  reporterless row, because the SELECT policies are `reporter_id =
  auth.uid()` (`test/db/safetyCandidate.db.test.ts:114#no client role`);
  and an authenticated INSERT with no reporter is refused, so a client
  cannot forge a system-originated candidate
  (`test/db/safetyCandidate.db.test.ts:119#cannot file`).

- **what is NOT here** — no scheduler: the stage is operator-triggered,
  because wiring one is a line in `src/index.ts`, a shared file this lane
  does not edit; the sweep is the same read a scheduler would make, and
  registering it is one line at integration. No write to
  `intel_state_snapshots`, `intel_claims` or any intel table; no snapshot,
  no notice, no assertion — a confirmed candidate becomes an assertion only
  through the specialists' existing path, which this section does not
  touch and cannot see. No change to `routes/admin.ts`,
  `routes/moderation.ts` or any file another census counts.

### 5.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S103 World intelligence evidence/anomaly → SAFETY CANDIDATE → existing safety policy/review → canonical safety assertion | W | **C** | The two missing stages exist: three anomaly shapes over served envelopes and the projection's record (B5-M2 to B5-M5 red), the assertion itself never a candidate (B5-M1 red), evidence admitted by source class (B5-M6 red), a candidate carrying refs and values and no one (B5-M7 red), filed into the EXISTING `moderation_reports` review as place / safety_concern with no reporter (B5-M8, B5-M10 red) and not filed twice (B5-M11, B5-M13 red); reached from `POST /api/admin/intel/safety-candidates/scan` behind 2803's FALSE flag and requireAdmin (B5-M14, B5-M15 red), through the gated live read (B5-M16 red). The last two stages are the ones the row already found. |

**Held, with the reason.** **S66** holds C: a candidate outranks nothing
and is rendered nowhere; safety still outranks opportunity on every surface
that renders it. **S104** and **S105** hold C: a candidate reads no trust
score and writes none, and no person is scored by it. **S106** holds W:
the candidate stage is not a Rent-a-Buddy safety path and does not claim
to be. **S74** holds C: a `safety_notice_activated` moment still comes only
from a served `unsafe_density`, never from a candidate. **S8** holds C: a
candidate is not a crowd label; `packed` stays `packed` on every surface
while a specialist decides. What the census cannot say: whether any
specialist reads `GET /admin/moderation/reports` for `place` rows, or how
a confirmed candidate becomes an `unsafe_density` claim — that path is the
specialists' and is not in the tree.

### 5.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B5-M1 | S103 | `lib/safetyCandidate.ts` | the assertion itself admitted as a candidate | 1 | 0 |
| B5-M2 | S103 | `lib/safetyCandidate.ts` | a stable trajectory counted as rising | 2 | 0 |
| B5-M3 | S103 | `lib/safetyCandidate.ts` | minor conflict read as material | 1 | 0 |
| B5-M4 | S103 | `lib/safetyCandidate.ts` | the rapid-rise window ignored | 1 | 0 |
| B5-M5 | S103 | `lib/safetyCandidate.ts` | `busy` admitted as a rise-from level | 2 | 0 |
| B5-M6 | S103 | `lib/safetyCandidate.ts` | a prediction, a pattern or a sponsored claim admitted as evidence | 1 | 0 |
| B5-M7 | S103 | `lib/safetyCandidate.ts` | a count key in the evidence not refused | 1 | 0 |
| B5-M8 | S103 | `lib/safetyCandidate.ts` | filed under another category | 2 | 0 |
| B5-M9 | S103 | `lib/safetyCandidate.ts` | a foreign reason parsed as the detector's | 1 | 0 |
| B5-M10 | S103 | `lib/safetyCandidate.ts` | the details prefix dropped | 2 | 0 |
| B5-M11 | S103 | `lib/safetyCandidateStore.ts` | dismissed and actioned rows treated as still open | 2 | 0 |
| B5-M12 | S103 | `lib/safetyCandidateStore.ts` | the sweep not limited to places served as packed | 1 | 0 |
| B5-M13 | S103 | `routes/adminSafetyCandidates.ts` | an open candidate filed again | 1 | 0 |
| B5-M14 | S103 | `routes/adminSafetyCandidates.ts` | the flag read ignored on both routes | 2 | 0 |
| B5-M15 | S103 | `routes/adminSafetyCandidates.ts` | members admitted as admins | 1 | 0 |
| B5-M16 | S103 | `routes/adminSafetyCandidates.ts` | live gates closed, the scan proceeds | 1 | 0 |
| B5-M17 | S103 | `routes/adminSafetyCandidates.ts` | an unreadable history read as "no candidate" | 1 | 0 |
| B5-M18 | S103 | `routes/adminSafetyCandidates.ts` | a refused queue write swallowed | 1 | 0 |
| DB-6 | S103 | replica | 2803 applied, rolled back (row gone), applied (FALSE); over a TRUE row both files refused | — | — |

### 5.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2803 exists on
the lane's replica and nowhere else; `intel_safety_candidates_enabled` is
seeded FALSE and is the owner's, and it opens a stage that WRITES to the
moderation queue. In production every intel table holds zero rows and
`intel_live_promoted_scopes` is empty, so a scan there reads nothing, sweeps
nothing and files nothing. The stage is operator-triggered, not scheduled;
a scheduler is one line in `src/index.ts` at integration and this census
will not count the stage as automatic until that line exists. A candidate
is a question; whether anyone answers it — whether a specialist reads the
`place` filter of the admin queue and by what path a confirmed candidate
becomes the `unsafe_density` claim the notice producer projects — is
outside the tree and outside this row. And the three shapes are the three
the served vocabulary can express today: no dwell, no flow, no acoustic or
motion signal feeds them, because no such signal is captured (S28, S29).

## 6. The stage between the world and the surfaces

**Read against the branch `claude/sensing-lane`, 2026-09-12, by the Sensing
lane.** §6 draws one pipeline — CANONICAL ENTITIES + WORLD / EXPERIENCE STATE
+ USER / TRIP / SOCIAL + SAFETY / POLICY → **CONTEXT KERNEL** → **OPPORTUNITY
ENGINE** → FEATURE-SPECIFIC PROJECTIONS → the surfaces — and this tree had
none of the three middle boxes. S56 read *"no such stage; each surface builds
candidates directly"*; S55 found a context machine that is *"Compass-local …
and has no World, Experience or Attention context"*; S46 found four surfaces
each building its own opportunity. Two of §5's engine rows were in the same
state one layer down: S40 had the crowd vocabulary and *"no `CrowdState`
object"*, S45 had *"no horizon field, no calibration attached to a forecast,
and no `ForecastState`"*.

This section builds those five objects and the route that reaches them. One
migration, **2840**, seeds a flag FALSE — no table, no column, no write path,
and nothing here writes anything at all. Every value is a pure fold over the
ONE live read path every surface already consumes (`lib/liveClaimRead`), the
decision it rests on is §10's engine CALLED rather than restated, and the
route sits in its own file: no existing surface's route, ranker or candidate
builder is touched, so every legacy path keeps working (§1). Every rule went
red under a mutation of the code that pins it before its commit; the mutations
are listed in §6.3.

### 6.1 What was built, and where

- **§5 the Crowd engine's object (S40)** — `lib/crowdState.ts:214#export function buildCrowdState(`
  folds one subject's envelopes into the three axes §5 names and no fourth:
  density from `crowd.level`, momentum from `crowd.trajectory`, and the
  arrival-departure balance from `crowd.direction` with the net accumulation
  that word implies (`lib/crowdState.ts:79#export const NET_ARRIVAL_OF`;
  `test/crowdForecastState.test.ts:96#every direction`). The two axes stay
  two: intelContracts' own ruling that trajectory is intensity and direction
  is flow, and that *"storing one as the other publishes an inference the
  contributor never made"* (`lib/intelContracts.ts:271#Crowd DIRECTION`), is
  enforced rather than quoted — a trajectory is never read as a direction and
  a direction never as a trajectory (`test/crowdForecastState.test.ts:89#never read as direction`;
  B6-M2b red). A missing axis is null with NO refusal; an unrecognised value
  is null WITH a named one, never a guess
  (`test/crowdForecastState.test.ts:108#unrecognised value`). The NEWEST claim
  of an axis wins and the window closes with its FIRST support — the earliest
  expiry among the claims that fed it, never the latest
  (`lib/crowdState.ts:184#export function envelopeTemporal(`;
  `test/crowdForecastState.test.ts:103#the NEWEST claim`; B6-M3, B6-M4 red).
- **§5 it must not claim safety, and cannot claim quality** — `unsafe_density`
  is a specialist-only safety claim, and it is REFUSED as a density rather
  than promoted to the top of the ladder: the level is dropped, the refusal
  `unsafe_density_is_a_safety_claim` is recorded, and the claim feeds nothing
  (`lib/crowdState.ts:227#refusals.push("unsafe_density_is_a_safety_claim")`;
  `lib/crowdState.ts:67#export const DENSITY_LADDER`;
  `test/crowdForecastState.test.ts:121#unsafe_density is REFUSED`; B6-M1 red,
  2 cases). Quality is unrepresentable rather than merely absent: the
  value-bearing keys are the three axes, a caller's extra key is named by
  `crowdStateForeignKeys`, and the serialized state carries no score, rating,
  recommendation, safety word or count
  (`lib/crowdState.ts:119#export const CROWD_STATE_VALUE_KEYS`;
  `test/crowdForecastState.test.ts:131#no quality`).
- **§5 the Forecast engine's object, with the horizon and the calibration the
  row found missing (S45)** — `lib/forecastState.ts:192#export function buildForecastState(`
  extrapolates the current crowd state ONE rung along the density ladder over
  a NAMED horizon (`lib/forecastState.ts:169#export function stepDensity(`;
  `test/crowdForecastState.test.ts:190#one rung`; B6-M8 red), and refuses
  rather than invents in four places: no trajectory evidence is no forecast,
  because silence is not "steady"
  (`lib/forecastState.ts:203#return refuse("no_trajectory_evidence")`;
  `test/crowdForecastState.test.ts:173#silence is not`; B6-M5 red); a safety
  reading makes the subject unforecastable
  (`lib/forecastState.ts:202#safety_level_not_forecastable`; B6-M9 red); a
  horizon past the evidence's usable life is refused
  (`lib/forecastState.ts:87#export const MAX_FORECAST_HORIZON_MINUTES`;
  B6-M10 red); and a trajectory with no level forecasts a DIRECTION and no
  density rather than inventing one. `peaking` is `steady`, not `falling`:
  the evidence says the apex is now and says nothing about a decay rate
  (`lib/forecastState.ts:67#DIRECTION_OF_TRAJECTORY`).
- **§5 a prediction that cannot be read as an observation** — three separate
  mechanisms, because that is the row's whole point. The truth class is
  ASSIGNED `predicted`, never inherited: an `observed`, strong-band,
  many-cohort input still yields a predicted output
  (`lib/forecastState.ts:234#truthClass: "predicted"`;
  `test/crowdForecastState.test.ts:218#ASSIGNED`; B6-M6 red, 2 cases). The
  §18.2 envelope carries `predicted_for` and satisfies lib/experienceTruth's
  predicted_for ⟺ predicted-class invariant on every forecast the module
  returns. And the band can only fall: it is the weaker of the evidence's own
  and the band the CALIBRATION supports, where an uncalibrated forecast's
  calibration band is a ceiling strictly below the Live floor — so no
  uncalibrated forecast can occupy a Live slot
  (`lib/forecastState.ts:90#export const UNCALIBRATED_BAND_CEILING`;
  `lib/forecastState.ts:163#export function bandFromCalibration(`;
  `test/crowdForecastState.test.ts:231#UNCALIBRATED is capped`; B6-M7b red).
  A calibration with an empty sample or no measured accuracy is not a
  calibration (`test/crowdForecastState.test.ts:239#a MEASURED calibration`),
  and the reader supplies none at all, which it says in its own header rather
  than papering over with a default accuracy
  (`lib/contextKernelRead.ts:65#calibration: null`; B6-M25 red).
- **§18.1 the nine contexts, as a platform object (S55)** —
  `lib/contextKernel.ts:49#export const KERNEL_CONTEXTS` is the spec's nine
  names in the spec's order (User · Temporal · Spatial · Trip · Social ·
  Experience · World · Safety · Attention) and
  `lib/contextKernel.ts:222#export function assembleContextKernel(` returns
  every one of them as a value or an explicit null
  (`test/opportunityEngine.test.ts:109#the spec's nine names`). A context
  nobody supplied is UNKNOWN and is REPORTED as unknown, never read as its
  empty value — no trip is not "not on a trip"
  (`lib/contextKernel.ts:244#export function unknownContexts(`). Local time
  comes from a DECLARED offset or is null: the server's clock is not a guess
  about a viewer's evening, and an impossible offset is refused rather than
  clamped (`lib/contextKernel.ts:186#export function localHourFrom(`;
  B6-M17b, B6-M18 red). Safety is DERIVED from the world reading and cannot
  be declared: the kernel takes no safety input at all, and a subject is
  suppressed exactly when the crowd fold refused its level as a safety claim
  (`lib/contextKernel.ts:209#export function deriveSafetyContext(`;
  `test/opportunityEngine.test.ts:144#SAFETY is derived`). The kernel carries
  no viewer id, no profile and no coordinate — the viewer's position becomes
  one ETA scalar per subject in the route and is dropped
  (`test/opportunityEngine.test.ts:157#no viewer id`).
- **§5 / §6 the Opportunity stage, and what it refuses to be (S56, S46)** —
  `lib/opportunityEngine.ts:222#export function buildOpportunities(` runs once
  per subject in the kernel's world context and REIMPLEMENTS NO ENGINE: the
  verdict is `lib/compassDecision.decideCompass` — §10's seven decisions with
  safety first, the live-reading rule, friction, intent compatibility, peak
  interception and the switching cost — and this stage only translates four of
  those seven into opportunities and the other three into refusals
  (`lib/opportunityEngine.ts:72#export const KIND_OF_DECISION`;
  `test/opportunityEngine.test.ts:178#only four decisions`). Relevance is
  user-specific and is built from tables that already exist: the Attention
  Engine's own `RELEVANCE_WEIGHT`, the decision engine's own intent-relative
  value, and a discount when the interception is unknown — an unknown ETA is
  an unknown interception, stated, never assumed reachable
  (B6-M13, B6-M14, B6-M15 red). An undeclared intent is an absence, not a
  preference the engine invents.
- **§5 an opportunity claims nothing about the world** — the projection is a
  canonical subject id, a kind, a relevance for THIS request, the reasons, the
  §18.2 window the evidence supports, the §5.1 truth block OF THAT EVIDENCE
  and the claim refs. It has no world value, and that is enforced on the wire
  rather than asserted in a comment: the route scans both the projections and
  the exact bytes it is about to serialize, and REFUSES the whole response if
  either ever grows a density, a trajectory, a vibe or a count
  (`lib/opportunityEngine.ts:151#export const FORBIDDEN_WORLD_VALUE_KEYS`;
  `lib/opportunityEngine.ts:172#export function opportunityWorldValueKeys(`;
  `routes/opportunities.ts:216#const worldValues`). The guard is not vacuous —
  it finds a planted key (`test/opportunityEngine.test.ts:271#not a vacuous check`) —
  and with one planted in the surface projection the route answered
  `db_error` instead of serving it (B6-M20, red, the refusal observed on the
  wire).
- **§20 safety outranks opportunity, before ranking exists** — a suppressed
  subject yields NO projection at ANY relevance label and a refusal that says
  which kind of "no" it is
  (`lib/opportunityEngine.ts:232#reason: "safety_suppressed"`;
  `test/opportunityEngine.test.ts:211#at any relevance`; B6-M11 red). This is
  a second gate, not the only one: the decision engine already answers SKIP on
  a Live `unsafe_density`, and the stage removes the subject before either
  ranking or serialization.
- **§20 silence is reported, never implied** — every subject that produced no
  opportunity produces a NAMED refusal, and "we could not look" is spelled
  differently from "we looked and there is nothing to act on"
  (`test/opportunityEngine.test.ts:188#a DIFFERENT refusal`; B6-M12 red).
- **§6 the feature-specific projections** — `lib/opportunityEngine.ts:321#export const SURFACE_FIELDS`
  and `lib/opportunityEngine.ts:332#export function projectForSurface(` give
  Map, Discovery, Wall, Home and Compass each a SUBSET of the same projection:
  a surface may drop a field and may never add one, and every value a surface
  receives is copied from the stage's output rather than computed
  (`test/opportunityEngine.test.ts:282#a SUBSET`; B6-M16 red).
- **§6 the route, and what it does not read** — `routes/opportunities.ts:107#router.get(`
  serves `GET /api/intel/opportunities` behind `opportunity_engine_enabled`
  (2840, seeded FALSE), read fail-closed: with the flag absent — production's
  state — it answers `feature_disabled` and reads nothing, which is the case
  the suite poisons the snapshot table to prove
  (`routes/opportunities.ts:117#opportunity_engine_enabled`;
  `test/opportunitiesRoute.test.ts:102#the flag ABSENT`; B6-M19 red). Behind
  it the Live gates still decide whether anything is served: with the pilot
  closed every subject is refused `live_intelligence_unavailable` and no
  opportunity is invented to fill the page
  (`routes/opportunities.ts:158#const readable = await liveLabelsServable`;
  `test/opportunitiesRoute.test.ts:147#Live pilot CLOSED`; B6-M21 red). It
  reads NO trip table — the Trips lane owns those reads, and the TripContext
  is what the caller declared for this request and is stored nowhere. The
  place the viewer is already at is context, not an offer
  (B6-M23 red).
- **§5 / §18.2 the world reading is served where a world reading belongs** —
  the response's `contexts.world` carries each subject's `CrowdState` and
  `ForecastState`, or the forecast's named refusal
  (`routes/opportunities.ts:237#world: kernel.world.subjects.map`;
  `test/opportunitiesRoute.test.ts:197#the WORLD block`). Through the route,
  over the fake PostgREST double, a `busy` + `building` subject serves density
  `busy`, momentum `building`, balance NULL (no `crowd.direction` claim: not
  "holding"), and a forecast at the requested 90-minute horizon that expects
  `packed`, is classed `predicted`, is `calibrated: false` and sits at
  `provisional` — below the Live floor. A subject with no trajectory serves
  `no_trajectory_evidence`; a subject with a safety reading serves no density
  and `safety_level_not_forecastable` (B6-M24 red).
- **§18.2 the six temporal fields, on a served state (S110)** — the shared
  envelope existed and was carried by callerless states; it is now on the wire.
  Every opportunity carries `observedAt` / `effectiveFrom` / `effectiveUntil` /
  `expiresAt` / `freshness` / `predictedFor` as its window, a forecast-backed
  one carrying `predicted_for` and an observation-backed one carrying null, and
  the same envelope rides every served crowd and forecast state
  (`lib/crowdState.ts:184#export function envelopeTemporal(`;
  `test/opportunitiesRoute.test.ts:117#a live reading is one go_now`).
- **2840 executed (DB-7)** — on the lane's local replica the file applied
  inside the canonical chain and the row reads FALSE; deleted and re-applied
  it seeds FALSE again; and applied over a row an operator had set TRUE it
  RAISED its postcondition and committed nothing —
  *"this migration refuses to certify a surface an owner has not enabled"*
  (`migrations/2840_opportunity_engine_flag.sql:54#RAISE EXCEPTION`).
  Never on portava-ci, never on production.

### 6.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S40 Crowd engine → `CrowdState` | W | **C** | The object exists with the row's three axes and no fourth — density, momentum, arrival-departure balance — folded from the one read path, with the safety level refused as a density and no quality field representable (B6-M1, B6-M2b, B6-M3, B6-M4 red); served per subject on `GET /api/intel/opportunities` behind 2840's FALSE flag and route-tested. |
| S45 Forecast → `ForecastState` with calibration | W | **C** | Horizon, `predicted_for` and a calibration block, always classed `predicted` and never inheriting the evidence's class (B6-M6 red), capped below the Live floor while uncalibrated (B6-M7b red), refusing rather than forecasting on no trajectory, on a safety reading, and past the evidence's life (B6-M5, B6-M9, B6-M10 red); served with its refusal beside it (B6-M24, B6-M25 red). |
| S46 Opportunity → `OpportunityProjection` | W | **C** | One shared projection for all five surfaces instead of each building its own, carrying relevance, reasons, the evidence's §5.1 truth and §18.2 window and NO world value — the prohibition enforced on the wire, not documented (B6-M20 red, the response refused). The surfaces' legacy builders are untouched and still run, which is what §1 requires of them. |
| S55 Context Kernel with the nine §18.1 contexts | W | **C** | A platform kernel, not a Compass-local one: the nine names in the spec's order, every one present as a value or an explicit null, unknown contexts reported as unknown, safety derived and undeclarable, no viewer id and no coordinate (B6-M17b, B6-M18 red); assembled per request by the route and consumed by the stage below it. `compass/CompassContextEngine.ts` is unchanged and no pre-existing surface has been migrated onto the kernel — that is integration work, not the row's ask. |
| S56 Opportunity Engine downstream of the kernel | N | **C** | The stage exists between the kernel and the surfaces, calls §10's decision engine rather than restating one rule of it, and feeds five feature-specific projections that may drop a field and never add one (B6-M11 to B6-M16 red); reached from a registered route behind 2840's FALSE flag, with a refusal for every subject that produced nothing (B6-M12, B6-M19, B6-M21 red). |
| S110 Six shared temporal semantics | W | **C** | The envelope the row found on callerless states only is now on a served wire: every opportunity's window and every served crowd and forecast state carries all six, with `predicted_for` set iff the state is predicted and null on every observation (B6-M6, B6-M24 red). |

**Held, with the reason.** **S39** stays W: a presence aggregate still has no
consumer, and publishing one is decision #9. **S42**, **S51** and **S52** stay
W: the Vibe engine, its seven candidate signals and its state are built and
guarded, and not one of the signals has a producer — client capture is
decision #6 and this lane does not take it. **S49** stays W with a narrower
gap: the Map's objects (§1), the Wall's moments (§3) and now every state this
section serves carry truth class, confidence, freshness AND coverage;
Discovery's candidate — §8's row, another unit's file — does not. **S57**
holds C and is less vacuous: the client still computes no crowd, vibe, safety,
opportunity or experience value, and there is now a server stage it could
consume instead. **S47** holds C: the stage reads `lib/liveClaimRead` and
nothing else, and calls the decision engine rather than re-deriving it.
**S53** and **S43** hold C: the Map's ExperienceState is untouched and this
section adds no second one — `lib/crowdState` owns the crowd axes the §5.3
tree also carries, and the two are folded from the same claims by the same
vocabulary. **S8** holds C: `unsafe_density` is refused as a density in one
more place. **S44**, **S60**, **S73**, **S74**, **S78**, **S80**, **S86**,
**S87**, **S88**, **S102** and **S103** are untouched by this section.
**S17** stays X. **S18**–**S21**, **S24**–**S26**, **S30**, **S32**, **S33**,
**S35**, **S111**, **S112**, **S113**, **S118**, **S19** and **S54** are
unchanged here and hold for the reasons their rows and §1.3 give — the
anonymous ingest posture, on-device capture and the signal ingest are the
owner's decisions, and no line of this section touches them.

### 6.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B6-M1 | S40 | `lib/crowdState.ts` | `unsafe_density` admitted as a density | 2 | 0 |
| B6-M2b | S40 | `lib/crowdState.ts` | a balance invented from the trajectory | 1 | 0 |
| B6-M3 | S40 | `lib/crowdState.ts` | the first claim of an axis instead of the newest | 2 | 0 |
| B6-M4 | S40, S110 | `lib/crowdState.ts` | the LATEST expiry as the window's end | 1 | 0 |
| B6-M5 | S45 | `lib/forecastState.ts` | no trajectory forecast as "steady" | 1 | 0 |
| B6-M6 | S45, S110 | `lib/forecastState.ts` | the truth class inherited from the evidence | 2 | 0 |
| B6-M7b | S45 | `lib/forecastState.ts` | the uncalibrated ceiling raised into the Live band | 1 | 0 |
| B6-M8 | S45 | `lib/forecastState.ts` | two rungs, and off the end of the ladder | 1 | 0 |
| B6-M9 | S45 | `lib/forecastState.ts` | a safety reading forecast like any other | 1 | 0 |
| B6-M10 | S45 | `lib/forecastState.ts` | the horizon bound dropped | 1 | 0 |
| B6-M11 | S56 | `lib/opportunityEngine.ts` | the safety suppression dropped | 1 | 0 |
| B6-M12 | S56 | `lib/opportunityEngine.ts` | "could not look" spelled as "nothing found" | 1 | 0 |
| B6-M13 | S56 | `lib/opportunityEngine.ts` | the relevance label ignored | 1 | 0 |
| B6-M14 | S56 | `lib/opportunityEngine.ts` | an undeclared intent read as compatible | 1 | 0 |
| B6-M15 | S56 | `lib/opportunityEngine.ts` | an unknown interception read as reachable | 1 | 0 |
| B6-M16 | S46 | `lib/opportunityEngine.ts` | a surface projection that ADDS a world value | 1 | 0 |
| B6-M17b | S55 | `lib/contextKernel.ts` | 3 a.m. classed as early morning | 1 | 0 |
| B6-M18 | S55 | `lib/contextKernel.ts` | an impossible UTC offset accepted | 1 | 0 |
| B6-M19 | S56 | `routes/opportunities.ts` | the flag read ignored | 2 | 0 |
| B6-M20 | S46 | `lib/opportunityEngine.ts` | a world value planted on the WIRE (the route refused: `db_error`) | 4 | 0 |
| B6-M21 | S56 | `routes/opportunities.ts` | the Live gates ignored | 1 | 0 |
| B6-M22 | S55 | `lib/contextKernelRead.ts` | an unreadable notification preference read as "available" | 1 | 0 |
| B6-M23 | S56 | `routes/opportunities.ts` | the place the viewer is at offered back to them | 1 | 0 |
| B6-M24 | S45 | `routes/opportunities.ts` | the forecast's refusal silenced | 2 | 0 |
| B6-M25 | S45 | `lib/contextKernelRead.ts` | a calibration nobody measured | 1 | 0 |
| DB-7 | S56 | replica | 2840 applied in the chain (FALSE), deleted, re-applied (FALSE); over a TRUE row it raised its postcondition and committed nothing | — | — |

### 6.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2840 exists on the
lane's local replica and nowhere else; `opportunity_engine_enabled` is seeded
FALSE and flipping it is the owner's, because it opens a user-facing surface.
No client calls the route — the five surface shapes exist and no surface
consumes one, so `projectForSurface` is a contract with a registered caller
(the route) and no product reader. Nothing has been migrated ONTO the kernel
either: `compass/CompassContextEngine.ts`, the Wall's candidate loaders and
Discovery's ranker all still build what they build, which is what §1 requires
while a new stage is partial and gated, and which means §6's "surfaces consume
projections" is half-built — the projections exist and are served; the
consumption is integration work with its own owner decision.

The forecast is the weakest object here and says so in its own band: no
producer in this tree supplies a MEASURED calibration, so every forecast the
route serves is uncalibrated and capped below the Live floor by construction —
and `intel_attributions`, which a real calibration would come from, is not in
production. In production every intel table holds zero rows and
`intel_live_promoted_scopes` is empty, so behind the flag the route would
serve no opportunity and an empty world block for every place: what it would
refuse there is the pilot, not the schema. And the whole stage still stands on
human taps: there is no device signal, no acoustic feature and no motion
feature to fold, because none is captured (S28, S29). **Realised in
production: 0.0 %**, unchanged.

**The headline, restated from the rows** (the `## Headline` table at the top of
this document is left as §5 wrote it; this lane and the §7 lane land
separately and the integrator recomputes it after both merge, so the restated
count lives here where "last statement wins" can read it):

| Bucket | Count |
|---|---|
| BUILT-AND-CORRECT | **93** |
| BUILT-BUT-WRONG | **29** |
| NOT-BUILT | **4** |
| CANNOT-VERIFY | **1** |

Headline after §6 in this worktree (last statement wins): C=93 W=29 N=4 X=1

### 6.5 A second pass — the bridge from an opportunity to an outcome

§5.4 draws one more arrow after the stage §6.1 built:

>   WORLD STATE → OPPORTUNITY → ACTION → **EXPERIENCE SESSION** → OUTCOME →
>   MEMORY / CALIBRATION (when permitted)

and one constraint on it: *"It is not a raw tracking history."* S54 read
*"No such object. `CompassLiveEngine.ts` is a plan-timing companion session;
`LayoverSessionService` is layover-scoped. Neither bridges a world opportunity
to an outcome."* This pass builds it, and the interesting part is what it
did **not** build.

- **§19 says inspect before materialising, and this is what that found** —
  `lib/experienceSession.ts:10#§19 SAYS INSPECT` records the mapping: the
  OUTCOME already has a canonical owner, because migration 2130 declined the
  Intelligence Gathering spec's `intel_outcomes` table *"in favour of
  canonical_events"* and `lib/intelOutcomes.ts` is that ruling in code; and
  the ACTION spine already exists, with a payload sanitiser that strips raw
  GPS at every depth. So this bridge adds **no table, no column, no index and
  no verb**. A session is TWO ROWS on the existing spine — an opening
  `direction` event and the outcome's own existing verb — and its state is the
  FOLD over them (`lib/experienceSession.ts:532#export function foldSession(`;
  `test/experienceSession.test.ts:152#the fold takes the CLOSE`). The only
  platform change is one new allow-listed payload key beside `intel`, so the
  I4a/I4b outcome contract stays exact
  (`lib/canonicalEvents.ts:122#"experience_session",`;
  `test/experienceSession.test.ts:164#ALLOW-LISTED`). Migration 2841 seeds a
  flag and states the same reasoning in SQL
  (`migrations/2841_experience_session_flag.sql:41#PRECONDITION FAILED: public.canonical_events`).
- **The bridge itself** — `lib/experienceSession.ts:367#export function openExperienceSession(`
  opens a session against an OPPORTUNITY (lib/opportunityEngine's own four
  kinds, §6.1), carrying the subject, the claim refs the opportunity rested on
  and a bounded window; a kind outside that vocabulary is refused as
  `no_opportunity_reference`, because a session with no opportunity is not a
  bridge (`test/experienceSession.test.ts:69#NOT a bridge`; B7-M3 red).
  `lib/experienceSession.ts:486#export function closeExperienceSession(`
  closes it with a RESULT from the existing outcome vocabulary and OPTIONAL
  feedback on the existing 1..5 scale, and the closing event carries the
  outcome's OWN existing verb — so a closed session is, to every existing
  reader, one of the outcome events that already exist
  (`test/experienceSession.test.ts:113#OWN existing verb`; B7-M4 red, 3 cases).
- **Why it is not a tracking history, structurally** — five separate
  mechanisms, none of them a rule someone has to remember.
  ONE SUBJECT: the envelope has a single `subject_id` and every trail-shaped
  key — path, route, trail, waypoints, visits, previous/next subject, track,
  and the coordinate names — is refused at any depth, at build time and again
  on the wire (`lib/experienceSession.ts:181#export const SESSION_FORBIDDEN_KEYS`;
  `lib/experienceSession.ts:203#export function sessionForbiddenKeys(`;
  `routes/experienceSessions.ts:226#const trail = sessionForbiddenKeys`;
  `test/experienceSession.test.ts:83#cannot be given a trail`; B7-M5 red).
  ONE OPEN SESSION: a second while one is open is refused, so sessions cannot
  accumulate into a parallel trail
  (`routes/experienceSessions.ts:204#already_open`;
  `test/experienceSessionsRoute.test.ts:156#a SECOND session`; B7-M9 red).
  NO HISTORY READ: the store exports exactly three functions — the open
  session, one session by id, and an append — and the suite asserts that set
  (`test/experienceSession.test.ts:188#no list, no history`).
  A BOUNDED LOOK-BACK: the one read cannot see further back than a session can
  live, so no query here could answer "where has this person been"
  (`lib/experienceSessionStore.ts:71#const since = new Date(nowMs`; B7-M12 red).
  A BOUNDED LIFE: `expires_at` is mandatory and at most twelve hours, and an
  unbounded one is refused rather than clamped
  (`lib/experienceSession.ts:99#export const MAX_SESSION_HOURS`; B7-M6 red).
- **Closing is terminal, and an expired window cannot be closed with an
  outcome** — a closed session cannot be closed again (B7-M2 red), and a
  session whose window has passed is refused `expired` rather than accepting a
  late outcome: an outcome reported after the window is not evidence about that
  window, and feeding it to the calibration report would be a lie
  (`test/experienceSession.test.ts:141#an EXPIRED session`;
  `test/experienceSessionsRoute.test.ts:347#an EXPIRED session`; B7-M1 red).
  The state itself is folded, never a stored status somebody could set
  (`lib/experienceSession.ts:460#export function sessionState(`).
- **A failed read is a refusal, never "you have no session"** —
  `lib/experienceSessionStore.ts:80#read_failed` returns a named refusal, and
  the route will not open a second session on the strength of a read that
  failed; a refused WRITE is reported rather than logged and swallowed, which
  is why this module does not use the spine's fire-and-forget `recordEvent`
  (`lib/experienceSessionStore.ts:15#WHY NOT recordEvent`;
  `test/experienceSessionsRoute.test.ts:208#a FAILED read`;
  `test/experienceSessionsRoute.test.ts:220#a refused WRITE`; B7-M7, B7-M8 red).
- **Reached, and keyed on the caller** — three routes behind
  `experience_session_enabled` (2841, seeded FALSE), read fail-closed: with the
  flag absent — production's state — all three answer `feature_disabled` and
  neither read nor write, asserted by counting the rows the double stored
  (`routes/experienceSessions.ts:163#experience_session_enabled`;
  `test/experienceSessionsRoute.test.ts:109#the flag ABSENT`; B7-M10 red).
  Every read and write is keyed on the caller's own id, so another person's
  session simply does not resolve
  (`test/experienceSessionsRoute.test.ts:196#does not resolve`; B7-M11 red).
- **2841 executed (DB-8)** — on the lane's local replica: applied (FALSE),
  rolled back with `db/rollback/2026-09-12-2841-experience-session-flag-rollback.sql`,
  re-applied (FALSE); and over a row an operator had set TRUE **both** files
  refused — the migration raised its postcondition and the rollback refused to
  delete a surface someone had enabled
  (`migrations/2841_experience_session_flag.sql:58#RAISE EXCEPTION`). Never on
  portava-ci, never on production.

### 6.6 Row moves (second pass)

| id | was | now | why |
| --- | --- | --- | --- |
| S54 `ExperienceSession` bridges opportunity → action → outcome | N | **C** | The object exists and bridges §6.1's opportunity kinds to the existing outcome vocabulary, adding no table and no verb — two rows on the canonical spine and a fold over them — and it is not a tracking history by five separate mechanisms: one subject with every trail-shaped key refused at any depth, one open session per viewer, a store with no history read, a look-back bounded by one session lifetime, and a bounded life (B7-M1 to B7-M12 red); reached from three routes behind 2841's FALSE flag, route-tested including the OFF arms that write nothing. |

**Held, with the reason.** **S113** (`ExperienceOutcome`: result / calibration
/ optional feedback) stays **W**, with the gap now narrower and exactly
locatable: the result and the optional feedback are real — a close carries an
outcome from the existing vocabulary and an optional 1..5 rating, on the
outcome's own verb — and there is now an ExperienceSession for an outcome to
close, which is what the row said was missing. The calibration half is
unchanged: `lib/intelCalibrationScheduler.ts:80#payload->intel` counts only
events carrying the exact `payload.intel` envelope, which requires a served
snapshot id and claim id pairing that a session's claim refs do not carry, and
`intel_attributions` (2277) is still absent from production. A session close is
therefore visible to a reader of the session, not to the calibration report.
**S92** and **S112** stay W: a session is not a Memory and this pass added no
lineage stage; `lib/sensingRevocationLineage.ts` is unchanged, and canonical
events are covered by the account-deletion path that already owns that table —
which the rollback file states rather than quietly relying on. **S56**, **S46**
and **S55** hold C from §6.1: the session consumes the opportunity kinds and
adds no second stage. **S1** holds C, and this pass is a test of it: the
obvious way to build a session was a table, and §19's instruction to map onto
canonical owners first is why there is not one.

### 6.7 The mutations, second pass

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B7-M1 | S54 | `lib/experienceSession.ts` | an expired session closed with an outcome | 2 | 0 |
| B7-M2 | S54 | `lib/experienceSession.ts` | closing no longer terminal | 2 | 0 |
| B7-M3 | S54 | `lib/experienceSession.ts` | a session opened with no opportunity kind | 1 | 0 |
| B7-M4 | S54 | `lib/experienceSession.ts` | the close written under the opening verb | 3 | 0 |
| B7-M5 | S54 | `lib/experienceSession.ts` | a trail-shaped envelope accepted by the guard | 1 | 0 |
| B7-M6 | S54 | `lib/experienceSession.ts` | the twelve-hour bound dropped | 1 | 0 |
| B7-M7 | S54 | `lib/experienceSessionStore.ts` | a failed read answered as "no session" | 1 | 0 |
| B7-M8 | S54 | `lib/experienceSessionStore.ts` | a refused write swallowed | 1 | 0 |
| B7-M9 | S54 | `routes/experienceSessions.ts` | a second session opened while one is open | 1 | 0 |
| B7-M10 | S54 | `routes/experienceSessions.ts` | the flag read ignored | 2 | 0 |
| B7-M11 | S54 | `lib/experienceSessionStore.ts` | the actor filter dropped from the read | 1 | 0 |
| B7-M12 | S54 | `lib/experienceSessionStore.ts` | the look-back window unbounded | 1 | 0 |
| DB-8 | S54 | replica | 2841 applied (FALSE), rolled back, re-applied (FALSE); over a TRUE row the migration AND the rollback both refused | — | — |

### 6.8 The ceiling, second pass

Nothing here is deployed, enabled or production-realised. 2841 exists on the
lane's local replica and nowhere else; `experience_session_enabled` is seeded
FALSE and is the owner's, and it opens a surface that WRITES canonical events
for a person — the first write surface this lane has built, which is why both
the migration and its rollback refuse to act over a TRUE row. No client calls
any of the three routes, and no surface offers the action that would open a
session: the opportunity stage that would feed it is itself behind 2840's FALSE
flag. The loop the spec draws therefore stops one arrow short of where it
points: OPPORTUNITY → ACTION → SESSION → OUTCOME is built and closes, and
OUTCOME → CALIBRATION does not carry from here, because the calibration report
counts only the `payload.intel` envelope and `intel_attributions` is not in
production (S113, held W above). And the same floor holds as everywhere else in
this census: in production every intel table holds zero rows, so there is no
opportunity to act on in the first place. **Realised in production: 0.0 %**,
unchanged.

**The headline, restated from the rows after the second pass** (the
`## Headline` table at the top of this document is still left as §5 wrote it,
for the reason §6.4 gives):

| Bucket | Count |
|---|---|
| BUILT-AND-CORRECT | **94** |
| BUILT-BUT-WRONG | **29** |
| NOT-BUILT | **3** |
| CANNOT-VERIFY | **1** |

Headline after §6 in this worktree (last statement wins): C=94 W=29 N=3 X=1

### 6.9 The last arrow — an outcome the calibration report can count

§6.6 held **S113** at W with a precise reason: a session close carried a result
and optional feedback, and `lib/intelCalibrationScheduler.ts:80#payload->intel`
counts only events carrying the exact `payload.intel` envelope, which a
session's claim refs cannot supply. That reason is now closed the only way it
could be closed honestly — by going through the path that already exists.

- **One event, both envelopes** — a close that NAMES the served snapshot and
  claim is recorded through `lib/intelOutcomes.recordIntelOutcome`, the
  existing outcome path, with the session's closure riding as a SIBLING of
  `intel` rather than inside it, so the shared I4a/I4b contract is still
  exactly its six keys (`lib/intelOutcomes.ts:178#experienceSession?: Record<string, unknown>;`;
  `lib/intelOutcomes.ts:204#if (input.experienceSession)`;
  `routes/experienceSessions.ts:412#if (q.snapshotId && q.claimId && q.servedAt)`).
  Through the real route the single written event carries `payload.intel`
  byte-exact — snapshot, claim, subject, outcome, the 1..5 rating and
  `served_at` — and `payload.experience_session` naming the session it closed,
  under the outcome's own verb; the suite then applies the calibration
  report's OWN predicate to it (verb ∈ `OUTCOME_VERBS` AND `payload.intel`
  not null) and it matches
  (`test/experienceSessionsRoute.test.ts:229#a close that NAMES`; B7-M13,
  B7-M14 red).
- **What is NOT a second copy** — the served-plausibility check, the
  claim-belongs-to-this-snapshot check and the per-(actor, snapshot) dedup all
  stay in `recordIntelOutcome`; this route adds none of them. A close naming a
  snapshot the viewer was never served is refused with that path's own reason
  and writes nothing (`test/experienceSessionsRoute.test.ts:329#NOT served`).
- **And when nothing permitted it** — §5.4 says MEMORY / CALIBRATION *"when
  permitted"*. A close that names no snapshot is recorded as the session's own
  event with `calibrated: false`, invisible to the calibration report and
  honestly so: no snapshot id is fabricated to be counted
  (`test/experienceSessionsRoute.test.ts:285#names NO snapshot`;
  `routes/experienceSessions.ts:39#THE LAST ARROW`).

### 6.10 Row moves (third pass)

| id | was | now | why |
| --- | --- | --- | --- |
| S113 `ExperienceOutcome`: result / calibration / optional feedback | W | **C** | All three parts, on one event: the result from the existing outcome vocabulary, the optional 1..5 feedback, and the calibration link — the close writes the exact `payload.intel` envelope the daily calibration report filters on, with the session's closure beside it, through the EXISTING outcome path rather than a second copy of its checks (B7-M13, B7-M14 red; the report's own predicate applied to the written event in the suite). A close that names no served snapshot says `calibrated: false` instead of inventing a snapshot id. |

**Held, with the reason.** The ceiling on this row is now a deployment one and
is stated rather than scored: the calibration reader is gated on
`intel_calibration_report`, `intel_attributions` (2277) is still absent from
production, and `experience_session_enabled` is FALSE everywhere — so no such
event can exist in production today, and the row is C about code that is
correct, reached and mutation-proven, not about rows that exist. **S54** holds
C: the bridge is unchanged; this pass only gave its close a second, richer
destination. **S1** holds C: still no second outcome store — the close writes
one canonical event through the one path that already owned outcomes.

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B7-M13 | S113 | `routes/experienceSessions.ts` | the calibration arm never taken | 2 | 0 |
| B7-M14 | S113 | `lib/intelOutcomes.ts` | the session's closure dropped from the event | 1 | 0 |

**The headline, restated from the rows after the third pass** (the
`## Headline` table at the top of this document is still left as §5 wrote it,
for the reason §6.4 gives):

| Bucket | Count |
|---|---|
| BUILT-AND-CORRECT | **95** |
| BUILT-BUT-WRONG | **28** |
| NOT-BUILT | **3** |
| CANNOT-VERIFY | **1** |

Headline after §6 in this worktree (last statement wins): C=95 W=28 N=3 X=1
## 7. What Discovery ranks on, what a layover cannot outrun, and the place the Map still snaps to

*Written 2026-09-12 by the Sensing lane's surface-integration half (§1, §2,
§7–§17, §21, §22, §24). Agent D holds §3–§6 and §18–§20 concurrently in another
worktree; nothing here enters those files. Where a row's fix lives in the Trips
or Telegraph trees this section says so and leaves the row where it is.*

Three things happened. Discovery, which ranked on taste, graph, behaviour and
trails and read no live state and no safety state at all, now ranks on the eight
inputs §8 names — through the same engine Compass's §10 decision runs on, behind
a flag seeded FALSE. The Layover engine, which did feasibility and safe-return
without ever reading a live claim, now has friction in the arithmetic: a live
queue is minutes, and the existing safe-return engine — not a new one — decides
what those minutes cost. And a row this census had marked BUILT-AND-CORRECT
turned out not to be: **the Map's §22 zone-contribution ingest assigns an
observation to the NEAREST PLACE to satisfy a foreign key**, which is the one
thing §14 and §18.3 both forbid by name. S97 goes back to W. A fourth thing did
NOT happen, and is recorded because it nearly did: S66 ("safety outranks
opportunity") gained the code it was missing on two more surfaces and **stays
W**, because it is a prohibition and on a default deployment none of the three
refusals is switched on.

### 7.1 What was built, and where

**(a) Discovery ranks on live intelligence, and cannot be made to rank on
absence.** `lib/discoveryLiveRank.ts` is a pure engine that grades one served
row on §8's eight inputs — live ExperienceState, forecast, travel time,
friction, compatibility, freshness, safety, and the composite Opportunity value
— as seven axes plus a safety verdict
(`lib/discoveryLiveRank.ts:371#gradeLiveRow`). Every world fact reaches it as a
`LiveClaimEnvelope` from the one gated read path, and is summarised by
`summariseLiveState` and valued by `experienceValue` **imported from
`lib/compassDecision`**, not restated — so Discovery cannot rank on a reading
Compass's decision would refuse, and the two surfaces cannot drift. That reuse is
the §1 directive applied to this work rather than quoted at it.

Four refusals are the load-bearing part, and each is the property a mutation
turned red (§7.3):

- **Safety outranks opportunity, downward only.** A Live-qualified
  `unsafe_density` sets `demoted` (`lib/discoveryLiveRank.ts:421`), zeroes the
  opportunity value, and the sort puts every demoted row behind every
  non-demoted one before any score is compared
  (`lib/discoveryLiveRank.ts:462`). No mode, no weight and no evidence
  combination can promote it; the suite asserts that over all eight modes.
- **Absence is not quiet.** A row with no live reading is not scored at all
  (`lib/discoveryLiveRank.ts:410#hasWorldEvidence`) and keeps its incoming
  position. A distance alone is not world evidence and never moves anything —
  letting it would have been a second, unaudited distance ranker beside
  `lib/discoveryPde`.
- **"Could not look" is not "saw nothing."** A closed Live gate, or a row with
  no canonical subject to look up, is labelled `unreadable` rather than `none`,
  and the two reach the wire as different facts.
- **Busy is not good.** Crowd level reaches the score only through
  `experienceValue`, which is intent-relative and answers null without a
  declared crowd preference. Under the five modes that declare none, two rows
  differing only in how crowded they are get the identical influence, and their
  order is unchanged.

Influence is bounded in POSITIONS, not in score units: each grade carries a
signed influence in −1..1 and the ranker spends it against the incoming
position, capped at `LIVE_RANK_MAX_POSITIONS`
(`lib/discoveryLiveRank.ts:112#LIVE_RANK_MAX_POSITIONS`) over a head window of
`LIVE_RANK_WINDOW` rows (`:112#LIVE_RANK_WINDOW`). A place nobody has reported
on cannot be pushed off page one by one that has been, and a fully-evidenced
place cannot travel from last to first — the suite places a perfect row last in
a 45-row window and asserts both.

The gated half is `lib/discoveryLiveRankRead.ts`: the flag
(`:45#DISCOVERY_LIVE_RANK_FLAG`), the mode parse that refuses an unknown string
rather than honouring it (`:63#parseIntentMode`), and the one call a serve point
makes (`:130#withDiscoveryLiveRank`), which with the flag off returns the very
array it was handed (`:142`) having read no claim. It is wired into the REAL
feed at both serve points, and **before the page slice** so it decides what page
one contains rather than shuffling what page one already held:
`routes/discovery.ts:1859#withDiscoveryLiveRank` (the cache-A path) and
`:2194#withDiscoveryLiveRank` (the cold path). Migration 2850 seeds
`discovery_live_rank_enabled` FALSE
(`src/migrations/2850_discovery_live_rank_flag.sql:39`) and its postcondition
refuses to commit over a TRUE row (`:46`).

**(b) `whyNow` has a producer.** §1 recorded S70 as built and wrong on exactly
one field: `whyNow` was always null because no live producer existed for a place
on that surface. It exists now. `lib/discoveryCandidate.ts:325#whyNowOf` copies
the grounded reasons the rank engine produced — `crowd_busy`,
`trajectory_building`, `walk_in_refused`, `queue_45m`, `reported_vibe_going_off`
— in the claims' own vocabulary, and answers **null**, never `[]`, whenever no
grade was computed or the grade found no reading (`:299#whyNowOf`). "Absent" and
"nothing observed" both read as null; neither can read as "nothing applies".
The route suite asserts both arms with the candidate projection on: the place
with a reading carries `["crowd_busy"]`, the two without carry null.

**(c) The eight intent modes are §8's, over one engine.**
`lib/discoveryLiveRank.ts:103#DISCOVERY_INTENT_MODES` is the spec's list verbatim
and in its order — Right Now, Tonight, Explore, Quiet, Social, High Energy,
Nearby, Trip — and each mode is a weight vector over the SAME axes
(`:152#INTENT_MODE_PROFILES`), never an axis of its own; the suite asserts the
axis sets are identical across all eight. Quiet / Social / High Energy declare a
crowd preference to the shared `experienceValue`; Right Now weights interception,
Tonight the forecast, Nearby travel time, Trip the durability of the window, and
Explore declares an intent with no crowd table — so five of the eight cannot
value a crowd at all. `GET /discovery?intentMode=…` reaches them.

**(d) A layover's friction became minutes the existing engine can see.**
§11 asks the Temporal Freedom Engine to intersect feasibility with live
Experience value, forecast, friction and safe-return. `lib/layoverLiveIntersection.ts`
is that intersection, and it is deliberately **not** a second feasibility
engine: it changes `assess`'s INPUTS and its candidate set, and the existing
`LayoverSafetyEngine` — the one that already holds the certified deadline —
decides. A Live-qualified `queue.wait` is added to the card's activity time
(`lib/layoverLiveIntersection.ts:195`), capped
(`:117#QUEUE_CAP_MINUTES`); a Live-qualified `unsafe_density` or refused walk-in
drops the card (`:179`); survivors order by intent-relative value with a window
that will have decayed before arrival demoted, never dropped
(`:238#compareByLive`). A card with no reading is returned untouched in every
respect. Only chips that are crowd preferences become one
(`:127#LAYOVER_INTENT_BY_CHIP`): `food`, `shopping` and `culture` say what a
traveller wants to do, not how crowded they want it, and map to nothing.

The wiring is `services/airport/LayoverRecommendationService.ts:89#readLayoverLive`
(flag `:42#LAYOVER_LIVE_INTERSECTION_FLAG`, gates, one read per bridged
candidate), called before the assessment loop (`:456#readLayoverLive`), which
filters the drops and orders the rest (`:466`) and hands `assess` the adjusted
minutes (`:496`) that also land on the row (`:507#activity_time_min`). The
landside candidates gained the ONE bridge that makes a live read possible at
all: `discovery_places.canonical_location_id` is now selected and carried, so a
row with no canonical place has no subject and is never looked up. Migration
2851 seeds `layover_live_intersection_enabled` FALSE
(`src/migrations/2851_layover_live_intersection_flag.sql:42`, postcondition
`:49`). The suite drives the REAL `generateRecommendations` over the fake
PostgREST double: flag absent ⇒ the card keeps its own 90 minutes; flag on ⇒ 180,
because a 90-minute live queue is 90 minutes; a Live `unsafe_density` removes the
landside card and leaves the inside-airport ones; a closed pilot and an unbridged
place each change nothing.

**(e) The finding: the Map snaps a zone observation to the nearest place, to
satisfy a foreign key.** S97 was BUILT-AND-CORRECT on the strength of a grep:
*"No nearest-place snapping exists (`grep -riE "nearest place|nearestPlace|snap
to place"` → nothing)."* That grep now returns `routes/mapObservations.ts`, and
what it returns is not a comment about the prohibition — it is the thing itself.
`resolveZoneAnchorSubject` (**deleted 2026-09-25**; the file now records its own removal at `routes/mapObservations.ts:42#WHAT`)
reads the `geo_zones` row a §22 zone contribution names, finds the **nearest**
active place inside it (`:648#NEAREST`), and stores the observation against that
place as `subject_id` (`:802`), recording the zone beside it. Its own header
states the motive in the spec's own terms: *"`intel_observations.subject_id` FKs
`public.places`, and a zone is not a place."* That is "assign to the nearest place
merely to satisfy a foreign key", written out.

What the code does carry, and why it is a mitigation rather than a defence: the
`zone_id` is recorded alongside, so the zone is not lost; every failure branch is
fail-closed to `unknown_subject` rather than a mis-file; and the search radius is
capped (`ZONE_ANCHOR_MAX_RADIUS_M = 3_000`) because *"anchoring a crowd-direction
observation to a place 8 km away would attribute it to somewhere the contributor
never was"* — the module knows the hazard and bounds it. But a 3 km bound on a
mis-attribution is a smaller mis-attribution, not an absent one, and §14's
sentence has no radius in it. The path is reachable: the router is mounted
(`src/routes/index.ts:327#mapObservationsRouter`) behind
`map_contributions_enabled` (`routes/mapObservations.ts:741`).

Why this lane does not fix it: the only two fixes are to refuse §22's zone
contributions outright — deleting a Map feature that another spec asks for — or
to let an observation carry a subject that is not a `places` row, which is
`intel_observations.subject_id NOT NULL REFERENCES public.places(id)`
(`src/migrations/2130_intel_storage.sql:142`), the FK this census's own
CORRECTION HEADER names as what caps Sensing. Both are owner decisions. The row
goes to W with that ceiling stated, not to C with a caveat.

Note what this does **not** contradict: §1's re-derivation of S97 cited
`lib/sensingSubjectReconciliation.ts`, which genuinely refuses proximity and has
no distance threshold. That module is correct and is still correct. It is also
not the only resolver in the tree, and the row is about the tree.

**(f) The C rows re-read, and what my own work did to them.** §2, §9, §12, §14,
§15 and §16 were re-read against the code with the new paths in hand:

- **S7 (busy ≠ good)** holds C, on new evidence, because I built the path that
  could have broken it. `discoveryLiveRank` does convert a crowd level into a
  desirability number — but only through `experienceValue`, which is a statement
  about a viewer's declared preference, not about the place; under the five modes
  that declare none it is null and the crowd contributes nothing. The row's old
  evidence ("no enabled path converts activity into a desirability score") is
  now narrower than the truth and the truth is still on the right side of it.
- **S12 (no coverage ≠ quiet)** holds C and gained a second enforcement point:
  an unobserved place is not scored, so it cannot be ranked as though it had been
  observed and found empty (`lib/discoveryLiveRank.ts:410#hasWorldEvidence`).
- **S16 (user dislike ≠ bad venue)** holds C: the three modules added here
  perform no write of any kind — `grep -nE "\.insert\(|\.upsert\(|\.update\(|\.delete\("`
  over all three returns nothing — and read no personal feedback table.
- **S69 (search truth separate from ranking)** holds C, and is the row most at
  risk from this work. `routes/discoverySearch.ts` is untouched; the live layer
  is applied only to the recommendation feed, and it **re-orders, never
  removes** — the unsafe place is demoted to last and is still served. The
  Layover pass does drop a card, and a layover recommendation is not search.
- **S95** holds C: `grep -rn "current_vibe|current_crowd|current_energy" src/` is
  still zero hits; nothing here put dynamic state on a durable row.
- **S89 / S90** hold C: `grep -rn "intel_observations|intel_state_snapshots|liveClaimRead"`
  over `services/rentBuddy/` and `routes/rentABuddy*.ts` is still zero.
- **S99–S101** hold C: `lib/inputAssistance/liveSuggestions.ts` and
  `lib/quickSignal.ts` are untouched; the live layer built here is a ranking
  consumer and produces no label and no claim.
- **S102** holds C with its §3 ceiling unchanged: NOTIFY is still a routing
  decision no dispatcher consumes.
- **S122 / S123 / S126** hold C on this work's own evidence: 2850 and 2851 are
  additive single-INSERT files with a precondition and a postcondition that
  refuses a TRUE row — all four refusals EXECUTED, not read (DB-7, DB-8); both
  new surfaces ship with positive cases, flag-absent, flag-false,
  unreadable-table, gates-closed, malformed-input and expired-claim cases; and
  both flags are seeded FALSE with the enabling named as an owner decision in
  the migration itself.
- **S121** holds C: `grep -rn intel_live_promoted_scopes src/ --include=*.ts`
  filtered to writes still returns **zero** outside tests and scripts — the
  per-scope promotion allowlist has no writer, which is what the row rests on,
  and neither surface built here writes one.
- **S127** holds C: `grep -n "requiresSeparateControl: true" lib/locationPurposes.ts`
  returns six, not four — the row's claim is a floor and the floor still holds.
- **THE ROUTE-MOUNTING CHECK, applied to §2–§5's C rows rather than assumed.**
  A surface graded BUILT that no router mounts is not built, and this census
  has four new routes from the earlier batches. All four are mounted:
  `src/routes/index.ts:378#compassDecisionRouter` (S78, S79, S80, S86),
  `:339#wallMomentsRouter` (S73, S74, S76, S102),
  `:344#telegraphLiveReferencesRouter` (S87, S88, S89) and
  `:349#adminSafetyCandidatesRouter` (S103). Nothing moves; the check is
  recorded because a later reader should be able to see it was made.

### 7.2 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S68 Rank using live ExperienceState, forecast, travel time, friction, compatibility, freshness, safety and Opportunity value | N | **C** | All eight inputs are axes of one pure engine (`lib/discoveryLiveRank.ts:371#gradeLiveRow`) over the one gated live read, reusing Compass's own `summariseLiveState` / `experienceValue` rather than restating them; wired into the REAL `GET /discovery` at both serve points and before the page slice (`routes/discovery.ts:1859#withDiscoveryLiveRank`, `:2281#withDiscoveryLiveRank`) behind 2850's FALSE flag; influence bounded in positions, absence never scored, "could not look" distinguishable from "saw nothing". Mutations B7-M1 to B7-M10 and B7-R1 to B7-R5 each red. |
| S66 Safety constraints outrank opportunity/vibe; a dangerous place is never simultaneously promoted as "best move now" | W | **W** | **Built on three more surfaces and still W, deliberately.** The gap the row named is closed in CODE: Discovery's ranker reads safety state now — a Live-qualified `unsafe_density` demotes behind every other row before any score is compared (`lib/discoveryLiveRank.ts:462`), asserted over all eight modes and from first position — and on the layover surface the same reading removes the card (`lib/layoverLiveIntersection.ts:179`). It does not move because of **this census's own stricter rule for prohibitions** (see *"The rule for prohibitions"*): a "must never" is C when an artifact makes the violation unrepresentable or refuses it, and on a DEFAULT deployment nothing refuses it. Discovery's demotion is behind 2850, seeded FALSE; the layover drop is behind 2851, seeded FALSE; Compass's exclusion is behind an env constant whose own comment reads *"Default OFF"* (`src/compass/CompassLiveConstraints.ts:79#liveConstraintsEnabled`). Only the Map's unconditional priority sort (`lib/mapObjects.ts:335#safety`) holds everywhere, and §1's promotion-stripping addition to it is itself behind 2350. Four surfaces can refuse; one does. B7-M1 and B7-L3 red. |
| S70 Server-built DiscoveryCandidate with why-now, why-for-user, confidence, freshness and truth class | W | **C** | The one field the row is named for has a producer: `whyNow` carries grounded reasons in the claims' own vocabulary (`lib/discoveryCandidate.ts:431#whyNowOf`) and is null — never `[]` — when no grade was computed or no reading was found (`:325#whyNowOf`); route-tested with the candidate projection on, both arms. The other four fields were already carried. B7-R5 red. |
| S72 Intent modes — Right Now, Tonight, Explore, Quiet, Social, High Energy, Nearby, Trip — on the same shared intelligence | W | **C** | The spec's eight, verbatim and in order (`lib/discoveryLiveRank.ts:103#DISCOVERY_INTENT_MODES`), each a weight vector over the SAME axes of the SAME engine (`:154#INTENT_MODE_PROFILES`) — the suite asserts no mode has an axis of its own — and the crowd preference they declare is Compass's `experienceValue`, so "the same shared intelligence" is literal. Reachable as `GET /discovery?intentMode=…`; an unknown string is not honoured as a mode (B7-R4 red). |
| S85 Layover Temporal Freedom Engine intersects feasibility with live Experience value, forecast, friction and safe-return | W | **C** | The row's finding was `grep -rn liveClaimRead services/airport/` → nothing. It reads it now, and intersects rather than competing: a live queue becomes minutes the EXISTING `LayoverSafetyEngine` rates against the certified deadline (`services/airport/LayoverRecommendationService.ts:496`, `lib/layoverLiveIntersection.ts:195`), a live `unsafe_density` or refused walk-in removes the card, a decaying window demotes and never drops, and a card with no reading is untouched. Driven through the real `generateRecommendations` (90 → 180 minutes under a 90-minute queue). B7-L1 to B7-L4 red. |
| S97 Temporary activity must not be forced onto the nearest place ID when ownership is unknown; never assign to the nearest place merely to satisfy a foreign key | C | **W** | **The C rested on a grep that is now false.** `resolveZoneAnchorSubject` (**deleted 2026-09-25**; the file now records its own removal at `routes/mapObservations.ts:42#WHAT`) resolved a §22 zone contribution by finding the **nearest** active place in the zone and storing the observation against it; **that resolver, its haversine, its bbox pre-filter and its 3 km ceiling were all DELETED on 2026-09-25**, and what stores the subject now is `:802#subjectKind` reading lib/sensingSubjectReconciliation, which answers `unknown` unless there is an ownership signal. The sentences below are kept as the record of what this row measured on the day it was written; its own header gives the motive as the FK — *"`intel_observations.subject_id` FKs `public.places`, and a zone is not a place"*. Mounted (`src/routes/index.ts:327#mapObservationsRouter`) behind `map_contributions_enabled` (`routes/mapObservations.ts:741`). The 3 km ceiling and the recorded `zone_id` bound the mis-attribution; they do not make it absent, and §14's sentence carries no radius. Not fixable in this lane: the alternatives are deleting a §22 Map feature or removing `subject_id NOT NULL REFERENCES places(id)` (`src/migrations/2130_intel_storage.sql:142`), both owner decisions. |

**Held, with the reason.** **S3** and **S106** stay W, unchanged from §1: the
single presence architecture would have to be a store and a fusion layer that
`circle_presence`, `trip_crew_location_sessions`, `lib/locateFriendsSession` and
the Map's `social_zone`/`buddy_zone`/`crew_member` kinds all consume, and the
crew half of that lives in `src/domain/trips/` and `src/server/trips/`, which
this lane may not enter. Naming the change rather than making it: those four
models need one `PresenceEstimate` producer behind
`src/presence/domain/types.ts`'s existing precision ladder, and the ladder is
already right — it is the store and the four migrations of consumers that do not
exist. **S79** stays W and the gap is now exactly one surface: §2 grounded the
DECISION surface by construction (templates over claim values with the truth
class in every sentence), and this lane did not ground `/compass/ask`. What that
needs is a grounding check over the model's final text against the structured
evidence that was in its context — and the ask pipeline does not currently carry
live claims into context in a comparable form (`src/compass/CompassStructuredContext.ts`
reads none; only `artifacts/api-server/src/compass/CompassMediaContext.ts:278#await readLiveClaimEnvelopes` does), so the honest order is
evidence-in-context first, checker second. A checker wired to no evidence would
be a callerless contract, which this census counts as built and wrong.
**S83** stays W: a `TripWorldContext` needs `ExperienceSession`s (S54, N, and
§5 is the other lane's) and its natural home is the Trips tree. **S92** stays W
for the same reason — the bridge the row names IS an ExperienceSession.
**S71**, **S73**–**S77**, **S78**, **S80**–**S82**, **S84**, **S86**–**S91**,
**S93**–**S96**, **S98**, **S103**–**S105**, **S107**–**S109**, **S120**–**S127**
hold their verdicts; §7.1(f) re-derives S7, S12, S16, S69, S89, S90, S95,
S99–S102, S122, S123 and S126 against this work and moves none of them.

### 7.3 The mutations, in one place

| # | row(s) | file | what was changed | red | green |
| --- | --- | --- | --- | ---: | ---: |
| B7-M1 | S68, S66 | `lib/discoveryLiveRank.ts` | the safety demotion removed | 2 | 0 |
| B7-M2 | S68 | `lib/discoveryLiveRank.ts` | absence scored — every row graded whether or not it was observed | 6 | 0 |
| B7-M3 | S68 | `lib/discoveryLiveRank.ts` | "could not look" collapsed into "saw nothing" | 1 | 0 |
| B7-M4 | S68, S72 | `lib/discoveryLiveRank.ts` | a crowd valued under a mode that declares no preference | 1 | 0 |
| B7-M5 | S68 | `lib/discoveryLiveRank.ts` | an emerging trajectory counted at a reading's weight | 1 | 0 |
| B7-M6 | S68 | `lib/discoveryLiveRank.ts` | the incoming order discarded (base score zeroed) | 1 | 0 |
| B7-M7 | S68, S70 | `lib/discoveryLiveRank.ts` | a whyNow composed where nothing was live | 2 | 0 |
| B7-M8 | S68 | `lib/discoveryLiveRank.ts` | friction ignored | 2 | 0 |
| B7-M9 | S68 | `lib/discoveryLiveRank.ts` | peak interception never fails | 1 | 0 |
| B7-M10 | S68 | `lib/discoveryLiveRank.ts` | the re-rank window unbounded | 1 | 0 |
| B7-R1 | S68 | `routes/discovery.ts` | the rank computed and the un-ranked list served | 2 | 0 |
| B7-R2 | S68 | `lib/discoveryLiveRankRead.ts` | the flag read ignored | 3 | 0 |
| B7-R3 | S68 | `lib/discoveryLiveRankRead.ts` | the Live gates ignored | 1 | 0 |
| B7-R4 | S72 | `lib/discoveryLiveRankRead.ts` | an unknown intentMode honoured as one | 1 | 0 |
| B7-R5 | S70 | `lib/discoveryCandidate.ts` | the whyNow producer disconnected (back to always null) | 1 | 0 |
| B7-L1 | S85 | `lib/layoverLiveIntersection.ts` | the live queue not added to the activity time | 2 | 0 |
| B7-L2 | S85 | `services/airport/LayoverRecommendationService.ts` | the flag read ignored | 1 | 0 |
| B7-L3 | S85, S66 | `services/airport/LayoverRecommendationService.ts` | the drop not applied to the candidate set | 1 | 0 |
| B7-L4 | S85 | `services/airport/LayoverRecommendationService.ts` | a row with no canonical subject treated as readable | 1 | 0 |
| DB-7 | S68, S122 | throwaway PostgreSQL 16 | 2850 applied (row FALSE), re-applied (idempotent), rolled back (row gone), applied again; over a hand-set TRUE row BOTH the migration and its rollback refused; with `feature_flags` absent the precondition refused | — | — |
| DB-8 | S85, S122 | throwaway PostgreSQL 16 | 2851 applied (row FALSE), rolled back (row gone), applied again; over a hand-set TRUE row both files refused; precondition refused with `feature_flags` absent | — | — |

Every mutation was applied to the file named, run, watched red, and reverted
from a byte copy taken before it; the suites are green with none of them
applied. The two route suites were green on their first run, so B7-R1 to B7-R5
are the only evidence that those suites can fail at all — which is why they are
listed individually rather than summarised.

### 7.4 The ceiling

Nothing here is deployed, enabled or production-realised. 2850 and 2851 exist
on this worktree and on a throwaway PostgreSQL 16 that this lane booted for
them, on its own port and its own data directory, with `public.feature_flags`
and nothing else — which is what DB-7 and DB-8 prove and all they prove. That
database is not the local replica the earlier batches used and it carries no
other object, so "the file executes, is idempotent, rolls back, and refuses
both a TRUE row and a missing table" is the whole claim; it is **not** evidence
that either file replays in the canonical chain, and neither has run against
`portava-ci`. `discovery_live_rank_enabled` and
`layover_live_intersection_enabled` are seeded FALSE and are the owner's — the
first changes the ORDER a real user is served on a live surface, the second can
REMOVE a card a traveller would otherwise have been offered and can change a
safety rating, which is the heavier of the two. Behind both, the Live gates
still decide: in production every intel table holds zero rows and
`intel_live_promoted_scopes` is empty, so with both flags on, `GET /discovery`
there would grade every row `none`, move nothing, and return `whyNow: null`
everywhere — a ranking layer with nothing to rank on, and honest about it. No
client sends `intentMode`, so the eight modes are reachable by the API and by no
screen. The layover pass reads one claim per bridged candidate and most
`discovery_places` rows carry no `canonical_location_id`, so even with rows in
the tables most cards would be untouched.

Two rows are the part of this section that makes the census worse rather than
better, which is the point of re-reading a C. **S97** moved the wrong way
because a verdict had been taken from a grep rather than from the object, and
the object had changed. **S66** did not move at all although this section built
the thing it was missing — and that is the more useful of the two findings,
because it is the shape of a mistake this lane could have made four more times.
Under the convention §1–§5 used, code that is built, correct and behind a FALSE
flag is C with the ceiling stated, and S68, S70, S72 and S85 are graded that way
here. S66 is not a capability but a PROHIBITION, and this census's own rule for
prohibitions is stricter: the violation has to be refused, not merely
refusable. On a default deployment a dangerous place can still be promoted as
the best move now by Discovery, by Compass and on a layover card — three
refusals exist and none of them runs. A reader who applies the strict rule to
the capability rows as well should read S68, S70, S72 and S85 as W too; the
distinction is stated here rather than hidden so that disagreement is possible.
**Realised in production: 0.0 %**, unchanged.

Headline after §7 in this worktree (last statement wins): C=90 W=32 N=4 X=1

## 8. The integrator's recount, after §6 and §7 were merged

§6 and §7 were written at the same time in two worktrees, and neither could see
the other's row moves. Each closed with a tally of the table IT could see — §6
with C=95 W=28 N=3 X=1, §7 with C=90 W=32 N=4 X=1 — and each said, in its own
words, that these must not be added together: the integrator has to recount
from the rows once both sections are in one document. This section is that
recount, and it is the last statement in this census.

`pnpm -s check:census-integrity` over the merged document, which takes the last
verdict stated for each requirement id anywhere in the file:

| Bucket | Count |
|---|---|
| BUILT-AND-CORRECT | **98** |
| BUILT-BUT-WRONG | **26** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **1** |

**127 of 127 parsed; CONSTRUCTED 124 / 127 = 97.6 %, CORRECT 98 / 127 = 77.2 %.**
The `## Headline` table at the top of this document now states these four
numbers, and no other tally in this file describes the merged census.

**Nothing about the ceiling changed.** Every row §6 and §7 moved rides a flag
seeded FALSE — 2840, 2841, 2850, 2851 — on migrations no database has applied,
and the intel tables hold zero rows in production. **Realised in production:
0.0 %.** S97 moved OUT of C in §7 and stays out; S66 was built on three more
surfaces and deliberately stays W because a prohibition must refuse, not merely
be refusable.


---

## §8 — 2026-09-13: why the 26 BUILT-BUT-WRONG rows are wrong, counted

The distance between this census's CONSTRUCTED (97.6 %) and CORRECT (77.2 %) is
20.5 points, and that distance **is** the W column: 26 / 127. On a census that
is 97.6 % constructed, those 26 are not unbuilt work — they are built work that
is wrong, unreachable, or waiting on somebody. Nobody had sorted them, so this
pass did, and the sort is the finding.

| why a row is W | rows | who can move it |
| --- | --- | --- |
| **(b) logic right, nothing reaches it — and the "nothing" is the OPEN `SENSING_AUTH_POSTURE` decision** | **13** | the owner, by deciding the posture |
| **(d) needs something nobody has written** | **6** | a commissioned build, mostly outside this lane's trees |
| **(c) capped by an owner decision that is NOT the auth posture** | **5** | the owner, per decision |
| **(a) logic wrong in code** | **1** | a lane — with a §24 prerequisite, below |
| **(f) built, and deliberately held W** | **1** | nobody: this is the census working |

**Twenty-five of the twenty-six are not a lane's to move.** Nineteen wait on a
named owner decision, six need work that has not been commissioned, and one —
S66 — is held at W on purpose because a prohibition must refuse, not merely be
refusable. That is the shape of a census whose code is finished and whose
policy is not.

### (b) the 13 held by `SENSING_AUTH_POSTURE`

S18, S20, S24, S25, S30, S33, S35, S39, S42, S51, S52, S111, S112. Each is
built, each was executed with a red mutation in §7, and each admits nobody
because the posture reads `undecided`. **This pass did not touch them and did
not resolve the posture.** They are listed here only so the count is visible:
half this census's correctness gap is one undecided question.

### (c) the 5 held by other owner decisions

| row | the decision |
| --- | --- |
| S19, S26, S118 | `intel_observations.actor_id uuid NOT NULL REFERENCES profiles(id)` is the design. Removing it is the owner's. |
| S32 | there is no signal ingest, only human-claim capture. Building one is the posture question wearing another name. |
| S97 | the §22 zone anchor resolves to the NEAREST place to satisfy an FK. §7 ruled the alternatives — delete a Map feature, or drop `subject_id NOT NULL REFERENCES places(id)` — both owner decisions. **Re-read this pass and the ruling stands.** |

### (d) the 6 that need work nobody has commissioned

S3 and S106 need one `PresenceEstimate` store and fusion layer behind the
already-correct ladder in `presence/domain/types.ts`, and the crew half lives in
trees this lane may not enter. S21 needs an on-device reduction path: the store
is right and the boundary is server-side, and moving it is a client capture
change, not a server edit. S79 needs live claims carried into `/compass/ask`'s
context before a grounding checker can exist — §7 already establishes that
order. S83 and S92 both need `ExperienceSession` (S54), which does not exist.

### (a) the 1 — and a row correction, because its stated reason is now false

**S49's verdict is right and its evidence is wrong.** The row reads: *"Three of
four. `MapObject` carries `freshness`, `confidence`, `sourceClass` and
`provenance`; it carries **no coverage**, and no truth class per S48."* Executed
2026-09-13, both halves of that are false:

- **S48 moved W→C** in this census's own §6, so there IS a canonical truth
  vocabulary — seven classes with CORROBORATED representable
  (`` `artifacts/api-server/src/lib/truthClass.ts:1#/**` ``).
- **`MapObject` carries both fields.** `truthClass` and `coverage` are declared
  on the envelope
  (`` `artifacts/api-server/src/lib/mapObjects.ts:456#truthClass?:` ``),
  the vocabulary is pinned mutually-assignable with the Wall's so the two cannot
  drift
  (`` `artifacts/api-server/src/lib/mapObjects.ts:278#const _truthClassPin: MutuallyAssignable<TruthClass, WallTruthClass> = true;` ``),
  and `applyLiveClaims` sets them from the ExperienceState
  (`` `artifacts/api-server/src/lib/mapProjection.ts:807#experienceState.truth.truthClass,` ``).
- A **shared envelope carrying exactly the four** exists and is adopted by
  thirteen modules — crowd, vibe, forecast, opportunity, safety, compass
  decision, wall moments, discovery live-rank, layover intersection
  (`` `artifacts/api-server/src/lib/experienceTruth.ts:43#export interface TruthMetadata {` ``).

**The row stays W for a different reason, one nobody had written down.** The one
server-built state Discovery consumes, `DiscoveryCandidate`, carries truth class,
confidence and freshness and **no coverage**
(`` `artifacts/api-server/src/lib/discoveryCandidate.ts:151#export interface DiscoveryCandidate {` ``)
— even though the grade it is built from already carries a full `TruthMetadata`
including coverage
(`` `artifacts/api-server/src/lib/discoveryLiveRank.ts:212#TruthMetadata` ``).
So the gap is one field on one interface, and the value to put in it is already
in the same function.

**It was NOT built here, and the reason is a real one rather than a budget
one.** `MapObject`'s own comment says §24's coarsening must be able to REMOVE
`coverage`, *"because `coverage` restates the cohort `count` deletes"*, and the
Map strips it inside a protected zone. `DiscoveryCandidate` does not run
`protectedLocations`. Copying the bucket across without that pass would publish,
on Discovery, a cohort signal the Map deliberately withholds for the same place
— closing a census row by opening a §24 hole. **The decision this surfaces:
either route `DiscoveryCandidate` through the same coarsening, or rule that a
four-value coverage bucket over an already k-gated state is not protected-zone
sensitive. Either is an owner's call and either closes S49.**

### (f) the 1 held on purpose

S66. Built on three more surfaces in §7 and still W, because a dangerous place
can be refused by three surfaces and is refused by none. Recorded here so the
count of "W rows a lane should move" is not inflated by it.

### C rows executed this pass, and what happened

Seven BUILT-AND-CORRECT rows were re-executed looking for a backward move —
the S66 / S97 outcome is what a working census looks like, and a pass that
finds none should say so rather than imply it did not look.

| row | the claim | result |
| --- | --- | --- |
| S13 | ≥15 actors, ≥5 groups, ≤20 % single-group share, 10-minute delay | **Holds**, value for value, at the cited lines. |
| S16, S67 | `intelProjection.ts` is the SOLE writer of `intel_state_snapshots` | **Holds.** `IntelCaptureService` only reads it (invalidation targets); the only other writes are a retention sweep and two backfills, both in migrations. |
| S47 | product surfaces consume projections and do not reimplement engine logic | **Holds**, and it survived the hardest case: census-map M139 records the client's rollback projector as a second on-device reconstruction, but that module shapes only and refuses to invent freshness or a confidence band. |
| S57 | clients compute no crowd / vibe / safety / opportunity state | **Holds.** Every client reference to `activity` reads `obj.activity`; none derives one. |
| S90, S109 | Rent-a-Buddy reads no intel table | **Holds.** |
| S101 | create-content and observe are separate commands | **Holds.** No path from a post to a claim; `quickSignal` and `mapContributionToClaim` are the only two mappers. |

**No backward move was found.** One row's stated reason was falsified (S49,
above), which is the same defect in a weaker form: a verdict that is right for a
reason that stopped being true.

### What this pass did NOT do

- It did not resolve `SENSING_AUTH_POSTURE`, and did not move any of the 13
  rows that wait on it.
- It did not add `coverage` to `DiscoveryCandidate`, for the §24 reason above.
- It built nothing in this census. `head_commit` is unchanged and no sensing
  row moved in either direction; S49's **evidence** is restated below, its
  verdict is not.

### Row corrections

| id | was | now | why |
| --- | --- | --- | --- |
| S49 `MapObject` | W | **W** | Verdict unchanged, evidence replaced. The stated reason — "no coverage, and no truth class per S48" — is false on both halves since §6 moved S48 to C and `MapObject` gained `truthClass` / `coverage`. The true remaining gap is `DiscoveryCandidate` carrying three of the four. |

## §9 — 2026-09-13: what `SENSING_AUTH_POSTURE` actually blocks, enumerated rather than asserted

Measured at `d9ab209d7`. `head_commit` is unchanged; §1–§8 stand as written.
**No verdict moved in either direction, and nothing was built.** §8 said half
this census's correctness gap is one undecided question and left the sentence
there. This section opens it, because "the owner must decide" is the kind of
claim a lane can be told and cannot check — and it is checkable.

### §9.1 The blockage, stated as a fact about the tree

`SENSING_AUTH_POSTURE` is a source constant, not a flag and not a database row —
`` `artifacts/api-server/src/lib/sensingAuthPosture.ts:82#export const SENSING_AUTH_POSTURE: SensingAuthPosture = "anonymous_capable";` ``
— and the module says in its own header that there is *"deliberately no
environment variable or flag that can flip it at runtime."* So no deploy and no
flag flip can move any row that waits on it: only a reviewed diff can, which is
what makes these thirteen different in kind from census-map's 41.

**What it blocks is not a refusal. It is the absence of a caller.**
`sensingEligibility` FAILS CLOSED while the posture reads `undecided`, so a
route that called it would refuse everyone — but no route calls it. Enumerated
exhaustively across both trees (every reference to `sensingEligibility`,
`postureAdmitsAnonymous` and `SENSING_ISSUANCE_CLASSES`, opened one at a time,
with no `head -N` applied to any search asserted here as an absence):

- `` `artifacts/api-server/src/lib/sensingAuthPosture.ts:118#export function sensingEligibility(` `` has **two** referrers. One is
  `src/test/sensingAuthPosture.test.ts`. The other is
  `src/lib/sensingContributionSession.ts`, which imports the issuance-class
  vocabulary and not the function.
- **No route imports any sensing contribution module.** The whole stack —
  `sensingAnonStore`, `sensingAnonService`, `sensingContributionSession`,
  `sensingContributionPolicy`, `sensingPresenceState`, `sensingCoverageAggregate`,
  `sensingDifferencingGate`, `sensingRevocationLineage` — is referenced only by
  its own tests, by its own siblings, by `lib/envValidation.ts` and by
  `scripts/checkCensusFreshness.ts`.
- **`sensing_anon_contributions` has no writer in production code.** The only
  non-test, non-migration module that names the table besides the store itself
  is the retention sweep
  (`` `artifacts/api-server/src/lib/sensingRetentionScheduler.ts:185#gate: "sensing_anon_contributions must exist in this database",` ``),
  which deletes. `src/index.ts` starts that scheduler and imports nothing else
  from the stack.

> **So the posture blocks the EXISTENCE of an ingest route, not its behaviour.**
> The thirteen rows are not "built and refusing"; they are "built and
> unaddressed". Registering a route that called `sensingEligibility` today would
> add a handler that returns `posture_undecided` to every caller forever, which
> moves no row in this census and is the vacuous shape §7 already refuses.

### §9.2 The thirteen re-read, and the count checked

S18, S20, S24, S25, S30, S33, S35, S39, S42, S51, S52, S111, S112 — thirteen ids,
each opened at its last statement. Every one closes on a clause of the same
shape: *"no writer is registered"*, *"admitting nobody by owner decision"*,
*"nothing publishes an aggregate for it to guard"*, *"nothing issues a session"*,
*"the ingest they protect does not exist"*, *"no surface consumes it"*, *"not one
signal is produced anywhere"*, *"nothing can populate it"*, *"the resolver has no
caller"*, *"nothing bridges to them"*. **Thirteen of twenty-six is 50.0 %** — §8's
*"about half"* is exact, not rounded, and this section could not find a
fourteenth or a twelfth.

### §9.3 S49 re-executed — the §24 objection holds at both of its lines

§8 declined to add `coverage` to `DiscoveryCandidate` because the Map strips it
inside a protected zone and Discovery does not run that pass. Both halves were
re-executed here rather than taken:

- The Map does strip it, for the stated reason —
  `` `artifacts/api-server/src/lib/protectedLocations.ts:748#delete out.coverage;` ``,
  under a comment reading *"`coverage` restates the cohort that `count` was
  deleted for."*
- Discovery does not run it. `` `artifacts/api-server/src/lib/discoveryCandidate.ts:151#export interface DiscoveryCandidate {` ``,
  `lib/discoveryLiveRank.ts` and the `routes/discovery*.ts` handlers contain
  **zero** references to `protectedLocations`, `protected_zones` or
  `protectedZone`.

So copying the bucket across would publish on Discovery a cohort signal the Map
withholds for the same place. **S49 stays W, the decision stays the owner's, and
this section adds only that §8's reasoning survived being checked.**

### §9.4 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S49 | W | **W** | Verdict unchanged, and §8's *reason* re-executed rather than restated: the Map's `coverage` strip and Discovery's absence of any protected-zone pass were both confirmed at the lines above. No new evidence, no move. §9.3. |

Nothing else moved. **No row was built.** This census's headline is unchanged
and is restated from `pnpm -s check:census-integrity` rather than by hand:
**127 rows — 98 C, 26 W, 2 N, 1 X.** CONSTRUCTED 97.6 %, CORRECT 77.2 %, the
distance still 20.5 points and still the W column.

### §9.5 What this section could not settle

**It cannot prove the thirteen are ALL of it.** §9.2 verified that each of the
thirteen closes on an "unreached" clause; it did not verify that no row OUTSIDE
the thirteen also waits on the posture, because that would mean re-executing the
other ninety-eight C rows and this section executed none of them. §8's own
sample found one C row whose stated reason had quietly stopped being true
(S49's), and nothing here re-ran that search.

**And the enumeration in §9.1 is the same class of claim it criticises.** It is
an asserted absence. It was settled by opening every reference rather than by a
grep that stops, which is the strongest method available in this tree — and
there is still nothing in this repository that can check whether a stated
absence was actually searched for.

## §10 — 2026-09-14: the twenty-nine non-C rows re-derived, and what would turn each of them red

Measured by the Sensing lane at worktree `wt-483`, HEAD `292a117ec`, against
`docs/specs/Portava_Sensing_World_Experience_Intelligence_Upgrade_Architecture_v1.docx`
(sha256 `08f5465c…`, the copy the owner re-supplied) rather than against the
`.txt` alone. `head_commit` is unchanged.

§8 sorted the 26 W rows by *who can move them* and §9 opened the largest
bucket. Neither said, per row, **what evidence would settle it** — so a reader
holding this census still could not tell a row that is waiting from a row that
is merely unexamined. §10 is that column, for all twenty-nine non-C rows
(26 W, 2 N, 1 X), written only after opening the cited code at this tree.

**One row moved a part of itself and none moved a verdict.** What this section
adds is one build (§10.1), two document defects (§10.2), one asserted absence
made executable (§10.3), and the red-condition column (§10.5).

### §10.1 What was built — the §5.1 truth block on the spec-literal read model (part of S49)

§8 read S49 as one field on one interface: `DiscoveryCandidate` carrying three
of the four. It reached that by examining `MapObject` and `DiscoveryCandidate`.
It did not examine the **§19 read models**, and one of them is the
spec-literal surface for the very question S49 is about.

`GET /v1/experiences/:id/live-state` is described in its own header as *"the
spec-literal §19 name for 'what is true at this experience right now?'"*. It
served `band`, `sourceCountBucket`, `observedAt` and `validUntil` — the intel
vocabulary — and **no truth class at all, and no §5.1 coverage**. The claim
objects it serves are `LiveClaimEnvelope`s, which carry neither
(`` `artifacts/api-server/src/lib/liveClaimRead.ts:113#export interface LiveClaimEnvelope {` ``);
every consumer that needs the §5.1 block derives it through one shared module,
`` `artifacts/api-server/src/lib/liveEnvelopeTruth.ts:16#export function truthOfEnvelope` ``,
which seven other production modules already use — `compassDecision`,
`crowdState`, `safetyCandidate`, `liveReference`, `wallMoments`,
`contextKernelRead` and `routes/telegraphLiveReferences`. The §19 read model
was the notable non-adopter.

It now carries the block, per claim and composed for the answer as a whole:

  - `` `artifacts/api-server/src/routes/intelReadModels.ts:186#  const claims = resolved.claims.map((c) => ({ ...c, truth: truthOfEnvelope(c, nowMs) }));` ``
  - `` `artifacts/api-server/src/routes/intelReadModels.ts:205#    truth: truthOfEnvelopes(resolved.claims, nowMs),` ``

Three things about this, stated so it is not read as more than it is.

**It adds no second vocabulary and no second derivation.** The values are
`truthOfEnvelope`'s, and the test asserts *equality* with that function
evaluated at the response's own `generated_at`, not merely that four fields are
present. A hand-rolled block that happened to look plausible fails. The
vocabulary is the spec's seven, asserted verbatim against
`` `artifacts/api-server/src/lib/truthClass.ts:47#export const TRUTH_CLASSES = [` ``
and not against any list this endpoint declares about itself.

**It publishes nothing new, and that answers the §24 objection for THIS
surface only.** §8 declined to copy `coverage` onto `DiscoveryCandidate`
because the Map strips it inside a protected zone
(`` `artifacts/api-server/src/lib/protectedLocations.ts:748#delete out.coverage;` ``)
and Discovery runs no such pass. Here `coverage` is
`coverageFromBucket(sourceCountBucket)`, and `sourceCountBucket` is **already in
every served claim** — the bucket is restated in the truth vocabulary, not
disclosed for the first time. The test asserts the two are equal, so a future
change that made `coverage` finer than the bucket would go red. The §24
question for Discovery is untouched and still the owner's.

**The other §19 read model was examined and deliberately left alone.**
`GET /v1/experiences/:id/typical-patterns`, in the same file, serves
`confidence`, `band`, `cohort_bucket` and `source_label` and carries no truth
class and no freshness either. It was NOT given the block, for a reason worth
recording rather than a budget one: `truthOfEnvelope` derives freshness from the
observation instant, and `deriveWallTruthClass` ranks `stale` ABOVE `predicted`
in its fail-weak order, so a pattern computed a week ago would come out
`stale` — losing the one thing its truth class most needs to say, that it is a
§12 pattern and not a current fact (§2 *"prediction ≠ current truth"*). Fixing
that means changing the precedence in `lib/wallProjection.ts`, which is another
lane's file and another lane's contract. **What would settle it**: a ruling on
whether a stale prediction's class should read `stale` or `predicted`, from
whoever owns `deriveWallTruthClass`. Until then this read model carries none of
the four and S49 has a third open part, now written down.

**S49 stays W.** One of the three gaps this row now names is closed; the one §8
named is not, and a third is recorded above. Per §5 of the lane rules, a row
with a part closed stays where it is and says which part.

Mutations run, each watched red and restored:

| # | mutation | result |
|---|---|---|
| M15 | replace the per-claim block with `{...truthOfEnvelope(c), truthClass: "observed"}` — a hand-rolled class over the shared block | **red** (2 of 6): the equality assertion and the corroborated case |
| M16 | delete the composed top-level `truth` | **red** (2 of 6): the composite case and "no coverage is not quiet" |
| M17 | compose with `truthOfEnvelope(claims[0])` — the FIRST member instead of the weakest over all | **red** (2 of 6): the same two |

`src/test/intelLiveStateEndpoint.test.ts` is 26/26 green after restore; the six
new cases were watched fail 4/6 before the implementation existed (the two that
passed beforehand are the vocabulary assertion, which is about `truthClass.ts`,
and the privacy-floor guard, which passes vacuously over an absent block — said
here because a test that passes before the fix is not evidence for it).

*M15–M17 were run in the session a container restart then killed, and their
output did not survive it. **§10.8 re-executes them** — M16 as M19, M17 as M22,
and M15 as M21, which is a strictly harder version of it — and adds three more.
Read M15–M17 as superseded by §10.8's table rather than as independently
standing evidence.*

### §10.2 Two document defects, and the row correction one of them forces

**(a) S26's last statement is a PR-comparison row, and the parser reads it.**
`check:census-integrity` reports `[3 row(s) in a PR-comparison table — skipped,
they describe UNMERGED work]` for this census. The table at *"PR #475 delta"*
has **four** rows — S18, S19, S26, S112 — and S26's is the one that is not
skipped. The skip fires only on a row carrying TWO bare verdict tokens, and
S26's second cell reads `**BC** for the anon store`, which is not bare; the
row therefore falls through to the ordinary path and its first cell, `BW`, is
read as a statement about HEAD. (S18, S19 and S112 are also restated later —
in §1.3 and in the §3 body — so nothing rests on their skip.) The newest
statement any reader or tool finds for S26 is
*"`BW` | `**BC**` for the anon store | 72 h structural cap"* — a sentence about
work that was **not in the tree when it was written**. Its verdict survives
(the tool still counts S26 as W, from the `BW` cell), but its *evidence* is a
hypothetical. §10.5 gives S26 a statement about HEAD.

For the record, the hypothetical has since half come true and half not:
`2315_sensing_anon_contributions.sql` **is** in this tree, and the 72-hour cap
is structural —
`` `artifacts/api-server/src/migrations/2315_sensing_anon_contributions.sql:172#    CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),` ``
— but it is applied to no database, has no writer, and `intel_observations`
still keeps 180 days of actor-linked raw contributions behind a flag that is
FALSE.

**(b) S19 cites two lines that have moved.** The row reads *"same on
`intel_evidence:236` and `intel_confirmations:265`"*. At this tree
`2130_intel_storage.sql:236` is an index on `intel_claims` and `:265` is
`intel_confirmations.claim_id`. The FKs the row is about are one and eight
lines further down. Repointed, anchored, in §10.5. This is the
bare-citation decay the doc-citation checker's own header describes: both
numbers pass a range check over a 480-line file and point a reader at the wrong
statement.

### §10.3 §9.1's enumeration, made executable — because §9.5 said nothing could check it

§9.1 settled what `SENSING_AUTH_POSTURE` blocks by opening every reference to
the sensing contribution stack by hand, and §9.5 then recorded the weakness in
its own method: *"there is still nothing in this repository that can check
whether a stated absence was actually searched for."* Thirteen W rows — half
this census's correctness gap — rest on that hand-run enumeration.

It is now a test. `src/test/sensingCensusRederivation.test.ts` walks every
non-test, non-migration module under `src/` for a real **import** of any of the
ten sensing contribution modules and asserts the importer set is exactly the
eight siblings §9.1 named, with a reason per entry; that no file under
`routes/` or `services/` is among them; that `sensingSubjectReconciliation`
(S111's resolver) has **zero** importers; and that the posture still reads
`undecided` and refuses all three eligibility contexts.

This is deliberately not the tripwire already in `sensingAnonStore.test.ts`:
that one forbids a *mention* of two modules and the table and is why a route
cannot appear. This one is about real imports of the whole ten-module stack,
which is the fact the thirteen rows actually turn on — *built, and unaddressed*
rather than *built and refusing*.

| # | mutation | result |
|---|---|---|
| M18 | add `import { resolveSensingSubject } from "../lib/sensingSubjectReconciliation.js";` to `routes/intel.ts` | **red** (3 of 4): the allowlist, the no-route rule, and S111's zero-caller assertion |

*M18's output did not survive the container restart either. **§10.8 re-executes
it** as M26 — same shape, through `routes/intelReadModels.ts` — and adds M25,
M27 and M28 so that all four of this section's cases are mutation-covered.*

**Honest limit, reported rather than implied — and CLOSED in §10.8.** As first
written, the fourth case — that `SENSING_AUTH_POSTURE` still reads `undecided` —
was **not** mutation-proven here: the constant lives in
`src/lib/sensingAuthPosture.ts`, which this lane does not own. §10.8's M27 and
M28 now run it, each as a single mutate/run/restore command with the file
checksummed back to its pristine value, so both halves of the assertion — the
constant and the refusal — are covered and the four cases are of equal strength.
The limit is recorded rather than deleted because a reader of §10.3 alone should
see what it did not have when it was written.

### §10.4 What this pass looked for and did not find

**No backward move.** Seven claims underneath the twenty-nine were re-executed
at this tree and each held: `2130:142`'s FK (S19/S118/S111), the absence of any
sensor or acoustic capture in `travel-buddy-standalone/` (S28/S29), the
server-side `location_snapshots` reads in `PresenceVerifier` (S21), the
nearest-place zone anchor and its caller (S97), the four coexisting presence
models (S3), and `routes/intel.ts`'s capture being identity-bound human-claim
capture rather than signal ingest (S32).

**Three evidence corrections, no verdict change.** S19's two citations (§10.2b);
S106/S3's *"only `locateFriends` consumes it"*, which is now false — the
anonymous contribution policy takes its precision ceiling from the same ladder
(`` `artifacts/api-server/src/lib/sensingContributionPolicy.ts:49#import { FEATURE_PRECISION_CEILING, type LocationPrecision } from "../presence/domain/types.js";` ``)
— and S51's *"the inference over exactly those signals"*, which overstates by
one: §5.2's candidate list names **density**, and
`` `artifacts/api-server/src/lib/vibeInference.ts:77#export interface VibeFeatureInput {` ``
carries `coverage` (how much evidence stands behind the features) and no
density (how crowded the place is). Those are different quantities and the
module's own comment says so. Neither changes a verdict; both change what a
reader would go and check.

**One reading of the spec that this section declines to act on, and says so.**
§3's sentence is disjunctive — *"Raw precise location should be reduced
on-device **or inside a narrow trusted boundary** as early as practical"* (spec
`.txt:42`) — and `services/intel/PresenceVerifier.ts` **is** a narrow boundary:
coordinates enter, buckets leave, nothing persists a coordinate, and that is
pinned by a test that walks the audit row and the stored verdict
(`src/test/intelPresenceVerification.test.ts`, *"coordinates NEVER reach the
audit row or the stored verifier verdict"*). A lane looking for a cheap C could
read S21 as already satisfied. It is not, for a reason the row states less
sharply than it could: the boundary is entered **by profile id**, against
`location_snapshots`
(`` `artifacts/api-server/src/services/intel/PresenceVerifier.ts:252#    .from("location_snapshots")` ``,
`` `artifacts/api-server/src/services/intel/PresenceVerifier.ts:279#    .from("location_snapshots")` ``),
which is the *personal* branch of §3's own diagram. Reducing one identified
person's precise history inside the World Intelligence path is the branch
crossing the diagram exists to prevent, whatever the boundary's width. S21
stays W.

### §10.5 Row moves — none, and the red-condition for each of the twenty-nine

No verdict moved. Every row below is restated at the verdict it already
carried, so `check:census-integrity` still reads **98 C / 26 W / 2 N / 1 X**.
What each row gains is the last column: the evidence that would settle it and
who can supply it. "A lane" means work inside these trees; "the owner" means a
decision no diff can substitute for.

| id | was | now | why — and what settles it |
| --- | --- | --- | --- |
| S3 | W | **W** | **Evidence line corrected 2026-09-25 — see §15. The verdict does not move, and §14.2 is this document's current reading of S3.** As written, this cell quoted `crowdFlowProducer`'s own blocker evidence saying `presence/domain` had *"no store, no fusion layer"*. **That sentence no longer exists in any tree**: a lane on `sensing100-integration` built the store and REWROTE that evidence slot, which now reads `` `artifacts/api-server/src/lib/crowdFlowProducer.ts:384#      "src/presence/fusion/store.ts — a PresenceFusionStore now exists and is the ONLY minter of a PresenceEstimate` ``. Read that line before assuming it closes the row — it argues the blocker is **confirmed**, not closed, because a `PresenceEstimate` carries no from-zone and the store deliberately does not hold one. **RED WHEN** one `PresenceEstimate` store and fusion layer exists behind the ladder and all four of `circle_presence`, `trip_crew_location_sessions`, `locateFriendsSession` and the map's `social_zone`/`buddy_zone`/`crew_member` kinds read through it — proven by a test that a second presence write path is unrepresentable, not by the store's existence. **WHO**: a commissioned build across `src/presence/**`, `lib/crowdFlowProducer.ts`, `services/tripCrew/` and `lib/mapAggregation.ts`; the crew half is in trees this lane may not enter. |
| S17 | X | **X** | Half is code-answerable and already built (helmet/HSTS in `app.ts`; the store's at-rest control is application-level — peppered HMAC tokens, the device secret never stored). The other half is not in any tree. **RED WHEN** the operator supplies two artifacts: the served response headers of the deployed origin showing TLS termination and an HSTS `max-age`, and Supabase's at-rest encryption attestation for the production project. Neither is a diff. **WHO**: the operator. An honest X until then; no code change can move it. |
| S18 | W | **W** | Two-layer rotation built, executed, mutation-proven (M1/M1b); `sensing_anon_contributions` has no writer. **RED WHEN** `SENSING_AUTH_POSTURE` leaves `undecided` (`` `artifacts/api-server/src/lib/sensingAuthPosture.ts:82#export const SENSING_AUTH_POSTURE: SensingAuthPosture = "anonymous_capable";` ``) **and** a writer is registered. Note the second gate is not only the posture: `src/test/sensingAnonStore.test.ts` asserts *"no route touches the store — a transport is an owner decision, not an implementation detail"*, so a lane that wired one today would turn that test red by design. **WHO**: the owner, then a lane. |
| S19 | W | **W** | `` `artifacts/api-server/src/migrations/2130_intel_storage.sql:142#  actor_id           uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,` `` stands, and so do its two siblings — **repointed**: `` `artifacts/api-server/src/migrations/2130_intel_storage.sql:244#  actor_id       uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,` `` on `intel_evidence` and `` `artifacts/api-server/src/migrations/2130_intel_storage.sql:266#  actor_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,` `` on `intel_confirmations` (the row said 236 and 265; both were in range and wrong). **RED WHEN** a reviewed migration drops or nulls the FK on the table that has a writer. **WHO**: the owner rules, the integration owner numbers the migration. **NOT** by reclassifying `intel_observations` as a non-anonymous store — that shrinks the population and §5 forbids it. |
| S20 | W | **W** | Eligibility, credential and session are three modules and a table with no identity column; eligibility refuses everyone. **RED WHEN** the posture is decided **and** an ingest exists that receives only the opaque credential — the separation is only observable when something crosses it. **WHO**: the owner, then a lane. |
| S21 | W | **W** | The store is right; the boundary is narrow and coordinate-free and still entered **by profile id** from the personal-location branch (§10.4). **RED WHEN** `travel-buddy-standalone/` reduces on device — bucketed features, no coordinate leaving the handset — **and** a server path accepts them without reading `location_snapshots` by `actor_id`. Half of that is a client capture change this lane cannot make; half is `services/intel/PresenceVerifier.ts`, which it can. **WHO**: a client build, then this lane. |
| S24 | W | **W** | The gate holds over two real reads (M4 red) and rare-path suppression stands; nothing publishes an aggregate for it to guard. **RED WHEN** a real publisher hands `` `artifacts/api-server/src/lib/sensingDifferencingGate.ts:46#export function evaluateDifferencing(` `` a previous and a current aggregate. Its own header says *"the caller keeps the last published aggregate and hands it back in"*, so that caller needs DURABLE state for the previous publication. **This lane examined its one aggregate-publishing surface, `GET /v1/neighborhoods/:id/pulse`, and declined, having first checked the obvious shortcut and found it closed**: the intuition is that the previous publication is recoverable from snapshot history, and it is not — `` `artifacts/api-server/src/migrations/2130_intel_storage.sql:310#CREATE UNIQUE INDEX IF NOT EXISTS intel_state_snapshots_subject_claim` `` makes `intel_state_snapshots` one row per (subject, zone, claim), upserted in place, so the value the gate needs to compare against has already been overwritten by the time anything could read it. That leaves process memory, and a differencing control that does not hold across replicas is a control in name. The gate needs a new durable last-published store, which is a migration. **WHO**: the integration owner (a table), then decision #9 (the owner), then a lane. |
| S25 | W | **W** | The seven verbs are distinct on the anonymous path (`` `artifacts/api-server/src/lib/sensingContributionPolicy.ts:66#export const CONTRIBUTION_PURPOSE_SCOPES = [` ``, with infer/personalize/surface/share NOT granted) and the human-claim path is still one boolean (`` `artifacts/api-server/src/lib/intelConsent.ts:65#    return data.enabled === true &&` ``). **RED WHEN** `intel_contribution_consent` carries a scope set and a capture refuses a verb it was not granted. That is a migration plus `lib/intelConsent.ts` — neither this lane's file. **WHO**: the integration owner and whoever owns `intelConsent`. |
| S26 | W | **W** | **Evidence replaced: the statement this row carried was a PR-comparison row about unmerged work (§10.2a), not a statement about HEAD.** At HEAD: 2315 IS in the tree and its 72-hour bound is structural (`` `artifacts/api-server/src/migrations/2315_sensing_anon_contributions.sql:172#    CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),` ``), and it is applied to no database and has no writer; `intel_observations` still keeps 180 days of actor-linked raw contributions behind `intel_contribution_retention_enabled`, which is FALSE in production. **RED WHEN** either half becomes true of a database: 2173 applied with the flag on and 180 days ruled or shortened to "short", or 2315 applied and written to. **WHO**: the owner (what "short" means for identifiable rows), then ops. |
| S28 | N | **N** | Re-executed: no `expo-sensors`, `DeviceMotion`, `Accelerometer`, `Gyroscope` or `Pedometer` anywhere in `travel-buddy-standalone/` — source or `package.json`. **RED WHEN** a client capture module produces the nine named features. **WHO**: a client build nobody has commissioned; no lane in this wave owns that tree. Everything downstream (S42, S51, S52) is waiting on exactly this. |
| S29 | N | **N** | Re-executed and narrowed: `expo-av` IS present, for video **playback** only; there is no `Audio.Recording`, no microphone permission in `app.json`, and no acoustic feature anywhere. The census's *"no acoustic capture"* is right; *"no permission scaffold"* is right for capture and would be easy to misread as "no audio dependency". **RED WHEN** a separate, explicit microphone permission exists and gates a coarse energy/rhythm extractor — separate being the requirement, so reusing a video permission would not close it. **WHO**: a client build. |
| S30 | W | **W** | All eight §4.2 properties are bound on `` `artifacts/api-server/src/lib/sensingContributionSession.ts:69#export interface SensingContributionSessionRow {` `` and the budget is consumed in SQL (M11 red); nothing issues a session and 2480 is applied to no database. **RED WHEN** 2480 is applied and an issuer runs. **WHO**: the owner (posture), the integration owner (migration), then a lane. |
| S32 | W | **W** | Re-executed: `routes/intel.ts` capture is `requireUser`-bound human-claim capture (`` `artifacts/api-server/src/routes/intel.ts:193#router.post("/v1/intel/observations", asyncHandler(async (req, res) => {` ``) whose actor id IS the storage key. There is no signal ingest. **RED WHEN** a route accepts privacy-reduced device features under an opaque credential. **Blocked twice, and the second gate is the one a lane would trip over**: the posture refuses every caller, and `sensingAnonStore.test.ts` forbids any route from touching the store. Building the route today would add a handler that answers `posture_undecided` forever and turn a green tripwire red — which moves no row. **WHO**: the owner. |
| S33 | W | **W** | Replay index and session budget are both keyed on the credential (M2, M11 red); the ingest they protect does not exist. **RED WHEN** S32 does. **WHO**: as S32. |
| S35 | W | **W** | All four rejections exist and three are executed against the database (M3, M10, M11 red); there is no ingest to reject anything. **RED WHEN** S32 does. **WHO**: as S32. |
| S39 | W | **W** | `` `artifacts/api-server/src/lib/sensingPresenceState.ts:69#  presence: "observed"` `` — two values, no `absent`, no zero, no person named (M8 red, executed on k and k − 1 real contributors); no surface consumes it. **RED WHEN** decision #9 is taken and a surface reads `buildSensingPresenceState`. Note this lane's read-model routes cannot be that surface while the anon-store tripwire stands. **WHO**: the owner (decision #9), then a lane. |
| S42 | W | **W** | The engine and its guards are pinned (M5 red); not one input has a producer. **RED WHEN** S28 exists. **WHO**: a client build. |
| S49 | W | **W** | **Part closed this pass (§10.1): the §19 read model now carries all four §5.1 fields, per claim and composed, through the one shared derivation.** The gap §8 named is untouched — `` `artifacts/api-server/src/lib/discoveryCandidate.ts:151#export interface DiscoveryCandidate {` `` still carries truth class, confidence and freshness and no coverage, and `lib/discoveryLiveRank.ts` computes the value in the same function. **RED WHEN** the owner rules the §24 question — either route `DiscoveryCandidate` through `protectedLocations`, or rule that a four-value bucket over an already k-gated state is not protected-zone sensitive — and Discovery adds the field. §10.1's argument that the bucket was already served does **not** transfer: `DiscoveryCandidate` carries no cohort signal today, so adding one there is a first disclosure. **WHO**: the owner, then the Discovery lane. |
| S51 | W | **W** | The inference exists and is guarded; not one signal is produced anywhere. **Narrowed**: §5.2's candidate list names `density` and the input carries `coverage` instead (§10.4), so this row needs one more signal than the census said. **RED WHEN** S28 exists AND a density input joins `VibeFeatureInput`. **WHO**: a client build, then whoever owns `lib/vibeInference.ts`. |
| S52 | W | **W** | Checked field-for-field against the SPEC's §5.2 list rather than the module's own: energy, sociality, dance_likelihood, volatility, momentum, scene/context tags, confidence, coverage, freshness, provenance — all ten present on `` `artifacts/api-server/src/lib/vibeInference.ts:128#export interface SensingVibeState {` ``. **Evidence corrected 2026-09-14 (§10.9)**: the earlier sentence *"truth class always `inferred`"* restated the module's own header, which is false about its own code — the no-coverage branch returns `unknown`, deliberately (*"Nothing is inferred from nothing"*), and `unknown` is one of §5.1's seven. So the state carries `inferred` where there is coverage and `unknown` where there is none, and the band is structurally below the live floor in both. That is the spec behaving correctly, not a defect, and it moves no verdict. **RED WHEN** something can populate it, i.e. S28. **WHO**: a client build. |
| S66 | W | **W** | Re-executed at both surfaces: Discovery demotes a Live-qualified `unsafe_density` behind every other row before any score is compared (`` `artifacts/api-server/src/lib/discoveryLiveRank.ts:464#    if (a.grade.safety.demoted !== b.grade.safety.demoted) return a.grade.safety.demoted ? 1 : -1;` ``) and the layover surface removes the card (`` `artifacts/api-server/src/lib/layoverLiveIntersection.ts:199#  if (state.unsafe) { drop = true; dropReason = "unsafe_density"; }` ``). **RED WHEN** a dangerous place is actually refused rather than refusable — the flags these paths ride are ON in a database and real `unsafe_density` state reaches them. **WHO**: nobody, deliberately: this is the census working, and it is recorded so the count of "W rows a lane should move" is not inflated by it. |
| S79 | W | **W** | Re-executed as an absence, by opening the three modules rather than by a grep that stops: `routes/compass.ts`, `compass/CompassStructuredContext.ts` and `routes/telegraph.ts` contain **zero** references to `liveClaimRead`, `readLiveClaimEnvelopes`, `resolvePlaceIntelState` or `truthOfEnvelope`. The decision surface is grounded by construction; the conversational path has no structured truth in its context to be grounded against. **RED WHEN** live claims are carried into `/compass/ask`'s context and a grounding checker constrains the generated language to the band of its inputs — in that order, because a checker over an empty context is vacuous. **WHO**: the Compass lane. |
| S83 | W | **W** | `compass/CompassTripContext.ts` still exports exactly one function, `buildTripContextLines`, and it is trip grounding — no world state, no opportunities, no disruptions, no sessions. **RED WHEN** S54 (`ExperienceSession`) exists and a `TripWorldContext` projection carries the five named parts. **WHO**: the Compass lane, after a commissioned `ExperienceSession`. |
| S92 | W | **W** | Eligibility and decay exist; the bridge is a graph-edge projection and `grep` over `lib/memoryProjectionScheduler.ts` and `services/memoryProjections/` finds no `ExperienceSession` of any spelling. **RED WHEN** S54 exists and memory eligibility is computed from a session's outcome rather than from a graph edge. **WHO**: the Highlights & Memories lane, after a commissioned `ExperienceSession`. |
| S97 | W | **W** | Re-executed and the §7 ruling stood when this table was written: `resolveZoneAnchorSubject` resolved a §22 zone contribution to the *nearest* active place and the caller stored the observation against it, with the FK given as the motive in its own header. **THE RED WHEN BELOW HAS SINCE FIRED, and that is a statement about the TREE, not yet about a database.** On 2026-09-25 the resolver was deleted outright — the file records its own removal at `` `artifacts/api-server/src/routes/mapObservations.ts:42#WHAT` `` — and the subject is now stored from lib/sensingSubjectReconciliation (`` `artifacts/api-server/src/routes/mapObservations.ts:802#subjectKind` ``), which answers `unknown` unless an ownership signal says otherwise. The second alternative this row named is what made that possible: `3002_intel_contribution_identity.sql` drops `subject_id NOT NULL`. **3002 IS IN THE TREE AND APPLIED TO NO DATABASE**, and production still has `subject_id NOT NULL REFERENCES places(id)` (measured 2026-09-25), so shipping this code ahead of that migration would make a zone contribution fail its NOT NULL rather than store `unknown`. The verdict is therefore NOT moved here; §14 re-derives it against what is applied. **RED WHEN** the proximity resolution is removed, which needs either the Map's zone-contribution feature deleted or `subject_id NOT NULL REFERENCES places(id)` dropped. **WHO**: the owner. Both alternatives are rulings, not diffs. |
| S106 | W | **W** | The ladder is still right and still has no store and no fusion layer. **Corrected**: *"only `locateFriends` consumes it"* is no longer true — the anonymous contribution policy takes its precision ceiling from the same ladder (§10.4), which is a second consumer and is the shape the row asks for. It changes no verdict: two type consumers are not a fusion layer. **RED WHEN** S3 does. **WHO**: as S3. |
| S111 | W | **W** | All four §18.3 outcomes are representable and proximity never resolves ownership (M6 red) — `` `artifacts/api-server/src/lib/sensingSubjectReconciliation.ts:69#export type SensingSubjectRef =` ``. The resolver has no caller, and that is **now machine-checked** (§10.3, M18 red). **RED WHEN** `intel_observations.subject_id NOT NULL REFERENCES places(id)` is dropped so that `unknown` and `temporary_world_object` can be STORED. Giving the resolver a caller does not close it — the two outcomes that matter have nowhere to go. **WHO**: the owner, the same ruling as S19 and S97. |
| S112 | W | **W** | Five stages are defined and executable (`` `artifacts/api-server/src/lib/sensingRevocationLineage.ts:54#export const SENSING_LINEAGE_STAGES = ["raw", "aggregate", "inference", "session", "memory"] as const;` ``) and proven against the SQL on a real cohort (M14 red). The session and memory stages are prevented only because nothing bridges to them. **RED WHEN** a session exists (S30) and a memory bridge exists (S54/S92) for a revocation to reach. **WHO**: the owner for the first, a commissioned build for the second. |
| S118 | W | **W** | The published side is right — k-gated, no contributor id. The stored side fails outright and for the same one line as S19. **RED WHEN** S19 does, and only then: k-gating the publication cannot repair a store that resolves a contribution to an account by design. **WHO**: the owner. |

### §10.6 What this section could not settle, and two things the integrator must do

**It could not close a single row, and the reason is structural rather than
budgetary.** Of the twenty-nine, this lane's ownership — `services/intel/**`,
six `routes/intel*.ts` files, the sensing and intel tests, and this document —
contains the gap for exactly two: S21 (half of it) and S49 (one of its two).
The rest live in `src/lib/sensing*.ts`, `src/lib/vibeInference.ts`,
`src/presence/**`, `src/migrations/`, `lib/discoveryCandidate.ts`,
`compass/`, the memory services and `travel-buddy-standalone/`. Nineteen wait on
a named owner decision, six on work nobody has commissioned, one is held W on
purpose. That is §8's sort, re-derived independently and reaching the same
shape — which is worth more than agreeing with it would have been.

**Bookkeeping, so a reader is not surprised by it.** §10.3 added two import
lines to `src/test/sensingCensusRederivation.test.ts`, which moved §1's two
anchored citations into that file down by one line (`:32#server` → `:33`,
`:50#viewer,` → `:51`). Both were repointed here, because the code moved and
not because the claim did. §10.7 below repoints eleven more, for the same
reason and after the condition this section set for doing so came true, and
§10.9's four added cases moved the same two down by three more (to `:36` and
`:54`) — repointed again, in §1 where they live.

**Two requests, both on files this lane may not edit.**
`artifacts/api-server/src/scripts/checkCensusFreshness.ts` gives this census a
scope that covers `src/services/intel/` and `src/routes/intel.ts` but **not**
`src/routes/intelReadModels.ts`, which now carries a row's evidence (§10.1) —
so a change to it would age no census. It should be added. And
`src/test/sensingCensusRederivation.test.ts` **is** in scope and was changed by
§10.3 and again by §10.9, so once this is committed the census needs an
acknowledgement entry in `CENSUS_STALENESS_ACKNOWLEDGED.json` naming it, with
the reason: the file is a pin on rows these sections re-derived and its change
is that re-derivation, not a verdict moving under it.

*Re-checked 2026-09-14 after §10.8/§10.9.* `check:census-freshness` reports
census-sensing STALE on exactly four counted files, and **none of them is this
lane's**: `compass/CompassTripContext.ts`, `lib/discoveryModifiers.ts`,
`lib/discoveryShadow.ts` and `test/discoveryCandidate.test.ts`, all changed by
the Compass and Discovery lanes in this worktree. This lane cannot name them and
should not: an acknowledgement argues that a change could not have moved a
verdict, and only the lane that made the change can argue that. The integration
owner reconciles. Two of the four touch rows this census cites (S83 reads
`CompassTripContext.ts`, S49 and S70 read the Discovery projection), so they are
worth re-reading before the acknowledgement is written rather than silenced by
it.

### §10.7 The deferred repointing, closed — nine citations moved by reading the claim

*Added 2026-09-14, after the container restart that took this lane's agent
mid-pass. §10.6 deferred these on a condition; the condition came true.*

As §10 was written, nine of census-sensing's anchored citations failed
against the *working tree* — all of them into `lib/discoveryCandidate.ts` and
`routes/discovery.ts`, both being edited concurrently by the Discovery lane —
while every one of the nine still **resolved correctly against HEAD**. They were
therefore NOT repointed: repointing a citation at another lane's uncommitted
line numbers would break it the moment that lane's diff landed.

**The deferral is now closed.** The Discovery lane's diff has since landed:
`88b9e8e1a` committed it, and `/home/user/wt-483` is clean at that commit, so
the nine no longer fail only against a working tree — **they fail against HEAD**,
which is the condition this paragraph said to wait for. All nine were repointed
on 2026-09-14, each one by reading the claim the sentence makes and choosing the
line that carries it, never by taking the first line the checker offered as a
candidate — which for two of them would have been wrong:

*(The old line numbers below are written bare, without their needles, on
purpose: an anchored citation written out in prose is still an anchored
citation to `check:doc-citations`, and a section explaining a repointing must
not reintroduce the nine anchors it just retired.)*

  - discoveryCandidate line 122, needle `DiscoveryCandidate` → **133**, the
    `export interface DiscoveryCandidate {` whose field list is what "carries
    truth class, confidence and freshness and **no coverage**" is a claim about.
    The checker offered 2, 7 and 85 — a file header line and two doc comments,
    none of which carries the claim. Three sentences cite this (§8, §9.3, §10.5)
    and all three were moved together.
  - discoveryCandidate line 111, needle `DISCOVERY_CANDIDATE_PROJECTION_FLAG` →
    **122**, the `export const` that binds the literal
    `discovery_candidate_projection_enabled` the sentence quotes. The other
    candidate, 322, is the `isFlagEnabled` read; the sentence cites the name.
  - discoveryCandidate line 130, needle `whyNow:` → **141**, the interface field
    the "always null" sentence is about (superseded by §7, left standing as §1
    measured it). The other candidate, 299, is the projection's assignment.
  - discoveryCandidate line 225, needle `whyNowOf` → **270** (the function
    definition, which is what "answers null, never `[]`" describes) and line 240
    → **299** (the call site in `projectDiscoveryCandidate`, which is what
    "copies the grounded reasons" describes). §7.1 and §7.2 cite the pair in
    opposite orders; each was moved to its own referent, not to the other's.
  - discovery line 1737, needle `withDiscoveryLiveRank` → **1794** (the cache-A
    path, over `servedFiltered`) and line 2097 → **2194**
    (the cold path, over `filtered`). The checker listed 86, 88 and 1794 and
    stopped: 86 and 88 are the import and its comment, and 2194 — the cold path,
    which is the one the second citation is about — was not offered at all.
    Taking the checker's first candidate would have pointed both serve-point
    citations at an import line.

  Two of §10.1's own citations into `routes/intelReadModels.ts` had also drifted
  by seven lines (`:192` → **`:199`**, `:211` → **`:218`**) and were repointed
  the same way. `check:doc-citations` now reports **zero** failures for
  census-sensing in either failing class, and `check:citation-symbols` passes
  with 0 absent symbols. The branch stays red from other censuses' anchors,
  which are not this lane's to move.

**The standing caveat, and what it covers at the end of this pass.** Every one
of the seven repointed lines was read at `88b9e8e1a`, where it carries its
claim. They are therefore repointed at a COMMITTED tree, which is what §10.6
asked for, and not at another lane's scratch state.

`lib/discoveryCandidate.ts` — five of the seven — is byte-identical to
`88b9e8e1a` and its five anchors were re-read and still hold as this section
closed.

**`routes/discovery.ts` — the other two — is still moving, and they are LEFT
where they are, deliberately.** The Discovery lane modified it twice during this
pass; at the end of it the file carries twelve uncommitted lines that push the
cache-A call to 1798 and the cold call to 2206. That is not a reason to chase
them to 1798/2206: those numbers belong to a working tree that has already
changed twice in one hour and is not the tree anyone will read this census
against. 1794 and 2194 are right at HEAD and wrong only against that in-flight
diff — which is precisely the condition §10.6 set for **not** repointing, and it
is now true again of this one file. Both remain flagged for the integrator to
re-run once the Discovery lane lands. The same is true of four citations into
`routes/mapProjection.ts` (§1(d), at census lines 893, 904, 924 and 931), which
were green at the start of this pass and went red under the Map lane's
uncommitted work while it ran; they were not touched either, for the same
reason.

All seven were checked one by one with `git show 88b9e8e1a:<path>` and each
carries its needle at its cited line there. So `check:doc-citations` is red for
census-sensing against the WORKING TREE and green against HEAD — which is a
statement about two other lanes being mid-edit, not about this document, and is
exactly the state §10.6 told the integrator to reconcile once after everything
lands.


### §10.8 The proof pass, re-executed after the container restart

*Added 2026-09-14. The container this worktree lives in restarted mid-pass and
killed this lane's agent. Every file §10 wrote survived — committed at
`88b9e8e1a` — but the **evidence** did not: the mutation runs behind §10.1's
M15–M17 and §10.3's M18 existed only in the agent that is gone. A verdict whose
proof nobody can re-execute is not a verdict, so this section re-executes it
rather than restating it. Nothing below moves a row; §10.5 still reads 98 C /
26 W / 2 N / 1 X, unchanged.*

Ten mutations, each watched red, each restored and verified byte-identical
against the pristine copy (`md5sum`, and `git diff` empty for every file
touched) before the next one was applied. No file outside this lane's ownership
was left changed for longer than the single command that mutated, ran and
restored it.

**Against `src/test/intelLiveStateEndpoint.test.ts`** (26 cases, 6 of them
§10.1's; green before and after every mutation):

| # | mutation | result |
|---|---|---|
| M19 | delete the composed top-level `truth` (re-run of M16) | **red** 2/6 — the composite case and *"no coverage is not quiet"* |
| M20 | serve `resolved.claims` unmapped, so no claim carries a block at all | **red** 2/6 — the equality case and the corroborated case |
| M21 | a SECOND, hand-rolled derivation carrying all four §5.1 axes **with the correct values**, omitting only `provenance` (strictly harder than M15) | **red** 1/6 — and on exactly the right assertion: *"the served truth block must BE lib/liveEnvelopeTruth's, not a second derivation of it"* |
| M22 | compose from `truthOfEnvelope(claims[0])` — the FIRST member, not the weakest (re-run of M17) | **red** 1/6 — the diff shows the weak member's `observed`/`few` lifted to the strong member's `corroborated`/`many`, which is the failure mode the case exists for |
| M23 | merge the exact cohort `sourceCount` into the truth block | **red** 4 — §10.1's privacy case (*"the truth block must not carry sourceCount"*) **and** two pre-existing §19 privacy-floor cases, so the floor is not relying on the new test |
| M24 | drop `corroborated` from `TRUTH_CLASSES` in `lib/truthClass.ts` | **red** 3 — including the vocabulary assertion: *"the truth vocabulary drifted from the spec's seven"* |

M21 is the one that matters. §10.1 claimed the property under test is
*agreement*, not presence. M21 builds the exact object a lane would write if it
had reached for the four §5.1 names by hand and got every value right — a
presence check passes it, and the equality check does not. The claim holds.

M24 also settles the vocabulary against the SPEC's list rather than the code's:
`TRUTH_CLASSES` is `observed, corroborated, inferred, predicted, conflicting,
stale, unknown` — §5.1's seven, verbatim and in order.

**Against `src/test/sensingCensusRederivation.test.ts`** (9 cases, 4 of them
§10.3's):

| # | mutation | result |
|---|---|---|
| M25 | a **route** imports the sensing contribution stack — `routes/intelReadModels.ts` (this lane's own file) imports `sensingAnonStore` | **red** 2/4 — the allowlist and the no-route rule, both naming `routes/intelReadModels.ts` as the offender |
| M26 | the same route imports `sensingSubjectReconciliation` (re-run of M18, through a file this lane owns) | **red** 3/4 — including S111's zero-caller assertion: *"sensingSubjectReconciliation acquired a caller; re-derive S111"* |
| M27 | `SENSING_AUTH_POSTURE` set to `anonymous_capable` | **red** 1/4 — *"the owner decided the posture — re-derive S18, S20, S24, S25, S30, S33, S35, S39, S42, S51, S52, S111, S112"* |
| M28 | `sensingEligibility` admits an attested device while the posture is still `undecided` | **red** 1/4 — the three-context refusal loop |

**§10.3's honest limit is closed.** That section reported the posture assertion
as weaker than its three siblings because proving it needed a mutation of
`src/lib/sensingAuthPosture.ts`, which this lane does not own. M27 and M28 run
it — as a single mutate/run/restore command each, with the file's `md5sum`
checked back to its pristine value and `git diff` empty afterwards, so no other
lane in this shared worktree ever saw a changed file. Both halves of the
assertion — the constant and the refusal — are now mutation-covered, and the
four cases of §10.3 are of equal strength.

**What this pass did NOT re-establish.** M1–M14, cited across §§1–9 for the
sensing modules, were run in earlier sessions and are not re-run here; they are
recorded at their own sections and this lane did not re-execute them. Their
subject files are unchanged at `88b9e8e1a`, which is a reason to expect they
still hold and not evidence that they do.

### §10.9 Three rows re-verified against the SPEC's own vocabularies, and one evidence correction

*Added 2026-09-14, in the same pass as §10.8. §10.5 re-derived all twenty-nine,
but three of them turn on a list the spec states and the code also states about
itself — the failure mode where a census reads the module's header instead of
the module. Those three were re-opened against
`docs/specs/Portava_Sensing_World_Experience_Intelligence_Upgrade_Architecture_v1.txt`
directly. No verdict moves; one sentence of evidence was wrong and is corrected.*

**S49 — the seven truth classes.** Spec §5.1's list is `observed`,
`corroborated`, `inferred`, `predicted`, `conflicting`, `stale`, `unknown`.
`` `artifacts/api-server/src/lib/truthClass.ts:47#export const TRUTH_CLASSES = [` ``
carries exactly those seven, verbatim and in that order. §10.1's new case
asserts the array against the spec's list rather than against anything the
endpoint declares, and §10.8's M24 proves that assertion can fail. Confirmed,
no change.

**S51 — the candidate signals, including the optional ones.** Spec §5.2 names
ten: motion_energy, movement periodicity, bounded spatial movement, dwell,
arrival velocity, departure velocity, density, event/venue context, *optional*
user observations, and *optional* explicitly-permitted acoustic energy.
`` `artifacts/api-server/src/lib/vibeInference.ts:77#export interface VibeFeatureInput {` ``
carries eight of the ten — `motionEnergy`, `periodicity`, `boundedMovement`,
`dwellBucket`, `arrivalVelocity`, `departureVelocity`, `venueContext`, and the
acoustic pair behind `acousticPermissionGranted`. **Two are absent and they are
not equivalent**: `density` is an unqualified item on the spec's list and is
genuinely missing (the input's `coverage` is a cohort-size bucket, which is how
MANY contributed, not how crowded the place is — §10.4 found this and it holds);
*optional* user observations is marked optional by the spec itself, so its
absence is permitted and is **not** a second gap. §10.5's narrowing of this row
stands exactly as written — checked, this time, including the items it would
have been convenient to overlook.

**S52 — the ten `VibeState` fields, and one sentence that was wrong.** All ten
of §5.2's outputs are on
`` `artifacts/api-server/src/lib/vibeInference.ts:128#export interface SensingVibeState {` ``:
`energy`, `sociality`, `danceLikelihood`, `volatility`, `momentum`,
`contextTags` (the spec's "scene/context tags where legitimately sourced"), and
confidence / coverage / freshness / provenance carried together on `truth`.
That half of the row is right.

The other half was not. §10.5 wrote *"truth class always `inferred`"* — which
is the module's **own header** (line 11: *"its truth class is always
`inferred`"*), and that header is false about the code beneath it. The
no-coverage branch returns `truthClass: "unknown"` with every output null, under
a comment that says exactly why: *"No coverage ≠ quiet. Nothing is inferred from
nothing… not `inferred`, because nothing was."* Two of §5.1's seven classes are
reachable, not one.

**This is the census being wrong in the safe direction, and it is still worth
correcting.** The code is *better* than the sentence claimed: `unknown` on no
coverage is one of the spec's four hard prohibitions honoured (*"no no-coverage
=> quiet"*), and a reader who trusted the sentence would have gone looking for a
violation of it. But the sentence was arrived at by reading the module's
self-description rather than the module, which is the one method this census is
supposed to refuse. The row's text in §10.5 is corrected in place.

**The verdict does not move.** S52 is W because nothing can populate the state,
not because of what it carries — S28 is the gate, and S28 is still N.

**The correction is pinned, not just written down.** Four cases were added to
`src/test/sensingCensusRederivation.test.ts` (13/13 green) asserting that the
no-coverage branch grades `unknown` with every output **null** (a low number
would be a quiet reading, which is a named prohibition), that the covered branch
grades `inferred` with a band structurally below `MIN_BAND_FOR_LIVE_STATE`, that
exactly two classes are reachable across all four coverage buckets and both are
members of `TRUTH_CLASSES` — checked against `lib/truthClass.ts`, never against
`vibeInference.ts`'s own header, which is the sentence that was wrong — and that
`predictedFor` is null on both branches.

| # | mutation | result |
|---|---|---|
| M29 | no-coverage branch grades `inferred` instead of `unknown` | **red** 2/4 — *"no coverage must not be graded `inferred`"* and *"a third class became reachable — re-derive S52"* |
| M30 | no-coverage branch returns `energy: 0, sociality: 0` instead of null | **red** 1/4 — *"energy must be null with no coverage, never a low value"* |
| M31 | `inferredConfidenceBand` returns `MIN_BAND_FOR_LIVE_STATE` | **GREEN — reported, not hidden.** The naive mutation does not redden, because `inferredConfidenceBand` defends itself: its last line re-floors any band at or above the live floor back to `unverified`. The test was right and the mutation was too weak. |
| M31b | the same, **with that defence-in-depth line removed** and the band set to `live` | **red** 1/4 — *"an inference carried live, at or above the live floor likely_current"* |
| M32 | `predictedFor` set to the observation instant | **red** 1/4 — *"a prediction rendered as an inference — a named spec prohibition"* |

M31 is left in the table on purpose. A mutation that fails to redden is either a
test that cannot fail or a guard that is stronger than the mutation, and the two
are told apart by finding the guard — which here is
`` `artifacts/api-server/src/lib/vibeInference.ts:175#  return bands.indexOf(band) < bands.indexOf(MIN_BAND_FOR_LIVE_STATE) ? band : "unverified";` ``.
M31b removes it and the case goes red, so the case can fail and the band
guarantee has two independent defences rather than one. Recording only M31b
would have made a weaker system look like a stronger test.

All mutations in §10.8 and §10.9 were applied to files outside this lane's
ownership as a single mutate/run/restore command, with each file's `md5sum`
checked back to its pristine value and `git diff` empty for it afterwards. No
other lane sharing `wt-483` ever saw a changed file.

---

## §11 — 2026-09-16: the owner decided the posture, and what that does and does not move

| | |
|---|---|
| **Measured at** | The Sensing Option B integration. The document's `head_commit` row is **not** moved: this section re-derives the rows that turned on ONE premise, not the census. |

**The premise every §9 and §10 verdict rested on is gone.** `SENSING_AUTH_POSTURE`
shipped `undecided`, and `sensingEligibility` refused every caller with
`posture_undecided`. On 2026-09-16 the owner took the decision
`sensing-auth-posture-decision.md` had held open since 2026-09-07, choosing that
document's own recommendation: **Option B, staged** — the constant now reads
`anonymous_capable`.

Three counted files changed with it (`lib/sensingAuthPosture.ts`,
`test/sensingAuthPosture.test.ts`, `test/sensingCensusRederivation.test.ts`), and
**no staleness acknowledgement is written for them**, deliberately. An
acknowledgement asserts that a change moved no verdict. This one moved several,
and saying otherwise to keep a guard green would be exactly the failure the
acknowledgement mechanism exists to prevent.

### What is now true in production, measured rather than asserted

`2315_sensing_anon_contributions`, `2340_sensing_anon_replay_and_time_bounds` and
`2480_sensing_contribution_sessions` were applied to production the same day, in
dependency order, each with its postconditions. A functional probe run there
inside a **rolled-back** transaction returned the full ladder: budget 2 → `ok`,
`ok`, `budget_exhausted`; unknown hash → `unknown`; past expiry → `expired`;
revoked → `revoked`; purge → 2. All three issuance classes were accepted.

**`2481` was NOT applied and must not be.** It is Option A only: its CHECK's
second conjunct is `issuance_class = 'authenticated_profile'`, which makes an
attested- or unattested-device session unrepresentable, and it puts a `profiles`
FK on a sensing table. `portava-ci` still carries it from an earlier Option A
rehearsal, so **CI currently refuses two issuance classes production accepts**.
For this posture CI is the database that is wrong. Reverting 2481 there is owed
before stage-two attestation can be tested.

### Rows that move

| Row | Was | Now | Why |
|---|---|---|---|
| S20 separate eligibility from ingest; opaque credential | W | **BC** | `sensingEligibility` + `sensing_contribution_sessions` exist and are exercised against production. Built and Correct as a mechanism; it serves no traffic, which is the next row's problem, not this one's. |
| S30 IntelligenceContributionSession (issued half) | W | **BC** | The 2480 row *is* the issued session; the policy half was already BC. |
| S33 replay / rate-limit per credential | W | **BC** | `sensing_session_consume` decrements under `FOR UPDATE` and returns `budget_exhausted`; 2340's UNIQUE replay key makes a duplicate contribution a no-op, so a replay costs no budget. Both probed. |
| S35 stale credentials rejected | W | **BC** | `expired`, `revoked`, `not_started` and `unknown` are each returned by name, and each was observed. |
| S25 purpose scopes | W | **BC** | The session carries `purpose_scopes` and the CHECK admits only the §3 vocabulary. |

### Rows that explicitly DO NOT move, and why

- **S13 / S23 gate reachability stay W.** The k = 15 privacy gate needs ≥ 15
  distinct contributors from ≥ 5 independent groups in one zone-bucket.
  Production's contributor population is zero and its profile population cannot
  reach k for the foreseeable term. Deciding the posture did not add a person.
- **S18 stays W, and its RED WHEN has only HALF fired.** The row reads *"RED WHEN
  `SENSING_AUTH_POSTURE` leaves `undecided` **and** a writer is registered."* The
  first conjunct is now satisfied and the second is not: `sensing_anon_contributions`
  still has no writer, and `test/sensingAnonStore.test.ts` still asserts no route
  touches the store. A half-fired condition is not a verdict move.
- **S24, S39, S42, S51, S52, S111, S112 stay as graded.** Each turns on a
  producer, a consumer or a truth-class question the posture never gated.

### What still blocks Sensing from observing anything

Stated because "the posture is decided" reads like "Sensing works", and it does not:

1. **No ingest route.** Eligibility returning `true` admits nobody while nothing
   calls it. The no-route tripwire is correct and stays.
2. **No `SENSING_CONTRIBUTOR_PEPPER`.** Without it no contributor token can be
   derived. This is an operator action in the deployment's secret manager.
3. **No attestation primitive.** App Attest / Play Integrity exists in neither
   tree, so stage two admits nobody; `SENSING_ALLOW_UNATTESTED_DEVICES` stays
   `false` until the owner accepts that exposure separately.
4. **The k-gate**, above.

Three of those four are not code this lane can write.

### §11 headline — restated from the rows

Stated as a table because `check:census-integrity` reads the LAST such block in the
file as the document's current claim, and because every recount in this census states
its own. §8's table two thousand lines above still reads C 98 / W 26; that is left
exactly as it was, because it is a correct record of what §8 counted and rewriting a
historical recount to match a later one is how a census stops being a history.

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **103** |
| BUILT-BUT-WRONG | **21** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **124 / 127 = 97.6 %** |
| **CORRECT%** (raw) = C/127 | **103 / 127 = 81.1 %** |

CONSTRUCTED% is unchanged from §8 because C+W is unchanged: the five rows moved
WITHIN the built population on a posture decision, nothing was newly built. And
**81.1 % is not a claim that Sensing observes anything** — the four blockers listed
above still stand, three of which are not code.


## §12 — 2026-09-22: the projection writer learned a second threshold, and which rows that moves

**Measured at the head of `claude/safety-map-s2-20260906` (PR #457, S2), after its
base branch `claude/safety-review-s1b-20260906` (#456) was merged forward.**
`head_commit` is unchanged and **no verdict moves in either direction**; one row's
EVIDENCE is corrected, which this corpus already distinguishes from a verdict
moving (§8's S49 correction is the precedent, and its lesson — *a verdict that is
right for a reason that stopped being true* — is exactly the defect this section
was written to avoid).

### §12.1 What changed, stated as a fact about the tree

`check:census-freshness` reports this census stale on ONE counted file:
`artifacts/api-server/src/lib/intelProjection.ts`. The whole of #457 against its own
base is four files — that one, the new `lib/intelProjectionAggregator.ts` read half,
the new suite `src/test/safetyPublicationPath.test.ts`, and one `package.json` test
registration. Only the first is in this census's scope.

Before: `projectClaim` asked `evaluatePrivacy` about every claim with one threshold,
by taking the function's default. After: it selects. For anything that is not a
safety assertion it passes `PRIVACY_THRESHOLD_V1` explicitly
(`artifacts/api-server/src/lib/intelProjection.ts:443#safetyThreshold`), which is the
same value the gate defaults to
(`artifacts/api-server/src/lib/privacyGate.ts:82#PRIVACY_THRESHOLD_V1,`) — so **every
ordinary claim is byte-for-byte unchanged**, and that was checked by reading the
default rather than assumed from the diff being small. For a safety assertion it
routes through `evaluateSafetyPublication` first, which either refuses the snapshot
entirely (`artifacts/api-server/src/lib/intelProjection.ts:414#skippedReason:`) or
returns the threshold to gate on.

### §12.2 The reviewed lane, measured rather than described

Reachability of the 1-actor/1-group threshold was established by opening every
condition, not by reading the PR:

| condition | where | measured |
| --- | --- | --- |
| claim type is a safety type | `artifacts/api-server/src/lib/safetyPolicy.ts:61#SAFETY_CLAIM_TYPES` | one element, `crowd.level` |
| value is the safety assertion | `artifacts/api-server/src/lib/intelContracts.ts:257#SPECIALIST_ONLY_CROWD_LEVELS` | one element, `unsafe_density` |
| status is servable | `artifacts/api-server/src/lib/safetyPolicy.ts:197#SAFETY_SERVABLE_CLAIM_STATUSES` | `active` alone — a `conflicting` hazard is now refused at the WRITER, where it previously got a snapshot |
| anchored to a canonical place | `artifacts/api-server/src/lib/safetyPolicy.ts:245#evaluateSafetyPublication` | refuses `no_canonical_place` |
| authority is a review | `artifacts/api-server/src/lib/intelProjectionAggregator.ts:639#safetyAuthority` | `admin_review` only, and only from the latest `intel_claim_reviews` row whose `new_status` matches the claim's current status |
| the other three authorities | `artifacts/api-server/src/lib/safetyPolicy.ts:121#available:` | `authenticated_official` refused (lane unavailable), `ai_classification` refused by name, `community_corroboration` gated on `SAFETY_COMMUNITY_THRESHOLD`, which is STRICTER than `PRIVACY_THRESHOLD_V1` on independent groups and weaker on none |

So the sub-15 threshold is reachable by one value of one claim type, in one status,
on an authority that only an authorized reviewer's recorded decision can supply. A
contributor surface cannot reach it: `intel_claim_reviews` has exactly one writer and
that writer re-checks the reviewer capability before it writes.

### §12.3 Row corrections

| id | was | now | why |
| --- | --- | --- | --- |
| S13 One device ≠ a crowd | BC | **BC** | Verdict unchanged, evidence EXTENDED in the row itself. The gate module, its four numbers and its default are untouched, so §8's *"Holds, value for value, at the cited lines"* is still literally true. But the row's second sentence — *"a missing group count is a refusal, not an exemption"* — is now false of the reviewed safety lane, which floors the missing count to 1 before asking (`artifacts/api-server/src/lib/intelProjection.ts:428#reviewerBackstop`). The verdict holds on the measurement in §12.2: the lane is an authorized principal's judgement about a public venue, not an aggregate of devices, and no device can enter it. |

### §12.4 The rows re-executed and NOT moved, with what each was measured against

| row | what its verdict turns on | measured at this head |
| --- | --- | --- |
| S8 Crowded ≠ unsafe | the specialist-only carve-out and no contributor path to `unsafe_density` | **Holds.** `intelContracts.ts`, `quickSignal.ts` and `mapProjection.ts` are not in the diff, and the new lane reads the carve-out rather than widening it — `SAFETY_CLAIM_VALUES` is sourced from `SPECIALIST_ONLY_CROWD_LEVELS`, so the two cannot drift. |
| S15 World anomaly ≠ safety incident | `safetyNoticeProducer` refusing the `protected_zones` fallback; no anomaly→notice path | **Holds.** `lib/mapProducers/safetyNoticeProducer.ts` is deliberately NOT in this PR's diff, and nothing added here detects an anomaly: the authority is read from an audit trail, never inferred from a value or a trajectory. |
| S16 User dislike ≠ bad venue | no path from personal feedback reaches a claim | **Holds.** The two new `ProjectionInput` fields are a lifecycle status and a review-derived authority. No feedback table is read by either half, and `intelProjection.ts` still writes only `intel_state_snapshots`. |
| S67 Map is a projection consumer, never an owner | `intelProjection.ts` is the sole writer of `intel_state_snapshots` | **Holds, re-measured.** The new read half performs no write of any kind — the only database call it adds is a `SELECT` on `intel_claim_reviews` (`artifacts/api-server/src/lib/intelProjectionAggregator.ts:618#intel_claim_reviews`) — and no map producer changed. |
| S23 Cohort thresholds and minimum independence | the gate's arithmetic and the merge that can only REDUCE the group count | **Holds.** `privacyGate.ts` and `intelIndependence.ts` are not in the diff and the merge semantics are untouched. The reviewed lane's floor is applied in the CALLER, to the question asked, and is a declared threshold rather than a relaxed one. |
| S103 Evidence/anomaly → candidate → review → assertion | the candidate stage and the filing path | **Holds at C.** `lib/safetyCandidate.ts`, `lib/safetyCandidateStore.ts`, `routes/adminSafetyCandidates.ts` and 2803 are none of them in the diff. This PR repairs the LAST stage, which the row already recorded as existing; it adds no candidate stage and removes none. |
| S117 No surface may fabricate world state | the four cited surfaces manufacturing no label | **Holds.** None of the four files is in the diff. The floor changes what the GATE is asked and not what the snapshot RECORDS: `distinct_actors` stays the honest observation count. |
| S125 Mutation-prove the five invariants | the five named proofs | **Holds.** None of the five proof files is in the diff. |

### §12.5 What this section could not settle, and says rather than hides

**S118's published-side sentence is now narrower than it reads.** The row says *"the
published side is right — aggregates are k-gated and carry no contributor id"*, and it
is held W on the STORED side. Both halves survive: no contributor id is added
anywhere, and the stored defect is untouched. But at this head a published snapshot on
the reviewed safety lane can rest on fewer than fifteen contributing actors — the
authority is the reviewer, not the cohort — so *"k-gated"* now means *gated on a
declared threshold* rather than *gated on fifteen*. **The verdict does not move**: it
is W, it is held W for the store, and the row's own RED WHEN ("when S19 does") is
untouched. It is recorded here because the sentence would otherwise be quoted as
though nothing under it had changed.

**What this section did not do.** It re-measured nine rows and nothing else. It built
nothing, it did not re-derive the 127-row denominator, and it certifies no claim about
whether #457's own behaviour is correct — that is the PR's mutation evidence, not this
census's business. `head_commit` is unchanged, so CONSTRUCTED% and CORRECT% are
unchanged, and this document is still a measurement of `1fe72289b` plus the sections
that name their own commits.
---

## §13 S103's evidence line, corrected — the verdict does not move

*(Numbered §13 at merge time: this section and main's §12 were written
independently and both claimed §12. Main's keeps the number it merged with;
this one moves. Both are kept in full — neither is a restatement of the
other, and they AGREE that S103 holds at `C`. This section is placed last so
its correction to S103's evidence line is the document's final word on that
row.)*

Re-read on 2026-09-22 as a READING, not a regrade. **S103 stays `C`** and so does
its cross-listed partner `TRV2-03` in census-trust. No headline table is restated
here, deliberately: `check:census-integrity` reads the LAST such block as the
document's claim, and §11's numbers are still exactly right.

**What the row gets wrong.** §10's S103 entry says the pipeline sits *"behind
2803's FALSE flag and requireAdmin"*. The `requireAdmin` half is right. The flag
half is right about portava-ci and **wrong about production**, probed directly
rather than read out of a ledger — the rule §4 exists to enforce:

| project | `intel_safety_candidates_enabled` |
|---|---|
| portava-ci `hwokxgbmezheskbzskfr` | `false` — 2803 applied |
| production `ajrurzioarfkagpuxfnb` | **no row at all** — 2803 not applied |

2803's only statement is one `INSERT` into `feature_flags`, so an absent row is
the whole of its absence; there are no other objects that could disagree.

**Why the verdict does not move on that.** `isFlagEnabled` answers false for an
absent row and for a `FALSE` row alike, so `POST /api/admin/intel/safety-candidates/scan`
returns `feature_disabled` in both environments. The behaviour S103 grades is
identical. What changes is the sentence: *"seeded FALSE"* describes a deliberate
off-switch that production does not have, and an owner planning the enablement
would go looking for a flag to flip and find nothing to flip.

**What the re-read confirmed rather than changed.** The two stages S103's earlier
`BW` said were missing are real and reachable, checked by reading the tree and not
by trusting the row: `lib/safetyCandidate.ts` exists, `routes/adminSafetyCandidates.ts`
declares the scan, and the router **is** mounted — `routes/index.ts` imports it and
`router.use`s it. So this is not the T212 shape (a module with no production
importer). The handler's gate order is `requireAdmin` → service client → flag →
payload → `liveLabelsServable`, each failing closed.

**And the limit, said here rather than left to be inferred.** Nothing in the tree
calls the scan or `listSweepSubjects` except the route itself — no scheduler, no
cron, no job. The only way anything enters this pipeline is an admin pressing it,
and in production nothing ever has, because 2803 has not been applied there. S103's
`C` is a verdict about the code being complete and connected, which it is. It is
not a claim that a single safety candidate has ever been filed. That distinction is
the same one this corpus applied to T240/T242 (a field in a migration no database
has run) and the one Q5's ruling states as a rule: a service with no production
caller is not completion.


## §14 — 2026-09-25: the twenty-four non-C rows re-derived against what is APPLIED

| | |
|---|---|
| **Measured at** | `sensing100-integration`, after the S42/S52 producer, the S118 identity bridges, the S49 zone pass and the S39 flag. Production read directly (`ajrurzioarfkagpuxfnb`) on the same day. |
| **Why it exists** | §10.5 re-derived the non-C rows against the TREE. Five lanes have since built into that tree, and three of §10.5's RED WHEN conditions have fired there. This section asks the second question, which §10.5 did not: **is any of it applied?** |

### §14.0 The reconciliation that had to come first

A handoff claimed sixteen rows built. It said **thirteen** and listed **fourteen**.
Recounted from §10.5's table rather than from the handoff:

| | |
|---|---|
| The 21 W rows | S3 S18 S19 S21 S24 S26 S32 S39 S42 S49 S51 S52 S66 S79 S83 S92 S97 S106 S111 S112 S118 |
| Claimed by a lane | **14** W — S3 S18 S19 S21 S32 S51 S79 S83 S92 S97 S106 S111 S112 S118 — plus the 2 N rows S28 S29. Fourteen, not thirteen. |
| Claimed by nobody | **7** — S24 S26 S39 S42 S49 S52 S66 |
| Denominator | **127**, unchanged. It is not shrunk here and no row is excluded. |
| S17 | The single **X**, and correctly OUTSIDE the 21: non-C = 24 = 21 W + 2 N + 1 X. A reconciliation that folded it into the W list would have inflated the "buildable" set by one. |

`of-built` — C/(C+W) — is the metric this section moves. At 103 C it reads
**103 / 124 = 83.1 %**, and the 16.9 % gap is 21/124: 11.3 points claimed-built,
1.6 S42/S52, 2.4 S24/S39/S49, 1.6 S26/S66.

**Against `origin/main`: zero verdict differences.** All 122 id-keyed rows grade
identically there and here; the only diffs are §13 and citation line numbers. So
nothing below is a disagreement with main — it is new work measured against it.

### §14.1 THE RULE THIS SECTION IS WRITTEN UNDER

**A RED WHEN that fired in the tree moves a row to C only if the row's claim is
about the tree.** Where the claim is about a database, the apply is the evidence
and the tree is not. That distinction is the whole of §14, and it is why most of
what follows does NOT move.

Production, measured 2026-09-25 rather than inferred:

* `2315`, `2340`, `2480`, `2998` applied (ledger, `applied_by` manual). `2481` absent, correctly.
* **`3002`, `3003`, `3004`, `3110`, `3310` applied to NO database.**
* All five intel tables still carry `actor_id -> profiles(id)`. `intel_observations.subject_id` is still `NOT NULL REFERENCES places(id)`.
* `intel_contribution_retention_enabled` FALSE · `intel_capture_quick_signal` TRUE · `layover_safety_engine_enabled` TRUE · no `intel_safety_candidates_enabled` row · no `sensing_presence_context_enabled` row.
* Every sensing and intel table holds **zero rows**, and `.agents/memory/production-has-no-real-users.md` records why: all 58 profiles are owner-created test accounts. A count of 0 is the expected state, not a defect.

### §14.2 Rows whose RED WHEN fired in the TREE and NOT in a database

| Row | §14 verdict | What fired, and what is still missing |
|---|---|---|
| S19 | **W** | 3002 drops the `actor_id -> profiles` FK on all three contribution tables by catalogue lookup, and 3003 does the same for the bridge tables. Neither is applied; production's five FKs were read today and all five stand. The row's own RED WHEN says *"a reviewed migration drops … the FK"* — the migration exists and is reviewed, and the FK is still there. |
| S118 | **W** | Depends on S19, and on something §10.5 did not know. Post-3002 the reverse-link does not close: `intel_presence_verifications` holds `observation_id NOT NULL` beside an account `actor_id`, so one join resolves a tokenised observation to its author. 3003 tokenises it and two siblings, and RULES `intel_reward_ledger` unchanged — you cannot pay a token, and it is safe only because it names no contribution, which 3003 guards with a postcondition. Unapplied. |
| S97 | **W** | **FIRED in the tree**: `resolveZoneAnchorSubject`, its haversine, its bbox pre-filter and its 3 km ceiling are deleted, and the subject now comes from `lib/sensingSubjectReconciliation`, which answers `unknown` without an ownership signal. It does NOT move, and the reason is a deployment hazard rather than a technicality: production still has `subject_id NOT NULL`, so this code ahead of 3002 makes a zone contribution fail its NOT NULL instead of storing `unknown`. See §14.8 — the ordering constraint runs BOTH ways and they are not compatible with applying 3002 on its own. |
| S111 | **W** | 3002 drops `subject_id NOT NULL` and adds a CHECK admitting all four §18.3 outcomes; the resolver has acquired two callers (`routes/mapObservations.ts`, `services/intel/IntelCaptureService.ts`), which §10.5 recorded as machine-checked absent. Unapplied, so `temporary_world_object` and `unknown` still have nowhere to be stored. |
| S42 · S52 | **W** | **THE PRODUCER NOW EXISTS.** Measured before it was built: `lib/vibeInference` had no production caller at all. `lib/sensingWindowAggregate` joins adjacent k-gated cohorts into per-window arrival/departure rates, coverage and dwell and calls it. They stay W because the inputs are still absent: the window reads `sensing_anon_contributions`, which holds zero rows, and four features are left NULL on purpose — `motionEnergy` (the ordinal's meaning is unpinned and is an owner decision), `periodicity` and `acousticEnergy` (S28/S29), and `density`, because in this store the only population signal IS the contributor count and bucketing it twice would render "we have a lot of data" as "a lot of people are here". |
| S49 | **W** | **FIRED, twice over, and still not C.** The conservative §24 arm was already built — a bucket is published only where a protected-zone pass cleared the row. It had never run: no caller supplied the zones or the positions, so every served `coverage` read `unknown` on every path. Both wrappers now run the pass through the one shared `lib/protectedZoneStore`. It stays W because `discovery_candidate_projection_enabled` is seeded FALSE and absent from production, so nothing serves a `DiscoveryCandidate` at all. |
| S3 · S106 | **W** | One `FusedPresenceEstimate` store exists with a private constructor and a capability brand, and all four sources (`circle_presence`, `trip_crew_location_sessions`, `locateFriendsSession`, the map's zone kinds) declare a non-null `readsThrough`. The rows ask for more than the store existing: *"proven by a test that a second presence write path is unrepresentable"*. That proof is a compile-time claim about a type, and it has not been re-derived here against the four real call sites. Held W rather than moved on a lane's report. |
| S18 · S32 | **W** | `POST /v1/sensing/contributions` exists and is mounted, and the anon-store tripwire was correctly upgraded from "no route" to "exactly ONE route, and it is the registered ingest". Both stay W for an operator fact, not a code one: no `SENSING_CONTRIBUTOR_PEPPER` is configured in production, and the route's FIRST statement refuses without it. A writer that refuses every caller is not a registered writer. |
| S21 · S28 · S29 | **W / N / N** | The client half. Not re-derived here: no measurement of `travel-buddy-standalone` was taken in this pass, and §10.5's stands until one is. |
| S79 · S83 · S92 · S112 | **W** | Compass grounding, `TripWorldContext`, memory eligibility and the revocation's session/memory stages. Each has a lane claim and none was verified in this pass beyond its wiring existing. **They are held W deliberately: an unverified claim is not evidence, and the directive this section was written under says the bookkeeping may not be called before the evidence establishes it.** |

### §14.3 The three product rulings, and what became of them

| Ruling | Outcome |
|---|---|
| **§24 (S49)** | **TAKEN, conservatively.** The census named two arms; the first — route the bucket through `protectedLocations` — is built and now actually runs. The second arm, ruling a four-value bucket non-sensitive, was NOT taken and is not needed. |
| **decision #9 (S39, and S24 with it)** | **NOT TAKEN, and it cannot be taken here.** `sensing-input-gap.md` §3.2 offers no option to choose between — it states that publishing an aggregate to a user-visible surface IS a product change. What shipped is the integration owner's documented third of it: `3004` seeds `sensing_presence_context_enabled` FALSE, so there is a switch to flip, and `readSensingPresenceGate` makes the flag structural — `buildSensingPresenceLines` requires a branded gate only a flag read can produce. Flipping it alone still renders nothing, because no producer is wired and wiring one IS the decision. |
| **S24 surface scope** | **The migration half is closed and the ruling half is decision #9 again.** `3110` gives the differencing gate the durable last-published store §10.5 said it needed, and `publishThroughDifferencingGate` fails closed on `previous_unreadable`. There is still no publisher, and there cannot be one until #9 — so S24 and S39 reduce to ONE question, not two. |

### §14.4 S17, moved as far as evidence allows, and no further

Three of the four artifacts are now in hand, and the fourth is not obtainable from
this environment:

| Half | Evidence |
|---|---|
| TLS to the database | **Measured on production**: `ssl = on`, `ssl_min_protocol_version = TLSv1.2`. |
| At rest | **Provider statement**: Supabase's own documentation — *"Supabase projects are encrypted at rest by default which likely is sufficient for your compliance needs e.g. SOC2 & HIPAA"*. A vendor default, not a signed attestation naming this project. |
| HSTS, as the server sets it | `helmet()` at `artifacts/api-server/src/app.ts:29`, whose default includes `Strict-Transport-Security`. |
| HSTS, as the origin SERVES it | **NOT OBTAINED.** The environment's network policy refuses `portava.app:443` (the agent proxy answers 403 on CONNECT). This is the operator's artifact and only the operator can produce it. |

**S17 stays X.** Three of four is not four, and the row asks for the served
headers specifically. Recording what WAS obtained is the point: the remaining ask
is now one curl and one dashboard export, not an open-ended question.

### §14.5 S26 and S66 — relabelled, not moved

Both were graded against production emptiness. `.agents/memory/production-has-no-real-users.md`
establishes that production is **pre-launch**: every profile is an owner-created
test account and nothing has ever contributed. So these two are
**pre-launch-capped**, which is a different fact from deployment-capped:

* **S26** needs 2315 written to, or 2173 applied with the retention flag on. 2315 is applied and has no writer that can run; the flag is FALSE. No amount of building moves it.
* **S66** was re-executed at both surfaces and both refuse a dangerous place correctly. Its RED WHEN wants *"real `unsafe_density` state"* reaching flags that are ON. `layover_safety_engine_enabled` IS on in production — so one of its two surfaces is live — and there is no state to reach it because there are no contributions. **The row is right and the world is empty.**

Neither is a gap a lane can close, and neither should be counted as one.

### §14.6 What this section MOVES

**Nothing.** Not one verdict changes.

That is the finding, and it is deliberate. Five lanes built real work; three RED
WHEN conditions genuinely fired; one product ruling was genuinely taken. And the
rows still read as they did, because every one of them turns on something that is
applied to no database, enabled by no flag, or verified by nobody. Moving them on
the strength of a merged branch would be the exact failure this corpus was built
to catch — **built on branch is not merged, merged is not deployed, deployed is
not flag enabled, flag enabled is not production realized** — and it would have
been easy, because the code is genuinely there.

### §14 headline — restated from the rows, unchanged

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **103** |
| BUILT-BUT-WRONG | **21** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **124 / 127 = 97.6 %** |
| **CORRECT%** (raw) = C/127 | **103 / 127 = 81.1 %** |
| **of-built** = C/(C+W) | **103 / 124 = 83.1 %** |

### §14.7 The shortest path to the next real move, in order

1. **Apply `3002` → `3003` → `3110` → `3310`** to production, in that order, each with its postconditions, **in the same cutover as the code deploy** — see §14.8, which is the reason this is not "apply the migration first". Production holds zero intel rows, so the one-way relabelling converts nothing. That is four rows' worth: S19, S97, S111, S118.
2. **Configure `SENSING_CONTRIBUTOR_PEPPER`.** Two rows: S18, S32.
3. **Answer decision #9.** Two rows: S39, S24.
4. **Produce the two S17 artifacts.** One row.
5. The rest wait on a client build (S21, S28, S29) or on launch (S26, S66, S42, S52).

Nine of the twenty-four are reachable without writing another line of application
code. That is the honest state of Sensing on 2026-09-25.

### §14.8 3002 IS A COUPLED CUTOVER, AND THE FIRST DRAFT OF §14.7 HAD IT WRONG

An earlier sentence in this section said *"3002 must be applied before this code
ships"*. That is half the constraint, and stating half of it is worse than
stating none, so here is the whole of it — found by checking what `origin/main`
actually contains rather than by reasoning about the migration alone.

**The constraint in one direction.** `routes/mapObservations.ts` on this branch
has deleted the nearest-place resolver and stores `subject_id` NULL for an
unowned cluster. Production still has `subject_id NOT NULL REFERENCES places(id)`.
So THIS CODE AHEAD OF 3002 fails the NOT NULL on every zone contribution.

**The constraint in the other direction, which is the one that was missed.**
3002 installs a BEFORE INSERT trigger that replaces the submitted account id
with a contributor token. The only code that has to know about that swap is
`IntelCaptureService`'s idempotent-replay lookup, which reads a row back by
contributor identity — and the version written for BOTH schemas is **on this
branch and not on `origin/main`**, measured: `origin/main`'s copy of that file
contains ZERO references to `intel_contributor_token`, this branch's contains
two. Production runs main.

So 3002 AHEAD OF THE DEPLOY means: the trigger writes tokens, main's replay
lookup filters on the account id, it matches nothing, and every capture reads as
a first write. `intel_capture_quick_signal` is **TRUE** in production, so that
path is live. Within one weekly epoch the `(actor_id, idempotency_key)` unique
index still catches a duplicate — as a 23505 the service was not expecting there
— and ACROSS an epoch boundary the token changes, so it stops catching it at all.

**Therefore neither may go first.** 3002 and this branch's application code are a
single cutover, and the migration is not independently appliable. Saying so is
the point of this subsection:

* The two constraints are in different files, owned by different lanes, and each
  is individually correct. Only the pair is a problem.
* Nothing breaks today if they are applied out of order, because production has
  zero intel rows and no real users — which is precisely why this would not be
  noticed until it mattered.

`3110`, `3310` and `3004` carry no such coupling: they add a table, two functions
and one FALSE flag row that nothing reads. `3003` depends only on 3002 and goes
in the same cutover with it.



## §15 — 2026-09-25: S3's evidence line, corrected — the verdict does not move

Same shape as §13 and for the same reason: a citation stopped being true, the
correction is recorded where a reader of the row will find it, and **no verdict
moves**. §14's headline is still the document's claim and is not restated here.

### §15.1 What went wrong with S3's citation

§12's S3 cell quoted `lib/crowdFlowProducer.ts`'s own blocker evidence:

> `presence/domain` still has *"no store, no fusion layer"*

That sentence **no longer exists in any tree**. A lane on
`sensing100-integration` built the store and REWROTE the evidence slot it lived
in. `check:doc-citations` caught it as the one class it can catch without
reading the claim — *"the WHOLE anchor appears NOWHERE in the file — the anchor
text itself is wrong"* — and it is worth separating that from the ordinary case:

| | |
|---|---|
| A **displacement** | the anchor still exists, at a different line. Repointing is mechanical and safe. |
| **This** | the anchor was DELETED. There is no line to repoint to, and the tempting move — aim it at whatever replaced it — would have left the cell quoting text that says the OPPOSITE of the claim it was cited for. |

So the cell now says the anchor was deleted, cites the line that replaced it,
and warns the reader what that line actually argues.

### §15.2 What the replacing line says, which is not what it looks like

`artifacts/api-server/src/lib/crowdFlowProducer.ts:384#      "src/presence/fusion/store.ts — a PresenceFusionStore now exists and is the ONLY minter of a PresenceEstimate`
is still an entry in `no_declared_origin`'s **blocker evidence**, and it says
so: a `PresenceEstimate` is a subject at a place — position, zone, floor — and
carries no from-zone anywhere on it. *"A fusion layer does not close this
blocker, it confirms it."*

A reader skimming for "a fusion store exists now" would take this for S3 turning
green. It is the opposite: the store is where an origin WOULD have to appear and
deliberately does not hold one, because a from-zone derived by sequencing two
estimates is the per-actor trajectory that module exists to be incapable of
building.

### §15.3 Why S3 does not move on it

Unchanged from §14.2, restated so this section is readable alone. S3 and S106 do
not ask whether a store EXISTS. They ask for *"a test that a second presence
write path is unrepresentable"* — a compile-time claim about a type, re-derived
against the four real call sites. That was not done in this pass, and an
unverified lane claim is not evidence. **S3 stays `W`. S106 stays `W`.**

### §15.4 Two other citation classes, fixed the same way

Both were red on this branch and neither is a defect in a checker. Each was a
pointer that was CORRECT on `origin/main` and was displaced by work this branch
merged, and each was found by building the same guard's output from an
`origin/main` worktree and diffing the offender sets — never by arithmetic.

* **`check:citation-symbols` 38 → 34** (its ceiling). Four symbol citations went
  out of tolerance. A fifth, `telegraph_outbox`, looked like the same class and
  is not: it was ALREADY misplaced on main, so it belongs to the ceiling and was
  left alone.
* **`check:citation-targets` 189 → 174**, under a ceiling of 176. The reason it
  was red is worth recording because the raw number is BETTER than main's: main
  measures 198 against a ceiling of 204, and a lane on this branch ratcheted the
  ceiling to 176 from a measurement taken before the other lanes merged in. The
  branch improved the count and tightened the ceiling past its own tree. Fifteen
  citations were repointed by finding where each line's OWN TEXT went. One —
  `crowdFlowProducer.ts:1015`, a consent-read warning — has no successor line at
  all and was left dead rather than aimed at something that is not it.

### §15.5 Freshness: this census is current, and seven others are not

Sixteen counted files changed in census-sensing's scope. The acknowledgement in
`CENSUS_STALENESS_ACKNOWLEDGED.json` now names all sixteen with a per-file
argument, and `since` stays `1fe72289b` rather than being re-declared at a branch
commit — §1's trap: this branch will be squash-merged, so a commit on it is an
ancestor of nothing. **census-sensing reads FRESH.**

`census-compass`, `census-discovery`, `census-highlights-memories`,
`census-input-intelligence`, `census-map`, `census-media` and `census-trust` are
**STILL STALE, deliberately.** An acknowledgement asserts that a change moved no
verdict in THAT census, and this pass re-measured only Sensing. More pointedly,
several of those files are NEW — `CompassLiveClaimContext.ts` (+331),
`CompassTripContext.ts` (+352), `experienceSessionBridge.ts` (+243),
`sessionRevocationReach.ts` (+205) — and a new module in a counted scope is
exactly the thing that CAN move a row, usually upward. Silencing them would hide
work that has been done, not just debt. They need re-measurement by their own
owners; the entry names them so the debt is visible rather than absent.

### §15.6 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.** §14's headline stands.


## §16 — 2026-09-25: S3 and S106 re-derived against the four REAL call sites — a shared GATE, not shared STATE

§14.2 held these two at `W` for a stated gap rather than a measured one:

> *"That proof is a compile-time claim about a type, and it has not been
> re-derived here against the four real call sites. Held W rather than moved on
> a lane's report."*

This section closes that gap by executing the measurement. **Neither row moves**,
and the reason is no longer "not re-derived": it is a fact about the tree that a
count settles and that nobody had run.

### §16.1 S3's RED WHEN has three conjuncts, and they are not equally satisfied

Quoted from §12 rather than paraphrased — *"one `PresenceEstimate` store and
fusion layer exists behind the ladder **and** all four of `circle_presence`,
`trip_crew_location_sessions`, `locateFriendsSession` and the map's
`social_zone`/`buddy_zone`/`crew_member` kinds **read through it** — proven by a
test that a second presence write path is unrepresentable"*:

| Conjunct | Measured |
|---|---|
| (a) one store and fusion layer, behind the ladder | **HOLDS.** `artifacts/api-server/src/presence/fusion/store.ts:619#export class PresenceFusionStore` imports the precision ladder from `../domain/types.js` and exposes `admit` / `read` / `resolve` / `sweep`. |
| (b) all four **read** through it | **PARTLY, and not in the sense the row means.** See §16.2. |
| (c) unrepresentability proven by a test | **HOLDS as written.** `src/test/presenceFusionUnrepresentable.test.ts` type-checks six negative fixtures against the real store with a real `ts.Program`, plus a SANCTIONED seventh that must produce no diagnostic — which is what stops the file passing vacuously — and repeats every attempt at run time behind `as any`, because *"a compile-time-only lock is a lock with a cast-shaped key"*. |

Conjunct (b) decides the row, and it is the one that does not hold.

### §16.2 THE MEASUREMENT: four writers, zero cross-source readers

Counted across `src/**` with tests excluded, on this tree:

| Method | What it is | Production callers |
|---|---|---|
| `presenceFusion.admit` | mint one source's estimate | **4** — `lib/circleResponseShaper.ts:199`, `domain/trips/services/TripCrewLocationService.ts:194`, `lib/locateFriendsSession.ts:905`, `lib/mapAggregation.ts:568` |
| `presenceFusion.read` | look up a retained estimate | **0** |
| `presenceFusion.resolve` | **fuse across sources** | **0** |
| `presenceFusion.sweep` | expire | **0 directly** (reached from `admit`; see §16.4) |
| `presenceFusion.clear` | drop all | **0** |

All four sources write through the store, and each then consumes **its own**
admission synchronously — `return admission.ok ? admission.estimate : null`.
None of them ever asks the store a question about another source. The only
mentions of `resolve` outside the store and its own tests are four COMMENTS, one
per call site, each saying that `PresenceFusionStore.resolve` *may* fuse the
claim with the other three models. It is a sentence describing something that
does not happen.

**So the store is a shared GATE, not shared STATE.** What it genuinely delivers
is a single write discipline: one minter, a forgeable-capability check, the
precision ladder applied on the way in, and a point dropped when the ceiling
says `venue`. That is real and it is worth having. What S3 asks for is the next
thing — that the four models become ONE model — and four models minted by one
gate and never fused are still four models. The row grades the fusion, because
the fusion is what makes them one.

### §16.3 This is the THIRD instance of one defect class in this census

Worth naming as a class rather than as three coincidences, because it is what
the next lane should look for first:

| Row | The module | The defect |
|---|---|---|
| S42 · S52 | `lib/vibeInference` | Existed, correct, **no production caller at all**, until `lib/sensingWindowAggregate` was written this pass. |
| S49 | the §24 protected-zone pass | Built, reachable, fail-closed — and **inert on every path**, because no caller supplied the zones or the positions. |
| **S3 · S106** | `presence/fusion/store` | Four writers, **no cross-source reader**: the fusion entry point has no caller. |

In all three the code is genuinely there, genuinely correct, and genuinely does
not do the thing the row is about. A census that graded *"is it built"* would
read all three green.

### §16.4 A correction made in the course of writing this, kept rather than hidden

The first draft of this section said the one-hour `PRESENCE_ESTIMATE_TTL_MS` was
*"not enforced by anything today"*, reasoning that `sweep` has no external caller
and is invoked only from inside the store. **That was wrong, and reading the
object rather than the sentence about it is what caught it.** `store.ts:988#    if (nowMs !== null) this.sweep(nowMs);`
sits inside the private `#retain`, which `admit` calls at `store.ts:724#    this.#retain(estimate, nowMs);` — on the WRITE
path, not the read path. So the store does expire, on every admit that is given
a clock.

One real asymmetry survives that correction, stated as an observation and not as
a defect: `circleResponseShaper` passes `null` for `nowMs`, so its admissions
retain without sweeping. That is coherent with what a circle row is — a standing
self-assertion rather than a sighting, with no coordinate columns behind it — and
the other three sources pass a real clock, so the map is swept on their traffic.
A lane wiring the first reader should confirm that still holds rather than assume
it.

### §16.5 What would move these rows, stated so it is one step

**RED WHEN** — restated narrower and checkable, making §12's conjunct (b)
precise rather than replacing it: a production consumer calls
`presenceFusion.resolve` for at least one surface, that surface's output is
derived from the fused estimate rather than from one source's own admission, and
a test asserts the resolver is reached from the surface rather than from a test.
The write discipline and the unrepresentability proof are already in hand; only
the fused read is missing.

**WHO**: a lane. This needs no owner decision, no migration and no deployment —
which distinguishes it from every other `W` in §14, and makes it the cheapest
remaining move in this census.

### §16.6 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.** §14's headline stands. S3 and S106
stay `W`, now on evidence rather than on an unverified lane report.


## §17 — 2026-09-25: §14.7's step 1 was incomplete, and CI proved it on two databases

§14.7 listed the shortest path and put *"Apply `3002` → `3003` → `3110` → `3310`
… in the same cutover as the code deploy"* first. That ordering is **necessary
and not sufficient**, and the missing part was found the way the rest of this
census was: by running it, not by reading it.

### §17.1 What ran, and on what

Two databases, neither of them production, both reached through the project's
own harnesses rather than by hand:

| | |
|---|---|
| A local PostgreSQL 16 | `scripts/local-db/up.sh` restores the 2026-08-19 baseline and replays the canonical chain. Stopped before 3002, then each new migration applied on its own so each answer is the database's, not a prediction. |
| `portava-ci` (`hwokxgbmezheskbzskfr`) | CI's `audit:schema` job, which compares every migration's claimed objects against the live schema. Read-only; the apply step is a dry run that writes nothing. |

### §17.2 The local replay, one file at a time

| Migration | Result |
|---|---|
| `3002` | `PRECONDITION FAILED: 2277/2278 tables missing — the erasure rebuild below would silently drop their deletes.` |
| `3003` | `3003 requires 3002: public.intel_assign_contributor_token() does not exist.` |
| `3310` | `PRECONDITION FAILED: public.intel_contributor_pepper does not exist.` |
| `3004` | **APPLIED CLEAN** |
| `3110` | **APPLIED CLEAN** |

3003 and 3310 are consequential: their preconditions are doing exactly what they
were written to do, on a database where 3002 could not run. **3002's is not
consequential — it is the root**, and it is the one §14.7 did not account for.

### §17.3 THE CORRECTION: 2277 → 2278 is a PREREQUISITE, not an aside

§14.1 measured that `2277`/`2278` are applied to **no** database, production
included. §14.2's S118 row already knew what that costs — *"2277 and 2278 are
unapplied in production, so two of the three tables do not exist there. A
migration that assumed they did would abort the whole apply on a database that
is otherwise correct"* — and **3003 was written to survive it**, skipping an
absent table with a NOTICE. Its test pins exactly that.

**3002 was not.** Its erasure rebuild issues an unconditional
`DELETE FROM public.intel_scoped_trust` and `DELETE FROM public.intel_attributions`,
so it guards with a hard `RAISE`. That guard is *correct* — building an erasure
function whose body would throw at call time is worse than refusing — but its
consequence had not been written down:

> **`3002` cannot be applied to production as it stands.** The cutover is
> `2277 → 2278 → 3002 → 3003`, not `3002 → 3003`, and the first two are
> themselves a schema change nobody has sanctioned.

§14.8 established that 3002 and this branch's application code are a single
coupled cutover. §17 adds that the cutover has two more migrations in front of
it than the shortest path said.

### §17.4 What CI added that the local replay could not

`audit:schema` on `portava-ci` reports **58 missing objects across 9 files**, and
for the sensing four it names them rather than summarising:

* `3002` — `intel_contributor_pepper`, `intel_contributor_token_for_pepper`, `intel_contributor_token`, `intel_assign_contributor_token`, `intel_self_contributor_tokens`, `intel_observations_unowned_zone_claim_observed`
* `3003` — the `intel_presence_verifications_contributor_token` trigger
* `3110` — `sensing_published_aggregates`, `purge_expired_sensing_publications`, two indexes, the service policy
* `3310` — `intel_consented_contributor_tokens`, `intel_contributor_tokens_for_actor`

That is the same fact §14.1 states — none of it is applied anywhere — now
**itemised by a tool that reads the live database**, which is a stronger form of
the same evidence than a ledger row. The other five files belong to the layover,
highlights and memory lanes and are not this pass's to apply.

### §17.5 The one thing this LOOSENS, stated because it is a real gain

`3004` and `3110` **applied clean on a real PostgreSQL**, in a chain, with their
own postconditions passing. They are therefore *independently* appliable: they
do not need 2277/2278, they do not need 3002, and §14.8's coupling does not
reach them — as §14.8 itself said, they *"add a table, two functions and one
FALSE flag row that nothing reads"*, and that is now executed rather than
asserted.

So the ordered path is finer-grained than §14.7 had it:

1. `3004` and `3110` — appliable now, no prerequisites, no coupling. Applying
   them enables nothing on their own: 3004's flag is FALSE and nothing reads it,
   and 3110's store has no publisher until decision #9.
2. `2277 → 2278` — an owner-sanctioned schema change, and the gate on everything
   below it.
3. `3002 → 3003 → 3310`, in the same cutover as this branch's code (§14.8).

### §17.6 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.** Nothing here is applied to any
database by this pass: the local replay is a throwaway cluster and the CI read
is read-only. A migration proven appliable is still not an applied one.


## §18 — 2026-09-25: §16.5's "one step" would have shipped a coordinate leak

§16.5 named the fused read as the cheapest remaining move in this census — "no
owner decision, no migration and no deployment". That is still true about the
COST. It was wrong about the STEP, and the difference is a served coordinate.

This section is what P24 asks for out loud: *what exactly would turn this
green claim red?* The answer was one measurement away, and it was not taken in
§16 because §16 asked who CALLS the fusion layer and never asked what the
fusion layer would HAND BACK.

### §18.1 The measurement, run rather than reasoned

Two viewers of one subject, through `locate_friends_session`. Viewer W holds a
live-share grant, viewer V does not. Both fold their own §52 rung into the
claim, and both admissions are CORRECT:

| | admitted precision | admitted position |
|---|---|---|
| W (granted) | `precise` | the coordinate |
| V (ungranted) | `venue` | null |

**The write path was never the defect.** But the retained entry, and what a
reader would have been handed, were these:

| | precision | position |
|---|---|---|
| `read("locate_friends_session", subject, now)` | `precise` | **the coordinate** |
| `resolve(subject, "locate_friends_session", now)` | `precise` | **the coordinate** |

So the first production consumer wired on V's path would have served V a
subject's exact GPS fix that V is not entitled to. §16.5, followed literally,
was an instruction to build that consumer.

### §18.2 Why, stated as two facts one object was carrying

Retention is keyed `(source, subject)`. `locateFriendsSession.ts:908#    // The subject is the Portava account, so an estimate from this source can`
argues for that key in as many words — *"the latest observation of a person is
the latest observation of that person, whichever session carried it, and keying
per session would put the same human in the store twice."*

That reasoning is **right about the OBSERVATION and wrong about the
DISCLOSURE**, because one `PresenceEstimate` carries both. `observedAtMs`,
`state` and `evidenceTypes` are facts about the subject. `precision`, `ceiling`
and `position` are folded from bounds that are facts about the VIEWER:

| Source | The audience-dependent bound | Scope |
|---|---|---|
| `trip_crew_location_sessions` | `grantBound`, from `card.liveShareActive` | per viewer — `allowed_member_ids.includes(viewerId)` |
| `locate_friends_session` | `sessionCeiling` | per session |
| `circle_presence` | `VISIBILITY_MODE_CEILING[visibilityMode]` | per circle |
| `map_social_presence` | none — its bounds are object-derived | n/a, and it is `source_scoped` besides |

One slot, many viewers, and the surviving entry is whichever viewer's the
retention rule kept.

### §18.3 The retention rule makes the COMMON case the bad one

`#retain` replaces only on a STRICTLY newer observation. Two viewers looking at
the same sighting tie on `observedAtMs` — it is the subject's clock, not the
request's — so the narrower admission does not displace the wider, and the
wider survives. This is not a race or a corner: it is one person observed once
and looked at by two people.

And `resolve` then re-minted under `PRESENCE_SOURCE_CONTRACTS[forSource].ceiling`
— the SOURCE's static rung, `precise` for both the crew and locate models — so
the narrowing that was supposed to protect V applied nothing to V.

### §18.4 The fix: policy at EGRESS, not a viewer in the key

A viewer in the retention key was the obvious repair and is the wrong one: it
stores the same sighting once per viewer and makes "the latest observation of a
person" false — the very thing `locateFriendsSession.ts` was right to avoid.

So the store keeps retaining the FACT, and every read states the rung the asker
holds. `read` and `resolve` both take a REQUIRED `audienceCeiling`, folded
through one private `#forAudience` with `foldCeilings`, which means:

* both ladders apply — the source contract bounds the model, the audience
  bounds the viewer — and both only tighten;
* a bound the ladder does not contain becomes `none` rather than being ignored;
* a `none` audience is returned `null`, so a viewer who may not know the subject
  is present learns nothing by asking — the existence leak closes with the
  precision leak;
* a generous audience CANNOT widen a narrowly retained estimate (§52 keeps its
  one direction);
* a reader that forgets the audience is a **compile error**, not a leak. That is
  the same lock the module already uses for the write path, applied to the read
  path it had left open.

### §18.5 Verified by watching it fail

Eight cases in `presenceFusionStore.test.ts`, and three mutations, each reverted:

| Mutation | Cases that went red |
|---|---|
| fold the source ceiling only (the original defect) | 5 of 8 |
| fold without `foldCeilings`' sanitizer | exactly the unrecognised-ceiling case |
| `read` returns the retained entry unnarrowed | exactly the three read-path cases |

The cases that SURVIVED each mutation are the evidence the tests are aimed
right: the write-path case, the retention case and the no-widening case survive
all three, because no mutation touches what they assert — and narrowing less can
never widen anything.

**529/529 across the 26 presence-touching suites, 0 skipped.** The test-typecheck
gate reads 863 diagnostics across 115 files against a baseline of 863 across
115 — no file above its baseline, so this added none.

### §18.6 MOVES NOTHING — and the reason matters

**C 103 · W 21 · N 2 · X 1 — unchanged.**

No row moves DOWN, and the temptation to move one is worth naming. Nothing was
ever served through the defective path: `read` and `resolve` had **zero
production callers**, which §16.2 measured and this pass re-confirmed — the only
call sites in the tree are in `presenceFusionStore.test.ts`, which is why
changing their arity touched no production file. A latent hazard in a path with
no consumers is not a served defect, and grading it as one would be as wrong as
grading the reverse.

No row moves UP either. S3 and S106 stay `W` for exactly the reason §16 gave:
still four writers, still no cross-source reader. **This pass did not take
§16.5's step — it made the step safe to take.**

§16.5's RED WHEN stands, with one conjunct added: the production consumer must
pass its own audience rung, and a test must show an ungranted viewer served
nothing through the fused read. A lane taking it should start from §18.1's
two-viewer case rather than from a single-viewer one, because a single-viewer
test passes against the defect.

### §18.7 The fourth instance of §16.3's class, and a different shape

§16.3 named three cases of *code that is there, correct, and does not do the
thing the row is about*. This is the fourth, and it inverts them: `vibeInference`,
the §24 pass and the fusion resolver were all HARMLESS while unwired. This one
was harmless only while unwired, and wiring it was the recommended next action.

The class to look for next is therefore not "what is built and inert" but
**"what is inert, and what happens on the day someone wires it"** — the answer
being obvious for the first three and a coordinate leak for this one.

### §18.8 The same question asked of the other shared store, and answered NO

§18.7's class is only useful if it is actually swept, so the one other
process-wide store this pass introduced was checked rather than assumed:
`lib/protectedZoneStore`, the §24 cache behind S49.

It caches one `zones` array process-wide for 30 seconds with no viewer in the
key — structurally the same shape as the defect above. It is **not** the same
defect, for a reason that had to be read rather than guessed: its query filters
on `active` alone, with no viewer predicate, and both call sites hand it a
SERVICE-ROLE client — `routes/mapProjection.ts:460#getServiceClient` and the four
`withDiscoveryCandidates(getServiceClient(), …)` sites in `routes/discovery.ts`.
A service-role read bypasses RLS, so every request sees the identical row set
and the cached object carries no viewer's entitlement.

The distinction is the one that matters for the class, and it is worth stating
as a rule rather than as a result: **a process-wide cache is safe exactly when
what it holds is a property of the WORLD, and unsafe when it is a property of
the VIEWER.** Protected zones are policy — the same for everyone. A presence
estimate's `precision` is not. Had either call site passed a user-scoped client,
`protectedZoneStore` would be the same finding, and a lane changing that client
should read this paragraph first.


## §19 — 2026-09-25: `resolve` does not consult the privacy CLASS its own contract declares

§18 made §16.5's step safe against the VIEWER. This section asks the same
question about the SOURCE, and the answer is not one a lane may settle alone.

### §19.1 The measurement

`presenceClass` is a field on every source contract, and its doc line is
unambiguous: `sources.ts:153#  /** §17 class. Distinct classes may not be fused into one another. */`

**`presenceClass` appears ZERO times in `store.ts`.** `resolve` — the only
function in the program that fuses across sources — filters on linkage, expiry
and clock (`store.ts:808#      if (hit.linkage !== "account_scoped") continue;` and the two
lines after it) and never on class. `#forAudience` folds `asking.ceiling` and
the audience rung; neither is a class.

The three ACCOUNT-SCOPED sources — the only ones `resolve` considers — do not
share a class:

| Source | `presenceClass` |
|---|---|
| `circle_presence` | `social` |
| `locate_friends_session` | `social` |
| `trip_crew_location_sessions` | **`trip_crew`** |

So a Trip Crew surface asking `resolve` can be handed an estimate minted by a
`social` source, and a social surface can be handed the crew's. Sharing your
position with a trip crew is not consent to appear in a circle's presence view,
and §17 is explicit that the shared architecture may reuse "low-level
sensor/proximity infrastructure where possible, **NOT consent/policy
semantics**".

### §19.2 Why this is NOT recorded as a defect and fixed here

**SUPERSEDED BY §20 — the owner ruled, and reading (A) governs. The paragraph
below is kept as the record of why a lane did not settle it alone; the test it
describes has since been re-aimed and the tense corrected here so the document
does not assert something untrue of the tree.**

Because an existing test asserted the opposite, deliberately:
`presenceFusionStore.test.ts:219#  // RE-AIMED 2026-09-26. This case previously admitted through`
— it admitted through `locate_friends_session` and `trip_crew_location_sessions`,
resolved AS `locate_friends_session`, and required the crew estimate to win on
recency. That was cross-class fusion, asserted on purpose by the lane that wrote
the store.

Two readings of the contract line survive that, and they are not
distinguishable from the tree:

1. **Classes must not fuse.** Then `resolve` is wrong, and the test encodes the
   defect. The fix is one predicate in the loop.
2. **"Fused" means the classes do not MERGE.** The returned estimate keeps
   `source: best.source`, so a class never silently becomes another; the
   consumer can still read which source answered and apply its own policy. Then
   `resolve` is right and the contract line is about identity, not routing.

Reading 2 is not a stretch — the estimate genuinely does carry its source
through. Reading 1 is what a privacy reviewer assumes on first reading. **A lane
does not get to pick**, because the two produce different data on a user-visible
surface, and §18 is this pass's own demonstration of what happens when a lane
resolves an ambiguity in the permissive direction on an unwired path.

So nothing is changed: not the store, and NOT the lane's test, which would be
the same overreach in reverse.

### §19.3 The consequence for §16.5, stated as a third conjunct

§16.5's RED WHEN, already amended by §18.6 with the audience rung, needs one
more: **the first production consumer must state its class policy** — either it
asks only within its own class, or it accepts cross-class estimates and the
contract line at `sources.ts:153#/** §17 class. Distinct classes may not be fused` is rewritten to say so. Wiring a fused read
without answering this is how a crew position reaches a circle view.

This is now the SECOND conjunct §16.5 was missing. That is itself the finding
worth carrying forward: the step §16.5 called "one step" has needed two
corrections in one day, both found by asking what the code would hand back
rather than who calls it.

### §19.4 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.** `resolve` still has zero production
callers, so no surface has ever fused anything, across classes or within one.
S3 and S106 stay `W`. Nothing here is a served defect; all of it is a condition
on a step nobody has taken.


## §20 — 2026-09-26: the owner settled §19. Distinct privacy classes may not fuse.

§19 put two readings of `sources.ts:153#/** §17 class. Distinct classes may not be fused`'s "Distinct classes may not be fused
into one another" and declined to pick, because an existing test asserted one
of them and the choice changes what a user-visible surface serves. **The owner
has now ruled, and this section is the settled record. It is not to be
relitigated from the code.**

### §20.1 The ruling, as given

> Approve A: no cross-class fusion. Enforce this centrally in `resolve()`, using
> trusted source configuration and refusing missing or unknown classes.
> Preserve source-specific consent, audience, expiry, and revocation checks even
> within a class. Make the rule mandatory for every caller and cover it with
> regression tests.

So reading (A) governs. Reading (B) — that classes merely may not MERGE
identity, since the returned estimate keeps its `source` — is refused. §19.2's
framing stands as the record of a genuine ambiguity; §19.3's third conjunct on
§16.5's RED WHEN is hereby **satisfied for the class question**, and a lane
taking that step no longer has to ask it.

### §20.2 What the rule is, precisely

`sameConsentClass(a, b)` reads BOTH classes from `PRESENCE_SOURCE_CONTRACTS` —
the trusted register — and never from the estimate, so a stale or forged object
cannot nominate its own class. A source the register does not contain, or a
class outside the closed `PRESENCE_CLASSES` union, is **refused**, not treated
as compatible: an unreadable class is not a matching class, the same fail-closed
direction `foldCeilings` takes for an unreadable bound.

Same-class fusion stays PERMITTED, and that is what makes this a boundary
rather than a ban: `circle_presence` and `locate_friends_session` are both
`social` and still fuse with each other. What can no longer happen is a
`trip_crew` position answering a `social` ask, or the reverse.

Every other check is unchanged and still applies WITHIN a class, as the ruling
requires: linkage (`account_scoped` only), expiry, the observation clock, the
source-contract ceiling and §18's audience rung.

### §20.3 The filter runs at SELECTION, and that is not a detail

The obvious implementation — check the class at egress — is wrong, and the test
that catches it is in the suite:

> a newer CROSS-class estimate would win `best` in `resolve`'s loop and then be
> refused at egress, returning `null` where an eligible SAME-class estimate
> existed.

That would make the privacy rule destroy correct answers rather than narrow
them. The filter therefore runs inside the candidate loop, so the newest
estimate *within the asking class* wins.

### §20.4 Mutation testing, including the two mutations that did NOT bite

Three mutations. **Only one reds the suite, and saying so is the point.**

| Mutation | Result |
|---|---|
| drop the SELECTION-time filter in `resolve` | **REDS** the same-class-still-answers case |
| drop the CENTRAL check in `#forAudience` | **no test reds** |
| treat a missing/unknown class as compatible | **no test reds** |

The last two are not gaps in the tests; they are **unreachable code on every
path that exists today**, and the mutations are what established that rather
than inspection. `read` looks an entry up BY `source` and passes that same
`source` as the asking source, so `hit.source === forSource` holds by
construction and the classes always match. An unknown source is already refused
by the `asking` guard before the class check is consulted.

So the honest statement is: **the selection-time filter is the enforcement; the
central check is defence in depth against a caller that does not yet exist.**
It is kept because the invariant making it redundant belongs to `read`, not to
the store — the day a caller asks on behalf of a source other than the one it
addressed, which is precisely what §16.5's fused read builds, that line is what
refuses it. The code says this in place rather than letting the guard read as
proven.

### §20.5 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.** `resolve` still has no production
caller, so no surface fused anything before this ruling and none does after it.
S3 and S106 stay `W`. What changed is that the last SEMANTIC unknown blocking
§16.5's step is now answered; what remains for those rows is the wiring itself.

---

## §21 — 2026-09-26: the owner took decision #9, and `surface` is still not granted

**LAST-STATEMENT-WINS. This section supersedes §14.2's and S39's reading of what
blocks the row. It MOVES NO VERDICT.**

### §21.1 What the owner authorised, and what that turned out to require

The owner authorised implementing decision #9 *"narrowly: publish eligible
sensing aggregates into Compass presence context only, subject to the existing
privacy, coverage, and authorization requirements."*

`3004_sensing_presence_context_flag.sql` had already enumerated what #9 takes:
a migration seeding the flag FALSE (shipped, and applied to portava-ci on
2026-09-25), the owner flipping it, and **a lane wiring a producer to
`buildSensingPresenceLines`**. The third is this section's work.

Building it surfaced a requirement none of the three named, and it is the
reason the row does not move.

### §21.2 The blocker is a CONSENT SCOPE, not a flag and not wiring

`lib/sensingContributionPolicy.SENSING_ANON_GRANTED_SCOPES` is exactly
`["collect", "retain", "aggregate"]`. Its own comment states the rest:
*"infer / personalize / surface / share are owner decisions and read as NOT
granted."*

Rendering a cohort aggregate into a conversation **is** the `surface` scope.
Every row that could ever reach `sensing_published_aggregates` was contributed
under a policy that permits aggregating it and does not permit showing it.

So decision #9's flag and the `surface` scope are **two different owner acts**,
and the flag is the weaker one. A capability flag is an operational switch; a
purpose scope is what the contributor agreed to. Treating the flag as though it
also granted the scope would be the exact move this census exists to catch — an
engineering switch dressed up as a consent decision, in the direction of more
exposure.

**This lane did not grant the scope.** The authorisation that permitted #9 also
said, in terms, that it *"does not authorize exposing individual contributions,
weakening protections."* Adding `"surface"` to a frozen policy constant is a
protection change, and it is the owner's to make, separately and visibly.

### §21.3 What WAS built, and why it is not a stub

`compass/CompassSensingPresenceProducer.ts` — the consumer, with two gates in a
deliberate order:

1. **The `surface` scope**, checked FIRST, before the flag and **before any
   database read**. An ungranted scope refuses whatever the flag says. A
   mutation that merely reorders the two gates turns the suite red.
2. **`sensing_presence_context_enabled`**, through the formatter's branded gate,
   which no caller can forge.

It is **read-only over already-published aggregates**, and that is a privacy
property rather than a convenience. Had rendering context run the
anti-differencing gate, then *asking Compass a question would have been a way to
drive publications* — and an attacker who chooses when a cohort is published
chooses the moments to compare, which re-opens the differencing attack one layer
above the gate built to stop it. The publish decision stays with a publisher;
a conversation is a pure reader.

Two smaller results, both measured:

- A failed publication read and a genuinely empty one produce **different
  operator diagnostics and byte-identical surface output**. The surface must not
  be able to tell "we could not look" from "there is nothing".
  `SensingAggregateReason` gained `"no_live_publication"` for that distinction —
  a fourth non-suppression reason beside `read_failed` and `read_incomplete`,
  not a new way to publish anything.
- The five-zone cap bounds the **reads**, not merely the rendering, so one turn
  cannot drive N lookups of the publication store.

### §21.4 Three independent blockers, none of which is wiring

Written out because "no surface consumes it" had become a single phrase covering
three unrelated facts:

| # | Blocker | Owner |
|---|---|---|
| 1 | `surface` is not in `SENSING_ANON_GRANTED_SCOPES` | THE OWNER — a separate act from #9's flag |
| 2 | Nothing publishes. `publishThroughDifferencingGate` has **no caller outside tests**, so `sensing_published_aggregates` is empty on both databases (measured 2026-09-26: 0 rows on portava-ci) | a lane, after #1 |
| 3 | A Compass turn carries a **city**, not a sensing `zone_id`. There is no zone identity in a conversation to ask about, because zones arrive with contributions and the ingest refuses every caller in production | a lane, after an ingest exists |

`routes/compass.ts` is therefore **deliberately not wired** to the producer. A
call site passing an empty cohort list on every turn would be theatre: it would
make the importer graph look finished while nothing could ever flow through it.
That is the shape this census grades as W, and adding it would have made the
row harder to read, not closer to true.

### §21.5 MOVES NOTHING

**C 103 · W 21 · N 2 · X 1 — unchanged.**

**S39 stays `W`.** Its RED WHEN is *"decision #9 is taken AND a surface reads
`buildSensingPresenceState`"*. The first half has now fired: the decision is
taken and the flag exists, seeded FALSE, on portava-ci. The second has not. A
module that reads `buildSensingPresenceState` exists and is correct, and no
request can reach it; were one to, the ungranted `surface` scope would refuse it
before the flag was even consulted.

The RED WHEN is restated for the next reader, because the old one is now
satisfiable by something that would still be false:

> **S39 RED WHEN** — `surface` appears in `SENSING_ANON_GRANTED_SCOPES`, AND a
> request-reachable caller hands `buildSensingPresenceContext` a non-empty
> cohort list, AND `sensing_published_aggregates` is non-empty on the database
> being measured. All three, together. **WHO**: the owner (scope), then a lane
> (publisher, zone identity).

The seven rows "claimed by nobody" are unchanged at **7** — S24 S26 S39 S42 S49
S52 S66. #9 being taken removed a decision from S39's path and revealed two
build blockers behind it; the row is no closer to `C` and this section does not
pretend otherwise.

---

## §22 — 2026-09-26: S92 and S112 are both `W` on evidence that has gone false

**LAST-STATEMENT-WINS. MOVES NOTHING.** Found while re-measuring
census-highlights-memories, whose scope counts
`services/memoryProjections/` — the directory both of these rows grep. Its §Z
records the measurement; the corrections belong here.

**`C 103 · W 21 · N 2 · X 1` — unchanged, and confirmed by
`check:census-integrity` today (127 rows).**

### §22.1 S92 — the grep it rests on now finds the thing

S92 reads: *"the bridge is a graph-edge projection and `grep` over
`lib/memoryProjectionScheduler.ts` and `services/memoryProjections/` finds no
`ExperienceSession` of any spelling."*

**That grep now finds it in both places.** `services/memoryProjections/experienceSessionBridge.ts`
exists (+243) and its own first line calls itself *"S92's arrow, built from the
session's OUTCOME"*. It is imported at
`artifacts/api-server/src/lib/memoryProjectionScheduler.ts:52#}`, and the
scheduler is started from `artifacts/api-server/src/index.ts:63#startMemoryProjectionScheduler` (its import) and called at `:195#startMemoryProjectionScheduler();` (corrected 2026-09-27; was `:58#import`, right when written, until dbf804b9f added a line above it on 2026-09-26; line 58 is now `registerScopedTrustApplier`'s import, which the one-word anchor still passed. The new anchor names the import rather than the word `import` because a snapshot copy under files/ ends in the same path, so this citation is checked on its first word only).

The row's RED WHEN — *S54 exists AND memory eligibility is computed from a
session's OUTCOME rather than from a graph edge* — has **fired on the code**.

**S92 stays `W`, on deployment rather than absence.** The scheduler answers
`disabled` at
`artifacts/api-server/src/lib/memoryProjectionScheduler.ts:124#if` unless
`memory_projection` is on, and that flag is **false on production and false on
portava-ci**, both read on 2026-09-24 through 2026-09-26. Nothing computes
eligibility from an outcome in any deployment.

This is the third row in this corpus with that shape, after A03 (census-discovery)
and M7 (census-map): built, wired, and serving nothing. The distinction worth
keeping is that S92's blocker is now **one flag**, where the row still describes
it as a missing module.

### §22.2 S112 — something bridges to them now, and still nothing calls it

S112 reads that the session and memory stages *"are prevented only because
nothing bridges to them. RED WHEN a session exists (S30) and a memory bridge
exists (S54/S92) for a revocation to reach."*

`services/memoryProjections/sessionRevocationReach.ts` exists (+205) and calls
itself *"S112's last two stages, made reachable"*. So the clause is false: a
bridge exists.

**S112 stays `W` for a reason it does not record.** Searched without
truncation, the module's **only importer is
`artifacts/api-server/src/test/sensingConsumersRevocationReach.test.ts`**;
`lib/sensingRevocationLineage.ts` names it in a comment and imports nothing. So
the correct statement is not *"nothing bridges to them"* but **"the reach is
built and no production caller invokes it"** — a different defect, and one a
lane can close without an owner decision.

### §22.3 Restated RED WHENs

> **S92 RED WHEN** — `memory_projection` is enabled on the database being
> measured, so `memoryProjectionScheduler` stops answering `disabled` and the
> bridge actually computes eligibility from a session outcome. The code half is
> done. **WHO**: whoever flips the flag.

> **S112 RED WHEN** — a production (non-test) caller invokes
> `sessionRevocationReach`, AND the `memory_projection` path it depends on is
> enabled. **WHO**: a lane for the caller, then the flag.

### §22.4 MOVES NOTHING

No verdict moves. Two evidence clauses are replaced, two RED WHENs are restated
against what actually blocks them, and the totals are unchanged. Both rows were
`W` before this section and are `W` after it — but a reader planning work now
knows that S92 needs a flag and S112 needs a caller, where the census previously
said both needed a module that already exists.

## §23 Operational evidence for S26, S66 and S17, measured 2026-09-26 — and the nine non-sensing migrations that went to portava-ci

Written after the owner's decision A landed nine other lanes' migrations on
`portava-ci` (none of them sensing; the record is `docs/migrations.md`,
2026-09-26 batch entry). This section is about the three rows that were being
held "honestly unverified" and what evidence now exists for them. Verdicts are
re-derived under the rules above; none is moved on a claim.

### §23.1 S26 — the 72-hour cap is live on BOTH databases, and it bites

The §14/§21 statement for S26 read "2315 IS in the tree … and it is applied
to no database and has no writer". Half of that is now false and was checked
rather than inherited:

* **2315 is applied to portava-ci AND production.** Both ledgers carry
  `2315_sensing_anon_contributions.sql / manual`. §14.1's production line
  already said so; the S26 row's own prose did not, and the two disagreed.
* **The structural cap is in the live catalog on both**, as
  `sensing_anon_contributions_ttl_check`: `CHECK (expires_at > created_at AND
  expires_at <= created_at + '72:00:00'::interval)` — the constraint the row
  cites at `` `artifacts/api-server/src/migrations/2315_sensing_anon_contributions.sql:172#    CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),` ``.
  (A first query for it found nothing because it matched the source spelling
  `'72 hours'`; Postgres renders the interval as `'72:00:00'`. Recorded so the
  next reader does not repeat it.)
* **Controlled test, portava-ci only, labelled as such.** One `DO` block
  attempted two inserts and then raised on every path so nothing could
  persist: a row with `expires_at = created_at + 72h` was **ACCEPTED** (the
  positive control — without it a rejection proves nothing about *this*
  constraint), and a row at `+ 73h` was **REJECTED 23514 … violates check
  constraint "sensing_anon_contributions_ttl_check"**. Row count before and
  after: 0. No user activity was invented; the probe never committed.
* **No writer has written.** 0 rows on both databases. The route exists
  (`` `artifacts/api-server/src/routes/sensingIngest.ts` ``) and its first
  statement refuses without `SENSING_CONTRIBUTOR_PEPPER`, which §14.2 records
  as unconfigured in production.

**Verdict: W, unchanged — but for a different and narrower reason.** The RED
WHEN's second half ("2315 applied and written to") is now half-true: applied,
yes, on both; written to, no. The anon store's short-retention property is no
longer a claim about a migration file; it is a measured constraint that
refuses a 73-hour row on a real database. What still keeps this W is the
first half of the RED WHEN — `intel_observations` keeps 180 days behind
`intel_contribution_retention_enabled`, measured `false` on both databases —
and that "short" for identifiable rows is an owner ruling nobody has made.

### §23.2 S66 — refusable on every surface, refusing on none, measured on both databases

The rule for prohibitions stands: a "must never" is C only when something
refuses it on a DEFAULT deployment. §22 said the flags these paths ride are
seeded FALSE. Now measured rather than read from seed files:

| gate | portava-ci | production |
|---|---|---|
| `discovery_live_rank_enabled` (2850) | `false` | no row → false |
| `layover_live_intersection_enabled` (2851) | `false` | no row → false |
| `map_sensing_projection_enabled` (2350) | no row → false | no row → false |
| `intel_contribution_retention_enabled` | `false` | `false` |

And the input side: `sensing_anon_contributions` holds 0 rows on both, so no
real `unsafe_density` state exists to reach any of the four paths even if a
gate were on.

**Verdict: W, unchanged, and now with the operational half measured.** The
code paths are asserted by tests and the demotion logic is unchanged since
§22. What cannot be manufactured here is the RED WHEN itself — a flag ON in a
database *and* real unsafe state reaching it — because turning a gate on is
an owner act this pass was told not to take, and the state would have to come
from contributions nobody has made. This is the census working, not a lane
falling short; it is recorded so the count of "W a lane should move" is not
inflated by it.

### §23.3 S17 — the deployed origin's last publish FAILED, and the served headers remain unobservable from here

S17 asks for two operator artifacts: the served response headers of the
deployed origin (TLS termination, an HSTS `max-age`) and Supabase's at-rest
attestation. Neither is a diff. What an authorized environment could establish
today, and what it could not:

* **The origin exists and is configured as an autoscale deployment.** The
  Replit workspace's `.replit` declares `deploymentTarget = "autoscale"`, run
  command `pnpm --filter @workspace/api-server run start`, and
  `ALLOWED_ORIGINS = "https://portava.replit.app"` for production. Its own
  comment warns that settings in the Replit UI override this file.
* **The most recent publish of `https://portava.replit.app` is `failed`.**
  Read from Replit's publish status (`deploymentId 86067815-…`). Whether an
  earlier successful deployment is still serving, or nothing is, could not be
  determined: the Replit agent timed out twice on the question and the CI
  proxy refuses the host outright (`CONNECT tunnel failed, 403`). **This is a
  new fact and it bears on every "deployed" claim in this corpus, not only on
  S17.**
* **HSTS is configured, not observed.** `` `artifacts/api-server/src/app.ts:38#app.use(helmet());` ``
  with no options; helmet 8.3.0 applies its default
  `Strict-Transport-Security`. What the origin actually sends cannot be read
  from here, and a configured header on an origin whose last publish failed is
  a statement about a file.
* **The at-rest attestation** is a Supabase artifact this environment has no
  path to.

**Verdict: X, unchanged.** No code change can move it, and the one piece of
evidence gathered points the other way. **Owner question, the single one this
pass raises:** is `https://portava.replit.app` currently serving, and if so
from which deployment? A `curl -sI https://portava.replit.app/` from any
machine outside this proxy answers the header half in one line.

### §23.4 Stale prose that §11/§14 already out-graded

Three sentences in earlier sections read as facts and are not, though the
verdicts they sit under were already restated later in this document (last
statement wins). They are named so nobody re-derives from them:

* §11's S30 row text, "2480 is applied to no database" — 2480 is applied to
  both (`portava-ci` by `ci` 2026-09-09; production by `manual`). S30 is
  already **BC** at §12.
* §14.1's "`2481` absent, correctly" — true of the objects on both databases,
  and the `portava-ci` **ledger row** for 2481 is present on purpose and
  load-bearing (`auditMigrationsVsLive.ts`, "THE PART THAT SURPRISES PEOPLE").
  A pass through this branch misread that row as a false apply and retracted
  the claim in `8fdf94ba9`; it is recorded here so the same misreading is not
  made a third time.
* §21's S26 prose, "applied to no database" — see §23.1.

### §23.5 MOVES NOTHING

S26 W→W, S66 W→W, S17 X→X. The headline is unchanged. What changed is that
two of the three now rest on measurements of both databases and one
controlled test, and the third has acquired a fact that argues *against*
readiness rather than for it.

---

## §24 — 2026-09-26: the final head verified; S79 and S83 re-derived and MOVED; §16.5's step measured a third time; S112 acquired its caller; the completion checklist by blocker class

**LAST-STATEMENT-WINS.** This section supersedes §14.2's reading of S79 and
S83, §22.3's RED WHEN for S112, and §16.5/§18.6/§20.5's reading of what the
next step for S3/S106 is. It moves TWO verdicts and it says exactly why every
other non-C row does not move.

### §24.0 What CI established on `d7358e8f7`, measured rather than summarised

The head carrying §23 and the nine-migration record. Every run was read at the
job level, and cancelled / skipped / passed are kept distinct:

| Run | Outcome |
|---|---|
| CI (pull_request) | **success.** `api-server · node:test suite`: `suites=6220 tests=26030 pass=26030 fail=0 skipped=0 cancelled=0`. typecheck, typecheck:tests, schema-references, enum-literals, writerless-reads, doc-citations, citation-targets, citation-symbols, test-registration (floor 392; 1458 registered) all passed. |
| CI (live DB) (pull_request) | **success.** `schema drift · apply migrations, certify, then audit vs live`: dry run passed, **apply and certify SKIPPED** (nothing pending — the nine went to `portava-ci` by hand under decision A, §23), `audit:schema` **passed**. `live DB · RLS + role/is_official write boundaries`: **RAN**, 28/28 boundary suites passed — on every earlier head of this branch this job was SKIPPED behind the schema-drift failure. `post-media revocation · before-proof, apply, after-proof`: **RAN**, all three proofs passed — likewise previously skipped. `api-server · check:all (7 checks incl. the live_pulse gate)` and `check:security` passed. |
| Unwired checks (probation) | success, on both the push and the pull_request event. |

What this does not say: nothing here reached production (`ajrurzioarfkagpuxfnb`,
still read-only, ledger 469, none of the nine); every feature gate this census
names still reads false or absent on both databases (§23.2).

### §24.1 S79 — live claims are carried into `/compass/ask` and the checker constrains the answer to their band. W → C.

§14.2 held S79 W *"deliberately: an unverified claim is not evidence"*. This
pass verified it, in the order the RED WHEN demands — claims into the context
FIRST, checker over that context SECOND, *"because a checker over an empty
context is vacuous"*:

* The context half. `` `artifacts/api-server/src/routes/compass.ts:2039#liveClaimEvidence = live.evidence;` ``
  — `buildLiveClaimContext` pushes its lines onto the prompt and keeps the
  per-subject band it derived, on the request path, before any answer exists.
* The checker half, on BOTH branches so streamed and non-streamed answers
  cannot drift: `` `artifacts/api-server/src/routes/compass.ts:2217#groundCompassAnswer(venue.message, toolLog, liveClaimEvidence)` ``
  and `` `artifacts/api-server/src/routes/compass.ts:2296#groundCompassAnswer(venue.message, toolLog, liveClaimEvidence)` ``.
  `groundCompassAnswer` merges the tool-log evidence with the context band
  and hands the union to `enforceCompassGroundingEnvelope`.
* The proof is a REGISTERED suite, not a reading: `` `artifacts/api-server/src/test/compassGroundingLiveClaims.test.ts:99#describe("S79 part 1` ``
  (the claim, its §5.1 band and the name the model will write reach the
  context; no contributor, coordinate or cohort count does; an unreadable
  database says UNKNOWN and never widens the band) and
  `` `artifacts/api-server/src/test/compassGroundingLiveClaims.test.ts:174#describe("S79 part 2` ``
  (a flat state over a predicted pattern is REFUSED — *"and this used to
  publish"*; a state about a subject the context knows nothing about is
  refused; a low-confidence pattern cannot become a verified-live sentence),
  plus part 3 (honest hedged prose passes) and the fail-weak fold (context can
  only tighten the checker). Run on this head: 27/27 across this file and
  S83's, and inside CI's 26030.

**What C does not mean here.** The read is gated:
`` `artifacts/api-server/src/lib/liveClaimRead.ts:312#if (!(await isFlagEnabled(sc, "intel_live_label_crowd"))) return false;` ``
and three sibling flags. Where they are off — every deployment — the context
says *no current evidence* and the checker refuses every state claim, which is
the safe direction and is what the tests pin. The row's claim is about the
tree and the tree satisfies it; production REALISATION of a grounded live
answer waits on those flags and on data, and is not what this verdict says.

### §24.2 S83 — `TripWorldContext` carries the five named parts. W → C.

The row was scored W because `CompassTripContext` was *"trip grounding only:
no world state, no opportunities, no disruptions, no sessions"*. Re-derived:

* The five parts are a closed list the module exports and the test pins by
  value: `` `artifacts/api-server/src/compass/CompassTripContext.ts:253#export const TRIP_WORLD_PARTS = ["world_state", "opportunities", "disruptions", "sessions", "crew"] as const;` ``.
* The projection is built from their EXISTING owners and computes nothing of
  its own: `` `artifacts/api-server/src/compass/CompassTripContext.ts:349#export async function buildTripWorldContext(` ``
  takes the kernel this turn already assembled and the opportunity projection
  the ranker was handed, and reads disruptions, the viewer's open
  `ExperienceSession` and the crew on the trip itself.
* It is on the request path, handed the same kernel and the same admitted
  opportunities the prompt gets, so the trip world cannot show a different
  world from the ranker: `` `artifacts/api-server/src/routes/compass.ts:2121#const tripWorld = await buildTripWorldContext(sc, user.id, {` ``.
* The suite: `` `artifacts/api-server/src/test/sensingConsumersTripWorld.test.ts:88#describe("S83 — the projection carries all five named parts"` ``
  — builds all five from a stub client that FILTERS per table, asserts a
  closed session is not an open one, that the disruption claim types are the
  ones that say a planned thing may not happen and exclude `crowd.level`, and
  (second describe) that an unreadable source is reported UNAVAILABLE rather
  than as an empty part.

S54 (`ExperienceSession`) is BC since §6.6, so both conjuncts of the RED WHEN
hold. **Read the limit:** the five-part proof runs against a stub client; what
it proves is the projection's SHAPE and its honesty rule, and the route read
proves the wiring. No live-database run of `/compass/ask` was taken here.

### §24.3 S3 · S106 — §16.5's step, measured a THIRD time: the audience is a MEMBERSHIP, not only a rung. MOVES NOTHING.

§16.5 named the fused read as *"the cheapest remaining move in this census"*.
§18 measured it once and found a coordinate leak; §20 settled the class
question. This pass started to take the step — a production consumer calling
`presenceFusion.resolve` with its own audience rung — and asked P24's question
first. The answer is that the step is STILL unsafe, for a reason neither §18
nor §20 examined, and it would also be wrong on the merits.

**The measurement.** Retention is keyed `(source, subject)` and carries no
scope: `` `${RETENTION_KEY_SEP}${estimate.subjectKey}` `` (line 735 of `store.ts` as it stood at `2387bc306`; §25 changed it).
The subject is the ACCOUNT for all three fusable sources —
`` `artifacts/api-server/src/lib/locateFriendsSession.ts:915#subjectKey: memberId,` ``,
`` `artifacts/api-server/src/domain/trips/services/TripCrewLocationService.ts:170#subjectKey: raw.userId,` ``,
and `circlePresenceEstimate` uses `profile.userId` — across every session,
trip and circle that person is in. `resolve` selects on linkage
(`` `artifacts/api-server/src/presence/fusion/store.ts:808#if (hit.linkage !== "account_scoped") continue;` ``),
class (`` `if (!sameConsentClass(hit.source, forSource)) continue;` `` (line 619 of `store.ts` at `2387bc306`; §25 moved it)),
expiry, and then NEWEST WINS
(`` `if (best === null || (hit.observedAtMs as number) > (best.observedAtMs as number)) best = hit;` `` (line 622 of `store.ts` at `2387bc306`; §25 replaced it)).
Nothing in that loop, and nothing a consumer can pass, says whether the asking
viewer is inside the OTHER source's audience for this subject. §18.4's
`audienceCeiling` is a PRECISION — the rung the viewer holds — and a rung
bounds how much of a fact is served, not whether the viewer was ever in the
room where the fact was shared.

**Both directions, on the only same-class pair that exists** (`circle_presence`
and `locate_friends_session` are `social`; the trip crew is alone in its class
and the map is `source_scoped`):

| Direction | What the fused read would hand over | Whose consent that is under |
|---|---|---|
| circle → locate surface | The circle's `state` (`recent` / `last_known`), its freshness, and its `evidenceTypes` — `` `artifacts/api-server/src/lib/circleResponseShaper.ts:228#evidence: [checkedIn ? "user_checkin" : "server_sync"],` `` — re-minted at the session viewer's rung; `#forAudience` carries evidence through untouched (`` `artifacts/api-server/src/presence/fusion/store.ts:899#evidenceTypes: best.evidenceTypes,` ``). | The circle's visibility mode, granted to CIRCLE MEMBERS. A locate-session member is not necessarily one. "A checked in somewhere 20 s ago" is feature-usage metadata the subject gave the circle. |
| locate → circle surface | A `live` state with a seconds-old `observedAt` (a circle claim is never live), position nulled below `precise`. | The session's grant, given to SESSION MEMBERS. A circle member not in the session learns the subject is actively sharing location right now. |

Neither is a coordinate. Both are disclosures the subject scoped to one
audience, served to another, and §20.1's ruling — *"Preserve source-specific
consent, audience, expiry, and revocation checks even within a class"* — names
audience explicitly. The rung is one of the checks; it is not the audience.

**And the step would be wrong on the merits even if it were safe.** A circle
row is a STANDING self-assertion whose `observedAt` moves whenever the person
touches it; it carries no point (`circleResponseShaper` admits `point: null`).
Under newest-wins a circle assertion refreshed 20 s ago outranks a live
sighting 40 s old, so a wired locate surface would DOWNGRADE a live, precise
position to a coordinate-less `recent` for as long as the circle row stays
fresher. The newest observation is not the best observation once sources carry
different evidence classes, and `resolve` does not know that.

**So the step is not taken, and this is the fifth instance of §18.7's class** —
*"what is inert, and what happens on the day someone wires it."* The four
writers still admit through the store (§16.2 stands); zero cross-source
readers, still, and now with the reason stated in full.

**RED WHEN, restated with the missing conjunct.** §16.5's three conjuncts and
§18.6's audience conjunct stand, AND the fused read must be limited to
estimates whose source-audience for that subject the asking viewer
demonstrably holds — either (A) because the admitted estimate carries its
CONSENT SCOPE (`{ kind: "locate_session" | "circle" | "trip_crew", id }`) and
`read` / `resolve` take the viewer's scopes and select only within them, with
retention then per (source, subject, scope) and a ranking that prefers a live
sighting to a standing assertion; or (B) because the owner rules that for S3
and S106 *"reads through it"* is satisfied by each surface reading its own
source back through the store at the viewer's rung, and that CROSS-SOURCE
fusion is refused by design rather than wired. **WHO**: the owner, for A or B.
A changes the store's contract (§18.4 as recorded, and the ruling §20 built on
it); B narrows the census's own §16 reading of the spec, and this section
does not do that on its own authority. The store, the tests and the four
admitting surfaces are untouched by this pass.

**One owner decision, prepared:** A or B above. Cost of A: a claim field, two
read signatures, a ranking rule, retention keyed by scope (which is what
`locateFriendsSession.ts:884` argued against and would now be argued for on
consent grounds), and the four admit sites supplying their scope — a lane's
day, no migration. Cost of B: no code; S3/S106 become a `read`-based wiring
per surface and move on a lane's report plus a test that an ungranted viewer
is served nothing. Neither is chosen here.

### §24.4 S112 — the caller exists; the row stays W on the flag and on a provenance fact measured here

§22.3: *"S112 RED WHEN — a production (non-test) caller invokes
sessionRevocationReach, AND the memory_projection path it depends on is
enabled. WHO: a lane for the caller, then the flag."* The lane's half is done.

**Where the caller had to be.** There is one production revocation of
canonical intel evidence — account deletion, through `erase_intel_for_actor`
— and the anonymous path's `purge_sensing_contributions_for_token()` has no
route and no caller. So the reach runs inside the deletion, BEFORE the erase
removes the observations the question is keyed on:
`` `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1310#{ name: "sensing_revocation_reach", subject: "sensing lineage reach — sessions resting on the erased evidence" },` ``,
through the service's one pager, calling
`` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:141#export async function enumerateSensingRevocationReach(` ``,
which is now `sessionRevocationReach`'s first non-test importer.

**What the caller honestly cannot know, and says.** The reach module wants the
snapshot ids the erased observations fed. `intel_state_snapshots` records
`` `artifacts/api-server/src/migrations/2130_intel_storage.sql:296#source_count    integer NOT NULL DEFAULT 0,` ``
and `distinct_actors` and NO input provenance; adding an observation→snapshot
link would be a standing reverse path towards contributors, which §20 and spec
§17 forbid for the anonymous store. So the enumeration is at SUBJECT
granularity and over-inclusive by construction: the account's contributor
identities (account id plus one token per live epoch, via 3310's
`intel_contributor_tokens_for_actor`, the way the evidence-ownership gate
reads them) → the subjects its observations name → every snapshot of those
subjects, treated as the revoked claim refs → every OTHER account's
`ExperienceSession` on those subjects, one envelope per session id. The
departing account's own sessions are excluded and counted, because the
deletion handles them and counting them would inflate the figure. When in
doubt, reach: a recomputation owner told "may rest on erased evidence" can
recompute; one told "unaffected" wrongly cannot recover.

**The memory half is empty for a reason that is a fact about the tree.** The
only record carrying `provenance_json.claim_refs` is the S92 bridge's
`NormalizedEvidence`, and it is never persisted:
`` `artifacts/api-server/src/lib/memoryProjectionScheduler.ts:101#const verdict = sessionMemoryEligibility(ownerId, read.session.envelope, nowMs);` ``
returns a verdict, and the projection pass goes through
`` `artifacts/api-server/src/lib/memoryProjectionScheduler.ts:132#const { data: projData, error: projErr } = await db.rpc("project_all_memory", { p_enforce_flag: true });` ``,
which reads no claim_refs. There is no store to enumerate, so the outcome says
`memoryStore: "none_persisted"` rather than reporting an empty list as
"nothing reached". *(Superseded by §27.1: the store now exists, and the
outcome says `persisted` or `column_absent` —
`` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:274#  let memoryStore: "persisted" | "column_absent" = "persisted";` ``.)*

**Fail-closed, and shown to be.** Any unreadable precondition throws, the
deletion STEP fails and warns, and the erase still runs. Seven cases in
`` `artifacts/api-server/src/test/accountDeletionSensingRevocationReach.test.ts:240#describe("S112 — the reach is enumerated at subject granularity, before the erase"` ``
and `` `artifacts/api-server/src/test/accountDeletionSensingRevocationReach.test.ts:343#describe("S112 — the account-deletion run is the production caller"` ``,
registered and run; three mutations, each reverted: moving the step after the
erase reds 1 of 7; no longer excluding the account's own sessions reds 3;
answering "reached nothing" on a failed read reds 2. The nine deletion suites
that already existed (86 cases, including the fail-open guard and the §9.1
import tripwire) pass unchanged.

**S112 stays W.** RED WHEN, restated: `memory_projection` is enabled on the
database being measured (the owner), AND the bridge's `provenance_json` is
persisted somewhere the reach can read (a lane, behind the flag — until then
the memory stage cannot be enumerated even with the flag on, and the caller
says so). **WHO**: the owner, then a lane.

### §24.5 The completion checklist — twenty-two non-C rows, each with the one thing that moves it and who holds it

Denominator 127, unchanged. 105 C · 19 W · 2 N · 1 X. Every non-C row is
listed; none is excluded, deferred or folded into another.

| Class | Rows | Exactly what moves the row | Who |
|---|---|---|---|
| OWNER RULING — the 3002 cutover to production | S19 · S97 · S111 · S118 | `3002 → 3003 → 3110 → 3310` applied to production **in the same cutover as this branch's `IntelCaptureService`** (§14.8: neither may go first). All four are applied and certified on `portava-ci`; production holds none. | the owner (production apply), with the integration owner |
| OWNER RULING — consent scope | S39 · S24 | `surface` added to `SENSING_ANON_GRANTED_SCOPES` (§21.2, a separate act from #9's flag), THEN a lane wires a publisher through `publishThroughDifferencingGate` and a zone identity into the conversation (§21.4). | the owner, then a lane |
| OWNER RULING — a flag | S49 | `discovery_candidate_projection_enabled` flipped where it is measured; the §24 pass and the store are built and run (§14.2). | the owner |
| OWNER RULING — a flag | S92 | `memory_projection` enabled where it is measured (§22.3). | the owner |
| OWNER RULING — a flag, then a lane | S112 | §24.4: the flag, then the bridge's provenance persisted. | the owner, then a lane |
| OWNER RULING — a design | S3 · S106 | §24.3: option A (consent scope in the estimate) or B (single-source read-back is "reads through"). | the owner, then a lane |
| OPERATOR ARTIFACT | S18 · S32 | `SENSING_CONTRIBUTOR_PEPPER` configured in production; the route's first statement refuses without it (§14.2). | ops |
| OPERATOR ARTIFACT | S17 | The served headers of `https://portava.replit.app` (whose last publish reads `failed`, §23.3) and Supabase's at-rest attestation. One `curl -sI` from outside this proxy answers the header half. | the operator |
| CLIENT BUILD | S28 · S29 (N) · S21 · S42 · S51 · S52 | A `travel-buddy-standalone` capture module producing the nine features under a separate microphone permission (S28/S29); S21's on-device reduction; S42/S51/S52 are waiting on exactly that input, and S42's `motionEnergy` ordinal meaning is additionally an owner decision (§14.2). No lane in this wave owns that tree. | a commissioned client build |
| LAUNCH-CAPPED — the census working | S26 · S66 | Real contributions reaching a live database with the relevant gate ON (§23.1, §23.2). Both are refusable on every surface and refusing on none, and there is nothing to refuse. | nobody, deliberately |

Nine of the twenty-two need no application code at all (S19 S97 S111 S118
S18 S32 S49 S92 S17). Six are a client build. Two are the world being empty.
Five are an owner design or consent act with a lane behind it.

### §24.6 Headline — restated from the rows

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **105** |
| BUILT-BUT-WRONG | **19** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **124 / 127 = 97.6 %** |
| **CORRECT%** (raw) = C/127 | **105 / 127 = 82.7 %** |
| **of-built** = C/(C+W) | **105 / 124 = 84.7 %** |

### Rows that move

| Row | Was | Now | Why |
|---|---|---|---|
| S79 live-claim grounding on /compass/ask | W | **C** | §24.1 — claims into the context first, the checker over that band second, on both answer branches; 27 registered cases, in CI's 26030. Gated by four `intel_*` flags in production; the gate's off-state is the safe one and is what the tests pin. |
| S83 TripWorldContext carries the five named parts | W | **C** | §24.2 — `TRIP_WORLD_PARTS` closed and pinned; built from existing owners on the request path with the same kernel and admitted opportunities the ranker gets; unavailable is never reported as empty. Shape proven against a stub client; wiring proven by the route. |

### Rows that explicitly DO NOT move

S3 S106 (§24.3 — the step is consent-unsafe as specified and needs a ruling),
S112 (§24.4 — the flag, then persisted provenance), and the nineteen others
§24.5 places by class. `check:census-integrity` over this document reads
C=105 W=19 N=2 X=1, which is what the top headline now states.

## §25 — 2026-09-26: OWNER DECISION A taken — consent scopes carried through fusion and reads; the competition rule defined; revocation wired and proven; S3 and S106 re-derived and MOVED

The owner ruled on §24.3's question: *"pursue option A: preserve and enforce
source-specific consent and audience restrictions throughout fusion and reads.
Define how observations of different quality and freshness compete. Test
cross-audience denial and revocation. Do not choose single-source read-back
merely to count the requirement complete."* This section records what was
built, cites the line for each claim, states what turned each proof red, and
re-derives the two rows against the RED WHEN §24.3 restated — not against a
weaker one.

### §25.0 The mechanism — a scope on every claim, a scope on every read

| §24.3 named this | Now | Where |
|---|---|---|
| "the admitted estimate carries its CONSENT SCOPE (`{ kind, id }`)" | Four kinds, closed: `locate_session`, `circle`, `trip_crew`, `map_public`. Each source's contract declares the ONE kind its claims may carry. | `` `artifacts/api-server/src/presence/fusion/sources.ts:107#export const PRESENCE_CONSENT_SCOPE_KINDS = [` ``; `` `artifacts/api-server/src/presence/fusion/sources.ts:160#readonly consentScopeKind: PresenceConsentScopeKind;` `` |
| a claim without a scope | Refused `no_scope`; a scope of another source's kind refused `scope_mismatch` — a session position cannot be relabelled a circle one. | `` `artifacts/api-server/src/presence/fusion/store.ts:655#if (!isPresenceConsentScope(claim.scope)) return { ok: false, refusal: "no_scope" };` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:657#return { ok: false, refusal: "scope_mismatch" };` `` |
| "retention then per (source, subject, scope)" | The retention key is (source, scope key, subject); the same human seen by two sessions is two estimates with two audiences. The estimate carries its scope, frozen. | `` `artifacts/api-server/src/presence/fusion/store.ts:600#function retentionKey(` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:389#this.scope = Object.freeze({ kind: init.scope.kind, id: init.scope.id });` `` |
| "`read` / `resolve` take the viewer's scopes and select only within them" | `PresenceAudience { ceiling, scopes }` replaces the bare ceiling on both reads; candidates are looked up ONLY through the audience's scopes of each source's kind, then ranked. A missing, malformed or unreadable scope unlocks nothing. | `` `artifacts/api-server/src/presence/fusion/store.ts:224#export interface PresenceAudience {` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:754#for (const scope of audienceScopes(audience, contract.consentScopeKind)) {` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:805#for (const scope of audienceScopes(audience, contract.consentScopeKind)) {` `` |
| "a ranking that prefers a live sighting to a standing assertion" | `competePresence` — §25.3. | `` `artifacts/api-server/src/presence/fusion/store.ts:574#export function competePresence(` `` |
| revocation | `revokeScope`, `revokeSubjectInScope`, `revokeSubject`, `revokeScopeKind`, each returning what it dropped — §25.4. | `` `artifacts/api-server/src/presence/fusion/store.ts:934#revokeScope(scope: PresenceConsentScope): number {` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:940#revokeSubjectInScope(subjectKey: string, scope: PresenceConsentScope): number {` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:955#revokeScopeKind(kind: PresenceConsentScopeKind): number {` `` |

### §25.1 The four admit sites name their scope

| Source | Scope | Line |
|---|---|---|
| `locate_friends_session` | `{ locate_session, sessionId }` — `ProjectMemberInput` gains `sessionId`; the session IS the consent. | `` `artifacts/api-server/src/lib/locateFriendsSession.ts:917#scope: locateSessionScope(sessionId),` `` |
| `circle_presence` | `{ circle, "trip:<id>" \| "event:<id>" }` — `circlePresenceEstimate` and `shapePresence` take the context; both route call sites pass the one they already had. | `` `artifacts/api-server/src/lib/circleResponseShaper.ts:211#scope: circleConsentScope(context.type, context.id),` ``; `` `artifacts/api-server/src/presence/fusion/sources.ts:147#export function circleConsentScope(` `` |
| `trip_crew_location_sessions` | `{ trip_crew, tripId }` — `admitCrewPresence` takes the trip; `getCrewMap` passes it. The per-viewer `allowed_member_ids` grant stays a CEILING, folded at admit. | `` `artifacts/api-server/src/domain/trips/services/TripCrewLocationService.ts:172#scope: { kind: "trip_crew", id: tripId },` `` |
| `map_social_presence` | `{ map_public, kind }` — one per map kind. Source-scoped subjects are never fused, so this scope makes the claim well-formed and revocable rather than unlocking a cross-source read. | `` `artifacts/api-server/src/lib/mapAggregation.ts:561#scope: mapPublicScope(kind),` ``; `` `artifacts/api-server/src/presence/fusion/sources.ts:294#export function mapPublicScope(` `` |

§16.2's count stands: four writers, all through `admit`, and a fifth admit
site cannot name a scope kind the register does not contain — the union is
closed and the contract field is typed to it.

### §25.2 The fused production consumer — §16.5's three conjuncts, met

§16.5: *"a production consumer calls `presenceFusion.resolve` for at least one
surface, that surface's output is derived from the fused estimate rather than
from one source's own admission, and a test asserts the resolver is reached
from the surface rather than from a test."* Plus §18.6's audience conjunct and
§24.3's membership conjunct.

| Conjunct | Met by |
|---|---|
| a production consumer calls `resolve` | `fuseMemberView`, called by `readSessionForViewer` for every member of a Locate session: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1086#const fused = presenceFusion.resolve(memberId, "locate_friends_session", audience, nowMs);` ``; `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1489#return fuseMemberView(own, id, sessionId, { ceiling: sessionCeiling, scopes }, nowMs);` `` |
| the surface's output is derived from the fused estimate | When the winner is another source, the `MemberView` is rendered FROM it — rung, §10 state, age, `live`, and a new `fusedFrom` field naming the source: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1118#fusedFrom: fused.source,` ``. When the winner is this session's own entry, the current projection answers, never the store's retained copy: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1088#if (fused.source === "locate_friends_session") {` ``. |
| a test asserts the resolver is reached from the surface | `` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:672#describe("E. readSessionForViewer fuses a Circle estimate only through Circle's own guard, per member"` `` — the first case reads through the real `readSessionForViewer` with a fake database and a fake guard and asserts `fusedFrom: "circle_presence"`; deleting the `fuseMemberView` call reds two cases (§25.4). |
| §18.6 — the viewer's rung | The audience ceiling is the SESSION's ceiling, folded with the estimate's own bound; both only tighten. |
| §24.3 — the viewer's MEMBERSHIP in the other source's audience | The circle scope is granted PER MEMBER, PER READ, only when Circle's own `canViewCirclePresenceBatch` allows THIS viewer to see THAT member in THAT context — kill switch, both memberships, bans, blocks, global and per-context pause, consent version, visibility mode — AND the row it read admits through `circlePresenceEstimate` now: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1021#circlePresenceBatch: canViewCirclePresenceBatch,` ``; `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1058#return fresh === null ? null : circleConsentScope(circle.type, circle.id);` ``. A guard that throws or answers `unavailable` grants nobody anything: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1466#circleAccess = await deps.circlePresenceBatch(db, viewerId, otherIds, circle.type, circle.id);` ``. Gate (5) still governs: with the §24 policy unreadable the fused step is not taken at all: `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1462#const circle = zones === null ? null : circleContextOf(session);` ``. |

**What that guard-driven design buys, stated because it is the P24 answer to
the obvious objection.** The fusion store is process-local (§18.2's design
decision, unchanged). A pause handled by another server instance revokes THAT
instance's copy and not this one's, and a copy lives up to 60 minutes. So the
fused read does not trust a retained circle estimate: it re-derives from the
row Circle's guard just read and admits it fresh under the scope, and a
retained copy with no current row behind it is NOT served — `` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:733#test("MULTI-PROCESS: a retained copy with no current row behind it is NOT served` ``.
The in-store `revoke*` calls are defence in depth for the instance that
handled the revocation. This is what makes the read correct across instances,
and it is why "the store was revoked" is not the whole of §25.4's proof.

**What is deliberately NOT wired, and why it does not bear on the rows.** The
only legal same-class pairing is `circle_presence` ↔ `locate_friends_session`
(§20: the crew is alone in `trip_crew`; the map is `source_scoped` and never
fuses). The Locate surface now fuses the circle's assertion; the Circle surface
does not fuse a Locate position. It could, consent-safely, under the same
scope rule — but a circle card has a `venue` ceiling, so all a session position
could add to it is a `live` state with no coordinate, for a viewer who is in
the session and can already see the position there. The rows ask for one
model and one derivation that every surface reads through, not for every
pairing to be wired in both directions.

### §25.3 Competition — how observations of different quality and freshness compete

§24.3 measured the previous rule — newest `observedAt` wins — as wrong on the
merits: a circle assertion refreshed 20 s ago outranked a live sighting 40 s
old and would have DOWNGRADED a live precise position to a coordinate-less
`recent`. The rule is now one exported function, ordered:

| # | Criterion | Why in this position | Line |
|---|---|---|---|
| 1 | LIVE beats not-live | A current position is not history however fresh the history is (§20). | `` `artifacts/api-server/src/presence/fusion/store.ts:581#if (liveA !== liveB) return liveB - liveA;` `` |
| 2 | §10 state strength: `precise` > `nearby` > `relayed` > `recent` > `last_known` > `inferred` = `predicted` > `unknown` | Above recency on purpose: a `recent` observation four minutes old outranks a `last_known` assertion one minute old, because the second source is saying it does not know. | `` `artifacts/api-server/src/presence/fusion/store.ts:562#export const PRESENCE_STATE_STRENGTH` ``; `` `artifacts/api-server/src/presence/fusion/store.ts:584#if (sa !== sb) return sb - sa;` `` |
| 3 | newest `observedAt`; untimed loses to any timed | Same strength: recency decides. | — |
| 4 | higher confidence | Same clock: the better evidence. | — |
| 5 | register order, then scope key | A total order — the answer is a function of the retained set, not of insertion order. | — |

The §24.3 scenario now resolves to the live sighting — `` `artifacts/api-server/src/test/presenceFusionStore.test.ts:231#test("one subject seen by two SAME-CLASS sources resolves to the CURRENT position` `` — and
the case that ISOLATES rule 1 from rule 2 (a live `nearby` beating a stale
`precise`, and losing to it while both are live) is `` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:487#describe("D. how observations of different quality and freshness compete"` ``. Both were seen
red: deleting rule 1 reds 2 cases, deleting rule 2 reds 3.

### §25.4 Cross-audience denial and revocation — the proofs, and what turned them red

**Denial** (`` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:181#describe("B. a viewer reaches an estimate only through the scope it was admitted under"` ``): session B's member does not see session A's precise
position and gets B's `zone` entry instead; no scopes serves nothing (existence
withheld, not just the point); a scope with the right id and the wrong kind, or
the right kind and the wrong id, or no id at all, unlocks nothing; a circle
scope for trip Y does not reach trip X's estimate; holding only the circle
scope reaches the circle estimate and NOT the session positions; the audience
ceiling still narrows what a scope unlocks. **Admission** (`` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:114#describe("A. a claim without a consent scope is not admitted"` ``): no
scope, empty scope, malformed scope → `no_scope`; every source × every other
kind → `scope_mismatch`, measured over the register rather than listed.

**Revocation** (`` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:291#describe("C. revocation drops exactly what was consented, and reports it"` ``, `` `artifacts/api-server/src/test/presenceFusionConsent.test.ts:418#describe("C. the production revocation points reach the store"` ``): each of the four store operations drops
exactly what it names and reports the count; a second revoke reports 0; a
malformed request drops nothing; re-admission after revocation is admitted (a
revoke is not a ban). The production points:

| Consent ends when | Store half | Line |
|---|---|---|
| a member leaves a Locate session | `revokeSubjectInScope(user, {locate_session, session})` FIRST — before any row is read or written, even when the membership row is unreadable — and the count is returned. | `` `artifacts/api-server/src/lib/locateFriendsSession.ts:1544#const revokedEstimates = presenceFusion.revokeSubjectInScope(userId, locateSessionScope(sessionId));` `` |
| a member stops a crew live share | `revokeSubjectInScope(user, {trip_crew, trip})` before the row is closed; count returned. | `` `artifacts/api-server/src/domain/trips/services/TripCrewLiveShareService.ts:181#const revokedEstimates = presenceFusion.revokeSubjectInScope(userId, { kind: "trip_crew", id: tripId });` `` |
| a member pauses one Circle context / pauses all / the session-end pause | `revokeCirclePresence` / `revokeAllCirclePresence` — helpers on the shaper, one line per handler. | `` `artifacts/api-server/src/routes/circle.ts:1337#revokeCirclePresence(user.id, type, id);` ``; `` `artifacts/api-server/src/lib/circleResponseShaper.ts:66#export function revokeCirclePresence(` `` |
| the sweep deletes an expired row, or a trip or event ends | per row / `revokeCircleContext` per ended context | `` `artifacts/api-server/src/routes/circle.ts:2225#for (const tid of endedTripIds) revokeCircleContext("trip", tid);` `` |
| an admin disables a context, or engages the kill switch | `revokeCircleContext` / `revokeEveryCirclePresence` | `` `artifacts/api-server/src/routes/circle.ts:2146#if (enabled) revokeEveryCirclePresence();` `` |
| an account is deleted | `revokeSubject(user)` — every source, every scope; logged, deliberately NOT a receipt count (one process's cache is not a durable deletion). | `` `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1449#{ revokedPresenceEstimates: presenceFusion.revokeSubject(userId) },` `` |

**Mutation results, measured on the suite of 45** (each mutation applied,
run, and reverted; the file was diffed clean afterwards):

| Mutation | Red cases |
|---|---|
| `admit` skips the `scope_mismatch` check | 1 |
| `resolve` ignores the scope key (finds by source + subject) | 5 |
| `revokeSubjectInScope` is a no-op returning 1 | 6 |
| `competePresence` drops live-first | 2 |
| `competePresence` drops state strength | 3 |
| `leaveSession` does not revoke | 2 |
| `stopLiveShare` does not revoke | 1 |
| `circleScopeFor` ignores `allowed` | 2 |
| `circleScopeFor` grants without a fresh admission | 2 |
| the guard's throw is not caught | 1 |
| `readSessionForViewer` never fuses | 2 |
| the fused read ignores an unreadable §24 policy | 1 |
| `fuseMemberView` serves the store's copy of the session's own source | 2 |
| `audienceScopes` stops filtering by kind | **0** — equivalent: the retention key already carries the kind, so a wrong-kind scope builds a key nothing holds. The filter stays as the stated intent; the property is proven by the "wrong kind, right id" case above, which the scope-key mutation reds. |
| the explicit `precise_live` skip in `circleScopeFor` is deleted | **0** — equivalent: `VISIBILITY_MODE_CEILING` has no such rung and the fold lands on `none`, so the store refuses. The skip stays so the route and the fused read agree by reading. |

Two equivalent mutants are reported rather than hidden; neither is a gap in
the property, both are a second line saying what a first line already enforces.

### §25.5 S3 and S106 re-derived. W → C.

**S3 RED WHEN** (§14.2, §15.3, unchanged): *"one `PresenceEstimate` store and
fusion layer exists behind the ladder and all four of `circle_presence`,
`trip_crew_location_sessions`, `locateFriendsSession` and the map's
`social_zone`/`buddy_zone`/`crew_member` kinds read through it — proven by a
test that a second presence write path is unrepresentable, not by the store's
existence."* §16 established the store, the four writers and the
unrepresentability proof, and held the row on the one missing thing: *"four
writers, no cross-source reader."* §16.5 made that one step; §18 and §24.3
found the step unsafe as specified and restated it with the audience and
membership conjuncts. Every conjunct is now met by a cited line and a test
that has been seen red: the scope on every claim (§25.0, §25.1), the read that
selects within the viewer's scopes (§25.0), the competition rule (§25.3), the
one production consumer deriving its output from the fused estimate through
the other source's own consent guard (§25.2), and revocation that produces
the effect at every point consent ends (§25.4). **S3 → C.**

**S106 RED WHEN S3 does**, with the class distinction §17 asks for: §20's
ruling (distinct classes may not fuse) is enforced at selection, and §25 adds
the audience distinction WITHIN a class that §20.1 asked to be preserved.
**S106 → C.**

**P24 — exactly what turns these red, and the two ways they are capped.**
(1) A fifth presence source, or a reader that reaches the map without the
audience's scopes: the union and the read signatures are closed types, and the
scope-key mutation reds five cases. (2) DEPLOYMENT-CAPPED, like S79 and S83:
the fused consumer sits behind `locate_friends_enabled` (census-map M7: FALSE
in production) and Circle's kill switch; on this branch it is implemented and
CI-verified, and it is not production-realised until the branch is merged,
deployed and that flag is on. (3) Another server instance's retained copy
outlives a revoke by up to the 60-minute TTL — bounded for the fused read by
the guard-and-row re-derivation (§25.2), and stated as the store's contract
for any FUTURE `read()` caller that skips it: today no production caller does.

### §25.6 The completion checklist — twenty non-C rows

Denominator 127, unchanged. 107 C · 17 W · 2 N · 1 X. Every non-C row is
listed; none is excluded, deferred or folded into another.

| Class | Rows | Exactly what moves the row | Who |
|---|---|---|---|
| OWNER RULING — the 3002 cutover to production | S19 · S97 · S111 · S118 | `3002 → 3003 → 3110 → 3310` applied to production **in the same cutover as this branch's `IntelCaptureService`** (§14.8: neither may go first). All four are applied and certified on `portava-ci`; production holds none. | the owner (production apply), with the integration owner |
| OWNER RULING — consent scope | S39 · S24 | `surface` added to `SENSING_ANON_GRANTED_SCOPES` (§21.2, a separate act from #9's flag), THEN a lane wires a publisher through `publishThroughDifferencingGate` and a zone identity into the conversation (§21.4). | the owner, then a lane |
| OWNER RULING — a flag | S49 | `discovery_candidate_projection_enabled` flipped where it is measured; the §24 pass and the store are built and run (§14.2). | the owner |
| OWNER RULING — a flag | S92 | `memory_projection` enabled where it is measured (§22.3). | the owner |
| OWNER RULING — a flag, then a lane | S112 | §24.4: the flag, then the bridge's provenance persisted. | the owner, then a lane |
| OPERATOR ARTIFACT | S18 · S32 | `SENSING_CONTRIBUTOR_PEPPER` configured in production; the route's first statement refuses without it (§14.2). | ops |
| OPERATOR ARTIFACT | S17 | The served headers of `https://portava.replit.app` (whose last publish reads `failed`, §23.3) and Supabase's at-rest attestation. One `curl -sI` from outside this proxy answers the header half. | the operator |
| CLIENT BUILD | S28 · S29 (N) · S21 · S42 · S51 · S52 | A `travel-buddy-standalone` capture module producing the nine features under a separate microphone permission (S28/S29); S21's on-device reduction; S42/S51/S52 are waiting on exactly that input, and S42's `motionEnergy` ordinal meaning is additionally an owner decision (§14.2). No lane in this wave owns that tree. | a commissioned client build |
| LAUNCH-CAPPED — the census working | S26 · S66 | Real contributions reaching a live database with the relevant gate ON (§23.1, §23.2). Both are refusable on every surface and refusing on none, and there is nothing to refuse. | nobody, deliberately |

Nine of the twenty need no application code at all (S19 S97 S111 S118 S18
S32 S49 S92 S17). Six are a client build. Two are the world being empty.
Three are an owner consent act or flag with a lane behind it.

### §25.7 Headline — restated from the rows

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **107** |
| BUILT-BUT-WRONG | **17** |
| NOT-BUILT | **2** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **124 / 127 = 97.6 %** |
| **CORRECT%** (raw) = C/127 | **107 / 127 = 84.3 %** |
| **of-built** = C/(C+W) | **107 / 124 = 86.3 %** |

### Rows that move

| Row | Was | Now | Why |
|---|---|---|---|
| S3 No second social presence model | W | **C** | §25 — one store, four writers through `admit`, one fused production reader that selects within the viewer's consent scopes and derives its output from the winner; the competition rule replaces newest-wins; revocation produces the effect at every point consent ends; every proof seen red. Deployment-capped behind `locate_friends_enabled`, whose off-state is the safe one. |
| S106 Shared platform Presence architecture keeping private device / aggregate intelligence / social / trip crew / buddy / public discovery classes distinct | W | **C** | §25 — §20's class boundary at selection plus §25's audience boundary within a class: two consents of the same kind, given to different people, are two estimates with two audiences and never one answer. Capped as S3. |

### Rows that explicitly DO NOT move

The twenty rows §25.6 places by class. `check:census-integrity` over this
document reads C=107 W=17 N=2 X=1, which is what the top headline now states.

---

## §26 — 2026-09-26: the provenance S112 lacked, the client build the six client rows waited on, the publisher and the turn's zone S39/S24 waited on; what moves and what is held, each with its cap stated

Written under the owner's instruction of this date: *"Work through all 22
remaining requirements. Separate implementation work from activation
approvals: an off flag does not prevent you from completing and testing the
code behind it. … Report implementation completion and production
verification separately."* Every claim below cites the line, names what
turned its proof red, and says which of the three states it is in:
**implemented and CI-verified on this branch**, **applied and verified on
`portava-ci`**, or **realised in production** — the last of which nothing in
this section is. The denominator is 127 and no row is excluded.

### §26.0 What changed on the databases — portava-ci only, under decision A

Two migrations were applied to `portava-ci` and none to production, the
runner's way (its own `classifyMigration` / `checksumOf` /
`buildApplyStatement`, byte-exact statement, comments intact, `body === file`
asserted before sending; the second 2026-09-26 entry of `docs/migrations.md`):

| File | portava-ci | production | Verified from the catalog |
|---|---|---|---|
| `` `artifacts/api-server/src/migrations/3311_intel_snapshot_input_provenance.sql:52#  ADD COLUMN IF NOT EXISTS input_observation_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];` `` | applied 09:36:48 | absent | `_uuid NOT NULL DEFAULT '{}'` on both snapshot tables, both GIN indexes, both comments; the anonymous store still has **zero** `%observation%` columns |
| `` `artifacts/api-server/src/migrations/3312_sensing_anon_contribution_features.sql:44#  ADD COLUMN IF NOT EXISTS motion_energy_centi   smallint,` `` | applied 09:37:49 | absent | fifteen nullable feature columns, three CHECKs, 0 foreign keys; five negative controls refused (`_ranges`, `_enums`, `` `artifacts/api-server/src/migrations/3312_sensing_anon_contribution_features.sql:85#    ALTER TABLE public.sensing_anon_contributions ADD CONSTRAINT sensing_anon_features_acoustic_pair CHECK (` ``), a legacy-shape row and a full-contract row accepted — every probe rolled back, 0 rows before and after |
| `` `artifacts/api-server/src/migrations/3313_sensing_publication_flag.sql:43#    'sensing_publication_enabled',` `` | **not applied** | absent | — (seeds FALSE; its reader is §26.3's publisher, which never reaches the flag while the scope is ungranted) |

Flags after the apply, read rather than assumed: `discovery_candidate_projection_enabled`,
`intel_claim_projection_crowd`, `media_evidence_enabled`, `memory_projection`,
`sensing_presence_context_enabled` all `false`; `sensing_publication_enabled`
absent. Nothing was enabled. No scope was granted. The 2481 row was not touched.

### §26.1 S112 — the missing provenance, designed, built, and its EFFECT verified

§24.4 measured the defect exactly: *"`intel_state_snapshots` records
`source_count` and `distinct_actors` and NO input provenance … so the
enumeration is at SUBJECT granularity and over-inclusive by construction."*
The owner's bar: *"Verify that revocation actually produces the required
effect; a read-only reach calculation alone is not completion."*

**The design, and why it keeps §20 and spec §17.** Provenance is recorded
FORWARD only — on the derived row, as the opaque `intel_observations.id`
values the projection read — never as a column on an observation or a
contribution pointing at what it fed. An observation id names no contributor
(since 3002, `actor_id` is a rotating token; after an erasure the referenced
rows do not exist at all, so the ids dangle, which is the intended trace).
The column is never selected by the read path (`lib/liveClaimRead` names its
columns), and the ANONYMOUS store is untouched: 3311's own last postcondition
refuses any `%observation%` column on `sensing_anon_contributions`.

**The implementation, by line.**

| Step | Where |
|---|---|
| The aggregator carries the cohort's observation ids into the projection input | `` `artifacts/api-server/src/lib/intelProjectionAggregator.ts:679#    inputObservationIds: obsIds,` `` |
| The writer records them on the version row and the current row | `` `artifacts/api-server/src/lib/intelProjection.ts:471#      input_observation_ids: uniqueUuids(input.inputObservationIds),` `` |
| Without 3311 (production today) the writer retries WITHOUT the column and logs it once — provenance degrades to "unrecorded", projection does not stop | `` `artifacts/api-server/src/lib/intelProjection.ts:520#async function writeWithProvenanceFallback<T extends Record<string, unknown>>(` ``; `` `artifacts/api-server/src/lib/intelProjection.ts:531#      { event: "intel.projection.provenance_unavailable", what, err: firstError },` `` |
| The reach finds EXACTLY the snapshots resting on the erased ids, and reports which granularity it used | `` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:218#            .overlaps("input_observation_ids", part)` ``; `` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:106#  provenance: "exact" | "subject";` `` |
| After the erase, every affected (subject, zone) is RE-PROJECTED from the evidence that remains, through the real aggregator and writer; any row that still names an erased id is RETRACTED in place and a retraction version is appended saying why | `` `artifacts/api-server/src/services/accountDeletion/sensingErasureRecompute.ts:118#export async function recomputeSnapshotsAfterErasure(` ``; `` `artifacts/api-server/src/services/accountDeletion/sensingErasureRecompute.ts:189#      .update({ privacy_eligible: false, expires_at: nowIso, input_observation_ids: [] })` ``; `` `artifacts/api-server/src/services/accountDeletion/sensingErasureRecompute.ts:210#      privacy_reason: "input_erased",` `` |
| The deletion runs it as its own step, after the erase, and warns if any retraction failed | `` `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1392#    const recomputeOk = await step(steps, "recompute_intel_snapshots_after_erase", async () => {` `` |

**The effect, verified end to end rather than counted.** The last describe of
`` `artifacts/api-server/src/test/sensingErasureRecompute.test.ts:216#describe("END TO END — the real aggregator and writer, a real erasure, a verified effect", () => {` ``
runs the REAL `assembleClaimInput` and `projectAndStore` against an in-memory
database that mutates: a snapshot rests on sixteen observations, one of them
the departing account's; that observation is erased; the recompute rewrites
the row from the fifteen that remain and its provenance no longer names the
erased id (`` `artifacts/api-server/src/test/sensingErasureRecompute.test.ts:238#  it("the snapshot is REWRITTEN from the evidence that remains, and its provenance no longer names the erased observation", async () => {` ``);
when the erasure leaves too few contributors the rewrite is SUPPRESSED and
still carries no erased id; with the projection flag OFF the writer writes
nothing, so the recompute RETRACTS instead of trusting the stale row
(`` `artifacts/api-server/src/test/sensingErasureRecompute.test.ts:279#  it("with the projection flag OFF the writer writes nothing — so the recompute RETRACTS instead of trusting the stale row", async () => {` ``).
Eight unit cases pin each branch of recompute-or-retract, including the
fail-closed ones (an unreadable claim set, an unreadable post-state, a
retraction whose write fails, a projection that throws). A fixture lesson,
recorded: the first end-to-end run wrote nothing because sixteen identical
values reported in the same second are ONE coordinated cluster to
`lib/intelIndependence` — the gate was right and the fixture was wrong, and
it now staggers reports a minute apart.

**Seen red.** Making the writer drop `input_observation_ids` reds the
rewritten case; making the recompute stop retracting reds six.

**What remains, and why the row is held at W.** (1) 3311 is applied to
`portava-ci` and not to production, so in production the reach falls back to
subject granularity — the effect is still produced (every snapshot of every
subject the account observed is recomputed or retracted), over-inclusively.
(2) The MEMORY stage: §24.4 stands — the S92 bridge's `provenance_json.claim_refs`
is never persisted, because `project_all_memory` (SQL) writes
`memory_projections` and reads no claim refs; so with `memory_projection` ON
a revocation still cannot be enumerated into memory. The design for that
half, stated so the remaining decision is concrete: a `claim_refs uuid[]`
column on `memory_projections` written by the SQL projection from the
session's normalised evidence, read by the reach with the same `overlaps`
query 3311 uses, retracted the same way. That is a memory-domain migration
and function change behind the owner's `memory_projection` flag, outside this
lane's tree. **S112 → W (unchanged).** RED WHEN restated: the memory
projection persists its claim refs AND `memory_projection` is on where it is
measured; then, and only then, the five stages are each reachable.

### §26.2 The client build — S21, S28, S29, and the three engine rows that waited on it

§25.6 recorded these six under *"a commissioned client build … No lane in
this wave owns that tree."* The owner's instruction found the tree accessible
in this workspace, and it was built there. Everything below is IMPLEMENTED
AND CI-VERIFIED (client: 6,747 node cases passing, 31 jest cases on the
secure store; server: the suites named) and NOT REALISED IN PRODUCTION: the
client build is not shipped, 3312 is on `portava-ci` only, and the ingest
refuses every caller in production without its pepper (S18/S32).

**On the device.** The capture loop
`` `travel-buddy-standalone/src/services/sensing/sensingCapture.ts:124#export function startSensingCapture(deps: SensingCaptureDeps): SensingCaptureHandle {` ``
holds raw motion and location samples in a closure nothing outside can read,
closes a window, reduces it on the device
(`` `travel-buddy-standalone/src/lib/sensing/normalizedFeatures.ts:445#export function reduceSensingWindow(` ``)
to the nine named features — spatial bucket
(`` `travel-buddy-standalone/src/lib/sensing/spatialBucket.ts:55#export function encodeSpatialBucket(` ``,
capped at ~1.2 km × 0.6 km cells), temporal bucket, movement class, motion
energy, periodicity, dwell bucket, transition, transport-mode likelihood and
sensor health — and empties the raw buffers the moment the window closes.
`` `travel-buddy-standalone/src/services/sensing/__tests__/sensingCapture.test.ts:247#  test('no sentinel coordinate or accelerometer axis reaches `submit`', async () => {` ``
pins that no coordinate and no axis reaches the transport; the nine features
are pinned at `` `travel-buddy-standalone/src/services/sensing/__tests__/sensingCapture.test.ts:164#  test('a window of real samples is submitted as the nine named features', async () => {` ``.
The loop is mounted for the app in `` `travel-buddy-standalone/app/_layout.tsx:254#    const handle = installSensingCapture();` ``,
which starts nothing without an API base and valid consent and re-checks
consent on every foreground.

**The acoustic pair, under a SEPARATE permission.** No mobile OS offers a
second microphone switch, and Portava's existing one was granted for calls
and video. So the separate permission is its own purpose scope with its own
storage key, usage string and opt-in screen
(`` `travel-buddy-standalone/src/lib/sensing/acousticPermission.ts:135#export async function grantAcousticPermission(` ``,
requested from `app/settings/intel-prompts.tsx`), the OS permission is
required IN ADDITION and never instead, and the extractor
`` `travel-buddy-standalone/src/lib/sensing/acousticFeatures.ts:108#export function extractAcousticFeatures(` ``
produces a coarse energy bucket and a rhythm class — never a recording. The
permission is re-read PER WINDOW, so a revocation between windows drops the
pair from the very next one
(`` `travel-buddy-standalone/src/services/sensing/__tests__/sensingCapture.test.ts:314#  test('a revocation between windows drops the acoustic pair from the very next one', async () => {` ``),
and 3312's `_acoustic_pair` CHECK makes a half-record unrepresentable in the store.

**The commitment, so the device can withdraw.** The device mints a 32-byte
CSPRNG secret into SecureStore
(`` `travel-buddy-standalone/src/services/sensing/sensingDeviceSecret.ts:29#export function sensingDeviceSecret(): Promise<string | null> {` ``;
refuses without a CSPRNG rather than degrade to a guessable one), derives the
epoch secret and the commitment exactly as the server does
(`` `travel-buddy-standalone/src/lib/sensing/commitment.ts:151#export function deviceCommitment(deviceSecret: string, epoch: number): string {` ``;
mirrored against `node:crypto` and the server's own derivations in
`` `travel-buddy-standalone/src/lib/sensing/__tests__/commitment.test.ts:47#describe("the server's derivations, mirrored", () => {` ``),
and sends the wire shape `docs/contracts/sensing-contribution-wire-v1.json`
carries — one fixture, read by the client's mapper
(`` `travel-buddy-standalone/src/lib/sensing/wireContribution.ts:103#export function toWireContribution(` ``)
and by the server's route test, so the two ends cannot drift apart silently.

**On the server.** The ingest accepts the contract's `features`
(`` `artifacts/api-server/src/routes/sensingIngest.ts:202#    features: contributionFeaturesSchema.optional(),` ``;
`` `artifacts/api-server/src/test/sensingReducedFeatures.test.ts:101#describe("the wire contract: the server accepts exactly what the client sends", () => {` ``;
`` `artifacts/api-server/src/test/sensingIngestRoute.test.ts:53#const WIRE_CONTRACT = JSON.parse(` `` — the route test reads the same fixture, 31 cases), normalises them into 3312's columns with every value an ordinal,
a centi, a boolean or a closed enum
(`` `artifacts/api-server/src/lib/sensingAnonStore.ts:360#export function normalizeSensingFeatures(` ``;
a contribution WITHOUT features carries none of the columns —
`` `artifacts/api-server/src/lib/sensingAnonStore.ts:363#  if (f === null || f === undefined) return { ok: true, columns: {} };` `` —
so a pre-3312 database still inserts the legacy shape), reads nothing keyed
by an actor (the ingest takes the DEVICE'S zone and features; it never
touches `location_snapshots`), folds the features per contributor under the
SAME k-gate that protects the count
(`` `artifacts/api-server/src/lib/sensingCoverageAggregate.ts:146#export function cohortFeatures(latestRows: readonly SensingContributionFeatureColumns[]): SensingCohortFeatures {` ``;
`features` is null unless the cohort is publishable), and the window now
hands the engine the four inputs it used to leave null
(`` `artifacts/api-server/src/lib/sensingWindowAggregate.ts:432#export function windowToVibeFeatures(` ``,
16 cases in `src/test/sensingReducedFeatures.test.ts`). `density` reaches the
engine through a mapping from the device's bucket, not from the contributor
count (`` `artifacts/api-server/src/lib/sensingWindowAggregate.ts:223#const DENSITY_TO_COVERAGE: Readonly<Record<SensingDensityBucket, CoverageBucket | null>> = Object.freeze({` ``),
which is the §14.2 objection ("bucketing the count twice") answered rather
than waved away. `motionEnergy` is read from an explicit centi whose meaning
is the device reducer's at `reduction_version` 1 — the unpinned `signal_bucket`
ordinal §14.2 named is no longer what the engine reads for it.

**Re-derived, each against its own RED WHEN as last restated:**

- **S21** — *"RED WHEN `travel-buddy-standalone/` reduces on device — bucketed
  features, no coordinate leaving the handset — AND a server path accepts
  them without reading `location_snapshots` by `actor_id`."* Both conjuncts
  fired on the lines above. The human-claim path's own attestation still
  reduces inside the server boundary keyed by profile id (§10.4); the row
  admits either boundary ("on-device OR in a narrow trusted boundary") and
  the anonymous path is now coordinate-free end to end. **W → C**, capped.
- **S28** — *"RED WHEN a client capture module produces the nine named
  features."* Fired. **N → C**, capped.
- **S29** — *"RED WHEN a separate, explicit microphone permission exists and
  gates a coarse energy/rhythm extractor — separate being the requirement."*
  Fired, with the OS permission required in addition. **N → C**, capped.
- **S42** — *"RED WHEN S28 exists."* Fired; the engine's guards are unchanged
  and pinned (M5 red), and its inputs now have a producer. **W → C**, capped.
- **S51** — *"RED WHEN S28 exists AND a density input joins `VibeFeatureInput`."*
  Both fired: every signal the row names — motion energy, periodicity, bounded
  movement, dwell, arrival/departure velocity, density, venue context — is on
  the input the window builds. **W → C**, capped.
- **S52** — *"RED WHEN something can populate it, i.e. S28."* Fired; the
  ten fields and the two truth classes are as §10.9 measured. **W → C**, capped.

**The cap, stated once for all six:** built and CI-verified on this branch;
3312 on `portava-ci` only; the client not shipped; zero contributions in any
database; the production ingest refusing without its pepper. What turns them
red: a shipped client that sends a coordinate (the `submit` tripwire), a
server that reads `location_snapshots` by actor for a sensing contribution
(the ingest's schema has no such field), or a feature column that admits an
unbucketed value (3312's CHECKs, seen refusing).

### §26.3 S39 and S24 — implementation complete; activation is the owner's consent act

§21.4 named three blockers. Two were code and are closed; the first is the
owner's and is not.

| # | §21.4 blocker | Now |
|---|---|---|
| 2 | *"Nothing publishes. `publishThroughDifferencingGate` has no caller outside tests."* | `lib/sensingPublicationScheduler` is that caller: on its own clock, per live cohort of the current and previous privacy bucket, `readSensingCohort` → `aggregateSensingCohort` → `` `artifacts/api-server/src/lib/sensingPublicationScheduler.ts:226#    const decision = await publishThroughDifferencingGate(` ``. A cohort the k-gate withholds never reaches the gate or the store (`` `artifacts/api-server/src/lib/sensingPublicationScheduler.ts:220#    if (aggregate.publishable !== true) {` ``). Started at boot: `` `artifacts/api-server/src/index.ts:172#  startSensingPublicationScheduler();` ``. |
| 3 | *"A Compass turn carries a city, not a sensing `zone_id`."* | The turn now carries the device's OWN coarse zone — the spatial bucket its capture stamps on its contributions, present only while capture runs (`` `travel-buddy-standalone/src/services/sensing/sensingCapture.ts:104#  currentZone(): string | null;` ``, registered by `` `travel-buddy-standalone/src/services/sensing/installSensingCapture.ts:167#    registerSensingZoneSource(() => running.currentZone());` ``, sent on both ask paths per `` `travel-buddy-standalone/src/services/__tests__/compass.sensingZone.test.ts:68#describe('the wiring, by source: both ask paths apply the rule to the body they send', () => {` ``). The route accepts it (`` `artifacts/api-server/src/routes/compass.ts:1228#  sensingZoneIds:      z.array(z.string().min(1).max(64)).max(5).optional(),` ``), turns it into the cohort refs of the current and previous bucket (`` `artifacts/api-server/src/compass/CompassSensingPresenceProducer.ts:254#export function sensingCohortRefsForZones(` ``, pure, bounded by the zone cap on the READS) and hands them to the producer (`` `artifacts/api-server/src/routes/compass.ts:2061#        sensingCohortRefsForZones(sensingZoneIds, turnNowMs),` ``). |
| 1 | *"`surface` is not in `SENSING_ANON_GRANTED_SCOPES`"* | **Unchanged, deliberately.** Both the publisher and the producer test the scope BEFORE reading their flag and before any read: `` `artifacts/api-server/src/lib/sensingPublicationScheduler.ts:153#  if (!sensingPublicationScopeGranted(opts.policy ?? SENSING_ANON_POLICY_V1)) {` `` precedes `` `artifacts/api-server/src/lib/sensingPublicationScheduler.ts:161#  if (!(await isFlagEnabled(db, SENSING_PUBLICATION_FLAG))) return SKIPPED("capability_off");` ``. The frozen constant was not edited. |

**Proven with the scope INJECTED through the seam, never granted.**
`` `artifacts/api-server/src/test/sensingPublicationScheduler.test.ts:303#describe("END TO END — publisher to conversation, with the scope injected through the seam", () => {` ``:
twenty contributors in independent groups → the publisher records ONE row
with no contributor column → the route's zone refs → the producer renders
OBSERVED for the zone with no person and no count, having touched only the
publication store; the SAME world under the policy in force writes nothing
and renders nothing, both refusing on the scope; a withheld cohort leaves the
conversation saying NOT KNOWN with the inverse reading forbidden. S24's
floor is exercised on the durable store: a second pass +2 contributors is not
recorded, +5 is (`` `artifacts/api-server/src/test/sensingPublicationScheduler.test.ts:141#describe("the publisher's gates, in order", () => {` `` and the cases after it; 18 in all).

**Seen red:** reading the flag before the scope reds 1; letting a withheld
cohort reach the gate reds 2; counting a below-floor change as published reds
1. Three tripwires that pinned the OLD state fired and were re-aimed rather
than relaxed: §9.1's importer allowlist names the scheduler with its reason;
the "no route calls the consumer" case now asserts the route reaches presence
ONLY through the producer, whose scope check precedes its flag read; and the
anonymous store's own caller allowlist (`src/test/sensingAnonStore.test.ts`)
names the publisher and the producer with their reasons, while its "no
feature flag was invented for this store" case is re-aimed at the rule the
ruling actually states (sensing-input-gap §3.1: a flag a reader hangs from is
a new seeded-OFF row) — the store, its service and its sweep must still read
no flag, and any flag an allowlisted reader hangs from must be seeded FALSE by
a migration in the tree, which 3313 is. The full suite is what surfaced the
third; it was fixed and the suite re-run.

**S39 → W (unchanged); S24 → W (unchanged).** RED WHEN, restated to exactly
what is left: the owner adds `surface` to `SENSING_ANON_GRANTED_SCOPES`
(a one-line, reviewed change — §21.2's consent act), then flips
`sensing_publication_enabled` (3313) and `sensing_presence_context_enabled`
(3004). No code is left to write for either row; both suites would render and
publish the moment the policy permits, and both refuse until it does. Holding
them at W is the census's own rule (§21.2): a capability flag is an
operational switch and a purpose scope is what the contributor agreed to, and
this lane may not confuse the second with the first by grading it done.

### §26.4 Controlled tests for the launch-capped and flag-capped rows — labelled as such

*"Use controlled tests for launch-capped behavior and clearly distinguish
those from real-world verification."* Each row below has a controlled form
that runs; none has a real-world form, and the reason is stated.

| Row | Controlled test (runs) | Real-world verification (does not exist) |
|---|---|---|
| S26 | 2315's 72-hour CHECK refused a 73-hour row and accepted a 72-hour one on `portava-ci` (§23.1); 3312's three CHECKs refused out-of-range, off-enum and half-acoustic rows on `portava-ci` today (§26.0), every probe rolled back | no contribution has ever been written to either database; the identifiable `intel_observations` retention is still an owner ruling |
| S66 | with `discovery_live_rank_enabled` ON in a fake database, a Live `unsafe_density` place is demoted to last whatever its cached position — `src/test/discoveryLiveRankRoute.test.ts` ("ON: a Live unsafe_density place is demoted to last") | the flags are `false` on both databases and no `unsafe_density` state exists to reach them |
| S49 | with `discovery_candidate_projection_enabled` ON in a fake, the projection serves a candidate (`src/test/discoveryCacheBEligibility.test.ts`) and OFF is the control (`src/test/mapDiscoveryCandidateConsumer.test.ts`) | the flag is `false` on both databases — an owner act |
| S92 | with `memory_projection` ON in a fake, the scheduler projects and sweeps (`src/test/memoryProjectionScheduler.test.ts`) | the flag is `false` on both databases — an owner act; and S112's memory stage (§26.1) still cannot be reached even then |
| S17 | — | the Replit publish re-read today through the deployment tool still reads **`failed`**; `curl -sI https://portava.replit.app` from this container returns the proxy's own `403` with an empty body, not the origin's headers. The one action that answers the header half is the same `curl -sI` from outside this proxy, after a successful republish. **X (unchanged).** |

**S26, S66, S49, S92 → W (unchanged)**, on the grounds their rows already
state. The controlled forms are cited so no reader mistakes "the gate has
never refused in production" for "the gate cannot refuse".

### §26.5 The completion checklist — fourteen non-C rows, each with the one thing that moves it

Denominator 127. 113 C · 13 W · 0 N · 1 X. Every non-C row is listed.

| Class | Rows | Exactly what moves the row | Who |
|---|---|---|---|
| OWNER RULING — the production cutover | S19 · S97 · S111 · S118 | `2277 → 2278 → 3002 → 3003 → 3310 → 3311 → 3312 (→ 3313)` applied to production in the same window as this branch's code, per `docs/ops/sensing-cutover-runbook.md` (dependencies, verification queries, recovery, rehearsal evidence — everything except execution). | the owner |
| OWNER RULING — consent scope, then two flags | S39 · S24 | `surface` added to `SENSING_ANON_GRANTED_SCOPES`; then `sensing_publication_enabled` and `sensing_presence_context_enabled`. No code remains (§26.3). | the owner |
| OWNER RULING — a flag | S49 | `discovery_candidate_projection_enabled` flipped. | the owner |
| OWNER RULING — a flag | S92 | `memory_projection` enabled. | the owner |
| OWNER RULING — a flag, then a memory-domain lane | S112 | `memory_projection` enabled AND the memory projection persists its claim refs (design in §26.1). The snapshot stage is done. | the owner, then a lane |
| OPERATOR ARTIFACT | S18 · S32 | `SENSING_CONTRIBUTOR_PEPPER` configured in production. | ops |
| OPERATOR ARTIFACT | S17 | a successful republish, then the served headers from outside this proxy, and Supabase's at-rest attestation. | the operator |
| LAUNCH-CAPPED — the census working | S26 · S66 | real contributions reaching a live database with the relevant gate ON. | nobody, deliberately |

Twelve of the fourteen need no application code at all. One (S112) needs a
change in another domain's tree behind an owner flag. One (S17) needs an
operator outside every tool this environment has.

### §26.6 Headline — restated from the rows

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **113** |
| BUILT-BUT-WRONG | **13** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **126 / 127 = 99.2 %** |
| **CORRECT%** (raw) = C/127 | **113 / 127 = 89.0 %** |
| **of-built** = C/(C+W) | **113 / 126 = 89.7 %** |

**Implementation completion and production verification, separately, as
instructed.** Implementation: of the 22 rows the instruction named, 6 moved
to C in this section and 2 in §25; 14 remain, and for 12 of them no
application code is left to write. Production verification: **none** of the
eight rows moved today is realised in production, and this section says so
in each row's cap; `portava-ci` holds the schema they need and production
holds none of it.

### Rows that move

| Row | Was | Now | Why |
|---|---|---|---|
| S21 Raw precise location reduced on-device or in a narrow trusted boundary as early as practical | W | **C** | §26.2 — the device reduces every window to buckets and empties its raw buffers; no coordinate reaches the transport (tripwire); the ingest accepts the device's zone and features and reads nothing keyed by an actor. Deployment-capped: client unshipped, 3312 on portava-ci only, production ingest refusing without its pepper. |
| S28 On-device feature extraction: spatial/temporal bucket, movement_state, motion_energy, periodicity, dwell_bucket, transitions, transport-mode, sensor health | N | **C** | §26.2 — the nine named features are produced on the device from raw motion and location samples, sent under the wire contract, stored as 3312's bucketed columns and folded under the k-gate. Capped as S21. |
| S29 Coarse acoustic energy/rhythm only under separate explicit permission | N | **C** | §26.2 — a separate purpose-scope permission with its own opt-in, the OS microphone permission required in addition, a coarse energy/rhythm extractor re-gated per window, and a store CHECK that refuses a half-record. Capped as S21. |
| S42 Vibe engine → `VibeState`; must not claim literal behaviour without sufficient evidence | W | **C** | §26.2 — the engine and its guards are unchanged and pinned; every input now has a producer: the window reads the device's explicit centi and buckets, not the unpinned legacy ordinal. Capped as S21; zero contributions exist anywhere. |
| S51 Vibe inferred from motion energy, periodicity, bounded movement, dwell, arrival/departure velocity, density, venue context | W | **C** | §26.2 — all seven named signals are on the input the window builds; density comes from the device's bucket, not the contributor count. Capped as S21. |
| S52 `VibeState` carries energy, sociality, dance_likelihood, volatility, momentum + confidence/coverage/freshness/provenance | W | **C** | §26.2 — the ten fields and the two truth classes as §10.9 measured; the state can now be populated from a real cohort. Capped as S21. |

### Rows that explicitly DO NOT move

| Row | Was | Now | Why |
|---|---|---|---|
| S112 | W | **W** | §26.1 — the snapshot stage's provenance and effect are built, applied on portava-ci and verified end to end; the memory stage's claim refs are still not persisted, behind the owner's flag. |
| S39 | W | **W** | §26.3 — publisher, zone identity and route wiring complete and proven with the scope injected; the scope itself is the owner's consent act and is ungranted. |
| S24 | W | **W** | §26.3 — the anti-differencing gate now has its production caller and is exercised on the durable store; nothing may publish until `surface` is granted. |
| S26 · S66 · S49 · S92 | W | **W** | §26.4 — controlled forms cited; the real-world form is a flag or a launch the owner holds. |
| S19 · S97 · S111 · S118 · S18 · S32 | W | **W** | §26.5 — the production cutover and its operator artifact, fully prepared in `docs/ops/sensing-cutover-runbook.md`, not executed. |
| S17 | X | **X** | §26.4 — still unobservable from here; the publish still reads `failed`. |

`check:census-integrity` over this document reads C=113 W=13 N=0 X=1, which is
what the top headline now states.

## §27 — 2026-09-26: the memory stage persisted, consent carried per contribution, the session issuer built, the runbook reconciled; the fourteen non-C rows audited against their acceptance criteria. MOVES NOTHING.

Written under the owner's instruction of this date: *"Complete the persisted
claim references and connect them to revocation, recomputation, and erasure.
… Audit all 14 remaining non-C requirements against their acceptance
criteria. … Keep implementation completion separate from deployment and
operational verification. … Explain what user consent permits the proposed
surface disclosure; changing a policy constant alone does not establish
consent."* The denominator is 127 and no row is excluded. Every claim below
says which state it is in: **implemented and tested on this branch**,
**applied and verified on `portava-ci`**, or **realised in production**. No
claim in this section is in the third state.

### §27.0 What changed on the databases — portava-ci only, under decision A

Three files were applied to `portava-ci` and none to production, the runner's
way; the third 2026-09-26 entry of `docs/migrations.md` records each apply,
its catalog read-back and its controls.

| File | portava-ci | production | Verified from the catalog, with controls |
|---|---|---|---|
| `` `artifacts/api-server/src/migrations/3313_sensing_publication_flag.sql:43#    'sensing_publication_enabled',` `` | applied 16:50:23 | absent | row present, `false`; turned on inside a rolled-back block, the file's postcondition refused it |
| `` `artifacts/api-server/src/migrations/3315_sensing_anon_surface_consent.sql:53#  ADD COLUMN IF NOT EXISTS surface_permitted boolean NOT NULL DEFAULT false;` `` | applied 16:51:14 | absent | `boolean NOT NULL DEFAULT false`, 0 FKs; a legacy-shape insert read `false`, `NULL` refused, `true` accepted; all rolled back |
| `` `artifacts/api-server/src/migrations/3314_memory_projection_claim_refs.sql:77#  ADD COLUMN IF NOT EXISTS claim_refs uuid[] NOT NULL DEFAULT '{}'::uuid[];` `` | applied 16:52:39 | absent | `_uuid NOT NULL`, GIN index, service_role-only function; live function body md5 equals the file's; overlap found the memory by its ref, the watermark kept the session memory and retracted a stale city row, `NULL` and a text array refused; all rolled back |

Before 3314 replaced `project_user_memory_with_retraction`, the live body was
read on BOTH databases: each is 2195's body, differing from the file only in
whitespace. So 3314's one change, on either database, is its added predicate.

### §27.1 S112 — the memory stage, persisted and connected to reach, recompute and erasure

§26.1 held S112 at W on two conjuncts: the memory stage's claim refs were not
persisted, and `memory_projection` is off where it is measured. The first is
now built. The second is an owner flag and is unchanged.

**Where the refs are persisted, and why not where §26.1 proposed.** §26.1
proposed writing them from the SQL projector. That cannot work: the SQL
projector never sees a session, because S54's store offers no enumeration of
closed sessions on purpose, so nothing SQL-side could ever read a session's
claim refs. The refs are instead written by the one path that holds the
session: closing it.

| Step | Where |
|---|---|
| Closing a session runs the S92 gate and, when it admits, writes the memory WITH its refs, in the same request | `` `artifacts/api-server/src/routes/experienceSessions.ts:449#    const memory = await persistSessionMemory(g.sc, g.userId, built.envelope, now);` `` (and the calibrated branch at `` `artifacts/api-server/src/routes/experienceSessions.ts:430#      const memory = await persistSessionMemory(g.sc, g.userId, built.envelope, now);` ``) |
| The writer refuses rather than drop the lineage: a non-uuid ref refuses the whole write, and a database without 3314 answers `claim_refs_unavailable` with no retry | `` `artifacts/api-server/src/services/memoryProjections/sessionMemoryStore.ts:105#export async function persistSessionMemory(` `` |
| The column, NOT NULL, GIN-indexed; and the projector's watermark no longer retracts a session memory it never wrote | `` `artifacts/api-server/src/migrations/3314_memory_projection_claim_refs.sql:113#      AND subject_type IS DISTINCT FROM 'experience_session'` `` |
| The deletion reach enumerates other people's memories resting on the account's evidence, by overlap, and says when the column is absent | `` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:283#            .overlaps("claim_refs", part)` ``; `` `artifacts/api-server/src/services/accountDeletion/sensingRevocationReach.ts:128#  memoryStore: "persisted" | "column_absent";` `` |
| After the snapshot recompute, each reached memory is RETAINED and its refs to withdrawn snapshots are removed, with the change recorded in its provenance | `` `artifacts/api-server/src/services/accountDeletion/sensingErasureRecompute.ts:261#export async function pruneMemoryLineageAfterErasure(` `` |
| The deletion runs it as its own step, after the recompute, and fails the step on any failure | `` `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1405#    const lineageOk = await step(steps, "prune_memory_lineage_after_erase", async () => {` `` |

**The effect, verified rather than counted.**
`` `artifacts/api-server/src/test/accountDeletionSensingRevocationReach.test.ts:381#  it("AFTER the recompute, the reached memory is RETAINED and its references to WITHDRAWN snapshots are removed — its reference to a standing one is kept", async () => {` ``
drives reach, recompute and prune over one mutating database;
`` `artifacts/api-server/src/test/sensingErasureRecompute.test.ts:311#  it("a memory resting on a snapshot the recompute RETRACTED loses that reference, keeps the others, and records that its lineage changed", async () => {` ``
does it through the real aggregator and writer. Against real PostgreSQL, with
3314 applied by the harness,
`` `artifacts/api-server/src/test/db/sessionMemoryLineage.db.test.ts:103#  it("the projector's watermark still retracts a stale projector row, and does NOT retract the session memory", () => {` ``
and four sibling cases pass, including the rollback refusing while a session
memory exists and `erase_memory_for_user` removing the owner's own. The same
behaviour was then read on `portava-ci` (§27.0).

**Seen red, each restored:** removing 3314's predicate reds the watermark
case; a prune that keeps withdrawn refs reds the retained-memory case; a
writer that drops `claim_refs` reds the writer suite; a reach that counts the
departing owner's own memories reds the reach suite; a pre-3314 error that is
not named reds `column_absent`.

**S112 → W (unchanged).** Implementation is complete: all five stages are
built and reachable in code — raw erase, snapshot recompute, memory lineage,
the published store (identity-free, 24-hour TTL), and the anonymous store
(unlinkable by construction). The RED WHEN §26.1 restated still has one
unmet conjunct, and it is not code: *"`memory_projection` is on where it is
measured"*. It is `false` on both databases. Not weakened here.

### §27.2 Consent — what a person agreed to, carried to every contribution

**Finding.** Every consent recorded today is stamped `intel_contributions_v1`
(`` `artifacts/api-server/src/lib/intelConsent.ts:26#export const INTEL_CONSENT_DISCLOSURE_VERSION = "intel_contributions_v1";` ``).
Its words, shown by the Quick Signal gate, describe **Quick Signals**:
explicit taps combined with other reports. They say nothing about the phone
sensing in the background, and nothing about showing anyone's passive
contributions to other people. So v1 covers no scope of the anonymous store,
and granting `surface` in the policy would have surfaced contributions under
words nobody saw. `SENSING_ANON_GRANTED_SCOPES` is the owner's POLICY; it is
not CONSENT, and it was not edited.

**What was built, so that a policy change alone surfaces nothing.**

| Layer | Where |
|---|---|
| What each recorded disclosure covers; v1 covers nothing; unknown covers nothing | `` `artifacts/api-server/src/lib/sensingConsentScopes.ts:59#  [SENSING_CONSENT_V1]: Object.freeze([]) as readonly ContributionPurposeScope[],` `` |
| A session carries consent ∩ policy, never either alone | `` `artifacts/api-server/src/lib/sensingConsentScopes.ts:78#export function sensingScopesForConsent(` `` |
| Each contribution records whether ITS contributor's session carried `surface`; the ladder already refuses a scope outside the session | `` `artifacts/api-server/src/routes/sensingIngest.ts:401#        surfacePermitted: (body.purposeScopes ?? session.row?.purpose_scopes ?? []).includes("surface"),` `` |
| The publisher counts only those rows, so the k-gate counts only consenting people | `` `artifacts/api-server/src/lib/sensingPublicationScheduler.ts:218#    const read = await readSensingCohort(db, ref.cohort_key, nowIso, undefined, { surfaceOnly: true });` ``; `` `artifacts/api-server/src/lib/sensingAnonStore.ts:678#    if (opts.surfaceOnly === true) query = query.eq("surface_permitted", true);` `` |
| A grant is recorded only against the words the client displayed; a grant with no version is evidence of v1 only | `` `artifacts/api-server/src/lib/intelConsent.ts:38#export function displayedDisclosureMatches(seen: string | undefined, stamped: string): boolean {` `` |
| The client renders the words of the version the server will stamp, sends that version, and offers no grant for a version it has no words for | `` `travel-buddy-standalone/src/components/intel/IntelConsentGate.tsx:41#    const state = await setIntelConsent(true, disclosure.version);` `` |
| The capture loop starts only when the recorded version's words cover passive sensing | installSensingCapture.ts line 122 at `76432df12a` (“if (!consentCoversPassiveSensing(await getIntelConsent())) return;” — replaced in §33 by OD-MAP-6's split consents) |

The v2 words are written and are not in force:
`docs/contracts/sensing-consent-disclosure-v2.md` holds them verbatim, what
`surface` means under them (a zone-level "people are here" or "not known",
never a count, never a person), what turning consent off does and does not do
(a live session can run out its life, at most 24 hours, because it holds no
identity), and the owner decisions that activating them takes.

**Seen red, each restored:** v1 mapped to collection reds the v1 cases on
both sides; dropping the policy intersection reds "a policy is not consent";
letting a device widen its request reds the ingest; a publisher that counts
non-consenting rows reds both 3315 cases; an ingest that marks every row
surfaceable reds its 3315 describe; client-side, v1 covering passive sensing,
a one-character edit to the v1 words (pinned by hash), and an installer that
checks only "consent is on" each go red.

### §27.3 The session issuer — the ingest had no way in

**Finding.** The device asks a session path for a short-lived credential and
presents it to the ingest, which authenticates nothing else. No route issued
one. 2480's table, the session contract and the eligibility ladder existed;
nothing called them. So the ingest could not receive a contribution in any
environment, pepper or no pepper.

**Built:** `POST /v1/sensing/session`
(sensingSession.ts line 98 at `76432df12a` (“const covered = sensingScopesForConsent(consent.state, SENSING_ANON_POLICY_V1);” — replaced in §33 by the split grants),
mounted at `` `artifacts/api-server/src/routes/index.ts:434#router.use(sensingSessionRouter);` ``).
It checks, in order: the pepper, the auth posture, the account, eligibility,
a per-profile daily budget held nowhere durable, and consent. It then writes
a row holding the credential's HMAC and the scopes, and no identity. Fourteen
cases in `src/test/sensingSessionRoute.test.ts` pin the ladder, including
that a v1 consenter, the only kind that exists, is refused.

**What this changes for S18 and S32.** Their implementation is now complete
end to end. Their operation needs TWO facts that are not code: the pepper
configured in production, AND a consent in force whose words cover passive
sensing. Until v2 is approved and shipped, the issuer refuses every account,
by design.

### §27.4 The runbook, reconciled — 3110 and 3313

§26.5 wrote the chain as `2277 → 2278 → 3002 → 3003 → 3310 → 3311 → 3312
(→ 3313)`. That sentence omitted 3110 and 3004. The runbook never did: both
sit at its §3 step 5. Read on both databases today, not assumed:

| | portava-ci | production |
|---|---|---|
| 3004 in the ledger; `sensing_presence_context_enabled` row | yes (2026-09-25 20:41); row `false` | no; no row |
| 3110 in the ledger; `sensing_published_aggregates` exists | yes (2026-09-25 20:43); table present | no; `to_regclass` NULL |

So 3110 is **satisfied on portava-ci, missing on production, and superseded
by nothing**: no later file creates the published store, and S24's gate
cannot keep its last published value without it. The authoritative order is
the runbook's, now including 3314 and 3315 (`docs/ops/sensing-cutover-runbook.md`
§0a, §1, §3 steps 5 to 7).

**3313's CI status, resolved.** Until 16:50 today 3313 was applied nowhere,
while PR #528's CI, including the live-DB job over portava-ci's real schema,
was green. That is the proof that the schema checks cannot see a flag seed:
they read tables and columns, and 3313 creates neither. At runtime an absent
row and a `false` row also read the same. The only proof is the
`feature_flags` row plus its ledger row, both now read on portava-ci and both
absent on production.

### §27.5 The fourteen non-C rows, audited against their acceptance criteria

"Implementation" means code, integration, migration preparation and
controlled tests. "Operation" means what a person must do in an environment.

| Row | Acceptance criterion (the latest RED WHEN) | Implementation | Operation outstanding | Verdict |
|---|---|---|---|---|
| S112 | the memory projection persists its claim refs AND `memory_projection` is on where measured | **complete** (§27.1); 3311 and 3314 on portava-ci | `memory_projection` ON; 3311 and 3314 in production; 2841 in production and `experience_session_enabled` ON, since a session memory needs a session (2841 is absent on production, read today) | **W** |
| S39 | `surface` granted, then 3313's and 3004's flags | **complete** (§26.3); per-contribution consent added (§27.2) | consent v2 approved and shipped; people granting it; then the policy change and two flags | **W** |
| S24 | as S39; the gate has its production caller | **complete** (§26.3, §27.2) | as S39 | **W** |
| S18 | contribution identifiers rotate and nothing stable is stored, in production | **complete**; the issuer now exists (§27.3) | the pepper configured; consent v2 in force | **W** |
| S32 | a signal ingest with schema validation that a device can reach | **complete**; reachable only through the issuer (§27.3) | as S18 | **W** |
| S19 | no contribution record carries a permanent profile FK, in production | **complete**; 3002/3003/3310 rehearsed on portava-ci | the identity cutover applied to production | **W** |
| S97 | temporary activity keyed without a forced place FK, in production | **complete**; same chain | as S19 | **W** |
| S111 | an unknown-owner cluster storable, in production | **complete**; same chain | as S19 | **W** |
| S118 | the stored side cannot be reverse-linked to an account, in production | **complete**; same chain | as S19 | **W** |
| S49 | a served candidate carries coverage | **complete**; controlled ON form runs (§26.4) | `discovery_candidate_projection_enabled` ON | **W** |
| S92 | the bridge judges closed sessions where memory is on | **complete**; the close path now calls it (§27.1) | 2841 in production, `experience_session_enabled` ON, `memory_projection` ON | **W** |
| S26 | short raw retention enforced on real contributions | **complete**; the 72-hour CHECK refused on both databases (§23.1) | real contributions exist; the identified-retention ruling | **W** |
| S66 | safety outranks opportunity on every surface, observed live | **complete**; controlled ON form runs (§26.4) | flags ON and a real `unsafe_density` state | **W** |
| S17 | served TLS/HSTS headers and at-rest attestation | nothing observable from here | a successful republish, headers from outside this proxy, Supabase's attestation | **X** |

No application code remains to be written for any of the fourteen. Every
remaining step is an owner decision, an operator action, or real use.

### §27.6 Headline — unchanged, restated from the rows

| | |
|---|---|
| **Denominator — testable requirements** | **127** |
| BUILT-AND-CORRECT | **113** |
| BUILT-BUT-WRONG | **13** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **1** |
| **CONSTRUCTED%** = (C+W)/127 | **126 / 127 = 99.2 %** |
| **CORRECT%** (raw) = C/127 | **113 / 127 = 89.0 %** |

**Implementation completion:** 14 of 14 remaining rows have no code left, and
the one CANNOT-VERIFY row has none that code could supply. **Production
verification:** none of the 127 rows is realised in production by anything in
§26 or §27. The branch is not merged, nothing is deployed, and every flag and
the consent version are unchanged.

### Rows that move

None.

### Rows that explicitly DO NOT move

| Row | Was | Now | Why |
|---|---|---|---|
| S112 | W | **W** | §27.1 — the memory stage is persisted and connected to reach, recompute and erasure, and verified on a real database and on portava-ci; `memory_projection` is off where it is measured. |
| S39 · S24 | W | **W** | §27.2 — per-contribution consent is carried and the publisher counts only consenting people; no person holds a consent whose words cover `surface`. |
| S18 · S32 | W | **W** | §27.3 — the issuer is built; production lacks the pepper and any consent the issuer accepts. |
| S19 · S97 · S111 · S118 | W | **W** | §27.4 — the cutover is prepared and reconciled, and is not executed. |
| S49 · S92 · S26 · S66 | W | **W** | §27.5 — controlled forms run; each real-world form is a flag, a launch or a ruling. |
| S17 | X | **X** | §27.5 — unobservable from this environment. |

## §28 — 2026-09-29: live-scope promotion reaches an admin screen (lane TM-admin, WP-21, SEN-F06). MOVES NOTHING.

Branch `lane-tm-admin`, cut from `main` at `18518e982`. `head_commit` is not re-declared; no row
moves. Controlled evidence only. No flag was touched, no migration was added, nothing was read from
or written to any database.

### 28.1 What was missing

SEN-F06's admin half ("admin promotes the test city scope … withdraw the scope and the label
disappears") had routes and a runbook (`docs/architecture/intel-live-scope-promotion-runbook.md`)
but no screen: `artifacts/api-server/src/routes/admin.ts:3476#router.get("/admin/intel/live-scopes"`,
`artifacts/api-server/src/routes/admin.ts:3530#router.post("/admin/intel/live-scopes/promote"` and
`artifacts/api-server/src/routes/admin.ts:3575#router.post("/admin/intel/live-scopes/withdraw"`.
They are unchanged by this lane: admin-only (`requireAdmin`), gated on
`intel_live_scope_admin_surface_enabled` and, for writes, `intel_live_scope_promotion_enabled`, and
each write is logged with the admin's id and name.

### 28.2 What was built

`travel-buddy-standalone/app/admin/live-scopes.tsx:36#export default function AdminLiveScopesScreen(`
lists the scopes in force (or every row, withdrawn and expired included), promotes a
(zone, claim type) with a review horizon of 1–90 days and the provenance the route requires — the
density-gate assessment as JSON and the promoter's reasoning — and withdraws a scope with a reason.
The form is checked before any request by
`travel-buddy-standalone/src/services/adminConsole.ts:147#export function buildPromoteBody(`, which
also sends an empty zone as `null` (the route requires the zone-less scope to be SAID, not
defaulted). A closed surface or writer flag is shown as the server's own message, never as "no scopes".

### 28.3 Tests and mutations

`travel-buddy-standalone/app/admin/__tests__/AdminConsoleScreens.component.test.tsx:174#describe('Live-label scopes (SEN-F06)'`
(4 cases) and the `buildPromoteBody` cases in
`travel-buddy-standalone/src/services/__tests__/adminConsole.services.component.test.ts`. Mutations,
each restored by sha256: a closed surface rendered as empty (1 red); the zone-less scope sent as `""`
(2 red). The server routes were not changed and their suite (`src/test/intelLiveScopeOps.test.ts`) was
not re-run for this section.

### 28.4 What this does not claim

- No row moves. S126 (claim LIVE only when every gate is satisfied) is exactly what keeps this
  screen honest: it can promote nothing while either flag is off.
- The loop still needs corroborated observations in the scope for a label to appear; that half of
  SEN-F06 is a physical-world signal this lane does not simulate.

## §29 — 2026-09-29: the opportunity → session → outcome bridge and the §19 read models reach the place screen, and three consumers stop reading a failed live read as "nothing live" (TM-live lane, SEN-F07 / SEN-F08)

Testing-mode lane `lane-tm-live` (WP-11), branch cut from `main` at `978d886bf`. `head_commit` is
**NOT** re-declared. Controlled evidence only — route tests over the fake PostgREST and component
tests with only `fetch` faked. No flag was touched, no migration was added, no database was read.

**No row moves.** S54, S56, S113, S45 and S53 are already C and rest on the server engines, which this
lane did not change in kind. S92 stays **W** for §27's reason (memory eligibility is still not
computed from a session's outcome, and `memory_projection` is FALSE); this lane's close does reach the
existing memory stage (`persistSessionMemory`) but only behind that flag, so its RED WHEN is not met.

### 28.1 The server defect: three consumers ignored the failed-read mark

§94 of census-discovery made liveClaimRead MARK an errored read (`liveClaimReadFailed`) while still
handing every caller `[]`. Discovery's rank read asks; these did not, so a snapshot outage read as
"we looked and nothing is live" (Sensing §20 forbids exactly that):

- the context kernel — so `/intel/opportunities` refused `no_opportunity` and the from-opportunity
  bridge answered 409 `no_opportunity`: now `artifacts/api-server/src/lib/contextKernelRead.ts:79#readable: opts.readable && !liveClaimReadFailed(envelopes)`,
  which refuses `live_intelligence_unavailable`;
- the §19 live-state read model — `unknown` after a failed read was indistinguishable from silence:
  the resolver now carries the mark (`artifacts/api-server/src/lib/liveClaimRead.ts:639#return { state: "unknown", claims: carryLiveClaimReadFailure(live, [])`),
  the route serves `live_read_failed` (`artifacts/api-server/src/routes/intelReadModels.ts:206#claims, live_read_failed:`),
  and a failed read no longer shares a real `unknown` answer's ETag;
- the Compass decision (census-compass §29.3) and the Wall moments (census-wall §18) — same mark.

The value every other caller receives is unchanged: the mark is a WeakSet membership, invisible on
the wire.

### 28.2 SEN-F08 — live state, typical patterns, neighbourhood pulse

**Tester steps.** Open a canonical place. **Right now** reads `GET /v1/experiences/:id/live-state`;
**Typically** reads `/typical-patterns` (weekly buckets after the nightly pattern job); a place with a
neighbourhood shows **<neighbourhood> pulse** from `/v1/neighborhoods/:id/pulse`.

- `travel-buddy-standalone/src/features/live/placeLive.ts:120#export async function fetchLiveState(`,
  `travel-buddy-standalone/src/features/live/placeLive.ts:130#export async function fetchTypicalPatterns(` and
  `travel-buddy-standalone/src/features/live/placeLive.ts:139#export async function fetchNeighborhoodPulse(`, rendered by
  `travel-buddy-standalone/src/features/live/PlaceLivePanel.tsx:77#export function PlaceLivePanel(`.
- A failed live read says so; a healthy `unknown` says "No current reports here — that isn't the same
  as quiet"; a typical pattern is labelled "a pattern from past weeks — not what is happening now"
  (S45's rule, on screen); a withheld pulse is "not a reading of quiet".

**Decision.** The pulse's `no_data` when Live is globally off stays identical to an empty
neighbourhood — `lib/intelPulse.ts` keeps that on purpose — so the client never says which it was.

### 28.3 SEN-F07 — opportunity → "I'm going" → "how was it?"

**Tester steps.** On a place with a live opportunity, **Going?** shows it ("Worth going now · until
HH:MM"); **I'm going** opens a session; later, on the same place (or any place — an open session
elsewhere is shown too), pick an outcome.

- `travel-buddy-standalone/src/features/live/placeLive.ts:184#export async function fetchPlaceOpportunity(`,
  `travel-buddy-standalone/src/features/live/placeLive.ts:227#export async function startSessionFromOpportunity(` (the server
  re-derives the opportunity; the client names only the subject) and
  `travel-buddy-standalone/src/features/live/placeLive.ts:242#export async function closeSession(`.
- An open-session read the server refused is a failure with Try again, never "no session" — that
  would offer a second session on the strength of a failed read, the confusion the route's header
  names. A refused start says which refusal (already open, no opportunity, live unreadable, safety).

**Decisions.** (a) Outcomes offered: better, same, worse, couldn't get in, didn't go (the enum's
`slightly_better` is not offered, to keep the choice short). (b) The close sends no
`snapshotId`/`claimId`/`servedAt`, so it is recorded `calibrated: false`: the compass surface's
projection carries snapshot ids but no claim ids, and the client will not fabricate one.

### 28.4 Tests, red first, and mutations

- Server: `artifacts/api-server/src/test/tmLiveSurfaces.test.ts:148#describe("SEN-F07 opportunities` and
  `artifacts/api-server/src/test/tmLiveSurfaces.test.ts:165#describe("SEN-F08 GET /v1/experiences/:id/live-state`
  — red on `main`, green after; mutations M3, M4, M4b reddened them, restored by sha256.
- Client: `PlaceLivePanel.component.test.tsx`, 13/13 through the real service; mutations P08-1, P08-2,
  P07-1…4 reddened it, restored by sha256. Red first: the module did not exist and no client called
  these routes.

### 28.5 What is left, and what needs the hosted deployment

- **Hosted:** `opportunity_engine_enabled`, `experience_session_enabled`,
  `intel_outcome_attribution_enabled`, `intel_pattern_learning` and `intel_claim_projection_crowd` TRUE
  on the testing deployment (catalogue target; unchanged here), the Live gate chain, and the Sensing
  secrets (`SENSING_CONTRIBUTOR_PEPPER`, `INTEL_EVIDENCE_REFERENCE_KEY`) so snapshots exist. Typical
  patterns need the nightly pattern job to have run. Going to the place needs a GPS mock.
- **Calibration from the place screen** needs the served claim id on the opportunity projection
  (a server change to `SURFACE_FIELDS`), after which the close can send it.
- Red if: a failed live read renders as "no current reports"; an opportunity refused for unreadable
  live intelligence renders as "no opportunity"; an unreadable open-session read offers "I'm going".

## Cited, not graded (check:census-scope-coverage)

Declared 2026-09-27 by the coverage-guard fix (census-media §32.14). Each line names a file this census cites and does not grade, and says why. The guard refuses a declaration for any file a verdict row cites.

- NOT-GRADED: artifacts/api-server/src/routes/admin.ts — the pre-existing moderation reviewer route §5 names as serving the queue a safety candidate is filed into, and as a file §5 left untouched; S103's C rests on the candidate row shape, 2803's CHECK preconditions and the watched db suite, and §5.2 says this census cannot tell whether a specialist reads that queue.
- NOT-GRADED: artifacts/api-server/src/routes/moderation.ts — named in §5.1 only as a file the safety-candidate stage did not change; no sensing verdict rests on it.
- NOT-GRADED: artifacts/api-server/src/routes/telegraphChat.ts — census-telegraph's route, named in §4.1 only as a file the live-reference work did not change.
- NOT-GRADED: artifacts/api-server/src/routes/meetups.ts — named in §4.2 for an observation about meetup card writes that is recorded for the Telegraph lane and that the section itself says grades nothing here.
- NOT-GRADED: artifacts/api-server/src/migrations/2402_telegraph_membership_rls_recursion.sql — Telegraph's frozen migration, named in §4.1 as where the msg_select policy the watched telegraphLiveReferences db suite exercises was last defined; S87/S88 rest on that suite and on lib/liveReference.ts, and a later redefinition would land in a new migration, not in this file.
- NOT-GRADED: artifacts/api-server/baseline/20260819_baseline_structure.sql — the frozen 2026-08-19 schema snapshot, cited in §4 for msg_insert WITH CHECK (false) to explain why a share is written by the service client; the live fact is pinned by the watched telegraphLiveReferences db suite, and S87/S88 rest on lib/liveReference.ts.
- NOT-GRADED: artifacts/api-server/src/lib/envValidation.ts — named in §9.1's referrer enumeration because its optional-env list names the sensing pepper in a comment; §9 moved no verdict, and its "no route imports the stack" finding was superseded by §26's ingest route, which is watched.
- NOT-GRADED: travel-buddy-standalone/app/admin/live-scopes.tsx — §28's admin live-scope screen; built work for SEN-F06's admin half, no sensing verdict rests on it.
- NOT-GRADED: travel-buddy-standalone/src/services/adminConsole.ts — §28 cites its promote-body builder; client wrapper over unchanged admin routes, no sensing verdict rests on it.
- NOT-GRADED: travel-buddy-standalone/app/admin/__tests__/AdminConsoleScreens.component.test.tsx — §28.3's admin-screen suite; no verdict rests on it.
- NOT-GRADED: travel-buddy-standalone/src/services/__tests__/adminConsole.services.component.test.ts — §28.3's service suite; no verdict rests on it.
- NOT-GRADED: artifacts/api-server/src/test/intelLiveScopeOps.test.ts — named in §28.3 only as the live-scope route suite this section did not re-run; no verdict of §28 rests on it.
- NOT-GRADED: travel-buddy-standalone/src/features/live/placeLive.ts — §29.2/§29.3's client for the §19 read models and the session bridge, built work for SEN-F07/SEN-F08; S45, S53, S54, S56 and S113 rest on the server engines, not on this file
- NOT-GRADED: artifacts/api-server/src/test/tmLiveSurfaces.test.ts — §29.4's route suite for the failed-read fixes; controlled evidence for built work, no sensing verdict moves on it
- NOT-GRADED: travel-buddy-standalone/src/features/live/PlaceLivePanel.tsx — §28's place-screen panel, built work; no sensing row grades a client surface for these read models
- NOT-GRADED: artifacts/api-server/src/lib/intelPulse.ts — named in §29.2 only for its deliberate `no_data` spelling when Live is off, which this lane left unchanged; no sensing verdict rests on it here
- NOT-GRADED: travel-buddy-standalone/src/features/live/__tests__/PlaceLivePanel.component.test.tsx — §29.4's suite for the place panel; no verdict rests on it

## §30 — 2026-10-03: the fourteen non-C rows re-classified at `0fa752ece`; the location-adjacent fail-opens this lane closed are graded in census-trust §31. MOVES NOTHING

Sensing-trust lane, branch `claude/lane-sensing-trust-20261003` cut from `main` at `0fa752ece`.
`head_commit` is **NOT** re-declared, and no counted file of this census was changed. No flag was
touched, no migration was added, and nothing was written to any database outside the lane's local one.

**No row moves.** The census's own parser gives 127 rows: C 113 · W 13 · N 0 · X 1. Each of the
fourteen non-C rows was classified by what would move it, against §27.5's acceptance criteria:

| class | rows | what moves them |
|---|---|---|
| implementation complete; awaits a hosted apply, a flag or production evidence | S112, S19, S97, S111, S118, S49, S92, S66 | the identity cutover chain applied to production; `memory_projection`, `experience_session_enabled` and `discovery_candidate_projection_enabled` ON where measured; a real `unsafe_density` state |
| owner-gated | S39, S24, S18, S32, S26 | consent v2 approval (an owner consent act) and the identified-retention ruling; `SENSING_CONTRIBUTOR_PEPPER` is ops |
| external | S17 | served TLS/HSTS headers from outside the proxy, and Supabase's at-rest attestation |

None is code-actionable without an owner decision or a hosted apply. This lane chose no consent
default and no retention period.

**What this lane did that touches location, and where it is graded.** Two fail-opens sat on location
paths. Neither is graded by a sensing row, so neither moves a verdict here:

- a restricted user could START a live crew location share while the restriction state was unreadable;
- a held delayed-geotag post was PUBLISHED, copying its coordinates to the public columns, while
  `safe_return_sessions` was unreadable.

Both now refuse or hold. census-trust §31.1 (items 1b and 5) records the fixes, their red-first tests
and their mutations.

The headline is unchanged: §27's figures stand exactly as written.

## §31 — 2026-10-04: `census-input-intelligence` §35's hand-off, discharged. The intel-capture work of PR #582, graded here. NO ROW MOVES — and three `BC` rows stop being vacuous.

**Why this section exists, and who asked for it.** `census-input-intelligence.md` §35 ends with an
item it could not close:

> *"The lane's brief described this census as covering intel capture, observations, contributor
> identity, claims, attribution and rewards. It does not: those are census-sensing's rows. The lane's
> intel-capture work (the projection pass, the trail read, the aggregator's cohort reads, and the
> capture screens' consent and review states) moves no row here and is reported to the integration
> owner as proposed census-sensing text, because census-sensing.md is in another open PR."*

`census-discovery.md` §108.2 recorded it as the 3–4 October wave's one outstanding integration item.
census-sensing.md is on `main` now. **This is that text, written by the re-census pass rather than
pasted from the lane's proposal** — every claim below was re-read against the merged tree at
`f71cfb85f`, which is a different tree from the one the lane measured.

**`head_commit` is NOT re-declared** and no counted file of this census changed in this commit. §30 is
a DIFFERENT lane's section of the same date (the sensing-trust lane, branch
`claude/lane-sensing-trust-20261003`); it records none of the work below, which is why the hand-off
was still owed after it. Documentation only: no code, no migration, no flag, no schema change, and
**this section read no database** — deployment facts are quoted from the repository's own committed
capture or from the section that took them.

### 31.1 What the work actually was: four silent-read defects on the intel-capture path

Each was live on `main` before #582 and each is closed at this tree. None of them errored, which is
why none of them had been found by a refusal taxonomy.

1. **The claim aggregator computed the privacy gate's inputs on a sample and published them as the
   cohort.** The observation-cohort read, the independence-evidence read and the confirmation-stance
   read each took every matching row in one request. PostgREST cuts a response at `db-max-rows`
   (1000 on hosted) **with no error**, so past that cap the distinct-actor count, the plurality value,
   the agreement score and the §11 group gate were each computed over an arbitrary slice. Each read
   now asks for an exact count and a short answer withholds the claim
   (`artifacts/api-server/src/lib/intelProjectionAggregator.ts:706#function wasCut(rows: unknown, count: unknown): boolean {`,
   applied at
   `artifacts/api-server/src/lib/intelProjectionAggregator.ts:176#if (obsErr || wasCut(obs, obsCount)) { // a read CUT at the row cap is a sample, not the cohort (wasCut)`,
   `artifacts/api-server/src/lib/intelProjectionAggregator.ts:243#if (evidenceErr || wasCut(evidence, evidenceCount)) { // cut = the shared media past the cap goes unseen, same fail-OPEN`
   and
   `artifacts/api-server/src/lib/intelProjectionAggregator.ts:340#if (confsErr || wasCut(confs, confsCount)) { // a cut stance read drops the disagreements past the cap`).
   **The evidence read's direction is the one that matters**: with the independence maps short, reporters
   who share a media asset stop collapsing into one unit, so the independent-group count goes UP and the
   single-group share goes DOWN — the cut made the gate MORE permissive, never less.
2. **The five-minute projection pass projected an arbitrary thousand claims and reported it as all of
   them.** The claim read carried an explicit per-pass limit, which the server's own cap overrides,
   and no order — so past a thousand live claims each pass refreshed an arbitrary subset and the rest
   went stale while the pass reported its subject count as if it had read them all. It is keyset-paged
   now, the per-pass bound is kept, and hitting it is SAID
   (`artifacts/api-server/src/lib/intelProjectionScheduler.ts:68#EVERY live claim, keyset-paged.`).
   The expiry reconciliation's two offset-paged reads became keyset reads through the same helper
   (`artifacts/api-server/src/lib/keysetRead.ts:38#export async function readAllByIdKeyset(`), and the
   fail-closed rule it already had — never expire on a partial or errored read — is unchanged.
3. **The trail read turned a consent outage into a consent-coverage fact.** A failed consent read
   emptied the cohort and answered no refusal with a flag meaning *these rows had no consent*, which
   is the operator's only view of coverage
   (`artifacts/api-server/src/lib/trailServe.ts:82#the operator's only view of consent coverage, and an outage reported on it as`).
   It is now a named refusal
   (`artifacts/api-server/src/lib/trailServe.ts:115#export type TrailReadRefusal = "no_service_client" | "flag_off" | "blocks_unreadable" | "read_failed" | "consent_unreadable";`,
   reached at `artifacts/api-server/src/lib/trailServe.ts:331#return empty("consent_unreadable");`).
   The same read was also unscoped and cut at the cap, so a cohort past row 1000 was simply not
   counted; and it read consent as a raw id match rather than through the shape-aware reader, which
   the file records would find nobody at all once rotating contributor tokens are stored in the actor
   column.
4. **The capture screens rendered an unreadable consent as "you have never consented".** A 500, a
   dropped connection or a malformed body put a person who HAD consented in front of the first-use
   consent gate — whose toggle would then re-stamp a consent they had already given. The screens that
   SHOW consent now read a three-state answer and render an outage as an outage
   (`travel-buddy-standalone/src/services/intelConsent.ts:57#export async function readIntelConsent(capturedOwner?: MessagingOwnerRequest): Promise<IntelConsentRead> {`),
   while the callers that only decide whether they may capture keep folding failure to "not granted",
   which is the correct direction for them.

### 31.2 Row moves: none, in either direction — and the reason is measured, not asserted

**0 up, 0 down.** §35's judgement that this work moves no row was made about `census-input-intelligence`;
this section had to establish it for `census-sensing`, which is a different question and was open.

**Why nothing moves up.** Every one of the fourteen non-C rows was classified by §30 eight days ago
against §27.5's acceptance criteria, and the four defects above touch none of those criteria: the
rows awaiting an apply, a flag or production evidence (S112, S19, S97, S111, S118, S49, S92, S66)
wait on the identity cutover chain, on `memory_projection` / `experience_session_enabled` /
`discovery_candidate_projection_enabled`, or on a real `unsafe_density` state; the owner-gated five
(S39, S24, S18, S32, S26) wait on a consent-v2 approval, an identified-retention ruling or ops; and
S17 is external. Re-read at this tree, each blocker is still there. **A correctness fix on the capture
path cannot move a row whose blocker is a deployment or a decision**, which is the same shape
`census-trips.md` §79.1 measured and `census-media.md` §48.1 confirmed.

**Why nothing moves down, checked rather than assumed.** #582 added no new affordance, no new
published field and no new permission on this surface: every change narrows what is served or names a
failure. The one addition a prohibition row could have caught — a new refusal token on the trail
read — is a refusal, and S34 is the row that asks for exactly that.

### 31.3 Three `BC` rows whose ground was incomplete, and is whole for the first time at this tree

No verdict moves. These are recorded because **a `C` whose stated mechanism was silently fed a
truncated input is the class of row a re-census exists to find**, and all three would have read as
correct forever: the defect produced no error, no refusal and no empty answer.

| id | V | the row's own claim | what was actually true until #582 |
|---|---|---|---|
| S13 | **BC** | *"≥15 distinct actors, ≥5 independent groups, ≤20 % single-group share, 10-minute publication delay. A missing group count is a refusal, not an exemption."* | The four numbers and the missing-count refusal were — and are — exactly as cited; §8's *"Holds, value for value, at the cited lines"* was never wrong. **The INPUTS were not the cohort.** Past the row cap the actor count and both group figures were computed over an arbitrary slice of the observations, so the gate was arithmetically correct about the wrong population. The gate module is not in #582's diff; 31.1 item 1 is, and it is upstream of every one of the four numbers. |
| S23 | **BC** | *"shared media, common source and 30-second synchronised-value detectors MERGE units, and merging only ever REDUCES the independent-group count … It can suppress a real signal but cannot manufacture one."* | **True of the merge, false of the pipeline.** The merge is pure and still only reduces. But the evidence read that tells it which units share a media asset was cut at the cap without an error, so for units past the cut the merge never ran — and a merge that does not run raises the group count and lowers the single-group share. That is manufacturing a signal, by omission. §28's restatement (*"the gate's arithmetic and the merge that can only REDUCE the group count … Holds"*) was literally true and is the reason the gap survived three passes. |
| S34, S114 | **BC** | *"Ingest fails explicitly; never returns a plausible empty world"* / *"Schema/permission/infrastructure failure ≠ no activity"* | Both rows cite the crowd-flow producer's refusal taxonomy and the retention sweep's reason codes, and both citations hold. A SIBLING path on the same surface did the opposite: the trail read answered a consent outage as a coverage fact about the world (31.1 item 3), and a cut cohort read answered a sample as the cohort (item 1). Neither is a refusal and neither is an empty return — **they are the third thing these two rows did not enumerate**, an answer that is well-formed and wrong. 31.1 closes both. |

**The honest reading of this table is that the rows were right about the code they cite and silent
about the code that feeds it**, and that no reader could have told the difference. It is also why this
section moves nothing: the defects are closed, so the `C`s are earned at `f71cfb85f`. Had this
re-census run a day before #582 merged, S13 and S23 would both have been `BC → BW`.

### 31.4 S118's blocker, stated with the capture's own caveat

S118 (*"Anonymous intelligence may not be reverse-linked to a Portava account"*) is `BW` because every
contribution carries an `actor_id` that references a profile. 31.1 item 3 notes that the trail read
would find nobody once rotating contributor tokens are stored in that column — which is the shape of
the fix S118 needs, carried by `3002_intel_contribution_identity.sql` and `3003_intel_identity_bridges.sql`.

**Neither appears in the repository's record of what has been applied to production, and that is
NOT evidence that they are unapplied.** The capture says so about itself: it is *"a staleness
tripwire, not an inventory"*, and `census-input-intelligence.md` §31.2 states the same rule — ledger
absence is not evidence of non-application. So: **the repository holds no record of 3002 or 3003
being applied, and this pass may not read production to find out.** S118 stays `BW` and §30's
classification of it stands unchanged. What would settle it is one object probe for the rotating-token
column, recorded in this document with a date.

### 31.5 Headline

**Unchanged: 127 requirements · 113 BC · 13 BW · 0 NB · 1 CV**, exactly as §27 states and §30 restates.
113 + 13 + 0 + 1 = 127. Nothing in this section is a verdict; §30's figures stand.

### 31.6 What would turn this red

- A cohort, stance or evidence read on the claim path that takes rows in one request again: S13 and
  S23 both go to `BW` the same day, and this time the row text says so.
- A projection pass that reports a subject count it did not read, or an expiry reconciliation that
  expires on a partial read.
- Any intel read answering an outage as a fact about the world — the class S34 and S114 name and
  31.3 shows they did not fully cover.
- A capture screen putting a consented person in front of the first-use consent gate on a failed
  read: the toggle re-stamps a consent already given, which is a consent-record defect and not only
  a copy defect.
- 3002 or 3003 applied without S118 being re-read: the row's one stated blocker would be gone and the
  cell would still name it.

- NOT-GRADED: artifacts/api-server/src/lib/intelProjectionScheduler.ts — §31.1 item 2's keyset fix to the five-minute projection pass. No S row grades the pass's scheduling; S67 and S16 grade who WRITES `intel_state_snapshots`, which this does not change.
- NOT-GRADED: artifacts/api-server/src/lib/trailServe.ts — §31.1 item 3's trail read. No S row cites it; its defect class is the one S34 and S114 name, and §31.3 records that rather than resting a verdict on this file.
- NOT-GRADED: artifacts/api-server/src/lib/keysetRead.ts — the shared whole-read helper #582 added for the intel paths. Machinery; no S verdict rests on it.
- NOT-GRADED: travel-buddy-standalone/src/services/intelConsent.ts — §31.1 item 4's client consent read. The server-side consent scope is what S25 and S31 grade; no S row grades a screen's consent copy.
- NOT-GRADED: artifacts/api-server/src/migrations/3003_intel_identity_bridges.sql — §31.4 names it beside 3002 as the pair that carries the rotating-token shape S118 needs. S118's `BW` rests on the `actor_id` reference that 2130 installs, not on either of these files; neither is applied so far as the repository records, and 3002 is already watched here.

## §32 — 2026-10-05 (lane L): S26's "identified-retention ruling" was given (OD-MAP-7); the prepared consent v2 BUNDLES what OD-MAP-6 says to separate. MOVES NOTHING

*Read on branch `claude/mission-l-lead-residual-20261005` (cut from `13170305f`). Documentation
only; `head_commit` is not re-declared.*

### 32.1 S26 is no longer owner-gated

§30 files S26 under *"owner-gated … the identified-retention ruling"*. The owner gave it on
2026-10-04 (OD-MAP-7, `docs/ops/owner-decisions-20261004.md`): *"180 days maximum for pseudonymous
contributions … delete or aggregate afterward. Delete raw source material sooner."* The identified
raw store is tokenised under 3002 (pseudonymous) and its retention is the 180 days 2173 implements;
the anonymous raw store is structurally capped at 72 hours
(`artifacts/api-server/src/migrations/2315_sensing_anon_contributions.sql:172#CHECK (expires_at > created_at AND expires_at <= created_at + interval '72 hours'),`).
So S26 joins §30's first class — implementation complete, awaiting real contributions on a database
with `intel_contribution_retention_enabled` on. **Stays `W`**, for that reason only.

### 32.2 Consent v2, as drafted, cannot be the consent OD-MAP-6 asks for

S39, S24, S18 and S32 wait on *"consent v2 approval"*. OD-MAP-6 (same register): *"Separate consent
for on-device capture, contribution upload, and each secondary use. Make it revocable; don't bundle it
with general app consent."* The prepared disclosure grants all of them in ONE recorded version:
the server maps `sensing_contributions_v2` to `collect, retain, aggregate, surface` together
(`artifacts/api-server/src/lib/sensingConsentScopes.ts:60#[SENSING_CONSENT_V2]: Object.freeze(["collect", "retain", "aggregate", "surface"])`),
and the client text covers passive capture and surfacing in a single grant
(`travel-buddy-standalone/src/lib/sensing/consentDisclosure.ts:80#coversSurface: true,`).

So approving v2 as written would contradict a decision the owner has already taken. What these four
rows need is (a) engineering: a consent record that carries capture, upload and `surface` as
separately granted and separately revocable scopes (the session issuer already intersects scopes, so
this is a change to what one grant may cover, plus very likely a migration), and then (b) the owner's
approval of the split wording — the same kind of approval Discovery's Q15 waits on. Nothing here
grants a scope or changes a constant. Lane L lists the question as Q-L20.

### 32.3 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S26 | W | **W** | §32.1. The ruling it waited on is OD-MAP-7; it now waits only on real contributions with the retention flag on. |
| S39 | W | **W** | §32.2. Waits on a split, separately revocable consent (OD-MAP-6) and the owner's approval of its words, not on approving v2 as drafted. |

## §33 — 2026-10-06 (lane L, wave 6): OD-MAP-6's split consent is BUILT — three separate, revocable grants, server and device — and its words are drafted, pending legal review. MOVES NOTHING

*Measured on branch `claude/mission-l-wave6-20261006`. `head_commit` is not re-declared. Nothing was
applied, flipped or deployed: 3703 is applied nowhere and `sensing_consent_split_enabled` is seeded FALSE.*

### 33.1 What §32.2 said was engineering, done

- **The record.** Migration 3703 creates one row per person and consent — capture, upload, surface —
  each with the version of the words agreed to; a withdrawal keeps the record; service-role only
  (`artifacts/api-server/src/migrations/3703_sensing_consent_grants.sql:60#CREATE TABLE public.sensing_consent_grants (`).
- **Separate, ordered in effect.** Each grant counts only under the words in force; upload counts only
  with capture, surface only with upload, while each stays its own record
  (`artifacts/api-server/src/lib/sensingConsentGrants.ts:128#const upload = capture && counts("upload");`).
  A grant is refused unless the client displayed exactly the version in force
  (`artifacts/api-server/src/lib/sensingConsentGrants.ts:178#if (granted && displayedVersion !== version) return`).
- **Revocable.** Granting needs the flag ON; withdrawing never does
  (`artifacts/api-server/src/routes/sensingConsent.ts:91#if (parsed.data.granted) {`;
  `artifacts/api-server/src/test/sensingConsentGrants.test.ts:266#it("PUT WITHDRAW is always accepted`).
- **The issuer obeys it, and nothing else.** No session without the flag
  (`artifacts/api-server/src/routes/sensingSession.ts:102#const split = await readFlagState(db, "sensing_consent_split_enabled");`)
  or without capture AND upload; `surface` only on its own grant AND the policy in force
  (`artifacts/api-server/src/routes/sensingSession.ts:107#const covered = sessionScopesForGrants(consent.grants, SENSING_ANON_POLICY_V1);`;
  `artifacts/api-server/src/test/sensingSessionRoute.test.ts:233#it("capture without upload, upload without capture`).
  The bundled Quick Signals / v2 path is no longer read: OD-MAP-6 forbids one grant for all three.
- **The device obeys it.** The capture loop starts only under capture and drops every send unless upload
  is in effect, re-checking on foreground and on every Settings change
  (`travel-buddy-standalone/src/services/sensing/installSensingCapture.ts:160#if (disposed || generation !== captureGeneration || !uploadAllowed) return;`);
  three switches in Settings, each OFF until turned on, OFF always reachable
  (`travel-buddy-standalone/src/components/intel/SensingConsentSection.tsx:83#export function SensingConsentSection() {`).

### 33.2 The words (Q-L20)

The lead ruled that each consent names what is captured, where it goes, who sees it and how to turn it
off; lane L's draft is `docs/contracts/sensing-consent-split-v1.md`, approved by the lead in review and
**pending legal review** (`docs/ops/lead-rulings-20261006.md`). Legal review is a beta-launch sign-off,
not an approval the team can give.

### 33.3 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| S39 | W | **W** | §33. The split consent exists; what remains is the legal sign-off on its words, 3703 applied and the flag turned on — and, for surfacing, a policy that grants `surface`. |
| S24 | W | **W** | §33. Same consent blocker removed in code; the publisher still has no real aggregate to guard until contributions flow. |
| S18 | W | **W** | §33. The consent the issuer needs now exists in code; the ops item `SENSING_CONTRIBUTOR_PEPPER` and the sign-off remain. |
| S32 | W | **W** | §33. As S18. |

### 33.4 Cited, not graded (check:census-scope-coverage)

- NOT-GRADED: artifacts/api-server/src/migrations/3703_sensing_consent_grants.sql — §33.1's consent record; unapplied, so no verdict moves on it.
- NOT-GRADED: artifacts/api-server/src/lib/sensingConsentGrants.ts — §33.1's consent rules; graded when the rows above move.
- NOT-GRADED: artifacts/api-server/src/routes/sensingConsent.ts — §33.1's consent routes; graded when the rows above move.
- NOT-GRADED: artifacts/api-server/src/test/sensingConsentGrants.test.ts — §33.1 cites it as the evidence for the split consent; no verdict moves on it.
- The November 9 release now watches the area-sensing settings component. The historical verdicts in this section remain tied to the dated evidence above.

## §34 — 2026-10-07 (lane L, wave 6): §33.1's "the device obeys it" stated at the strength of its evidence; a repeated withdrawal keeps its first stamp. MOVES NOTHING

*Last statement wins over §33.1 where they differ.*

- **"The device obeys it" (§33.1) is proven statically, not by behaviour.** The evidence is of two kinds:
  - the pure decision (`travel-buddy-standalone/src/lib/sensing/consentSplit.ts:86#export function sensingCaptureDecision(`), tested
    over every consent state;
  - source tripwires that read `installSensingCapture.ts` for the send guard and the Settings re-check.

  No test drives `installSensingCapture` with a fake transport to show that a submit is dropped. Read
  §33.1's bullet as "the device code is written to obey it, and the decision it uses is tested". A
  behavioural test of the installer is owed.
- **A repeated withdrawal does not rewrite when the person withdrew.** The guard was already in the code,
  and a test now covers it
  (`artifacts/api-server/src/test/sensingConsentGrants.test.ts:178#it("withdrawing twice keeps the FIRST withdrawal's stamp`).
  Withdrawing twice keeps the first `withdrawn_at`, and the second write does nothing. Withdrawing a consent
  that was never granted writes nothing either. With the guard removed, that test is red.

No row moves. S18, S24, S32 and S39 stay `W` for §33.3's reasons.


## §35 — 2026-10-07 (lane L, wave 6): §34's owed test is written — the installer is driven, and the device obeys OD-MAP-6 by behaviour. MOVES NOTHING

*Last statement wins over §34's first bullet.*

The real `installSensingCapture` now runs against stand-ins: a fake consent reader with its change channel, a
fake capture loop that records the `submit` the installer gives it, and a fake transport
(`travel-buddy-standalone/src/services/sensing/__tests__/installSensingCapture.component.test.ts:111#describe('installSensingCapture obeys OD-MAP-6 on the device'`,
8 cases). The test shows:

- **No loop starts** when capture is not granted, or when the consent cannot be read.
- **Capture alone** runs the loop on the device, and every submit is dropped before it reaches the
  transport.
- **Capture with upload** lets a submit reach the transport.
- **Withdrawing upload** in Settings drops the next submit and resets the transport's session.
- **Withdrawing capture** stops the loop and clears the zone hint. A consent that becomes unreadable on
  re-check does the same.
- **`dispose()`** stops the loop and unsubscribes.

Five mutations of the installer each turn the test red. §33.1's "the device obeys it" is now proven by
behaviour, not only by source tripwires. No row moves; S18, S24, S32 and S39 stay `W` for §33.3's reasons.

## §36 — 2026-10-15: unknown posture grants no audit exemption. NO ROW MOVES

Bounded integration against `5b2a20fdaaafb6805467b4284ae2ac2e63ccdf70`; `head_commit` and all
verdicts are unchanged. The two schema auditors formerly skipped Option-A migration 2481 whenever
Option A was not established, which also exempted unreadable/unrecognized posture. They now require
the positive `sensingPostureOnDisk() === "anonymous_capable"` condition
(`artifacts/api-server/src/scripts/auditMigrationsVsLive.ts:249#if (sensingPostureOnDisk()`,
`artifacts/api-server/src/scripts/checkMissingLiveColumns.ts:337#if (sensingPostureOnDisk()`).
The obsolete negative helper was removed; the existing literal parser still returns `undecided` for
unknown input (`artifacts/api-server/src/scripts/lib/sensingPostureOnDisk.ts:60#export function parsePostureSource`).
The regression executes each extracted gate in a local VM, not either database auditor.
This repairs fail-closed readiness bookkeeping, not sensing ingestion or activation. It is never
permission to apply 2481 under Option B. No sensing policy, importer, grant, schema or flag changed.

All thirteen remain W: **S18, S19, S24, S26, S32, S39, S49, S66, S92, S97, S111, S112, S118**.
S18/S24/S32/S39 still need legal approval of split wording, owner-controlled 3703/release/flag and
pepper provisioning, genuine separate grants and device/contribution evidence; surfacing also needs
its separately approved policy, publication prerequisites and real cohort/consumer evidence.
S19/S97/S111/S118 need the coordinated identity/nullable-subject cutover and actual storage/catalog
proof, not an inference from migration-ledger absence. S26 already has OD-MAP-7's 180-day maximum;
retention activation and real expiry evidence, not a new ruling, remain. S49/S66 need authorized
surface activation and truthful protected-zone/safety-qualified served evidence. S92/S112 need
session/memory/provenance prerequisites, authorized activation, a real eligible closed session and
erasure/recompute evidence. §35's installer tests are already present, not an outstanding code gap.

Worker-local fixture results and this pass's metadata checks are separated in
`docs/ops/small-area-corrections-20261015.md`. No database auditor, migration, deployment or native
device was run here. Historical live observations remain dated observations, not newly checked facts.

## §37 — 2026-10-16: immediate acoustic withdrawal and owned cleanup. NO ROW MOVES

The twelve-file local repair denies capture immediately when a permission intent
starts, before its ordered persistence write
(`travel-buddy-standalone/src/services/sensing/acousticSensingPermission.ts:82#publish({ permission: ACOUSTIC_PERMISSION_DENIED`).
Revision checks prevent delayed storage or OS-permission results from restoring
an obsolete grant. The settings control reports persistence failure honestly;
the installer, recording lifecycle and transport reject stale work. Cleanup is
restricted to the owned temporary recording, serialized with its native work,
and an uncertain release retains a safety hold instead of admitting a successor.
Other microphone users and their permissions are not changed.

Independent review accepts 132 author/neighbor cases and 26 additional probes.
Parent's combined Sensing/Layover run passes 113 tests in five suites with
open-handle detection; it is an overlapping integration subset, not 113 new
requirements. Native hardware, durable storage failure followed by process
death, deployment and actual contribution capture are not certified. In
particular, the startup grant policy is unchanged: a failed durable withdrawal
followed by process death can expose the prior persisted grant again. This
limitation must not be hidden behind runtime-only denial.

The thirteen W rows and §36's legal, policy, migration, release, pepper,
separate-grant and real-device gates remain. No activation, new permission
policy, census grade, total or `head_commit` changes.



## §38 — 2026-11-05: server privacy races, reachable erasure and device boundaries audited. No production certification claimed.

The full current architecture and all 127 canonical rows were indexed in
`docs/sensing/completion-20261105.md`. The recorded 113 C/13 W/1 X counts are preserved;
local tests do not establish live completion. The earlier claim that no engineering
remained was too strong: the fresh audit found the following executable gaps.

- `sensingIngest` stored a contribution before charging its session budget.4006
  now locks session validity, runtime availability, replay admission, insertion
  and charging in one transaction. Expiry uses the clock after locking. A final
  budget retry is free; concurrent new readings cannot exceed the budget.
- `sensingDifferencingGate` read a previous publication and inserted separately.
 4006 binds each publish decision to that exact durable predecessor under a
  cohort lock. Contention triggers bounded reread/re-evaluation, never a blind
  insert. Publication remains OFF and the current policy still denies surface.
- `sensingRevocation` is a new deletion-only transport. Epoch preimages derive
  rotating deletion tokens; no account, device identifier or secret is retained.
  It can atomically revoke the present credential and erase recent contributions
  while the operational flag is OFF. A failure is never reported as success.
  Existing aggregates retain the already-defined de-identified TTL behavior.
- The public ingest now rejects invented independent-group labels and precision
  above the existing six-character client limit. A device's own arbitrary text
  cannot establish independent confirmations. Until an attested grouping source
  is approved/integrated, anonymous group credit is zero and publication fails
  its independence gate. Cohort reads also require exact count completeness;
  malformed responses cannot become empty-world success. Schema presence is
  cached per client, rather than one database's probe authorizing another.
- The client agent independently repaired background/account/withdrawal cleanup,
  aborted transport, late callbacks and durable device-secret/erasure handling.
  Those device lifecycle changes have mounted tests; real hardware evidence is
  still separate.

S 18/S 32/S 33/S 34/S 35: the new admission behavior has local route and real PostgreSQL
proof, but 4006 is unapplied and approved consent/ops configuration are still needed.
S 19/S 97/S 111/S 118: production metadata supplied by the root agent now confirms
3002/3003/3310 applied; do not repeat the old missing-schema claim.4006 adds no
identity column or account FK. S 24: atomic publication is now tested; real
surface-policy, independence and cohort evidence remain prerequisites.
S 26: OD-MAP-7 already decided the 180-day identified contribution maximum; no new
ruling is requested. Its production retention flag remainsOFF. Anonymous rows
retain their 24 h default/72 h cap and existing registered sweeps.
S 39: split-consent schema 3703 is applied, split/publication/presence flags areOFF;
reviewed words and an explicit allowed surface policy remain. S 49/S 92/S 112: the
previously missing projection/session migrations and relevant flags are now
present/on according to Nov 5 metadata; end-to-end eligible evidence is required,
not another schema invention. S 66 needs a real safety-precedence scenario.
S 17: the public HTTPS health endpoint returned 200 and served HSTS at 08:30:16 UTC;
project-specific encrypted-at-rest attestation remains external.

The new exact import inventory admits only two narrow modules:
`lib/sensingAtomicAdmission.ts` for the existing insertion path, and
`routes/sensingRevocation.ts` for proof-authorized erasure. It does not admit a
second insertion transport, account lookup, permanent identity link, canonical
intel writer, Memory producer or publication permission. Required localPG and
router checks are registered in the main API suite and mandatory native CI gate.

### 2026-11-05 release evidence reconciliation

The named paths cover atomic admission/revocation, secure device-secret extraction, erasure retry/rotation and capture holds, plus current-world/live-reference consumers and their controlled tests. The reuse map has citation-only relocation. The complete S-row reconciliation and retained grades are recorded in the Sensing completion report. These implementations do not decide consent wording, independent-device evidence, erasure policy, publication enablement or observed production retention; no collection/publication claim follows from freshness registration.

No row, total, scope-coverage floor or citation threshold is promoted by this reconciliation. The original head_commit remains the measured baseline. Source citations were relocated using unchanged source identity or exact anchors; changed claims are explicitly qualified where reconciled. The named-file acknowledgement ledger records this bounded review. Read the linked release evidence for current implementation and its remaining boundaries.

### November 9 release evidence

The recording stamp certifies the uploaded video and its publication through a separate opt-in recording challenge. It creates no sensing observation and assigns no location, corroboration, presence, identity or trust evidence. Sensing collection and publication criteria are outside this attestation.

Sensing requests use a session-aware bounded transport. The change covers local cancellation and stale results. Physical sensor availability and deployed latency still require separate measurement.

Foreground area location is requested from the Area sensing settings control. Acoustic metering has a separate off-by-default control and still requires microphone permission and applicable capture consent. Session generations fence stale callbacks. Bounded transport ends waits and retries eligible transient failures. See `travel-buddy-standalone/src/components/intel/SensingConsentSection.tsx:71#areaLocationAccess(true)`, `travel-buddy-standalone/src/components/intel/AcousticSensingSection.tsx:16#export function AcousticSensingSection` and `travel-buddy-standalone/src/services/sensing/sensingRequest.ts:16#return await Promise.race`. The transport and permission fixtures do not establish real-device measurements.

## Review of the changed files (2026-12-28): statements that are out of date — NO ROW MOVES

Every file this report counts and that the repairs of December 28 changed was read against the rows that rest on it.
No verdict and no count changes. The earlier text stays as it was written; the sentences below replace it where they differ.
Nothing was run on a device or on a hosted database for this review.

- Line 5741. A Compass turn does not carry the device's own coarse zone by itself, even while capture runs. It carries a zone only when the traveler has chosen the area for that one question on the Compass tab, and only if it is still the zone the running capture reports (`travel-buddy-standalone/app/(tabs)/ai.tsx:250#const includeArea = !plan && !promptOverride && selectedArea`); the choice is cleared with each question sent. Both ask paths send a zone that was passed to them and add none (`travel-buddy-standalone/src/services/sensing/sensingZoneHint.ts:32#export function withSensingZone`, `travel-buddy-standalone/src/services/compass.ts:763#...withSensingZone(opts)`, `travel-buddy-standalone/src/services/compass.ts:939#...withSensingZone(opts)`). What the server does with a zone it receives is as described; S39 stays W.

## Source review, 29 December 2026

A live card retry uses the thread, sender and earlier message when deciding what can be returned. A deleted card cannot restore its old contents. A caller’s own help status can survive the end of a trip or event without extending presence for the other participants. See `artifacts/api-server/src/routes/telegraphLiveReferences.ts:295#function findEarlierCard` and `artifacts/api-server/src/routes/circle.ts:1671#isOver(ends)`. Since 1 January 2027 every other status and place has an end too: a day after it was shared where the trip or event has no last day (`artifacts/api-server/src/lib/circlePresenceExpiry.ts:10#const isOpenCall =` names the one exception).

The Wall reads the immediate availability expiry when selecting Buddies for a context thread and for Live For You. This narrows which offers appear. It supplies no new observation of a person’s location. See `artifacts/api-server/src/services/wall/ContextThreadService.ts:703#await whereAvailableNow` and `artifacts/api-server/src/services/wall/LiveForYouService.ts:532#await whereAvailableNow`.

## Live claim review, 30 December 2026

Section 28 supersedes the opening observation about a missing writer. Administrators have gated promotion and withdrawal paths. Current hosted switches and release counts remain unverified. The shared display reader caches successful release rows for up to 30 seconds of server time and reevaluates their expiry at the requested time. Clearing the cache prevents an older request from restoring it.

The neighbourhood pulse in §28.2 counts privacy-eligible, unexpired crowd snapshots only when the zone and claim type are released. An unreadable release list produces an error. For S79, Compass refreshes the release list before preparing live evidence for a stored answer. The extra check on a stored page can refuse reuse even where an older schema still supports a fresh read by scope key. See `artifacts/api-server/src/lib/liveClaimRead.ts:256#t >= _promotedScopeCache.at`, `artifacts/api-server/src/routes/intelReadModels.ts:360#const released = await onlyReleasedScopes`, `artifacts/api-server/src/routes/compass.ts:2037#forgetReleasedScopes()` and `artifacts/api-server/src/lib/liveClaimRead.ts:735#r.endUnknown`.

## Joined source review, 30 December 2026

S47 describes a shared display reader. Trip Pulse and opportunities use it too. The neighbourhood aggregate filters eligible snapshots by released zone and claim type. An unreadable release list produces an error. A separate crowd warning can exclude a place without authorizing a label.

For S79, S85 and S87–S89, Ask, new session evidence, new Layover cards and new Telegraph shares refresh releases before storing live content. The safety scan refreshes them per subject. The sharing test checks withdrawal on a later share, which leaves delivery of an earlier card outside its scope. See `artifacts/api-server/src/routes/intelReadModels.ts:360#await onlyReleasedScopes`, `artifacts/api-server/src/routes/adminSafetyCandidates.ts:135#forgetReleasedScopes()`, `artifacts/api-server/src/routes/experienceSessions.ts:301#forgetReleasedScopes()` and `artifacts/api-server/src/routes/telegraphLiveReferences.ts:152#forgetReleasedScopes()`.

S79 refreshes releases in the Compass constraint stage. The safety scan test files two reports and then none on the next scan after withdrawal. The anonymous storage fixture checks for the issuing profile column where a case needs it and relies on profile deletion to remove sessions. Neither fixture changes the privacy rule. See `artifacts/api-server/src/compass/CompassLiveConstraints.ts:820#forgetReleasedScopes()`.

## Source review, 30 December 2026

**Neighbourhood pulse and scope withdrawal.** The pulse now selects the zone and counts only snapshots released for that zone and claim type. An unreadable release list produces `db_error`, distinct from an empty pulse. Display reads may reuse release rows for 30 seconds, checking expiry at read time. Clearing that memory also prevents an older in-flight read from filling it again. The invalidation is local to the process. See `artifacts/api-server/src/routes/intelReadModels.ts:360#onlyReleasedScopes` and `artifacts/api-server/src/lib/liveClaimRead.ts:699#function forgetReleasedScopes`.

**S79, S85 and S87–S89.** Compass clears remembered releases when preparing live evidence for a page or notice and before reading the kernel and claims for a stored answer. A feed section carries `liveReadAt`. Reuse of a page with that timestamp requires a fresh gate and release check, including a one-minute allowance for a withdrawal already underway. A later promotion or an unreadable list also prevents reuse. Layover recommendations, experience sessions, safety scans and new Telegraph shares clear the remembered list before reading claims for storage. See `artifacts/api-server/src/lib/liveClaimRead.ts:733#function liveReleaseEndedSince` and `artifacts/api-server/src/compass/CompassLiveConstraints.ts:820#forgetReleasedScopes()`.

The route tests first establish a successful read. After withdrawal, the next safety scan files zero additional reports. A second experience-state share after withdrawal or a failed scope read returns `nothing_to_reference` and leaves just the first card. This checks new writes, without claiming that a withdrawal erases prior messages. See `adminSafetyCandidatesRoute.test.ts` and `telegraphLiveReferencesRoute.test.ts`.

**Capture and retention.** The new root browser host leaves the sensing capture installation unchanged. During API shutdown, calibration, intelligence retention, memory projection, sensing publication and sensing retention stop starting new passes. Active passes share the server's shutdown deadline. The anonymous store tests that write an issuing profile check for migration 2481 and rely on profile deletion to remove those sessions. The test requirement supplies no evidence of deployment. No grades change in this review.

## Review of the changed files (2026-12-31): nothing out of date — NO ROW MOVES

Ten counted files changed with the December 2026 redesign. Each was read from its last reviewed version to today and compared with the rows that rest on it.
No verdict, no count and no sentence changes. Nothing was run on a device or on a hosted database for this review.

- What changed is look and wording: the Compass tab, the consent and capture sections, the prompt settings, the app shell and the icon background colours in `travel-buddy-standalone/app.json`. The label of an unconfirmed source now reads "Traveler report, unverified" (`artifacts/api-server/src/lib/intelContracts.ts:59#firsthand_unverified: "Traveler report, unverified"`); no row quotes the old spelling.
- What the rows rest on is in place. A Compass question carries an area only when it was chosen for that question (`travel-buddy-standalone/app/(tabs)/ai.tsx:250#const includeArea = !plan && !promptOverride && selectedArea`), the area location is asked for only from its own control (`travel-buddy-standalone/src/components/intel/SensingConsentSection.tsx:71#areaLocationAccess(true)`), and the acoustic control stays separate (`travel-buddy-standalone/src/components/intel/AcousticSensingSection.tsx:16#export function AcousticSensingSection`).

## Postcard upload review, 31 December 2026

The root layout changed only the comment on MediaUploadResumeSetup. Sensing still installs the same capture hooks and observes the same permissions and retention rules.
