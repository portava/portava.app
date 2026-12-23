# Trip Detail and six-screen timing: report for Codex

December 22, 2026. Branch `claude/rc-trip-timing`. Roadmap item 47. This branch changes no product code, and nothing was merged or deployed.

**Updated the same day** with timings of the current release head and of the two refetch fixes (section 5). D1, D5, the findings, recommendations and risks were revised to match. Sections 1 to 3 are the original measurements, unchanged.

**Certification is still pending.** All measurements here come from a simulator on a shared Mac or from Jest. No phone has been measured.

## Summary

- **Cold opens: no timing regression shown, and none ruled out at p95.** 200 launches per version, none failed. Trip readiness p50 was 296 ms before, 289 after and 283 in the release candidate. Its p95 (503, 546 and 607 ms) is inconclusive.
- **The readiness fix works.** The old version read readiness twice on every pull. The fixed version and the release read it once.
- **Five of six screens open 14 to 45 ms slower in the release than in the old version** on repeat visits, at p50. At the current release head, four of those five are still slower.
- **Removing two refetches cuts requests and probably restores the speed.** Requests fell in every run. Repeat visits were clearly faster than the head on five screens in one run and four in another, but a third, busier run was inconclusive. Phones have not confirmed it. Codex already has equivalent fixes on `codex/rumazi-post-batch-rehearsal`; they are not in the release head. Keep those (section 5).
- **Background recovery costs 49 more requests per return and always shows current facts.** The older versions showed a changed title in 0 of 50 returns.
- **One approval in the release was never sent.** The app waited 10 seconds before the request left, then gave up. Similar waits occurred in all three versions, so this is not shown to be a release regression.

Versions: `before` is 903004044, `after` is 97d5d9556 (readiness fix), `release` is d046142d6. The release branch has since moved to 389aad9e6. The Trip Detail, Discovery and tab bar sources named below are unchanged there. Some shared sheet, focus and Buddy files did change. Section 5 measures that commit on the six screens only.

## 1. Reliability failures, kept apart from timing

| Failure | Version | What happened | Treatment |
| --- | --- | --- | --- |
| Jest round 30, sample 6 | before | A second readiness request, 285 ms after the pull. The old 100 ms timer cleared a flag that makes the card read again | Reproduced: 2 requests in each of 160 simulator pull steps. Fixed in `after` and `release`: 1 in each of 160. The round is out of paired timing |
| Six-screen launch, round 4, pass 5 | release | "Approve my proposed share" ran and no approval reached the server. After 10.2 s the app reloaded the review | The whole round is out of paired timing |
| Run stopped at 6:48 AM | none | Free disk fell under the 1.5 GB guard while other work filled the Mac | Resumed in new files. No finished launch was lost |

One earlier pilot launch of `before` did not return from the background at a load of about 50. In the full run all 150 returns worked, so it did not recur.

### The approval that was not sent

`fetchOwnedApi` gives a request 10 seconds, and that includes waiting for the sign-in token. No request was dispatched, and the reload came when the 10 seconds ended, so the wait was before dispatch. The code then shows "The reply was interrupted. Check your current approval below." The run did not record that text.

Steps where the first request left more than 1 second late while the JavaScript thread was free:

| | before | after | release |
| --- | ---: | ---: | ---: |
| Late steps | 5 of 970 | 10 of 970 | 13 of 908 |
| Longest wait | 3.7 s | 7.7 s | 10.2 s, the failure |
| Launches affected | 3 | 4 | 4 |

They come in bursts within a few launches on a busy Mac. The token code is the same in `after` and `release`. **Likely cause, not proven:** a slow read of the stored session. Four booking confirmations in the release also left 1.5 to 5.4 s late; none did in the older versions. That is too few launches to call a regression, but a phone run should watch it.

No confirmation was sent twice. In the 26 valid six-screen launches, 312 bookings and 312 approvals were pressed, and 312 of each arrived.

## 2. Paired timings

p50 / p95 in ms. A change counts only if its 99% interval excludes zero and it is at least 3%. Everything else is inconclusive. Many measures were compared, so a single borderline result deserves caution.

### Cold opens, 200 per version

| | before | after | release |
| --- | ---: | ---: | ---: |
| Launch to home | 3,836 / 7,436 | 3,854 / 8,797 | 3,878 / 7,641 |
| Trip title | 213 / 363 | 215 / 415 | 227 / 436 |
| Trip readiness | 296 / 503 | 289 / 546 | 283 / 607 |
| Readiness, IQR and SD | 122, 216 | 102, 492 | 126, 189 |
| Slow JS frames, total | 264 / 501 | 260 / 497 | 209 / 398 |

- **Improved in the release:** slow JS frame time, −21% at p50 and −20% at p95 against `before`.
- **Slower in the release:** the title at p50, +15 ms (+6.9%, interval 0.5 to 22), and the longest single JS frame at p50, +12 ms (+11%).
- **Inconclusive:** readiness in every pair, at p50 and p95. Against `before` the release changed −4.3% [−30, +4 ms] at p50 and +20.8% [−137, +386 ms] at p95.
- In the 32 rounds with a load under 20, readiness p95 was 329, 277 and 283 ms. Host load drives most of the tail.

### Six screens, repeat visits: 8 launches and 88 passes per version

| Screen | before | after | release | before to release, p50 |
| --- | ---: | ---: | ---: | --- |
| Discovery | 319 / 343 | 321 / 383 | 333 / 360 | +14 ms (+4.5%) slower |
| Buddy search | 210 / 290 | 219 / 1,310 | 238 / 338 | +28 ms (+13.5%) slower |
| Trail details | 171 / 226 | 175 / 2,355 | 206 / 509 | +35 ms (+20.3%) slower |
| Trip Detail | 324 / 494 | 324 / 941 | 369 / 546 | +45 ms (+14.0%) slower |
| Booking refusal | 235 / 689 | 238 / 445 | 272 / 2,317 | +37 ms (+15.9%) slower |
| Payer conflict | 954 / 3,775 | 1,049 / 2,462 | 837 / 3,731 | −118 ms, inconclusive |
| All six added | 2,265 / 6,320 | 2,380 / 7,613 | 2,283 / 6,132 | +17 ms, inconclusive |

Against `after`, the release is slower in Buddy search, Trail details and Booking, and 213 ms (20%) faster in Payer conflict. No total p95 difference is conclusive: seconds-long waits from the busy Mac dominate it. For first visits there are 8 samples, so p95 is only the slowest launch; use the p50 there.

### Repeated visits and pulls

- **No accumulation:** timers, app-state listeners, sockets and mounted components stay flat over 12 passes. Live JS memory grows 0.071 MB a pass in the older versions and 0.075 MB in the release, within the 0.1 MB limit.
- The release process ends about 20 MB larger, at a median of 198 MB against 177 to 178 MB.
- **No stale words** after reopening, pulling, a failed read or recovery: 0 of 20 in each case and version.
- Readiness after a pull is faster in the release at p50 for replies held 0, 20 and 150 ms (−47, −36 and −33 ms).

## 3. Background recovery: cost against freshness

10 launches with 5 returns each, about 2.3 seconds away, with the title and readiness changed meanwhile. This set ran at a load of 10 to 20 with no failures.

| Per return | before | after | release |
| --- | ---: | ---: | ---: |
| Requests, p50 | 14 | 14 | 63 |
| React commits, p50 | 8 | 8 | 32 |
| Active to last update, p50 / p95 | 77 / 99 ms | 75 / 103 ms | 425 / 547 ms |
| Slow JS frames, p50 | 0 ms | 0 ms | 64 ms |
| Changed title shown | 0 of 50 | 0 of 50 | **50 of 50** |
| Changed readiness shown | 10 of 50 | 10 of 50 | **50 of 50** |
| Manual pull needed to catch up | 57 requests | 56 requests | none |

- **Cost:** 49 more requests (4.5 times as many), 24 more commits and about 350 ms more until the last update.
- **Benefit:** current facts on every return with no action. An older version needs 14 + 56 = 70 requests and a pull for the same result.
- **Break-even:** on requests alone, the release is cheaper only if about 88% of returns (49 of 56) would otherwise need a pull. After a short absence that is unlikely.
- **Judgment:** keep the behavior. It also withdraws the private trip while the app is hidden, which is deliberate (`664887257`, `61bd6dd4f`). Reduce its cost instead: 7 of the 63 requests are repeats.
- In the older versions, the 10 returns that showed new readiness were always the fifth. The reason was not investigated.
- How long the trip is hidden during the reload was not measured.

## 4. Duplicate requests, with proposed fixes only

Nothing here is fixed on this branch. D1 and D5 are now fixed on Codex's branch (section 5). Counts are medians in the simulator, where most optional endpoints answer 404, so they can differ with a real backend.

| # | Where | What repeats | Cause | Proposed fix |
| --- | --- | --- | --- | --- |
| D1 | Discovery opened on a category link, all versions | The place list and all 7 category counts, twice: 8 extra | The `params.category` effect in `app/(tabs)/discovery.tsx` always creates a new filter object, which runs the reads again | Return `prev` when `sortBy` is unchanged. **Done in `7213553df`** |
| D2 | The same open | `/recent-places` 6 times: 5 extra | `useRecentPlaces` reads on every mount, also for closed pickers | Read when a picker opens, or share one read in flight |
| D3 | The same open | One request per category | `getDiscoveryCategoryCounts` is used where `getDiscoveryCategoryCountsBatch` exists | Use the batch when no filter needs separate calls |
| D4 | Trip Detail in the release | `/plan` and `/recent-places` 3 times; `/feasibility`, `/decisions` and `/safe-return/sessions/active` twice: 7 extra of 58 | Separate cards read the same facts | Share one read in flight per trip and viewer |
| D5 | Every screen change in the release, forward and back | `/api/me/profile` | The new tab bar photo effect in `app/(tabs)/_layout.tsx` depends on `pathname` | **Done in `7213553df` and `7183ddcc3`.** Do not only remove `pathname`, as this report first proposed: that would also lose the retry after a failed read and the refresh on opening Passport. Codex's version keeps both |

The older versions repeated 11 on Trip Detail; the release already removed 4 (`structure` and `map-projection`). Any sharing must keep the current checks on account, session and privacy scope, and a pull must still read fresh facts.

## 5. Follow-up: the two refetch fixes

These runs use the current release head and the D1 and D5 fixes. Same simulator, fixture, six screens and decision rules as before.

| Name | Commit |
| --- | --- |
| old | 903004044, the `before` version above |
| head | 389aad9e6, the current release head |
| fix A | `67efecc17` on `claude/rc-refetch-fixes`, one commit on the head |
| fix B | the head plus the two files from Codex's `7213553df` and `7183ddcc3`. Codex's whole branch was not timed |

Three runs of 12 rounds each, 96 launches in all, none failed. Each version has 12 first passes and 132 repeat passes per run. Compare times only within a run, because the load on the Mac differed.

### Requests and screen updates

Both fixes gave the same request medians in every run they were in.

| Per pass, p50 | head | fix A | fix B |
| --- | ---: | ---: | ---: |
| Requests, first pass | 273 | 253 | 253 |
| Requests, repeat pass | 166 | 154 | 154 |
| React commits, repeat pass (run 2) | 187 | 169 | 171 |

In a separate count of the first two passes, profile reads after the home screen fell from 24 to 0, and place list and category count reads on the first Discovery open from 16 to 8. No other request changed with fix A.

### Repeat visits, p50 in ms

**Bold** is a conclusive reduction against the head in the same run.

| Screen | Run 1: old / head / A | Run 2: head / A / B | Run 3: head / B |
| --- | ---: | ---: | ---: |
| Discovery | 179 / 188 / 177 | 191 / 178 / 189 | 151 / 151 |
| Buddy search | 136 / 151 / **135** | 148 / 135 / 138 | 122 / **112** |
| Trail details | 105 / 133 / **103** | 125 / 104 / 106 | 115 / **100** |
| Trip Detail | 195 / 218 / **190** | 215 / 192 / 196 | 176 / **160** |
| Booking refusal | 158 / 185 / **163** | 183 / 163 / 177 | 157 / 142 |
| Payer conflict | 596 / 533 / **500** | 530 / 484 / 517 | 483 / **450** |

- **The slowdown was still in the head.** Against old in run 1, Buddy search, Trail details, Trip Detail and Booking were 15 to 29 ms slower. Discovery was inconclusive and Payer conflict faster.
- **With fix A no screen was slower than old** at p50 in run 1.
- **Fix B is clearly faster than the head on four of six screens in run 3,** by 10 to 33 ms.
- **Run 2 settled nothing on repeat visits.** Both fixes were at or below the head on every screen, but no difference was conclusive. Load was uneven: median 28.9 in the first six rounds and 14.5 in the last six.
- **A against B is inconclusive on all six.** No clear difference was found, which does not prove they are equal.
- **The likely cause of the slowdown is the profile read on every screen change.** The two fixes were not timed separately, so this is not proven.
- No repeat-visit p95 difference was conclusive in runs 2 and 3.

### Slow visits

A slow visit is one step that took over 1 second. Each version has 1,296 timed steps per run.

| Run | old | head | fix A | fix B |
| --- | ---: | ---: | ---: | ---: |
| 1 | 9 | 5 | 5 | |
| 2 | | 0 | 8 | 12 |
| 3 | | 0 | | 3 |

The longest was a 10.5 s Trip Detail open with fix B in run 2, at a load of 42. Of the 20 in run 2, 18 were in the first two rounds.

Run 3 was made to see whether they return on a calmer Mac. Its rules were written first, the order alternated, and load and machine stalls were recorded throughout. The Mac was still busy at the start, so the run has two parts. The split was chosen after seeing the data.

| Run 3 | Typical load, head / B | Slow visits, head | Slow visits, fix B |
| --- | ---: | ---: | ---: |
| Rounds 1 to 4 | 14.2 / 14.0 | 0 of 432 | 3 of 432 |
| Rounds 5 to 12 | 10.1 / 8.6 | 0 of 864 | 0 of 864 |

- Trail details, 4.0 s: waiting on three Trail requests. The separate monitor stalled for 1.8 s, so the whole Mac paused.
- Trip Detail, 1.0 s, seconds later: 975 ms of JavaScript work. Which update caused it is unknown.
- Trip Detail, 1.1 s: waiting on three requests of about 0.9 s each. The monitor saw no stall.

**The evidence points to the busy Mac, not the fixes, but does not prove it.** The old version and the head had the same kinds of delay in run 1, and many slow visits were on steps the fixes do not touch. Against that, all three in run 3 were on fix B, though its launches in those two rounds also ran under more load than the head's. One booking step in run 2 took 1.3 s at a load of about 9; the app sent its first request late, for an unknown reason.

## 6. Findings by severity

| Severity | Finding | Confidence |
| --- | --- | --- |
| High, until checked on a phone | An approval or booking can wait for the token until its 10 seconds are gone | The failure is confirmed once; the cause and the phone risk are not |
| Medium | The release was 14 to 45 ms slower at p50 on five repeat screens; the current head is 15 to 29 ms slower on four | Confirmed in the simulator; likely cause is D5, fixed on Codex's branch |
| Medium, until checked on a phone | Seconds-long visits on a busy Mac, most often on the fixed versions in runs 2 and 3 | Points to machine load; not proven |
| Medium | A return from background reloads almost all of Trip Detail | Confirmed; deliberate |
| Medium | D1 to D3: a linked Discovery open sends about 109 requests | Confirmed; D1 is fixed on Codex's branch |
| Low | D4: repeated reads on Trip Detail | Confirmed; open |
| Low | About 20 MB more process memory in the release | Seen in every launch; cause open |

**Confirmed improvements:** one readiness request per pull, less slow JS frame time on cold Trip Detail, fewer Trip Detail requests, current facts after background.
**Confirmed improvement with fix B, not in the release head yet:** 20 fewer requests on the first pass and 12 fewer on each repeat pass.
**Clear in run 3 but not in run 2:** faster repeat visits with fix B on four screens.
**Confirmed regressions in the release:** p50 on repeat screens, the extra profile reads, and the recovery cost.
**Inconclusive:** every cold readiness comparison, app launch, the original six-screen totals, and fix A against fix B.

## 7. Recommendations, in order

1. Run the [phone checklist](../../travel-buddy-standalone/app/trip/__tests__/timing/simulator/device-checklist.md). Its limits were frozen in `1be06ccce` before any phone sample.
2. Record how long the token wait takes on a phone. If it recurs, time it separately from the network deadline. For the Trail review screen, `4f53ab8bc` on `claude/rc-unsent-approval-message` already tells the user when nothing was sent; it is not merged and was not run in the simulator.
3. Keep Codex's `7213553df` and `7183ddcc3` for D1 and D5. Leave out `67efecc17`, and do not combine the two.
4. Watch for visits over 1 second on phones, and note the first late request if one appears.
5. Apply D4 and D2. They also make every background return cheaper.
6. Then consider a light check for short absences: confirm access and the trip version first, and reload everything only on a change. This touches privacy behavior, so it needs its own review.
7. Consider D3.

## 8. Remaining release risks

- Frame rate, heat, memory pressure and real networks are untested.
- The token wait could affect bookings and approvals on slow phones.
- Many people returning at once would send about 4.5 times the requests per return. Server capacity for that was not measured.
- The cold p95 could hide a regression: its interval reaches +386 ms.
- The current release head was measured on repeat and first visits to the six screens only, not on cold opens, pulls or recovery.
- Fix B was timed as two files on the release head. Other work on Codex's branch was not timed, and its tests were not run here.
- The slow visits are not fully explained. An effect of the fixes that shows only under load is not ruled out.

## 9. Simulator evidence and what needs a phone

| Settled in the simulator | Needs a phone |
| --- | --- |
| Request counts and duplicates with this fixture | Native frame times and hitches |
| Fresh facts after pull and return | App launch time |
| Flat timers, listeners and sockets | Absolute opening times and the frozen limits |
| Direction of p50 changes on this Mac | Heat, battery, memory pressure, slow networks |
| | How often the token wait occurs |
| | Android, which was not run at all |

## 10. Method, exclusions and reproduction

- One native Release build and three JavaScript bundles on an iPhone 17 simulator with iOS 27.0, on an M4 Pro Mac. Versions ran in rotating order within each round.
- **Valid rounds:** cold 200, six-screen 8, pull 20, return 10. **Excluded:** one six-screen round (3 launches, 1 failed). The follow-up adds 36 six-screen rounds, none excluded.
- The Mac was shared. Median load per set was 30, 43, 24 and 15 on 14 cores. In the follow-up it was about 21 in runs 1 and 2, and 10 to 12 in run 3.
- After the interruption, one six-screen round ran under a longer wait for a calm Mac (up to 20 minutes instead of 90 seconds). The 90-second rule was then restored. Builds, fixture and measurements stayed the same.
- Commands are in the [simulator README](../../travel-buddy-standalone/app/trip/__tests__/timing/simulator/README.md), the original tables in [results-20261222.md](../../travel-buddy-standalone/app/trip/__tests__/timing/simulator/results-20261222.md), and the earlier Jest work in the [timing README](../../travel-buddy-standalone/app/trip/__tests__/timing/README.md).
- Raw launches, the failed round included, stay outside this public repository with SHA-256 sums. So do the full tables of the follow-up runs.

**Codex needs to:** carry `7213553df` and `7183ddcc3` into the release, decide on D2 to D4 and the token wait, and arrange phones. No registration, migration or CI change is needed.
