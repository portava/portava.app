# Somebody who was banned and comes back

**Suggestion:** Decide later about limits in Rent a Buddy. Until then they end with the account, as today.

**Why:** For people who were banned the owner decided on 25 December 2026: they are recognised for two years and begin with a lower trust score (docs/qualification/returning-after-ban/README.md). It is built and switched off until a lawyer has agreed. A limit in Rent a Buddy is not a ban, and nobody has decided about it.

1 table: 1 waits for the owner. **Waits for an answer of the owner first.**

[All groups](../proposals.md). Digest `b8c7d22574fef6c0c5a55ee07df6a330abc12767d9b106de7cbdf25e48a20d6a`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `rent_buddy_user_limits`

Waits for the owner. One of the 312 undecided tables.

- **Holds:** Who may not book, offer or pay cash in Rent a Buddy, and why
- **Why:** A limit protects other people. Today it goes with the account, so somebody could delete the account and start again without it.
- **Who else notices:** Travellers and Buddies whom the limit protects.
- **A lawyer has to confirm:** Whether a limit may delay a deletion, and whether the sign that is meant for banned people may be used for a smaller measure as well.
- **Not certain:** The same question covers a suspended Buddy page and a refused application, so one answer should settle all of them. The bans of the whole app are decided since 25 December 2026. The proposal for the restrictions of the whole app (trust_restrictions) says that they end with the account, which is answer 1.
- **Shown by:** measured: user_id gone, created_by_admin_id unnamed. Set by staff at src/routes/rentABuddy.ts:7202, 7260, 10389 and src/routes/rentABuddyMarketplace.ts:3056, 3078, and by the automatic text check at src/routes/rentABuddy.ts:253. Read before a booking (src/routes/rentABuddy.ts:642, src/routes/rentABuddyMarketplace.ts:1844). Keeping the row would protect nobody: a new account has a new number. Bans and restrictions wait for the owner (docs/qualification/claude-erasure-reconciliation/README.md:148). The question: what happens to a limit when the person deletes the account? The answers: 1. It goes, as today. 2. The deletion waits until staff have looked at the case. 3. The limit is applied again when the person signs up again, by the same sign as for banned people (src/services/moderation/returningAccounts.ts), which is for bans only so far.
