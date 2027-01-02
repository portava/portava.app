# Portava Wall — Requirement Census
> **2026-11-05 release status:** The grades and percentages below are historical, not a newly measured current architecture percentage. PR822 changes are recorded in [20261105-local-visual-review.md](../wall/measurement/20261105-local-visual-review.md); named-path reconciliation preserves the prior grades without certifying the new release against every requirement. **Current count since 2026-12-31: 197 built and correct, 3 built but wrong, 0 not built, 5 cannot be verified, of 205; see the last section.**
| Field | Value |
| --- | --- |
| **Spec** | `docs/specs/Portava_Wall_Engineering_Architecture_and_Design_Spec.txt` (§1–41), `.docx` original authoritative |
| **Tree censused** | `claude/portava-continuation-uqta94`, working tree at `ebe72b34`. Sibling agents committed the shared tree during this pass (HEAD is now `2d40aece`); `git diff ebe72b34..2d40aece` over every Wall, Passport, trust and availability path cited below is **empty**, so every verdict holds at HEAD. |
| **Method** | Requirement-level, four buckets, one bucket per requirement. Every BUILT verdict cites a file:line that was opened and read. |
| **Database** | Not queried. Storage facts are the ones supplied as ground truth. |

## Headline

| Measure | Value |
| --- | --- |
| `head_commit` | `1fe72289b` — RE-DECLARED 2026-09-15 at the squash merge of PR #482. The previous value was `4a16cfcc681e3e7a81ee9f8dde1645698fd424b3`, a commit on the pre-merge branch. **The squash made it an orphan**: it still exists in a clone that fetched the branch, but it is on no line of history leading to `main`, and `check:census-freshness` refuses an orphan because the check would pass locally and fail in a fresh clone. Nothing about this census was re-measured and NO verdict moves — `1fe72289b` is the commit its previous declaration's tree became, so zero counted files have changed since it. The prior declaration and its reasoning follow. — **RE-DECLARED 2026-09-15**, replacing `42aeac38`. `4a16cfcc6` is the newest commit that edits THIS DOCUMENT, and it is a descendant of every commit that touched a file this census counts: the nineteen counted files that changed after `42aeac38` all landed at or before it, and `git diff --name-only 4a16cfcc6..HEAD` over this census's whole `CENSUS_SCOPE` is **empty** — zero counted files, verified 2026-09-15 at HEAD `80e06702`. **THIS IS A RE-DECLARATION AND A TARGETED RE-READ, NOT A FULL RE-MEASUREMENT.** What it certifies: the four commit groups that aged this document were opened one by one and the rows each of their files carries were re-derived — see §12, which names every file, what changed in it, which rows cite it and why. **No verdict moved: 199 C / 0 W / 0 N / 6 X stands.** What it does NOT certify: that the 199 `C` rows were re-executed. They were not. §12 re-read only the rows the changed files carry; every other row still rests on the §6, §7, §9, §10 and §11 passes and on `check:doc-citations`, which proves a cited line exists and never that the sentence about it is still true. **PRE-SQUASH HAZARD, stated because this is the second time this row has had to be moved for it.** `4a16cfcc6` is a commit on `claude/sweet-fermat-fmx7up`, not on the default branch. It is resolvable today — it is pushed, so unlike `9f8122ff` it is not orphaned in a fresh clone — but this repository SQUASH-MERGES, so the moment this branch lands, `4a16cfcc6` stops being an ancestor of `main` and `check:census-freshness` will report *"exists in THIS clone but is not an ancestor of HEAD"*. **Whoever squashes this branch must re-declare this row at the squash commit**, exactly as 2026-09-10 did, and state there what changed in between. There was no post-squash alternative: the newest squash reachable from here is `014a25d56` (#481), which PRE-DATES three of the four commit groups §12 grades, so declaring it would have been a falser statement, not a safer one. The acknowledgement that `42aeac38` carried is spent — an acknowledgement whose `since` no longer matches makes the checker FAIL on mismatch — and has been moved, argument intact, into the `retired` array of `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`. *The declaration this replaces, kept verbatim because these rows chain:* “`42aeac38` — RE-DECLARED 2026-09-10 from `9f8122ff5ed233a367fda6431589c9cb97df7979`, the working-tree commit this census was measured at. It was necessary because `9f8122ff` is PRE-SQUASH — this repository squash-merges, so it is an ancestor of nothing, is on no remote branch, and `check:census-freshness` could resolve it only on the clone that wrote it (`CENSUS_HEAD_COMMITS_UNREACHABLE_IN_CI`). Reproduced 2026-09-10 in a fresh clone of this branch: `git diff 9f8122ff..HEAD` aborts with `Invalid revision range`, and the check reported this census as unreadable rather than checking it. `42aeac38` is #476's squash, where this document's content reached `main`. **This is a RE-DECLARATION, not a re-measurement.** ONE counted file changed between `9f8122ff` and `42aeac38`: `travel-buddy-standalone/src/features/wall/components/__tests__/WallPromotionDisclosure.component.test.tsx`. The move is defensible only because it was re-verified mechanically on 2026-09-10 over `9f8122ff..42aeac38`: filtered to lines that are neither comment nor blank, that diff is EMPTY against a `--stat` of 4 insertions and 3 deletions — the edit rewords a `jest.mock` header so it begins with the literal word NOTE, which is what `check-test-mocks.mjs` requires. It is the TEST for W178; the verdict rests on the producers and render sites, none of which it touches, and a comment can neither render a disclosure nor assert one. The full argument is preserved under `retired` in `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`, where it had been written as an acknowledgement. **Changed by the Trips lane, not this one**, because CI could not run this check against this census at all until it was; nothing else in this document is touched, and reverting it costs only the check.” |
| **Denominator (testable requirements)** | **205** |
| BUILT-AND-CORRECT | **199** |
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |
| **CONSTRUCTED%** = (correct+wrong)/denominator | **199 / 205 = 97.1%** |
| **CORRECT%** = correct/denominator | **199 / 205 = 97.1%** |
| CANNOT-VERIFY share | **6 / 205 = 2.9%** |

**These are the §10 numbers (2026-09-14), counted from the rows in §2 as they now
stand.** They differ from the §9 headline by ONE row: W166 moved W→C when the
owner ruled on the brand palette (`docs/architecture/brand-palette-decision.md`)
and the colour half of the clause was re-read against the ratified accent. The
Wall now has **no BUILT-BUT-WRONG row at all**, so CONSTRUCTED and CORRECT are
the same number and the whole remainder is CANNOT-VERIFY. The §6, §7 and §9
figures below are preserved as the dated records of those passes and are NOT
restated — see §10 for what moved and why, and §10.3 for what the ruling did
**not** close.

Those five numbers are COUNTED FROM THE ROWS in §2 at the commit named above,
not carried forward from the previous pass and adjusted. The distinction is not
pedantic: the layover census's headline summed to 299 against a denominator of
296 for exactly that reason — moves were added to an old headline instead of the
rows being recounted — and `check:census-integrity` now refuses a census whose
`C + W + N + X` does not equal its stated denominator. 199 + 0 + 0 + 6 = 205.

The figures BEFORE the §6 recensus, for comparison: 188 / 7 / 1 / 9, i.e. 95.1%
constructed and 91.7% correct at `ebe72b34`.

**Verdict on "~96% complete — 38 of 41 spec sections fully built": the
percentage survives a much finer mesh; the section count is now an
understatement; and the framing hides one thing that matters.**

I did not set out to land near 96 and I would have said so had I landed
elsewhere. At a 205-cell denominator the Wall measures **95.1% constructed**,
which is within noise of the certification's 96.3%. That is a genuinely
unusual result — a coarse score that holds up when you refine the grain
five-fold — and the reason it holds is that the Wall's gaps really are narrow.

Three corrections, in descending order of importance:

1. **"38 of 41" is now too low.** All three sections the certification called
   PARTIAL (§16 two clocks, §19 contextual opportunity, §31 prefetch) have since
   acquired the exact producers its own completion conditions demanded. At the
   section grain the honest count today is **41 of 41**. The certification is
   stale in the *built* direction.
2. **95.1% constructed is not 91.7% correct.** Seven requirements inside
   sections the certification scores BUILT do not do what the spec asks — three
   of §2's eight named real-world actions among them. A 41-cell denominator has
   no cell in which to record "exists and is wrong", so those seven are
   invisible in the certification and visible here.
3. **The most important facts about the Wall are not construction facts at all.**
   Six deployment realities (§3 below) decide whether any of this runs: the whole
   surface is flag-dark, the Live strip's primary kind reads a deliberately-empty
   allowlist, `experienceAt`'s writer is behind another flag, and the §32
   telemetry sink is not deployed. The certification acknowledges the first and
   is silent on the rest.

---

## 1. Denominator: how 205 was counted

One requirement = one independently testable assertion. The rule, applied
identically to both specs in this pair:

- **A bullet that asserts a required property or behaviour = 1 requirement.**
  ("No stale live labels", "Blocked users are excluded from feed…").
- **A table row that names a required artifact, condition or behaviour = 1
  requirement.** §4's six live-object kinds are six requirements; §30's ten
  ownership rows are ten; §34's seven failure modes are seven.
- **A declared TypeScript interface = 1 requirement for the contract**, unless a
  member carries independent behaviour, in which case that member is counted
  separately (§15's seven policy fields are seven, because each names a distinct
  enforcement).
- **A named endpoint, service, phase or test family = 1 requirement.**
- **Narrative, rationale and restatement = 0.** §1's "canonical principle" and
  §41's closing rule contribute one requirement each only where they name a
  structure that must exist.

Per-section counts: §1:1 §2:7 §3:2 §4:13 §5:3 §6:2 §7:6 §8:2 §9:1 §10:5 §11:5
§12:1 §13:7 §14:2 §15:7 §16:2 §17:5 §18:1 §19:6 §20:5 §21:5 §22:1 §23:7 §24:1
§25:6 §26:6 §27:1 §28:5 §29:1 §30:10 §31:6 §32:12 §33:7 §34:7 §35:10 §36:6 §37:6
§38:10 §39:7 §40:7 §41:1 = **205**.

**Method caveat inherited from `src/scripts/checkWriterlessReads.ts`:** a
`from("table")` grep misses variable and RPC access, and that script itself
declares that a dynamic `.from(expr)` anywhere makes writer attribution
INCOMPLETE. Where a verdict below turns on "nothing writes X" I read the writer
sites rather than counting greps, and I say so.

---

## 2. Requirement-by-requirement

Verdict key: **C** = BUILT-AND-CORRECT · **W** = BUILT-BUT-WRONG · **N** =
NOT-BUILT · **?** = CANNOT-VERIFY. Backend paths are relative to
`artifacts/api-server/src/`, client paths to
`travel-buddy-standalone/src/features/wall/` unless stated.

### §1 Product Definition

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W1 | The Wall is a primary social surface that stays a social feed | C | `components/WallScreen.tsx:131-159` composes header→mode→feed; `components/WallFeed.tsx:163` renders projections through a `FlatList` whose header (live strip, quick media) is an optional `ListHeaderComponent` — the feed has no dependency on any intelligence surface. |

### §2 Wall Jobs

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W2 | Familiar low-friction feed for Posts, video, Postcards, Shared Moments, people, network activity | C | `routes/wall.ts:1108#opportunitiesLoaded` runs the Post spine plus postcard/video/shared-moment/opportunity loaders in one `Promise.all`; `components/WallObjectRenderer.tsx:103#WallObjectRenderer` dispatches all seven types. |
| W3 | Small persistent Live For You surface above the feed | C | `components/WallScreen.tsx:124#LiveForYouStrip` places `LiveForYouStrip` inside the list header, above the feed; `services/wall/LiveForYouService.ts:76#MAX_LIVE_FOR_YOU` `MAX_LIVE_FOR_YOU = 4`. |
| W4 | Ranked random discovery without forcing chronological consumption | C | `services/wall/WallRankingService.ts:307#rankForYou` orders by composite score with a session-seeded tiebreak (`:291#seededKey`), never by time alone. |
| W5 | Strict chronological Following mode | C | `services/wall/FollowingFeedService.ts:105#buildFollowing` `buildFollowing`; `:74#compareDesc` `compareDesc` sorts `publishedAt` DESC + `canonicalObjectId` DESC, no relevance term. |
| W6 | Contextual intelligence attached only when it materially improves the object | C | `services/wall/ContextThreadService.ts:111#shouldAttachContextThread` — the eight-condition gate, default false. |
| W7 | Social content → optional real-world actions: see place, save, add to Trip, join, message, map, ask Compass, book a Buddy | C | **All eight have a server producer.** `see_place` `services/wall/WallProjectionService.ts:268#see_place` · `save` `:257#save` — no longer a client-local toggle: the projection carries server-resolved `viewerSaved` and the client writes through the canonical `post_saves` endpoint (`routes/mediaFeed.ts:2587#post_saves`, client `components/objects/wallItemShared.tsx:239#saveItem`) · `add_to_trip` `services/wall/ContextThreadService.ts:435#add_to_trip` · `join` `services/wall/LiveForYouService.ts:793#join` — handed to the canonical event surface, where `POST /events/:id/join` runs its own eligibility/capacity gate; the Wall never joins on the viewer's behalf · `message` `WallProjectionService.ts:318#message` — offered ONLY on a Buddy opportunity, where the consolidated RAB booking gate has already established the viewer may transact with that Buddy; the Wall does not re-derive `canMessage` (13 reads/target) for ordinary posts and offers no action rather than one that fails · `open_map` `ContextThreadService.ts:779#open_map` and `LiveForYouService.ts:200#open_map` · `ask_compass` `WallProjectionService.ts:278#ask_compass` · `book_buddy` `:294#book_buddy`. **Moved W→C in the §6 recensus**: at `ebe72b34` `join` and `message` had no producer and `save` persisted nothing. |
| W8 | Preserve distinct identities of Postcards / video / Moments / normal Posts | C | Distinct renderers `components/objects/PostcardWallItem.tsx`, `VideoWallItem.tsx`, `SharedMomentWallItem.tsx`, `SocialPostWallItem.tsx`, dispatched on the discriminant at `WallObjectRenderer.tsx:103#WallObjectRenderer`. Server precedence keeps the distinct shape: `WallProjectionService.ts:482#dedupeCandidates` (table at `:450#precedence`) ranks `shared_moment`/`postcard` above `video`/`social_post` for the same canonical id. |

### §3 Primary Screen Architecture

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W9 | Header (Portava, current city/context, notifications, Telegraph) → Stories → Live For You → Feed Mode → Social Feed | C | `components/WallScreen.tsx:133-157` in exactly that order; `WallHeader` takes `city`, `onOpenNotifications` (`:140`) and `onOpenTelegraph` (`:141`). |
| W10 | Bottom navigation: Wall, Map, Create, Trips, Passport | C | `travel-buddy-standalone/app/(tabs)/_layout.tsx:457#name="wall"` registers the `wall` tab with `href: wallEnabled ? '/wall' : null`, alongside the existing map/create/trips/passport tabs. (Path spelled out 2026-09-27 so it cannot resolve to the repo-root mock; the lines were already right, and the verdict is unmoved.) |

### §4 Live For You

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W11 | Normally 2–4 items and a single See Live action | C | `services/wall/LiveForYouService.ts:68` `MAX_LIVE_FOR_YOU = 4`, clamped again at `routes/wall.ts:1012-1014`; `components/LiveForYouStrip.tsx` renders one `See Live` control. |
| W12 | Place/area state kind, fresh + confident + user-relevant | C | `routes/wall.ts:685-689` builds `place_state` candidates from the feed's places only; truth comes from `lib/liveClaimRead.readLiveClaimEnvelopes`, whose three fail-closed gates (`lib/liveClaimRead.ts:18-25`) drop expired/below-floor/not-privacy-eligible claims. *Deployment note in §4 below: the promoted-scope allowlist ships empty, so this kind returns nothing in production until a scope is promoted.* |
| W13 | Event state kind, time-valid and relevant | C | `LiveForYouService.buildEventStateLiveCandidates`, delegating to the canonical `routes/mapSearch.loadNearbyEvents` (imported `LiveForYouService.ts:39`) with `eventPhaseAt` timing (`:44-49`). |
| W14 | Hidden Gem kind, protection + disclosure policy satisfied | C | `services/wall/LiveForYouService.ts:395#if (!mayDiscloseGemIdentity(row, null)) continue;` lets only a gem that is public in sensitivity and visibility into the strip; approximate and reveal-after-* gems, shown until the CX3 follow-up, named their exact place. |
| W15 | Social presence kind, viewer authorized for the disclosed granularity | C | `LiveForYouService.ts:79-81` `SOCIAL_PRESENCE_MIN = 2` k-anonymity floor; candidates built from followed people's public posts only. |
| W16 | Buddy availability kind: availability active, service eligible, no precise private coordinate | C | `LiveForYouService.buildBuddyLiveCandidates` behind `isRentBuddyMasterEnabled` (`:57`), `BUDDY_AVAILABILITY_MS = 30 min` horizon (`:85`), city-area subject only. |
| W17 | Trip signal kind, trip-scoped authorization | C | `routes/wall.ts:938#buildTripSignalLiveCandidates(sc, viewerId, viewer.viewerTripIds, placeRefs)` — the viewer's own accepted trips only, because `viewerTripIds` is filled at `routes/wall.ts:298#if (isAcceptedMembership(r) && retainedAccessOf(r)`, which since 2026-12-26 also leaves out a restored record of an ended trip. *(Cited as line 704 until §9 — the call had moved 174 lines and the pointer landed on a blank line. Verdict unchanged; citation repaired and anchored.)* |
| W18 | No generic city-wide firehose | C | `LiveForYouService.ts:71-77` `MAX_SUBJECT_PROBES = 16`, `MAX_PRODUCER_PLACES = 12`; candidates derive from the feed's own places (`routes/wall.ts:940-948`), never a city enumeration. |
| W19 | No stale live labels | C | `lib/liveClaimRead.ts:23-25` drops expired snapshots; `LiveForYouService.ts:110` a `validUntil` in the past is treated as stale and dropped; client `hooks/useLiveForYou.ts` degrades on TTL. |
| W20 | No exact private location leakage | C | `lib/wallProjection.ts:352-357` `LiveForYouItem` carries decision-exposure fields only — no coordinates, contributor ids or exact cohort counts. |
| W21 | No paid placement masquerading as live intelligence | C | A search of `services/wall/` + `routes/wall.ts` for `promoted`/`sponsored`/`is_paid`/`boost` returns nothing outside the unrelated `intel_live_promoted_scopes` allowlist name; there is no paid lever on the strip at all. |
| W22 | Do not repeat a live signal in the feed after it appears in the strip | C | `routes/wall.ts:964-971` builds both the subject set and the `(subject, kind)` signal set, passed into `attachContextThreads`; `ContextThreadService.ts:161-172` `threadDuplicatesLiveStrip` folds it into the gate's `duplicatesLiveStrip`. |
| W23 | Live For You may be ignored; normal scrolling remains fully functional | C | `components/LiveForYouStrip.tsx` returns `null` when empty; it is a header fragment (`WallScreen.tsx:122`), never gates scroll. Test: `components/__tests__/WallScreen.liveDegrades.component.test.tsx`. |

### §5 Feed Modes

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W24 | For You: ranked, non-chronological, optimizing social relevance and quality | C | `WallRankingService.ts:63` `FOR_YOU_SURFACE = "explore"`; `:301-320` ranks the full set then slices. |
| W25 | Following: strict reverse chronology, no relevance reordering, only safety/visibility filters | C | `FollowingFeedService.ts:74-85`; the gate ran upstream (`WallProjectionService.projectObjects:325`), and `routes/wall.ts:868-869` explicitly refuses to apply the intent steer in Following. |
| W26 | For You is the default exploratory experience | C | `routes/wall.ts:952#mode: z.enum(["for_you", "following"]).optional().default("for_you"),`; client `components/WallScreen.tsx:78` `useState<WallMode>('for_you')`. *(The old pointer, line 718, was turned into a bare `}` by this lane's edits. Repaired by reading the claim and anchored; the default itself is byte-identical.)* |

### §6 Feed Object Model

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W27 | The seven-member discriminated union, each member emittable and renderable | C | `lib/wallProjection.ts:512#WallProjection` the union; **all seven have a server producer** — `services/wall/WallProjectionService.ts:365#video`, `:375#social_update`, `:379#discovery`, `:388#social_post` (the `projectOne` switch), `WallCandidateLoaders.ts:380#loadPostcardCandidates`, `:680#loadSharedMomentCandidates`, `:972#loadContextualOpportunityCandidates` (wired at `routes/wall.ts:1134#loadContextualOpportunityCandidates`). Client: `WallObjectRenderer.tsx:103#WallObjectRenderer`, seven cases plus `default: return null`. |
| W28 | `WallProjection` base carries the declared fields | C | `lib/wallProjection.ts:232-252` — projectionId, objectType, canonicalObjectId, actor, publishedAt, experienceAt, visibility, media, text, place, contextThread, actions, ranking. |

### §7 Social-First Composition Rules

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W29 | A normal social post remains a normal social post | C | `WallProjectionService.buildActions:225` seeds only `open_object`; every other action is conditional. |
| W30 | Do not add the full intelligence action stack to every object | C | `WallProjectionService.ts:227-266` — `see_place` only with a place, `ask_compass` only behind its flag, `book_buddy` only for buddy opportunities, `follow` only for discovery objects the viewer does not already follow. |
| W31 | Creator/person visually primary | C | `components/objects/wallItemShared.tsx` `ActorByline` renders first in every object renderer (`WallObjectRenderer.tsx:52#ActorByline`, `VideoWallItem.tsx:83#ActorByline`). |
| W32 | Commercial identity secondary to person identity for Buddies | C | `WallCandidateLoaders.ts` opportunity actor is built from the `profiles` row with the buddy row's `display_name` only as fallback, `isBuddy`/`buddyRole` as secondary marks (`lib/wallProjection.ts:61-64`). |
| W33 | Discovery insertions visually identifiable and explainable | C | Server drops unexplained outside-graph objects (`routes/wall.ts:536-552`); `DiscoveryProjection.discoveryReason` is required (`lib/wallProjection.ts:308-311`); `components/objects/DiscoveryWallItem.tsx` renders it. |
| W34 | Feed rhythm; avoid a uniform stack of identical cards | C | `WallDiversityService.ts:193-194` enforces `postcardSpacingHint` (default 3, `:83`); `:59-70` caps same-actor (2) and same-type (3) within a 6-item window (`:86`). |

### §8 Context Thread

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W35 | A compact attachment beneath an object, rendered only when useful | C | `WallProjectionService.attachContextThreads` attaches at most one thread per object (`ContextThreadService.selectContextThread:202`); client `components/ContextThreadView.tsx` renders below the body. |
| W36 | All eight kinds | C | All eight have readers: `services/wall/ContextThreadService.ts:311#async function readLivePlaceCandidate(` live_place, `services/wall/ContextThreadService.ts:383#async function readTripRelevanceCandidate(` trip_relevance, `services/wall/ContextThreadService.ts:485#async function readSocialPresenceCandidate(` social_presence, `services/wall/ContextThreadService.ts:588#async function readHiddenGemCandidate(` hidden_gem, `services/wall/ContextThreadService.ts:693#async function readBuddyCandidate(` buddy, `services/wall/ContextThreadService.ts:769#async function readMapCandidate(` map, `services/wall/ContextThreadService.ts:819#async function readMemoryCandidate(` memory, `services/wall/ContextThreadService.ts:882#async function readCompassCandidate(` compass. (The 2026-09-04 certification credited five.) *(All eight pointers were stale by §9 — the first landed on `};`. Verdict unchanged; each is now anchored on its own function, so the next move is loud.)* |

### §9 Context Thread Eligibility Gate

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W37 | The eight-condition gate, ANDed, defaulting to false | C | `ContextThreadService.ts:105-117` reproduces the spec's boolean verbatim against `DEFAULT_CONTEXT_THREAD_POLICY` (`:66-70`: minConfidence 0.55, maxAge 6 h, minUtility 0.5). |

### §10 Postcards

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W38 | Distinct typography/layout from standard posts | C | `components/objects/PostcardWallItem.tsx` — paper frame, rotation, date stamp; not the `SocialPostWallItem` shell. |
| W39 | Place and experience date can be prominent | C | `PostcardProjection.storyPresentation` (`lib/wallProjection.ts:281-284`); `experienceAt` populated by `WallCandidateLoaders.ts:475`. |
| W40 | Open Postcard enters the canonical Postcard viewer | C | `components/objects/__tests__/postcardOpenRoute.component.test.ts` pins the route; `wallItemShared.tsx:105` `resolveActionRoute`. |
| W41 | Contextual actions allowed, story presentation stays primary | C | `PostcardWallItem` renders `ContextualActionChips` beneath the card body, never in place of it. |
| W42 | Never rendered as a normal Post with a Postcard badge | C | Distinct projection type produced server-side (`WallCandidateLoaders.ts:467` `objectType: "postcard"`) and given precedence over the Post spine's plain shape (`WallProjectionService.ts:334-341`). |

### §11 Video

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W43 | Inline playback, no mandatory full-screen takeover | C | `components/objects/VideoWallItem.tsx:82-89` mounts `SharedVideoPlayer` inline inside the card frame. |
| W44 | Autoplay only under product policy and user/device conditions; scrolling away pauses | C | `services/videoAutoplayPolicy.ts:60-63` — visible AND !reduceMotion AND userEnabled, always muted; `VideoWallItem.tsx:62-65` feeds it viewport visibility. Test: `objects/__tests__/VideoWallItem.component.test.tsx:101` "pauses when scrolled off". |
| W45 | Tap may enter the dedicated Media Viewer | C | `VideoWallItem.tsx:98#onRequestFullscreen={openViewer}` and `:106#onPress={openViewer}` both call `openViewer`. |
| W46 | Video carries place/time context without claiming to prove current state | C | The video projection carries `place`/`publishedAt`/`experienceAt` only; a current-state label can reach it solely through a Context Thread, which is gated by §9 and sourced from `lib/liveClaimRead`. |
| W47 | Watch time must not become the primary optimization target | C | `WallRankingService.ts:9-30` maps the §14 terms onto the ranker's signals; no watch-time or dwell signal appears in `WallRankSignals` (`:69-88`). |

### §12 Shared Moments

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W48 | Shared Moments enter the Wall as a special social object; visibility follows the underlying consent policy | C | `WallCandidateLoaders.loadSharedMomentCandidates` reads accepted `shared_moment_memberships` and sets `callerVisibilityResolved: true` (`:731`) so the gate still applies eligibility + block; real owner `account_status` threaded (`:727`). |

### §13 Discovery in For You

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W49 | Discovery stays social — explains why, never a naked directory listing | C | `routes/wall.ts:536-552` — an outside-graph object with no explanation is dropped (`continue`), not rendered. |
| W50 | Followed-by / mutual context | C | `routes/wall.ts:301-319` second-degree follow set; consumed as `mutualFollowedAuthorIds` in `WallDiscoveryInsertionService.explainDiscovery`. |
| W51 | Trip or destination relevance | C | `routes/wall.ts:285-298` upcoming/active trip destination cities → `discoveryViewer.tripCities` (`artifacts/api-server/src/routes/wall.ts:741#tripCities: viewer.upcomingTripCities`). |
| W52 | Interest relevance | C | `routes/wall.ts:277-279` viewer interests → `discoveryViewer.interests` (`:517`). |
| W53 | High-quality social content the user likely missed | C | `explainDiscovery` receives like/save/comment counts and `createdAt` (`routes/wall.ts:543-546`). |
| W54 | Hidden Gem content only where disclosure policy allows | C | `routes/wall.ts:495-510` — only `sensitivity_level` in {public, approximate} on an active gem enters `permittedGemPlaceIds`. |
| W55 | Creator popularity must not dominate contributor reliability / real-world relevance | C | `WallDiscoveryInsertionService.explainDiscovery` orders relationship → trip → interest → quality, with popularity last; unexplained-but-popular objects are dropped by W49's rule. |

### §14 For You Ranking

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W56 | ForYouScore composed of the fourteen named terms | C | `WallRankingService.ts:9-28` maps every §14 term to a `DiscoveryRankingService.rankItems` signal; the mapping table is in the file header and the signal struct is `:69-88`. |
| W57 | The objective is not maximum watch time | C | `WallRankingService.ts:63` uses the ranker's `explore` surface profile (exploration/diversity heavy) and supplies no watch-time signal. |

### §15 Feed Diversity Controller

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W58 | maxSameActorInWindow | C | `WallDiversityService.ts:59,81` (default 2), enforced by `enforceCreatorCapsGeneric` + the windowed spacing pass. |
| W59 | maxSameObjectTypeInWindow | C | `WallDiversityService.ts:61,82` (default 3) — the "five videos in a row" rule. |
| W60 | maxContextThreadsInWindow | C | `WallDiversityService.ts:63-68,83` carried on the policy, enforced in `attachContextThreads` (handed the value at `routes/wall.ts:984`) so the excess thread is never built. |
| W61 | minSocialObjectRatio | C | `WallDiversityService.ts:71,84` (0.5), enforced by `pruneDiscovery`. |
| W62 | maxDiscoveryInsertionsInWindow | C | `WallDiversityService.ts:73,85` (2). |
| W63 | postcardSpacingHint | C | `WallDiversityService.ts:74,83` and enforced at `:193-194`. |
| W64 | liveStripDeduplication | C | The policy *field* was deliberately removed as a permanent no-op (`WallDiversityService.ts:24-41` explains why: diversity runs before the strip exists); the *rule* is enforced earlier and more completely in `ContextThreadService.threadDuplicatesLiveStrip:161-172`, which dedups every place-anchored kind rather than only `live_place`. |

### §16 Two Clocks

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W65 | Ordering uses `publishedAt` for chronological Following | C | `FollowingFeedService.ts:11-14` ("never experienceAt") and `:74-85`. |
| W66 | `experienceAt` separately displayed when the experience time differs | C | **Now has a real producer**, contrary to the 2026-09-04 certification: `WallCandidateLoaders.loadCapturedAtByEntity:201` reads `media_attachments → media_assets.captured_at`; assigned at `:469` (postcards) and `:721` (shared moments), each *only when it differs from publishedAt*. The upstream writer is `artifacts/api-server/src/routes/posts.ts:162#const capturedAt =` → `recordMediaAssetDetailed(… capturedAt)` (`artifacts/api-server/src/routes/posts.ts:300#const canonicalWrite = canonicalModerationAtBirth(sc).then(async atBirth => {`, field at `artifacts/api-server/src/routes/posts.ts:316#capturedAt,`). Client shows "Happened …" only on a difference (`components/objects/wallItemShared.tsx` `ActorByline`). *Chain caveat under §4 below: `recordMediaAssetDetailed` is gated on `media_canonical_enabled` (`artifacts/api-server/src/lib/mediaAssets.ts:328#if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return NONE;`).* *(The two `routes/posts.ts` pointers were stale by §9 and the path was ambiguous across three copies of the file in this tree; re-read and fully qualified. Verdict unchanged.)* |

### §17 Global Input Intelligence Integration

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W67 | Consumes the platform-wide layer; no separate Wall autocomplete engine | C | `services/wall/WallSessionIntentService.ts` delegates parsing to the `lib/inputAssistance` gateway; the Wall owns no tokenizer. |
| W68 | Typed intent creates a temporary Wall session context | C | `routes/wall.ts:798-812` — a per-request `session_intent` is parsed fresh and never persisted; otherwise the stored intent applies. Store: `wall_session_intents` (migration 2271), written at `artifacts/api-server/src/services/wall/WallSessionIntentService.ts:341#await sc.from("wall_session_intents").upsert(`, deleted at `artifacts/api-server/src/services/wall/WallSessionIntentService.ts:365#await sc.from("wall_session_intents").delete().eq("user_id", userId);` and on account deletion (`artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1243#delete_wall_session_intent`). *(Cited as line 1068 until §8. That line was never this step — see §8.1.)* *(The delete pointer read `:213` until §12 and had been wrong since `6decd4082`; at that commit line 227 became the `generateSuggestions` call, which is REAL CODE, so no checker could see it. Re-read and repointed to :365, and both pointers are anchored now so the next slide is machine-visible — see §12.2. Verdict unchanged.)* |
| W69 | Canonical entities become structured filters, not raw strings | C | `lib/wallProjection.ts:401-417` `StructuredIntentFilter` carries `kind` + `entityId`; residual text stays in `keywords`. |
| W70 | Clearing the intent restores the prior Wall state | C | `routes/wall.ts:1085-1099` `DELETE /wall/session-intent` → `clearStoredIntent`; client `hooks/useWallSessionIntent.ts` re-fetches unsteered. |
| W71 | Voice input and typo normalization use the same global engine | **?** | **The Wall's half of this contract is now executed rather than asserted; the other half has no producer anywhere in the repository.** TYPO NORMALIZATION — proven end to end at the Wall: `artifacts/api-server/src/test/wallSessionIntent.test.ts:203#a misspelling typed into the Wall reaches the database ALREADY typo-normalized` runs the REAL shared gateway over a supabase fake that records every filter string it issues, and shows that `bankok street food` typed into the Wall arrives at the query layer as **bangkok** and never as the misspelling. The alias table is the shared engine's — `artifacts/api-server/src/lib/inputAssistance/searchQueryHelpers.ts:148#export function applyAliases(q: string): string {`, applied at `artifacts/api-server/src/lib/inputAssistance/queryNormalizer.ts:565#applyAliases(romanized)`, reached from the gateway at `artifacts/api-server/src/lib/inputAssistance/gateway.ts:271#normalizeQuery` — and the Wall owns no copy of it: `artifacts/api-server/src/test/wallSessionIntent.test.ts:221#the Wall itself owns no alias / typo table` scans `services/wall/**` + `routes/wall.ts` and refuses `SEARCH_ALIASES` / `applyAliases` / `normalizeLocationName`. VOICE — there is nothing to inherit: `grep -rniE 'voice\|speech\|dictation'` over `artifacts/api-server/src/lib/inputAssistance/` returns nothing, and neither `expo-speech` nor `react-native-voice` is a dependency of `travel-buddy-standalone`. The Wall cannot tell a transcript from a keystroke, and that is pinned too (`artifacts/api-server/src/test/wallSessionIntent.test.ts:248#the Wall has no source-specific text path`, two text ingresses, both `await parseIntent(`), so no Wall-side change can affect this verdict in either direction. **WHAT WOULD TURN THIS RED:** a speech-capture surface that produces text and hands it to `generateSuggestions`, built and graded by the **Global Input Intelligence** lane on `census-input-intelligence.md`. Until one exists this `?` is a SCOPE statement about another spec's tree, not a Wall gap — and it is now a scope statement with the Wall's side of the contract under test. |

### §18 Stories / Quick Media

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W72 | Lightweight top row of short-lived media from followed people; not the main Media system; must not compete with Live For You | C | `routes/wall.ts:1739#"/wall/quick-media",` → `routes/wall.ts:1757#row = await loadQuickMediaRow(sc, user.id, { limit });` (24 h window, bounded by `MAX_QUICK_MEDIA_ITEMS`), fail-soft to an empty row; client `hooks/useQuickMedia.ts`, `components/QuickMediaRow.tsx` renders nothing when empty and opens the canonical media viewer (`WallScreen.tsx:118-120`). *(§15: the route now calls `loadQuickMediaRow` rather than `loadQuickMediaItems`, which survives as a thin items-only wrapper at `services/wall/WallCandidateLoaders.ts:1243#export async function loadQuickMediaItems(`. The window, the cap, the fail-soft empty row and every gate are byte-identical; what is new is that the row can say WHY it is empty, so an outage stops reading as "nobody you follow posted".)* |

### §19 Rent a Buddy Integration

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W73 | Buddy Dispatch from someone followed or engaged with | C | `WallCandidateLoaders.loadContextualOpportunityCandidates` — engaged-buddy set from the viewer's own `rent_buddy_bookings`, then `isDispatch = followedCreatorIds.has(userId) \|\| engagedBuddyIds.has(profileId)`. |
| W74 | Temporary "I'm Around" availability matched to interest/context | C | Same loader: `available_now === true` re-checked in memory, `available_now_until` horizon enforced, `inContext` from current city + upcoming trip cities, `matchCategory` against viewer interests. |
| W75 | Buddy experience media as social content | C | `buddyMediaToDisplay(row)` populates `media` on the opportunity candidate. |
| W76 | Context Thread beneath a place/nightlife post when human help is materially useful | C | `ContextThreadService.readBuddyCandidate:659` — city granularity only, honest `available_now` only, behind `wall_rab_integration_enabled` AND the RAB master (`services/wall/wallRabGate.ts`). |
| W77 | Never expose precise Buddy coordinates; approved area / service zone only | C | The opportunity carries `opportunityArea` = city plus at most `MAX_ZONE_LABELS` named meetup zones; `WallProjectionService.ts:255-266` passes only `params: { area }`. No lat/lng path exists. |
| W78 | Paid Buddy promotion cannot alter factual Live Intelligence confidence | C | The buddy strip producer takes availability only from `available_now` with its end time `available_now_until` (the shared rule `whereAvailableNow` in `lib/buddyAvailableNow.ts`; corrected 2026-12-28). Beside it stand the switches (`wall_rab_integration_enabled` and the master `rent_buddy_enabled`), the status fields of the profile, the city, and the filters on who may be suggested (`onlySuggestable`, `keepFor`); it does not run the booking gate, and none of these is a paid input; live confidence comes from `lib/liveClaimRead`'s source-class boundary, which has no paid input. No promotion field is read anywhere in `services/wall/`. |

### §20 Hidden Gems Integration

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W79 | Gems can appear through social content, Postcards, discovery or Context Threads | C | Discovery reason path `routes/wall.ts:495-510`; thread path `ContextThreadService.readHiddenGemCandidate:558`; strip path `LiveForYouService.buildGemLiveCandidates`. |
| W80 | Do not optimize Gem exposure for virality | C | Gem exposure is gated on disclosure policy and freshness, never on engagement counts; no gem term appears in `WallRankSignals`. |
| W81 | Respect approximate/coarse location and intentional-open rules | C | `routes/wall.ts:732#if (pid && mayDiscloseGemIdentity(g, null))` admits only a gem that is public in sensitivity and visibility, and so do `services/wall/LiveForYouService.ts:395#if (!mayDiscloseGemIdentity(row, null)) continue;` and `services/wall/ContextThreadService.ts:637#const sensitiveDisclosure = !mayDiscloseGemIdentity(row, null);`: each of them stands beside the exact place. *(The old pointer, line 504, was turned into a bare `/**` by this lane's edits. The admission test was byte-identical then — only the `hidden_gems` read above it gained `rowsOrThrow`, and an error there reaches the same catch and admits nothing.)* |
| W82 | Current Gem state only when evidence is fresh and qualified | C | `LiveForYouService.ts:93` `GEM_FRESH_MS` (3 d) plus the resolved-fact `validUntil` drop. |
| W83 | A social post may be associated with a Gem without revealing protected access info | C | The discovery reason names the gem relationship but the projection's `PublicPlaceRef` omits coordinates entirely for Wall place refs (`routes/wall.ts:475-483`, comment at `:481-483`). |

### §21 Compass Integration

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W84 | No permanent giant Compass panel; an action or interpretation only | C | Compass exists solely as one optional action (`WallProjectionService.ts:238-245`) and one Context Thread kind (`ContextThreadService.ts:854`). No Wall component renders a Compass panel. |
| W85 | Ask Compass from a place-linked post | C | `services/wall/WallProjectionService.ts:276#if (viewer.compassHandoffEnabled) {` — added only when `c.place` exists and `compassHandoffEnabled` (flag read `routes/wall.ts:1002#isFlagEnabled(sc, "wall_compass_handoff_enabled")`). |
| W86 | Interpret a cluster of social signals only when evidence and privacy rules allow | C | `services/wall/ContextThreadService.ts:982#buildCompassClusterCandidate` turns Compass's per-object prompt into an interpretation over a SET, and enforces the spec's two conditions literally. EVIDENCE: a member must pass `shouldAttachContextThread` ON ITS OWN (`:111#shouldAttachContextThread`), with `visualOverload`/`duplicatesLiveStrip` neutralised because those are presentation constraints, not evidence ones; two or more, from DISTINCT kinds, so one system talking twice is not a cluster. PRIVACY: a member carrying `sensitiveDisclosure`, or one the viewer is not authorized for, is excluded BEFORE it is counted, and the label names only the KIND of each signal, never its content — the interpretation discloses strictly less than the threads it is built from. It never asserts: truth class is `inferred` and confidence is the WEAKEST member's. Wired at `:1096#buildCompassClusterCandidate`; 19 tests in `wallCompassCluster.test.ts`. **Moved W→C in the §6 recensus.** |
| W87 | Never present inference as verified fact | C | `services/wallCompass.ts:12,44` phrases a QUESTION and hands off ids only. |
| W88 | Compass references canonical objects in its responses/actions | C | `services/wallCompass.ts:44-73` — ids-only handoff into the canonical Compass surface; a missing route degrades rather than crashing (`:63-73`). |

### §22 Map and Place Integration

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W89 | Wall objects link into canonical Map/Place surfaces; no second place-state system; all current-state labels from the shared Live projections | C | Every current-state label routes through `lib/liveClaimRead` (`LiveForYouService.ts:29-32`, `ContextThreadService.ts:46`); the Wall's place refs carry placeId/name/city/country only (`routes/wall.ts:475-483`); the events reader is the Map gateway's own (`LiveForYouService.ts:34-39` explicitly refuses a second events gate). |

### §23 Privacy, Safety and Visibility

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W90 | Every object passes canonical visibility/block/moderation before projection | C | `WallProjectionService.projectObjects:325-345` — eligibility → block → visibility, then project; `routes/wall.ts:884-890` runs it before any ordering. |
| W91 | Exact person location never inferred from a public post | C | Wall place refs omit coordinates by construction (`routes/wall.ts:481-483`); social presence is derived from public posts at a place with a k≥2 floor, never from a position read. |
| W92 | Delayed posting preserves the user's location-disclosure policy | C | `routes/wall.ts:392-394` filters `post_status = 'published'` in the query and re-checks `isPostPublished(r)` in memory at `:443`; the comment at `:127-131` records the defect this closed. |
| W93 | Blocked users excluded from feed, social proof and typeahead surfaces | C | `WallProjectionService.loadBlockedAuthorIds:152-181` is bidirectional and **fails closed** (`:170`, `:179` return the whole queried set on error); shared-moment participants are block-filtered inside their loader. |
| W94 | Trip/private-circle context cannot leak through "people here" labels | C | The social-presence reader uses only PUBLIC posts by people the viewer follows (`ContextThreadService.ts:16-19`), with the k≥2 floor; no trip or circle membership feeds it. |
| W95 | Sensitive places and protected Gems use disclosure policy before rendering context | C | `ContextThreadService` sets `sensitiveDisclosure` / `viewerAuthorized:false` for protected and reveal-after-acceptance gems, which the §9 gate then suppresses. |
| W96 | Safety suppressions override ranking and context rendering | C | `passesEligibility` (`WallProjectionService.ts:184-201`) drops `removed`/`takedown`/`moderated` and any non-`active` author status *before* the ranker sees the candidate; the ranker cannot re-admit a dropped object because it only ever sees survivors. |

### §24 Projection Architecture

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W97 | canonical → projection → eligibility/privacy/moderation → rank or sort → diversity/dedup → API → UI | C | `routes/wall.ts`: loaders (`routes/wall.ts:1108-1109#const [postcardsLoaded, mediaLoaded, momentsLoaded, opportunitiesLoaded] =`) → `projectObjects` (`routes/wall.ts:1207#projections = await projectObjects(sc, steered, projectViewer);`) → mode order (`routes/wall.ts:1409#const built = buildFollowing(projections, {` / `routes/wall.ts:1427#const built = await rankForYou(sc, projections, rankViewer, {`) → `applyFeedDiversity` (`routes/wall.ts:1445#const diversified = applyFeedDiversity(items, DEFAULT_FEED_DIVERSITY_POLICY);`) → context threads (`routes/wall.ts:1492#items = await attachContextThreads(sc, items, projectViewer, {`) → `WallResponse` (`routes/wall.ts:1502#const body: WallResponse = {`). *(The whole chain was stale by §9 and one pointer landed on `}),`. Re-read end to end at this tree; the order is unchanged and every step is now anchored.)* |

### §25 Service Boundaries

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W98 | WallProjectionService owns projection, not canonical truth | C | `services/wall/WallProjectionService.ts:1-33` header states the boundary; every emitted value is copied from a canonical row. |
| W99 | WallRankingService owns For You ordering, not visibility authorization | C | `WallRankingService.ts:1-6`; it consumes already-gated projections and its own comment at `:329-331` notes the Wall gate is authoritative over the ranker's advisory eligibility net. |
| W100 | WallDiversityService owns mix/fatigue/dedup, not content truth | C | `WallDiversityService.ts:1-49` — pure and DB-free, transforms an already-ranked, already-gated list. |
| W101 | LiveForYouService owns the strip, not the underlying live claims | C | `LiveForYouService.ts:1-6`; truth is read through `lib/liveClaimRead`. |
| W102 | ContextThreadService owns optional attachments, not independent feature databases | C | `ContextThreadService.ts:1-38` — each kind reads through its owning system's gated read path. |
| W103 | FollowingFeedService owns strict chronology, not relevance reordering | C | `FollowingFeedService.ts:1-23`, pure and DB-free. |

### §26 API Shape

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W104 | `GET /wall?mode=&cursor=&session_intent=` | C | `routes/wall.ts:976#"/wall",`, schema `routes/wall.ts:951#const wallQuerySchema = z.object({`. |
| W105 | `GET /wall/live?limit=4` | C | `routes/wall.ts:1521#"/wall/live",`, limit clamped to `MAX_LIVE_FOR_YOU` at `routes/wall.ts:1535#? Math.max(1, Math.min(Math.trunc(limitRaw), MAX_LIVE_FOR_YOU))`. *(The route's BODY changed in this lane — it now reports `degraded: ["live"]` when the strip's build failed — but the request shape and the clamp are byte-identical, and that is what this row grades.)* |
| W106 | `POST /wall/session-intent { text }` | C | `routes/wall.ts:1590#"/wall/session-intent",`, schema `routes/wall.ts:958#const sessionIntentSchema = z.object({ text: z.string().min(1).max(120) });`. |
| W107 | `DELETE /wall/session-intent` | C | `routes/wall.ts:1628#router.delete(` — the only `router.delete` in the file. *(The old pointer, line 1085, was turned into a bare `]);` by this lane's edits.)* |
| W108 | `POST /wall/impression` | C | `routes/wall.ts:1647#"/wall/impression",`, schema `routes/wall.ts:960#const impressionSchema = z.object({`. |
| W109 | `POST /wall/action` | C | `routes/wall.ts:1698#"/wall/action",`, schema `routes/wall.ts:966#const actionSchema = z.object({`. |

### §27 Response Contract

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W110 | `WallResponse` = mode, sessionIntent, liveForYou, items, nextCursor, caughtUp, generatedAt | C | **Re-measured at this head (§15), because this lane edits the contract itself.** All seven declared members are present, in the declared order, with unchanged types: `lib/wallProjection.ts:698#export interface WallResponse {` through `lib/wallProjection.ts:723#generatedAt: string;`, assembled at `routes/wall.ts:1502#const body: WallResponse = {`. **Counted: 7 required members before, 7 required + 1 optional after** — none removed, renamed or retyped. The one addition is `lib/wallProjection.ts:722#degraded?: WallLane[];`, emitted only when a lane's canonical read FAILED (`routes/wall.ts:1511#degraded: degradedLanes.length > 0 ? degradedLanes : undefined,`), so a client that ignores it receives the seven-member envelope unchanged. **C stands, and the ground is stated so it can be disputed:** this row grades whether the declared contract is built, not whether the envelope is sealed against optional additions. WHAT WOULD MOVE IT: any of the seven going missing or changing type, or `degraded` becoming required. One member's MEANING is narrowed, not changed — `caughtUp` can no longer be true while a lane in `degraded` could have carried followed content (`routes/wall.ts:1424#if (degradedLanes.length > 0) caughtUp = false;`). That is strictly more honest than what §27 previously got, and §15 records the defect it closes. |

### §28 Cursor and Pagination Rules

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W111 | Following cursor stable against publishedAt + deterministic tiebreaker | C | `FollowingFeedService.ts:26-31,52-67,88-96`. |
| W112 | For You cursor carries rank session/version so page 2 does not reshuffle page 1 | C | `WallRankingService.ForYouCursor:104-110` carries session + version + snapshotAt; `:288-292` scores AT the snapshot instant, not "now" — the header at `:39-47` explains why both jobs are required. |
| W113 | Never duplicate canonicalObjectId in one active feed session | C | `WallRankingService.ts:294-300` and `FollowingFeedService.ts:111-118` both dedupe; `WallProjectionService.dedupeCandidates` collapses multi-loader collisions upstream. |
| W114 | Feed refresh may start a new rank session | C | `WallRankingService.ts:275-278` — an absent or version-mismatched cursor calls `newRankSession()`. |
| W115 | Live For You refreshes independently from feed pagination | C | Separate endpoint `GET /wall/live` (`routes/wall.ts:1521#"/wall/live",`) and a separate client hook (`hooks/useLiveForYou.ts`) with its own TTL. |

### §29 Client Architecture

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W116 | The `/features/wall` tree with components/objects/hooks/services/types | C | Present and complete, including the previously-missing `services/wallPrefetch.ts`. One naming variance: `components/ContextThreadView.tsx` for the spec's `ContextThread.tsx`. |

### §30 State Ownership

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W117 | Follow relationship ← Social Graph | C | `routes/wall.ts:215-223` reads `user_follows`; the Wall never writes it. |
| W118 | Post/video/Postcard media ← canonical media/content systems | C | `WallCandidateLoaders.loadVideoMediaCandidates` delegates to `services/media/MediaProjectionService` (imported `:41-45`; corrected 2026-09-27, verdict unmoved: the block is at `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:42-46#import {` and closes at `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:48#} from "../media/MediaProjectionService.js";`, where it already was at 42aeac38e, the earliest commit this row exists at). |
| W119 | Place identity/state ← Places + Live Intelligence | C | `routes/wall.ts:468-488` reads `places`; state via `lib/liveClaimRead` only. |
| W120 | Trip membership/saves ← Trips | C | `routes/wall.ts:224-235` reads `trip_members`; `:285-298` reads `trips`. |
| W121 | Hidden Gem qualification ← Hidden Gem system | C | `routes/wall.ts:724#.from("hidden_gems")` reads `hidden_gems` (the earlier `:495-510` had rotted 177 lines onto `buildForYouRankViewer`; an UNANCHORED range cannot fail when the code moves, so it is anchored now); `ContextThreadService` uses `deriveGemProjection` from `services/hiddenGems/`. |
| W122 | Buddy availability/service eligibility ← RAB | C | The opportunity loader reads `rent_buddy_profiles` and runs the canonical `enforceBookingCreationGates` imported from `routes/rentABuddy.ts` (`WallCandidateLoaders.ts:57#enforceBookingCreationGates,`) — the Wall does not re-implement the gate. |
| W123 | Viewer privacy/block eligibility ← Policy/Trust/Safety | C | `lib/postVisibility.decidePostReadable` and the `blocks` table are the only sources (`WallProjectionService.ts:208-222`). |
| W124 | For You rank score ← Wall Ranking | C | `WallRankingService.rankForYou`. |
| W125 | Feed session cursor ← Wall | C | `WallRankingService` + `FollowingFeedService` encode/decode; no other system reads them. |
| W126 | Temporary typed Wall intent ← Wall session using GII | C | `wall_session_intents` is Wall-owned (migration 2271 header states exactly this) while parsing is delegated to the GII gateway. |

### §31 Caching and Prefetch

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W127 | Cache the first For You page for fast reopen, but revalidate eligibility | C | **Now built**, contrary to the 2026-09-04 certification: `services/wallPrefetch.ts:49-58` (version, 10-min TTL, 24-h max age, 12-item cap); `hooks/useWallFeed.ts:188-195` writes the first page and `:173-175` treats the live page as authoritative on arrival. |
| W128 | Following may cache recent projections but must not display deleted/blocked content after revalidation | C | The cache is per-mode keyed (`wallPrefetch.ts:60-62`) and is only ever *displayed* when the live fetch fails (`useWallFeed.ts:203-221`); a successful fetch replaces it wholesale, so a revoked object cannot survive a successful revalidation. |
| W129 | Prefetch media for the next small number of visible objects only | C | `services/wallPrefetch.ts:58` `DEFAULT_PREFETCH_COUNT = 4`; `prefetchWallMedia` signs through `hydrateMediaUrls` then warms `expo-image`; called at `hooks/useWallFeed.ts:279`. |
| W130 | Live For You short TTL, visibly degrading when stale | C | `hooks/useLiveForYou.ts` TTL + validity check; `components/LiveForYouStrip.tsx` renders text state labels, not a fabricated live claim. |
| W131 | Do not cache exact/private location beyond the owning feature's policy | C | Nothing cacheable carries a coordinate: the persisted page is `WallProjection[]`, whose `PublicPlaceRef` is populated without lat/lng by the Wall's own loaders. |
| W132 | Offline mode may show cached social content; live-state UI removed or marked stale | C | `useWallFeed.ts:203-221` serves the cached page with `stale: true` + `cachedAt` on an initial-load failure and never restores a typed-intent session; tests `hooks/__tests__/useWallFeed.offlineCache.component.test.tsx:66,76,90`. |

### §32 Analytics

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W133 | Feed open and mode selection | C | `services/wallAnalytics.ts:72,76`. |
| W134 | Post/video/Postcard/Moment impressions | C | `services/wallAnalytics.ts:85-99` + `POST /wall/impression`. |
| W135 | Stamp/comment/share/save | C | `services/wallAnalytics.ts` `trackEngagement`; emitted from `components/objects/wallItemShared.tsx:471,454,459,463`. |
| W136 | Follow from feed | C | `services/wallAnalytics.ts` `trackFollowFromFeed`. |
| W137 | Context Thread shown / acted / ignored | C | `services/wallAnalytics.ts:125,129,134`. |
| W138 | Live For You shown / opened | C | `services/wallAnalytics.ts:117,121`. |
| W139 | Map/Place/Trip/Compass/Buddy handoff | C | `services/wallAnalytics.ts` `trackHandoff` with a surface enum. |
| W140 | Discovery follow conversion | C | `trackFollowFromFeed(projection, fromDiscovery)` carries the conversion flag. |
| W141 | Caught-up rate | C | `services/wallAnalytics.ts` `trackCaughtUp`. |
| W142 | Hide / not-interested signals | C | `trackNotInterested` + `NotInterestedControl` (`wallItemShared.tsx`). |
| W143 | Real-world outcome signals where valid and consented | C | `trackRealWorldOutcome(projection, outcome, consented)` returns early when `consented` is false; outcome is a coarse enum. |
| W144 | Never log raw private message text or unnecessary raw typed content | C | Every event payload is ids + enums + counts (`services/wallAnalytics.ts:72-207`); the server re-derives each payload from a per-event allow-list (`routes/wallTelemetry.ts`) and migration 2308 adds a database CHECK refusing coordinate-, contact- or free-text-shaped keys. |

### §33 Performance Targets

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W145 | Cached Wall first paint: immediate skeleton/content where available | C | `services/wallPrefetch.ts` first-page cache seeds the initial paint; `components/WallFeed.tsx` renders a loading state rather than a blank screen. |
| W146 | First server page < 500 ms backend | **?** | **The 500 ms target is still not measured against Postgres. What was previously unmeasured and now is not: whether the page's STRUCTURE can meet it at all.** The pre-existing bound was right about its own limits — `test/wallPerformance.test.ts:372#result.p50 <= FIRST_PAGE_P50_CEILING_MS` and `artifacts/api-server/src/test/wallPerformance.test.ts:377#result.p95 <= FIRST_PAGE_P95_CEILING_MS` run against a zero-latency in-memory fake (`artifacts/api-server/src/test/wallPerformance.test.ts:240#function corpusClient()`), so they bound OUR CPU work and the read count, and cannot fail because the page got slow against a database. That bound has NOT been relabelled. What is new is a latency MODEL that can: every fake query is HELD and released one round at a time once the event loop has gone quiet, so the number of releases is the number of database round trips the page WAITS FOR IN SINGLE FILE (`artifacts/api-server/src/test/wallPerformance.test.ts:588#const depth = counted.rounds;`). **Counted (§19, 2026-10-03): 91 serialized round trips, the same integer in every run including three concurrent runs at load average ~11; the earlier TIMED slope read 92–93 on an idle machine and wandered 74–109 on a loaded one**, ratcheted at `artifacts/api-server/src/test/wallPerformance.test.ts:508#const ROUND_TRIP_DEPTH_RATCHET = 110;`, with the same run also stated in milliseconds at a 4 ms modelled round trip (`artifacts/api-server/src/test/wallPerformance.test.ts:637#modelledMs <= FIRST_PAGE_TARGET_MS` — ~380 ms against the spec's 500). The millisecond figure is DERIVED from the counted depth and the CPU baseline, not read off a stopwatch: an absolute timing at 4 ms/round-trip was measured to read 600 ms inside the full suite purely because a busy runner stretched each 4 ms timer to ~6.8 ms, which is a property of the runner and not of the Wall — and the differenced slope that replaced it still flaked under load, which is why §19 replaced timing with counting. **That number is the finding.** At depth ~92 the first page clears 500 ms only if the average round trip lands inside ~5.4 ms: achievable in-region, not achievable across a region boundary or through a saturated pooler. The 343-read ratchet says the page does a lot of work; this says how much of it is serialized, which is the half that becomes milliseconds. **WHAT WOULD TURN THIS RED (or green):** the SAME harness pointed at a real Postgres — `_setTestClient` replaced by a supabase-js client against a local `supabase start` stack or the staging project, seeded with the same 150-post corpus, Wall flags on, p50/p95 of `GET /wall?mode=for_you` read off the wire. That needs a database in CI, which this tree does not have; it needs no new Wall code. Anyone who runs it should move this row and keep the depth ratchet, which is what stops the answer rotting between runs. |
| W147 | Mode switch reuses a cached mode if fresh, else progressive load | C | Per-mode cache key (`wallPrefetch.ts:60-62`) plus `useWallFeed`'s generation-guarded refetch on mode change. |
| W148 | Live strip refreshes independently and never blocks feed render | C | Separate hook and endpoint; `routes/wall.ts:866#async function buildLiveStrip(` still defers the entire candidate assembly behind a thunk, so an OFF flag costs nothing (`routes/wall.ts:874#if (!liveEnabled) return { items: [], failed: false };` — the thunk is never called) and any failure degrades to an empty strip (`routes/wall.ts:882#logger.warn({ err }, "wall: live strip build failed — degrading to empty");`). *(§15: the helper's return type became `{ items, failed }`. Measured: the ITEMS half is unchanged in both branches — empty on an OFF flag, empty on a throw — so the strip still cannot block or break the feed render. A flag that is off is deliberately NOT reported as a failure.)* |
| W149 | 60 fps scroll on supported devices | **?** | **Frame time needs a device and nothing here claims otherwise. One real gap in the surrounding evidence is closed.** `components/WallFeed.tsx:176` declares four windowing numbers, and until now only ONE of them was observable from a test: `initialNumToRender` decides the first mount, which `components/__tests__/WallFeed.renderCost.component.test.tsx` bounds. The other three — `maxToRenderPerBatch`, `updateCellsBatchingPeriod`, `windowSize` — only act while SCROLLING, and RN's `VirtualizedList` never scrolls under jest because no layout events arrive. **Measured: widening `windowSize` from 7 to 21 — which triples the cells retained around the viewport on a device — changed no test in this repository.** It now fails `travel-buddy-standalone/src/features/wall/components/__tests__/WallFeed.renderCost.component.test.tsx:191#the declared scroll-windowing budget has not been silently widened`. That is a budget pin, not a frame-rate measurement. **WHAT WOULD TURN THIS RED:** a frame-time capture on a named device — a Perfetto/`systrace` trace or Flipper's frame graph on a mid-tier Android (the supported floor, e.g. a Pixel 6a) scrolling a 60-item For You feed with video, reporting the share of frames over 16.7 ms. That needs hardware or an instrumented emulator and a person to drive it; it needs no Wall code. |
| W150 | Video lazy load, only near viewport | C | `components/objects/VideoWallItem.tsx:53-58` lazy-mounts the player only once the item enters the viewport. |
| W151 | Images: responsive variants + CDN/cache | C | `routes/posts.ts` builds a `feedUrl` feed-sized derivative; client renders through `CachedImage` → `expo-image` disk/memory cache, warmed by `prefetchWallMedia`. |

### §34 Failure Modes

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W152 | Live Intelligence unavailable → hide/degrade strip, social feed normal | C | `routes/wall.ts:882#logger.warn({ err }, "wall: live strip build failed — degrading to empty");` catches and returns an empty strip; the feed is assembled independently of it. Tests: `test/wallRouteDegradation.test.ts`, `test/wallFailureVsEmpty.test.ts`. *(§15: the failure is now also NAMED — `routes/wall.ts:1476#if (liveStrip.failed) degradedLanes.push("live");`. The strip still degrades to nothing and the social feed is still normal, which is the whole of what this row asserts; nothing here claimed the four outcomes were indistinguishable, so naming one contradicts nothing.)* |
| W153 | Ranking unavailable → fallback eligible recent/relevance-safe ordering | C | `WallRankingService.ts:322-327` — on a ranker throw every item scores 0 and the stable tiebreak preserves input order. |
| W154 | Place resolver unavailable → render the social object without place intelligence | C | `routes/wall.ts:713#logger.warn({ err }, "wall: place batch read failed");` — a failed `places` read logs and falls through with `placeById` empty, so `placeRef` stays null and the object still projects. *(§15, and this row is the one the change most nearly touched: the read is now routed through `routes/wall.ts:159#function rowsOrThrow(`, so a PostgREST `{ error }` envelope RAISES instead of silently resolving to `[]`. Measured: the raise lands in the catch above, which returns nothing and rethrows nothing — the resulting state, an empty `placeById` and a projecting object, is identical to the state the swallowed error produced. What changed is that the failure is now logged rather than invisible.)* |
| W155 | Compass unavailable → remove the action, do not block the post | C | The action is added only behind its flag (`services/wall/WallProjectionService.ts:276#if (viewer.compassHandoffEnabled) {`); the client tolerates a missing route (`services/wallCompass.ts:63-73`). |
| W156 | RAB unavailable → remove Buddy context only | C | `routes/wall.ts:1133#mode === "for_you" && rabEnabled` — the opportunity loader is skipped outright when RAB is off, and caught to an empty load when it throws (`routes/wall.ts:1143#return failedLoad();`); `ContextThreadService.readBuddyCandidate` is fail-closed on both flags. *(§15: `failedLoad()` is `emptyLoad()` plus a `failed: true` marker — `routes/wall.ts:1104-1107#const failedLoad = (): LoadedWallCandidates => ({` — so the CANDIDATE set the feed receives is byte-identical to the old empty load. Only Buddy context is removed, and only Buddy context was ever removed.)* |
| W157 | Media processing pending → placeholder without breaking the feed | C | `DisplayMedia.processing` (`lib/wallProjection.ts:111`); `VideoWallItem.tsx:69` falls back to the poster when `media?.processing`. |
| W158 | Network offline → cached social feed, no fake live states | C | `useWallFeed.ts:203-221` serves the cached page labelled stale; nothing fabricates a live item (the strip is server-only and simply absent). |

### §35 Design System Rules

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W159 | Clean social-media density, generous whitespace | **?** | **"Generous" is a judgement and stays one. The half this row's evidence ASSERTED — "spacing tokens are applied consistently" — was never checked, and now is.** `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:181#no Wall style sets an in-scale-band spacing value that is not a token` scans every non-test Wall source and refuses any padding/margin/gap literal inside the token band (4–48) that is not one of `space`'s seven steps. Sub-band optical nudges (0–3) and the one list inset (`paddingBottom: 120`) sit outside the band by construction, so the rule needs no escape hatch; mutating one `space.md` to `14` turns it red. **WHAT WOULD TURN THIS RED:** a named designer's sign-off (or refusal) against a screenshot set of the five object renderers at the supported width range, recorded in this census with a date. There is no measurement that substitutes for it, and there never will be — this row needs a person, not a tool. |
| W160 | One primary content object at a time in the vertical scroll | C | `components/WallFeed.tsx:163` `FlatList` renders one projection per row; no grid layout exists in the tree. |
| W161 | Live For You compact and horizontally browsable | C | `components/LiveForYouStrip.tsx:93-94` horizontal `ScrollView`, ≤4 items. |
| W162 | For You / Following switch simple and persistent near feed start | C | `components/WallScreen.tsx:143` renders `FeedModeSwitcher` unconditionally, directly above the feed. |
| W163 | Postcards visibly break the normal feed language | C | `components/objects/PostcardWallItem.tsx` — distinct paper frame, rotation, date stamp. |
| W164 | Video remains inline and cinematic | C | Inline is enforced (`VideoWallItem.tsx:82-89`); "cinematic" is a full-bleed wide frame (`ratio={aspect.wide}`). |
| W165 | Context Threads visually quieter than the post | C | `components/ContextThreadView.tsx:150-161` — muted `t.small` type, `color.faint` reason line, paper background with a hairline border. |
| W166 | Portava purple is an interaction/accent colour, not a background wash | C | **RULED 2026-09-14 and CLOSED on verification, not on the ruling alone — see §10.1.** The clause has two halves; both now hold. **BRAND HALF — closed by owner decision.** `docs/architecture/brand-palette-decision.md` records the owner's ruling of **SPEC IS STALE** on the question this row and the ledger posed: the palette moved and the spec did not. Every spec sentence naming purple, navy or indigo as a brand accent is superseded, and the *rule* each states — accent for interaction and emphasis, never a background wash — survives unchanged. So `docs/specs/Portava_Wall_Engineering_Architecture_and_Design_Spec.txt:279#Portava purple is an interaction/accent color, not a background wash for every card.` is read as: **vermilion `#FF4D2E`** is an interaction/accent colour, not a background wash. The supplied spec bytes are deliberately NOT edited — their sha256 digests are committed — so this row cites the amendment beside the superseded line, which is the form `docs/architecture/brand-palette-decision.md` §3 requires. **The ratified accent is the one that ships here**, read at this tree: `travel-buddy-standalone/src/theme/tokens.ts:12#signal: '#FF4D2E', // vermilion — primary action + live pulse only` and `travel-buddy-standalone/src/theme/tokens.ts:14#deep: '#0A3D4A', // teal-ink — destination accents`, and both are live on Wall surfaces — the selected feed-mode tab's underline at `travel-buddy-standalone/src/features/wall/components/FeedModeSwitcher.tsx:75#backgroundColor: color.signal,` and the Buddy tag at `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:691#backgroundColor: color.deep,`. **STRUCTURAL HALF — enforced, and re-run for this move.** `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:123#no Wall surface paints an accent background outside the named affordances` permits an accent background at exactly three named interaction affordances (notification badge, selected feed-mode tab, Buddy tag) and fails on any other; `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:141#NO feed object card paints its own surface in the accent` admits no allowlist at all for the five object renderers. Run in this worktree on 2026-09-14: **16/16 green**, including the file's own two anti-vacuity cases (`travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:80#finds the Wall source files` asserts the scan reads >20 real Wall files, and `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:114#the rule is real: it matches an accent wash and not an accent icon` asserts the regex catches a wash and spares a tint). **Why the test is the right evidence for a colour row:** its predicate is `backgroundColor: color.(signal|signalDim|deep)` — bound to the token NAMES, not to the hex — so it enforces *how the accent is used* independently of *which colour the accent is*. That is exactly the half the ruling left standing, and it would still bind if the owner had ruled the other way. **WHAT WOULD TURN THIS RED:** painting any Wall surface outside the three named affordances in `color.signal`/`color.deep` (both cases above go red), or an owner decision reversing `docs/architecture/brand-palette-decision.md` and supplying a purple hex — after which `tokens.ts` changes and the AA contrast suite re-runs across the whole client. Neither is true today. |
| W167 | Avoid dashboard grids, event-page density, giant recommendation modules, excessive badges | **?** | **Three of the four clauses name a structure and are now checked; "excessive" remains a judgement, which is why the row does not move.** NO DASHBOARD GRID: `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:231#nothing in the Wall lays content out in a grid` — no `numColumns` anywhere in the Wall, and the single wrapping flex row in the tree is the action-chip row, named. NO GIANT RECOMMENDATION MODULE: the same file pins exactly one `<LiveForYouStrip` on the screen and exactly two horizontal scrollers in the whole tree (the strip and the quick-media row). BADGES: the cap the code states is the cap it applies — `components/objects/wallItemShared.tsx:531#{actions.slice(0, 3).map(` is pinned by `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:261#an object with many actions renders at most THREE chips`, together with the deliberate exclusions (`save` and `ask_compass` already have a home and are never ALSO chips), so raising the slice to 6 turns it red. **WHAT WOULD TURN THIS RED:** the same designer sign-off W159 needs, answering one question this census cannot — whether one action row + at most three chips + at most one context thread per card is already too much. The threshold is a product choice; the code now merely refuses to drift past whatever it is. |
| W168 | The user should understand the Wall without knowing Portava's architecture | **?** | **Comprehension needs users. The one way a regression can silently break it does not, and is now checked.** `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:372#no viewer-facing string names a piece of the Wall machinery` extracts every `accessibilityLabel`, `accessibilityHint`, JSX text node and rendered string literal from the non-test Wall tree (with template interpolations stripped, since those are data) and refuses twenty terms that name the Wall's internals — `projection`, `canonical`, `candidate`, `context thread`, `truth class`, `ranking`, `eligibility`, `session intent`, `cursor`, `allowlist` and the rest. Measured: relabelling the header's `Clear feed steer` to `Clear session intent` turns it red. The copy in the tree today is plain product language throughout. **WHAT WOULD TURN THIS RED:** an unmoderated comprehension test — five to eight people who have never seen the Wall, asked what the screen is and what the Live strip is telling them, with the failure threshold agreed in advance and the result recorded here. That needs users and a researcher. No tool substitutes for it. |

### §36 Accessibility

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W169 | All feed actions have accessible labels | C | `components/objects/wallItemShared.tsx` — 12 `accessibilityRole`/`accessibilityLabel` sites, including every control in `SocialActionRow:401-421`; strip, switcher, header and video controls likewise. |
| W170 | Video controls remain keyboard/screen-reader accessible | C | **Moved ?→C in the §9 pass.** The `?` was correct about the residue and wrong about the reach, which is the identical argument that moved W174: a screen reader reads the accessibility TREE the app declares, and `@testing-library/react-native` renders that tree. The previous blocker was not the code — §7.3 says so — it was that `travel-buddy-standalone`'s jest toolchain could not be run in that worktree. It was run here. `travel-buddy-standalone/src/features/wall/components/objects/__tests__/VideoWallItem.transportA11y.component.test.tsx` renders the REAL `VideoWallItem` with the REAL `SharedVideoPlayer` (only expo-av's native `Video` is stubbed) and asserts over the tree the WALL produces, which the shared component's own test in `src/components/ui/__tests__/` cannot: `travel-buddy-standalone/src/features/wall/components/objects/__tests__/VideoWallItem.transportA11y.component.test.tsx:217#exposes play/pause and mute as labelled buttons the Wall does not hide` reaches `travel-buddy-standalone/src/components/ui/SharedVideoPlayer.tsx:344#accessibilityLabel={isPlaying ? 'Pause video' : 'Play video'}` and `travel-buddy-standalone/src/components/ui/SharedVideoPlayer.tsx:360#accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}` through the Wall's own render; `travel-buddy-standalone/src/features/wall/components/objects/__tests__/VideoWallItem.transportA11y.component.test.tsx:247#EVERY operable control in the video card announces itself` sweeps every touchable host in the card (found by its Pressability responder signature, NOT by its role, so an unlabelled control is counted rather than skipped) and requires a role and a non-empty label on each; `travel-buddy-standalone/src/features/wall/components/objects/__tests__/VideoWallItem.transportA11y.component.test.tsx:271#the labels are STATEFUL` requires the announcement to change with playback and mute state, which is the difference between an accessible control and a labelled one. MUTATION, MEASURED: wrapping the player frame in `importantForAccessibility="no-hide-descendants"` — the Wall-side regression the shared component's test cannot see — takes the file from 5 pass to 4 fail / 1 pass; dropping `accessibilityLabel="Open video"` from `VideoWallItem.tsx` takes it to 2 fail / 3 pass. Restored: 5 pass. STILL NEEDS A DEVICE, and this row does not claim it: how VoiceOver/TalkBack traverse and pronounce this tree, and external-keyboard reachability on hardware. That is exactly the residue W174 kept while moving to `C`. |
| W171 | Autoplay respects reduced motion and user settings | C | `services/videoAutoplayPolicy.ts:60-63`; `hooks/useReducedMotionSetting.ts`. Tests: `objects/__tests__/VideoWallItem.component.test.tsx:122,159,191,200`. |
| W172 | Live state must not rely on colour alone | C | `components/ContextThreadView.tsx` `freshnessLabel` and `components/LiveForYouStrip.tsx` `stateLabel` render the state as TEXT. |
| W173 | Postcard decorative typography preserves readable accessible text | C | **Moved ?→C in the §9 pass.** "Needs a rendered screen and a screen reader" answers a question the clause does not ask. The predicate has two decidable halves and both are now computed over the real tokens and the real tree. READABLE: the Postcard is the ONE Wall surface not painted on `color.paper`/`paperRaised` — its card is `#FFFDF7` — so the Wall-wide AA scan at `travel-buddy-standalone/src/features/wall/components/__tests__/WallAccessibility.component.test.tsx:191#no Wall style paints text in a token that cannot reach AA` has never covered it. `travel-buddy-standalone/src/features/wall/components/objects/__tests__/PostcardWallItem.decorativeText.component.test.tsx:156#every text colour the Postcard paints clears AA on the Postcard` reads the card colour and every `color: color.X` out of `PostcardWallItem.tsx` and computes WCAG 2.x against that surface; the file also pins the size and weight floor of the decorative date stamp, and tracking where it is printed small. ACCESSIBLE: `travel-buddy-standalone/src/features/wall/components/objects/__tests__/PostcardWallItem.decorativeText.component.test.tsx:198#every decorated string is REAL TEXT in the accessibility tree, not artwork` finds the place name, the caption, the byline and the uppercased date stamp as `Text`, and `travel-buddy-standalone/src/features/wall/components/objects/__tests__/PostcardWallItem.decorativeText.component.test.tsx:220#the decoration does not remove the card, or anything on it, from the tree` refuses any `importantForAccessibility` / `accessibilityElementsHidden` suppression under the rotated paper frame. MUTATION, MEASURED: returning the byline to `color.faint` — the exact regression `travel-buddy-standalone/src/features/wall/components/objects/PostcardWallItem.tsx:99#§36 contrast` (the comment over `byline`) records in its own comment — takes the file to 1 fail / 6 pass; hiding the date stamp from assistive technology takes it to 2 fail / 5 pass. Restored: 7 pass. STILL NEEDS A HUMAN, and this row does not claim it: whether a real screen reader pronounces an uppercased date sensibly, and whether the tilt of the date stamp (`travel-buddy-standalone/src/features/wall/components/objects/PostcardWallItem.tsx:90#rotate: TILT_DEG`, the whole card's −0.6° until December 2026) reads as charming or broken. |
| W174 | Mode switch and horizontal Live For You list support logical focus order | C | The `?` was correct about the PROPERTY and wrong about the reach: focus order is a runtime property of the RN accessibility tree, and `@testing-library/react-native` renders that tree, so it is testable without a device. `components/__tests__/WallAccessibility.component.test.tsx:254#focus` pins the strip — each card is ONE focusable unit (its inner Texts carry `importantForAccessibility="no"`, without which the order is 3 stops per card) and announces its position, so a screen-reader user knows where in the strip they are. `:299#mode` pins the switch as a tablist whose tabs carry role, label and `selected` state, with only the tabs focusable. What still needs a device is how a REAL screen reader traverses that tree; what the spec asks for here is the order the tree declares. **Moved ?→C in the §6 recensus.** |

### §37 Security and Abuse Controls

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W175 | Server-side eligibility is authoritative; never rely on client hiding | C | The gate runs in `WallProjectionService.projectObjects` before anything is serialized; every route short-circuits on `wall_enabled` before any canonical read — **counted at this head: 8 route registrations in `routes/wall.ts`, 8 `wall_enabled` guards, each the seventh line of its own handler** (`routes/wall.ts:982#if (!(await isFlagEnabled(sc, "wall_enabled"))) {` and the same shape at `artifacts/api-server/src/routes/wall.ts:1527#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1596#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1635#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1653#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1704#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1745#await isFlagEnabled(sc, "wall_enabled")`, `artifacts/api-server/src/routes/wall.ts:1830#await isFlagEnabled(sc, "wall_enabled")`) — and `lib/featureFlags.isFlagEnabled` returns false on error. *(The row previously listed SEVEN line numbers, all of them stale; the eighth guard predates this lane. Re-counted in §15, which changes this file: 8 = 8 before and after.)* |
| W176 | Rate-limit impression/action mutation endpoints | C | `routes/wall.ts:124#export const WALL_RATE_LIMITS = {`, applied at `routes/wall.ts:1611#const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.sessionIntent;`, `routes/wall.ts:1665#const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.impression;`, `routes/wall.ts:1714#const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.action;` and `routes/wall.ts:1840#const { id, limit: rlLimit, windowMs } = WALL_RATE_LIMITS.revalidate;`. Test: `test/wallRateLimits.test.ts`. *(Four sites, not three — the revalidate endpoint acquired one after this row was written. All four pointers were stale by §9; verdict unchanged and strengthened.)* |
| W177 | Prevent ranking manipulation through keyword stuffing or repeated self-engagement | C | No free-text term feeds the ranker (`WallRankSignals`, `WallRankingService.ts:69-88`, is tags/category/counts only), so keyword stuffing has no lever; and Wall telemetry rows are written with `outcome: "analytics"` precisely so they "never collide with the impression-finding query" (`routes/wall.ts:139-167`), so flooding your own object through `POST /wall/impression` cannot move ranking. Rate limits bound the flood regardless. |
| W178 | Paid/promoted content, if introduced later, is explicitly labeled and separated from factual live confidence | C | The premise of the old N verdict was wrong, not just its score. `sponsored` and `imported_owned` are two of the eight members of `lib/intelContracts.ts:44#SOURCE_CLASSES`, are accepted by the live read path, and already reach the Wall's producers — so the rule was not holding vacuously, it was holding HALFWAY. **Separated, yes**: `lib/wallProjection.ts:202#deriveWallTruthClass` maps both to `inferred`, which is in `NON_OBSERVATION_TRUTH_CLASSES`, so no coverage can promote a paid claim to an observation. **Labelled, no**: nothing said the word. Now: `lib/wallProjection.ts:257#PROMOTIONAL_SOURCE_CLASSES` and `:289#promotionLabelFor` (the canonical `SOURCE_CLASS_LABELS` strings, agreement pinned by test), derived from the SAME `sourceClass` expression as the truth class at `services/wall/LiveForYouService.ts:314#promotionLabelFor` and `ContextThreadService.ts:357#promotionLabelFor`, so label and downgrade cannot disagree. Rendered by `components/LiveForYouStrip.tsx:134#cardPromotion` and `components/ContextThreadView.tsx:130#wall-context-promotion-`, in each case BEFORE the state word and inside the accessibility label. The set is deliberately narrower than `NON_INDEPENDENT_SOURCE_CLASSES`: an `official_signed` transit alert is self-asserted but is not paid, and calling it Sponsored would be false. **Moved N→C in the §6 recensus.** |
| W179 | Moderation takedowns propagate to cached Wall projections | C | Server-side propagation was always real (`WallProjectionService.ts:205#passesEligibility` drops `removed`/`takedown`/`moderated` on every request). The client cache now propagates too: `services/wallPrefetch.ts:225#revalidateFirstPageCache` re-asks the SERVER which cached ids the viewer may still be shown (`services/wallApi.ts:360#revalidateCachedObjects`) and drops the rest from both the screen and the persisted page. Nothing client-side re-derives eligibility — there is no client moderation predicate to drift. Wired on the one path that could paint a taken-down object, the offline first open, at `hooks/useWallFeed.ts:285#revalidateFirstPageCache`; an unreachable server returns null and the cache is left intact, because offline is not a takedown. **Moved W→C in the §6 recensus.** |
| W180 | Impersonation, blocked-user and private-account rules apply before social proof is constructed | C | The block read is bidirectional and fail-closed (`WallProjectionService.ts:154-183`) and runs before projection; social presence is built only from already-visible public posts by followed accounts. |

### §38 Testing Matrix

| id | Test family must prove | V | Evidence |
| --- | --- | --- | --- |
| W181 | Ordering: Following strictly chronological, For You cursor stable | C | `test/wallFollowingFeed.test.ts`, `test/wallForYouCursor.test.ts`. |
| W182 | Privacy: no blocked/private/sensitive leakage in items, context or strip | C | `test/wallProjection.test.ts`, `test/wallContextThread.test.ts`, `test/wallViewerLocationRead.test.ts`. |
| W183 | Dedup: no repeated objects/live signals across page boundaries | C | `test/wallForYouCursor.test.ts`, `test/wallLiveStripDedup.test.ts`. |
| W184 | Freshness: stale live labels disappear/degrade | C | `test/wallLiveForYou.test.ts`, `test/wallLiveForYouKinds.test.ts`. |
| W185 | Media: video pause/resume, image fallback, processing state | C | `objects/__tests__/VideoWallItem.component.test.tsx:101,122`; `test/wallAutoplayContract.test.ts`. |
| W186 | Postcards: distinct projection/viewer route preserved | C | `test/wallCandidateLoaders.test.ts`; `objects/__tests__/postcardOpenRoute.component.test.ts`. |
| W187 | Context: context only appears when the gate passes | C | `test/wallContextThread.test.ts`. |
| W188 | Offline: cached social content works, live truth not fabricated | C | `hooks/__tests__/useWallFeed.offlineCache.component.test.tsx`; `services/__tests__/wallPrefetch.component.test.ts`. |
| W189 | Failure: a subsystem outage never collapses the social feed | C | `test/wallRouteDegradation.test.ts`. |
| W190 | Accessibility: focus, labels, reduced motion, contrast | C | All four now have a test. CONTRAST is arithmetic over the real tokens, not an eyeball: `components/__tests__/WallAccessibility.component.test.tsx:102#contrast` computes WCAG ratios for every pairing the Wall paints, and `:183#AA-capable` scans the Wall tree so a new style cannot introduce a failing one. FOCUS order over the real accessibility tree: the horizontal strip at `:254#focus` (one focusable unit per card, position announced) and the mode switch at `:299#mode` (tablist/tab roles, selected state in the tree, not colour alone). LABELS at `:322#accessible`. REDUCED MOTION four ways at `objects/__tests__/VideoWallItem.component.test.tsx:122,159,191,200#it(`. **Moved W→C in the §6 recensus.** |

### §39 Rollout Plan

| id | Phase | V | Evidence |
| --- | --- | --- | --- |
| W191 | 1 — Shell, For You/Following, Posts, photos, video, Postcards | C | Route + seven renderers + mode switch, behind `wall_enabled`. |
| W192 | 2 — Live For You strip with strict freshness/privacy | C | `LiveForYouService` + `useLiveForYou`, behind `wall_live_for_you_enabled`. |
| W193 | 3 — Context Threads for Place, Trip, Hidden Gems | C | `ContextThreadService` + the §9 gate, behind `wall_context_threads_enabled` (migration 2272). |
| W194 | 4 — Shared Moments, discovery insertions, diversity controller | C | Shared-moment loader wired (`routes/wall.ts:856`), `WallDiscoveryInsertionService`, `WallDiversityService`. |
| W195 | 5 — Global Input Intelligence steering and Compass handoffs | C | `WallSessionIntentService`, `services/wallCompass.ts`, behind their two flags. |
| W196 | 6 — RAB/Buddy contextual integration and Dispatch projections | C | **Now complete**: the buddy Context Thread *and* `loadContextualOpportunityCandidates` producing `buddy_dispatch`/`buddy_around`, wired at `routes/wall.ts:861` behind `isWallRabEnabled` + the booking KYC gate. This is the item the 2026-09-04 certification called PARTIAL. |
| W197 | 7 — Outcome learning, advanced personalization, continuous certification | C | `trackRealWorldOutcome` (consent-gated), `DiscoveryRankingService` personalization, and the server telemetry sink `routes/wallTelemetry.ts` + migration 2308. *Deployment caveat in §4.* |

### §40 Non-Negotiable Product Tests

| id | Test | V | Evidence |
| --- | --- | --- | --- |
| W198 | Enjoyable purely as social media | C | `WallFeed` renders with zero dependency on live or context surfaces; test `components/__tests__/WallScreen.liveDegrades.component.test.tsx`. |
| W199 | Live For You is ignorable | C | Returns `null` when empty; `components/__tests__/LiveForYouStrip.boundedIgnorable.component.test.tsx`. |
| W200 | Strict chronology is available | C | `FollowingFeedService` + always-rendered `FeedModeSwitcher`; `components/__tests__/WallScreen.modeSwitch.component.test.tsx`. |
| W201 | Postcards and videos feel native and distinct | C | Distinct renderers, distinct server producers; `components/__tests__/WallScreen.objectTypes.component.test.tsx`. |
| W202 | Contextual intelligence appears only when useful | C | The §9 gate defaults false and at most one thread attaches per object. |
| W203 | A social object can lead to Map/Trip/Compass/Gem/Buddy without forcing the transition | C | Handoffs were always additive and never auto-navigating; the W verdict was consequential on W7, and W7 has closed — `join`, `message` and a persisting `save` all have producers, so the destination SET the spec names is now complete. **Moved W→C in the §6 recensus, on W7's evidence.** |
| W204 | If all intelligence services fail, a safe functional social feed remains | C | **Re-measured at this head (§15), because this lane changed what "wrapped" means.** Every subsystem call in `routes/wall.ts` is still individually wrapped, and the wrapping is now REACHABLE: supabase-js resolves a rejected query with `{ data: null, error }` rather than throwing, so a read written `const { data } = await q` never entered the `catch` written for it. `routes/wall.ts:159#function rowsOrThrow(` and `services/wall/WallCandidateLoaders.ts:164#function rowsOrThrow(` convert that envelope into a throw. **Counted: 15 `rowsOrThrow` call sites (5 in `routes/wall.ts`, 10 in `services/wall/WallCandidateLoaders.ts`); all 15 sit inside a `try`; all 15 governing `catch` blocks log and then either return a degraded value or fall through to an empty accumulator — ZERO rethrow, so no new path can 500.** The route's own `/wall/live` thunk is the one deliberate new throw (`routes/wall.ts:1562#throw new Error("wall/live: the strip's place source could not be read");`) and it is raised inside `buildLiveStrip`'s `try`, which is why that route still answers 200. Tests: `test/wallRouteDegradation.test.ts`, `test/wallFailureVsEmpty.test.ts`. |

### §41 End-to-End Wall Loop

| id | Requirement | V | Evidence |
| --- | --- | --- | --- |
| W205 | open → live → feed → object → engage → context → handoff → real-world action → create → graph/memory → future relevance | C | The return leg is closed, and closed through a DEPLOYED store. `POST /wall/action { action: "hide" }` had always written `rank_events` (surface='wall', event_type=ranking_item_hidden) and nothing had ever read it, so a "not interested" lived in React state and came back on the next launch. `routes/wall.ts:441#loadViewerSuppressions` reads it back and removes the object for that viewer. Deliberately NOT closed through `wall_telemetry_events` (migration 2308), which is not applied in production — a loop closed through an undeployed table is closed on paper. It is a VISIBILITY filter, not a ranking term, which is why it holds identically in Following where relevance reordering is forbidden. **Moved W→C in the §6 recensus.** |

---

## 3. What could not be verified (9), and six deployment facts

Nine requirements, counted honestly in their own bucket and never folded into
either side.

| id | § | Why it cannot be settled by construction |
| --- | --- | --- |
| W71 | 17 | Voice input / typo normalization live in the shared Global Input Intelligence engine, outside this spec's tree. The Wall's delegation is correct; the engine's capability is another spec's census. |
| W146 | 33 | `<500 ms` backend needs a real database. The existing test bounds read count against a fake client. |
| W149 | 33 | 60 fps needs a device. |
| W159, W167, W168 | 35 | Visual/comprehension judgements ("generous whitespace", "excessive badges", "understand without knowing the architecture"). |
| W170, W173 | 36 | Screen-reader behaviour of the shared video player's transport controls, and decorative-typography legibility. Both need a real screen reader on a real screen. (W174 left this bucket in the §6 recensus — see its row.) |

**Six deployment facts that bound the built code.** These are *not* construction
verdicts and are not in the 205 — but they decide whether the built code can do
anything, and they are the most consequential paragraphs in this census.

1. **The whole Wall is dark.** Every route short-circuits on `wall_enabled`, and migration 2270 seeds all five flags OFF with a postcondition that fails the migration if any is ON (`2270_wall_feature_flags.sql:26-30`). 2272 seeds two more OFF. Whether any has since been flipped is a database question this census does not ask.
2. **Live For You's `place_state` kind is structurally empty in production.** `readLiveClaimEnvelopes` returns `[]` when the promoted-scope allowlist is empty (`lib/liveClaimRead.ts:374#if (promotedScopes.size === 0) return [];`), and `intel_live_promoted_scopes` was then on the writerless-reads ratchet as a deliberately-empty human allowlist (corrected 2026-12-30: struck off on 2026-09-07, because migration 2430 gave the table a writer behind a flag that starts off; it only records what a person decided) whose own note said: *"This is why `wall_live_for_you_enabled` should stay off: it would serve an empty strip"* (today the note on the striking off is at `src/scripts/checkWriterlessReads.ts:198-204`). The other five strip kinds have their own producers and are unaffected.
3. **§16's two clocks depend on a flag-gated writer.** `recordMediaAsset` returns early unless `media_canonical_enabled` is on (`artifacts/api-server/src/lib/mediaAssets.ts:328#if (!(await isFlagEnabled(sc, "media_canonical_enabled"))) return NONE;`), so `media_assets.captured_at` — the only `experienceAt` source — is written only when that flag is lit. The producer chain is complete and correct in code; whether it produces anything is a deployment fact.
4. **§32's server sink is not deployed.** Migration 2308 creates `wall_telemetry_events`; production contains exactly one `wall*` table, `wall_session_intents`. Thirteen of the fifteen client-emitted §32 events therefore have nowhere to land, and the transport is fire-and-forget so the 404 is silent. The client half and the route half are both built and correct.
5. **`wall_session_intents` is the Wall's only storage, and it does have writers** — `artifacts/api-server/src/services/wall/WallSessionIntentService.ts:341#await sc.from("wall_session_intents").upsert(` (upsert), `artifacts/api-server/src/services/wall/WallSessionIntentService.ts:365#await sc.from("wall_session_intents").delete().eq("user_id", userId);` (delete), plus the account-deletion step at `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts:1243#delete_wall_session_intent` (cited as line 1068 until §8; see §8.1). It is *not* on the writerless-reads ratchet (`KNOWN_WRITERLESS_READS`, `checkWriterlessReads.ts:102-213`, does not list it). The counter-signal in the brief — one `wall*` table — is real and is explained: **the Wall genuinely rides on `posts`, `post_media`, `media_assets`, `media_attachments`, `shared_moments`, `places`, `hidden_gems`, `rent_buddy_profiles`, `trips`, `trip_members`, `user_follows`, `blocks` and `rank_events`, and owns almost no state of its own by design (§30).** That is the architecture working as specified, not a gap. The one thing it *should* own and does not yet have deployed is the §32 telemetry sink.
6. **Writer-attribution caveat.** `checkWriterlessReads.ts:39-41` states that a dynamic `.from(expr)` anywhere makes writer attribution INCOMPLETE and that the check errs toward silence. Every "nothing writes X" claim above was settled by reading the writer call sites, not by grepping `from("…")`.

---

## 4. Reconciliation with `wall-certification.md`

That document certifies commit `8f186410d` (2026-09-04). This census reads
`ebe72b34`. Work landed in between, and the certification is stale **in the
built direction on all three of its open items**.

### 4.1 The "38 of 41 sections fully built" claim, tested section by section

I agree that 38 sections are built. I additionally find that **the three it
called PARTIAL are now built too**, so at its own grain the honest count is
41/41:

| § | Certification verdict | This census | Why |
| --- | --- | --- | --- |
| §16 Two clocks | PARTIAL — "no producer assigns `experienceAt`" | **Built** | `WallCandidateLoaders.loadCapturedAtByEntity:201` + assignments at `:469`/`:721`, fed by the `captured_at` writer added at `artifacts/api-server/src/routes/posts.ts:162#const capturedAt =` and `artifacts/api-server/src/routes/posts.ts:316#capturedAt,`. The certification's own completion condition ("a legitimate source assigns `experienceAt` … with tests proving `publishedAt` and `experienceAt` can differ") is met — `test/mediaCapturedAtWriter.test.ts` is that test. |
| §19 / Phase 6 | PARTIAL — "`contextual_opportunity` has no candidate producer; 1 of 7 object types unreachable" | **Built** | `loadContextualOpportunityCandidates` exists and is wired at `routes/wall.ts:861`, behind `isWallRabEnabled` + `checkBookingKycGate` + the consolidated `enforceBookingCreationGates`. All 7 object types are now server-emittable. Tests: `test/wallOpportunityLoader.test.ts`, `test/wallOpportunityRoute.test.ts`. |
| §31 Caching & prefetch | PARTIAL — "`wallPrefetch.ts` … does not exist; zero hits for `prefetch`" | **Built** | `services/wallPrefetch.ts` (264 lines) implements both halves — first-page cache with two horizons and a media prefetch with `DEFAULT_PREFETCH_COUNT = 4` — and `hooks/useWallFeed.ts:279` calls it. Test: `services/__tests__/wallPrefetch.component.test.ts` (12 cases). |

The remaining 38 I also find built at section grain, with these **corrections to
its evidence**, none of which change a section verdict:

- **§8** — the certification credits five Context Thread readers ("live, trip, social, gem, buddy"). There are **eight**; `map` (`:748`), `memory` (`:803`) and `compass` (`:854`) exist too. Its §8 verdict was right for a weaker reason than the code supports.
- **§15** — it cites `liveStripDeduplication` as a policy field. That field no longer exists on `FeedDiversityPolicy`; it was removed as a documented permanent no-op (`WallDiversityService.ts:24-41`) and the rule migrated to `ContextThreadService`, where it now covers every place-anchored kind rather than only `live_place`. Stronger than the cited version.
- **§29** — it lists `wallPrefetch.ts` as absent. It exists.
- **§33** — it reclassifies Performance as "BUILT (construction)" and moves `<500 ms` / 60 fps to Runtime QA. I agree with the *reclassification* and disagree with the *accounting*: the two runtime targets are two of my 205 requirements and they sit in CANNOT-VERIFY, where they are visible, rather than being netted out of the denominator.

### 4.2 Where the numbers part company, and why

The disagreement is not about any single section. It is about what a 41-cell
denominator can express.

A section scores BUILT the moment its named artifact exists and does something.
Seven requirements inside sections the certification scores BUILT do not do what
the spec asks, and there is no cell in that ledger to record them:

- **§2 / §40** — `join` and `message` have **no server producer** anywhere (they exist only in the client's route resolver, `wallItemShared.tsx:117,129`, for actions the server never emits), and `save` is a React state toggle that writes nothing (`wallItemShared.tsx:478-482`). Three of the eight real-world actions §2 names are not real. §2 and §40 both score BUILT in the certification.
- **§21** — the "interpret a cluster of social signals" behaviour is absent; only the safe per-object prompt exists.
- **§35** — the Wall's accent colours are vermilion (`#FF4D2E`) and teal-ink (`#0A3D4A`); Portava purple, which §35 names explicitly, appears nowhere in the Wall tree. The certification scores §35 BUILT citing "purple as accent". *(Superseded 2026-09-14: the owner ruled SPEC IS STALE — `docs/architecture/brand-palette-decision.md` — so vermilion IS the named accent and this is no longer a divergence. The certification's §35 verdict was right for the wrong reason. See §10.)*
- **§37** — moderation takedowns propagate server-side on every request but **not** through the 24-hour client first-page cache, which is the one path where a taken-down object can still paint. The certification scores §37 BUILT.
- **§38** — the accessibility test family proves reduced motion four ways and proves nothing about focus order or contrast; there is no accessibility test file in the Wall tree. The certification scores §38 BUILT citing "TABLE 6 families all represented".
- **§41** — the loop's return leg (outcome → future relevance) has no deployed destination.

Only one of these (§37's offline takedown path) has a safety edge; the rest are
unwired affordances or cosmetic divergence. That is why the construction number
survives and the correctness number is 3.4 points lower rather than twenty.

### 4.3 Net position

**I do not dispute ~96%.** At 205 requirements the Wall measures **95.1%
constructed**, and the certification's 96.3% part-credit figure is a fair
statement of the same fact. Where I part company is on what that number is
allowed to stand for:

| Question | Certification | This census |
| --- | --- | --- |
| How much of the named code exists and is wired? | ~96% | **95.1%** — agreed |
| How much of it does what the spec says? | not asked | **91.7%** |
| How much is honestly unverifiable? | folded into a "Runtime QA owed" narrative | **4.4%**, itemised, in its own bucket |
| How many sections are fully built? | 38 of 41 | **41 of 41** — the certification is stale, in the Wall's favour |
| Can any of it actually run today? | §12 flags this for §16's flag only | **Six deployment facts**, §3 above |

The certification's real weakness is not its arithmetic. It is that it has one
number where three are needed, it leans on a "runtime-QA" narrative where an
explicit CANNOT-VERIFY count belongs, and it treats the deployment question as a
footnote when — for the §32 telemetry sink, the empty live-scope allowlist and
the flag-gated `captured_at` writer — deployment is the difference between built
code and working product.

---

## 5. Open PRs that would change a verdict

Censused state is `main`. One open PR touches the Wall:

- **#459 — "Make a failed Wall read distinguishable from an empty Wall feed." — NO LONGER OPEN: it is IN the tree this document is now read against.** It adds `rowsOrThrow` so PostgREST errors reach the `catch` blocks that already exist, records `spineFailed` (beside `main`'s own `followGraphKnown`) as a fact, stops inferring `followingReachedEnd` from an unreadable fetch, and adds an optional `WallResponse.degraded?: WallLane[]`. **§15 re-measured it rather than inheriting this paragraph, and confirms the conclusion while CORRECTING one of its two reasons.** The §34 half was right. The §27 half was WRONG as written: `caughtUp` was not "already guarded by `reachedEnd`" for this case, because `FollowingFeedService.ts:133#const reachedEnd = opts.reachedEnd ?? true;` reads an ABSENT `reachedEnd` as *the caller fetched the whole set* — and the old failure path returned exactly that absence, so an unreadable spine produced `caughtUp: true`. The guard covered a short fetch; it never covered a fetch that did not happen. No verdict moves either way, but the reason it does not move is not the one this paragraph gave, and a forecast that is right for the wrong reason is the kind that gets inherited. **Read §15, not this bullet, for what was measured.**

---

## 6. Recensus at `9f8122ff` — what moved, and what would turn it back

The §2 pass above was taken at working tree `ebe72b34`. This section re-reads it
at `9f8122ff5ed233a367fda6431589c9cb97df7979` and is the reason the Headline
carries a `head_commit`: a census with no commit is a claim about an unknown
tree, and ten of this repository's thirteen censuses were in that state when this
one was reopened.

**Eight rows moved, all in the built direction, and none of them because a
standard was lowered.** Six were already true in the tree and the census had gone
stale; two were built during the recensus.

| id | was | now | moved by |
| --- | --- | --- | --- |
| W7 | W | C | already true — `join`, `message` and a persisting `save` all acquired producers after `ebe72b34` |
| W86 | W | C | already true — `buildCompassClusterCandidate` and its 19 tests |
| W174 | ? | C | already true — the accessibility tree IS testable without a device, which the `?` had conceded too early |
| W179 | W | C | already true — client-cache revalidation, wired on the offline path |
| W190 | W | C | already true — contrast is arithmetic over the real tokens; focus order is over the real tree |
| W203 | W | C | consequential — its W verdict was entirely W7's |
| W205 | W | C | already true — the return leg closed through the DEPLOYED `rank_events`, not the undeployed telemetry table |
| W178 | N | C | **built during this recensus** — see below |

### The one row where the previous verdict's REASONING was wrong, not just stale

W178's N said: *"no promoted-content concept exists in the Wall at all — the rule
holds vacuously today."* The premise was false. `sponsored` and `imported_owned`
are two of the eight members of `lib/intelContracts.ts:44#SOURCE_CLASSES`, they
are accepted by the live read path, and they already reached the Wall's
producers. So the rule was not holding vacuously — it was holding **halfway**,
which is a worse state than the census described:

- **separated:** yes, and for some time. A promotional source class can only
  produce a non-observation truth class.
- **labelled:** no. The system knew a claim was paid and did not say so. The
  viewer got a slightly hedged live card with no way to learn why.

"Separated but silent" is the failure a vacuity verdict cannot see, because
nothing is missing — everything present is simply not talking. The label half is
now built and derived from the same `sourceClass` expression as the separation,
so the two cannot disagree.

### What would turn each of these red

Not rhetorical. Every row above was moved on something a mutation can break:

| id | delete this | and |
| --- | --- | --- |
| W7 | the `join` action literal in `LiveForYouService` | `wallLiveForYouKinds.test.ts` fails on the event candidate's action type |
| W86 | the `buildCompassClusterCandidate` call at `ContextThreadService.ts:1096#buildCompassClusterCandidate` | 19 cluster tests lose their producer |
| W174 | `importantForAccessibility="no"` from the strip card's inner Texts | the strip's focus order becomes 3 stops per card and the merged-focus test fails |
| W179 | the `revalidateFirstPageCache` call in `useWallFeed` | `useWallFeed.offlineCache` loses the one path where a takedown reaches the cache |
| W190 | any Wall text style's colour token for one that cannot reach AA | the tree scan at `WallAccessibility.component.test.tsx:183#AA-capable` goes red |
| W178 | the `promotionLabelFor` spread from either producer | `wallPromotionDisclosure.test.ts` drops from 10 pass to 8 pass / 2 fail — **measured, not predicted** |
| W205 | the `loadViewerSuppressions` read | a "not interested" stops surviving a relaunch |

W203 is the exception and is marked as such: it moved on W7's evidence, not on
its own, because its W verdict was explicitly consequential ("two of the named
destinations are unreachable **because** their actions have no producer").

### What did NOT move, and why

- **W166** (Portava purple is an interaction/accent colour) stays **W**. The
  structural half holds — no card uses the accent as a background wash — but the
  Wall's accent tokens are vermilion `#FF4D2E` and teal-ink `#0A3D4A`, not
  purple. This is an OWNER decision about the brand, not an engineering gap, and
  it is not one this recensus may take: repainting the accent is a one-line
  change and an irreversible product statement. It is the last open row.
- **The eight CANNOT-VERIFY rows** stay `?`. Seven need a device, a database or a
  human judgement (§3). The eighth, W71, belongs to another spec's census. None
  of them was reclassified to make a number better; W174 left the bucket because
  its stated reason turned out to be wrong, which is the only honest way out of
  it.
- **The six deployment facts in §3 are unchanged and still bound everything
  above.** The Wall is flag-dark, migration 2270 seeds all five flags OFF with a
  postcondition that fails the migration if any is ON, and 2272 seeds two more
  OFF. **196 of 205 requirements built on a branch is not 196 requirements
  working.** Nothing in this section says a single viewer has seen any of it.

### The citations are now enforced, not vouched for

Every `path:line` in this file resolves, and the load-bearing ones carry an
anchor, because this document and `wall-certification.md` were adopted into
`check-doc-citations`'s COVERED registry during this recensus — closing a finding
that script's own header had been carrying as prose. Two classes of decay were
found: 7 citations pointing past the end of a shrunken file, which the range half
already caught, and many more that were IN RANGE AND WRONG, which only an anchor
can catch. The recensus then invalidated four of its own repaired citations by
editing the files it cited, in the same pass, and the anchors caught that too.

---

## §7 — The correctness pass, 2026-09-13: the one W did not move, and here is the honest reason

*Re-measured at `3ca68cb06`. **No verdict in this census changed and no Wall file was edited.** What
follows is the account of why, and of what the eight CANNOT-VERIFY rows actually are — which on this
census is worth more than the W, because there are eight of them against one.*

### 7.1 W166 is not a defect. It is a brand decision nobody has made.

W166 asks that *"Portava purple is an interaction/accent colour, not a background wash"* (spec `:279`).
Re-executed at this commit:

- **There is no purple in the tree.** `grep -rniE 'purple' travel-buddy-standalone/src/theme/` returns
  nothing. The Wall's accents are `travel-buddy-standalone/src/theme/tokens.ts:12#signal: '#FF4D2E', // vermilion — primary action + live pulse only`
  and `travel-buddy-standalone/src/theme/tokens.ts:14#deep: '#0A3D4A', // teal-ink — destination accents`,
  inside a palette whose own header declares the direction —
  `travel-buddy-standalone/src/theme/tokens.ts:3#Editorial / passport visual direction. One bold device (the stamp),`.
- **The structural half of the rule HOLDS, and was re-executed rather than asserted.** A grep for the
  accent tokens used as a `backgroundColor` across the Wall's own components
  (`components/objects/`, `ContextThreadView.tsx`, `WallFeed.tsx`, `LiveForYouStrip.tsx`) returns
  nothing: no card is washed in the accent. Whatever colour the accent is, it is used as an accent.

So the row is one clause with two halves, and the tree satisfies the half that is about
CONSTRUCTION and contradicts the half that is about BRAND. **Moving it to `C` would require either
repainting every Wall surface purple — a user-visible change to a design direction the tokens file
states in its first line and every other surface shares — or re-reading the requirement until it
passes, which is the one thing a census must never do.** Neither is an engineering decision, so
neither was taken.

**This is the same decision as `census-passport.md` D-DESIGN**, where §27's dark-navy-and-purple
specification meets a white-paper-and-red-seal palette and costs **five** rows (P13, P128, P129,
P132, P133). Across the two censuses one unmade brand call holds **six** requirements wrong. It is a
portfolio decision, and it is cheaper to make once than to keep re-measuring.

| # | Decision | Why it is the owner's |
|---|---|---|
| D-WALL-COLOUR | Amend the §35 clause to name the shipped accent, or repaint the accent to the specified purple. Until one happens W166 is permanently W and `census-passport.md`'s five design rows are permanently W. | It changes either a specification or every screen. Engineering can state the divergence — which it now has, on both sides — but cannot resolve it. |

### 7.2 The eight CANNOT-VERIFY rows are three different things, and only one is a hole

`?` reads as one bucket and is not. Re-executed at this commit, the eight split cleanly:

| kind | rows | what would close it |
|---|---|---|
| **Not this census's requirement** | W71 | Nothing here. The Wall delegates to the shared gateway; whether that gateway implements voice input is a Global Input Intelligence question, graded there. The `?` is a SCOPE statement and is correct as written. |
| **A judgement with no decidable predicate** | W159 · W167 · W168 | "Generous" whitespace, "excessive" badges, and whether a user understands the Wall without knowing the architecture. No amount of code makes these decidable; they need a designer and users. Recording them as `?` is the honest answer and always will be. |
| **Measurable, but not from here** | W146 · W149 · W170 · W173 | Four rows that a machine CAN answer, with a tool this pass did not have. |

**The last four are the only ones worth anyone's time**, and they are not equal:

| id | what it needs | how far away it is |
|---|---|---|
| W170 (video controls remain screen-reader accessible) | **ONE TEST RUN.** See §7.3 — the code and the test both already exist. | Closest. **Done in §9; row is now `C`.** |
| W146 (first server page < 500 ms backend) | A benchmark against real Postgres. `artifacts/api-server/src/test/wallPerformance.test.ts:240#function corpusClient()` bounds read count and slope against an in-memory fake, which is the right thing to pin in CI and cannot produce a wall-clock number. | Needs the DB harness. **Still true in §9 — but the page's serialized round-trip DEPTH is now measured, which says what latency the target implies.** |
| W149 (60 fps scroll) | A device or an instrumented emulator. | Needs hardware. |
| W173 (postcard typography stays readable) | A rendered screen and a real screen reader. | Needs hardware + a human — **for the aesthetic half only. §9 shows contrast, size and tree-presence were decidable all along; row is now `C`.** |

### 7.3 W170 is one test run from `C`, and the run is the blocker — not the code

§6 moved W174 from `?` to `C` on a specific argument: *"the `?` was correct about the PROPERTY and
wrong about the reach — focus order is a runtime property of the RN accessibility tree, and
@testing-library/react-native renders that tree, so it is testable without a device."*

**The identical argument applies to W170, and the evidence is already in the tree.** The transport
controls this row says "belong to `SharedVideoPlayer` and their screen-reader behaviour needs a
device" declare both halves of what a screen reader reads:

- `travel-buddy-standalone/src/components/ui/SharedVideoPlayer.tsx:344#accessibilityLabel={isPlaying ? 'Pause video' : 'Play video'}`
- `travel-buddy-standalone/src/components/ui/SharedVideoPlayer.tsx:360#accessibilityLabel={isMuted ? 'Unmute' : 'Mute'}`

and the component test that exercises them reaches them **by those labels**, so removing one fails
it rather than silently changing what a screen reader would announce:
`travel-buddy-standalone/src/components/ui/__tests__/SharedVideoPlayer.component.test.tsx:137#const tapZone = screen.getByLabelText('Play video');`
and `travel-buddy-standalone/src/components/ui/__tests__/SharedVideoPlayer.component.test.tsx:149#const muteBtn = screen.getByLabelText('Unmute');`.

**The row did not move, and the reason is this pass, not the Wall.** `travel-buddy-standalone` is
outside the pnpm workspace (`pnpm-workspace.yaml` lists `artifacts/*`, `lib/*`, `packages/*`,
`scripts`), its `node_modules` is absent in this worktree, and `jest --preset jest-expo` cannot
resolve. Installing an Expo/React-Native toolchain to run one file was ruled out. **This pass moves
no row on a claim it did not execute**, so W170 stays `?` with a much smaller remainder: the declared
accessibility tree is already pinned, and what still genuinely needs a device is how a REAL screen
reader traverses it — which is precisely the residue W174 kept while moving to `C`.

Whoever runs `pnpm --filter travel-buddy-standalone test:component` next should move this row, and
should keep the device caveat when they do.

### 7.4 What this pass did NOT find

It found **no stale evidence** in the Wall rows it re-executed (W71, W146, W149, W159, W166, W167,
W168, W170, W173 — the nine non-`C` rows, and all nine still say what the tree says). That is a
better result than either compass or discovery returned in the same pass and it should be read
carefully: **only nine of 205 rows were re-opened here.** The other 196 `C` rows rest on the §6
recensus and on `check:doc-citations`, which proves a cited line exists, not that the sentence about
it is still true. The Wall's citations are anchored, which makes that proof stronger than most of the
corpus — and still not the same proof.

### 7.5 Headline — unchanged, and that is the finding

> **Wall, at `3ca68cb06`: 205 requirements · 196 BUILT-AND-CORRECT · 1 BUILT-BUT-WRONG · 0 NOT-BUILT ·
> 8 CANNOT-VERIFY → CONSTRUCTED 197 / 205 = 96.1 % · CORRECT 196 / 205 = 95.6 %.** The
> CONSTRUCTED-to-CORRECT gap is **0.5 points** and it is held by a colour name. The gap that actually
> limits this census is the CANNOT-VERIFY share — **3.9 %, eight rows against one wrong one** — and
> §7.2 says which four of the eight a machine could answer and which four never will.

| BUILT-AND-CORRECT | **196** |
|---|---|
| BUILT-BUT-WRONG | **1** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **8** |

---

## §8 — Freshness, 2026-09-13: the file that changed was harmless; the citation it exposed was not

`check:census-freshness` called this census stale because one counted file changed that the
acknowledgement did not name: `artifacts/api-server/src/services/accountDeletion/AccountDeletionService.ts`.
Revalidating the affected row — rather than adding the filename to a ledger and moving on — found a
broken pointer that had been broken since before this census was written.

### 8.1 W68's account-deletion citation was never right, and nothing could have caught it

W68 and §4's prose both cited `AccountDeletionService.ts` line 1068 for the `wall_session_intents`
deletion step. It is not there and never was:

| Commit | Where `delete_wall_session_intent` actually is | What `:1068` actually is |
|---|---|---|
| `42aeac38` (this census's own `head_commit`) | line 1102 | `{ name: "delete_user_saves", … }` |
| HEAD | line 1138 | a `warnings.push` inside the memories step |

So the citation was **34 lines wrong on the day it was written** and is 70 lines wrong now. The
freshness change did not break it; the change merely caused it to be looked at.

**Why no checker found it.** The citation was UNANCHORED — a bare `path:line`. `check:doc-citations`
verifies exactly one thing about that form, that the file is long enough, and a 1,300-line file is
long enough for line 1068. `check:citation-targets` verifies the line is not blank or pure
punctuation, and `delete_user_saves` is neither. Both passed, for months, on a pointer naming the
wrong statement. This is the fourth time an anchored citation would have caught something an
unanchored one hid, and it is the argument for the anchor form stated in one row rather than in the
abstract.

Both citations are now `…:1138#delete_wall_session_intent`. The anchor is unique in the file
(one occurrence; the two other matches in the tree are in `test/accountDeletionCascade.test.ts` and
a comment in `lib/deletionDispositions.ts`), so the next time this step moves, the checker names it.

**W68's VERDICT does not move and is not re-derived here.** It was `C` because the step exists and
runs, and it does exist and does run — at a line the document was naming wrongly. A wrong pointer to
a real thing is a citation defect, not a verdict defect, and calling it either more or less than that
would be the mistake.

### 8.2 The change itself: additive, and nowhere near anything this census grades

`f9d0b9a07` added 36 lines to `AccountDeletionService.ts`: one import, and one new step
`request_provider_verification_deletion` inserted at lines 971-1006, immediately above the existing
`delete_identity_verifications` step, plus a `warnings.push` on its failure path. **No existing step
was edited, reordered or removed** — the diff is `36 insertions(+), 0 deletions(-)`, which is
checkable rather than asserted.

This census grades that file for exactly one thing: that `wall_session_intents` has a deletion step
(W68, and §4 point 5's rebuttal of the "one `wall*` table" counter-signal). That step is
`{ name: "delete_wall_session_intent", … }`, 130 lines below the last inserted line, byte-identical at
both commits. Identity-verification erasure touches no Wall table and no Wall row.

**What this section does NOT claim.** It does not re-derive W68 or any other row against HEAD. It
argues that this one file's one change cannot have moved this census's one dependency on it, and it
repairs a citation defect it found on the way. The headline is unchanged: 196 C / 1 W / 0 N / 8 CV.

---

## §9 — The nine-row pass, 2026-09-14: two rows moved, six sharpened, one handed to the owner

*Worktree `/home/user/wt-483` at `7d1f2d498` (PR #483 head + the v2 spec install). This
pass re-opened only the nine non-`C` rows — W71, W146, W149, W159, W166, W167, W168, W170,
W173 — and every claim below was executed in this tree, not inherited.*

**Headline: 205 · 198 C · 1 W · 0 N · 6 ? → CONSTRUCTED 199/205 = 97.1 % · CORRECT 198/205
= 96.6 % · CANNOT-VERIFY 6/205 = 2.9 %.** Two rows moved `?→C` (W170, W173). Nothing was
reclassified to improve a number; the seven that did not move say so, and say what would
settle each.

### 9.1 The blocker §7 named was real, and it was the toolchain, not the code

§7.3 recorded W170 as *"one test run from `C`, and the run is the blocker"*: the Wall is
outside the pnpm workspace, `travel-buddy-standalone/node_modules` was absent, and
`jest --preset jest-expo` could not resolve. **That was still true in this worktree.** It
was resolved by pointing the worktree's ignored `node_modules` at the already-installed
copy in the primary checkout (identical `package.json`, byte-for-byte) — an environment
step, not a repository change. `pnpm --filter travel-buddy-standalone` still cannot install
here, and the next person will have to do the same thing; that is a CI/tooling item, not a
Wall one.

With the runner working, the whole Wall client suite runs: **27 suites, 154 tests, green**,
including the three files this pass added. The backend Wall suite is **89 suites, 411
tests, green**. Both typecheck ratchets are unmoved: api-server 864 diagnostics across 116
files, travel-buddy-standalone 176 across 61 — the three new client test files contribute
zero.

### 9.2 What moved

| id | was | now | moved by |
| --- | --- | --- | --- |
| W170 | ? | C | already true — the declared accessibility tree was testable without a device all along, and §7.3 had already written the argument; this pass ran it |
| W173 | ? | C | already true — "readable" is contrast and size, "accessible" is presence in the tree, and both are computed here over the real tokens and the real render |

Both are the W174 shape exactly: **the `?` was right about the residue and wrong about the
reach.** Neither row now claims anything about how a real screen reader sounds, and both
say so in their own evidence.

### 9.3 What did NOT move, and the concrete evidence that would settle each

`?` is still not one bucket. Restated against what this pass could and could not execute:

| id | why it is still `?` | who or what can settle it |
| --- | --- | --- |
| W71 | Voice input has **no producer anywhere in this repository** — nothing in `lib/inputAssistance/` mentions voice, speech or dictation, and no speech-to-text package is a dependency. The Wall's half is now under test (it delegates verbatim and owns no normalizer), so no Wall change can move this. | The **Global Input Intelligence** lane: a speech-capture surface feeding `generateSuggestions`, graded on `census-input-intelligence.md`. |
| W146 | The 500 ms figure is a wall-clock number against a real database and this tree has no database in CI. | **Anyone with a Postgres harness**: run the existing `wallPerformance` corpus against `supabase start` or staging with the Wall flags on, and read p50/p95 off the wire. No new Wall code is required. |
| W149 | Frame time needs frames. | **A device**: a Perfetto / Flipper frame capture on the supported-floor Android, scrolling a 60-item For You feed with video, reporting the share of frames over 16.7 ms. |
| W159 · W167 · W168 | The predicates are "generous", "excessive" and "understands" — judgements, not measurements. | **A named designer** (W159, W167) signing off or refusing against a screenshot set, and **users** (W168): an unmoderated comprehension test, threshold agreed in advance, result recorded here with a date. |

**W166 is not in that table because it is not a measurement problem.** It is decision
**D-WALL-COLOUR** (§7.1), unchanged and still open, and it is the same decision as
`census-passport.md`'s D-DESIGN: across the two censuses one unmade brand call holds **six**
requirements wrong. What changed this pass is only that the half engineering owns — the
accent is never a background wash — stopped being a grep in a document and became a test
that fails when a card is painted in it.

### 9.4 The measurement this pass added that nobody had, and what it says

W146's evidence had a gap that was invisible because the file that should have caught it
was measuring something else. The Wall's first page issues ~343 supabase calls; issued
concurrently that is one round trip, and issued in single file it is 343. **Nothing in the
repository knew which.** Giving every fake query a known latency and differencing two
non-zero points answers it: **92–93 serialized round trips**, which means the 500 ms
target holds only if the average round trip lands inside ~5.4 ms.

The same technique showed the existing guards are looser than they read. Adding ONE awaited
read per feed item to `routes/wall.ts` moves the depth from ~92 to ~113 and the modelled
page from ~378 ms to ~459 ms — and the 375-read ratchet (363 reads) and the 9-per-item
slope ratchet (8.3) **both still pass**. The depth ratchet at 110 is the only line in the file that catches it,
and it was sized against that measured regression rather than guessed.

The client half has the same shape: `WallFeed`'s `windowSize` could be widened from 7 to 21
— tripling the cells retained around the viewport on a device — **without changing any test
in this repository**, because `VirtualizedList` never scrolls under jest. It is now pinned.

### 9.5 What this pass did not do

- It did not re-open the 196 rows §6 and §7 left `C`. Nine rows were read; the rest rest on
  those passes and on `check:doc-citations`, which proves a cited line exists, not that the
  sentence about it is still true.
- It did not touch a brand colour, a feature flag, a migration, or any file outside the Wall
  lane's ownership.
- **It changed counted files, so this census is now STALE against its declared
  `head_commit`** — `check:census-freshness` names `artifacts/api-server/src/test/wallPerformance.test.ts`
  and `travel-buddy-standalone/src/features/wall/components/__tests__/WallFeed.renderCost.component.test.tsx`.
  Both are TEST files this census cites as evidence and neither changes any behaviour a row
  grades. The acknowledgement ledger belongs to the integration owner and was deliberately
  not edited here; re-declaring `head_commit` at the commit that lands this work is the
  correct resolution, not an acknowledgement entry.
- **It repaired nine decayed citations and, in doing so, exposed a scope gap it may not
  close.** `check:citation-targets` listed nine census-wall pointers that landed on a blank
  line or a bare brace — W17's live-candidate call (174 lines adrift), all eight of W36's
  context-thread readers, W66's two `routes/posts.ts` writer pointers, W85/W155's Compass
  flag gate, W97's whole six-step pipeline chain, W176's rate-limit sites (which turned out
  to be FOUR, not three) and the `media_canonical_enabled` early return. Each claim was
  RE-READ against this tree before its pointer was moved — no verdict changed, and every
  repaired pointer now carries an anchor. census-wall's misses went **9 → 0** and the
  repository-wide figure fell below its ceiling. *(The one remaining `:1068` in §8.1 is
  prose ABOUT a wrong pointer and was rewritten as "line 1068" so no checker reads it as a
  citation; the argument is unchanged.)*
  **The gap:** qualifying W66's writer pointer to `artifacts/api-server/src/routes/posts.ts`
  made it resolvable, and it is **not in this census's `CENSUS_SCOPE`** — so
  `check:census-scope-coverage` drops from 96 % to 95 % and goes red. That is a real
  omission, not an artefact: this census grades the `experienceAt` chain and that file is
  the only writer in it. The fix is one line in
  `artifacts/api-server/src/scripts/checkCensusFreshness.ts`, which this lane may not edit.
  **CROSS-LANE REQUEST to the integration owner: add `"artifacts/api-server/src/routes/posts.ts"`
  to `census-wall.md`'s scope list.** The citation was deliberately left precise rather than
  reverted to the ambiguous short form, because a check that reddens when a document gets
  more accurate is a finding to act on, not one to hide.
- **Nothing here says any of it runs.** The six deployment facts in §3 are unchanged: the
  Wall is flag-dark, migration 2270 seeds all five flags OFF with a postcondition that fails
  the migration if any is ON, and 2272 seeds two more OFF. 198 of 205 requirements built on a
  branch is not 198 requirements working, and no viewer has seen any of it.

### 9.6 Headline — restated from the rows, which is the only form that can be checked

> **Wall, at `7d1f2d498` (worktree): 205 requirements · 198 BUILT-AND-CORRECT · 1
> BUILT-BUT-WRONG · 0 NOT-BUILT · 6 CANNOT-VERIFY → CONSTRUCTED 199 / 205 = 97.1 % ·
> CORRECT 198 / 205 = 96.6 %.** The CONSTRUCTED-to-CORRECT gap is **0.5 points** and it is
> still held by a colour name that is an owner's to choose. The CANNOT-VERIFY share is
> **2.9 %, six rows** — two of which a machine could still answer (W146 with a database,
> W149 with a device) and four of which need a designer or users and always will.

| BUILT-AND-CORRECT | **198** |
|---|---|
| BUILT-BUT-WRONG | **1** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

198 + 1 + 0 + 6 = 205. These are the §2 rows, counted; the §6 and §7 headlines above are
the dated records of those passes and are deliberately left as written.

---

## §10 — The palette ruling, 2026-09-14: one row moved, and only after it was opened

*Worktree `/home/user/wt-483` at `7d1f2d498`. This pass touched **no code at all** —
no token, no component, no test. The ruling's own closing paragraph forbids it:
"Build upon existing components and shared tokens; do not rebuild working screens."*

**Headline: 205 · 199 C · 0 W · 0 N · 6 ? → CONSTRUCTED 199/205 = 97.1 % · CORRECT
199/205 = 97.1 % · CANNOT-VERIFY 6/205 = 2.9 %.** One row moved `W→C` (W166). The
Wall now carries **no BUILT-BUT-WRONG row**, so CONSTRUCTED and CORRECT are the same
number for the first time; the whole remainder is the six CANNOT-VERIFY rows §9.3
already specified, and none of them is a palette question.

### 10.1 W166 moved, and the ruling is not what moved it

The owner ruled **SPEC IS STALE** on `D-WALL-COLOUR` / the blocker ledger's
`WALL_ACCENT_COLOUR` entry: keep the existing palette, update the conflicting
purple/navy requirements. The ruling is recorded at
`docs/architecture/brand-palette-decision.md`, and it attaches a condition to itself:

> *Verify each affected requirement before closing it; this decision does not
> automatically resolve unrelated theme, layout, or accessibility criteria.*

So the ruling did not close W166. What closed it is that the row was opened and
both halves were established at this tree:

| half | what it asks | established how |
|---|---|---|
| BRAND | the named accent is the accent that ships | `travel-buddy-standalone/src/theme/tokens.ts:12#signal: '#FF4D2E', // vermilion — primary action + live pulse only` and `travel-buddy-standalone/src/theme/tokens.ts:14#deep: '#0A3D4A', // teal-ink — destination accents` are the two colours the ruling ratifies by name, and they are on Wall surfaces at `travel-buddy-standalone/src/features/wall/components/FeedModeSwitcher.tsx:75#backgroundColor: color.signal,` and `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:691#backgroundColor: color.deep,` |
| STRUCTURAL | the accent is an accent and never a card wash | `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:123#no Wall surface paints an accent background outside the named affordances` and `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:141#NO feed object card paints its own surface in the accent` — **run in this worktree, 16/16 green** |

**§9.3 asked whether that test is the evidence a `C` row needs. It is, and the reason
is a property of the test rather than of the ruling.** Its predicate is
`backgroundColor: color.(signal|signalDim|deep)` — matched on the token NAMES, never
on a hex. So it enforces *how the accent may be used* while having no opinion about
*which colour the accent is*, which is precisely the division the ruling drew: the
colour moves, the rule survives. Had the owner ruled PALETTE IS WRONG and supplied a
purple, the same two cases would bind unchanged against the repainted tokens. A test
that only held for one of the two possible rulings would not have been evidence for
either.

The file also carries its own anti-vacuity cases, and they were run, not assumed:
`travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:80#finds the Wall source files`
asserts the scan reaches more than twenty real Wall sources including
`objects/PostcardWallItem.tsx`, and
`travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:114#the rule is real: it matches an accent wash and not an accent icon`
asserts the regex catches `backgroundColor: color.signal` and spares
`tintColor={color.signal}`. A scan that found no files, or a regex that matched
nothing, would fail before the two load-bearing cases could pass vacuously.

**WHAT WOULD TURN W166 RED.** A `backgroundColor: color.signal` or `color.deep` on
any Wall surface outside the three named affordances, or on any of the five object
renderers at all — both cases go red and no allowlist edit hides the second. Or an
owner reversal of `docs/architecture/brand-palette-decision.md`. Neither holds today.

### 10.2 What this pass superseded, and what it deliberately left standing

Three earlier sections describe W166 as open. They are dated records of the passes
that wrote them and are **not** rewritten — that is this document's convention for
§6 and §7 and it applies here too. Read each as superseded by this section:

- **§6** — *"W166 … stays W … This is an OWNER decision about the brand"*. The owner
  has now made it.
- **§7.1 / §7.2** — *"W166 is not a defect. It is a brand decision nobody has made"*,
  and the `D-WALL-COLOUR` row's *"Until one happens W166 is permanently W"*. The
  first of the two forms that table names — *"amend … to name the shipped accent"* —
  is the form the owner chose. **D-WALL-COLOUR is CLOSED.**
- **§9.3** — *"W166 … is decision D-WALL-COLOUR, unchanged and still open, and …
  across the two censuses one unmade brand call holds **six** requirements wrong."*
  That count was an estimate made from the other census's summary rather than from
  its rows, and it did not survive being checked. The real figure is **three** rows
  closed by this ruling across both censuses — W166 here, and P129 and P132 in
  `census-passport.md` §15 — because three of the six (`P13`, `P128`, `P133`) fail on
  something the ruling explicitly does not touch. See `census-passport.md` §15.2.

### 10.3 What the ruling did NOT close, stated so nobody reads this as bigger than it is

- **All six `?` rows are untouched.** Three are judgements (W159, W167, W168), two
  need hardware or a database (W146, W149), and one belongs to another lane's engine
  (W71). A palette ruling is not a designer's sign-off and not a frame capture.
- **W190's contrast verdict is unaffected and was not recomputed.** It is arithmetic
  over the real tokens, and the ruling ratified exactly those tokens, so there is
  nothing to recompute — which was the entire cost of the branch the owner did not
  take.
- **`mapChrome.ts` is out of scope.** Its near-black navy is the Map spec's dark-mode
  ground, a surface rather than a brand accent, and no row in this census grades it.
- **Nothing here says any of it runs.** §3's six deployment facts are unchanged: the
  Wall is flag-dark. 199 of 205 requirements built on a branch is not 199
  requirements working, and no viewer has seen any of it.

### 10.4 Headline — restated from the rows, which is the only form that can be checked

> **Wall, at `7d1f2d498` (worktree): 205 requirements · 199 BUILT-AND-CORRECT · 0
> BUILT-BUT-WRONG · 0 NOT-BUILT · 6 CANNOT-VERIFY → CONSTRUCTED 199 / 205 = 97.1 % ·
> CORRECT 199 / 205 = 97.1 %.** The CONSTRUCTED-to-CORRECT gap is **zero**: the 0.5
> points §9.6 recorded as *"held by a colour name that is an owner's to choose"* was
> held by exactly that, and the owner chose. The CANNOT-VERIFY share is unchanged at
> **2.9 %, six rows** — two a machine could still answer (W146 with a database, W149
> with a device) and four that need a designer or users and always will.

| BUILT-AND-CORRECT | **199** |
|---|---|
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

199 + 0 + 0 + 6 = 205. These are the §2 rows, counted; the §6, §7 and §9 headlines
above are the dated records of those passes and are deliberately left as written.

---

## §11 — The six-row pass, 2026-09-14: every `?` re-executed, none moved, and each now names a person or a machine rather than a gap

*Worktree `/home/user/wt-wallpass` at `7c6255de7`. Scope was the only six rows this
census does not grade `C`: W71, W146, W149, W159, W167, W168. This pass touched **no Wall
code** — not because the rows are decorative, but because after re-executing each one,
**not a single blocker was a missing piece of Wall engineering.** That is the finding, and
it is worth more than a moved row would have been, because it means the Wall's remaining
2.9 % is not work anyone on this lane is failing to do.*

§10.3 already grouped them. This pass opened each one instead of inheriting the grouping,
and confirmed the pin each row rests on is still at the line it claims.

### 11.1 Every pin re-executed at this tree

| id | the pin the row rests on | still there? |
|---|---|---|
| W71 | `artifacts/api-server/src/test/wallSessionIntent.test.ts:203#a misspelling typed into the Wall reaches the database ALREADY typo-normalized` | yes |
| W146 | `artifacts/api-server/src/test/wallPerformance.test.ts:508#const ROUND_TRIP_DEPTH_RATCHET = 110;` and `artifacts/api-server/src/test/wallPerformance.test.ts:486#const FIRST_PAGE_TARGET_MS = 500;` | yes |
| W149 | `travel-buddy-standalone/src/features/wall/components/__tests__/WallFeed.renderCost.component.test.tsx:191#the declared scroll-windowing budget has not been silently widened` | yes |
| W159 | `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:181#no Wall style sets an in-scale-band spacing value that is not a token` | yes |
| W167 | `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:231#nothing in the Wall lays content out in a grid` and `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:261#an object with many actions renders at most THREE chips` | yes |
| W168 | `travel-buddy-standalone/src/features/wall/components/__tests__/WallDesignSystem.component.test.tsx:372#no viewer-facing string names a piece of the Wall machinery` | yes |

### 11.2 What would move each, and who can do it

| id | blocker, stated as an action | who | verdict |
|---|---|---|---|
| W71 | A speech-capture surface that produces text and hands it to `generateSuggestions`. The Wall's half is executed and under test; the Wall cannot tell a transcript from a keystroke, so **no Wall-side change can move this row in either direction**. | **Global Input Intelligence lane** (`census-input-intelligence.md`) | ? |
| W146 | The existing harness pointed at a real Postgres: `_setTestClient` replaced by a supabase-js client against a `supabase start` stack or the CI project, the same 150-post corpus seeded, Wall flags on, p50/p95 of `GET /wall?mode=for_you` read off the wire. **Attempted this pass and abandoned for a stated reason**: this worktree has no database, no `SUPABASE_URL` and no service-role key in its environment, and the only writable project is shared CI — seeding it is an infrastructure change, and the CI workflow files are outside this lane's ownership. No Wall code is needed, and the depth ratchet (~92 serialized round trips) already says what the answer will hinge on. | **CI / infrastructure owner** | ? |
| W149 | A frame-time capture on a named device — a Perfetto trace or Flipper frame graph on the supported Android floor scrolling a 60-item For You feed with video, reporting the share of frames over 16.7 ms. Needs hardware and a person; needs no Wall code. | **A person with a device** | ? |
| W159 | A named designer's sign-off, or refusal, against a screenshot set of the five object renderers at the supported width range, dated in this census. *"Generous"* is a judgement and will never stop being one. The token-band scanner means the spacing cannot drift away from whatever is signed off. | **Owner / design** | ? |
| W167 | The same sign-off, answering one question the code cannot: whether one action row + at most three chips + at most one context thread per card is already too much. Three of the four clauses are structural and are checked; **"excessive" is the whole of what remains.** | **Owner / design** | ? |
| W168 | An unmoderated comprehension test — five to eight people who have never seen the Wall, with the failure threshold agreed in advance and the result recorded here. The machinery-vocabulary scan stops the one regression that could break comprehension silently; it cannot establish that comprehension exists. | **A researcher and users** | ? |

**Note on the design rows.** `docs/architecture/brand-palette-decision.md` is live and was
checked against W159 and W167 rather than assumed irrelevant. It does not reach either:
it amends colour clauses and says so twice, and neither row fails on a colour. W159 fails
on density and whitespace, W167 on quantity. A palette ruling is not a designer's
sign-off — §10.3 said that, and re-opening the rows confirms it rather than merely
repeating it.

### 11.3 One citation repaired, verdict untouched

W71 carried this file's only broken anchor (`check:doc-citations`). The row claimed the
shared alias table is applied at line 164 of
`artifacts/api-server/src/lib/inputAssistance/gateway.ts`. **The claim is still true and
the pointer is not**: the gateway delegated normalization to the §40 QueryNormalizer, the
alias application moved with it, and that line is now blank. Repointed
by reading the claim: the gateway normalizes at
`artifacts/api-server/src/lib/inputAssistance/gateway.ts:271#normalizeQuery`, and the
shared table is applied inside it at
`artifacts/api-server/src/lib/inputAssistance/queryNormalizer.ts:565#applyAliases(romanized)`,
from the same definition the row already cited
(`artifacts/api-server/src/lib/inputAssistance/searchQueryHelpers.ts:148#export function applyAliases(q: string): string {`).
**W71's verdict is unchanged** — the pointer moved, the finding did not.

### 11.4 Headline — unchanged, and that is the honest result

> **Wall, at `7c6255de7` (worktree): 205 requirements · 199 BUILT-AND-CORRECT · 0
> BUILT-BUT-WRONG · 0 NOT-BUILT · 6 CANNOT-VERIFY → CONSTRUCTED 199 / 205 = 97.1 % ·
> CORRECT 199 / 205 = 97.1 %.** No row moved. The six `?` rows resolve to **two machine
> measurements nobody has the machine for** (W146 a database, W149 a device), **three
> judgements that need a named person** (W159, W167, W168) and **one that belongs to
> another lane's engine** (W71). None of the six is blocked on Wall code, and this pass
> establishes that by opening each rather than by asserting it.

| BUILT-AND-CORRECT | **199** |
|---|---|
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

199 + 0 + 0 + 6 = 205.

**The Wall is not at 100 % and is not deployed.** 97.1 % is the correct figure, the
remaining 2.9 % is six rows, and §3's deployment facts stand unchanged: the Wall is
flag-dark and no viewer has seen any of it. Code on a detached head in a worktree is not
merged, and merged is not deployed.

---

## §12 — The re-declaration, 2026-09-15: four commit groups opened, nineteen counted files re-read, no row moved, and one pointer that had been wrong since it was written

*Freshness lane, worktree `/home/user/wt-fr-wall`, detached at `80e06702`. Scope was one
question and nothing else: `check:census-freshness` reported this census STALE — "its
acknowledgement covers 3 named file(s), but 16 counted file(s) changed that it does NOT
name" — and there were two ways out. This section is the re-read that earns the one that
was taken.*

### 12.1 Why this is a RE-DECLARATION and not sixteen more acknowledgement paragraphs

The ledger route was available and would have been the wrong answer, so it is worth
stating what it would have required rather than only that it was declined. An
acknowledgement must argue, file by file, that a change **cannot have moved a verdict**.
Thirteen of the sixteen are this lane's own product and test files, landed by the Wall
lane on this branch, and at least one of them — the input-engine outage work at
`6decd4082` — plainly COULD have moved a verdict: it changes what
`POST /wall/session-intent` returns, adds a state to the client hook, and is the
downstream half of a finding this document records under W71. Writing "cannot have moved a
verdict" over a behaviour change is exactly the sentence the freshness checker exists to
refuse, and it would have been false here rather than merely weak.

**§9.5 of this document had already said which route was correct**, in its own words:
*"The acknowledgement ledger belongs to the integration owner and was deliberately not
edited here; re-declaring `head_commit` at the commit that lands this work is the correct
resolution, not an acknowledgement entry."* This section does that, and extends it to the
three commit groups §9.5 could not have known about because they had not happened yet.

The three files the spent acknowledgement DID name — `routes/rentABuddy.ts`,
`routes/mediaFeed.ts`, `AccountDeletionService.ts` — are other lanes' changes and its
arguments about them were good. Those arguments are not discarded: the entry has been
moved into the `retired` array of
`artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json` intact, which is
what that array is for. It had to be moved rather than left: the checker compares an
entry's `since` against this census's CURRENT `head_commit` and reports a mismatch as a
problem of its own, so a re-declaration that left the entry in place would have traded one
red line for another.

### 12.2 One sentence in this document was FALSE, and no checker in the repository could see it

W68 and §3's fifth deployment fact both said `wall_session_intents` is **"deleted at
`:227`"** of `services/wall/WallSessionIntentService.ts`. That stopped being true at
`6decd4082`, which inserted 90 lines of outage-probe above it. Read at `80e06702`, line 227
is:

```
      suggestions = await generateSuggestions(probeClient(sc, probe), {
```

— the parse call, not the delete. The delete is at line 365. **This is the failure mode
this corpus keeps paying for: the pointer did not land on a blank line or a brace, it
landed on REAL CODE, so `check:citation-targets` counted it as a hit and
`check:doc-citations` never saw it at all, because it was unanchored.** `4a16cfcc6`
repointed the *upsert* half of the same sentence from `:203` to `:341` and left the delete
half behind — the two numbers came from one edit and only one of them was fixed.

Both pointers are now fully qualified and **anchored**, so the next slide is machine-visible
rather than silent:
`artifacts/api-server/src/services/wall/WallSessionIntentService.ts:341#await sc.from("wall_session_intents").upsert(`
and
`artifacts/api-server/src/services/wall/WallSessionIntentService.ts:365#await sc.from("wall_session_intents").delete().eq("user_id", userId);`.
Each was repointed by reading the claim at both commits, never by offset: at `42aeac38` the
delete statement was the file's only occurrence of `.from("wall_session_intents").delete()`
and it is still its only occurrence at `80e06702`. **W68's verdict is unchanged** — a
writer that moved is still a writer. `check:doc-citations` is RESULT clean with the new
pointers and `check:citation-targets` stays at 248 / 248.

### 12.3 The four commit groups, and the rows each one's files carry

Nineteen counted files changed between `42aeac38` and `4a16cfcc6`. Every one was diffed
with `git diff -U0`, and every row citing it was opened. **No row moved.** The re-derivation,
group by group:

**Group A — `6decd4082`, the input-engine outage (6 counted files).** The one group that
could have moved something.

| id | what the change does to the line this row cites | could it move the row? |
| --- | --- | --- |
| W67 | Adds `probeClient`, a Proxy that tallies query outcomes, and `intentIsOutage`. Neither is a tokenizer, an alias table or a normalizer; parsing is still `await generateSuggestions(...)` into the shared gateway. The pin that grades this — a scan of `services/wall/**` + `routes/wall.ts` refusing `SEARCH_ALIASES` / `applyAliases` / `normalizeLocationName` — passes at this tree (9/9). | no |
| W68 | The upsert and delete statements are byte-identical at both commits; only their line numbers moved, which §12.2 repairs. A per-request intent is still parsed fresh and still never persisted. | no |
| W69 | `StructuredIntentFilter` at `lib/wallProjection.ts:401-417` is byte-identical; the diff appends `IntentResolution` at old line 611 and a `resolution` member at old line 619, both BELOW every line this census cites in that file (the highest is 511). | no |
| W70 | `DELETE /wall/session-intent` → `clearStoredIntent` is untouched; the hook's clear path gains `setResolution(null)` and still re-fetches unsteered. | no |
| W71 | Stays CANNOT-VERIFY, and §11.2 already established why in a form this change cannot touch: voice has **no producer anywhere in this repository**, so no Wall-side change moves this row in either direction. The outage work strengthens the Wall's half of the contract; it does not manufacture a speech ingress. | no |
| W110 | The `WallResponse` contract is assembled at `routes/wall.ts:983-992` and typed at `lib/wallProjection.ts:423-433`; both byte-identical. The new `intentResolution` field is on the `POST /wall/session-intent` response at line 1274, which is a different envelope and is not what W110 grades. | no |
| W152–W158 | §34 is about degradation, and degradation is unchanged: an outage still fails soft and the Wall still renders. What changed is that it no longer degrades *indistinguishably*. No §34 row asserts that the four outcomes are indistinguishable, so none is contradicted and none is closed. | no |

The whole of `routes/wall.ts`'s diff is one line replaced in place at 1274, so **not one of
this census's forty-odd `routes/wall.ts` pointers moved** — the commit says it kept the edit
line-neutral above every cited line, and that is checkable rather than taken on trust.
`wallApi.ts` appends its new declarations *below the last pre-existing export* for the same
reason, and `wallApi.ts:360#export async function revalidateCachedObjects(` still reads `export async function revalidateCachedObjects(`
at both commits. Evidence run at this tree:
`artifacts/api-server/src/test/wallIntentResolutionTruthfulness.test.ts` 8/8,
`wallSessionIntent` 9/9, `wallRouteDegradation` 6/6, and the client
`useWallSessionIntent.outage.component.test.tsx` 8 of the 20 client assertions in its pair.

**Group B — `8a76036c7`, the certification packet (4 counted files).** Four ADDED files
under `features/wall/certification/`: `wallCertFixtures.ts`, `wallFrameCaptureFixture.ts`
and their two suites. Zero deletions, so no existing pointer can have moved, and this
census cites none of them. They carry W149, W159, W167 and W168 — and the packet's own
first table says **"STILL `X` (CANNOT-VERIFY). Nothing in this document closes any of
them."** That is not a claim taken on the commit's word: W149 needs a frame capture on a
device, and the packet records that `/dev/kvm` is absent and no `vmx`/`svm` flag is exposed
to this container, so an emulated Android would measure QEMU rather than the phone; W159
and W167 need a named designer's signature on the render set, which exists and is unsigned;
W168 needs recruited participants. All four blockers are the ones §11.2 already named, and
all four rows stay CANNOT-VERIFY. The suites pass here (4/4 web-render, 1 fixture suite).

**Group C — `8ba5e8515`, the §9 pass (5 counted files).** `wallPerformance.test.ts` and
`WallFeed.renderCost.component.test.tsx` modified, three component suites added. **This
group was graded by this document in the same commit that made it** — §9 is that commit's
census half, W170 and W173 moved ?→C on exactly these files, and §11.1 re-executed the pins
they left. Nothing to re-derive; the census already did it. One correction to §9.5, which
listed the freshness damage as two files: it named the two MODIFIED files and omitted the
three ADDED ones, and `git diff --name-only` reports an addition. The list was short by
three; the argument was not wrong.

**Group D — `aadad2799`, Media §10 on `routes/posts.ts` (1 counted file).** The only change
is inside `POST /posts/:postId/hide`, routed through a shared `lib/postHide` writer, plus
one import at the top. This census grades that file for one thing — the `captured_at`
writer behind W66 and §16's two clocks — and those pointers were **re-read AFTER this
change**, by §9, which is why they resolve today and do not resolve at `42aeac38`:
`artifacts/api-server/src/routes/posts.ts:163#capturedAtFromImageBytes(rawBody)` (line 145 when this was written) is `sniffed.kind === "image" ? capturedAtFromImageBytes(rawBody) : null;`
at `80e06702` and a blank line at `42aeac38`. Group D is the one group where an
acknowledgement would have been the honest instrument, and it is moot: the re-read that an
acknowledgement would have argued for had already happened.

### 12.4 What this re-declaration does NOT certify

- **It is not a re-measurement.** 199 rows are `C` and this pass re-opened seven of them
  (W66, W67, W68, W69, W70, W110, W151) plus the six `X` rows. The other 192 rest where
  they rested: on §6, §7, §9, §10 and §11, and on `check:doc-citations`, which proves a
  cited line exists and never that the sentence about it is still true. §12.2 is this
  section's own demonstration that the two are different things.
- **It says nothing about deployment.** §3's six facts are unchanged. The Wall is
  flag-dark, migration 2270 seeds all five flags OFF with a postcondition that fails the
  migration if any is ON, the Live strip's `place_state` kind reads a deliberately-empty
  allowlist, `experienceAt`'s writer sits behind `media_canonical_enabled`, and the §32
  telemetry sink is not deployed. **Built on a branch is not merged; merged is not
  deployed.** No viewer has seen any of this.
- **It is PRE-SQUASH and will expire on merge.** `4a16cfcc6` is on
  `claude/sweet-fermat-fmx7up` and is pushed, so it is not the orphan `9f8122ff` was — but
  this repository squash-merges, and on the day this branch lands the commit stops being an
  ancestor of `main`. `check:census-freshness` will then report it as *"exists in THIS clone
  but is not an ancestor of HEAD"*. **The squasher must re-declare this row at the squash
  commit.** The alternative was worse, not safer: the newest squash reachable from here is
  `014a25d56` (#481), which pre-dates Groups A, B and C.
- **It does not grade `wall-certification.md` or the certification packet.** Those are
  separate documents with their own claims.

### 12.5 A scope gap this pass found and did not close

`artifacts/api-server/src/test/wallIntentResolutionTruthfulness.test.ts` is the test that
pins Group A's whole argument — eight assertions, five server-side mutations proven red —
and it is **not in this census's `CENSUS_SCOPE`**, because that list names Wall test files
one by one rather than scoping `src/test/`. So the file that carries the evidence for W67's
and W71's outage half can change without ageing this census by a day. It is the same shape
of hole §9.5 reported for `routes/posts.ts` and the integration owner closed.
**CROSS-LANE REQUEST to the integration owner: add
`"artifacts/api-server/src/test/wallIntentResolutionTruthfulness.test.ts"` to
`census-wall.md`'s scope list in `artifacts/api-server/src/scripts/checkCensusFreshness.ts`.**
This lane did not edit that file: three sibling freshness lanes are editing the same tree
this hour, and a scope widening is a change other censuses' numbers can feel. Left open and
named rather than closed quietly.

### 12.6 Headline — unchanged, restated from the rows because that is the only form that can be checked

> **Wall, at `4a16cfcc6`: 205 requirements · 199 BUILT-AND-CORRECT · 0 BUILT-BUT-WRONG · 0
> NOT-BUILT · 6 CANNOT-VERIFY → CONSTRUCTED 199 / 205 = 97.1 % · CORRECT 199 / 205 =
> 97.1 %.** No row moved in this pass and none should have: nineteen counted files changed,
> thirteen of them this lane's own, and every one of them was either graded by the census
> in the commit that made it or re-derived here. The one thing that DID change is a
> sentence that had been false since `6decd4082` and that nothing in the repository was
> able to see.

| BUILT-AND-CORRECT | **199** |
|---|---|
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

199 + 0 + 0 + 6 = 205.

## §13 — The six `?` rows, attempted again on 2026-09-20: none moved, and each now says exactly what would move it

**`head_commit` is NOT re-declared.** Six rows are CANNOT-VERIFY. The question asked of this pass
was whether any could be built or measured from inside the repository. The answer, row by row:

### 13.1 W146 — the real-Postgres first-page benchmark: buildable now, not built blind

§11.2's stated reason for abandoning it — *no database, no credentials, and seeding shared CI is an
infrastructure change* — has weakened since: the live tier now runs suites that create and delete
their own fixture users and rows against the sanctioned CI project
(`artifacts/api-server/src/test/wallSessionIntentLiveDb.test.ts:152#before(async () => {` … `artifacts/api-server/src/test/wallSessionIntentLiveDb.test.ts:181#after(async () => {`), and
`.github/scripts/run-live-suite.sh` scores a live suite red when it skips. A first-page benchmark
would be the same shape: the fake corpus of `artifacts/api-server/src/test/wallPerformance.test.ts:123#const POSTS = 150;` seeded
under a namespaced fixture author set, the real router over loopback with the real client
(`artifacts/api-server/src/test/wallPerformance.test.ts:321#_setTestClient(corpusClient(), true);` with the fake replaced), p50/p95 read
off the wire, everything deleted in `after`. What stops it being written in this pass is not
ownership but verification: this environment holds no live credentials, so a suite written here
would ship unexecuted against real constraints on `posts`, `profiles`, `user_follows` and
`places` — the class of file this repository names as its failure mode. **Stays `?`**, and the
owner is no longer "CI / infrastructure": it is the next lane with `SUPABASE_URL` for
`hwokxgbmezheskbzskfr` in its environment, and the plan above is what it runs.

### 13.2 W71 — voice: no producer, and none was built

Census-input-intelligence rules the voice ingress vacuously unsatisfiable: the platform has no
speech producer, so the Wall's half (`artifacts/api-server/src/test/wallIntentResolutionTruthfulness.test.ts`, now watched — 13.3) can only
prove that a resolved intent is handled truthfully. Building a speech ingress is a product
decision with a paid provider behind it; on the standing rule that a new paid service is prepared
and priced for the owner rather than purchased, none was added. **Stays `?`.**

### 13.3 W149 · W159 · W167 · W168 — a device, a designer, a designer, a study

Each needs a person or hardware the repository does not contain (§11.2 named them). Nothing in
this pass changes that. **Stay `?`.**

### 13.4 Scope, closed

§12.5's cross-lane request is honoured: `wallIntentResolutionTruthfulness.test.ts`, the
input-assistance gateway and the client mock checker are now in this census's scope
(`artifacts/api-server/src/scripts/checkCensusFreshness.ts:1550#ADDED 2026-09-20 by census-wall §13`), which takes
`check:census-scope-coverage` for this census to 80 / 80 watched.

### 13.5 Headline — unchanged, restated

> **Wall, after §13: 205 requirements · 199 BUILT-AND-CORRECT · 0 BUILT-BUT-WRONG · 0 NOT-BUILT ·
> 6 CANNOT-VERIFY → CONSTRUCTED 97.1 % · CORRECT 97.1 %.**

| BUILT-AND-CORRECT | **199** |
|---|---|
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

199 + 0 + 0 + 6 = 205.

## §14 — W146 measured against a real PostgreSQL, W71's provider-independent half built, and four rows that still need a human — 2026-09-20

**`head_commit` is NOT re-declared.** §13 said W146 was buildable but would not be written blind,
and that the other five needed a person, a device or a producer. Two of those positions changed
because the work was done; three did not, and saying so is the point of the section.

### 14.1 W146 — the row's own acceptance criteria, met

The row asks for: *"The existing harness pointed at a real Postgres: `_setTestClient` replaced by a
supabase-js client against a `supabase start` stack or the CI project, the same 150-post corpus
seeded, Wall flags on, p50/p95 of `GET /wall?mode=for_you` read off the wire."* Every clause of that
is now true, and none of it needed a Wall code change.

**The stack.** PostgreSQL 16.13 running locally, carrying the REAL production schema of the 23
tables the first page reads — extracted from the CI project's catalogue and verified not by counting
but by fingerprint: an md5 over `table.column : type : notnull : default : generated` for all **638
columns** is identical on both sides, with 99 non-constraint indexes, 23 primary keys, 9 unique and
62 check constraints. Real PostgREST 12.2.3 in front of it, the real `supabase-js` client, the real
`/wall` router over loopback. Only GoTrue is stubbed, because there is no auth server here; every
read and write is real, and the fixture insert that first proved it was rejected by a genuine
`23502` on a NOT NULL column.

**The measurement,** 20 iterations after 5 warmup, 8 runs, `artifacts/api-server/src/test/wallFirstPageLiveDb.test.ts:2#W146`:

| metric | value |
|---|---:|
| p50 (median of 8 runs) | **388 ms** |
| p95 (median of 8 runs) | **461 ms** |
| round trips per first page | **346** |

**The dataset:** 25 `auth.users`, 25 `profiles` (1 viewer + 24 authors), 30 `places`, 150 `posts`,
24 `user_follows`, 12 `feature_flags`; same shape and same seed as the in-memory benchmark, so the
numbers are comparable. Everything is deleted in teardown and the suite verifies 0 rows back.

**What this number is NOT.** It is not production. There is no network, no TLS, no pooler, no region
hop, no production data volume, no cold start, and the box was idle; six tables the page touches are
absent from the verified 23 and answer `42P01` fast. **Every bias points downward.** The one figure
that carries over is the structural one: **346 serialized round trips per page**, so whatever a
round trip costs in production, multiply. At 346, a 500 ms page needs every round trip under about
1.4 ms before any work of our own. **Production p50/p95 remains UNMEASURED,** and the benchmark
document's production table is deliberately empty.

**The row moves `?` → `C`** because its stated criteria are met as written — it offered "a
`supabase start` stack" as an acceptable target and that is what was built. The production figure is
a different question and is recorded as still open rather than folded into this verdict.

**And it found a defect nothing else could.** Every one of the ~151 `rank_events` inserts the first
page issues is REJECTED — `23514 rank_events_surface_check` on `surface='explore'`, a label
migration 2893 retired on the stated grounds that it had "no writer anywhere in the tree". It had
one: this page, on every request. It was invisible because the in-memory fake returns
`{ error: null }` unconditionally. Fixed by separating the ranking weight profile from the persisted
analytics label, with ranking provably unchanged; the full account is in census-compass §27.6.

### 14.2 W71 — the provider-independent half is built; the purchase decision is named

The row is *"voice input and typo normalization use the same global engine"*. The typo half has been
proven end to end since §11. The voice half had **no producer anywhere in the repository**, which is
why the row was unverifiable rather than merely incomplete.

That has changed. `travel-buddy-standalone/src/platform/input-assistance/voice/voiceIntake.ts:194#export function voiceIntakeRequest` turns a
transcript into **exactly the request the typed path produces**, by calling the typed path's own
normalizer and body builder rather than re-implementing either — the test asserts equality against
the typed path's own output, and a source scan pins that this directory defines no second
normalizer. A transcript that is empty, low-confidence or non-final is refused rather than forwarded
as noise. The transcription port ships with **no provider bound**, and its default reports
unavailable and never returns a fabricated transcript.

**The remaining decision, priced.** Audio capture is already possible (`expo-av` is a dependency).
Transcription is not, and there are two families:

- **Free, on-device.** A community module over the platform's own recognizers (`SFSpeechRecognizer`
  on iOS, `android.speech.SpeechRecognizer` on Android). **Cost $0**, no account, no key, no
  recurring spend. Caveats: iOS may route audio to Apple unless on-device recognition is forced and
  rate-limits per device; Android quality varies by OEM.
- **Paid cloud.** Roughly $0.003–0.024 per audio-minute depending on provider. At 1,000 dictations a
  day of five seconds each that is about $10–25 a month, plus server work to keep the key out of the
  client.

**No dependency was added and no purchase was made.** The recommendation is the free on-device route,
reaching for a paid API only if measured accuracy on launch-market accents proves the OS recognizers
inadequate. A device build also needs one missing iOS permission string
(`NSSpeechRecognitionUsageDescription`); `RECORD_AUDIO` and the microphone string already exist.

**The row moves `?` → `W`.** It is no longer unverifiable: the shared-engine property is pinned by
test. What remains is a build-and-purchase decision, which is a known actionable item rather than an
open question.

### 14.3 W149 · W159 · W167 · W168 — materials prepared, verdicts unchanged

Each still needs a person or hardware, and **an automated check is not a substitute for a human
sign-off**. What this pass could do was remove every excuse except the human one, under
`docs/wall/measurement/`:

- **W149** — a frame-time procedure an operator can follow without asking questions: build command,
  how to get a 60-item video-bearing For You feed in front of them, capture steps for both Perfetto
  and Flipper, which counter to read, how to compute the share of frames over 16.7 ms, and an EMPTY
  results table. **The repository states no Android floor** — no `minSdkVersion`, no device in
  `eas.json`, no checked-in `android/`; the census's own "e.g. a Pixel 6a" is an example, not a
  commitment. So step 0 is *name the device*, with an empty owner block.
- **W159 / W167** — a review packet naming the five real object renderers by path, the tokens each
  actually uses, and the structural limits with their enforcing tests, so the designer is asked ONLY
  the judgement question. A runnable script assembles it and says plainly in its own header that it
  **cannot produce screenshots** here. It also corrected a claim this census would otherwise have put
  in a designer's face: one of the five renderers mounts **no action row at all**, so "one action
  row" was never true of all five.
- **W168** — a comprehension protocol with recruitment criteria, the tasks, and the failure threshold
  stated as a number to be agreed BEFORE running, plus an empty sheet for 5–8 participants.

**No file contains a fabricated result.** Every results table, sign-off block and participant sheet
is empty and marked unfilled. **All four stay `?`.**

### 14.4 Row moves

| **ID** | **was** | **now** | why |
| --- | --- | --- | --- |
| W146 | ? | **C** | measured against a real PostgreSQL through the real client path; p50 388 ms, p95 461 ms, 346 round trips (14.1) |
| W71 | ? | **W** | the shared-engine property is built and pinned; no transcription provider is installed, and the decision is priced (14.2) |
| W149 | ? | **?** | needs a named device and an operator (14.3) |
| W159 | ? | **?** | needs a designer's dated verdict (14.3) |
| W167 | ? | **?** | needs a designer's dated verdict (14.3) |
| W168 | ? | **?** | needs 5–8 people who have never seen the Wall (14.3) |

### 14.5 Headline

> **Wall, after §14: 205 requirements · 200 BUILT-AND-CORRECT · 1 BUILT-BUT-WRONG · 0 NOT-BUILT ·
> 4 CANNOT-VERIFY → CONSTRUCTED 205 / 205 = 100 % · CORRECT 200 / 205 = 97.6 %.**

| BUILT-AND-CORRECT | **200** |
|---|---|
| BUILT-BUT-WRONG | **1** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **4** |

200 + 1 + 0 + 4 = 205. The four that remain are the four this repository cannot answer by itself,
and each now names the person, the device or the study that would answer it.

---

## §15 — The failure-vs-empty re-measurement, 2026-09-22: three counted files, eleven rows re-read, no verdict moved, and one forecast corrected

This census was reported STALE by `check:census-freshness` against three counted files,
all of them changed by this lane and none of them changed on `main` since the declared
`head_commit` (`git diff 1fe72289b origin/main` over all three is **empty**, so every
line below is this branch's doing and nobody else's):

| file | diff since `1fe72289b` | lines of this document that name it |
| --- | --- | --- |
| `artifacts/api-server/src/routes/wall.ts` | +134 / −39 | 67 |
| `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts` | +135 / −67 | 10 |
| `artifacts/api-server/src/lib/wallProjection.ts` | +51 / −1 | 14 |

(Counted with `git diff --numstat` and a line scan of this file, after the edits §15.2
made. The third column counts LINES that name the file — verdict rows, re-census tables
and prose — not distinct requirements.)

### 15.1 What the lane actually changed, stated so the rest can be measured against it

supabase-js **resolves** a rejected query with `{ data: null, error }` — it does not
throw. Every Wall read written `const { data } = await q` therefore discarded the error,
never entered the `catch` written to handle it, logged nothing, and yielded `[]`. On this
surface that `[]` was not merely a quiet feed: `loadCandidates` derived
`followingReachedEnd` from `rows.length < CANDIDATE_FETCH`, so a permission error, a
dropped column or an RLS change satisfied `0 < 150` and the response asserted
`caughtUp: true` — an outage wearing the "you're all caught up" badge. The lane routes
those envelopes through `routes/wall.ts:159#function rowsOrThrow(` and
`services/wall/WallCandidateLoaders.ts:164#function rowsOrThrow(`, records which lanes
failed, and reports them as an optional `lib/wallProjection.ts:722#degraded?: WallLane[];`.

### 15.2 The measurements, one per row that could have moved

Each number below was taken at this head and, where a comparison is the point, at
`origin/main` as well. None is an argument from the topic of the change.

1. **W204 — "if all intelligence services fail, a safe functional social feed remains."**
   The hazard is the exact inverse of the lane's intent: making reads throw could make a
   degrading path into a 500. **Counted: 15 `rowsOrThrow` call sites** — 5 in
   `routes/wall.ts` (lines 616, 634, 669, 682, 707), 10 in `WallCandidateLoaders.ts`
   (172, 199, 240, 397, 433, 450, 676, 710, 1295, 1313). **All 15 sit inside a `try`.**
   All 15 governing `catch` blocks were opened and read: each logs and then either
   returns a degraded value or falls through to an empty accumulator; **zero rethrow.**
   The one deliberate new throw, `routes/wall.ts:1562#throw new Error("wall/live: the strip's place source could not be read");`,
   is raised inside `buildLiveStrip`'s own `try`. **C stands, and is now true for a
   reason it previously was not: the wrapping is reachable.**
2. **W110 — the §27 response contract.** Members counted, not eyeballed: **7 required
   before, 7 required + 1 optional after.** None removed, renamed or retyped. Row
   updated with the count and with what would move it.
3. **W146 — the first-page performance row, which turns on numbers and was the row most
   likely to move.** The harness was run three times on each tree, same machine, same
   corpus. **Supabase calls: 345 at `origin/main`, 345 at this head — identical.
   Per-item slope: `limit=5 → 234`, `limit=40 → 491`, 7.3/item on BOTH.** Serialized
   round-trip depth, which is a differenced slope and therefore noisy: `origin/main`
   {89, 92, 93}, this head {91, 92, 91} — overlapping bands, no movement attributable
   to the lane, both far inside the ratchet of 110. `rowsOrThrow` adds no query and no
   `await`. **W146 stays `?` for the reason §14 gave: production p50/p95 is unmeasured.**
4. **W152 / W154 / W156 — §34 failure modes.** The behaviour each row grades is the
   RESULTING STATE after a failure, and each was re-derived: empty strip, null
   `placeRef` with the object still projecting, empty opportunity load. All three states
   are identical to the ones the swallowed errors produced. What is new is that the
   failure is logged and named. Rows updated with current anchors and with the
   measurement; **no letter moves.**
5. **W148 — "never blocks feed render."** `buildLiveStrip` now returns `{ items, failed }`.
   The ITEMS half is unchanged in both branches (empty on an OFF flag, empty on a throw),
   and the OFF flag still returns before the thunk is called, so the strip still cannot
   block or break the render.
6. **W72 — §18 Quick Media.** The route now calls `loadQuickMediaRow`;
   `loadQuickMediaItems` survives as a thin items-only wrapper. Window, cap, gates and
   the fail-soft empty row are byte-identical.
7. **W175 — every route short-circuits on `wall_enabled`.** Re-counted rather than
   trusted: **8 route registrations and 8 `wall_enabled` guards at this head, and 8 and 8
   at `origin/main`.** The row had listed seven line numbers, all stale; the eighth guard
   predates this lane.
8. **W21 — "no paid placement masquerading as live intelligence."** This row is a grep,
   and a 320-line diff is exactly what flips a grep. Re-run over `services/wall/` +
   `routes/wall.ts` for `promoted|sponsored|is_paid|boost`: **five hits at this head and
   the same five at `origin/main`.** Two are `explorationBoost` in
   `WallRankingService.ts` (a file this lane does not touch — `git diff` over it is
   empty), one is the W178 sponsored-label comment in `LiveForYouService.ts` (likewise
   untouched), and two are in `routes/wall.ts`: a comment and a log string, both about
   a *destination* boost for upcoming trips, both present verbatim on `origin/main` at
   lines 334 and 336 and merely shifted to 353 and 355 here. **The lane introduces none
   of the four words. No paid lever is added; C stands.**
9. **W26, W81, W104–W109 — pointers, not verdicts.** Eight citations into `routes/wall.ts`
   were stale, three of them badly enough that this lane's edits dropped them onto a bare
   `}`, `/**` or `]);` — the state `check:citation-targets` counts as dead. Each was
   repaired by reading the claim, and anchored.

### 15.3 What this pass did NOT do, stated rather than implied

- **It did not re-execute the other 194 `C` rows.** They rest on §6, §7, §9–§14 and on
  `check:doc-citations`, which proves a cited line exists and never that the sentence
  about it is still true.
- **It did not re-declare `head_commit`.** It cannot honestly: the commit carrying this
  work is not on `main`, and this census has twice had to move that row for exactly that
  reason (see the Headline). The three files are instead named in
  `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json` with the
  per-file argument above. **Whoever squashes this branch should re-declare the row at
  the squash commit and retire that entry**, as 2026-09-10 and 2026-09-15 did.
- **It did not repair every stale pointer in this document.** Many rows carry line
  RANGES that were already wrong at `1fe72289b` and that no checker can see. The ones
  repaired here are the ones this lane broke plus the §26 block it made unreadable.
- **It did not touch `caughtUp`'s own verdict, because §27 has only one row (W110) and
  no row grades the caught-up signal's honesty on its own.** That is a gap in the
  denominator, not a finding about the code, and it is recorded here rather than
  silently fixed by inventing a requirement.

### 15.4 Headline after §15

**Unchanged: 205 requirements · 200 BUILT-AND-CORRECT · 1 BUILT-BUT-WRONG · 0 NOT-BUILT ·
4 CANNOT-VERIFY.** 200 + 1 + 0 + 4 = 205. No letter moved in this pass; eleven rows'
evidence was rewritten against this head and every rewritten citation is anchored.

## §16 — W151 re-read and rebuilt: the Wall draws the variant its frame needs, and warms the one it draws — 2026-09-26

census-media §23.7 recorded W151 for re-reading. It found that the Wall's renderers do not read `feed_url`. W151 had been graded **C** in §2 on three claims:
- `routes/posts.ts` builds a feed-sized derivative;
- the client renders through `CachedImage` and the `expo-image` cache;
- `prefetchWallMedia` warms that cache.

This pass re-read each claim from the code, at `0f0ecde26`, the head of `claude/sensing-completion-20260925`. That head includes census-media §23.7. It then built what was missing on branch `lane-l`. The code is in `8afc2790f` and `06e364244`. After the integration owner's review (16.8) it is also in `9915558fe`, `133aaec16` and `1afa525d9`. This section is in the commits after them. No database was queried, no flag was touched, and nothing was deployed.

### 16.1 What the code said at `0f0ecde26`

The first claim holds. The upload path stores three objects per image: the original, a ≤400 px thumbnail (`artifacts/api-server/src/routes/posts.ts:267#thumbnailPath =`) and a ≤1500 px feed variant (`artifacts/api-server/src/routes/posts.ts:284#feedPath =`, migration 0208). **The Wall used none of the feed variants.** Three defects stood between the stored variant and the screen. A fourth was found on the way.

1. **The projection could not name the feed variant.**
   - `DisplayMedia` carried `url` and `thumbnailUrl` only, on the server (`lib/wallProjection.ts`) and on the client (`features/wall/types/wallProjection.ts`).
   - The Wall's own `post_media` read, in `loadPostcardCandidates`, selected `id, post_id, media_type, public_url, thumbnail_url, width, …`. It did not select `feed_url`.
   - The other image lane, `loadVideoMediaCandidates`, reads through Media v2. Its `post_media` embed (`MEDIA_PROJECTION_POST_MEDIA_COLUMNS` in `lib/media/mediaProjection.ts`) does not select `feed_url` either, and its projection has no field for one. That lane is where followed people's ordinary image posts get their media.
2. **The renderer drew the thumbnail at every size.** `WallImage` drew `media?.thumbnailUrl ?? media?.url` for every frame, so a full-width card drew the ≤400 px thumbnail whenever one was stored. On a 390 dp 3× phone that frame is 1170 px wide.
3. **The prefetch warmed a different object from the one drawn.** `imageRefsOf` warmed `m.url ?? m.thumbnailUrl` for an image, which is the original, while the renderer drew the thumbnail. For any image with a thumbnail, the warm-up fetched an object the Wall never drew.
4. **The prefetch also warmed media that no renderer draws** (found by this pass). It walked every media item of every projection, but:
   - every renderer draws `media[0]` only (`travel-buddy-standalone/src/features/wall/components/objects/SocialPostWallItem.tsx:27#const media = projection.media?.[0];`, and the same line in the Postcard, Video, Shared Moment and Discovery renderers);
   - a social update and a contextual opportunity draw no media at all, and a Buddy opportunity carries the Buddy's cover photo, which was warmed and never drawn.

**On production data the defects were masked, not absent.** census-media §23.7 read production on 2026-09-26, read-only; this lane did not re-read it. It found 6 `post_media` rows: 1 with a feed variant and 0 with a thumbnail. With no thumbnails, `thumbnailUrl ?? url` and `url ?? thumbnailUrl` both give `url`. So the renderer and the prefetch agreed on production's rows by accident of the data, and the one stored feed variant was never drawn. The code disagrees for every row that has a thumbnail, and every upload through `/media/upload` writes one.

### 16.2 What was built (as it stands after the review in 16.8)

**Server.**
- **The postcard lane.** `feed_url` is a literal in its select, `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:463#public_url, thumbnail_url, feed_url, width,`. It is mapped at `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:313#feedUrl: feedVariantOf(m),`. The mapping covers images only and trims the value. NULL, blank or absent all project `null`, which is 0208's contract: existence is reported, never inferred.
- **The media lane reads the variant through Media v2's own embed.** There is no read of its own.
  - `MEDIA_PROJECTION_POST_MEDIA_COLUMNS` selects `feed_url`: `artifacts/api-server/src/lib/media/mediaProjection.ts:47#public_url, thumbnail_url, feed_url, duration_seconds,`.
  - The projection's post_media branch carries it, for images only: `artifacts/api-server/src/lib/media/mediaProjection.ts:268#feedUrl: postMediaFeedVariant(m),`.
  - `toMediaProjection` adds the key only when a variant is stored: `artifacts/api-server/src/lib/media/mediaProjection.ts:345#...(media.feedUrl ? { feedUrl: media.feedUrl } : {}),`.
  - The Wall maps it: `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:602#feedUrl: proj.mediaType === "image" ? proj.feedUrl ?? null : null,`.
- **Where no variant exists.** The canonical `media_assets` branch and the external `media_urls` branch build their media without the field, so they carry no feed variant.
- **Both `DisplayMedia` types gain an optional field:** `artifacts/api-server/src/lib/wallProjection.ts:89#feedUrl?: string` and `travel-buddy-standalone/src/features/wall/types/wallProjection.ts:57#feedUrl?: string`. No boundary scrub had to admit it. `WallProjectionService` passes `media` through whole, and the client's cache check reads only the ids.

**Client: one pure picker, `travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts`.**
- **The rule.** It takes the narrowest stored variant whose WIDTH covers the target (`travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:102#const covering = tiers.find((t) => t.width >= target);`). If no stored variant is wide enough, it takes the widest stored one; a tie goes to the smaller variant, which gives the same pixels for fewer bytes.
- **Width when the original's `width` and `height` are known.** A variant capped at DIM on its longest edge is `w × min(1, DIM / max(w, h))` wide (`travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:77#return width * Math.min(1, cap / Math.max(width, height));`). A 9:16 original's feed variant is 844 px wide, not 1500.
- **Width when either dimension is unknown.** The cap stands in for the width, which is the old longest-edge rule unchanged (`travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:76#if (!positive(width) || !positive(height)) return cap;`):
  - thumbnail up to 400 px;
  - feed variant up to 1500 px;
  - original above that.
- **Caps.** Both caps are pinned equal to the server's (`travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:39#export const WALL_THUMBNAIL_DIM = 400;`, `travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:42#export const WALL_FEED_DIM = 1500;`, `artifacts/api-server/src/lib/mediaProcessing.ts:118#export const THUMBNAIL_DIM = 400;`, `artifacts/api-server/src/lib/mediaProcessing.ts:150#export const FEED_DIM = 1500;`) by `travel-buddy-standalone/src/features/wall/services/__tests__/wallImageVariant.test.ts:221#test('WALL_FEED_DIM equals the server FEED_DIM'` and its sibling.
- **Video.** A video yields its poster only: `travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts:90#if (media.kind === 'video') return present(media.thumbnailUrl);`.
- **Target.** The target is window width × scale, a deterministic upper bound on every Wall frame. The renderer reads it with `useWindowDimensions()` and the prefetch reads it with `Dimensions.get('window')`.
- **Drawing.** `WallImage` draws the pick: `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:355#const uri = pickWallImageRef(media, wallImageTargetPx(useWindowDimensions()));`.
- **Warming.** The prefetch warms the same pick, for the same target, of the one item the Wall draws:
  - `travel-buddy-standalone/src/features/wall/services/wallPrefetch.ts:271#const ref = pickWallImageRef(m, targetPx);`
  - `travel-buddy-standalone/src/features/wall/services/wallPrefetch.ts:268#for (const m of [drawnWallMediaOf(item)]) {`
  - `travel-buddy-standalone/src/features/wall/services/wallPrefetch.ts:346#return wallImageTargetPx(Dimensions.get('window'));`
- **Same cache entry.** Both paths sign through `hydrateMediaUrls` with no transform, which goes through `batchSignUrls`' cache (`travel-buddy-standalone/src/services/mediaUrl.ts:94#Call batchSignUrls (handles chunking ≤50 per request + LRU cache).`). So a warmed ref and a drawn ref get the same signed URL and hit the same `expo-image` entry. No test here asserts that cache behaviour; this sentence rests on reading the code.

**Line-neutral.** Every edit in a file cited outside this section extends an existing line in place, and new helpers and imports sit at the file tails. That covers the Wall files and `lib/media/mediaProjection.ts`. The only citations repointed are this section's own. No citation elsewhere in `docs/` moved.

### 16.3 The row

| ID | Was | Now | Evidence |
| --- | --- | --- | --- |
| W151 | C | W | Re-read at `0f0ecde26`; the C did not hold. The stored ≤1500 px feed variant never reached the Wall: neither of its two image lanes selected `feed_url`, and `DisplayMedia` had no field for it. `WallImage` drew `thumbnailUrl ?? url` at every frame size, so a full-width card drew the ≤400 px thumbnail whenever one was stored. The prefetch warmed `url ?? thumbnailUrl`, an object the renderer did not draw, and also warmed `media[1..]` and opportunity covers that no renderer draws. See 16.1. |
| W151 | W | C | The variant is carried on both `post_media` lanes: `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:463#public_url, thumbnail_url, feed_url, width,` and, through Media v2's embed, `artifacts/api-server/src/lib/media/mediaProjection.ts:47#public_url, thumbnail_url, feed_url, duration_seconds,`. It is drawn by the frame's pixel width, aspect-aware, at `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:355#const uri = pickWallImageRef(media, wallImageTargetPx(useWindowDimensions()));`, and the drawn object is exactly the warmed one: `travel-buddy-standalone/src/features/wall/services/wallPrefetch.ts:271#const ref = pickWallImageRef(m, targetPx);`. Proven by `artifacts/api-server/src/test/wallFeedVariant.test.ts:161#it("the postcard lane's post_media select names feed_url"`, `artifacts/api-server/src/test/wallFeedVariant.test.ts:244#it("an image whose post_media row stores a feed variant carries it; one that stores none carries null; no extra read"`, `travel-buddy-standalone/src/features/wall/components/objects/__tests__/WallImage.variant.component.test.tsx:114#it('a full-width frame on a 390 dp 3× device (1170 px) draws the feed variant'`, `travel-buddy-standalone/src/features/wall/components/objects/__tests__/WallImage.variant.component.test.tsx:124#it('a 9:16 portrait on the same 1170 px frame draws the original: its feed variant is only 844 px wide'` and `travel-buddy-standalone/src/features/wall/components/objects/__tests__/WallImage.variant.component.test.tsx:176#describe('the prefetch warms exactly what the renderer draws (§31 × §33)'`. The last covers all seven object types, plus a 9:16 portrait, at 360, 780, 1170 and 2048 px. "CDN/cache" is read as §2 read it, satisfied by the device cache; see the notes under this table. |

**What remains, and whether it keeps the row W.** The spec asks for "Responsive variants + CDN/cache" (§33). None of the following re-opens the row:
- **The canonical `media_assets` store has no feed-variant column.** An image the media lane draws from it has a thumbnail and an original. The picker still chooses the narrower one that covers the frame, which is the responsive choice among what that store keeps. This path does not serve today: `media_canonical_enabled` is FALSE in production (census-media §23.8, 2026-09-26). If that flag turns on while the store still has no feed tier, a phone frame drawing a canonical image gets the original. That case belongs to the store's design and census-media, but the Wall row should then be re-read.
- **External `posts.media_urls` images have no variants at all.** They are third-party URLs, and there is nothing stored to choose between.
- **The CDN half is not measured.** The Wall signs plain Storage object URLs and requests no transform, and this repository configures no CDN. §2 graded "CDN/cache" as satisfied by the cache half: the `expo-image` disk and memory cache, warmed by the prefetch. This pass keeps that reading and says so. If the owner rules that the spec requires a CDN, that half needs production measurement, which makes the row `?`, not W.
- **The width rule is exact for width-limited frames, not for height-limited ones.** Wall frames are landscape (`aspect.card` is 4:3 and `aspect.wide` is 16:9), and the image fills them with `cover`.
  - An image narrower in aspect than its frame fills it by width. That covers every portrait and a 3:2 photo in a 16:9 frame. For those, "width covers the frame" is exact.
  - An image wider in aspect than its frame (a 16:9 photo in a 4:3 card) fills it by HEIGHT. Its feed variant can then be drawn scaled up about 1.04×.
  - Before, a 9:16 portrait's feed variant was scaled up about 1.39×. Before the rebuild, the thumbnail was scaled up about 2.9×.
  - The remaining height-limited edge is not verdict-moving.

**On every supported device the pick is the feed variant or the original.** `travel-buddy-standalone/app.json` pins phone portrait (`orientation` is portrait and `supportsTablet` is false). At 2–3×, the certification widths of 320–430 dp give 640–1290 px. So on those devices the Wall never draws the thumbnail. It draws the feed variant where one is stored and wide enough, and the original otherwise.

### 16.4 Mutations, each seen red and then restored

All seven were re-run on the final tree, `1afa525d9`. Each was applied with `sed`, the named tests were run, the file was restored with `git checkout`, and `git diff --quiet` was confirmed clean before the next one.

| Mutation | Where | Red |
| --- | --- | --- |
| (a) the postcard lane's select drops `feed_url` | `WallCandidateLoaders.ts`, the line-454 literal | `wallFeedVariant.test.ts`: 3 of 8 red. Red cases: the select names `feed_url`; the extractor finds a resolvable `feed_url` select; the image's feed variant is carried. |
| (b) the renderer ignores `feedUrl` (`pickWallImageRef(media && { ...media, feedUrl: null }, …)`) | `wallItemShared.tsx`, line 287 | `WallImage.variant.component.test.tsx`: 11 of 36 red. Red cases: the 3× feed test, the four image types at 780 and 1170 px, and the portrait at 360 and 780 px. |
| (c) the prefetch goes back to `url ?? thumbnailUrl` | `wallPrefetch.ts`, line 257 | Same file: 14 of 36 red. Red cases: the four image types at 360, 780 and 1170 px, and the portrait at 360 and 780 px. |
| (d) the picker ignores the target and returns the smallest stored variant (`const covering = tiers[0]`) | `wallImageVariant.ts`, line 102 | `wallImageVariant.test.ts`: 12 of 27 red. `WallImage.variant.component.test.tsx`: 19 of 36 red. |
| (e) the prefetch warms every media item of every type again (`item.media ?? []`) | `wallPrefetch.ts`, line 254 | `WallImage.variant.component.test.tsx`: 28 of 36 red. Red cases: every row whose projection carries media it does not draw. |
| (f) Media v2's embed drops `feed_url` | `lib/media/mediaProjection.ts`, line 46 | `wallFeedVariant.test.ts`: 2 of 8 red. Red cases: the embed selects `feed_url`; the media lane carries the variant. |
| (g) the picker goes back to the longest-edge rule when dimensions ARE known (`cap > 0` added to the unknown-shape guard, so every variant's width is its cap) | `wallImageVariant.ts`, line 76 | `wallImageVariant.test.ts`: 4 of 27 red (the variant-width identity and three portrait cases). `WallImage.variant.component.test.tsx`: 3 of 36 red (the portrait frame test, and the portrait row at 1170 and 2048 px). |

(a) to (d) are the four the integration owner named. (d) is now phrased for the width rule, because "returns the thumbnail for a large target" is what `tiers[0]` does when a thumbnail is stored. (e) and (f) cover the parts this pass added, and (g) is the reversion the review asked for. (f) replaces the first version's mutation of the media lane's own read, which no longer exists. Every file was byte-identical afterwards.

### 16.5 Production — nothing here is deployed

- **This branch is not merged and not deployed.** No flag gates it.
- **Non-owners fetching a feed variant depends on census-media §23.7, which is also not deployed.** Before §23.7, the byte gate refused every variant to a non-owner. A refused sign is final for `CachedImage`: it renders its fallback and does not retry with `url`. **If this ships without §23.7, the one production postcard with a feed variant would regress for every non-owner, from its original to a placeholder.** The two must ship together, or §23.7 first.
- **Only a minority of production rows have a feed variant: 1 of 6** (census-media §23.7, 2026-09-26; not re-read here). The other five draw the original, exactly as before, because production holds no thumbnails. The fallback is therefore the common path, not an edge case. `backfillFeedVariants` exists but 0208 says no backfill is scheduled.
- **Both literal uses of `feed_url` assume 0208 is applied.** One is the postcard lane's select; the other is Media v2's embed. Production has 0208, since a row holds a value in the column.
  - In an environment without 0208, PostgREST rejects the whole read.
  - The postcard lane's read sits in a `try` that logs and projects postcards without media.
  - Media v2's candidate read throws `MediaCandidatesUnavailableError`. So every Media v2 surface refuses loudly, as it does for any unreadable column, instead of emptying quietly.
  - That is why `routes/posts.ts` probes the column with `feedVariantCol` instead. This pass follows the integration owner's direction to use literals.
- **Payload.** Media v2 projections served to clients gain a `feedUrl` key only for a `post_media` image that stores a variant (1 of 6 rows in production). Every other projection is byte-identical, and no extra query is issued.

### 16.6 Checks run, at `1afa525d9` plus this section

- **api-server type checks.** `pnpm -s run typecheck` is clean. `typecheck:tests` is at baseline: 863 diagnostics across 115 files.
- **api-server tests.**
  - `wallFeedVariant.test.ts`: 8/8.
  - Every `src/test/wall*.test.ts`: 442 of 444 pass. The two that fail are wallFirstPageLiveDb and wallSessionIntentLiveDb, the live-DB tests, which refuse locally with "KNOWN_PROD_PROJECT_REF is empty". Neither is in the `test` script.
  - Every `src/test/media*.test.ts`: 1214/1214, the same count as before the embed change.
  - The other suites that exercise Media v2 (age gate, gems, map evidence, feeds, privacy filter, schema-reference, silent-catch and feed-variant contract suites): 361/361.
- **Column extraction.**
  - The offline extractor reads `WallCandidateLoaders.ts` as 15 sites, 0 skipped and 0 unresolved, both at `0f0ecde26` and now. The postcard select grew from 11 to 12 columns including `feed_url`.
  - `check:schema-references`: 5572 resolvable and 170 unresolvable, both unchanged from `0f0ecde26`, and no new undeclared column.
  - `check:write-path-columns` fails locally with "KNOWN_PROD_PROJECT_REF is empty", as expected.
  - Whether it can see the embed is answered in 16.8.
- **Registration and citations.**
  - `check:test-registration` passes.
  - `check:doc-citations` is clean.
  - `check:citation-targets` is at its ceiling, 165 / 165.
  - `check:census-scope-coverage` passes for census-wall at the 95% floor. The figures are in 16.8.
  - `check:census-integrity`, `check:census-row-move-labels` and `check:citation-symbols` all pass.
- **Client.**
  - `npx tsc --noEmit -p .` is clean. `typecheck:tests` is at baseline: 173 diagnostics.
  - `wallImageVariant.test.ts`: 27/27.
  - Every Wall jest suite: 30 suites, 200/200. The web-render certification suite: 4/4.
  - `lint:imports`, `lint:bare-image`, `lint:avatar-icon-sizing`, `lint:mocks` and `lint:orphan-tests` are all clean.

### 16.7 What this pass did not do, and what it leaves for the integrator

- **It did not restate the headline.** W151 ends at **C**, which is the letter the headline already counts it under. So `check:census-integrity` still reconciles for wall. The headline's own sentences were not touched.
- **`check:census-freshness` reports census-wall STALE.** The integrator's acknowledgements must name the files this branch changes; they are listed in 16.8. This pass did not edit `CENSUS_STALENESS_ACKNOWLEDGED.json`.
- **A poster-less video frame changed what it shows.** Before, `WallImage` handed a video's `.mp4` to the image pipeline when no poster was stored. It now shows the "No preview" placeholder under the play icon. That holds only while the inline player is not mounted: before the item scrolls into view, or under reduced motion. `VideoWallItem`'s own player poster (`thumbnailUrl ?? url`) is unchanged.
- **The client's Media screens do not use the new field.** Media v2 now serves `feedUrl` where one is stored, but the Media surfaces were not changed to draw it. That is census-media's to take up if it wants.

### 16.8 The review, 2026-09-26: three changes, and the files the acknowledgements must name

The integration owner asked for three changes before merging. Each is on `lane-l`:

1. **`9915558fe`: the picker is aspect-aware** (16.2). This replaces the first version's longest-edge rule, which scaled a 9:16 portrait's 844 px feed variant up to a 1170 px frame. The longest-edge rule is kept only for media whose dimensions are unknown. New tests:
   - `travel-buddy-standalone/src/features/wall/services/__tests__/wallImageVariant.test.ts:72#test('a 9:16 portrait on a 1170 px frame draws the original: its feed variant is only 844 px wide'`
   - `travel-buddy-standalone/src/features/wall/services/__tests__/wallImageVariant.test.ts:85#test('a landscape image still draws the feed variant on a 1170 px frame'`
   - `travel-buddy-standalone/src/features/wall/services/__tests__/wallImageVariant.test.ts:101#test('unknown dimensions keep the longest-edge rule'`
   - the portrait rows of the component agreement table.

   Mutation (g) was seen red.
2. **`133aaec16`: the media lane reads the variant through Media v2's embed.** The first version's extra `post_media` read and its helper are removed; that version is in `06e364244`.
   - **What it touched.** In `lib/media/mediaProjection.ts`: lines 46, 104, 159, 265 and 340, each extended in place, plus `postMediaFeedVariant` at the tail. In `WallCandidateLoaders.ts`: line 582, and lines 560 and 569 restored to their text at `0f0ecde26`.
   - **Every reader of the embed was checked.** `MEDIA_PROJECTION_POST_MEDIA_COLUMNS` is used only by the `SELECT` at `artifacts/api-server/src/services/media/MediaProjectionService.ts:75#const SELECT =`. That `SELECT` is read in two places:
     - `loadEligibleCandidatesOrRefuse`, which feeds `buildWorldProjection`, `buildPlaceProjection`, `buildPeopleProjection`, `loadTaggedMedia`, `buildTimelineProjection`, `buildMediaMapProjection`, the experience resolver (events and trips), `loadEligibleMediaRow` (media actions and Compass media context), `searchMedia`, and the Wall's media lane;
     - `buildMyWorldProjection`'s owner read.
   - **Why the change is additive.**
     - Every path that reaches a client goes through `toMediaProjection`, which builds a whitelisted object and then `applyLocationDisclosure`, which spreads it.
     - Raw rows stay internal: ranking, entity resolution, the My World processing check, and `prepareCanonicalRows`, which blanks `post_media`.
     - The only client-visible change is the optional `feedUrl` key where a variant is stored.
     - No test asserts the full key set of a `MediaProjection`. The one exact-key cover assertion reads `toClusterCover`, which picks its fields. No snapshot test covers these projections.
     - The media tests pass 1214/1214 before and after the change.
   - **No reason was found that the embed change is unsafe**, apart from its dependency on 0208 (16.5), which production meets.
   - **Resolvability: the template-composed `SELECT` is a blind spot, and not a counted one.**
     - The offline extractor finds its table (`posts`), because `(sc as any).from("posts")` is unwrapped.
     - It cannot resolve the three substitutions, because they are imported constants.
     - The text then parses to no top-level column, and `scanFile` drops the site without adding it to the skipped list. So it is not among the 170 unresolvable sites or in any allowlist.
     - Even if it were resolvable, `parseSelectList` never audits the columns of an embedded `post_media(...)`.
     - So `check:write-path-columns` sees `post_media.feed_url` as resolvable at exactly one site, the Wall's postcard literal (`artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:463#public_url, thumbnail_url, feed_url, width,`). The Media v2 embed is unaudited, as all of its columns already were.
3. **`1afa525d9`: the three records are corrected in place.** They said "the Wall reads no viewport width":
   - `travel-buddy-standalone/src/features/wall/certification/wallCertFixtures.ts:80#MEASURED, NOT ASSUMED, about this tree: the Wall reads no viewport width (SUPERSEDED by census-wall §16`
   - `docs/architecture/wall-certification-packet.md:576#(SUPERSEDED by census-wall §16`
   - `docs/wall/measurement/W159-W167-design-review-packet.md:131#(SUPERSEDED by census-wall §16`

   Each line keeps its text, with the note appended. Their conclusion, that no layout switches on width, still holds.

**Files this branch changes, `0f0ecde26..lane-l`, for the acknowledgements.**
- **Server:**
  - `artifacts/api-server/package.json` (test registration);
  - `artifacts/api-server/src/scripts/checkCensusFreshness.ts` (census-wall's `CENSUS_SCOPE` widened; see below);
  - `artifacts/api-server/src/lib/wallProjection.ts`;
  - `artifacts/api-server/src/lib/media/mediaProjection.ts`;
  - `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts`;
  - `artifacts/api-server/src/test/wallFeedVariant.test.ts` (new).
- **Client:**
  - `travel-buddy-standalone/src/features/wall/types/wallProjection.ts`;
  - `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx`;
  - `travel-buddy-standalone/src/features/wall/services/wallPrefetch.ts`;
  - `travel-buddy-standalone/src/features/wall/services/wallImageVariant.ts` (new);
  - `travel-buddy-standalone/src/features/wall/services/__tests__/wallImageVariant.test.ts` (new);
  - `travel-buddy-standalone/src/features/wall/components/objects/__tests__/WallImage.variant.component.test.tsx` (new);
  - `travel-buddy-standalone/src/features/wall/certification/wallCertFixtures.ts`.
- **Docs:** `docs/architecture/census-wall.md` (this section), `docs/architecture/wall-certification-packet.md` and `docs/wall/measurement/W159-W167-design-review-packet.md`.

**Which acknowledgement needs which file.**
- **census-wall.** Its `CENSUS_SCOPE` counts `services/wall/`, `lib/wallProjection.ts` and all of `features/wall/`, and after the widening below it also counts `wallFeedVariant.test.ts` and `lib/media/mediaProjection.ts`. `check:census-freshness` now reports nine files its acknowledgement does not name: the seven client files above, `wallFeedVariant.test.ts` and `mediaProjection.ts`. Its acknowledgement already names `WallCandidateLoaders.ts` and `lib/wallProjection.ts`, but it argues earlier edits, not these.
- **census-media.** It counts `lib/media/`, so `mediaProjection.ts` ages it. Its acknowledgement already names that file, which is why `check:census-freshness` reports it "ACKNOWLEDGED". The argument recorded there covers earlier edits, not this one.
- **Neither.** `package.json`, `checkCensusFreshness.ts` and the docs age neither census.

**Scope coverage, and the widening it forced.** With this section's final citations, census-wall cited 91 files and watched 86. That is under its 95% floor, which the first version of this section had stayed above.
- **Widened.** As the lane rules require, the files W151 now rests on were appended to census-wall's `CENSUS_SCOPE`, with a `WIDENED 2026-09-26 by census-wall §16` comment at the end of the entry:
  - `wallFeedVariant.test.ts`, the server proof;
  - `lib/media/mediaProjection.ts`, which holds the embed constant and the mapping.
- **Result.** 88 watched of 91 cited, 97% against the 95% floor. The floor was not touched.
- **Left unwatched, because they are cited but not graded:**
  - `services/media/MediaProjectionService.ts`, cited only for the extractor's blind spot;
  - the app config;
  - `wallFailureVsEmpty.test.ts`, unwatched before this pass.

## §17 — W72's Quick Media loader read a postcard link as a post id; fixed — 2026-09-26

**Found by census-media §32.10 item 2 (lane M).** A `media_attachments` row
with `entity_type = 'postcard'` names a `passport_postcards` id, not a post
id. `routes/postcards.ts` records it with the passport postcard's own id.
Quick Media's step 4 read it as a post id, so the post lookup found nothing
and the asset was dropped. Because whichever link was read first won, an
asset that also carried a readable `post` link went missing from the row
whenever the postcard link came back first. Nothing leaked: the failure mode
was a missing file, never an extra one.

**The fix.** Line-neutral: three lines extended in place, and the resolver at
the tail.
- A `post` link maps directly, as before. A `postcard` link is collected
  (`artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1315#if (att.entity_type === "postcard") { if (att.entity_id) postcardLinks.push({ aid, postcardId: String(att.entity_id) }); }`).
- Postcard links are then resolved to the post that published them, through
  `passport_postcards.post_id`, without overriding a direct `post` link
  (`artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1320#await resolvePostcardLinksToPosts(sc, postcardLinks, postIdByAsset);`,
  `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1448#async function resolvePostcardLinksToPosts(`).
- A failed read resolves nothing, and those assets fall through to the
  `post_media` path, as before.
- The resolved post is still gated by the same post policy, so a private
  post's postcard stays hidden.

**Tests and mutations.** The cases are at
`artifacts/api-server/src/test/wallQuickMedia.test.ts:412#describe("census-wall §17 — Quick Media resolves a postcard link to the post that published it"`.
There are four:
- a postcard link read first no longer hides the asset;
- a postcard-only link resolves through `passport_postcards`;
- a private post's postcard stays hidden;
- an unresolvable postcard link publishes nothing.

| # | Mutation | Red |
| --- | --- | --- |
| Q-M1 | the old line: a postcard id read as a post id | the first two cases |
| Q-M2 | postcard links never resolved | the postcard-only case |

All 21 cases in the file pass.

**Verdict.** W72 stays **C**. The row grades the §18 surface and its
exclusions, and the defect dropped legitimate items rather than admitting
illegitimate ones. The headline is unchanged. Nothing here is deployed.

---

## §18 — 2026-09-29: Wall Moments reach the Wall, and a failed current read stops counting as "nothing changed" (TM-live lane, WALL-F13)

Testing-mode lane `lane-tm-live` (WP-11), branch cut from `main` at `978d886bf`. `head_commit` is
**NOT** re-declared. Controlled evidence only. No flag was touched, no migration was added, no
database was read.

**No row moves.** No row of this census grades the moments route or a client for it; the Wall rows
this touches (the header's Live strip, W72's Quick Media row) are unchanged in behaviour.

### 18.1 What was built

**Tester steps.** With `wall_enabled` and `wall_moments_enabled` on and live claims flowing, open the
Wall. Under the Live For You strip, **What changed nearby** lists server-built moments (busy → packed,
building, a queue appearing) at the places the strip shows; tap one to open the place.

- `GET /api/wall/moments` had no client caller. `travel-buddy-standalone/src/features/wall/services/wallMoments.ts:47#export async function fetchWallMoments(`
  names the Live For You strip's subjects (the server's own viewer-relevant, bounded live set — a
  moment can only exist where a current claim does), relevance `nearby`, and sends shown moments back
  as `seen`.
- `travel-buddy-standalone/src/features/wall/components/WallMomentsStrip.tsx:40#export function WallMomentsStrip(`, mounted under the
  Live strip in the header (`travel-buddy-standalone/src/features/wall/components/WallScreen.tsx:129#/><WallMomentsStrip liveItems=`),
  renders only moments the Attention Engine routed WALL or NOTIFY, each with its truth class and
  freshness; SILENT / IGNORE are counted ("N quieter changes not shown here").
- Every non-answer is named: a place the server refused is "couldn't be checked — not the same as
  nothing changing"; Live intelligence closed says changes can't be checked; a failed request is
  "couldn't check" with Try again; off, or no live places to ask about, renders nothing.
- **Server defect fixed.** A current snapshot read that ERRORED was reported `refusal: null,
  moments: 0` — "looked, nothing changed". It is now refused `error`
  (`artifacts/api-server/src/routes/wallMoments.ts:133#if (liveClaimReadFailed(current))`), honouring the
  failed-read mark census-discovery §94 introduced.

**Decisions.** (a) Subjects are the Live strip's, not saved places: no list endpoint for saved places
exists, and a moment needs a current live claim, which is what the strip's subjects have. (b) The
Attention Engine's placement is obeyed on the client — SILENT and IGNORE are not drawn.

### 18.2 Tests, red first, and mutations

- Server: `artifacts/api-server/src/test/tmLiveSurfaces.test.ts:111#describe("WALL-F13 GET /wall/moments`
  — red on `main` (`refusal: null`), green after; mutation M1 reddened it, restored by sha256. The
  existing moments route suite passes unchanged.
- Client: `WallMomentsStrip.component.test.tsx`, 5/5 through the real service with only `fetch`
  faked; mutations W13-1…5 reddened it, restored by sha256. The Wall's §38 accessibility scan caught
  two text colours (`faint`, `signal`) in the first draft; they are `mute` and `deep`. Wall suites:
  205/205.

### 18.3 What is left, and what needs the hosted deployment

- **Hosted:** `wall_enabled` and `wall_moments_enabled` TRUE on the testing deployment (catalogue
  target; unchanged here), the Live gate chain and the Sensing secrets so claims — and so moments —
  exist. NOTIFY is still only a routing decision: no dispatcher sends it (the route's header says so).
- Red if: a refused place is counted among the places "looked at"; a failed request renders as an
  empty strip; a SILENT moment is drawn.

- NOT-GRADED: artifacts/api-server/src/routes/wallMoments.ts — §18.1 cites the one line it fixed (a failed current read refused `error`); no Wall row grades the moments route
- NOT-GRADED: artifacts/api-server/src/test/tmLiveSurfaces.test.ts — §18.2's route suite for that fix; controlled evidence for built work, no Wall verdict rests on it

---

## §19 — 2026-10-03: the DV-83 defect classes swept through the Wall's reads, and the round-trip depth counted instead of timed (WALL lane)

Lane `claude/lane-wall-20261003`, cut from `main` at `db657b73b`. `head_commit` is **NOT** re-declared:
the commits carrying this work are not on `main`, and this census has twice had to move that row for
exactly that reason (see the Headline). The counted files this section changes are named, with this
argument, in the census-wall entry of `artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json`.
**Controlled evidence only:** every test below runs against an in-memory double. No hosted database was
read or written, no flag was touched, no migration was added, nothing was deployed.

### 19.1 The non-C rows, classified — none is code-actionable from inside the repository

| id | V | class | what would move it |
| --- | --- | --- | --- |
| W71 | ? | owner-gated | a speech producer: the voice native module is an owner decision (§14.2 priced it); the Wall's half is pinned |
| W146 | ? | awaits production | production p50/p95 of `GET /wall?mode=for_you`; the real-PostgreSQL harness half is met (§14.1) |
| W149 | ? | external | a frame capture on a named device by an operator (§14.3) |
| W159 | ? | owner-gated | a designer's dated sign-off (§14.3) |
| W167 | ? | owner-gated | the same sign-off, on "excessive" (§14.3) |
| W168 | ? | external | a comprehension study with 5–8 people (§14.3) |

**This census disagrees with itself, and this pass records it rather than resolving it.** §14.5 and
§15.4 state a headline of 200 C / 1 W / 0 N / 4 ?, because §14.4 moved W146 `?`→C and W71 `?`→W. Neither
move reached §2: both rows still read `?` there, the Headline table still reads 199 / 0 / 0 / 6, and
`check:census-integrity` counts the rows. The rows govern. This pass does not apply §14.4's moves: the
brief it ran under records W146's live p50/p95 and W71's producer as unverifiable without production
and owner action, and §15.2 itself said "W146 stays `?`". Whoever owns the census should either carry
§14.4 into §2 with its own argument, or strike §14.5 and §15.4 as superseded. Nothing below depends on
which.

### 19.2 What was swept, what was found, and what was fixed

The sweep read every Wall read path (`routes/wall.ts`, `routes/wallMoments.ts`, `routes/wallTelemetry.ts`,
`services/wall/**` outside the two files in PR #530's zone, `lib/wallMoments.ts`, `lib/wallMomentRead.ts`)
and the Wall client (`features/wall/hooks/**`, `services/wallApi.ts`, `components/**`) for the four classes
the DV-83 rounds kept finding. Each fix below has a test that was seen red on `main` and green after.

| # | class | defect | fix | test (red → green) |
| --- | --- | --- | --- | --- |
| F1 | 1,000-row cut | `loadViewerContext` read `user_follows` with no range; PostgREST's `db-max-rows` cut a 1,234-follow graph to 1,000 and `followGraphKnown` stayed true | keyset-paged on `following_id` (`artifacts/api-server/src/routes/wall.ts:263#const { data, error } = await readWholeFollowGraph(sc, viewerId);`); past 5,000 follows, or on a later-page failure, what was read is served and the graph is reported NOT known, so Following withholds `caughtUp` | `artifacts/api-server/src/test/wallFollowGraphWhole.test.ts:110#a viewer following 1,234 people gets all 1,234` and five siblings |
| F2 | partial read as complete | the Following spine read posts `.in("author_id", followed.slice(0, 500))` and derived `followingReachedEnd` from that one read: authors 501+ never reached Following, and `caughtUp` was claimed over them | the same query per ≤500-author chunk, concurrently, merged newest-first (`artifacts/api-server/src/routes/wall.ts:629#const spine = await readFollowedSpine(followed, spineChunk); const primary = spine.rows;`); the end is claimed only when no chunk came back full, the merge cut nothing, and no author past 2,000 went unread; one failed chunk fails the spine | `artifacts/api-server/src/test/wallFollowGraphWhole.test.ts:215#a post by followed author #650 reaches Following` and four siblings |
| F3 | supabase-js error discarded | `POST /wall/revalidate`'s author-status read was `const { data } = await …` inside a `try`: an unreadable `profiles` left every status absent, absence reads as `active`, and a DEACTIVATED author's object was re-admitted — on the outage the endpoint's own contract says re-admits nothing | binds `error`, and an unreadable status re-admits nothing (`artifacts/api-server/src/routes/wall.ts:1901#if (error) throw error;`) | `artifacts/api-server/src/test/wallTakedownRevalidate.test.ts:310#an unreadable author-status read re-admits nothing` |
| F4 | arbitrary cut | `loadViewerSuppressions` capped at 500 with no order, so past the cap the planner chose which hides survived — a hide made a minute ago could be the one dropped | newest first (`artifacts/api-server/src/routes/wall.ts:457#.order("served_at", { ascending: false }).limit(MAX_SUPPRESSIONS);`) | `artifacts/api-server/src/test/wallEngagementLoop.test.ts:183#past the cap, the NEWEST hides are the ones read back` |
| F5 | failed read as empty | the client rebuilt `GET /wall`'s body member by member and dropped `degraded` (§15's whole point), and never rendered the feed hook's `error`: an outage of the post spine, or a first open with no network and no saved page, rendered "Nothing here yet — when there is something to see, it will show up here" with a success tick | `degraded` kept (`travel-buddy-standalone/src/features/wall/services/wallApi.ts:99#degraded: normalizeDegraded(body.degraded),`), carried per session as `failedLanes` (header strips' lanes excluded), and the empty state is "Couldn't load the Wall — this isn't the same as nothing new" whenever the last read failed (`travel-buddy-standalone/src/features/wall/components/WallFeed.tsx:148#const couldNotLoad = error != null || failedLanes.length > 0;`) | `travel-buddy-standalone/src/features/wall/components/__tests__/WallScreen.failedRead.component.test.tsx:78#a request that FAILED, with no saved page` and five siblings; `wallApi.degradedLanes` (3); `useWallFeed.failedLanes` (3) |
| F6 | partial read as complete | a page with posts but a failed lane (postcards, media, moments, …) was presented as the whole feed | a "Some posts couldn't be loaded · Pull to refresh" notice above the posts it has (`travel-buddy-standalone/src/features/wall/components/WallFeed.tsx:138#const partialBanner =`) | `WallScreen.failedRead`: "a page that loaded but is MISSING a lane says so" |
| F7 | stale-response race | `WallMomentsStrip.run` set whichever answer finished LAST; the Live strip refreshes on its own clock, so a slow answer about places no longer shown overwrote the current one | a generation guard (`travel-buddy-standalone/src/features/wall/components/WallMomentsStrip.tsx:59#if (mine !== generation.current) return;`) | `travel-buddy-standalone/src/features/wall/components/__tests__/WallMomentsStrip.staleResponse.component.test.tsx:47#a slow answer for the PREVIOUS places` |
| F8 | stale-response race | `useWallSessionIntent.setIntent` applied every answer: "tokyo" then "bangkok" could leave a Tokyo chip over a Bangkok-steered feed; a clear could be undone by an answer in flight; the first answer to land cleared `pending` for a later request | a generation guard; `clearIntent` invalidates in-flight answers and clears `pending` | `travel-buddy-standalone/src/features/wall/hooks/__tests__/useWallSessionIntent.staleResponse.component.test.tsx:55#an OLDER answer that lands last` and two siblings |

**Line-neutral where it is cited.** Every edit to `routes/wall.ts` above its tail replaces the same
number of lines it removes; the new helpers (`readWholeFollowGraph`, `readFollowedSpine`) are appended at
the tail, the convention census-media §43 started there. No anchored citation into that file moved.

**Serialized depth is unchanged.** The spine's chunks run concurrently and the graph's pages are
sequential only past 1,000 follows; the counted first-page depth (19.3) is 91 before and after F1–F4, and
the read count is 345 before and after.

### 19.3 W146's depth guard: counted, not timed

`artifacts/api-server/src/test/wallPerformance.test.ts` read the first page's serialized round-trip depth
off the difference of two wall-clock runs with `setTimeout`-injected latency. On this shared machine that
difference wandered from 74 to 109 for an unchanged tree against a ratchet of 110 — one busy second from a
red build, and just as able to hide a regression. Every fake query is now HELD and the whole held set is
released at once — one round trip — only after the event loop has gone quiet (`setImmediate` and 0 ms
timer passes, which order after every microtask and every ≤1 ms timer the page queued). Event-loop order
does not depend on load, so the depth is an exact integer: **91**, identical in five runs including three
concurrent runs at load average ~11. The test counts the page twice and asserts the two counts agree. The
ratchet is unchanged at 110 and was not touched.

Mutation, the one the ratchet was sized against: one awaited read per feed item in `routes/wall.ts` → **111,
red**; the 375-read ratchet (365) and the 9-per-item slope ratchet (8.3) both still PASS it, so this guard is
still the only one in the file that catches it. Mutation: the fake never holds → 0 rounds, the vacuity guard
is red.

**W146 stays `?`.** Its row's text is updated to describe the counted depth; the verdict rests, as §14 and
§15 said, on production p50/p95, which nothing here measures.

### 19.4 Mutations, each applied alone, PRE sha256 recorded, restored byte-identically

| id | mutation | killed by |
| --- | --- | --- |
| M-FG-1 | the follow graph stops after its first page | `wallFollowGraphWhole` (3) |
| M-FG-2 | no bound on the graph read | "a graph LARGER than the bounded read" |
| M-FG-3 | a partial graph serves nothing (`} else {` restored) | "a LATER page that fails", "LARGER than the bounded read" |
| M-FG-4 | the keyset `gt` dropped (every page re-reads page 1) | `wallFollowGraphWhole` (3) |
| M-SP-1 | the merge cut no longer withholds the end | "two chunks that are each short" |
| M-SP-2 | authors past the bound counted as read | "larger than the spine's bound" |
| M-SP-3 | only the first chunk is read | "#650", "two chunks", "one failed chunk" |
| M-SP-4 | the merge is not sorted newest-first | "two chunks that are each short" |
| M-RV-1 | the revalidate author-status `error` ignored | "an unreadable author-status read" |
| M-RV-2 | the revalidate catch falls through | the same |
| M-SU-1 | the suppression read unordered | "past the cap, the NEWEST hides" |
| MC-1, MC-2 | `degraded` dropped / not filtered to names | `wallApi.degradedLanes` |
| MC-3 … MC-5 | `failedLanes` never set / header lanes counted / a later page replaces instead of adding | `WallScreen.failedRead`, `useWallFeed.failedLanes` |
| MC-6 … MC-10 | `error` ignored / `failedLanes` ignored / partial notice off / old empty-state copy / prop not wired | `WallScreen.failedRead` |
| MC-11, MC-12 | moments strip generation check removed / never advanced | `WallMomentsStrip.staleResponse` |
| MC-13 … MC-16 | session-intent check removed / `pending` unguarded / clear does not invalidate / clear leaves `pending` | `useWallSessionIntent.staleResponse` |
| M-DEPTH-1, -2 | (19.3) | `wallPerformance` |

31 mutations, 31 killed. MC-5 survived its first run (the test then had a later page add a lane to a
complete session, which a replace also satisfies); the test was strengthened so the first page also
misses a lane, and MC-5 was re-run and killed.

### 19.5 Found and NOT fixed here

- **`lib/wallMomentRead.ts` — per-type history starvation.** `readPreviousReadings` caps the read at
  `PREVIOUS_READINGS_PER_TYPE * claimTypes.length` rows ordered by `generated_at` across ALL claim types, so a
  frequently-versioned type can fill the whole window and leave a quieter type with no previous reading: its
  transition is then never detected and the subject reports `refusal: null` — "looked, nothing changed".
  Fixing it needs that file, which the security lane is changing for its over-broad "does not exist"
  classifier; recorded for the orchestrator rather than edited.
- **Author-status reads fail OPEN on the feed path.** The five feed loaders read absence of a profile status
  as `active` (`passesEligibility`), so a failed `profiles` batch read admits posts by deactivated and
  pending-deletion authors for that request. §2 documents this as the loaders' fail-soft default; F3 closed
  it only on `/wall/revalidate`, whose own contract is fail-closed. The sites are `loadCandidates` in
  `routes/wall.ts` and four loaders in `services/wall/WallCandidateLoaders.ts`; changing the default would
  empty a feed on a `profiles` outage, which is a §23-versus-§34 trade an owner of §23 should make.
- **Other `slice(0, 500)` follow reads.** The postcard lane (`WallCandidateLoaders.ts`, `user_id` and
  `author_id` filters) and Quick Media's follow read (`.limit(500)`, unordered) consult at most 500 followed
  people. Neither carries a completeness claim (`caughtUp` rests on the spine, which F2 fixed; an empty Quick
  Media row renders nothing), so they are recorded, not fixed.
- **`useLiveForYou`** swallows a refetch requested while one is in flight; after an `enabled`/`limit` change
  mid-flight the strip waits for the next 60 s tick. Not a stale-response race (the generation guard holds);
  not fixed.

### 19.6 Rows

**No verdict moved.** W5, W110, W158 and W179 cite code this pass changed; each was re-read:
- **W5** (strict chronological Following): order is untouched; F2 widens WHICH followed authors are read and
  narrows WHEN the end is claimed. C stands.
- **W110** (`WallResponse`): the server contract is unchanged; the client type gains the optional
  `degraded` the server already sent. C stands.
- **W158** (offline → cached feed, no fake live states): the cached-page path is unchanged; its pointers are
  repointed to the shifted cached-page branch. F5 adds that an offline first open with NO cached page now says it
  could not load. C stands.
- **W179** (takedowns reach cached projections): F3 closes a fail-open on exactly that path. C stands.
- **W146**: row text updated for 19.3; `?` stands.

Pointers repaired, verdicts untouched: `WallFeed.tsx` (W1, W149, W167's neighbours at lines 118, 426, 447),
`useWallFeed.ts` (lines 394–399, 440, 568), the `wallPerformance.test.ts` and `wallApi.ts` anchors at lines
423, 476, 774, 1152, 1305 and 1412, and the `WallFeed.tsx` windowing anchor in `wall-certification-packet.md`.

### 19.7 Headline after §19

**Unchanged: 205 requirements · 199 BUILT-AND-CORRECT · 0 BUILT-BUT-WRONG · 0 NOT-BUILT · 6 CANNOT-VERIFY**,
counted from the rows in §2. 199 + 0 + 0 + 6 = 205. (See 19.1 for the §14.5 / §15.4 figures that disagree.)

| BUILT-AND-CORRECT | **199** |
|---|---|
| BUILT-BUT-WRONG | **0** |
| NOT-BUILT | **0** |
| CANNOT-VERIFY | **6** |

This block restates the headline from the rows so that the last headline in the document is the one the
rows support; `check:census-integrity` reads the LAST such block, which until this pass was §14.5's.

- NOT-GRADED: artifacts/api-server/src/lib/wallMomentRead.ts — §19.2 swept it and §19.5 records a finding in it that the security lane's file ownership keeps this lane from fixing; no Wall row grades the previous-readings read
- NOT-GRADED: artifacts/api-server/src/lib/wallMoments.ts — §19.2 names it among the read paths swept; nothing was found or changed there and no Wall row grades moment building

## §20 — 2026-10-04 (re-census, integration): §19.1's self-disagreement settled, and ONE ROW MOVES — W71 `?` → `W`

**What this section is.** The re-census pass of the 3–4 October merged surfaces, opened on a corpus
measurement rather than a suspicion: `check:census-integrity` returns the same `C` at `f71cfb85f` as
it did at `626b46b7e`, 108 commits and seventeen pull requests earlier. PR #579 is this census's.
Scope: the rows whose SUBJECT #579 touched, every `?` row, and the disagreement §19.1 recorded and
deliberately left open. Nothing else is re-read, and a row this section does not name keeps the
verdict and the reason it had.

**`head_commit` is NOT re-declared.** 117 counted files are watched here and this pass read eleven.
This follows `census-discovery.md` §108.5's precedent in the same wave rather than the
re-declarations beside it. Documentation only: no code, no migration, no flag, no schema change, and
**no database was read or written** — every deployment fact below is quoted from the repository's own
committed capture or from a committed test file.

### 20.1 §19.1's disagreement, settled — and it settles in OPPOSITE directions for its two rows

§19.1 is the one place in this corpus where a census says plainly that it contradicts itself and
hands the choice on:

> *"§14.5 and §15.4 state a headline of 200 C / 1 W / 0 N / 4 ?, because §14.4 moved W146 `?`→C and
> W71 `?`→W. Neither move reached §2 … Whoever owns the census should either carry §14.4's moves into
> §2 with its own argument, or strike §14.5 and §15.4 as superseded. Nothing below depends on which."*

The choice was framed as one decision over two rows. **It is two decisions, and they go opposite
ways**, which is why neither §15 nor §19 could take it as a package.

**W146 — §14.4's `? → C` is REFUSED, and the refusal is quoted from the evidence §14.1 produced.**
§14.1 did exactly what the row asked: a real PostgreSQL carrying a fingerprinted production schema,
real PostgREST, the real client, p50 388 ms and p95 461 ms. That work is in the tree as
`artifacts/api-server/src/test/wallFirstPageLiveDb.test.ts`, and **the file refuses its own promotion
in its own header**: `artifacts/api-server/src/test/wallFirstPageLiveDb.test.ts:22#It is NOT the production number, and nothing here should be quoted as one:`
— then four reasons and a fifth that is decisive, that **six of the page's 23 tables are absent from
the harness**, so six of 346 reads answer `42P01` fast instead of doing real work and the figure is
*"slightly OPTIMISTIC"* by the file's own word. A row whose predicate is `< 500 ms backend` cannot
close on a number its own harness says is not the number. **`?` stands**, as §15.2 and §19.3 both
said, and §14.5 / §15.4 are **STRUCK AS SUPERSEDED** for this half.

**W71 — §14.4's `? → W` is CARRIED, and on stronger evidence than §14.4 had.** See 20.2. §14.5 /
§15.4's headline is struck for this half too, because their arithmetic bundled the refused move with
the carried one; the figure this document now states is 20.4's, which is neither theirs nor §19.7's.

### 20.2 W71 `?` → `W`: the ground the `?` rested on is FALSE at this tree

W71 is *"Voice input and typo normalization use the same global engine."* Its `?` has rested, through
§11.2, §13 and §19.1, on one claim — that the other half of the contract has no producer at all, so
no reading can decide it:

- §11.2: *"Voice input has **no producer anywhere in this repository** — nothing in
  `lib/inputAssistance/` mentions voice, speech or dictation, and no speech-to-text package is a
  dependency."*
- §13: *"the Wall cannot tell a transcript from a keystroke, so **no Wall-side change can move this
  row in either direction**."*
- §19.1, this census's newest statement, classified it *"owner-gated: a speech producer: the voice
  native module is an owner decision."*

**The first claim is false at `f71cfb85f`, and the row's own sibling census says so.** A voice
producer exists, it routes a transcript through the shared engine, and it was built in explicit
answer to this row:

- The platform recognizer seam names this census as its reason:
  `travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:14#THE RULING THIS FOLLOWS. census-wall §13.2/§14.2`.
- A transcript enters the typed path's own request builder, not a parallel one:
  `travel-buddy-standalone/src/platform/input-assistance/voice/voiceIntake.ts:383#return voiceIntakeRequest(outcome.result, opts);`.
- There is a mounted surface that produces one:
  `travel-buddy-standalone/src/platform/input-assistance/voice/VoiceDictationButton.tsx:27#export function VoiceDictationButton({`.
- `census-input-intelligence.md` grades the identical fact and grades it **`W`**, having moved G163
  `N → W` in its §34: *"Implementation of the ROUTING is complete and controlled-proven … The hosted
  testing app is iOS/Android, where no recognizer is installed, so no user can dictate there today."*

So the second claim — that no reading can decide W71 — is also false: the reading is decided, and the
answer is "built, and not live". **`?` is not available for a fact that has been measured.** The
remaining blocker is a native module the owner has not approved. With neither it nor a browser
recognizer bound, the seam answers an explicit no-provider rather than a placeholder transcript
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:70#export const NO_SPEECH_RECOGNIZER: SpeechRecognizerPort = {`),
which is an owner decision about a dependency — the same class of blocker that sits under dozens of
`W` rows across this corpus and under exactly none of its `?` rows.

**And this is the move §14.4 proposed, arrived at independently.** §14.2 reached `W` from *"no
transcription provider is installed, and the decision is priced"*. This section reaches the same
letter from a producer that now exists and a sibling census that already grades it `W`. Two censuses
putting the same fact in two different buckets is the drift this corpus exists to catch, and the
sibling owns the half in question.

### 20.3 Row moves

| id | was | now | why, read at `f71cfb85f` |
|---|---|---|---|
| W71 | ? | **W** | **An `X` that had stopped being an unknown.** 20.2 carries the citations, clause by clause: the voice producer exists, routes through the shared engine, has a mounted surface, and is graded `W` by the census that owns it. What remains is a native module awaiting an owner's approval — a `W` blocker everywhere else in this corpus. `C` is NOT claimed and would be wrong: no user on the hosted iOS/Android build can dictate today. |
| W146 | ? | **?** | **Held against §14.4's own recommendation to move it, and the refusal is cited to the evidence §14.1 built.** 20.1. The row's text already carries §19.3's counted depth of 91; nothing about the verdict changes. |

**§2's W71 and W146 cells are left verbatim**, as every superseded measurement in this file is. That
is deliberate and is the opposite of the complaint §19.1 made: §19.1's objection was that §14.4's
moves *never appeared anywhere a reader or the parser would meet them*, not that §2 was edited too
little. This table is where the current verdict lives, `check:census-integrity` takes the last
statement, and 20.4 restates the headline from it.

### 20.4 Headline, restated from the rows

**205 requirements · 199 BUILT-AND-CORRECT · 1 BUILT-BUT-WRONG · 0 NOT-BUILT · 5 CANNOT-VERIFY.**
199 + 1 + 0 + 5 = 205.

| | §19.7 | **§20** |
|---|---:|---:|
| BUILT-AND-CORRECT | 199 | **199** |
| BUILT-BUT-WRONG | 0 | **1** |
| NOT-BUILT | 0 | **0** |
| CANNOT-VERIFY | 6 | **5** |

**`C` does not move, and that is the honest shape of this move.** W71 was never counted as correct;
what changed is that it stops being counted as unanswerable. §14.5's and §15.4's 200 / 1 / 0 / 4 are
struck: they are this figure plus W146's refused promotion. This census no longer states three
headlines that disagree.

### 20.5 The four `?` rows left, and why none of them is this one

| id | V | why `?` is still the right letter |
|---|---|---|
| W146 | ? | 20.1. A wall-clock number against production, which no harness in this repository can produce and §19.3 deliberately did not approximate. |
| W149 | ? | a frame capture on a named device by an operator (§14.3). No repository reading substitutes. |
| W159, W167 | ? | *"generous"* and *"excessive"* — a named designer's dated verdict (§14.3). |
| W168 | ? | comprehension, which needs 5–8 people who have never seen the Wall (§14.3). The machinery-vocabulary scan stops the one silent regression; it cannot establish comprehension. |

Each is a fact about production, a device, a designer or a user, and none is a fact about this
repository. W71 was the only one of the six that had become the latter.

### 20.6 Reasons corrected, verdicts unmoved

| id | was | now | the correction |
|---|---|---|---|
| W25 | C | **C** | *"Following: strict reverse chronology, no relevance reordering, **only safety/visibility filters**."* The third clause was false until #579: the Following spine read posts for the first 500 followed authors only and derived `followingReachedEnd` from that one read, so authors 501+ were filtered out by an unordered slice — not a safety filter and not a visibility filter — and `caughtUp` was claimed over them. §19.2's F2 fixed it (`artifacts/api-server/src/routes/wall.ts:263#const { data, error } = await readWholeFollowGraph(sc, viewerId);`, and the chunked spine beside it). The row's own sentence is true for the first time at this tree. |
| W90, W96 | C | **C** | Re-read because §19.5's second finding looks at first like it falsifies them, and it does not. §19.5 records that *"the five feed loaders read absence of a profile status as `active` … so a failed `profiles` batch read admits posts by deactivated and pending-deletion authors for that request."* W96's claim is about the PREDICATE — that a dropped object cannot be re-admitted by the ranker — and the predicate still drops every non-`active` status it is given; W90's claim is that the gate RUNS before projection, and it does. The fail-open is in what the loaders hand the predicate, which no Wall row grades. `C` is retained on both as the historical grade; the 2026-11-05 correction below closes the old missing-status finding without claiming a new census measurement. |

**One pointer inside §19.5 is wrong and is corrected here rather than in its cell.** It says of that
fail-open: *"§2 documents this as the loaders' fail-soft default."* §2 does not. A corpus search of
this document for the phrase finds it on W72's Quick Media row (a fail-soft **empty row**) and
nowhere near author status. **2026-11-05 correction:** that fail-open is now closed by the current predicate:
`artifacts/api-server/src/services/wall/WallProjectionService.ts:218#if (status !== "active") return false;`
— missing author status now fails closed, and loaders report degraded lanes. The prior finding is historical. **A finding attributed to a
document that does not contain it is a finding nobody can check**, and this one is load-bearing: it
is the reason §19.5 gives for recording the fail-open rather than closing it.

### 20.7 What would turn this red

- An approved speech native module bootstrapped into the device build: W71's remaining blocker is
  gone, `census-input-intelligence.md` G163 has to be re-read the same day, and W71 is a `C`
  candidate on both halves for the first time.
- A production p50/p95 of `GET /wall?mode=for_you`: W146 is decidable, in either direction, and
  §19.3's depth of 91 is what the answer should be checked against.
- Any later section quoting §14.5's or §15.4's 200 / 1 / 0 / 4: they are struck here, and a census
  that states a struck headline is back where §19.1 found it.
- The feed loaders' author-status default changing: §19.5's finding closes, and W90 and W96 both have
  to be re-read, because a fail-closed default is a different trade (§23 against §34) and not simply
  a better one.

- NOT-GRADED: travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts — as above: §20.2 cites its header, which names this census as its reason, and its refusing default. The recognizer is the sibling census's to grade.
- NOT-GRADED: travel-buddy-standalone/src/platform/input-assistance/voice/VoiceDictationButton.tsx — as above: §20.2 cites it only to show the producer has a mounted surface. No Wall row grades a dictation control.

## §21 — 2026-10-05 (lane L): W71 under OD-TRUST-8 — the Wall gets a push-to-talk microphone on the shared engine; what still needs a native build is named. NO ROW MOVES

*Measured on branch `claude/mission-l-lead-residual-20261005` (cut from `13170305f`).
`head_commit` is not re-declared. Client code changes only; no flag, migration, deployment
or database was touched.*

### 21.1 What the owner decided, and what it changed about W71

§20.2 moved W71 `?` → `W` on *"a native module the owner has not approved"*. The owner has since
answered the Wall's speech question (OD-TRUST-8, `docs/ops/owner-decisions-20261004.md`): *"On-device
recognition by default. Use push-to-talk; ask separately before any audio leaves the device, and don't
retain raw audio by default."* That approves the direction and adds two requirements the tree did not
meet: PUSH-TO-TALK (the only voice control in the app is the platform `VoiceDictationButton`, which is
tap-to-toggle), and a voice control ON THE WALL at all (that button's only mount is the trip
destination editor — the Wall steer bar had none).

### 21.2 What was built

- `travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:92#export function WallPushToTalk(props: WallPushToTalkProps) {`
  — listening runs only while the control is held: press-in starts the platform recognizer, release
  aborts it and whatever was final is used (`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:119#const onPressOut = React.useCallback(() => {`).
  It names no provider and installs none; it consumes lane D's `useVoiceDictation` unchanged.
- A release that lands before the recognizer has started starts nothing
  (`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:57#export function pushToTalkPort(inner: SpeechRecognizerPort): SpeechRecognizerPort {`):
  both platform adapters attach their abort listener only when they start, so a signal that fired
  during the availability check was never seen and the recognizer would have kept listening after the
  finger lifted.
- Mounted in the Wall steer bar beside the shared input
  (`travel-buddy-standalone/src/features/wall/components/WallHeader.tsx:173#<WallPushToTalk`); the
  transcript lands in that field as if typed and is NOT submitted — the person presses search, and
  from there it is the same Global Input Intelligence path typing takes, which is W71's own sentence.
- Every state in words; a build with no recognizer shows the control struck through and says why;
  a screen-reader hint says how to use it and that recognition is on the device.

**Tests** — `WallPushToTalk.component.test.tsx`, 7 / 7, driving the real `WallHeader` →
`WallPushToTalk` → `useVoiceDictation` → `voiceIntake` path with an injected recognizer that keeps
listening until its signal aborts (`travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:112#it('is not a toggle`,
`travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:132#it('a release that lands before`).
The other Wall component suites (25 suites, 166 tests) and the standalone typecheck pass.

**Mutations, each seen red, file restored byte-identical (`cmp`):**

| mutation | result |
| --- | --- |
| hold replaced by tap-to-toggle (the platform button's behaviour) | 3 red |
| the transcript not handed to the steer field | 1 red |
| the pre-start release guard removed | 1 red |
| both `disabled` guards removed (one alone is masked by the other) | 1 red |

### 21.3 Why W71 stays `W`, exactly

OD-TRUST-8's three clauses, against this tree:

| clause | state |
| --- | --- |
| on-device by default | the native adapter asks for on-device recognition (`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:401#requiresOnDeviceRecognition: onDeviceOnly,` *(cited at line 260, on the text "requiresOnDeviceRecognition: config.requiresOnDeviceRecognition,", until #630 rewrote the adapter; repointed 2026-10-06 by reading the claim — the adapter now derives the flag from the absence of cloud consent, see §23)*), but **no speech module is a dependency of this app**, so on the hosted iOS/Android build the control answers "unavailable". Lane D's branch makes both adapters refuse rather than fall back to a server (its OD-INPUT-5 commit); not on this tree. |
| push-to-talk | built and pinned (§21.2) |
| separate ask before audio leaves; no raw audio kept | no path on the Wall can send audio off the device and nothing receives audio at all — the port returns text. If a cloud path is ever added, its separate consent belongs in front of it. |

So `C` needs: a native speech module added to the standalone build (`expo-speech-recognition` is the
module the adapter is written against), an EAS build, and a device run showing that release ends
capture at once, the OS microphone indicator clears, and recognition runs offline. **W71 stays `W`
on that, and on nothing else.**

### 21.4 Found, recorded for lane D (not this lane's file)

Both adapters in `platform/input-assistance/voice/speechRecognizer.ts` attach the abort listener after
an await (the native one awaits the permission prompt), so an already-aborted signal starts capture
anyway. The Wall closes the larger window itself (§21.2); the adapter-side fix is one check of
`signal.aborted` immediately before `start()` in each adapter.

### 21.5 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| W71 | W | **W** | §21.3. Push-to-talk and a Wall voice control are built and pinned under OD-TRUST-8; the row waits on a native speech module, an EAS build and a device run. |

## §22 — 2026-10-06 (lane L): §21's on-device claim was FALSE on the web build, found by independent verification and fixed. NO ROW MOVES

*Measured on branch `claude/mission-l-lead-residual-20261005` after merging `origin/main`
(`824633ce45`). §21's four citations above were repointed by reading each claim (the file grew).*

### 22.1 What §21 got wrong

§21.3 said *"no path on the Wall can send audio off the device"*. That was false. The control took
whatever the shared recognizer resolution returned, and on the web build — this app has one
(`react-native-web`, the `web` script, and a web block in the Expo app config) — that resolution falls back to the
browser's Web Speech API, whose recognition the browser may perform on its vendor's servers. So on web,
holding the button would have sent a person's voice off the device with no consent asked, under a hint
telling them it was recognised on the device. OD-TRUST-8 and OD-INPUT-5 both forbid exactly that. §21.3
also said lane D's on-device fix "is not on this tree" in the same table, which should have been read as
the warning it was. And the control rendered on a Wall whose flag is off (the route is reachable by
deep link).

### 22.2 What changed

- The Wall's microphone accepts only a recognizer that DECLARES on-device processing
  (`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:82#export function isOnDeviceOnly(port: SpeechRecognizerPort): port is OnDeviceSpeechRecognizerPort {`),
  and treats every other one, the web recognizer included, as unavailable whatever it says about itself
  (`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:63#isAvailable: async () => (onDevice ? inner.isAvailable() : false),`).
  **No recognizer in this tree declares it, so on every build today the Wall's microphone is
  unavailable and says that the voice is never sent online.** That is the honest state, not a defect.
- The on-device hint appears only once availability is confirmed; the control renders only when
  `wall_enabled` is on.
- Pinned by `travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:293#it('on a WEB build with the browser recognizer present, nothing is started and it says why'`
  (a browser-like scope exposing `webkitSpeechRecognition`; nothing is constructed or started) and
  `travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:367#it('with wall_enabled off (or not yet loaded) there is no microphone at all'`.
  11 / 11. Mutations: the on-device check removed → 2 red; the flag gate removed → 1 red; the hint
  shown before availability is confirmed → 1 red.

### 22.3 What W71 now needs for `C`

An on-device recognizer that can truthfully declare `onDeviceOnly`: a native speech module whose
adapter refuses rather than falling back to a server when on-device recognition is unavailable for the
language (lane D's OD-INPUT-5 work is that adapter behaviour), an EAS build, and a device run. Until
then the Wall has no working microphone anywhere, which is the outcome OD-TRUST-8 requires over a
working one that might leave the device.

### 22.4 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| W71 | W | **W** | §22. The on-device half of §21 was false on web and is now enforced by the control itself; the row waits on a native on-device recognizer, an EAS build and a device run. |


## §23 — 2026-10-06 (lane L, wave 5): W71 re-read after #630 — the Wall uses the shared on-device-only resolver, and its own check IS the resolver's. NO ROW MOVES

*Measured on branch `claude/mission-l-lead-residual-20261005` after merging `origin/main`
(`ca49bbd286`, which carries #630). `head_commit` is not re-declared.*

### 23.1 What #630 changed under the Wall

#630 made the shared resolver return only an INSTALLED recognizer that declares on-device processing,
and otherwise the honest none — never the browser's Web Speech API
(`travel-buddy-standalone/src/platform/input-assistance/voice/speechRecognizer.ts:109#return installed && declaresOnDeviceOnly(installed) ? installed : NO_SPEECH_RECOGNIZER;`).
§22's premise ("the shared resolver falls back to Web Speech on the web build") is no longer true; the
Wall's header said it was and now does not. The Wall still takes its recognizer from that resolver
(`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:101#const port = React.useMemo(() => pushToTalkPort(recognizer ?? resolveSpeechRecognizer()), [recognizer]);`),
and its own on-device check now IS the resolver's
(`travel-buddy-standalone/src/features/wall/components/WallPushToTalk.tsx:83#return declaresOnDeviceOnly(port);`),
so the two cannot drift. Verifier finding 1's three conditions hold on the merged tree: no web-speech
fallback without consent (none exists), the "recognised on this device" hint only once availability is
confirmed, and no control without `wall_enabled`.

### 23.2 Proof

Two new cases drive the DEFAULT path (nothing injected) through the shared resolver
(`travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:332#it('with nothing injected it uses the SHARED resolver: an installed recognizer that does not declare on-device processing never starts'`,
`travel-buddy-standalone/src/features/wall/components/__tests__/WallPushToTalk.component.test.tsx:350#it('with nothing injected it uses the SHARED resolver: an installed on-device recognizer is the one that listens'`).
13 / 13. Mutations, each red then restored: the check forced true (1 red); the resolver replaced by a
none-port (1 red).

### 23.3 Still open, recorded

- §21.4's adapter window (the native adapter awaits the permission prompt before it attaches its abort
  listener, so an already-aborted signal can start capture) is unchanged by #630; it is in the shared
  speech module, now the lead's file. The Wall closes the larger window itself.
- `wall_telemetry_events` (2308) defaults to `expires_at` 90 days and no sweep deletes it — the owner's
  Q11(a) ruling is 30 days for raw behavioural rows (census-map §51.2 records the Map half, fixed by
  3701). Wall telemetry needs the same default change plus a sweep; not built here.

### 23.4 Row moves

| id | was | now | why |
| --- | --- | --- | --- |
| W71 | W | **W** | §23. Unchanged: the row waits on a native on-device recognizer, an EAS build and a device run. |

## §24 — 2026-10-06 (lane L, wave 6): Wall telemetry is kept 30 days, and something deletes it. NO ROW MOVES

*Measured on branch `claude/mission-l-wave6-20261006`. `head_commit` is not re-declared. 3702 is applied
nowhere; nothing was flipped or deployed.*

§23.3 recorded that `wall_telemetry_events` (2308: per viewer, FK `auth.users`) was stamped to expire at
90 days and that nothing ever deleted a row. Migration 3702 sets the default to 30 days and shortens
rows stamped later
(`artifacts/api-server/src/migrations/3702_wall_telemetry_retention_30_days.sql:61#ALTER TABLE public.wall_telemetry_events ALTER COLUMN expires_at SET DEFAULT (now() + interval '30 days');`).
The delete is code: a flagless pass on the intel retention scheduler's timer
(`artifacts/api-server/src/lib/intelRetentionScheduler.ts:593#{ name: "wall_telemetry_retention", flag: null, run: runWallTelemetryRetentionSweep },`)
that deletes on the expiry instant
(`artifacts/api-server/src/lib/wallTelemetryRetention.ts:41#.lte("expires_at", nowIso);`).
Basis: OD-INPUT-2's 30 days for per-user behavioural data; Q11(a) agrees, as the analogue. Proof:
`intelRetentionScheduler.test.ts` (registration; the delete on `expires_at` at the instant; error, throw
and no-client told apart; three mutants killed) and the live-DB suite
`src/test/db/wallTelemetryRetention30Days.db.test.ts` (not run locally).

No Wall row grades telemetry retention, so nothing moves.

- NOT-GRADED: artifacts/api-server/src/migrations/3702_wall_telemetry_retention_30_days.sql — §24's retention change; unapplied and graded by no Wall row.
- NOT-GRADED: artifacts/api-server/src/lib/wallTelemetryRetention.ts — §24's sweep; no Wall row grades retention.
- NOT-GRADED: artifacts/api-server/src/lib/intelRetentionScheduler.ts — §24 cites only the registration line of the shared retention timer.
- NOT-GRADED: artifacts/api-server/src/test/intelRetentionScheduler.test.ts — §24's unit evidence for the wall telemetry sweep; no Wall row grades retention.
- NOT-GRADED: artifacts/api-server/src/test/db/wallTelemetryRetention30Days.db.test.ts — §24's live-DB evidence for 3702; not run locally and graded by no Wall row.

## §25 — 2026-10-15: JS capture safety only; native delivery excluded. NO ROW MOVES

Bounded integration at `5b2a20fdaaafb6805467b4284ae2ac2e63ccdf70`; W71 remains W and
`head_commit` is unchanged. The shared JavaScript adapter now rejects an already-aborted capture
and rechecks after the permission prompt, serializes captures by module through the final `end`,
cleans up subscriptions/abort listeners on failure and passes the selected language to the capability
check. Thus §23.3's adapter permission-window defect is corrected at the injected-module boundary;
it is not a newly installed recognizer or a native privacy certification. Local synthetic events
cannot prove OS behavior. The integrated shared hook now invalidates the previous session before
aborting it, accepts callbacks only from the current session and ignores callbacks after cleanup or
recognizer replacement. A normal stop still admits that session's final result. The Wall control stops
a hold on disable/background/inactive, removes its app-state listener on unmount and requires a new
hold after return/enable; it does not restart automatically. See
`docs/ops/small-area-corrections-20261015.md` for exact source/test paths and reported local results.

**Native dependency, bootstrap, plugin and vendor patch are excluded from this release.** The
unpatched module is not a safe implementation of the adapter contract: the review reported that
3.1.3 checks the default rather than selected locale on iOS, and reports on-device support on Android
API 31/32 while selecting the local recognizer only on API 33+. Passing a language argument in JS
does not repair an upstream implementation that ignores it. This pass did not independently rerun
that vendor/device review; it records the release hold. The provisional patch does not ship.

The later independent native-readiness report additionally reproduces deferred iOS startup surviving
stop/abort (including startup after `end`) and initializer failure emitting error without `end`.
Its extracted Swift/stub harness demonstrates missing native cancellation/terminal-event handling,
not physical microphone behavior. JS abort checks and a lock released on `end` cannot cure those
native tasks. Upstream lifecycle correctness must be fixed before native acceptance; device proof is
**not the only blocker**. Seven-file Swift compilation used an Expo shim, not a real bridge/link;
Android compilation lacked JDK 17/SDK 36. None of those results authorizes native delivery.

Do not follow Input Intelligence §34.5's historical direct-module bootstrap recommendation. A
reviewed privacy-safe native integration, explicit owner approval, a native build and real
locale/API-level/device proof remain prerequisites. No native imports, package/lock/plugin changes,
provider fallback, cloud consent, deployment or device success are claimed by this evidence.

## §26 — 2026-11-05: owned on-device producer and current-author projection guard

The user's completion instruction authorized an owned native speech implementation. The earlier
unpatched vendor module remains excluded; `modules/portava-on-device-speech` instead implements
selected-locale on-device recognition, bounded foreground capture, deferred-permission cancellation
and terminal cleanup. `travel-buddy-standalone/app/_layout.tsx` registers it through the existing shared speech resolver;
absent/unsupported modules remain unavailable. Wall still inserts final text for review without
submitting it. No cloud provider, model download or feature-flag activation was added.

The post-like Wall projection path now also reads current canonical account restrictions and
private-author audience as a batch before emitting metadata. This applies to normal feed reads and
cached-object revalidation. Tests cover newly private accounts, stale follow metadata, current bans,
suspensions and policy-read failure without claiming that a failed read means a healthy empty feed.

See `docs/wall/completion-work-20261105.md` for exact files and evidence: 190/190 broader API checks,
26/26 voice/mounted-Wall checks, and native validation recorded with the module. This is a local
implementation update, not a percentage re-declaration or a physical-device acceptance claim.
W71's actual device/locale/microphone evidence and W146/W149/W159/W167/W168's measurement and human
review requirements remain as specified. No production release or external transcription provider activation occurred.

### 2026-11-05 release evidence reconciliation

Whole-follow-graph reads and degradation tests, live/quick-media lifecycle guards, context/save/action completion, video presentation, feed analytics/accessibility and browser render sets strengthen the mounted Wall. The shared application bootstrap installs on-device speech. The old absent-author-status fail-open explanation was explicitly retired in favor of current fail-closed eligibility. Existing W90/W96 predicate grades remain historical; controlled rendering and local regression evidence do not claim production p95, 60-fps physical-device scrolling, user comprehension or complete accessibility acceptance.

No row, total, scope-coverage floor or citation threshold is promoted by this reconciliation. The original head_commit remains the measured baseline. Source citations were relocated using unchanged source identity or exact anchors; changed claims are explicitly qualified where reconciled. The named-file acknowledgement ledger records this bounded review. Read the linked release evidence for current implementation and its remaining boundaries.

### November 9 release evidence

Discovery and social Wall items open source media over their current surface. Quick-media and mounted Wall tests cover selected posts, playback lifetimes and user navigation. No production p95, physical scroll frame rate, or first-use comprehension result is inferred from these tests.

## §27 — 2026-10-14 (lane PRIV-FIX-3): the byline and the quick-media row draw a person's avatar only from Portava storage. NO ROW MOVES

*Branch `claude/fix-priv-avatar-mine-blocks` from origin/main `3c214ca80`. `head_commit` is not re-declared. The full
account is census-telegraph §97.*

A person could point `profiles.avatar_url` at any host, and every Wall viewer's device fetched it. That covered the
`ActorByline` on every object and the quick-media row's rings, and it told the host who looked and when. The server now
accepts only the person's own upload (PATCH /api/me/profile; migration 3942, unapplied). The Wall draws an avatar only
when it is Portava storage, and initials otherwise:
- `travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:429#avatarImageUri(actor?.avatarUrl)`;
- `travel-buddy-standalone/src/features/wall/components/QuickMediaRow.tsx:64#avatarImageUri(entry.avatarUrl)`.

Both edits are line-neutral. W31 (the creator is visually primary) and W72 (the quick-media row) are unchanged: the
byline and the ring still render first and in place, and only the source an outside host could supply is withheld.

| ID | Was | Now | Why |
|---|---|---|---|
| W31 | C | C | `ActorByline` still renders first; its avatar is Portava storage or initials. |
| W72 | C | C | The row is unchanged; a ring's avatar is Portava storage or initials. |

## Review of the changed files (2026-12-27): statements that are out of date — NO ROW MOVES

Every file this report counts and that changed since its last review was read against the rows that rest on it.
No verdict and no count changes. The earlier text stays as it was written; the sentences below replace it where they differ.
Nothing was run on a device or in production for this review.

- Line 304. The handoff gives Compass a question in words, with the public place name and city or, without a place, the person's shown name or @handle. Only the analytics record is limited to ids. It asks and asserts nothing, so W87 stays C.
- Line 305. The handoff opens the canonical Compass surface with a question in words and passes no id of the object; the object's id goes only to the analytics record. This file therefore does not show whether Compass's answers refer to canonical objects, and W88 should be read again on that point.
- Line 452. The reason line of a Context Thread is `color.mute`, and the file uses `color.faint` nowhere. Type, ground and border are as described. W165 stays C.

## Source review, 29 December 2026

The context thread and Live For You both require immediate availability to be enabled with either no end time or a future end time. Candidate selection evaluates the same rule at the ranking instant. An expired offer cannot qualify on its switch alone. See `artifacts/api-server/src/services/wall/ContextThreadService.ts:703#await whereAvailableNow`, `artifacts/api-server/src/services/wall/LiveForYouService.ts:532#await whereAvailableNow` and `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1046#if (!isAvailableNow`.

The associated test doubles accept the time condition. The upload changes recover an existing file and its dimensions. They supply no new ranking weight or factual confidence signal.

## Buddy decision review, 30 December 2026

W122 stays C. Repeating an approval cannot reopen a suspended, disabled or held page. The Wall still requires active status, checks risk holds and availability at ranking time, and applies the shared booking checks. See `artifacts/api-server/src/routes/rentABuddy.ts:10606#if (closed && !paused)`, `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1046#if (!isAvailableNow`, `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1072#await enforceBookingCreationGates` and `artifacts/api-server/src/routes/rentABuddy.ts:1782#export async function enforceBookingCreationGates`.

## Live claim review, 30 December 2026

W12, W19 and W89 retain their verdicts. The statements at lines 144, 544, 616 and 1351–1352 about an empty production allowlist are historical. Migration 2430 provided a controlled way to promote and withdraw scopes. The current production count remains unverified.

Live For You needs a released zone and claim type for a place label. An empty list produces no place claim. The strip drops expired evidence and Wall Moments distinguishes a failed read from an ordinary absence. A display read may use the cached release list for up to 30 seconds, so another process’s withdrawal need not be visible immediately. See `artifacts/api-server/src/lib/liveClaimRead.ts:412#if (!promotedScopes.has(scopeKey))`, `artifacts/api-server/src/services/wall/LiveForYouService.ts:287#if (freshness === "stale")`, `artifacts/api-server/src/routes/wallMoments.ts:133#if (liveClaimReadFailed(current))` and `artifacts/api-server/src/lib/liveClaimRead.ts:232#const PROMOTED_SCOPE_TTL_MS`.

**Post visibility review, 30 December 2026.** The two post lists now check blocks in both directions and the current status of each author. The change is confined to list reads. Capture time (W66), delayed publishing (W92) and the feed variant (W151) still use the same write paths. See `artifacts/api-server/src/routes/posts.ts:1233#readBlockExclusions(sc, user.id)` and `artifacts/api-server/src/routes/posts.ts:1433#readBlockExclusions(svc, user.id)`.

## Source review, 30 December 2026

**W12, W19 and W89.** Live For You still obtains place state from the shared claim reader. The reader now keeps promotion times and discards a late cache fill after invalidation. It checks withdrawals and expiry on the rows it has. A display read can still use a release list cached for 30 seconds, so the expiry check does not guarantee immediate withdrawal across processes. See `artifacts/api-server/src/lib/liveClaimRead.ts:242#export function isPromotedScopeActive` and `artifacts/api-server/src/lib/liveClaimRead.ts:256#PROMOTED_SCOPE_TTL_MS`.

**W122 stays C.** A Buddy administrator may have to retry a same-status note or page repair during an upgrade. That private decision path leaves the Wall’s checks for active status, a risk hold, current availability and booking eligibility intact. The loader still calls `artifacts/api-server/src/services/wall/WallCandidateLoaders.ts:1072#await enforceBookingCreationGates`. Mounting the browser host after the navigation stack changes neither feed selection nor the Wall tab’s visibility.

**W146 remains unresolved.** The first-page model now measures process CPU time in microseconds and converts it to milliseconds before adding 4 ms per serialized round. The separate elapsed p50 and p95 checks, read budgets, 110-round limit and 500 ms target still apply. The focused local run counted 98 rounds and modelled 402 ms. Production latency with a real database remains unmeasured.

## Review of the changed files (2026-12-31): TWO ROWS MOVE — W9 and W165 `C` → `W`

Twenty-eight counted files changed with the December 2026 redesign. Each was read from its last reviewed version to today and compared with the rows that rest on it.
The earlier text stays as it was written; the sentences below replace it where they differ.
Nothing was run on a device or in production for this review.

### Row moves

W165 was added by a second check on the same day.

| id | was | now | why, read on 2026-12-31 |
|---|---|---|---|
| W9 | C | **W** | The specification lists Header, Stories, Live For You, Feed Mode, Social Feed. The screen draws the header, then the feed mode switch (`travel-buddy-standalone/src/features/wall/components/WallScreen.tsx:146#<FeedModeSwitcher mode={mode}`), and after it the list, whose head holds Stories and Live For You (`travel-buddy-standalone/src/features/wall/components/WallScreen.tsx:120#<QuickMediaRow`, `travel-buddy-standalone/src/features/wall/components/WallScreen.tsx:124#<LiveForYouStrip`, `travel-buddy-standalone/src/features/wall/components/WallScreen.tsx:164#ListHeaderComponent={header}`). Line 136 said "in exactly that order", and that was never so: the switch already stood above Stories at `1fe72289b`. All five parts are built and the header is complete; only the place of the switch differs. Where it stands it stays in view while the feed scrolls, which W162 asks for. **It moves back to C** when the owner accepts this order, or when the switch is drawn below Live For You. |
| W165 | C | **W** | The specification says that Context Threads are visually quieter than the post. Lines 452 and 2612 proved it with small muted type and a hairline border, and the redesign took both away. A thread is a filled light panel now (`travel-buddy-standalone/src/features/wall/components/ContextThreadView.tsx:177#container: { marginTop: space.sm, minHeight: 56`), with its label in 16 points and weight 700 (`travel-buddy-standalone/src/features/wall/components/ContextThreadView.tsx:182#label: { fontSize: 16`). On a video post it is the loudest thing below the picture: a light panel on a card of ink (`travel-buddy-standalone/src/features/wall/components/objects/VideoWallItem.tsx:143#<ContextThreadView thread={projection.contextThread}`), while the words of the post are weight 500 on the dark ground (`travel-buddy-standalone/src/features/wall/components/objects/VideoWallItem.tsx:189#text: { fontSize: 19`). The light panel stood there before the redesign too, with small print in it. On an ordinary post the thread is smaller than the words, which are 19 points, or 28 when the post is only words (`travel-buddy-standalone/src/features/wall/components/objects/SocialPostWallItem.tsx:58#text: { fontSize: 19`, `travel-buddy-standalone/src/features/wall/components/objects/SocialPostWallItem.tsx:60#words: { fontSize: 28`), but heavier than those of 19, and it has a ground of its own where they have none. **What turns it back:** a lighter form of the thread, on a video post at least, or the owner accepts the panel as quiet enough. |

### Headline, restated from the rows

**205 requirements · 197 BUILT-AND-CORRECT · 3 BUILT-BUT-WRONG · 0 NOT-BUILT · 5 CANNOT-VERIFY.**
197 + 3 + 0 + 5 = 205. CONSTRUCTED 200 / 205 = 97.6 %. CORRECT 197 / 205 = 96.1 %.

| | §20 | **2026-12-31** |
|---|---:|---:|
| BUILT-AND-CORRECT | 199 | **197** |
| BUILT-BUT-WRONG | 1 | **3** |
| NOT-BUILT | 0 | **0** |
| CANNOT-VERIFY | 5 | **5** |

### Statements that are out of date, verdicts unmoved

- Line 143 and line 448. The cards of Live For You are larger and stand on ink: 216 wide and at least 148 high (`travel-buddy-standalone/src/features/wall/components/LiveForYouStrip.tsx:188#card: { width: 216, minHeight: 148`). There are still at most four, in one row that scrolls sideways. W11 and W161 stay C.
- Line 178. The name of the person does not come first in every item. It does in a post, a text update and a video. A discovery first says that it was found for the reader and why (`travel-buddy-standalone/src/features/wall/components/objects/DiscoveryWallItem.tsx:37#<Text style={s.reason}`), an opportunity first says what it is, a shared moment has the names of the people as its headline (`travel-buddy-standalone/src/features/wall/components/objects/SharedMomentWallItem.tsx:43#<Text style={s.headline}`), and a Postcard names its author below the place and the words (`travel-buddy-standalone/src/features/wall/components/objects/PostcardWallItem.tsx:60#<Text style={s.byline}`), because its story comes first. W31 stays C.
- Lines 200 and 450. The Postcard itself now stands straight. Only its date stamp hangs at an angle (`travel-buddy-standalone/src/features/wall/components/objects/PostcardWallItem.tsx:90#rotate: TILT_DEG`). The paper frame is there, and the place is set in the largest print of the card. W38 and W163 stay C.
- Line 422. While the first page loads, the feed shows the outline of two items and a screen reader hears "Loading the feed" (`travel-buddy-standalone/src/features/wall/components/WallFeed.tsx:191#accessibilityLabel="Loading the feed"`). W145 stays C.
- Line 451. The video stands between two rows of film holes in a card with round corners. Its frame is still the full width of the card in the wide shape (`travel-buddy-standalone/src/features/wall/components/objects/VideoWallItem.tsx:168#aspectRatio: aspect.wide`). W164 stays C.
- Line 454. Two rows wrap, not one: the action chips, and the name of a person with the Buddy tag, so that a long name keeps its line (`travel-buddy-standalone/src/features/wall/components/objects/wallItemShared.tsx:687#nameRow: { flexDirection: 'row', flexWrap: 'wrap'`). Neither is a grid. W167 stays `?`.
- Lines 453 and 734. Beside the two accents the Wall now uses the shared brand colours: light grey grounds, strong orange for one word when the feed is caught up, and a light orange ground behind the notice of an offline or incomplete feed (`travel-buddy-standalone/src/features/wall/components/WallFeed.tsx:238#backgroundColor: brand.tint`). No card of the feed has an accent or orange ground, so W166 stays C. The test named there looks for `color.signal`, `color.signalDim` and `color.deep` only; it would not notice an orange ground taken from the brand colours.
- Line 2053. The notice now reads "Couldn't load the Wall", and below it "This isn't the same as nothing new. Check your connection and try again." (`travel-buddy-standalone/src/features/wall/components/CaughtUpState.tsx:43#This isn't the same as nothing new.`).
- W159, W167 and W168 wait for a person to look at the Wall. They should look at it as it is since this redesign; the pictures of November 5 show the old one.

## Postcard upload review, 31 December 2026

The layout edit only explains postcard recovery. It leaves Wall loading, ranking, audience checks and place signals unchanged.
