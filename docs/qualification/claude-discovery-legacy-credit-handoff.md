# Claude assignment · Discovery saves and trip adds on older records

Can a save or trip add earn recommendation credit without an accepted visible impression when the stored Discovery row lacks its source? Trace that one question through the existing API, receipts and actual consumers. This is an open verification item. Preserve correct compatibility behavior.

## Independent checkout and scope

Start a fresh chat. Export `c373b1624e0f380435124a9aa91fadfc1cacbe13` from `/Users/areyouok/build/rumazi-pr832` to an unused private directory under `/Users/areyouok/build/rumazi-discovery-legacy-credit-lab`. Keep the shared checkout and the other labs untouched. Save the full revision. Use synthetic fixtures, local loopback services and a disposable database. Keep ranking in shadow, live rescue off and RAB gates open. No target, device, provider, release, merge or push operations.

Own only this Discovery API investigation, focused tests and any demonstrated minimal API correction in the private export. Keep mobile, performance drivers, migrations, ranking formulas, Events, notification producers, RAB and Payments unchanged. If another owner is needed, return the failing fixture and the exact dependency.

## Evidence to reuse

- The [v2 master](/Users/areyouok/Desktop/architecture%20update/Rumazi_Master_Architecture_Algorithms_and_Implementation_v2_0.md#L3149) requires an earlier accepted visible impression for save and trip-add attribution. Serving alone is insufficient. A direct bookmark can succeed independently.
- The [outcome handler](../../artifacts/api-server/src/routes/rankEvents.ts#L271) runs its Discovery eligibility and visibility checks when the selected row has a serve point. Inspect the existing claimed, keyless and replay paths. An absent client identifier and an absent stored source are different cases.
- The [source registry](../../artifacts/api-server/src/lib/discoveryServeLog.ts#L69) has 13 IDs. The [per-request constraint](../../artifacts/api-server/src/migrations/3491_discovery_recommendations_output_kinds_serve_point.sql#L63) applies to recommendations. Establish separately what the historical rank event could store. The [community contract](../../artifacts/api-server/src/migrations/4355_discovery_community_writes.sql#L56) applies to source 10. Do not infer a source from an item UUID.
- Reuse [the HTTP and SQL fixture](../../artifacts/api-server/src/test/db/discoveryAudience.postgrest.local.ts#L280), [prior controls](discovery-surface-evidence.md#discovery-community-access-and-visible-credit) and [local database setup](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/discovery-write-races/COMMANDS.md). Preserve S7, S8 and S15. No need to repeat the entire community race matrix for unchanged paths.

## Acceptance cases

1. Trace all 13 source IDs to their actual writer or mark them dormant with evidence. Distinguish cache hits, cold results, community and feed. Show which historical or current writer can create a missing source and which states the schema excludes. Label synthetic-only cases.
2. Freeze identical inputs and expected decisions before editing. For each reachable legacy shape, compare save and trip add with no visibility, matching visibility, visibility only on a different recommendation and visibility arriving after the action. Include a newer unseen serve of the same item, identical timestamps, two sessions and the same UUID on community and feed. Exercise both claimed and keyless paths where supported.
3. Check independent direct bookmarks and private hides. Retain prior receipts and the original user action. Do not invent impressions, infer attribution from the newest matching item, move credit between sources or rewrite historical records.
4. Replay an accepted action after a lost response and try a delayed retry after a later serve. Verify the exact original result and count changes. Record HTTP status, affected row, visibility time, receipt count and downstream analytics or qualified signal delta separately. A stored legacy outcome alone does not prove a ranking effect.
5. Compare shared cases with the v2 EvidenceStore on the same inputs and clock. Separate cases outside its domain. Check at least one valid visible control and one unseen control that would catch an incorrect scoring change.

## Return for review

Provide a short verdict, source matrix, commands, raw results, checksums and a minimal reproducer. If a reachable defect is proved, return a failing regression test, a separate focused fix patch and before/after results. Rerun affected Discovery tests and repository checks. If existing behavior is correct, return evidence and any missing regression test. Keep uncertain cases explicit. Leave integration to Codex.
