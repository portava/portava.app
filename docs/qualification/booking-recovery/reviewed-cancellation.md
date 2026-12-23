# Traveler cancellation after a booking change

Rehearsal only. The material change SQL and its inverse remain unnumbered.
No live flag or release setting changed.

The booking response carries the refund basis, change identifier and step.
The confirmation keeps that response while open. A traveler who needs manual
review sees it before deciding. An unavailable preview offers a refresh.
The cancellation function locks the booking first, checks the actor and state,
compares the displayed terms and writes once. Only an acknowledged transition
starts the normal cancellation follow-up. After a lost reply the traveler must
check the refreshed booking before retrying.

## Qualification

1. Exercise the unnumbered material change proposal and rollback in the hosted
   bookingMaterialChangePolicy suite. Verify role grants and refusal of stale
   terms, mismatched traveler, duplicate cancellation and undisclosed review.
2. Install the matching preview and cancellation functions together in the
   isolated rehearsal. Enable RAB_REVIEWED_CANCELLATION=true on every API
   worker before permitting material changes. Verify every old worker has
   drained. Older apps without the preview will need a refresh or update.
3. Confirm that an interrupted write never uses the old update path. Test a
   lost response after commit and verify downstream payment reconciliation.
4. Keep material changes disabled until those results and the Finance review
   are recorded. During rollback, stop new changes and reconcile outstanding
   decisions first. Keep reviewed cancellations enabled while any change can
   affect the refund. Honor the refusal in the SQL inverse if records remain.
