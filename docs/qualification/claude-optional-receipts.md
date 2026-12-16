# Claude follow-up · Verify the paid visit before crediting it

December 16, 2026 · Payments · Local only · **Six reproduced failures**

Continue from `f07fa7776` on `claude/payments-funding-snapshot`. All [26 consistency tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-reader/funded-reader-claude-consistency.log) passed on that branch. Preserve the [consistency changes](claude-funding-consistency.md) and repair receipt matching in the existing [Payments owner](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts) and add permanent tests to [its suite](../../artifacts/api-server/src/test/trailFundingSnapshot.test.ts). Codex is handling Trips, the SQL review reader and the combined replay. Leave your work committed on the same local branch for integration. Do not deploy or merge.

## Reproduce

Run from your checkout of `artifacts/api-server`. The [probe](pulse-trips/verify_optional_receipts.mjs) lives in the Codex checkout. It loads the implementation and the three-stop fixture from your current directory. The client and museum issuer are local test doubles. No outside connection or real booking is needed.

```sh
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs
node --import tsx/esm --test src/test/trailFundingSnapshot.test.ts
```

At `169459c12` the unchanged control earned 60 minor units of credit and the two source changes earned zero. Six altered receipts still earned 60. The same failures reproduced on the committed consistency revision `f07fa7776` with owner file hash `bb0d55c181839177b09a242b109427347ab3796d5168d42c96695a6bf714d48f`. [Integrated log](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-reader/funded-reader-receipts02.log) · [Committed branch log](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-reader/funded-reader-claude-commit.log)

| One independent change | Observed credit | Required credit |
| --- | ---: | ---: |
| Unchanged receipt | 60 | 60 |
| Different venue | 60 | 0 |
| Missing traveler | 60 | 0 |
| Service ends one second later | 60 | 0 |
| Gross price increases by one | 60 | 0 |
| Billed total increases by one | 60 | 0 |
| Settlement processor changes | 60 | 0 |
| New source revision | 0 | 0 |
| Different source receipt | 0 | 0 |

## Repair and acceptance

1. Trace `FundingVisit`, `visitReceiptProof`, `withheldFor` and `readTrailFundingSnapshot`. Verify both native-only and payment-instruction records. The current probe holds the original locator, share, clock and review fixed. Repeating the same mismatched receipt still yields the same answer.
2. The Trips reader already passes the complete visit at runtime, including `place`, `attendees`, `duration`, `price`, `costs` and one start. Type the facts the owner needs. Compare the issuer’s terms against the reviewed visit and original allocation. Check the passenger set without relying on order. Reject duplicates, missing people, shifted timing, changed full prices, inconsistent split totals and conflicting settlement evidence. A split payer need not be a traveler. Check a legitimate two-payer case as a positive control.
3. Preserve 60 of exposure for each unresolved original line. Withhold an invalid credit or decline the comparison if the obligation cannot be established. Never mark the old obligation released or refunded solely from a discrepancy. Keep the existing source, quote, currency, payer and expiry checks. Preserve confirmed refund and release evidence.
4. Check whether the existing booking records already bind the group route quote (`route_plan_completed_quotes.command_id`, migration 4268) to the service receipt’s Trail quote (`trail_itinerary_quotes.id`, migration 4296). Report the exact binding or the missing link. Do not infer equivalence from the same place, source, amount, timestamp or coincident UUID. Coordinate any needed change to Trips or SQL with Codex.
5. Return the commit, raw before/after runs, changed query count and any remaining limitation. Require nine passing probe cases, zero unexpected operations, passing owner tests and no sensitive logging. Keep all ranking in shadow, live rescue off and RAB gates open. Codex will verify the handoff through both surfaces.

The [combined comparison](codex-completion-roadmap.md#1-tripsplan--optional-choices-and-reliable-venue-hours) uses matching synthetic quotes for funded selection and separately exercises actual local group reviews without an existing credit. A match across real independently issued quotes remains unverified.
