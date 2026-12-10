# Roam v8 · first implementation checkpoint

The subsequent [seat-allocation qualification](seat-allocation.md) records the native owner, mobile controls, mounted API races and current release scope. The findings below describe the earlier read-only checkpoint.

December 10, 2026. The Roam branch starts from the RAB payment follow-up `1c9b85ca8`. RAB release decisions remain with their respective owners. Roam has local implementation evidence for discovery privacy, ranking and the whole-party availability read. Admission writes, live retrieval and deployed qualification are open.

## What the app now does

| Surface | Verified behavior | Evidence tier |
| --- | --- | --- |
| Shared Moment preview and invitation list | Nonmembers can see the authorized preview without its linked trip, precise place or place-day identifiers. An accepted member keeps the existing member preview. Blocks and invitation checks still apply. The existing list uses the same restricted preview. | 32 local HTTP tests across the participation and shared-moment suites. [Route](../../../artifacts/api-server/src/routes/sharedMoments.ts) · [HTTP results](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/moment-regression.log) |
| Roam feed | Scores a supplied, already-authorized candidate pool, spaces repeated authors and topics, and applies the qualified fourth-position exploration rule. The planning weights need an active selection matching the viewer, session, city and trip at the evaluation time. | Offline app entry point. All 1,296 scores and 756 positions matched on 108 concrete inputs. [App algorithm](../../../artifacts/api-server/src/services/roam/FeedRanking.ts) · [Comparison](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/feed-comparison.log) |
| Native occurrence availability | Projects only the requesting viewer's status, action, deadline and checkpoint from one authorized occurrence snapshot. Evaluates whole-party fit, organizer exclusion, active holds, paused admissions, moved checkpoints and check-in boundaries. Each read has zero seat or payment effects. | Offline app entry point. All five output fields matched on 38,880 master capacity cases and 1,188 additional cases for viewers, hosts and guests. [App algorithm](../../../artifacts/api-server/src/services/roam/OccurrenceAvailability.ts) · [Comparison](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/capacity-comparison.log) |

Both qualification commands run without retrieving private records. The production integration must authenticate the viewer and obtain current authorized inputs before using either algorithm. Raw candidate scores and the occurrence's membership inventory are internal inputs or qualification outputs. The HTTP preview change covers structured identifiers on the two named surfaces. Free-text content and other distribution surfaces have their own disclosure checks.

## Reproduce the checkpoint

From the repository root, set `ROAM_REFERENCE` to the directory containing the master's `ranking.py` and `live_eval.py`. In the combined source that is `vendor/itinerary/vendor/retrieval/vendor/integration/vendor/roam/roam`. Set `ROAM_RESULTS` to the output directory. Python 3.11 or later is required by the capacity evidence script. For exact feed float comparison use the qualification runtime recorded below.

```sh
python3 docs/qualification/roam/compare_feed.py "$ROAM_REFERENCE" "$ROAM_RESULTS"
python3 docs/qualification/roam/compare_availability.py "$ROAM_REFERENCE" "$ROAM_RESULTS"
cd artifacts/api-server
node --import tsx/esm --test src/test/roamFeedRanking.test.ts src/test/roamOccurrenceAvailability.test.ts
SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test src/test/sharedMomentParticipation.test.ts src/test/sharedMoments.test.ts
```

The scripts export the concrete inputs, Python projections and TypeScript projections alongside their comparison. Feed input SHA-256 is `892fefc8983caf7bb6d028eb4941e439c51583513dc14605794f7561de59a31d`. Capacity input SHA-256 is `347fe95ad96ac5d90bef00840b94a024700799e601a667c56ec8536f975a2705`. All five focused algorithm tests passed. The production API compiled and its test typecheck matched the tracked baseline. [Unit results](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/roam-unit.log) · [Runtime](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/runtime.log) · [Test typecheck](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/test-types.log)

## Native admission and remaining gates

| Gate and owner | Status | Evidence required |
| --- | --- | --- |
| ROAM-01 native write owner · Roam and Core Coordination | **Blocked for production wiring.** The matrix identifies `routes/meetups.ts` as a candidate. Its individual RSVP and invitation model lacks the master's authenticated whole-party occurrence contract. Shared Moment membership controls access to a moment. Events also exposes host approval. The relationship between those IDs and an authoritative dated Roam occurrence requires evidence. | Name the canonical occurrence store and its identifier mapping, host and checkpoint authority, source of actual party membership and adapter for request, approval, cancellation and authoritative reconciliation. Show that a preview, invitation or coordinator receipt cannot grant a seat. |
| Host decisions and recovery · Roam | **Passed in the reference.** Eight native-owner tests, two connected wrong-host and changed-party tests, 33 permission-to-admission checks and the ordinary occurrence evaluator ran locally. **Not yet exercised through the app's write owner.** | Exercise two competing whole-party approvals, changed-party approval, exact request and offer expiry, revoked permission, duplicate or late commands and authoritative recovery in the real owner's transaction. [Native replay](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/native-admission.log) · [Cross-stop replay](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/cross-stop-reference.log) · [Permission checks](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/admissions.json) · [Ordinary occurrence](/Users/areyouok/build/rumazi-roam-qualification-2026-12-10/ordinary.json) |
| Live discovery · Wall/Media and Roam | **Not yet exercised.** Feed comparison starts after retrieval and permission filtering. | Supply independent entitlement checks for both media and parent, group permitted cards by occurrence, and verify blocks, deletion, changed visibility and freshness before ranking. Qualify client-visible planning selection expiry and clear it across account/session changes. |
| Pilots and deployment · Roam Operations, provider and client owners | **Not yet exercised.** | Verify actual whole-party guest receipt, authenticated host action, approved checkpoint, access revocation, attendance and delivery/reconciliation with authorized pilot participants and provider evidence. Record each environment separately. |
