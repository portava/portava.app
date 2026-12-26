/** One question of the owner's list, and the tables a yes to it covers. See types.ts. */
import type { GroupProposals } from './types.js';

export const trust: GroupProposals = { group: {
  id: 'trust', title: 'Trust score and restrictions',
  suggestion: 'The score and its history go. A restriction ends with the account, and only its kind and its dates stay.',
  why: 'Without the account there is nobody left whom they protect others from or whom they describe.',
}, tables: [
  {
    table: 'trust_admin_actions', fate: 'unname',
    steps: [
      { act: 'clear', column: 'target_user' },
    ],
    holds: "What administrators did to a person's trust score or restrictions, and why.",
    why: 'The team has to be able to show what it decided. The note stays, and your name is taken out.',
    evidence: 'measured: the row is gone when the person it is about leaves; admin_id is emptied when the administrator leaves. Written at src/services/trust/TrustAdminService.ts:34 and src/routes/trust-admin.ts:645. In the second case the administrator stands in both columns, so today the history of the trust rules goes with the administrator. target_user may not be empty today and takes the row along; it is loosened with the step. ADM-1, ADM-6, MOD-2, MOD-4, R4.',
    others: 'The team. Today the proof of what an administrator did to an account goes with that account.',
    doubt: 'The reason is typed by hand and can name the person.',
  },
  {
    table: 'trust_restrictions', fate: 'unname',
    steps: [
      { act: 'replace', column: 'user_id', empty: ['source_event_id', 'reason'] },
    ],
    holds: 'What a person may not do, such as hosting or writing, and until when.',
    why: 'The restriction ends with your account. Only the kind and the dates stay, with a random number in place of your name.',
    evidence: "measured: the row stays and user_id still names the person. A row that names a trust event stops the deletion, also when it was lifted long ago (src/services/accountDeletion/erasureHolds.ts:71); no code writes that link today (src/services/trust/TrustAdminService.ts:311). Written at src/services/trust/TrustRestrictionService.ts:110. The table has a trigger (rab_party_evidence_changed); it looks for the new number, finds nobody, and nothing else happens. Keeping the number stops nobody: a new account gets a new number, and nothing in the repository compares a new sign-up with an old account. The reason also stands in the administrators' log (trust_admin_actions). R4, MOD-2, MOD-9.",
    others: 'People who were protected by it. After a new registration nothing recognises the person.',
    lawyer: 'Whether, and for how long, the team may remember a banned person after the deletion in order to refuse a new registration.',
    doubt: 'What happens to people with an active ban or restriction is still an open question of the owner (MOD-9), and the earlier list proposed to keep the number until then. That only helps if something compares it later, and nothing does. After a yes, the entry in erasureHolds.ts has to go as well, or the deletion still stops before this step.',
  },
  {
    table: 'location_trust_events', fate: 'remove',
    steps: [
      { act: 'clear', column: 'reviewed_by' },
    ],
    holds: 'Notes that a position looked faked, and which staff member checked it.',
    why: 'Notes about your own positions go with the account. If you checked the position of somebody else as a staff member, the result stays without your name.',
    evidence: 'measured: user_id gone; reviewed_by left, it has no key; written at src/services/location/LocationSafetyService.ts:54, checked at src/routes/admin.ts:358. The notes about the person can hold the exact earlier point and a part of the IP address (src/services/location/LocationSafetyService.ts:130 and :287), and they go with the account. The same kind of column lost the name in the trust and report tables (2138). Ruling 4, MOD-11, ADM-1, and the one rule for staff names. src/lib/deletion/leftoverIds.ts:151 still says keep and has to be corrected with this. The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.',
    doubt: 'Whether records about the trust in a person outlive the account is an open question (MOD-4). For these notes nothing seems lost: without the account a doubtful position says nothing.',
  },
  {
    table: 'trust_caps', fate: 'remove', steps: [],
    holds: "Upper limits on a person's trust score after a confirmed finding.",
    why: 'The limit belongs to your trust score and goes with it.',
    evidence: 'measured: the row is gone when the person leaves; lifted_by is emptied when the administrator leaves. The database does both. The measured hold cannot happen: a limit always points to a finding about the same person (src/services/trust/TrustAdminService.ts:94, src/services/trust/TrustCapService.ts:374). Written at src/services/trust/TrustCapService.ts:40. R1, MOD-10; the open question D-39 covers it too (MOD-4). The database does it.',
    others: 'Other users: somebody with a low limit starts again without it after a new registration.',
  },
  {
    table: 'trust_events', fate: 'remove',
    steps: [
      { act: 'replace', column: 'metadata', inside: true },
    ],
    holds: "Every single event that raised or lowered a person's trust score.",
    why: 'Your trust record is about you, so it goes with your account. In the records of other people a random number takes your place.',
    evidence: 'measured: the row is gone when the person leaves; reviewed_by is emptied when the administrator leaves. NOT measured: rows about OTHER people name this person in metadata, as the other side of a chat request or a review (src/services/trust/TrustEventService.ts:296, 784, src/routes/messaging.ts:1014, 1025, src/routes/rentABuddy.ts:6638), as the guide who checked a place (src/services/hiddenGems/HiddenGemVerificationService.ts:299) or as the administrator (src/services/hiddenGems/HiddenGemModerationService.ts:156, src/services/trust/TrustEventService.ts:615). The step puts a random number there, so other people keep their points. source_id never holds the number of somebody else: every writer passes a thing or the person themselves. Written at src/services/trust/TrustEventService.ts:330. R1, R5, MOD-10; the open question D-39 covers it too (MOD-4). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.',
    others: 'Other people keep the points they got together with this person. Other users: somebody with a bad record starts as new after a new registration.',
    doubt: 'The title of an event stands in the trust record of the host and of every guest (src/routes/events.ts:5179, 5201). If the host put a name into the title, it stays in the records of the guests, as it stays with the event.',
  },
  {
    table: 'trust_reviews', fate: 'remove',
    steps: [
      { act: 'replace', column: 'metadata', inside: true },
    ],
    holds: "Checks by the team of suspicious events in a person's trust score.",
    why: 'The check is about your trust score and goes with it. In a check of somebody else a random number takes your place.',
    evidence: "measured: the row is gone when the person leaves; assigned_to and resolved_by are emptied when an administrator leaves. The measured hold cannot happen: a check always belongs to an event of the same person (src/services/trust/TrustEventService.ts:401, src/lib/trustMaintenanceScheduler.ts:559). NOT measured: a check of somebody else can name this person as the other half of a pair that raised each other's score (withUserId, src/services/trust/TrustGamingDetectionService.ts:456). The step puts a random number there. R1, R5, MOD-10; the open question D-39 covers it too (MOD-4). The rows of the person go with the account: the database does it. The steps are about traces in the rows of others.",
    others: 'The one who is left of such a pair: the check of that person stays.',
  },
  {
    table: 'blocks', fate: 'goes', steps: [],
    holds: 'Who blocked whom, and since when.',
    why: 'A block holds between two accounts. Without one of them there is nothing left to block.',
    evidence: 'measured: gone for both people (blocker_id, blocked_id). Written at src/routes/blocks.ts:46. R1, MOD-18.',
    others: 'The person who blocked. If the blocked one registers again, the block does not hold for the new account.',
  },
  {
    table: 'compass_suspension_requests', fate: 'goes', steps: [],
    holds: 'Automatic requests to staff to check whether an account should be suspended.',
    why: 'Without the account there is nothing left to suspend.',
    evidence: 'measured: user_id gone. Written at src/compass/CompassAbuseDefenseEngine.ts:405 after a severe pattern, with a fixed word as the reason. The warning behind it is a record of its own. Keeping the request would not help, because nothing compares a new account with an old one. Ruling 1.',
    doubt: 'Nobody sees these requests today: no screen and no code reads them. Whether an open one should hold a deletion until somebody has looked is the same open question as for reports (MOD-8).',
  },
  {
    table: 'compass_visibility_cooldowns', fate: 'goes', steps: [],
    holds: 'Until when somebody is shown less often, and why.',
    why: 'It only works while the account exists. It goes with the account.',
    evidence: 'measured: author_id gone. Written at src/compass/CompassFairExposureEngine.ts:112 and :254, and after a suspicious pattern for up to a year at src/compass/CompassAbuseDefenseEngine.ts:368. Keeping it would not help, because nothing compares a new account with an old one. It ends by its date, and no job deletes it. Ruling 1, no statement of its own (COM-9).',
  },
  {
    table: 'trust_profiles', fate: 'goes', steps: [],
    holds: "A person's trust score by area, and the level that others see.",
    why: 'The score is about you alone, so it goes with your account.',
    evidence: 'measured: the row is gone. Worked out at src/services/trust/TrustScoreService.ts:670. R1, MOD-10; the open question D-39 covers it too (MOD-4).',
    others: 'Other users: somebody with a bad score starts as a new traveller after a new registration.',
  },
  {
    table: 'user_interaction_cooldowns', fate: 'goes', steps: [],
    holds: 'Pauses after a block, report or refusal, before somebody may ask again.',
    why: 'A pause holds between two accounts. Without one of them it has no effect.',
    evidence: 'measured: gone for both people (user_id, target_user_id). Written at src/routes/blocks.ts:119, src/routes/reports.ts:220, src/routes/friends.ts:312, src/routes/requests.ts:387, src/lib/circleStanding.ts:101 and, for trip invitations, by database functions (src/migrations/4325_trip_invitation_responses.sql:54, src/migrations/4326_trip_legacy_invitation_response.sql:58). R1, MOD-18.',
    others: 'The person it protects. If the other one registers again, the pause does not hold for the new account.',
  },
  {
    table: 'user_mutes', fate: 'goes', steps: [],
    holds: 'Whom a person muted, and for what.',
    why: 'It is a setting between two accounts. Without one of them it has no effect.',
    evidence: 'measured: gone for both people (muter_id, muted_id). Written at src/routes/mutes.ts:86. R1, MOD-18.',
  },
  {
    table: 'user_restrictions', fate: 'goes', steps: [],
    holds: 'Whom a person quietly limited, so that messages arrive as requests.',
    why: 'It is a setting between two accounts. Without one of them it has no effect.',
    evidence: 'measured: gone for both people (restrictor_id, restricted_id). Written at src/routes/restrict.ts:55 and, automatically after a serious report, at src/routes/reports.ts:206. The number of that report stands in options and goes with the row. R1, MOD-18.',
    others: 'The person it protects. If the limited one registers again, it does not hold for the new account.',
  },
  {
    table: 'user_trust_scores', fate: 'goes', steps: [],
    holds: 'An old single trust score per person, which no code uses.',
    why: 'The score is about you alone, so it goes with your account.',
    evidence: 'measured: the row is gone. No code writes or reads it (src/migrations/3504_client_table_privilege_boundary.sql:323). R1, MOD-4.',
  },
] };
