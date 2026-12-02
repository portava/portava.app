# Local Expert recognition after a visit

An independent traveler can confirm a factual contribution through the existing Intel claim-confirmation endpoint. Migration 4048 issues one noncash credit to the original contributor when the evidence qualifies. A confirmed closure and a confirmed opening earn the same credit. [Owner decision 23](../ops/discovery-owner-decisions-20261202.md)

| Check | Behavior |
| --- | --- |
| Factual contribution | The active, unexpired claim links to its original public observation at the same visible place. Both records agree on the fact and value. The approved pilot moderation states apply. Subjective reports and commercial submissions are ineligible. |
| Visit before the agreement | The signed confirmer must have a server-issued P2, P3 or P4 audit for their own observation at the same place. The verified visit follows the factual observation and precedes the saved agreement. A client-supplied presence level by itself earns nothing. |
| Independent and consenting | The verifier checks contributor tokens across active epochs. Both travelers must have consented and still be opted in. Their account identities and visit groups must differ. |
| One award | The database rechecks the evidence, locks the consent rows and inserts an opaque receipt unique to the contribution and beneficiary. Concurrent agreements and retries produce one credit, zero QIU and zero cash. |
| Privacy and availability | The account-linked ledger contains the credit and receipt. Claim IDs, visitor IDs and raw locations stay out of it. The confirmation response exposes only success and deduplication. If the reward feature is enabled on an older database, the API saves the agreement and returns a retryable failure. |

The local signed test used separate author, visitor, second visitor and moderator accounts. It submitted and activated factual claims, saved the place, submitted synthetic positions, obtained P2 from the existing presence verifier and confirmed through the API. Two simultaneously verified visitors produced one credit. The native PostgreSQL suite covers earlier-epoch identities, sensitive database permissions, wrong-place and late evidence, missing consent and retracted claims. These results cover the local database. [Confirmation handler](../../artifacts/api-server/src/routes/intel.ts) · [Eligibility and credit transaction](../../artifacts/api-server/src/migrations/4048_local_expert_recognition.sql) · [Native PostgreSQL tests](../../artifacts/api-server/src/test/db/localExpertRecognition.db.test.ts)

A Discovery conversion still needs evidence of the exact contribution the confirming traveler was shown. The confirmation carries the claim and visit evidence. The served recommendation identifies a Discovery item. A place shared by both records or a close timestamp cannot establish which contribution the traveler saw. Linking the records requires an approved purpose, retention period and access rules.
