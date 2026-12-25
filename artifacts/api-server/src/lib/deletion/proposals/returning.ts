/** One question of the owner's list, and the tables a yes to it covers. See types.ts. */
import type { GroupProposals } from './types.js';

export const returning: GroupProposals = { group: {
  id: 'returning', title: 'Somebody who was banned and comes back',
  suggestion: 'Decide later. Until then a ban ends with the account, as today.',
  why: 'To recognise a banned person who signs up again, the app would have to keep something about them. That is not built, and a lawyer has to say whether it is allowed.',
}, tables: [
  {
    table: 'rent_buddy_user_limits', fate: 'ask', steps: [],
    holds: 'Who may not book, offer or pay cash in Rent a Buddy, and why',
    why: 'A limit protects other people. Today it goes with the account, so somebody could delete the account and start again without it.',
    evidence: 'measured: user_id gone, created_by_admin_id unnamed. Set by staff at src/routes/rentABuddy.ts:7133, 7192, 7998 and src/routes/rentABuddyMarketplace.ts:3069, 3091, and by the automatic text check at src/routes/rentABuddy.ts:253. Read before a booking (src/routes/rentABuddy.ts:641, src/routes/rentABuddyMarketplace.ts:1857). Keeping the row would protect nobody: a new account has a new number, and no code compares the two. Bans and restrictions wait for the owner (docs/qualification/claude-erasure-reconciliation/README.md:148). The question: what happens to a limit when the person deletes the account? The answers: 1. It goes, as today. 2. The deletion waits until staff have looked at the case. 3. A sign stays that recognises the person when they sign up again; that would have to be built, and the owner has ruled out a digest of the account number (src/migrations/2140_deletion_receipt.sql:29-35).',
    others: 'Travellers and Buddies whom the limit protects.',
    lawyer: 'Whether a limit may delay a deletion, and whether a sign may be kept that recognises somebody who comes back.',
    doubt: 'The same question covers a suspended Buddy page, a refused application and the bans of the whole app, so one answer should settle all of them. The proposal for the restrictions of the whole app (trust_restrictions) says that they end with the account, which is answer 1.',
  },
] };
