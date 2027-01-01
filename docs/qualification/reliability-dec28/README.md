# December 28 reliability checks

On December 31 the [approved 160-file list](../migration-crosswalk-dec18/dec31-through-4501.md) superseded the [151-file approval](../migration-crosswalk-dec18/dec29-through-4496.md). Production and beta remain on hold.

The [earlier rehearsal](../migration-crosswalk-dec18/dec29-local-4501.md) records the nine additions before approval. The checks pin both the historical results and the 159 reversal scripts for the approved list. Every target still needs its own inventory, backup, recovery checks and authorization.

Since January 1 the tree holds two more files, 4466 and 4505. No approval covers them. The checks hold the files to the [local rehearsal of 162 files](../migration-crosswalk-dec18/jan01-local-4505.md) with its 161 reversal scripts, and report the two as `unapproved_files`. A run without errors says that the files are the rehearsed ones. It approves nothing.

## Rollback 4440 after the December 28 merge

The joined revision `df59dbd570` includes the [trip leave reversal](../../../db/rollback/2026-12-27-4440-trip-leave-rollback.sql) that refuses while the 4471 proposal change remains installed. Undo 4471 and 4441 before 4440. The rollback manifest now pins that reviewed script. The 129 forward files are unchanged.

Fresh local PostgreSQL 16.15 and 17.11 rehearsals reproduced the [recorded restore results](../migration-crosswalk-dec18/dec28-reconciled-first-rehearsal.jsonl) exactly. Four financial reversals refused and eight receipts remained after reversal. Both rehearsals restored the backup, compared 36 populated tables and 1,072 receipts, then reapplied all 129 files with no differences in 26,307 catalog facts. Keep the backup requirement and the release hold in force.

## Reproduce the checks locally

Run from the repository root with Python 3 and the existing API Node dependencies.

```sh
q=docs/qualification/reliability-dec28
python3 -B "$q/preflight.py"
python3 -B "$q/test_reliability.py" -v
node --import ./artifacts/api-server/node_modules/tsx/dist/esm/index.mjs "$q/concurrency.mjs"
```

The preflight preserves the [December 28 decision](../migration-crosswalk-dec18/dec28-through-4484.csv) and its 135 rollback hashes. It checks the current 151-file approval independently from the [151-file qualification](../migration-crosswalk-dec18/dec29-through-4496.md). It verifies the [142 earlier rollback hashes](../migration-crosswalk-dec18/dec29-rollback-4492.sha256), [143 rollback hashes for the previous list](../migration-crosswalk-dec18/dec29-rollback-with-4485.sha256), [150 for the approved list](../migration-crosswalk-dec18/dec29-rollback-4496.sha256), shared numbers, order overrides, SQL file inventories and recorded PostgreSQL 16 and 17 restore results. A different file or plan requires fresh review. The 4362 reversal also covers 4387. The [December 28 rehearsal](../migration-crosswalk-dec18/dec28-through-4484-rehearsal.jsonl) covers the revised reversals of 4440, 4467, 4469, 4470, 4471, 4472, 4473, 4474, 4475, 4478, 4479, 4481 and 4484 on both versions. Each run restored the backup and reapplied all 136 files. The repeat runs included the [active and approved package check in 4467](../migration-crosswalk-dec18/dec28-reconciled.md#files-and-receipts) and its revised reversal. The following safeguards apply.

- 4440 refuses while 4471 is installed, and its header names 4471.
- 4467, 4469, 4470 and 4472 refuse when any function they replace was changed since. 4472 also locks the review policies before it looks for one.
- 4471 accepts the function also where 4417 or 4421 was taken back first. Before that neither 4471 nor 4440 could be taken back then.

The guards change nothing when the files come off newest first. The present texts ran on local PostgreSQL 16.15, on copies of a clean and of an upgraded database: newest first from 4472 to 4440 with every script started twice, in both [written orders](../migration-crosswalk-dec18/README.md#the-two-written-orders-with-4471-december-28), and with 4417 and 4421 before 4471. The migrations put the same catalog back each time, apart from the owner's rights on two tables, which are written out or implied. That comparison does not look at the order of columns. `rollbackOrderGuards` has a test for each guard.

The stored rehearsal records eight retained receipts and four refused reversals (4386 and 4392–4394). Keep backup recovery available. Continue withholding 4383.

The job "local qualification record matches the files" of the [replay workflow](../../../.github/workflows/migration-crosswalk.yml) runs the preflight whenever a migration or a rollback file changes on the branches that it watches. Nothing runs `test_reliability.py` or `concurrency.mjs` by itself. They need the installed API packages: run them by hand after a change to this folder.

The concurrency check uses the Supabase SDK with a simulated transport for six operations. It checks one ledger probe per burst, refusal of malformed or missing evidence, recovery after transient failures and isolation between features. The measurements include injected delays. They cannot establish service throughput.

## Reproduce the rollback rehearsal package offline

```sh
umask 077
scratch=$(mktemp -d)
node --import ./artifacts/api-server/node_modules/tsx/dist/esm/index.mjs "$q/chain.mjs" |
  python3 -B "$q/pack.py" "$scratch/package"
```

Generation requires the reviewed chain digest. It collects the baseline and 868 ordered migration inputs ending at 4399. A private schema holds empty structures and checksummed SQL fragments so the final transaction uses fewer locks. Three enum labels appear in the baseline to allow their use inside the transaction. Preparation and fragment storage commit private scratch objects. The replay renames schemas inside a transaction, checks four direct-access boundaries, then rolls back. Cleanup uses explicit names and RESTRICT. The local storage shim is only for empty synthetic PostgreSQL fixtures.

The package contains no remote runner. Its only approved hosted context was the confirmed empty, isolated disposable project. The recorded rehearsal restored that project and removed the scratch objects. It does not establish seed-dependent behavior, external sign-in, a persistent schema for the five protected tests or the release upgrade path. No shared CI, beta or production use is authorized.

## Build a private report

Use the matching revision of the private evidence directories. The original report for `eaafb3ef90` belongs to that checkout. The evidence directories stay outside Git. The audit directory holds the requirements register, impact list, handoff and original inventory. The lab directory holds reviewed input hashes, generated package, database comparison and test logs. Supply a new output directory. The optional result files are filled copies of the 60-row handoff.

```sh
python3 -B "$q/readiness.py" --audit "$audit" --lab "$lab" \
  --inventory "$inventory" --out "$new_output" --results "$owner_results"
```

The report separates the baseline revision from the inspected revision. It groups duplicate results by requirement and flags incomplete or conflicting submissions. A check failure returns a nonzero exit code. A successful report still leaves the release on hold. Only reviewed acceptance decisions change the verified count. Draft differences compare file hashes in two inventories and cannot show work outside the sampled checkouts.
