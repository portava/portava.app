# Rumazi Rhythm: initial shadow evaluation

## Purpose and scope

This draft observes which existing saved-event-start reminders could be useful return actions. It extends the existing Compass/attention architecture and does not create notifications, reorder delivery, add a scheduler or change any user's notification setting.

The source was reviewed against `main` at `9cb623a50e2b8a7e01a7134c730f1c721cf6a599`. The active production revision has not been verified. Reconcile this change with the intended deployment branch before enabling it.

## Gates

Observation requires both `RUMAZI_RETURN_VISIT_SHADOW=1` in the server environment and `compass_return_visit_shadow_enabled=true` in the existing feature flag table. Migration `4044_compass_return_visit_shadow_flag.sql` proposes an idempotent database flag row with `enabled=false`; it preserves an existing operator choice with `ON CONFLICT DO NOTHING`. No SQL was applied and neither gate was activated. The environment setting is not created by this patch. When the environment gate is absent/off, the hook performs no additional reads or logs. A missing, false or unreadable database flag also disables observation.

These are observation gates only. There is no flag in this patch that authorizes the selector to send, expose a new client surface or change existing notifications.

## Components

- `lib/returnVisitSelector.ts`: a pure, deterministic, bounded shortlist using `routeAttentionSubject`.
- `compass/CompassReturnVisitShadow.ts`: a read-only adapter for existing `saved_event_starting` candidates and aggregate diagnostics.
- `compass/CompassSenseEngine.ts`: a gated, detached observation hook before the unchanged delivery loop.
- `test/returnVisitSelector.test.ts`: selector and adapter boundary tests, registered in the API's main and system-quality test scripts.

The adapter considers at most 25 sorted event IDs and selects at most one. It requires a current save, public/open event, readable allowed host/account state and explicit stored global/category/Sense preferences. Permission is resolved before source/history/host/count reads. Missing or incomplete source reads produce no selection. Private events and other producers need separately reviewed adapters.

The pure selector rejects unknown permission, unavailable context, missing or stale source reads, invalid/future/expired windows, completed/seen/notified reminder intents and conflicting candidate IDs. It uses deterministic ties and allows at most three choices and one per category. Starter weights are 60 for explicit relation, 25 for timing urgency and 15 for useful action depth. They are product heuristics, not learned probabilities or measured growth effects.

## Evidence semantics

`host_listing` means a host-provided schedule stored in the events table. `recordReadAtMs` means the row was successfully read. Neither claims independent verification that the event is happening. The action is reviewing a specific time-bound reminder, not proving someone has never seen an event or attended an activity.

Seen/completed status refers to that reminder's notification history. The prior 24-hour reminder lookup and interruption-count window exclude records at or after the original run cutoff. The interruption proxy counts stored notification rows; it does not prove device delivery.

Source-read and final evaluation clocks are separate. Slow reads or host checks age the evidence. Quiet-hour evaluation uses the stored IANA timezone when quiet hours are enabled, and refuses unreadable settings rather than borrowing the server's timezone.

## Isolation and diagnostics

Observation is not awaited by delivery. There is one outstanding job per user and at most 16 jobs in the process. A stalled dependency can occupy a slot indefinitely; the bound limits accumulation and is not an abort timeout or a distributed concurrency guarantee. Existing sends continue on their original path.

Diagnostics contain only policy version, selection/route counts and rejection counts. They contain no user/event/intent identifiers or notification text. No analytics table or retention policy is introduced. Logging level, operational retention and consent policy still need deployment review.

## Verification

The focused local receipt contains 40 passing checks: 26 new selector/adapter checks and 14 existing attention-engine checks. They ran in an isolated JavaScript build produced by Node's `module.stripTypeScriptTypes`; updated Sense source also parsed/transformed. This verifies runtime behavior of the focused modules and is not TypeScript semantic type checking or a complete app build.

Independent review prompted fixes for nonblocking observation, bounded jobs, consent ordering, precise reminder semantics, clock aging, invalid dates, duplicate IDs and count-cutoff consistency.

Before enabling observation, run normal repository semantic type checking, required CI, relevant Sense/notification integration tests, target-schema checks and logging/consent review. In particular, verify integrated `runSense` baseline parity with gates off, refusal behavior on an unknown flag and behavior with bounded/stalled shadow dependencies.

## Not implemented or claimed

- Global atomic daily/weekly interruption reservations.
- Any new push behavior, mobile UI, reward, subscription or campaign.
- Attendance verification or direct-event-view measurement.
- A randomized behavioral experiment or a retention/revenue uplift.
- Live database, provider-delivery, device or production validation.

Future active routing must use the existing delivery architecture and prove atomic budgets, causal idempotency, send-time permission/expiry revalidation, outcome lineage and experiment assignment. Organic ranking must remain independent of commission. More app opens or longer sessions alone are not evidence of more successful real-world experiences.

## Rollback

Leave or restore either gate to off to stop new observation. An already-running observation may finish; it cannot send. Reverting the patch removes the hook and helper modules. This patch proposes one disabled feature-flag seed and creates no user data table. If the seed is later applied, leaving its flag OFF is sufficient to stop new observations; this draft performs no database rollback or flag deletion.
