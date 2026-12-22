# Supplementary payments in the booking rehearsal

This proposal runs only in disposable database tests. The adapter in `src/test/db/fixtures/supplementStore.ts` requires the proposed supplementary charge column. It cannot be used on the release schema. No production route or numbered migration installs the proposal.

The traveler answers the change ID and step they saw. Finance must identify the obligation for that revision, the amount still due, its currency and the captures counted. Authorization must match the quoted service amount and total. Confirmation checks the payment and authorization against the clearance before contacting the provider.

Record each capture. A duplicate stays separate until Finance records a decision. Replacement requires evidence that the entire original payment was returned. A partial loss or unsettled dispute does not qualify. Recheck the full return and Finance’s current decision before assigning a payout or charging again. If Finance withdraws its decision when a dispute reopens, the original replacement record alone cannot authorize payment even after the dispute closes again.

The supplementary capture suite uses `bookingFinanceStandIn.sql`. It exercises the proposed contract independently of the older `bookingCaptureRehearsal.sql`. Never load both capture implementations into the same schema. The suite cannot establish that the actual Finance implementation, provider events, journal entries and payout worker agree. Verify them together before release.

The rehearsal rechecks coordinated bookings against the original payer, booking, reservation and amount. A new service price cannot exceed the amount that payer approved. A changed Trail price requires a new decision even for a reduction. The traveler can resume an interrupted bank check only after the stored clearance matches that payment.

The proposed worker pages through attempts that must end and checks the current payments for each booking. An uncertain provider result requires another pass. The worker and draft adapter still need production integration and verification alongside the actual Finance implementation.

## Rechecking the first payment

Confirmation compares the open payment with the current in-app mode, service amount and currency. It uses the latest accepted revision when available. A submitted or captured payment stays in reconciliation. An obsolete open intent must be cancelled before the payer gets a definitive refusal. If the provider cannot confirm cancellation, the response says the earlier payment is still being checked.

The proposed database guard also covers rebookings whose price is held only in the booking total. A price or mode change marks old attempts for cancellation, including those waiting on bank approval. The proposed rollback refuses while these attempts can still be collected. A payment with an earlier payout cannot serve as a replacement basis. These database protections and the cleanup adapter still need hosted verification. A booking read alone cannot serialize a concurrent booking change with capture.

## Cancellation after an imposed change

The booking proposal through a59ca8d9e preserves the full refund basis when a Buddy or the platform imposes terms on a traveler’s request and then withdraws them. The protection lasts until service starts or the traveler accepts later terms. A new cancellation record points to the original decision. Expiry at the exact start counts as service not yet begun.

A price-only step can supply a missing start time. Once the start is known, a reschedule requires a change to other terms. Each step keeps its effective start. The reply deadline may move earlier but cannot move later. A change to the booking’s local date or time invalidates prior start evidence for the old schedule.

When the local schedule leaves the start uncertain, the proposal returns `review_required` before cancellation unless the screen has already explained the review. A person must decide the outcome before money moves. The app must avoid promising a refund in this case. A no-show during that interval creates a separate service-only record for review. The public report does not contain the private review note.

The booking and rollback fixtures in `src/test/db/fixtures` are for disposable CI databases. The combined policy tests cover refusal of stale answers, shortened deadlines, the refund basis, private notes, and rollback with existing decisions. Confirm the route, traveler screens and Finance decision together before enabling this behavior.

### Rehearsal limits on replacement payments

The proposed check returns `replacement_not_whole` if any amount was refunded, is in progress, remains owed after failure or was returned outside the provider. A failed refund closed by Finance with nothing paid leaves the charge whole. The existing hold on a paid-out original remains in force.

Keep installation on hold pending Finance review of S78. A dispute win after the replacement has left may restore the original to the balance before reconciliation. Test whether a payout with no listed payments can take that balance. Also verify write-off refusal on replaced debt against the real Finance functions.
