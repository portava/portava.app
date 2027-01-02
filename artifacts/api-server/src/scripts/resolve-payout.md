# Resolve a Buddy payout

This command was replaced by [reconcile-payout](reconcile-payout.md) (migration 4394). It exits with 2 and changes nothing. Its API route answers 410 `replaced_by_reconcile_payout`.

It recorded what an administrator said about a payout. The new command reads Stripe, and the outcome is what Stripe says. Any signed-in administrator can still settle a payout once 23 hours have passed, and now needs only a reason. An outcome or a payout reference is not typed in any more.

A payout that this command closed before 4394 is listed as `payout_closed_without_proof`. Its Buddy gets no other payout until reconcile-payout has settled it.
