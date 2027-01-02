/** One question of the owner's list, and the tables a yes to it covers. See types.ts. */
import type { GroupProposals } from './types.js';

export const returning: GroupProposals = { group: {
  id: 'returning', title: 'Somebody who was banned and comes back',
  suggestion: 'Decide later about limits in Rent a Buddy. Until then they end with the account, as today.',
  why: 'For people who were banned the owner decided on 25 December 2026: they are recognised for two years and begin with a lower trust score (docs/qualification/returning-after-ban/README.md). It is built and switched off until a lawyer has agreed. A limit in Rent a Buddy is not a ban, and nobody has decided about it.',
}, tables: [
  {
    table: 'rent_buddy_user_limits', fate: 'ask', steps: [],
    holds: 'Who may not book, offer or pay cash in Rent a Buddy, and why',
    why: 'A limit protects other people. Today it goes with the account, so somebody could delete the account and start again without it.',
    evidence: 'measured: user_id gone, created_by_admin_id unnamed. Set by staff at src/routes/rentABuddy.ts:7202, 7260, 10389 and src/routes/rentABuddyMarketplace.ts:3056, 3078, and by the automatic text check at src/routes/rentABuddy.ts:253. Read before a booking (src/routes/rentABuddy.ts:642, src/routes/rentABuddyMarketplace.ts:1844). Keeping the row would protect nobody: a new account has a new number. Bans and restrictions wait for the owner (docs/qualification/claude-erasure-reconciliation/README.md:148). The question: what happens to a limit when the person deletes the account? The answers: 1. It goes, as today. 2. The deletion waits until staff have looked at the case. 3. The limit is applied again when the person signs up again, by the same sign as for banned people (src/services/moderation/returningAccounts.ts), which is for bans only so far.',
    others: 'Travellers and Buddies whom the limit protects.',
    lawyer: 'Whether a limit may delay a deletion, and whether the sign that is meant for banned people may be used for a smaller measure as well.',
    doubt: 'The same question covers a suspended Buddy page and a refused application, so one answer should settle all of them. The bans of the whole app are decided since 25 December 2026. The proposal for the restrictions of the whole app (trust_restrictions) says that they end with the account, which is answer 1.',
  },
] };
