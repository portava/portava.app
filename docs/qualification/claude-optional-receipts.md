# Claude follow-up · Verify the paid visit before crediting it

December 16, 2026 · Payments · Local only · **Fourteen reproduced receipt mismatches**

Continue from `d4ad299c4` or your latest descendant on `claude/payments-funding-snapshot`. All [26 consistency tests](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/funded-reader/funded-reader-claude-consistency.log) passed on that branch. Preserve your dispute and [consistency changes](claude-funding-consistency.md). Repair receipt matching in the existing [Payments owner](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts) and add permanent tests to [its suite](../../artifacts/api-server/src/test/trailFundingSnapshot.test.ts). Codex is handling Trips, the SQL review reader and the combined replay. Leave your work committed on the same local branch for integration. Do not deploy or merge.

## Reproduce

Run from your checkout of `artifacts/api-server`. The [probe](pulse-trips/verify_optional_receipts.mjs) lives in the Codex checkout. It loads the implementation and the three-stop fixture from your current directory. The client and museum issuer are local test doubles. No outside connection or real booking is needed.

```sh
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs --identity
node --import tsx/esm /Users/areyouok/build/rumazi-pr832/docs/qualification/pulse-trips/verify_optional_receipts.mjs --linked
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
- The [whole Trail owner](../../artifacts/api-server/src/migrations/4308_trail_service_destinations.sql) independently issues the booked service quote. Trips now [binds the original booking](pulse-trips/README.md#linking-a-reviewed-visit-to-its-original-booking) from the protected invoice, reviewed stop and fingerprints in [4342](../../artifacts/api-server/src/migrations/4342_trail_option_bookings.sql). It never uses the group route UUID to find a payment.
- The Payments input uses the original service quote in `visit.quote`. It now includes `visit.stop`, `visit.booking_service` and a private `visit.prior` object containing `request, version, quote, line, receipt, booking, stop, service`. The original booking terms use `terms.stop` and `terms.service`. No API or Trips SQL edit is needed to compare these fields in Payments.

## New linked receipt checks

Run the six-case `--linked` probe in addition to the existing two. The unchanged native confirmation earned 60, and a different booking ID or receipt ID earned zero. Changing **only the occurrence, service kind or booked stop** on a live owner reply still earned 60 each. All three should withhold credit. The saved booking is unchanged in these tests. [All three probe runs on the integrated owner](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/linked-options/linked-probe.log) failed six, five and three comparisons respectively. There were zero unexpected operations.

## Repair and acceptance

1. Trace `FundingVisit`, `visitReceiptProof`, `withheldFor` and `readTrailFundingSnapshot`. Verify both native-only and payment-instruction records. The current probe holds the original locator, share, clock and review fixed. Repeating the same mismatched receipt still yields the same answer.
2. The Trips reader already passes the complete visit at runtime, including `place`, `attendees`, `duration`, `price`, `costs` and one start. Type the facts the owner needs. Compare the issuer’s terms against the reviewed visit and original allocation. Check the passenger set without relying on order. Reject duplicates, missing people, shifted timing, changed full prices, inconsistent split totals and conflicting settlement evidence. A split payer need not be a traveler. Check a legitimate two-payer case as a positive control.
3. Preserve 60 of exposure for each unresolved original line. Withhold an invalid credit or decline the comparison if the obligation cannot be established. Never mark the old obligation released or refunded solely from a discrepancy. Keep the existing source, quote, currency, payer and expiry checks. Preserve confirmed refund and release evidence.
4. Verify the confirmed service and stop match the linked original, including issuer, service kind and occurrence. Check the complete locator, version, booking and native receipt against the private proof before granting any credit. Reject partial or contradictory proofs. Keep existing standalone owner inputs covered. Do not replace an independent issuer lookup with an echo of the review.
5. Return the commit, raw before/after runs, changed query count and any remaining limitation. Require all nine original checks, fourteen identity checks and six linked checks to pass, including shared controls, zero unexpected operations, passing owner tests and no sensitive logging. Keep all ranking in shadow, live rescue off and RAB gates open. Codex will verify the handoff through both surfaces.

The mounted application now links a booked group visit after a route change. Both planning surfaces retain the old obligation when the visit is omitted or approval is withdrawn. Codex will rerun this integration after your fixes. Keep live rescue off, ranking in shadow and release gates open.
