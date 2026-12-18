# Resolve a Buddy payout

Apply migration 4386 before starting the new workers. Drain earlier payout workers before deployment. They can retry a dispatch whose answer was lost.

Use the owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) to find `payout_outcome_unknown`. An unanswered dispatch keeps its charges reserved. The command accepts it once the original 23-hour dispatch window closes. Signed provider events can settle it earlier.

Verify the provider's final outcome, destination, amount, currency and payout ID against the original request. If anything is uncertain, leave the reservation in place. The command records the signed-in administrator's attestation. It does not query the provider or transfer funds.

Set `RAB_API_URL` to the API base including `/api` and supply an administrator's bearer token through `RAB_ADMIN_TOKEN`. From the API server directory, run one of the following with the actual identifiers and verification reason.

```sh
src/scripts/resolve-payout <uuid> --outcome paid --reference <provider-ref> --reason "Verified paid on settlement statement, case 123"
src/scripts/resolve-payout <uuid> --outcome failed --reference <provider-ref> --reason "Provider confirmed final failure, case 456"
```

Use the provider's unique payout reference and a non-sensitive reason of 5 to 2,000 characters. The server stores the outcome, reference, reason, authenticated operator and timestamp together. A paid outcome books the existing payout once. A failed outcome releases its charges for a later plan. If settlement is interrupted, repeat the same command. A conflicting outcome or reference is refused.

The chargeback already debits the Buddy's payable account. Each plan combines eligible earnings with the signed adjustment for that party and currency. Negative adjustments recover outstanding losses and positive adjustments release previously held earnings. The amount sent cannot exceed available earnings after holds and recovery. Zero and below-minimum balances roll forward. A returned payout stops counting as paid and its chargeback remains in the journal.

Before rolling back 4344 or 4347, reconcile contradictory reports and outstanding losses, including erased payers. The 4386 rollback refuses to discard a new payout calculation, an unanswered request or a recorded resolution.

The command exits with 0 only when the API confirms the same payout ID and outcome. Exit 2 indicates invalid arguments or configuration. Exit 1 leaves the result unconfirmed. Check the stored payout before retrying. The command waits up to 30 seconds and never resends automatically.
