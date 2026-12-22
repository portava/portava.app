# RAB production schema gate

The release target is Supabase production project **travel-buddy** (`ajrurzioarfkagpuxfnb`), database `postgres`, schema `public`. The production deployment record identifies the project. Both CI database workflows exclude this project from their test environments. Their credentials and fixture databases have different scopes.

## Owner capture

Run from the root of the exact candidate checkout with Python 3.10+ and PostgreSQL 17 client tools. Use the approved release auditor's password file or existing credential injection. Supply the approved project TLS root. The script pins the direct host, database and port, requires TLS hostname verification, and disables password prompts. The auditor needs metadata visibility, read access to the version/name and filename/checksum/application-time fields of both migration ledgers, flag name and enabled state, and the count of rows matching the live rescue policy code. Standard catalog access must expose function bodies, ACLs and policies. No login, grant, or policy needs to be created by the capture script.

```sh
python3 docs/qualification/rab/schema-gate/schema_gate.py capture production /private/tmp/rab-production-capture
shasum -a 256 /private/tmp/rab-production-capture/receipt.json
```

Set `PGUSER`, `PGSSLROOTCERT`, and where applicable `PGPASSFILE` in the approved release shell first. Use a new output directory. Keep the three files together. Return them through the approved release channel and confirm the receipt SHA-256. Raw catalog exports contain internal function definitions and permissions. Keep them within the release team.

## Verification

From the same candidate, using the local reference capture from the qualification run, run:

```sh
python3 docs/qualification/rab/schema-gate/schema_gate.py verify production \
  /private/tmp/rab-production-capture "$LOCAL_REFERENCE" /private/tmp/rab-target-result.json \
  --owner-receipt-sha256 "$OWNER_RECEIPT_SHA256" --collected-after "$REQUEST_UTC"
```

Set `REQUEST_UTC` to the start of the current capture request with its UTC offset. Check the owner through the release channel. A digest protects the file after handoff. The independently identified owner and TLS connection establish its provenance. Pin and retain the capture before reviewing drift. Recollect after a migration or a change to the candidate.

Collection runs in a single read-only repeatable-read transaction. The two ledgers remain separate, including serial and timestamp provider heads. Application backfills are historical inventory entries. Only application rows with actual checksums contribute to the application head. The catalog contains full function signatures, definitions, return values, ownership, effective permissions, relation and column grants, policies, indexes, triggers and dependent views. It includes the complete public name-level snapshot for the existing flag checker. Tables, routines and flags have database-generated digests. Raw traveler, Buddy, payment and consent records are outside the collection.

The verifier compares definitions and access to the locally exercised candidate, checks protected finance and review boundaries, checks live rescue has zero configured pilot rows, checks the checked-in migration record and runs the existing flag checker on the captured snapshot. A changed grant, extra overload, changed policy, or unrelated legitimate change to a scoped object can require review. A hash difference alone is insufficient authorization to apply SQL. A stale KNOWN entry must be reconciled against authenticated target evidence before refreshing the baseline. Missing evidence or an unrecognized target cannot establish a pass. A read-only comparison establishes schema equivalence at the capture time. Local behavioral tests and deployed behavior have separate evidence.

The production comparison also requires the application's exact migration receipts for its RAB calls. The offline checker reads the data in `v2MigrationContracts.ts` and verifies the SQL file hashes. A missing, backfilled, duplicate or different receipt fails the check even if the catalog looks correct. The local SQL harness has no deployment receipts. Its comparison cannot establish that a release is ready.

The inventory lists candidate API read sites. The crosswalk command enriches each row with its qualified identity, the fixture signature or column type, an owner-flow test and the catalog comparison used on the target. The companion fee-rule column, finance helpers and other dependent definitions are captured beyond the two inventories. An inventory row is a conditional requirement for the feature path that reads it. The crosswalk includes the runtime receipt filenames for each guarded operation. The original earnings column from migration 3601 retains its existing commission check and has no v2 receipt dependency. The 51 historical requirements are a subset of the 76 scan keys. The 42 RAB migration files checked by the application cover additional operations and are a separate count.

```sh
python3 docs/qualification/rab/schema-gate/schema_gate.py crosswalk "$LOCAL_REFERENCE" /private/tmp/rab-crosswalk.json
```
