/** What has to be confirmed by somebody outside this code before a feature may be switched on, for each of the five
 * countries. From the owner's planning brief of 26 December 2026; `pages` are its pages, `questions` the twelve questions.
 *
 * THIS IS A LIST OF WHAT IS MISSING. There is deliberately no field that says "approved": code cannot approve anything.
 * The proof is a row in the database that only the owner of the database can write (market_activation.sql), and until every
 * line of a feature has one, the database refuses to turn its switch on.
 *
 * market_activation.sql carries the same list. fiveMarketsRegister.test.ts fails when the two differ. */
import { MARKETS, type Market } from './markets.js';

export const FEATURES = ['returning_review', 'safety_review', 'retention', 'account_deletion', 'privacy_requests', 'child_safety', 'payments'] as const;
export type Feature = (typeof FEATURES)[number];
/** Who has to confirm it. `operations`: somebody of the team, for example that a desk is staffed. */
export const CONFIRMED_BY = ['legal', 'provider', 'registration', 'operations'] as const;
export type ConfirmedBy = (typeof CONFIRMED_BY)[number];
export type Question = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
export interface Requirement {
  readonly id: string;
  readonly markets: readonly Market[];
  readonly features: readonly Feature[];
  readonly by: ConfirmedBy;
  readonly questions: readonly Question[];
  readonly pages: readonly number[];
  readonly what: string;
}

/** The switch of each feature. `account_deletion` has none here: its switch is ACCOUNT_DELETION_ENABLED on the server, and
 * a deletion asks the database for this list as well. Payments have more locks of their own (services/payments). */
export const FEATURE_FLAG: Readonly<Record<Feature, string | null>> = Object.freeze({
  returning_review: 'ban_return_enabled',
  safety_review: 'safety_review_enabled',
  retention: 'retention_execution_enabled',
  account_deletion: null,
  privacy_requests: 'privacy_requests_enabled',
  child_safety: 'child_safety_desk_enabled',
  payments: 'five_market_payments_enabled',
});

const all = MARKETS;
const one = (id: string, markets: readonly Market[], features: readonly Feature[], by: ConfirmedBy, questions: readonly Question[], pages: readonly number[], what: string): Requirement =>
  Object.freeze({ id, markets, features, by, questions, pages, what });

export const REQUIREMENTS: readonly Requirement[] = Object.freeze([
  // ── Everybody ──────────────────────────────────────────────────────────────
  one('matching_legal_basis', all, ['returning_review'], 'legal', [1, 3], [2, 3], 'The legal basis for comparing contact details with earlier bans, also for people who do not match.'),
  one('matching_impact_assessment', all, ['returning_review'], 'legal', [1, 6], [2, 3], 'A written privacy impact assessment before first use: need, whose data, flows between countries, errors, alternatives, appeals, end dates.'),
  one('matching_periods', all, ['returning_review'], 'legal', [2], [2], 'The pilot periods of 90 days, one year and two years from the confirmed decision. They are design proposals and stand in no law.'),
  one('older_bans', all, ['returning_review'], 'legal', [5], [2], 'How older bans may be taken over one by one, with their notice, authority, evidence and original clock.'),
  one('privacy_notice', all, ['returning_review', 'safety_review', 'privacy_requests', 'account_deletion'], 'legal', [6], [5], 'The privacy notice in the language of the country, reviewed and published before the data is collected.'),
  one('reviewers_trained', all, ['returning_review', 'safety_review'], 'operations', [3, 4], [2, 3], 'Reviewers who see the evidence, know that numbers and addresses change hands, and may reverse a result.'),
  one('review_desk_staffed', all, ['safety_review'], 'operations', [4], [2], 'Somebody looks within 24 hours and decides within 72, every day, and a second person is there for appeals.'),
  one('restriction_notice', all, ['safety_review'], 'legal', [4], [2, 3], 'The words of a restriction and of its appeal, and the stricter deadline of the country if it has one.'),
  one('retention_schedule', all, ['retention'], 'legal', [7, 9, 12], [4, 5], 'Which record of which company falls under which period, and from which day it counts.'),
  one('backups_expire', all, ['retention', 'account_deletion'], 'operations', [9], [5], 'How long backups live, and a rehearsed restore after which the deletions are made again.'),
  one('deletion_scope', all, ['account_deletion'], 'legal', [9, 11], [5], 'What may stay after a deletion, for what reason and for how long, and what the person is told about it.'),
  one('request_deadlines', all, ['privacy_requests', 'account_deletion'], 'legal', [6, 11], [5], 'The deadlines for requests about personal data, and when one may be extended.'),
  one('request_desk_staffed', all, ['privacy_requests'], 'operations', [6, 11], [5], 'Somebody answers requests about personal data within the deadlines.'),
  one('incident_scope', all, ['child_safety', 'account_deletion'], 'legal', [10], [6], 'Which duties to block, report and preserve apply to the company for an incident with this country, and how evidence may cross a border.'),
  one('incident_desk_trained', all, ['child_safety', 'account_deletion'], 'operations', [10], [6], 'Trained staff who are reached at once, and the current contacts of the authorities.'),
  one('provider_agreement', all, ['payments'], 'provider', [7, 8], [1], 'A signed agreement and a written approval for this country: account type, who owns the money before the payout, verification, delays, refunds, chargebacks, reserves, conversion and fees.'),
  one('seller_and_licence', all, ['payments'], 'legal', [8], [1], 'Who legally sells the service, whether a local company or a licence is needed, and who owns the money.'),
  one('service_tax', all, ['payments'], 'legal', [7, 8], [1, 4], 'Who withholds, reports and pays which tax for a Buddy in this country.'),

  // ── United States ──────────────────────────────────────────────────────────
  one('us_ccpa_scope', ['US'], ['returning_review', 'privacy_requests'], 'legal', [1, 6], [3, 5], 'Whether the California privacy law covers the company, and the security exception for the matching.'),
  one('us_automated_decisions_2027', ['US'], ['returning_review', 'safety_review'], 'legal', [3, 4], [3], 'The California rules on automated decisions about work or earnings from 1 January 2027.'),
  one('us_other_states', ['US'], ['returning_review', 'privacy_requests', 'payments'], 'legal', [6, 8], [3, 4], 'The other states of the United States, each on its own.'),
  one('us_cybertipline', ['US'], ['child_safety', 'account_deletion'], 'registration', [10], [6], 'The provider account at the CyberTipline of NCMEC.'),
  one('us_ab1946', ['US'], ['child_safety'], 'legal', [10], [6], 'Whether California AB 1946 covers the company from 1 January 2027.'),
  one('us_1099k_filer', ['US'], ['payments', 'retention'], 'legal', [8], [4], 'Who files form 1099-K or 1099-NEC, from the contract and the way the money goes.'),
  // ── Vietnam ────────────────────────────────────────────────────────────────
  one('vn_consent_or_article_19', ['VN'], ['returning_review'], 'legal', [1], [3], 'Specific provable consent, or the exact exception of Article 19 with its oversight.'),
  one('vn_processing_dossier', ['VN'], ['returning_review', 'privacy_requests'], 'registration', [6], [3], 'The assessment of the processing, filed within 60 days of the first processing, also for what runs already.'),
  one('vn_transfer_dossier', ['VN'], ['returning_review', 'privacy_requests'], 'registration', [6], [3], 'The assessment of the transfer abroad, with a clock of its own.'),
  one('vn_algorithm_notice', ['VN'], ['returning_review'], 'legal', [3], [3], 'Notice, explanation and a way out for fixed rules under Article 10(3) of Decree 356.'),
  one('vn_reported_messages', ['VN'], ['safety_review'], 'legal', [4, 9], [3], 'The authority for reading a reported private message.'),
  one('vn_log_rules', ['VN'], ['retention'], 'legal', [9], [5], 'The system logs that must stay for 12 months, and whether they must stay in the country.'),
  one('vn_incident_contact', ['VN'], ['child_safety'], 'registration', [10], [6], 'The contact at the cybersecurity force of the Ministry of Public Security.'),
  one('vn_individual_payouts', ['VN'], ['payments'], 'provider', [8], [1], 'That a single adult can be onboarded and paid through NAPAS.'),
  one('vn_guide_card', ['VN'], ['payments'], 'legal', [8], [1], 'The guide card and the rules about who may engage a guide.'),
  // ── Japan ──────────────────────────────────────────────────────────────────
  one('jp_purpose_at_signup', ['JP'], ['returning_review'], 'legal', [1, 6], [3], 'Matching and its consequences stated as a purpose at sign-up, and whether data collected before may be used.'),
  one('jp_sensitive_data', ['JP'], ['returning_review', 'safety_review'], 'legal', [1], [3], 'Consent before criminal records or the status of a victim are taken in, or the exact exception.'),
  one('jp_incident_contact', ['JP'], ['child_safety'], 'registration', [10], [6], 'The contact at the police for an incident that is not public.'),
  one('jp_payout_registration', ['JP'], ['payments'], 'provider', [8], [1], 'The registration before payouts through Zengin.'),
  // ── Philippines ────────────────────────────────────────────────────────────
  one('ph_npc_registration', ['PH'], ['returning_review', 'privacy_requests'], 'registration', [6], [3], 'The data protection officer and the profiling and automated systems registered with the National Privacy Commission.'),
  one('ph_sensitive_data', ['PH'], ['returning_review', 'safety_review'], 'legal', [1], [3], 'A separate condition for sensitive information, for example about proceedings for an offence.'),
  one('ph_automated_consent', ['PH'], ['returning_review', 'safety_review'], 'legal', [3], [3], 'Consent for decisions that only a machine makes, under section 18 of Circular 2023-04. The app makes none.'),
  one('ph_pia_2026', ['PH'], ['returning_review', 'payments'], 'legal', [6], [3], 'The assessment under the circular of 2026, before first use.'),
  one('ph_log_rules', ['PH'], ['retention'], 'legal', [9], [5], 'The six months for subscriber and traffic information, and extensions.'),
  one('ph_incident_contacts', ['PH'], ['child_safety'], 'registration', [10], [6], 'The contacts at the Office of Cybercrime, the NCC-OSAEC-CSAEM, DICT and NTC.'),
  one('ph_merchant_checks', ['PH'], ['payments'], 'legal', [8], [1, 4], 'Registration of merchants and what a platform has to withhold.'),
  // ── Thailand ───────────────────────────────────────────────────────────────
  one('th_legitimate_interest', ['TH'], ['returning_review'], 'legal', [1], [3], 'The written balance of interests under section 24(5), and how an objection is handled.'),
  one('th_section_26', ['TH'], ['returning_review', 'safety_review'], 'legal', [1], [3], 'Criminal records and sexual behaviour under section 26.'),
  one('th_platform_rules', ['TH'], ['safety_review'], 'legal', [4], [3], 'Whether clauses 12 to 14 of the platform rules apply: reasons by the time of a suspension, an internal complaint, 30 days before an account ends.'),
  one('th_log_rules', ['TH'], ['retention'], 'legal', [9], [5], 'The 90 days for traffic data, identifying data after the end of the service, and orders up to two years.'),
  one('th_incident_contact', ['TH'], ['child_safety'], 'registration', [10], [6], 'The competent officials for a report under section 41.'),
  one('th_individual_payouts', ['TH'], ['payments'], 'provider', [8], [1], 'That a single adult can be paid through PromptPay, and the limits.'),
  one('th_guides_nationals_only', ['TH'], ['payments'], 'legal', [8], [1], 'Tour guiding is reserved for Thai nationals. Which service counts as guiding, whatever the app calls it.'),
]);

export const requirementsOf = (feature: Feature, market?: Market): Requirement[] => REQUIREMENTS.filter(each => each.features.includes(feature) && (!market || each.markets.includes(market)));
/** One line for each requirement, feature and country, as the database keeps them. */
export const requirementLines = (): string[] => REQUIREMENTS.flatMap(({ id, by, features, markets }) => features.flatMap(feature => markets.map(market => `${id}|${feature}|${market}|${by}`))).sort();
