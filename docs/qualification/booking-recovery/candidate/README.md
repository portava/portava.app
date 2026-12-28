# Paired recovery and checkout qualification

These two local candidates use the booking range reserved on December 27. They are outside the shared migration directory. Their forward and reverse SHA-256 values appear in that order in manifest.csv. The December 28 release rehearsal covers the existing 123 files only.

The first candidate, 4435, combines the paired job clock, coordinator approval cycles and Roam activity notices. It installs the notices before it classifies old jobs of unknown age. It checks the original 4429 registration and claim bodies and requires a paused, isolated booking test clone.

The second candidate, 4436, combines the six existing booking and Finance proposals under one transaction. It retains evidence of a second capture for Finance to resolve. It keeps a separate decision for an authorized price change. The earlier one-capture-per-booking prototype is incompatible with this decision.

## Operator checks

Read the stopped registration and the two native operations. A database operator can call the following function on the isolated clone with the three observed UUIDs.

```sql
SELECT public.trail_close_unused_pair(:pair_id, :buddy_operation, :roam_operation);
```

Only a stopped pair with an explicit no-effect Buddy result and unused Roam job can close. A receipt, payment, dependent replacement, open funding or missing proof leaves the pair in place. Neither the worker nor a client role can call this function. A lock conflict means a worker is still changing the record. Read it again after the worker finishes. A false result leaves the decision with the native owners. Never clear a receipt to make a pair eligible.

A successful closure retains the old identities and reason. A repeated call with the same three UUIDs is idempotent. The booker must submit a new handover. The registration needs a new Buddy hold, new delegated Roam operation, valid reviews and the same booking and stop. Existing approvals are checked again against the active coordinator. No automatic dispatch follows a closure.

## Rehearsal limits

Run bookingPairIntegration.db.test.ts with the local database suite. It uses a real PostgreSQL clone and the repository's synthetic Trips review and Buddy data. It exercises the owner functions and workers' database calls. The separate restart suite exercises API, PostgREST and database restarts on the release schema. External charges, a provider restart against this candidate, and release deployment remain outside the evidence.

Reverse 4436 before 4435. The clean-clone reversal restores the prior claim body. A pending recovery, retained decision, approval evidence or stop notice blocks the recovery rollback. Preserve the database and reconcile the evidence. Never discard a real payment or a user notice to force a rollback.
