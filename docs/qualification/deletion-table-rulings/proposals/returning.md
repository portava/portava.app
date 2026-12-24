# Somebody who was banned and comes back

**Suggestion:** Decide later. Until then a ban ends with the account, as today.

**Why:** To recognise a banned person who signs up again, the app would have to keep something about them. That is not built, and a lawyer has to say whether it is allowed.

1 table: 1 waits for the owner. **Waits for an answer of the owner first.**

[All groups](../proposals.md). Digest `b8c7d22574fef6c0c5a55ee07df6a330abc12767d9b106de7cbdf25e48a20d6a`.

Written by `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --proposals <folder>` from `src/lib/deletion/proposals/`. Change it there, not here.

## `rent_buddy_user_limits`

Waits for the owner. One of the 312 undecided tables.

- **Holds:** Who may not book, offer or pay cash in Rent a Buddy, and why
- **Why:** A limit protects other people. Today it goes with the account, so somebody could delete the account and start again without it.
- **Who else notices:** Travellers and Buddies whom the limit protects.
- **A lawyer has to confirm:** Whether a limit may delay a deletion, and whether a sign may be kept that recognises somebody who comes back.
- **Not certain:** The same question covers a suspended Buddy page, a refused application and the bans of the whole app, so one answer should settle all of them. The proposal for the restrictions of the whole app (trust_restrictions) says that they end with the account, which is answer 1.
- **Shown by:** measured: user_id gone, created_by_admin_id unnamed. Set by staff at src/routes/rentABuddy.ts:7133, 7192, 7998 and src/routes/rentABuddyMarketplace.ts:3069, 3091, and by the automatic text check at src/routes/rentABuddy.ts:253. Read before a booking (src/routes/rentABuddy.ts:641, src/routes/rentABuddyMarketplace.ts:1857). Keeping the row would protect nobody: a new account has a new number, and no code compares the two. Bans and restrictions wait for the owner (docs/qualification/claude-erasure-reconciliation/README.md:148). The question: what happens to a limit when the person deletes the account? The answers: 1. It goes, as today. 2. The deletion waits until staff have looked at the case. 3. A sign stays that recognises the person when they sign up again; that would have to be built, and the owner has ruled out a digest of the account number (src/migrations/2140_deletion_receipt.sql:29-35).
