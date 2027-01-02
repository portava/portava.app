# Held migrations: 4466 and 4505

**Neither file is on the approved list.** That list has the [160 files through 4501](../dec29-local-4501.csv) and nothing after them. A push to `main` applies every pending file of `artifacts/api-server/src/migrations` to the shared CI database, and these two would be pending. So on January 2, 2027 they left that directory with their rollbacks, without a change of a byte. No runner reads this folder. The release hold in `scripts/src/apply-migrations.ts` stays as it is.

| File | SHA-256 | What is missing without it |
| --- | --- | --- |
| [4466_discovery_osm_catalog.sql](4466_discovery_osm_catalog.sql) ([rollback](2026-12-28-4466-discovery-osm-catalog-rollback.sql)) | `25ea36829360aa400931b3de33bff857e0301019ef85790405823846f97d22a5` | The place lookup keeps no map tiles between searches. It reads the public map each time and is slower. |
| [4505_safe_return_cancel_deadline.sql](4505_safe_return_cancel_deadline.sql) ([rollback](2027-01-01-4505-safe-return-cancel-deadline-rollback.sql)) | `1ada366044adf2b5104d1ba7890b109bef61c5e46a0695d825d84e72d9790fd1` | The server refuses a late cancel of a Safe Return by its own clock. A cancel that was sent in time and then waited for the row past the end is still accepted, and nobody is told about the missed check-in. |

[What each file does](../../../migrations.md) · [Rehearsal of January 1](jan01-local-4505.md)

The tests install the files themselves, on a throwaway database: `discoveryOsmCatalog.pglite.test.ts`, `safeReturnCancelDeadline.db.test.ts` and `rollbackOrderGuards.db.test.ts`. [held.test.mjs](../held.test.mjs) holds the bytes to the rehearsal and fails when one of them returns to the chain without an approved list that names it.

## A target that already has them

A database can hold these objects or the receipt of 4505 already, because an installation there had its own decision. Leave them in place: the function `discovery-photon` uses the table of 4466, and the trigger of 4505 closes a real gap. Never run the two rollbacks there to match this tree. Without the files the planner reports such a receipt as one without a file, and with 4466 in the chain but no receipt it stops at "already exists". So a plan for such a target needs both files back in the chain first, and a decision about the receipt of 4466.

## After an approval

Move the file to `artifacts/api-server/src/migrations` and its rollback to `db/rollback`, both unchanged. Record the approved list with its checksum, as for the 160 files, and make the qualification again. Commit `fbfe211b8f` shows every place that the longer list touches. With 4466, `discovery_osm_catalog` also goes back among the known production gaps in `checkProductionDrift.ts`, until a newer snapshot has the table. A target needs its own permission, a fresh inventory, a verified backup and an idle window.
