# Claude assignment · Preserve the original Buddy charge during a Trail replacement

Give this to the existing Payments owner. Start with a private export of `eed3f36af50e9e953a9ae5549aa16aa9d1c1d83e` from `/Users/areyouok/build/rumazi-pr832` under `/Users/areyouok/build/rumazi-mixed-funding-lab`. Record any existing Payments patches applied on top and test the shared base separately. Keep all other work intact. Return a focused patch and report in the lab. No shared checkout edits, remote calls, account changes, real payments, push or deployment. Keep ranking in shadow, live rescue off and RAB gates open.

## Reproduce

The Trips dependency is now in local commit `bee745ba6`. For the combined run use that candidate including 4353. Do not install a second copy. The [worker trace](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-only/report.json) shows a successful registration followed by three unsuccessful attempts. [PostgreSQL](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/native-only/pg-funding-errors.txt) identifies the failing Payments call. The independent reproduction below starts from the earlier revision.

The [installed funding reader](../../artifacts/api-server/src/migrations/4283_trail_mixed_recovery.sql#L65) fails on the first recovery for a trip with PostgreSQL 22P02 for `paid`. [Original trace](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/before-b2_trail_service_evidence.txt) · [Payments finding](/Users/areyouok/build/rumazi-trips-core-roam-lab/work/deliverables/PAYMENTS-FINDING.md)

Use a disposable local PostgreSQL 17 cluster with the repository migration chain. The following files are in [the frozen local harness](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/harness). Run each with `psql -X -v ON_ERROR_STOP=1 -f FILE` on this cluster only.

1. Reproduce with `b2_trail_service_evidence.sql`. Inspect the output for 22P02 because this historical script allows SQL errors.
2. Apply the supplied 4353 dependency, then the lab-only 4354 cast proposal. 4353 is Codex's Trips/Core change. Keep it out of your patch. Applying 4354 alone still [fails on unpaid](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/amounts-cast.log) when the actual booking is joined.
3. Run [amounts.sql](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/harness/amounts.sql). The fixture rolls back all its rows. It represents a confirmed prior operation followed by Buddy cancellation and varies the available payment evidence. It does not demonstrate the live owner can produce every fixture. [Paired result](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/amounts-paired.log)

| Synthetic USD charge in minor units | With payment detail | Without detail |
| --- | ---: | ---: |
| Captured 100 | 100 | 0 |
| Captured 100, refunded 40 | 60 | 0 |
| Fully refunded | 0 | 0 |

These are observed values of `known`. A missing payment record cannot establish that a charge was refunded. The fixture's mapping of `partial` to a partial refund is one example. Trace what writes the summary in each supported payment mode before inferring amounts.

The [combined lab replay](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/core-native-recovery/paired-retry/report.json) matched 30 steps with both text casts and a seeded original confirmation. Preserve that behavior. Those schedules did not establish the amount owed with missing payment detail.

## Finish the Payments side

- Check which missing, delayed or inconsistent rows can occur through normal owner writes. Trace [personalFareExposure and the funding snapshot](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts#L297), the dispatch permit and the SQL claim. Show a traveler with exactly enough funds and one minor unit short. Prove whether a stale or absent record can allow a second commitment.
- Repair the existing `trail_service_evidence(uuid,uuid,uuid,bigint,text)` owner in a separate proposed 4354 migration. Preserve signature, permissions, payer and currency scope, original receipts and existing booking and payout history. Apply the approved rules. Where the outstanding amount cannot be established, keep funding pending or blocked for reconciliation. Do not infer an exact amount from an ambiguous label or treat a service cancellation as a monetary release.
- Exercise every real booking payment label with and without evidence, active, cancelled and no-effect operations, pending and disputed amounts, duplicate recovery references, late corrections, different payers and currencies. Verify selected versus known exposure, one charge counted once, stale review refusal and replay after restart. Use real migrated functions. Keep stubs out of the acceptance run.
- Return mandatory regression tests, before and after outputs, exact commands, candidate and file hashes, installation and guarded rollback with pending work, and remaining limitations. Include a proposed migration receipt mapping for Codex to register. Leave Trips/Core, Roam, shared test lists, the shared migration registry, iOS and existing worker withdrawal work untouched. Codex will verify the integrated replacement after both service owners release the original booking.
