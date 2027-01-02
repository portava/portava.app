# Local rehearsal of 162 migrations through 4505

*Record of January 1, 2027. On January 2 both files left the chain ([why](README.md)). What this page says about the tree and about the verifiers describes the day before.*

**Nothing here is approved.** The [160-file list](../dec29-local-4501.csv) remains the approved list. The [162-file list](jan01-local-4505.csv) is a local proposal. It keeps the 160 rows in their order and adds two files: 4466, the shared map tiles of the place search, between 4465 and 4467, and 4505, which refuses to cancel a Safe Return after its end, as the last one. Its SHA-256 is `7050278d60637228f2158501cb7b43ecb3477a54763f7e34f8dca4d3b8ddcd6c`. The booking proposals 4435 and 4436 stay outside, and 4383 stays out.

## What was exercised

PostgreSQL 16.15 and 17.11 replayed the local shared CI history with synthetic data. The stages applied 118, 53 and 162 files. The [control results](jan01-controls-4505.json) include a deliberate fault for 4466 and for 4505, and the target check noticed both. On each version, the intact and restored checks reported zero stops and two review items.

Of 161 reverse scripts, 157 ran. Four refused under their data guards, the same as before (4386 and 4392–4394). File 4387 shares the reversal for 4362. Eight receipts remained. The two new scripts ran, left no difference and removed their receipts. That of 4466 drops the table with the stored map tiles. See the [PostgreSQL 16 results](rollback-pg16.csv) and [PostgreSQL 17 results](rollback-pg17.csv). On each version a restored backup matched the earlier catalog, data checks and 1,072 receipts, and the 162 files applied again gave the same catalog, data checks and receipts.

The reverse script of 4505 takes the strongest lock on `safe_return_sessions` at once. A test with two sessions shows that it waits for a Safe Return that is being started, and that it gives up after three seconds. The script of 4466 waits in the same way for map tiles that are being stored.

## What checks this, and what still refuses

`verifyQualificationPlan` and `verifyLocalCandidate` in [the plan verifier](../verify-release-plan.mjs) hold this list to its checksum, to the files and to the two rehearsals. The [proposal inventory](jan01-proposal-4505.csv) and the [reverse checksums](jan01-rollback-4505.sha256) describe only these inputs.

`verifyReleasePlan` compares a run with the approved 160 files. The tree holds 162, so the last step of a replay ends with `160 files on PG16 expected`, or PG17, and names 4466 and 4505. That refusal is right until the owner has decided about the ordered 162 files. The [preflight](../../reliability-dec28/preflight.py) reports the two files as not approved as well.

An approval would cover the file list only. A target needs its own permission, a fresh inventory, a verified backup and an idle window. Neither file carries a check of its own result, so the planner goes by the receipt alone.
