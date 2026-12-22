# Supplementary payments in the booking rehearsal

This proposal runs only in disposable database tests. The adapter in `src/test/db/fixtures/supplementStore.ts` requires the proposed supplementary charge column. It cannot be used on the release schema. No production route or numbered migration installs the proposal.

The traveler answers the change ID and step they saw. Finance must identify the obligation for that revision, the amount still due, its currency and the captures counted. Authorization must match the quoted service amount and total. Confirmation checks the payment and authorization against the clearance before contacting the provider.

Record each capture. A duplicate stays separate until Finance records a decision. Replacement requires evidence that the entire original payment was returned. A partial loss or unsettled dispute does not qualify. Recheck the full return and Finance’s current decision before assigning a payout or charging again. If Finance withdraws its decision when a dispute reopens, the original replacement record alone cannot authorize payment even after the dispute closes again.

The supplementary capture suite uses `bookingFinanceStandIn.sql`. It exercises the proposed contract independently of the older `bookingCaptureRehearsal.sql`. Never load both capture implementations into the same schema. The suite cannot establish that the actual Finance implementation, provider events, journal entries and payout worker agree. Verify them together before release.
