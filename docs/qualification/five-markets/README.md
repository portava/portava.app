# Five planned countries: what is built, what is checked, and what is open

**Release status: NO-GO.**

United States, Vietnam, Japan, Philippines, Thailand. 26 December 2026. Everything here is switched off, and nothing was deployed. Nobody outside the project has confirmed anything: no lawyer, no payment provider, no authority. Passing tests do not change that.

The requirements come from the owner's planning brief "Payments and Data Protection" (26 December 2026, 6 pages). The owner first named another file, an implementation document. It could not be opened from here, and the brief was sent instead. **If the two differ, this report is incomplete.** The brief calls itself a planning brief and says that it establishes no legal clearance and no provider approval.

## The words

| Word | What it means here |
| --- | --- |
| Implemented | The code is written and switched off. Database changes are proposals without a number. They are installed nowhere. |
| Tested | Proven on a separate local database with invented data, and the test fails when the rule is taken out. |
| Independently verified | A second reviewer, who did not write the code and was not told what to expect, tried to break it. It looked twice. The first time it found 22 groups of faults and proved most of them. After the repairs it tried all of them again: 17 were closed, 5 partly, and it found 8 new ones. Those were repaired as well, and every repair has a test. **The last repairs were not reviewed again.** The reviewer was a program and no person, and it says nothing about the law. |
| Awaiting legal approval | A lawyer has to confirm it. How many points are open is counted in the table. |
| Awaiting provider approval | The payment provider has to confirm it in writing. |
| Blocked | It cannot be done from here: it needs an authority, a contract, staff or the real database. |
| Unverified | It was not checked, or only by hearsay. |

## The twelve questions in the five countries

Each field: how far the code is, and then who still has to confirm something. **I** implemented, **T** tested, **V** independently verified, **v** reviewed twice, with faults that were repaired afterwards. A small **i** or **t**: only in part (the notes say what is missing). **L** lawyer, **P** payment provider, **B** blocked by an authority or by our own team, each with the number of open points.

<!-- BEGIN OPEN TABLE -->
| Question | United States | Vietnam | Japan | Philippines | Thailand |
| --- | --- | --- | --- | --- | --- |
| 1. What a safety check may do | I T v · L3 | I T v · L3 | I T v · L4 | I T v · L3 | I T v · L4 |
| 2. How long a ban may be matched | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 |
| 3. No automatic lower score | I T v · L2 B1 | I T v · L2 B1 | I T v · L1 B1 | I T v · L2 B1 | I T v · L1 B1 |
| 4. Closing or restricting an account | I T v · L2 B2 | I T v · L2 B2 | I T v · L1 B2 | I T v · L1 B2 | I T v · L2 B2 |
| 5. Older bans | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 |
| 6. Privacy notice and risk assessment | i t v · L5 B1 | i t v · L3 B3 | i t v · L4 B1 | i t v · L4 B2 | i t v · L3 B1 |
| 7. Which money records to keep | i t v · L2 P1 | i t v · L2 P1 | i t v · L2 P1 | i t v · L2 P1 | i t v · L2 P1 |
| 8. Tax identity and forms | i t v · L4 P1 | i t v · L3 P2 | i t v · L2 P2 | i t v · L3 P1 | i t v · L3 P2 |
| 9. Reports, alerts and messages | i t v · L2 B1 | i t v · L4 B1 | i t v · L2 B1 | i t v · L3 B1 | i t v · L3 B1 |
| 10. Child safety | I T v · L2 B2 | I T v · L1 B2 | I T v · L1 B2 | I T v · L1 B2 | I T v · L1 B2 |
| 11. Open cases and deletion | I T v · L2 B1 | I T v · L2 B1 | I T v · L2 B1 | I T v · L2 B1 | I T v · L2 B1 |
| 12. Which employee approved a payment | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 | I T v · L1 |
<!-- END OPEN TABLE -->

No field is finished, and none can be: the register knows no word for "approved". A confirmation is a row in the database that only the owner of the database can write, with the document it came from and the day on which it runs out.

## How everything stays off

- Six switches (`ban_return_enabled`, `safety_review_enabled`, `retention_execution_enabled`, `privacy_requests_enabled`, `child_safety_desk_enabled`, `five_market_payments_enabled`) are off. With `market_activation.sql` installed the database itself refuses to turn one on, also for its owner, until every point is confirmed for all five countries **and** the owner has given a separate command for this feature.
- When a confirmation runs out or is withdrawn, or the owner says stop, the feature stops at once, although its switch still stands.
- Deleting accounts has no switch in the database. It needs `ACCOUNT_DELETION_ENABLED` on the server, which is not set, and it now asks the database for the five countries as well.
- When the database does not answer, the answer is no.
- `BAN_RETURN_KEY` and `SELLER_TAX_KEY` are not set anywhere. Without them nobody is compared and no tax number is stored.
- Live payments, payouts and tax services are as they were. This work switched none of them on, and in the five countries it adds one more lock in front of them.

## Question by question

### 1. What a safety check may do

After an email address or a phone number is confirmed, its code is compared once with the codes of active safety cases. The part that compares sees a reference, the kind of match, the end date and how urgent a look is. It sees no allegation, no evidence and no name. That somebody was compared without a match is forgotten after 30 days. Somebody who objects or withdraws a consent is not compared again. Somebody whose country is unknown, or none of the five, is not compared at all.

Open: whether this is allowed at all, in each country on its own ground. Vietnam: consent or the exact exception. Philippines, Thailand and Japan: the stricter rules for data about offences. Japan and everybody else: the notice at sign-up is a draft, and the sign-up screen does not show it yet, because an unapproved text must not be published.

### 2. How long a ban may be matched

90 days for spam, one year for repeated harm, two years for severe harm, counted from the decision. The database allows no longer period and no later start, also not when the account is deleted. A second person confirms each case with a written note, and somebody else than who proposed it looks again every six months. What once turned out to be wrong is not matched a second time. Every other ban that is in force is shown to the team for a new look after six months as well, matched or not. When a ban is lifted, an appeal is accepted or somebody was mistaken, the codes, the match and every restriction from it are gone in the same step, and not one minute later. An appeal that is still open pauses the matching.

**Decided by the owner on 26 December 2026:** the brief says that every ban gets an end date. The matching ends by itself. The ban on the account itself does not end by a timer. It stays until a person lifts it, and somebody looks at it again every six months.

Open: these periods stand in no law. The brief calls them a pilot. Whether they are needed at all has to be measured with real repeated attempts, and there are none yet.

### 3. No automatic lower score

The automatic scores of 40, 25 and 10 and the 90-day limit are taken out. Everybody starts at 50. A match changes no score, no ranking and no right. A person of the team decides, and needs corroboration and the earlier ruling. Before that the person is asked in the app and has 72 hours to answer, unless it is urgent. The database checks that they were asked: nobody can only tick a box for it, and nobody can restrict somebody with an open match without naming it. What was lifted on a second look is not decided again for 30 days, except when it is urgent.

This replaces what the owner decided on 25 December. Open: the rules on automated decisions of California (from 2027), Vietnam and the Philippines. The app makes no such decision, but a lawyer has to agree.

### 4. Closing or restricting an account

A restriction is for named features, 14 days at most, or 72 hours for the whole account in urgent cases. The person hears in the same step what, why, which facts, what a machine did, until when, a case number and a code. They can object without signing in. Somebody whose whole account is held can still read the notice and object, without the code. Somebody else than the person who decided answers, with reasons. A look is due within 24 hours and a decision within 72, and what is late is shown to the whole team. An urgent restriction is looked at by a second person within a day, also when nobody objects. A longer restriction needs another person and a reason, the person hears of it, and in all it can never be more than 90 days within half a year (the whole account: 14). Thailand: no account ends for good, and none is suspended without an end, without 30 days of notice or a named exception. The country is the one of the profile, and nobody types it.

Open: the words in Vietnamese, Japanese, Filipino and Thai were not read by anybody who speaks them. Nobody is on duty every day yet. Without that, the 24 hours are a promise that nobody keeps. The app cannot send email by itself, so somebody who cannot sign in at all does not get the code and has to write without a case number.

### 5. Older bans

One by one, never as a list. An older ban is taken only when it is still in force, classified, was told to the person, has no open or accepted appeal, and is still within its own time. It keeps its original clock. Nothing is put together again about an account that was deleted. When a ban is made shorter its case becomes shorter with it.

### 6. Privacy notice and risk assessment

There are drafts of the notice in five languages (`docs/compliance/five-markets/`), marked as drafts, with the periods that the code really has. Requests about personal data get both deadlines of the country, also while a report is open: Vietnam 2 working days and 10 to 30 days, California 10 working days and 45 days, the Philippines 30 working days, Thailand 90 days for deletion, Japan without delay (our own target is 14 days). Somebody whose account is held can ask as well. "Everything is deleted" can only be answered when the account is really gone.

Blocked: the filings with the ministry in Vietnam and the registration with the commission in the Philippines. The risk assessments themselves are not written. They need the company's facts and a lawyer.

### 7. Which money records to keep

Every record gets a rule by country, company and kind, and the longest one counts. When a day or a rule is missing, the answer is "keep". Nothing about money is ever removed by this work. The payment ledger that the app already had keeps price, fee, tip, tax, refund, payout and reversal apart.

Only in part: the rules are there and tested, but no money record in the app has been given its rule yet. Which record of which company falls under which law is the lawyer's answer. Until then nothing about money has an end date, and everything stays.

Unverified: the numbers of years were only compared with search results, because the original pages could not be opened from here. No number of the brief was contradicted. Which law covers the company at all is the lawyer's question.

### 8. Tax identity and forms

The tax number of a Buddy is stored sealed, apart from the profile, tied to this Buddy and country, never comes back in an answer, and is closed to daily work after the last payment. A corrected record keeps the earlier one, because a filed form rests on it. There is no screen for it, because the provider may have to ask for it instead. The federal threshold of form 1099-K is over $20,000 **and** over 200 payments. Before somebody can be booked, a person has checked every service they offer in that country. In Thailand guiding is for Thai nationals, and in Vietnam it needs the guide card. There every service counts as guiding until an adviser has said otherwise, whatever it is called. A country is closed however it was typed: "th" is Thailand too.

Open: everything about the provider. No proposal was asked for and nothing is signed. The payout routes (ACH, NAPAS, Zengin, InstaPay and PESONet, PromptPay) are written down as facts to be confirmed. No code sends money through them.

### 9. Reports, alerts and messages

30 days after a report was dismissed its words, places and pictures go, and after 180 days the decision goes, unless there is an appeal, a legal hold, a child safety check, or evidence with a later day of its own. This counts for both lists of reports. A legal hold names single records, a reason, an owner and an end, and is looked at every 90 days. It copies the records with their files, so the account can go on and also be deleted. What is held by a child safety check is never copied. It can never hold a whole account. Letting go needs two people, and nobody decides about records that are about themselves. Only people on a list can read a copy, and every reading is written down. What ends or is taken out is also written into the log of the server. After a backup was restored, a script (`replayAfterRestore.ts`) reads these lines, takes it out again and ends what was wrong again.

Not built: the system logs that Vietnam, Thailand and the Philippines may require (sign-in, IP address, port). The rules for them are there, but the app does not write such logs, and starting to collect them is a decision for a lawyer. Not connected: the deletion at outside companies. Not checked: how long the log of the server and the backups really live.

### 10. Child safety

An upload under suspicion is hidden and held in the same step. Nobody can remove, replace or open it: no member, no other job of the server. Its address can still be signed for ten seconds at most, and an address that was given out before works until it runs out. A report that only says "too young" hides nothing before a trained person has looked. Only a trained person can say what it is. If it was nothing, it comes back as it was, and its owner is told. Then the duties of the country appear with their time: United States without delay, with our own target of 4 hours; the Philippines 24 hours to block and three days to report; Vietnam, Japan and Thailand without delay, with our own target of 24 hours. The company is in California, so the report there is due wherever it happened. The account is not deleted before the check is finished. The evidence is moved and never copied, and stays for the longest period of all countries involved. The database counts these periods itself. When nobody knows whose account it is, the incident says so and cannot be closed.

Blocked: the account at the CyberTipline and every contact of an authority. The app sends no report by itself: a trained person files it with the authority and enters its number. Nobody is trained yet.

### 11. Open cases and deletion

An open report alone holds nothing: no deletion and no request. Only the records a reason is named for stay, and the person is told what stays, why and until when. A child safety check comes first, and only for the account it is about.

### 12. Which employee approved a payment

In every table in which somebody decides about money, the database writes down who, in which role, when, what and why, whichever program did it, also when the same person decides the same thing twice. The names behind the numbers are readable only for people on a list that the owner of the database keeps, and every reading is written down.

## What was tested, and what was not

| What | Result |
| --- | --- |
| Five new files of database tests on a separate local database, everybody in them invented | 126 of 126 pass |
| The whole list of server unit tests, 2,454 files | 52,134 pass. Three failed in that run, were repaired, and pass now |
| The new app screens | 28 of 28 pass |
| App tests that touch the changed files, and all of the app's general rules | 3,300 and 10,456 pass. Two of the rules failed at first and were repaired |
| 73 static checks of the server | 61 pass, 11 need the real database, 1 about the age of documents fails in the same way without this work |
| Deliberate breakages: one rule taken out at a time, 186 times | each one noticed by a test |
| Each country on its own | matching, notice, requests, child safety duties, bookings: all five, one by one |

Not tested, and not possible from here:

- **The numbers of the laws.** They were compared with search results on 26 December 2026. The original pages could not be opened. No number was contradicted, and several conditions were added. Weakly confirmed: the Thai limit of two years for traffic data. Not checked: Article 10(3) of Decree 356, whom Decree 333 covers, and whether Decree 174/2016 is still in force. Unclear: when AB 1946 takes effect, and whether the six months of RA 10175 are also a maximum.
- **The real database, the real provider, real phones, and the test run at GitHub.** Nothing was sent there.
- Three older database tests about deleting an account cannot be judged here. They need another copy of the database, and fail in the same way without this work.
- Nobody who speaks Vietnamese, Japanese, Filipino or Thai has read the translations.

The proposals go in together, `market_activation` first and then the others in any order. Each has a rollback, and refuses it while a restriction, a hold, a request or an incident is open.

## What is open, point by point

<!-- BEGIN OPEN LIST -->
**Lawyer**

- `matching_legal_basis` (all five; questions 1, 3): The legal basis for comparing contact details with earlier bans, also for people who do not match.
- `matching_impact_assessment` (all five; questions 1, 6): A written privacy impact assessment before first use: need, whose data, flows between countries, errors, alternatives, appeals, end dates.
- `matching_periods` (all five; question 2): The pilot periods of 90 days, one year and two years from the confirmed decision. They are design proposals and stand in no law.
- `older_bans` (all five; question 5): How older bans may be taken over one by one, with their notice, authority, evidence and original clock.
- `privacy_notice` (all five; question 6): The privacy notice in the language of the country, reviewed and published before the data is collected.
- `restriction_notice` (all five; question 4): The words of a restriction and of its appeal, and the stricter deadline of the country if it has one.
- `retention_schedule` (all five; questions 7, 9, 12): Which record of which company falls under which period, and from which day it counts.
- `deletion_scope` (all five; questions 9, 11): What may stay after a deletion, for what reason and for how long, and what the person is told about it.
- `request_deadlines` (all five; questions 6, 11): The deadlines for requests about personal data, and when one may be extended.
- `incident_scope` (all five; question 10): Which duties to block, report and preserve apply to the company for an incident with this country, and how evidence may cross a border.
- `seller_and_licence` (all five; question 8): Who legally sells the service, whether a local company or a licence is needed, and who owns the money.
- `service_tax` (all five; questions 7, 8): Who withholds, reports and pays which tax for a Buddy in this country.
- `us_ccpa_scope` (United States; questions 1, 6): Whether the California privacy law covers the company, and the security exception for the matching.
- `us_automated_decisions_2027` (United States; questions 3, 4): The California rules on automated decisions about work or earnings from 1 January 2027.
- `us_other_states` (United States; questions 6, 8): The other states of the United States, each on its own.
- `us_ab1946` (United States; question 10): Whether California AB 1946 covers the company from 1 January 2027.
- `us_1099k_filer` (United States; question 8): Who files form 1099-K or 1099-NEC, from the contract and the way the money goes.
- `vn_consent_or_article_19` (Vietnam; question 1): Specific provable consent, or the exact exception of Article 19 with its oversight.
- `vn_algorithm_notice` (Vietnam; question 3): Notice, explanation and a way out for fixed rules under Article 10(3) of Decree 356.
- `vn_reported_messages` (Vietnam; questions 4, 9): The authority for reading a reported private message.
- `vn_log_rules` (Vietnam; question 9): The system logs that must stay for 12 months, and whether they must stay in the country.
- `vn_guide_card` (Vietnam; question 8): The guide card and the rules about who may engage a guide.
- `jp_purpose_at_signup` (Japan; questions 1, 6): Matching and its consequences stated as a purpose at sign-up, and whether data collected before may be used.
- `jp_sensitive_data` (Japan; question 1): Consent before criminal records or the status of a victim are taken in, or the exact exception.
- `ph_sensitive_data` (Philippines; question 1): A separate condition for sensitive information, for example about proceedings for an offence.
- `ph_automated_consent` (Philippines; question 3): Consent for decisions that only a machine makes, under section 18 of Circular 2023-04. The app makes none.
- `ph_pia_2026` (Philippines; question 6): The assessment under the circular of 2026, before first use.
- `ph_log_rules` (Philippines; question 9): The six months for subscriber and traffic information, and extensions.
- `ph_merchant_checks` (Philippines; question 8): Registration of merchants and what a platform has to withhold.
- `th_legitimate_interest` (Thailand; question 1): The written balance of interests under section 24(5), and how an objection is handled.
- `th_section_26` (Thailand; question 1): Criminal records and sexual behaviour under section 26.
- `th_platform_rules` (Thailand; question 4): Whether clauses 12 to 14 of the platform rules apply: reasons by the time of a suspension, an internal complaint, 30 days before an account ends.
- `th_log_rules` (Thailand; question 9): The 90 days for traffic data, identifying data after the end of the service, and orders up to two years.
- `th_guides_nationals_only` (Thailand; question 8): Tour guiding is reserved for Thai nationals. Which service counts as guiding, whatever the app calls it.

**Payment provider**

- `provider_agreement` (all five; questions 7, 8): A signed agreement and a written approval for this country: account type, who owns the money before the payout, verification, delays, refunds, chargebacks, reserves, conversion and fees.
- `vn_individual_payouts` (Vietnam; question 8): That a single adult can be onboarded and paid through NAPAS.
- `jp_payout_registration` (Japan; question 8): The registration before payouts through Zengin.
- `th_individual_payouts` (Thailand; question 8): That a single adult can be paid through PromptPay, and the limits.

**Authority**

- `us_cybertipline` (United States; question 10): The provider account at the CyberTipline of NCMEC.
- `vn_processing_dossier` (Vietnam; question 6): The assessment of the processing, filed within 60 days of the first processing, also for what runs already.
- `vn_transfer_dossier` (Vietnam; question 6): The assessment of the transfer abroad, with a clock of its own.
- `vn_incident_contact` (Vietnam; question 10): The contact at the cybersecurity force of the Ministry of Public Security.
- `jp_incident_contact` (Japan; question 10): The contact at the police for an incident that is not public.
- `ph_npc_registration` (Philippines; question 6): The data protection officer and the profiling and automated systems registered with the National Privacy Commission.
- `ph_incident_contacts` (Philippines; question 10): The contacts at the Office of Cybercrime, the NCC-OSAEC-CSAEM, DICT and NTC.
- `th_incident_contact` (Thailand; question 10): The competent officials for a report under section 41.

**Our team**

- `reviewers_trained` (all five; questions 3, 4): Reviewers who see the evidence, know that numbers and addresses change hands, and may reverse a result.
- `review_desk_staffed` (all five; question 4): Somebody looks within 24 hours and decides within 72, every day, and a second person is there for appeals.
- `backups_expire` (all five; question 9): How long backups live, and a rehearsed restore after which the deletions are made again.
- `request_desk_staffed` (all five; questions 6, 11): Somebody answers requests about personal data within the deadlines.
- `incident_desk_trained` (all five; question 10): Trained staff who are reached at once, and the current contacts of the authorities.
<!-- END OPEN LIST -->

