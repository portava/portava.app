# Measurement contract

Create a completed contract for each experiment before looking at candidate measurements. Numbers below are proposed starting policies except where explicitly tied to an existing repository specification. Reconcile them with the current product requirements; do not silently weaken existing goals.

## Distinct quantities

- Runtime latency: elapsed time to a precisely defined successful outcome.
- Responsiveness: input-to-visible-feedback and frame behavior.
- Capacity: sustained completed work at an explicit latency/error objective and resource cost.
- Development speed: time from a task being ready to an accepted, working change; also review time and rework.

Report these separately. A placeholder, optimistic local update, durable acknowledgment and recipient delivery are different events. A first token is different from a useful grounded answer. For cache-backed screens, authorized cached content and required fresh content get separate clocks.

## Journey inventory

| Journey | Start | Required finish | Companion evidence |
|---|---|---|---|
| Cold launch | OS/app launch event | Useful initial screen and accepted input | First frame, fresh data, memory, process/cache state |
| Warm tab open | Navigation action | Useful authorized content visible and actionable | Refresh completion, stale age, background work |
| Wall/Pulse | Feed request or navigation | Correct first page usable; images needed for the defined outcome ready | API spans, query counts, serial depth, next-page correctness |
| Discovery | Settled city/filter/query selection | Relevant valid results for that selection | Cold provider misses, age/visibility rules, source freshness |
| Map | Entry or pan/zoom completion | Required layers and nearby results present | Frame trace, geometry count, dense cities, battery |
| Trip | Open/save action | Authorized itinerary usable / durable change acknowledged | Collaboration, membership, retry/conflict behavior |
| Telegraph | Send action | Durable sender acknowledgment and separately recipient delivery | Order, duplicates, reconnect, encrypted-message handling |
| Passport | Open profile | Correct visible profile content usable | Block/private-account changes, media bytes |
| AI Compass | Submit intent | First useful output and separately completed grounded answer | Tool time, quality, freshness, cost, cancellation |
| Location/Safe Return | Event/update trigger | Correct delivery for the declared operating condition | Consent/revocation, reliability, device power state |

## Suggested starting objectives

| Metric | Proposed objective | Scope and caution |
|---|---|---|
| Visible tap feedback | p95 <= 100 ms | Physical-device release build; not backend completion |
| Warm tab with valid cached content | p95 <= 300 ms | Cache/freshness contract must permit the displayed data |
| First useful API-backed screen | p95 <= 1,500 ms | Fixed declared normal-mobile network and fixture; fresh completion remains separately measured |
| Cold launch to useful screen | Initial p95 objective <= 2,500 ms | Device/network cohorts may require different approved budgets |
| Wall backend | Preserve the current spec's own goal | Reviewed historical benchmark cites <500 ms backend excluding network; re-read current spec |
| Map cold-entry protocol | Preserve its existing median <2,000 ms rule and separately report tails | The reviewed protocol uses shaped networking; do not replace its cold result with a warm result |
| Scrolling/panning | Refresh-rate-appropriate frame budget plus predeclared jank and blanking limits | 60 Hz allows about 16.67 ms; 120 Hz about 8.33 ms. Actual metrics require native tracing |

These are goals for discussion within the implementation contract, not claims about Rumazi's current performance or universal standards. Where a goal is already met, focus on a material user/cost benefit instead of producing tiny differences through noise.

## Frozen environment and data

Record baseline/candidate commits and build IDs; release configuration; dependency lockfile identity; instrumentation version; device and OS; power/thermal state; app/server/CDN cache states; fixture version and cardinality; backend region and schema; feature flags; user role and relevant permission states; network shaping; test driver; offered load; test schedule; raw-evidence location.

Use a supported weaker Android and an iPhone, adding other cohorts if actual usage requires them. Use sparse and dense city data, long chats, larger feeds/trips and denied/revoked access cases. Real-world telemetry should establish which cohorts matter most. Do not select only the fastest cohort after seeing the results.

Each comparison changes one declared intervention. If configuration, schema or dependency changes are part of it, record them as part of the treatment; do not incorrectly demand that those changed fields be identical. Hold unrelated conditions fixed. A strict comparison utility may require those controlled fields to be separated from candidate provenance.

## Sampling and uncertainty

Save every attempt, including errors, timeouts and cancellations. Report success latency and failure/timeout distributions separately, with attempts and failure rates visible. Never omit failures to improve the apparent tail. A timeout is censored at its deadline; do not pretend its actual completion time is known.

Define p50 and p95 precisely and use the same estimator in both arms. Report p99 only when sampling and precision justify it. Percentiles from separate stages cannot simply be added to create an end-to-end percentile.

Use a pilot to estimate variability. For a practical API p95 experiment, 200 successes per arm is an initial planning floor, not statistical certification. Expensive launch trials can begin with smaller exploratory batches, clearly marked exploratory. Choose the final sample plan for the precision needed to decide the predeclared meaningful effect. Retain independent confirmation runs after tuning.

Alternate/randomize arms across comparable time blocks. Requests, frames or sessions may be correlated. Use block/session-aware resampling or an appropriate model when they are; do not declare IID merely because a JSON field asks for it. The included comparison utility is deliberately limited to its documented assumptions and does not replace that analysis.

A useful starting materiality rule is 5% p95 improvement for a targeted slow journey, with an explicit absolute-ms criterion when appropriate. Freeze the rule before the run. A 95% interval wholly beyond the threshold supports that comparison under the chosen method. A wide interval that crosses the threshold is inconclusive, not proof of no improvement. Avoid optional stopping and repeated tuning on the same confirmation set. Multiple metrics/experiments need a declared primary outcome and appropriate multiplicity handling or fresh independent confirmation.

## Integrity and companion gates

Preserve returned content, full-page/cursor behavior, ranking/relevance, moderation, membership, blocks, private-profile boundaries, location consent/revocation, message durability and existing cryptographic protections. Do not alter cryptographic algorithms or weaken their use for speed; optimize surrounding scheduling and I/O using established implementations.

Confirm cache separation by account and permission context; invalidation after changed visibility, logout, membership or deletion; and truthful stale/fresh indicators. Existing expiry/revocation bounds remain constraints. Required analytics and their denominators remain intact.

Monitor memory, crashes, battery, payload/network use, DB/queue saturation, errors and cost per successful journey. Bounded prefetching/concurrency is an experiment, not permission to move unbounded work into the background. Include resource limits and acceptable regressions in the contract before measuring.

For API load tests, choose an arrival-rate model when the claim concerns a fixed offered load. A closed client may send less traffic when the server slows down. Observe achieved arrival rate, dropped iterations, queueing and the load generator itself. Use an authorized staging/load-test target and preserve service rate limits and fixture guards.

## What the proof supports

A report can support: the tested implementation is faster than a named baseline for specified journeys and conditions; stated budgets were met; correctness/resource constraints passed; and a stated set of alternatives did not demonstrate a material further gain.

It cannot support: no future algorithm, architecture, infrastructure or device can ever improve the app. A lower-bound argument is conditional on its workload/dependency assumptions. Separate empirical saturation, cost tradeoffs and true mathematical claims.
