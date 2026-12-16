# Claude follow-up · Verify the paid visit before crediting it

December 16, 2026 · Payments · Local only · **Eleven reproduced receipt mismatches**

Continue from `f07fa7776` on `claude/payments-funding-snapshot`. All [26 consistency tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-reader/funded-reader-claude-consistency.log) passed on that branch. Preserve the [consistency changes](claude-funding-consistency.md) and repair receipt matching in the existing [Payments owner](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts) and add permanent tests to [its suite](../../artifacts/api-server/src/test/trailFundingSnapshot.test.ts). Codex is handling Trips, the SQL review reader and the combined replay. Leave your work committed on the same local branch for integration. Do not deploy or merge.

## Reproduce

Run from your checkout of `artifacts/api-server`. The [probe](pulse-trips/verify_optional_receipts.mjs) lives in the Codex checkout. It loads the implementation and the three-stop fixture from your current directory. The client and museum issuer are local test doubles. No outside connection or real booking is needed.

```sh
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs --identity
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

## Additional receipt checks

The `--identity` run uses the same two travelers and 60-unit allocation. Only the issuer response changes. The nine original checks still run without the switch. Both runs include an unchanged receipt as a positive control.

| One independent change | Observed credit | Required credit |
| --- | ---: | ---: |
| Same passengers in reverse order | 60 | 60 |
| Extra duplicate passenger | 60 | 0 |
| Different second passenger | 60 | 0 |
| Inner service issuer conflicts with the issuer on the receipt | 60 | 0 |
| Second payer billed one extra unit above the entire price | 60 | 0 |
| Settlement recipient changes with the processor unchanged | 60 | 0 |
| Outer issuer, booking, native receipt, locator quote or line changes | 0 each | 0 each |
| Confirmation pending or receipt expires at the fixed clock | 0 each | 0 each |

The committed owner passed its existing 26 tests. The original replay failed six checks and the second failed five. Every case preserved 60 of exposure. No unexpected operations occurred. [Frozen branch results](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/receipt-identity/receipt-identity-committed03.log) and [reproduction notes](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/receipt-identity/README.md) include the integrated branch and a separately labeled work-in-progress run. These are local simulated receipts. They establish a selection error in shadow mode. They provide no evidence of a real charge.

## What Trips verified about quote identity

- The [group source](../../artifacts/api-server/src/migrations/4268_native_visit_selection.sql) takes `quote` from `route_plan_completed_quotes.command_id`. The [group owner](../../artifacts/api-server/src/migrations/4267_trips_group_review_owners.sql) verifies that value in the review terms. The [option reader](../../artifacts/api-server/src/migrations/4340_trip_reviewed_options.sql) forwards those terms to the planner.
- The [whole Trail owner](../../artifacts/api-server/src/migrations/4308_trail_service_destinations.sql) stores the independently issued `trail_itinerary_quotes.id`. The [service locator and observations](../../artifacts/api-server/src/migrations/4296_trail_service_payments.sql) refer to that Trail quote. The observation also records the service stop, issuer, occurrence and booking. The option reader does not bind the group review to this observation.
- The current Payments comparison checks the locator quote against the supplied visit quote. Matching synthetic identifiers demonstrate the calculation only. I found no explicit association between these two owners in the current read path. Codex owns the Trips side of this open item. Keep the original obligation intact if evidence is missing. Do not relax quote matching to compensate.

## Repair and acceptance

1. Trace `FundingVisit`, `visitReceiptProof`, `withheldFor` and `readTrailFundingSnapshot`. Verify both native-only and payment-instruction records. The current probe holds the original locator, share, clock and review fixed. Repeating the same mismatched receipt still yields the same answer.
2. The Trips reader already passes the complete visit at runtime, including `place`, `attendees`, `duration`, `price`, `costs` and one start. Type the facts the owner needs. Compare the issuer’s terms against the reviewed visit and original allocation. Check the passenger set without relying on order. Reject duplicates, missing people, shifted timing, changed full prices, inconsistent split totals and conflicting settlement evidence. A split payer need not be a traveler. Check a legitimate two-payer case as a positive control.
3. Preserve 60 of exposure for each unresolved original line. Withhold an invalid credit or decline the comparison if the obligation cannot be established. Never mark the old obligation released or refunded solely from a discrepancy. Keep the existing source, quote, currency, payer and expiry checks. Preserve confirmed refund and release evidence.
4. Preserve the two quote identities above. Report any existing authoritative association found in Payments and the exact fields Trips must supply to verify a prior booking. Do not infer equivalence from the same place, source, amount, timestamp or coincident UUID. Coordinate any needed change to Trips or SQL with Codex.
5. Return the commit, raw before/after runs, changed query count and any remaining limitation. Require all nine original and fourteen additional checks to pass, including the shared control, zero unexpected operations, passing owner tests and no sensitive logging. Keep all ranking in shadow, live rescue off and RAB gates open. Codex will verify the handoff through both surfaces.

The [combined comparison](codex-completion-roadmap.md#1-tripsplan--optional-choices-and-reliable-venue-hours) uses matching synthetic quotes for funded selection and separately exercises actual local group reviews without an existing credit. A match across real independently issued quotes remains unverified.
