# Somebody who was banned signs up again

**Replaced on 26 December 2026.** On 25 December the owner decided that such an account begins with a lower trust score, and migration `4422_returning_after_ban.sql` was made for that. One day later the owner sent a planning brief for five countries and asked for it to be carried out. It says the opposite: no automatic scores of 40, 25 or 10, no limit for 90 days, no hidden penalty in a ranking. A match only starts a review by a person, and every ban has a review date and an end.

What is built now, and what is still open: [`five-markets/README.md`](../five-markets/README.md).

- The server no longer uses anything of 4422 except its switch `ban_return_enabled`, which is off. Its tables are empty everywhere, because it was never switched on.
- `safety_review.sql` (a proposal without a number) takes those tables out and brings the new ones. It refuses when 4422 holds a row.
- The code that gave the low score is gone (`services/trust/returningStart.ts`). One part of it stays, because it has nothing to do with bans: an objection to a trust event that is upheld also lifts the limit that came with it (`services/trust/undoDismissedEvent.ts`).

What the first version looked like is in the history of this file.
