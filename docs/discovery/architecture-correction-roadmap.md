# Discovery architecture correction roadmap

On December 2, the census verified **118 of 188 requirements (62.8%)**. Seventy have partial implementation or still need their specified acceptance evidence. The target of 186 verified requirements needs 68 more. The prior baseline was 117 verified, 69 partial and two awaiting commercial scope. All 28 product decisions have been recorded. Privacy or legal confirmation, release authorization and runtime evidence have their own gates. [Owner decisions](../ops/discovery-owner-decisions-20261202.md) · [Machine-readable verdicts](compliance-ledger.json)

## Current checkpoint

The December 2 staging release for commit `087a25386` returned 50 map candidates for Miami food in both the list and feed. The unavailable beta moderation directory withheld all 50. The new owner-policy migrations are local rehearsals. They require separate hosted verification.

The staging provider retrieved 49 Paris food places, 50 Miami food places and 50 Paris landmarks. The beta moderation database was offline, so zero cards were eligible for display. With a working test database, all three searches returned their places. The next live browsing check needs an available beta moderation database.

Stage 1 corrections were reproduced and tested locally. The ranking report now counts outcomes with comparable evidence in the requested window. The ecosystem report rejects malformed counts and inconsistent totals. On the local test database, the outcome report read four event rows and found zero comparable requirements out of eleven. The ecosystem report returned three measured monitors and five with insufficient samples. It proposed zero changes. Both requirements still need the live evidence specified below.

Stage 2 has started. A public food badge reported two places when its list contained three. The bulk endpoint now includes public canonical places, checks current moderation on cached candidates and omits a count when the check fails. Regression cases cover a newly withheld map alias and a moderation outage. A cold badge request previously issued seven map lookups even when the directory was offline. The endpoint now checks directory availability first and spaces cold staging map lookups across categories. Signed-in and production acceptance for the linked requirements remain open.

### December 2 evidence

An invited traveler on the local API saw one synthetic venue in the mixed feed, category list and badge count. After moderation withheld it, the feed and list omitted the venue and the badge fell from one to zero. A Miami food request returned 50 real places. Regression checks also cover a dismissed map item, a withheld map alias and a failed block lookup. The registered server Discovery suites passed all 3,059 checks after the cache and upcoming-trip corrections below.

On an isolated database copy, an invited traveler received 20 of 50 Miami places on a cold request. All 20 impression records carried the six diversity axes. The first run recorded a maximum penalty of 0.90. A repeat matched all 20 returned recommendation identifiers to 20 stored impressions and recorded a maximum of 1.05. Cold start used two supplied interests. With both features switched off on the copy, 20 of 20 impressions still matched, with neither feature recorded. DV-54 and DV-55 still require signed-in observations from the specified production release.

The November 9 production catalog verifies the previously outstanding flags for trip projections (A10 and A11), shared layover snapshots (A13), Trail health ordering (DC-05) and pending-upload cleanup (DV-77). The applied migration register also confirms the Trail suggestion schema (DC-20). Outstanding evidence includes a production projection request, agreed snapshot values across consumers, a week of Trail rotation, a bounded scheduler run, and verified Trail retention and mutation evidence. The catalog records configuration and schema. The traveler, scheduler and retention checks have their own acceptance criteria. The primary blockers also incorporate the census's later classification of signed-in traveler checks, unavailable Sensing inputs, external routing and verification, and commercial legal holds and release-specific stop-control checks. [Cross-requirement blocker review](../architecture/census-discovery.md#L17779) [Production catalog](../../artifacts/api-server/src/lib/capability/snapshots/20261109-post-4022-production-schema.json) · [Applied migrations](../../artifacts/api-server/src/lib/capability/production-applied-migrations.json) · [Per-row closure criteria](../verification/discovery-remaining-20261016.md)

City-only browsing exposed a separate cache defect. The same canonical venue measured 1.1 km on the initial search and lost its distance on subsequent pages assembled from memory, fresh database cache or stale database cache. All three paths now use the saved destination center, with explicitly supplied traveler coordinates taking precedence. On the isolated PostgreSQL copy, 37 checks also passed across protected-location filtering, Trail constraints, attachment integrity, member visibility and health snapshot provenance.

For A21, the invited-account rehearsal reproduced a visible canonical card refusing at the proposal step (HTTP 403). The save command now accepts Discovery’s displayed database identifier and looks up current visibility in both place sources. On the local API, the visible card produced a proposal (201), a confirmed save (200) and one saved row after retry. A second card was withheld between proposal and confirmation. Confirmation and retry both returned 403 and wrote zero saves. Current moderation also covers linked map identifiers. The feature-enabled command path still needs the traveler check from its target release.

For A10, Going Soon previously considered only the first 50 owned trips or accepted memberships before choosing the earliest eligible trip. Discovery now reads the full set in bounded requests. The invited-account API check found Seoul among 55 owned trips and Tokyo among 55 joined trips. After the traveler left the Tokyo trip, it selected Osaka. Across the broader local run, 650 mobile component tests and 240 PostgreSQL-backed Discovery and Trail tests passed, with zero database skips. These runs exercise local behavior.

For DC-22, a malformed pagination cursor returned an empty first page despite 25 available places in the regression fixture. The list and mixed feed now restart at offset zero for malformed or unsafe offsets. The route test covers partial numbers, negative offsets, unsafe integers, invalid encoding, and ordinary and padded valid cursors.

A fresh invited traveler then received 54 card slots across three ranked pages but only 37 different places. Impressions from page one were changing the ordering of later pages. The ranked cursor now carries the first request time, and the mobile category screen sends that cursor on each load and retry. On the same local database, the three pages returned 20, 20 and 14 different places, reaching all 54 with zero repeats. A fresh search still uses the traveler’s latest impressions.

For A05 and A18, a local invited traveler with a saved restaurant interest selected Quiet and Social in turn. Quiet ranked the synthetic library first and Social ranked the restaurant first on both the database and memory cache paths. All 16 impressions across the enabled and disabled runs matched the returned recommendation IDs. With both ranking controls disabled the restaurant stayed first.

For A11, All results previously put an event that conflicted with a trip ahead of one that fit its free time. Paging through Events could also skip a fitting event and repeat a conflicting one. All now orders its event group by trip fit, and Events ranks the same candidate pool across pages. The local API returned all 11 events in the same order with either page size. After the traveler left the trip, search withheld its windows and commitment identifiers. The production search required for acceptance remains outstanding.

For DV-74, Trail moderation previously returned an empty review history when the review table was missing. In a local database rehearsal, an administrator recorded a suppression and retried it, creating one audit row. Taking the review table offline returned HTTP 503. Restoring it returned the original review. An ordinary signed-in traveler received HTTP 403. The release criterion still requires evidence for all six administrative actions.

For city-name searches, a cached result from a different city of the same name could appear when the traveler supplied no coordinates. Discovery now resolves the city before reusing the memory or database cache. The regression checks cover fresh and stale entries, entries without stored coordinates, and an unavailable geocoder.

For A11 on mobile, the trip’s free-time card now opens event search with the selected trip. Search sends the trip ID on the first and later pages, and event cards name how each start time fits. Component tests cover switching travelers, switching trips, losing membership during pagination and ordinary search outside a trip.

The current primary gates are 25 runtime evidence checks, 23 release checks, seven implementation gaps, seven privacy or legal reviews, four observation windows, two external dependencies and two scope or pilot authorizations. Requirements can have several dependencies. [Current gate counts](compliance-ledger.json)

The local booking database has the standard 1,000-basis-point test fee. The layover compatibility suite also exercises an older schema that deliberately omits fee migrations 3601 and 3602. A refusal to post an earning on that variant is expected. Sixty local fee and ledger checks passed on the fee-enabled path. Travel Partner attribution now verifies processor capture and service completion. The Buddy commission still needs the separate capture, completion and refund timing checks in DV-61.

The December 2 local run at `fe9ca82ed` passed 3,426 server checks across 184 files and 224 PostgreSQL checks across 28 files through migration 4043, with zero skips. The Stripe sandbox's existing synthetic Buddy returned verified onboarding, charges and payouts enabled, and active transfers and card-payment capabilities through the application’s Stripe provider. Hosted invited-user Discovery, booking and webhook reconciliation remain separate acceptance steps.

The local suite through migration 4045 passed 3,426 server checks across 184 files and 229 PostgreSQL checks across 29 files, with zero skips. Eight simultaneous reports about one Trail attachment now create one moderation case. Withdrawing the source prevents new reports and repeat reports from revealing the attachment. Signed tests also verified the 90-day suggestion cutoff and the release of an audit hold before the next purge. When the retention view is missing during an upgrade, both suggestion decisions return HTTP 503 and ordinary Trail browsing continues.

Decision 5 has a local event-time rehearsal for the per-request recommendation log. With the 30-day testing policy explicitly enabled, late-arriving rows expire from the time the recommendation was served, reports hide expired records during cleanup outages, and replay cannot recreate an expired request. The rehearsal left the hosted policy untouched. New shadow comparisons retain the originating recommendation time even when their background write is delayed. Their expiry and the deadlines for raw exposure and outcome rows, outcome receipts and identifiable recommendation-graph edges still need verification. Privacy and legal approval remains open.

### Owner decisions 9–13

| Decision | Local behavior checked | Hosted acceptance |
| --- | --- | --- |
| 9. Private content in Trails | Public Trail reads, counts and attachment exclude restricted posts and events, drafts and cancelled items. Changing a post author’s account or Passport to private removes already attached posts from previews and counts. Only the owner can see their active or completed route. Direct authenticated membership reads enforce the source audience. With migration 4043, withdrawing a place also hides its canonical and linked community memberships, including older attachments. | All nine actions passed 100 signed local checks. Concurrent accept and decline produced one decision. After a post went private, reporting its previous membership returned the same 404 as an unknown item. Repeat on beta. |
| 10. Tag relationships | The recipient following the tagger qualifies for Interacted. A direct two-person conversation qualifies only after both have sent a message. Friends only requires both follows. Signed local accounts exercised each relationship setting across nine relationship cases. All 18 cases returned the expected decision. Each accepted tag was stored once, and every refusal stored zero rows. Additional checks cover system entries and withdrawn messages. | Rehearse migration 4029 on beta. |
| 11. Nobody | New tags are refused. The recipient can privately review or remove the original records. Two signed-in viewers on separate local API processes lost the stored handle, its links and the open preview in 760 ms and 1,567 ms after the recipient chose Nobody on the migration 4037 rehearsal. Fresh reads hid both occurrences and kept the neighboring permitted mention and hashtag. The recipient retained private review and removal in Tag Permissions. If the app cannot verify the preference, the setting offers a retry and withholds the affected tag. Two signed-in trip and circle chat clients also hid prior mentions after 26 ms and 1,037 ms, including reply previews. | Verify signed-in client views after switching on beta. |
| 12. Invisible | Discovery people search, the traveler finder, autocomplete and input assistance suppressed Invisible profiles under both spellings. In 22 signed finder checks, switching Invisible on removed the traveler from “People you may know” and kept an eligible neighbor. The open search screen rechecks previously served people when focus, connectivity or visibility changes and on its 20-second timer. An exact-count preference read handles capped pages and withholds results when completeness cannot be verified. A 220-result mixed search retained its order and continuation across three refreshes, with capacity for deliberate searches in each interval. | Repeat with invited accounts on beta. |
| 13. Name spelling | Forty signed-in checks cover ordinary names, all three spelling pairs in both directions, hidden exact matches, exact usernames with different display labels, mixed suggestions and city-aware pagination. Another 32 signed requests exercised distinct public display names and private labels through All, Travelers, Finder and autocomplete. Each result keeps its original display spelling. | Rehearse migrations 4028 and 4042 on beta. |

The signed Memory rehearsal reproduced an existing tag on both the participant list and the detail screen for the owner, the tagged traveler and another traveler after the tagged traveler selected Nobody. With the correction, all six reads hid the tag and kept an eligible neighboring participant. The tagged traveler could privately review and remove an individual pending tag without seeing the private Memory’s title. New Memory and trip invitations excluded the opted-out traveler, including on a retry. A signed local inbox kept its two ordinary unread notices and dropped its Memory notice immediately on withdrawal. Restoring consent left the old notice dismissed. On a database predating migration 4046, the app withheld unverifiable invitations and still allowed Memory creation and private removal. These results cover local signed clients. A push already delivered to a device has its own operating-system notification history.

A separate signed check found two existing alerts that still described withdrawn tags: comment mentions and chat mentions. After migration 4050, the recipient’s inbox, direct authenticated database reads, exact-ID lookup and unread badge all excluded both alerts. One ordinary alert stayed visible. Restoring consent did not replay either alert. The graph check also kept an independently authored link, an eligible companion chapter and a recurring place while removing the withdrawn tag from the owner’s graph. An open companion chapter lost its Memory links. The mobile tests covered the timeline, trip recap and Memory search while their screens were already open.

In simulated push delivery, new and queued alerts for Memory tags, post and comment tags, and chat mentions showed “New activity” and opened Activity Center. The server rechecked the recipient’s permission before sending. A previously delivered operating-system banner can persist on the device.

With the signed home feed already open, a traveler switched to Invisible from a second account. The next foreground check removed that profile in 20.19 seconds and retained the other traveler. The stored suggestion impressions and expiry were identical before and after both passive checks. The app also rechecks eligibility before opening or following a suggestion and before undoing a dismissal. Private tag review returned five distinct records over pages of two, two and one, refused another recipient’s removal, and returned four after the recipient removed one.

The tag refresh test used two mounted clients on separate local API processes. The rehearsal created both tags through the normal comment API. One viewer observed the change through the database fallback. A disconnected client may keep its last visible frame until the device detects the disconnection or the 20-second request timeout expires. Physical-device and hosted refresh timing still need measurement. When an older private tag has no reliable record of its original spelling, the app hides the @-mentions in that item. Email addresses and hashtags remain visible.

[Trail audience tests](../../artifacts/api-server/src/test/db/trailsMemberVisibility.db.test.ts) · [Tag consent tests](../../artifacts/api-server/src/test/db/discoveryVerifyPhase03.db.test.ts) · [People search tests](../../artifacts/api-server/src/test/db/discoverySearchCanonicalFold.db.test.ts)

## How to record a correction

For each row, keep the commit, environment, test or report, observed result and outstanding acceptance conditions together. Change the official verdict only after the linked criterion passes on its required environment. Recalculate the percentage from verified rows divided by 188. Local rehearsal, beta acceptance and production observation each answer a different question.

## 1. Make the evidence trustworthy (2 requirements)

Engineering and QA can do this on the free test database. Reproduce the error, fix it, then run the real report entry points. The final grade for both requirements depends on representative production observations.

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [DV-19](../architecture/census-discovery.md#L14715) | Ranking outcomes | Runtime | Show how many of the eleven outcomes can actually be compared for this window. For final acceptance, collect at least 1,000 exposures per arm at one serve point and run the outcome report. Record its verdict, including an unfavorable one. |
| [DV-80](../architecture/census-discovery.md#L14156) | Ecosystem health | Runtime | Reject malformed counts before calculating rates or proposing changes. Run the ecosystem report on a production window and retain each monitor’s measurement or valid empty-sample explanation. |

## 2. Restore and exercise ordinary Discovery (12 requirements)

The hosted beta moderation database is the first dependency for browsing. Engineering can rehearse each case on a disposable database now. Once beta is available, test through an invited account, including a hidden listing and a database outage. Save the response and the corresponding mobile result.

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [B04](../architecture/census-discovery.md#L13431) | Protected places | Runtime | Exercise search, suggestions and input assistance for a protected place. Verify suppression or location coarsening before cards or coordinates reach a client. |
| [A25](../architecture/census-discovery.md#L15266) | Map recommendations | Runtime | Compare an eligible map pin and a suppressed candidate with the Discovery response for the same viewer and destination. |
| [DC-22](../architecture/census-discovery.md#L14718) | Recommendation responses | Runtime | Follow a real recommendation through the next cursor. Verify stable identities, reasons and model provenance, alongside an empty last page. |
| [A03](../architecture/census-discovery.md#L15265) | Place explanations | Runtime | Inspect served cards for the five candidate fields. Trace the why-now explanation, freshness and confidence to the facts that fired. |
| [A07](../architecture/census-discovery.md#L15862) | Safety before promotion | Runtime | Test an active warning and a failed safety read. Verify that the same place cannot receive an opportunity promotion that conflicts with its safety state. |
| [A10](../architecture/census-discovery.md#L14009) | Trip projections | Runtime | Search for trip plan items and the next trip through the domain projection. Revoke access and repeat with the same viewer. |
| [A11](../architecture/census-discovery.md#L17263) | Available travel time | Runtime | Use a trip with a defined free-time window. Verify the signed-in search consumes the window supplied by Trips. |
| [A13](../architecture/census-discovery.md#L14007) | Layover snapshot | Runtime | Compare Trips, Map, Compass and Discovery for one layover session. Record the snapshot identifier, timing and eligibility on each. |
| [A14](../architecture/census-discovery.md#L14008) | Layover activities | External | Try feasible, too-long and unknown-duration activities against the same certified layover budget. Verify that only certified candidates are offered. |
| [A21](../architecture/census-discovery.md#L17756) | Save from a Discovery card | Runtime | Save through the Telegraph command from the shipped client. Check the resulting saved record and retry behavior. |
| [B03](../architecture/census-discovery.md#L17264) | Buddy discovery eligibility | External | Exercise an eligible host and hosts lacking availability, current verification or payout readiness. Verify eligibility in search with the existing sandbox launch controls. |
| [DV-77](../architecture/census-discovery.md#L14012) | Media ingest cleanup | Runtime | Rehearse an abandoned multipart upload and one still uploading. Verify the sweeper removes only expired originals and preserves active work. |

## 3. Verify ranking and its controls (22 requirements)

Start with an eligible signed-in beta viewer and an approved test cohort. Where data-use policy is outstanding, the owner decision precedes collection. Record the flag state, served response and matching evidence row. Release-specific cases also need the production evidence linked in the census.

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [A01](../architecture/census-discovery.md#L17543) | Live ranking inputs | Runtime | Compare a candidate with and without a qualifying live condition and capture the served ordering and its evidence. |
| [A05](../architecture/census-discovery.md#L14557) | Intent modes | Runtime | Serve the same destination in two supported modes on both cache paths. Confirm the selected intent reaches the ranking computation. |
| [A18](../architecture/census-discovery.md#L15444) | Explicit traveler intent | Runtime | Compare a stated current intent with a conflicting generic preference. Check the stored intent feature on the items actually served. |
| [DV-03](../architecture/census-discovery.md#L14556) | Personalized cache hits | Runtime | Compare cache hits for two viewers with different eligible preferences. Confirm the shared candidate cache still runs personalized ranking. |
| [DV-09](../architecture/census-discovery.md#L15578) | Surface-specific ranking | Runtime | Capture the objective and an actual serve for Discovery, Pulse, Trails, trip planning and Trending. |
| [DV-12](../architecture/census-discovery.md#L15445) | Manipulation resistance | Privacy review | Keep anti-abuse ranking off pending notice, terms and lawful-basis review. Rehearse temporary holds and corroboration with synthetic inputs. |
| [DV-41](../architecture/census-discovery.md#L18062) | Dwell measurement | Privacy review | Leave dwell collection off. The proposed duration bands need separate informed consent, a tested pause/clear control and approved wording before collection. |
| [DV-49](../architecture/census-discovery.md#L14419) | Graph-based retrieval | Runtime | Verify a candidate produced by the approved graph path reaches a real response and that an unsupported relationship contributes nothing. |
| [DV-51](../architecture/census-discovery.md#L18060) | Graph decay | Release | Rebuild after the supporting behavior ages out. Verify the expired relationship ceases to supply candidates and telemetry alone cannot recreate it. |
| [DV-52](../architecture/census-discovery.md#L17954) | Ranking debug records | Release | Local tests verify default-off incident sampling, named grants, a 24-hour capture limit, masked and logged reads, and the seven-day purge. Release acceptance needs an authorized incident, a real Discovery sample and confirmation that capture ended and the sample expired. |
| [DV-54](../architecture/census-discovery.md#L18133) | Ranking diversity | Runtime | Capture a signed-in serve with the six diversity dimensions and the resulting ordering. Inspect repeated recommendations as well as content variety. |
| [DV-55](../architecture/census-discovery.md#L18135) | Cold start | Runtime | Capture the signed-in path for a new account below the observation threshold, with evidence of new-creator and new-place or Trail treatment. |
| [DV-70](../architecture/census-discovery.md#L17751) | Schema drift | Release | Verify technical media fields are server-written and owners may edit caption and alt text. Compare grants and the drift report on the authorized release. |
| [DV-72](../architecture/census-discovery.md#L15704) | Rebuildable projections | Release | Rebuild the approved derived tables from source and compare their contents. Keep declined personal projections off. |
| [DV-78](../architecture/census-discovery.md#L17955) | Behavioral events | Privacy review | Validate the separate default-off, intentional-open opt-in, pause, clear and 30-day expiry before any collection is approved. |
| [DC-01](../architecture/census-discovery.md#L15861) | Discovery output kinds | Runtime | Request the ten specified kinds through their normal clients. Match returned items to the impression and per-request records. |
| [DC-11](../architecture/census-discovery.md#L18134) | Ranking pipeline | Privacy review | Keep engagement-data collection within approved limits. Verify the integrity stages on the release only after terms, notice and lawful basis are approved. |
| [DC-12](../architecture/census-discovery.md#L15709) | Candidate sources | Owner | Determine the approved sources and exercise each on its normal route. Verify materialized and route-read candidates carry the same eligibility and distance semantics. |
| [DC-14](../architecture/census-discovery.md#L14559) | Shadow comparison | Release | Rehearse a shadow serve. Verify the user-facing result and compare the stored alternative, overlap and utility for that same request. |
| [DC-17](../architecture/census-discovery.md#L15860) | Feature provenance | Release | Trace a served feature to its input window, feature version, model version and computation time in the originating store. |
| [DV-82](../architecture/census-discovery.md#L16255) | Rollout stop conditions | Release | Exercise each stop condition in rehearsal. Verify that every affected reader returns to its safe setting, including the cache path. |
| [DC-32](../architecture/census-discovery.md#L16256) | Threshold enforcement | Release | Test the documented thresholds on both sides of their boundaries and record exactly which serving paths halt. |

## 4. Verify Trails, trends and administration (16 requirements)

Use eligible test content and the same identifiers across the API, scheduler and mobile client. Separate independent-traveler and creator data uses require the recorded owner decisions. Collect evidence again on the authorized target release.

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [DV-21](../architecture/census-discovery.md#L14867) | Trail modules | Runtime | Open a Trail with eligible content for all five modules and compare the returned order with each module’s objective and time horizon. |
| [DV-22](../architecture/census-discovery.md#L14868) | New Trail content | Runtime | Cycle through enough requests to cover the backlog. Match reserved-slot rotation to the exposure rows for new content. |
| [DV-24](../architecture/census-discovery.md#L14871) | Trail relationships | Runtime | Create or approve the supported relationship kinds, navigate them from the client and verify access from both ends. |
| [DC-04](../architecture/census-discovery.md#L14869) | Trail lifecycle | Runtime | Exercise the allowed Trail and member transitions. Confirm the persisted state and reject an invalid transition. |
| [DC-05](../architecture/census-discovery.md#L14870) | Trail health | Observation | Verify one week of exposure rotation. Recompute all nine metrics for a controlled Trail. Verify the health snapshot affects module ordering when enabled. |
| [DC-20](../architecture/census-discovery.md#L14873) | Trail authorization | Release | Local tests cover all nine actions, concurrent decisions, duplicate reports and current-source access. Enable and observe the physical purge on the authorized release, and repeat the signed journey with a real Trail. Enforce 31-day exposures, 90-day resolved suggestions, 12-month minimal audit entries, legal holds and need-to-know access. |
| [DV-28](../architecture/census-discovery.md#L17948) | Trend lifecycle | Release | Rebuild trend cells for places Discovery actually served and observe a lifecycle transition tied to their canonical identifiers. |
| [DV-29](../architecture/census-discovery.md#L17949) | Geographic momentum | Release | Verify a stored area-momentum cell against the location and time window that produced it. |
| [DV-30](../architecture/census-discovery.md#L14146) | Exposure normalization | Release | Give two items different exposure volumes. Verify impressions affect the denominator and outcomes affect activity exactly once. |
| [DV-31](../architecture/census-discovery.md#L15577) | Rediscovery | Release | Age a trend, trigger the governed retest and verify whether it reappears in a served page. |
| [DV-33](../architecture/census-discovery.md#L17950) | Trend explanations | Release | Trace the driver in a user-visible trend explanation back to a recorded signal for that place. |
| [DV-34](../architecture/census-discovery.md#L16068) | Independent convergence | Release | Use only independently eligible post-visit signals. Test independent travelers and subsequent eligible posts against a correlated comparison group. |
| [DC-06](../architecture/census-discovery.md#L17951) | Trend baselines | Release | Rebuild a cell with eligible exposure, location and Trail peers. Verify the computed peer factor and identify unavailable creator inputs. |
| [DC-07](../architecture/census-discovery.md#L14154) | Trend storage | Release | Under the approved 30-day aggregate policy, run the scheduled rebuild and verify its durable windows, snapshots, lifecycle and explanation records. |
| [DC-21](../architecture/census-discovery.md#L17952) | Trending API | Release | Exercise the area endpoint above and below its privacy threshold. Confirm results and explanations match the stored cells. |
| [DV-74](../architecture/census-discovery.md#L15579) | Admin audit | Release | Exercise the six authorized administrative actions and reconcile each to an audit row. Verify a suppressed item disappears from serving. |

## 5. Observe the rollout before retiring the old ranking path (3 requirements)

Release owner and QA use the existing rollout runbook. Begin shadow and limited-cohort observation only for an authorized release. Keep rollback available through the specified window.

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [DC-27](../architecture/census-discovery.md#L16258) | Rollout record | Observation | Complete the existing rollout record in sequence with rehearsal, checks, shadow, cohort, observation and an explicit expansion or rollback decision. |
| [C32](../architecture/census-discovery.md#L14554) | One ranking pipeline | Observation | After the observation and rollback criteria are met, remove the remaining legacy ordering branch and test cache hits, fresh fetches and fallbacks. |
| [DC-24](../architecture/census-discovery.md#L14555) | Parallel ranking systems | Observation | After the same cutover, verify normal traffic has only one owner for ordering. Check imports, callers and served evidence for the retired path. |

## 6. Resolve creator attribution and commercial policy (16 requirements)

The owner approved zero sponsored placements and one launch revenue stream, the Buddy commission. DV-62 now meets the launch scope. DV-61 remains partial until booking and payment evidence shows the commission is earned after capture and service completion, with proportionate reversals. Creator cash shares are zero at launch. Referral and payout tests use synthetic accounts and settlement stays disabled. [Commercial decisions 14–26](../ops/discovery-owner-decisions-20261202.md#creator-earnings-and-payouts)

| Requirement | Area | Primary gate | Action and acceptance evidence |
| --- | --- | --- | --- |
| [DV-61](../architecture/census-discovery.md#L15286) | Revenue and traveler value | Code | Reconcile the 10% Buddy commission on the service subtotal after capture and completion. Test partial refunds against the original split. |
| [DV-62](../architecture/census-discovery.md#L15287) | Sponsored placements | Verified | The inventory and Discovery response regression show zero sponsored placements under the approved launch scope. |
| [DV-26](../architecture/census-discovery.md#L15278) | Trail attribution | Code | Use the most recent qualifying listing tap within seven days and exclude self-referrals. Carry the trace through capture and confirmed completion. |
| [DV-56](../architecture/census-discovery.md#L16752) | Creator value attribution | Code | Local Expert passed 50 signed checks, including two independent travelers confirming one factual contribution after verified visits. The noncash credit was issued once. The creator conversion read still needs a privacy-preserving link to that value event and release evidence. |
| [DV-57](../architecture/census-discovery.md#L16753) | Record earnings | Release | On a legally authorized ledger, demonstrate balanced double entry for a synthetic earning with settlement disabled. |
| [DV-58](../architecture/census-discovery.md#L16754) | Versioned earning rules | Code | Rehearse dated, two-person rate publication and lock the applicable version at booking. Launch shares are zero outside the Buddy commission. |
| [DV-59](../architecture/census-discovery.md#L16755) | Fraud holds | Legal review | Rehearse a hold, a refused booking and a release. Reconcile the actor, reason and timestamps on both audit events. |
| [DV-60](../architecture/census-discovery.md#L16756) | Historical recomputation | Release | Rebuild a past earning from recorded inputs under the applicable rule and compare it with both ledger entries. |
| [DV-63](../architecture/census-discovery.md#L18064) | Auditable attribution and erasure | Legal review | Confirm retention by jurisdiction and record type, then rehearse pseudonymization, held records and fiscal-year-end purge. |
| [DV-64](../architecture/census-discovery.md#L16758) | Creator share | Release | Reconcile the canonical share view in both directions to a qualifying earning on the authoritative ledger. |
| [DV-65](../architecture/census-discovery.md#L16759) | Reconstructable earnings | Legal review | After financial retention clearance, reconstruct a qualifying earning from its pseudonymous records and reconcile the original postings. |
| [DV-66](../architecture/census-discovery.md#L16760) | Immutable balances | Release | Demonstrate that permitted corrections cannot mutate an amount. Derive the balance again from ledger entries. |
| [DV-67](../architecture/census-discovery.md#L18063) | Booking attribution linkage | Code | Carry one eligible booking-link tap from the listing to the booking and attribution. Verify the seven-day window and idempotence. |
| [DV-68](../architecture/census-discovery.md#L16762) | Reversals | Code | Test several successful processor refund IDs against one booking. Each posts one proportional reversal even if its webhook is delivered repeatedly. |
| [DV-69](../architecture/census-discovery.md#L16763) | Payout provider | Pilot authorization | Keep creator settlement disabled. Stripe-hosted Connect for creators requires separate approval for a live pilot. |
| [DC-23](../architecture/census-discovery.md#L18061) | Creator API | Code | Exercise the four creator reads against the approved invite-only criteria and verify the client shows status, hold category, next steps and appeal route. |
