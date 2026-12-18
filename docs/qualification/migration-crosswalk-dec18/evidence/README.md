# Evidence provenance

The eight comparison CSVs are derived from [the two PostgreSQL jobs on 0d7dd44cb](https://github.com/portava/portava.app/actions/runs/50268675530). They cover 53 PR 827 files and 183 release files through 4384. The release migration files are identical at f65e455f8. The rollback scripts are different and require their own rehearsal.

Both jobs failed. The recorded CSVs were missing at the time. Their generated comparisons agreed across PostgreSQL 16 and 17 after sorting the per-table writes for migration 4053. Sorting preserves each table name and all three write counts. Replaying the comparator on the full PostgreSQL 16 artifact against the integrated release and PR 827 at 6417cb3cc reproduced all eight CSVs. Removing one row from a temporary copy of between-orders.csv made it exit 1.

The comparison captures disagreements. It does not approve deployment. In particular, between-orders.csv shows four service role grants that depend on order. Keep 4383 on hold wherever the PR 827 withdrawals apply.

The plan-only schema comparison failed separately. Tool version 1.0.10 could not process the function-dependent constraint map_telemetry_events_no_raw_location_check. The PostgreSQL 16 catalogs show the same validated expression in the clean release and all three mixed orders. No plan was produced or applied. The automated plan check remains required.
