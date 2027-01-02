# Rejoining a direct chat after acceptance

This is an unnumbered local proposal for #357 on top of 4352. No historical migration or runner inventory changes here.

An accept may stop after renewing its lease. If the recipient declines that unfinished request, an old worker must leave both departed members out. If the old worker rejoined them first, a decline based on the superseded lease must affect zero rows. The service command tests the accepted request, decision, lease, pair and membership history in one transaction. It locks the request and the two memberships, uses the same ordered pair lock as 4352 and advances the lease together with the memberships. The decision timestamp stays intact. Ordinary explicit opens keep their prior handling. A first insert keeps the same API and 4352 pair lock. A decline of an unfinished acceptance now takes that lock before checking whether the conversation was established in the meantime. Once the active pair exists, a stale decline updates zero rows.

## Local checks

From the repository root run `python3 docs/qualification/device-six/357/check.py` with Node 24, the API dependencies, and local PostgreSQL 17 binaries available (`PG_BIN` can select their directory). The runner creates a disposable cluster inside a private temporary directory with PostgreSQL TCP disabled. The local API and test gateway bind only to loopback. Database schemas are synthetic. The tests exercise the SQL through separate database connections, worker races through a simulated HTTP transport and route errors through in-memory fakes. They do not establish mobile or push behavior.

## Integration and rollback

Have the migration owner review the proposal and the target grants, 4352 guards, service access and schema exposure. Coordinate registration, schema cache refresh and deployment with that owner. Drain or fence legacy accept workers before allowing concurrent traffic. Those workers use a direct membership update that bypasses this command. The updated route fails closed when the command is unavailable.

For rollback, stop request writers, remove the caller dependency and use `down.sql`. It removes only the proposed objects. Keep affected accepts gated until a guarded writer is available. Prior decisions, memberships, conversations and 4352 protections remain in place.

## Cancellation and rollback safeguards

A status transition to cancelled now records the decision on the database clock, including for old status-only writers. A refusal without a reliable response time fails closed for automatic rejoin. Historical data is left intact. An operator must review undated cases before retrying an automatic rejoin. A dated earlier refusal still permits a later acceptance.

The guard check binds to the existing 4352 functions in a parsed SQL body. The standard 4352 rollback is transactional and fails with dependency error 2BP01 if attempted first. Never use CASCADE. Drain callers, gate writes, apply this proposal's down script to remove the command, guard check, decline guard and timestamp trigger, and only then reverse 4352 if required. Verify all trigger definitions, policies and grants on a disposable target before registration. The local tests use synthetic schemas and a service role with explicit privileges.
