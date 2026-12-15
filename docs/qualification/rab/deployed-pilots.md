# RAB deployed pilot run sheet

Use one dated evidence directory per build, tier and approved environment. Pilot operators need one traveler, their source Buddy, an independently eligible destination Buddy and an observer with access to the relevant owner receipts. Record UTC offsets, pseudonymous actor IDs and redacted owner exports. Strip tokens, precise locations, identity documents, private messages and payment credentials. The collector runs offline. Each participant makes their own choices in the normal app.

Before starting, record the deploy SHA and build, market/service, study version and assignment, consent to participate, approved source publisher, central payer and payment processor readiness, permitted charge and refund limits, actual identities, operating contact and recovery procedure. Record the Operations and review policy version if the run exercises those policies. Missing prerequisites keep the applicable pilot blocked. Save real declined, skipped, unknown and failed observations against their actual outcome. Successful-path acceptance requires independent booking, provider, ledger and Trips receipts.

## Commands

From this directory, initialize with the actual environment and approval reference. The same program accepts `local` and `provider-test` for separate rehearsals. For each event, supply an envelope with `at` (ISO timestamp with offset), `ownerReceipt` (an owner reference) and `facts` (the fields below). Attach the redacted source export as the second file. Recording identical inputs twice is safe. Preserve a failed run and use a fresh directory for a new execution.

```sh
python3 pilot_evidence.py init "$RUN" --tier deployed --build "$BUILD" --environment "$PILOT_ENV" --approval "$APPROVAL"
python3 pilot_evidence.py record "$RUN" gap_consent gap_consent.json redacted-gap-consent.txt
python3 pilot_evidence.py check "$RUN" gap
python3 pilot_evidence.py check "$RUN" introduction
```

Use the same `record` command with each step name. An incomplete or contradictory packet exits nonzero. The checker verifies links, chronology, monetary facts and artifact hashes. The release owner must independently verify the origin, tenant, mode and signatures of the exports. The synthetic collector tests exercise only this checking code.

The Da Nang evidence packet also requires these fields. Use pseudonymous place and payer identifiers consistently in the redacted exports.

- The traveler records `returnPlace`. The booking records `finishPlace`. The source provides `returnRoute` with `from`, `to`, `travelSeconds`, `allowanceSeconds`, `issuedAt`, `expiresAt` and `ownerReceipt`. The full trip back must fit after service.
- The payment contains `payer`, the owner timestamp `authorizationUsedAt` and a `payerGrant` with `payer`, `acceptedBy`, `bookingId`, `termsDigest`, `currency`, `amountMinor`, `ownerReceipt`, `acceptedAt` and `expiresAt`. Record acceptance by that payer and verify validity at authorization use.
- The nomination includes `recipientMarket`, `eligibilityReceipt`, `eligibilityIssuedAt` and `eligibilityExpiresAt`. The thread records the observed `automaticPayments` count and `sharedFullItinerary` boolean.

## 1. Trips gap with a firm return

| Step | Participant action and owner evidence | Required facts |
| --- | --- | --- |
| gap_consent | Traveler opens a real gap on the Trips free-time card, previews the share fields and accepts the chosen price/terms before checkout. Preserve initial sharing consent plus final traveler price consent in the same redacted export. Use the initial consent time for ordering. | traveler, tripId, start, returnBy, termsDigest, approved, sharedFieldsReviewed, priceApprovedAt, amountMinor, currency |
| fresh_source | At the final decision, capture the viewer-scoped inventory and Trips commitment used by the positive booking proof. The exact expiry instant is closed. | termsDigest, issuedAt, expiresAt, version, nextCommitmentVersion, requiredArrival |
| provider_acceptance | The authenticated Buddy offers and accepts the reviewed fee, timed required stops, optional stops, travel time, external expenses and fallback. | buddy, accepted, termsDigest |
| booking_receipt | Traveler confirms the accepted revision. Retrieve the immutable confirmation receipt and current booking state using a fresh read. Retry with the original action key and compare the receipt. | bookingId, traveler, buddy, termsDigest, sourceVersion, nextCommitmentVersion, start, end, market, confirmed, amountMinor, currency |
| payment | Use the authorized booking payment screen. Save the actual payment quote, attempts, signed processor event and matching ledger entry. If the provider is uncertain, reread and reconcile the same attempt before any further financial action. | bookingId, currency, outcome, serviceMinor, reviewedPaymentMinor, capturedMinor, processorReceipt, ledgerTransaction |
| trip_projection | Read the confirmed Trips item. Exercise writeback replay via the authorized repair worker and reread the item and its finish. | bookingId, tripId, itemId, replayedItemId, itemCount, end |
| verified_service | At the actual meetup use the assignment-scoped verification. Record completion through the booking owner and separately capture optional goal and finish feedback, including skipped or unknown. | bookingId, traveler, buddy, verified |
| recovery_consent | On a separately authorized cancellation occurrence, preserve the original receipt. Confirm zero outbound replacement briefs before the traveler previews and authorizes the redacted replacement. Record any release/refund at its current status. | canceledBooking, traveler, approved |
| recovery_receipt | Replay the same recovery consent. Compare route, due amounts, stops and finish before any new acceptance. Preserve changed terms on a fresh review. | canceledBooking, originalReceiptPreserved, requestId, replayedRequestId, requestsCreated, sharedBeforeConsent |

Pause the run if the required arrival moves, scope becomes stale, a payment remains unknown, or a participant withdraws. Record the event and outstanding owner action. An independently verified return time and any optional feedback must not be inferred from the booking's scheduled end.

## 2. Traveler-approved next-city introduction

Start after the gap packet passes and the first outing has verified service. Capture the ordinary-browsing arm and invitation arm in the pilot denominator separately. A declined introduction is a valid trial outcome. It does not complete this acceptance path.

| Step | Participant action and owner evidence | Required facts |
| --- | --- | --- |
| introduction_request | Traveler requests the next-city introduction from the completed booking. | bookingId, traveler, requested |
| nomination | Source Buddy selects a qualified colleague in a different city. Reread scope, eligibility, blocks and messaging permissions. | introductionId, bookingId, buddy, recipient, qualified, nextCity |
| sharing_consent | Traveler previews and approves the exact brief for that named recipient. Save its redacted digest. | introductionId, traveler, recipient, briefDigest, approved |
| recipient_acceptance | Demonstrate that the recipient cannot see an unapproved brief. After approval, verify the exact digest and let the recipient explicitly accept. | introductionId, recipient, briefDigest, accepted |
| thread | Reread thread and membership receipts. Repeat acceptance and confirm one thread, zero automatic bookings, charges, rewards or review rights. Any subsequent outing starts fresh checkout. | introductionId, traveler, recipient, briefDigest, threadId, replayedThreadId, threadCount, openedBeforeConsent, automaticBookings |

Release QA signs each stage using the manifest, raw evidence and actual deployed build. Until then the deployed result is pending.
