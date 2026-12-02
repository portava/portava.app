# Discovery ranking incident diagnostics

An approved incident authorizes sampling for a specific ranking surface and named traveler accounts. The release starts with capture off and an empty incident register. Running a ranking experiment does not authorize collection. Regular ranking stays available if incident diagnostics are unavailable.

## Open an incident

A database operator with the migration owner's privileges records an approved ticket, a new incident UUID, the affected surface and traveler IDs, the named ranking engineer, and optionally an authorized privacy or security reviewer. Read grants have separate UTC deadlines. Record who approved the incident in the referenced ticket. User, administrator, and service API credentials cannot grant or extend access.

Use bound values in the operator's SQL session. The capture deadline must fall within 24 hours of approval. Keep the grant deadlines as short as the incident requires. The database caps them at seven days after the collection deadline.

```sql
SELECT public.open_ranking_debug_incident(
  p_id => $1, p_approval_ref => $2, p_surface => $3, p_viewers => $4,
  p_capture_until => $5, p_engineer => $6, p_engineer_until => $7,
  p_reviewer => $8, p_reviewer_until => $9
);
```

Pass null for both reviewer fields when no reviewer needs access. Repeating the same approved values is safe. An overlapping active grant on the same account and surface is rejected. The operator can disable the dedicated capture flag as an emergency stop. The database checks both the flag and the approved scope on writes.

## Read and close

A named reader signs in and requests `GET /api/admin/ranking/debug-samples?incident=<incident UUID>`. Each permitted read and each refused read of an existing incident records the reader, time, outcome, and number of returned samples. Audit failure prevents the response from returning samples. Results contain the sample hour, surface, content type, ranking version, rounded score, and allowed numeric score components. Viewer, item, and session identifiers are excluded.

Close the incident as soon as the investigation ends. Closing immediately ends collection and all reads. It is safe to repeat.

```sql
SELECT public.close_ranking_debug_incident($1);
```

Samples become unreadable seven days after capture. The retention worker deletes expired rows every minute while healthy and catches up at startup. Check `rankingDebugSamplePurge` at `/healthz/schedulers` for failures. The service has no direct raw-table read or insert grant. Older unscoped samples remain inaccessible through the incident reader and are included in deletion.
