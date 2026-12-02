# Discovery owner decisions · December 2, 2026

Rumazi LLC supplied all 28 decisions in the Discovery owner checklist. The numbered entries below preserve the owner’s wording, including the distinction between launch, conditional collection and future pilots. The named industry examples are references supplied by the owner.

## Effective scope

- Local and beta work may proceed. Payments stay in test mode and layover routing has a $0 budget. Live activation requires a separate decision after the specified evidence.
- Organic Discovery launches with zero sponsored placements. The sole launch revenue stream is the Buddy commission. Launch cash shares for Trail builders, creators, recommenders and Local Experts are zero.
- Anti-abuse ranking, place dwell and Trail-open collection remain off under the conditions below. The proposed raw-data and financial-record periods still require privacy or legal review. The existing minimum of 15 distinct travelers per disclosure window and protected-zone suppression apply.
- Trails preserve the original audience. Tagging uses the relationship rules below. Invisible travelers are excluded from people search on the server, including literal and alternate spellings.
- Each numbered decision establishes a product rule. Its implementation, environment permissions and acceptance evidence are tracked independently in the [correction roadmap](../discovery/architecture-correction-roadmap.md) and [Discovery census](../architecture/census-discovery.md).

## Discovery, privacy, and media

1. Anti-abuse ranking. Keep it off pending approval of the notice, terms, and lawful basis. After approval, use save timing, account-age bands, and follow relationships together to detect coordinated engagement. Use an open manipulation review to trigger human review or a documented, time-limited hold. Require corroborating evidence for lasting downranking. Meta publicly uses behavioral signals to combat coordinated activity and fake engagement. Meta’s integrity policy · Facebook’s fake-engagement enforcement

2. Trend history. Keep 30 rolling days of daily place and neighborhood trend results. Store aggregate counts without account IDs and suppress results based on too few travelers. X prioritizes emerging local trends, and Google Trends suppresses low-volume results. X Trends · Google Trends data

3. Trail records. Keep exposure counts for 31 days from display, resolved suggestions for 90 days from resolution, and administrator audit records for 12 months from the action, subject to documented legal holds. Limit audit records to the actor, action, affected record, time, reason, and outcome. Restrict access to staff who need it. Google Cloud audit records · ICO retention guidance

4. Ranking debug records. Keep account-linked sampling off by default. Allow up to 24 hours of capture per approved incident, with automatic deletion seven days after capture. Give read-only, logged access to the named ranking engineer and an authorized privacy or security reviewer as needed. Start with masked data and end access when the incident closes or the grant expires, whichever comes first. TikTok data access controls · Google Cloud privileged access

5. Raw traveler activity. Keep the 30-day maximum from the event, pending privacy and legal approval. Collect only the fields needed for recommendations. Apply the same deadline to identifiable copies and derived records. Keep anonymized totals only where they serve a defined purpose. TikTok’s usage-data and retention notice · ICO retention guidance

6. Time spent viewing places. Keep collection off. If revisited, use a separate, default-off opt-in with approved wording shown before collection. Use broad duration bands for recommendations, keep them for up to 30 days, and let travelers turn collection off and clear their history. TikTok uses watch time for ranking, which is a precedent for the signal itself. TikTok recommendation signals

7. Trail opens. Yes, after privacy approval and only with a separate, default-off opt-in. Record intentional opens by signed-in travelers using the Trail ID and time, expire them after 30 days, and let travelers pause or clear the history. Browsing should work with the setting off. Suggested notice. “If you turn this on, Rumazi remembers which Trails you open for up to 30 days to improve your recommendations. You can pause or clear this history in Privacy Settings.” YouTube history controls

8. Media editing permissions. Make width, height, and duration server-written fields derived from the uploaded asset. Let clients edit approved descriptive fields such as captions and alt text. Enforce the same API and database permissions in every environment. YouTube similarly exposes processed media properties separately from editable fields. YouTube media properties · YouTube editable fields

## Visibility, tags and name search

9. **Private content in Trails.** Keep the current restrictions. Exclude friends-only, invite-only, circle-only, and trip-only content, as well as drafts, cancelled items, and other travelers’ route plans. If Rumazi adds Trail sharing later, require the author to opt in and honor the original audience restrictions.

10. **Who can tag someone.** Interacted should mean the person being tagged follows the tagger, or both people have sent messages in a direct conversation. Friends only should mean a mutual follow. A shared circle alone grants no tagging permission.

11. **Existing tags.** Switching to Nobody should block new tags and immediately hide existing tags wherever Rumazi displays them. Keep the underlying tag records private so the traveler can review or remove individual tags. Tell users both effects in the setting.

12. **Invisible mode.** Hide people in Invisible mode from Discovery people search, including exact-name matches, autocomplete, and alternate spellings. Apply the rule on the server so every Discovery search uses it.

13. **Name spelling.** Match ß with ss, æ with ae, and œ with oe in people search. Keep the spelling the traveler chose on their profile, rank exact matches first, and apply the same visibility rules to every match.

The owner supplied these references for decisions 9–13. The two-way message rule and the app-wide effect of Nobody are Rumazi policy choices. [Google Maps lists](https://support.google.com/maps/answer/7280933?hl=en) · [Instagram tagging controls](https://www.meta.com/safety/topics/safety-basics/tools/wellbeing/) · [Meta tag controls](https://www.meta.com/safety/topics/safety-basics/tools/privacy/) · [Snapchat Find Friends](https://help.snapchat.com/hc/en-us/articles/35382503314580-What-is-Find-Friends) · [PostgreSQL search rules](https://github.com/postgres/postgres/blob/master/contrib/unaccent/unaccent.rules)

## Creator earnings and payouts

14. Creator rates. Keep the 10% Buddy commission on the booking service subtotal, excluding taxes and tips. Set launch cash shares at 0% for Trail builders, creators, recommenders, and Local Experts. For a later booking-referral pilot, pay the eligible Trail builder, creator, or recommender 20% of Rumazi’s commission after refunds, equivalent to 2% of the eligible subtotal at the current fee. A designated finance owner should publish rates after approval by a second authorized person. Publish effective dates and lock the rate when a booking is made. Expedia creator commissions · YouTube program-specific revenue shares

15. Multiple contributors. Defer multi-party splits. In the referral pilot, credit one eligible recipient per booking, using the traveler’s most recent qualifying booking-link tap for the listing. Exclude self-referrals. Expedia creator attribution · TikTok Shop affiliate attribution

16. Credit window. Give the traveler seven days from the qualifying tap to make the booking. A view, save, or trip add alone earns no credit. The visit itself can happen later. This follows Expedia’s published booking window. Expedia’s seven-day window

17. Verified booking. Require processor-confirmed payment capture and verified service completion. A traveler confirmation can satisfy the completion requirement. Keep payout pending during the applicable refund hold and any open dispute. Expedia payments for completed bookings · TikTok Shop commission settlement

18. Creator payout eligibility. For an invite-only pilot, require age 18+, an account open for 30 days, a supported country, one approved Trail or three accepted contributions, good standing, and cleared fraud and compliance checks. Require identity, tax, and payout verification before payment. Set no follower minimum. Show creators the eligibility checklist, status, general reason for a hold, next steps, and appeal route. Keep fraud-detection signals internal. YouTube Partner Program eligibility · TikTok Shop creator eligibility

19. Creator payout provider. Choose Stripe Connect with Stripe-hosted onboarding for a separately approved live pilot. Recipients must provide legal identity, a supported payout destination, and any required residency, tax, business, or beneficial-ownership information. The existing Stripe approval covers Buddy sandbox testing. Stripe verification requirements · Stripe-hosted onboarding

20. Earnings and refunds. Make the Buddy booking service the only system that posts earnings and reversals. It verifies completion and uses authenticated processor events for capture and refunds. Enforce one earning per booking, one reversal per successful processor refund ID, and deduplicate webhook deliveries by event ID. Append partial reversals against the original earning. A single booking can have several valid partial refunds. Stripe webhook deduplication · Stripe refunds

## Sponsorship, marketplace revenue, and rollout

21. Sponsored placements. Launch with zero sponsored Discovery placements. If approved later, label each placement Ad upfront, show the advertiser, and choose eligible ads by destination or query relevance. Cap them at one per ten results, with the first slot reserved for an organic result. That cap is a Rumazi proposal. TikTok Promote terms · FTC native advertising guidance

22. Revenue and traveler value. Launch with one revenue stream, the agreed Buddy commission. The qualifying outcome is a traveler receiving the booked service on a captured payment. Show the full price before checkout and reverse the commission proportionally on refunds. Your list marks both revenue and sponsorship as unbuilt. Airbnb experience fees · Airbnb payments terms

23. Local Expert rewards. Give noncash recognition once an independent traveler confirms the factual contribution after visiting. One confirmed contribution earns one reward. Exclude self-confirmation and keep rewards independent of ratings or whether feedback is positive. Google Local Guides points · Google Maps contribution policy

24. Rounding. Calculate in the currency’s smallest unit. Round the Buddy commission down so Rumazi stays within the published 10%, and give the host the remaining service subtotal. For a future creator split, round the creator share down within Rumazi’s commission and book any rounding remainder as a separate platform ledger entry. Reference the original split when refunding. Stripe currency units

25. Buddy search eligibility. Yes. For bookable search, require current processor-confirmed payout readiness. In Stripe Accounts v1, that means payouts_enabled = true and the capability required to receive funds is active. Also require charges_enabled = true if the host’s connected account accepts the charge. Refresh eligibility from Stripe updates, recheck at booking, and pause new bookings if the host loses eligibility. Stripe account fields · Stripe onboarding status

26. Financial records after deletion. Keep your seven-year default after fiscal year-end, subject to legal confirmation by jurisdiction and record type. Retain only required financial and tax evidence under a pseudonymous ID, restrict any identity mapping separately, and purge records on schedule unless a legal hold applies. The IRS uses different periods depending on the record and circumstances. Airbnb privacy policy · IRS retention periods

27. Layover routing. Continue free testing at $0 with usage limits and synthetic test data as a fallback. If you later approve a paid pilot, I’d choose Google Routes for ground travel time and distance between the airport and proposed stops, with a proposed $25 monthly ceiling, request limits, and an app cutoff. Review permitted display, attribution, and caching before that pilot. Google Routes billing · Google Routes policies

28. Production rollout. Keep beta and local only now. After beta review and explicit approval, start with invited adult travelers in one tested market. Release Discovery and Trails with approved data settings first. Add Buddy bookings with payout-ready hosts once capture, refund, and payout reconciliation pass. Expand only after verifying privacy controls, routing accuracy for any routing feature included, and the ability to roll back. Apple external beta groups · Google Play staged rollouts
