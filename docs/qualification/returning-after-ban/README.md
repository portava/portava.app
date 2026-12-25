# Somebody who was banned signs up again

On 25 December 2026 the owner decided:

> “if a banned person signs up again, based on their offence their signup profile should begin with a lower than average trust score”

and approved this way to do it. It is **built and switched off**. It stays off until a lawyer has agreed.

## What happens

The team picks what a ban is for, in the same dialog where it writes the reason.

| The ban was for | The new account begins with | Without the team? |
| --- | --- | --- |
| Spam, fake information | 40 | yes |
| Harassment, scam | 25 | yes |
| Violence, a sexual offence, harm to a child | 10, if it is let in | no: the account is closed until the team has decided |
| Something else, or a ban from before this | 25, if the team says so | no, but the account can be used meanwhile |

50 is the middle, and an ordinary new account has no score.

- **The score rises again** when things go well. For the first 90 days the safety part of it stays at the start at most. Everything else counts from the first day.
- **They are told** in the app that the account begins with a lower score, and the notice opens the form for an objection. If the team agrees with it, the start and its limit are taken back.
- **A phone number alone starts nothing**, because numbers are passed on. The team looks first. After one of the worst offences the account can meanwhile not host, send messages, or join private or nearby plans. The notice does not say why, because the ban may have been somebody else's.
- **The team** has a list under *Testing console → Back after a ban*: let in with the low score, somebody else, or ban again. A reason is needed, and nobody decides about their own account.

## What is kept, and for how long

For banned people only: a keyed code of the email address, one of the confirmed phone number, and the kind of offence. No name, no address and no number. The key is on the server (`BAN_RETURN_KEY`) and not in the database, so the table alone recognises nobody. Whoever has both can test whether a certain address was banned. For the law this is therefore still personal data.

| When | The codes |
| --- | --- |
| The ban is lifted | go within about a minute |
| The account is deleted | lose the account number at once, and go two years later |
| The account exists and is banned | stay |

This is an exception to the rule that a deletion leaves nothing that can be matched to a person (`2140_deletion_receipt.sql`). The owner made it for banned people only.

## What it cannot do

- Somebody with a new address **and** a new number is not recognised. The hidden address that Apple gives out counts as a new one. Only a check of identity papers could do that.
- It recognises nobody whose account was deleted before it was switched on.
- It takes up to about a minute after the address or the number is confirmed. The app signs up with the sign-in service directly, so the server learns of a new account only when it looks.
- An account that is closed until the team decides cannot read a notice in the app, and cannot object there: the sign-in service refuses it like every suspended account. The team has to look at that list regularly.
- If a new account is suspended for another reason at the moment it is recognised, no second hold is added. When that suspension ends the account is open, also after one of the worst offences, although the match still waits on the list.
- If the old ban turns out to be wrong after the new account was made, the low start of the new account is not taken back by itself. The person can object.
- Somebody who changes their email address later is not looked at again. Only a newly confirmed phone number is.
- If the team bans somebody a second time to name the offence, the date of that second ban counts. An account made between the two that was not looked at yet is then not recognised.

## Before it is switched on

1. A lawyer agrees: with the codes, the two years, the lower start, and closing an account until somebody has decided. Also with this, or it is built first: once an account is deleted nothing leads to its code any more, so if the ban was wrong, or the person asks for it, the team cannot delete the code before the two years are over.
2. The privacy policy says that this is kept about banned people, and for how long.
3. Migration 4422 is applied. It seeds the switch off.
4. `BAN_RETURN_KEY` is set on the server: a random text of at least 32 characters, used for nothing else. It must not be changed or lost: with another one nobody is recognised any more. If it is missing while the switch is on, `/healthz/schedulers` shows `returningAccounts` as failing, and the list of the team says so.
5. The trust engine is on (`trust_engine_enabled`). Without it a low start waits, and nobody is let in with one.
6. Somebody is responsible for the list of the team.
7. `ban_return_enabled` is turned on.

To stop it, turn the switch off. Holds, limits and scores that were made stay, and the team can lift them for each account.

## Where it is

| Part | File |
| --- | --- |
| Tables and functions | `artifacts/api-server/src/migrations/4422_returning_after_ban.sql`, and `db/rollback/2026-12-25-4422-returning-after-ban-rollback.sql` |
| Recognising, deciding, the job | `artifacts/api-server/src/services/moderation/returningAccounts.ts`, `src/lib/returningAccountsSweep.ts` |
| The score, its limit, the restrictions | `artifacts/api-server/src/services/trust/returningStart.ts` |
| The offence of a ban | `artifacts/api-server/src/lib/banOffence.ts` |
| Routes of the team | `artifacts/api-server/src/routes/returningAccounts.ts` |
| Screens | `travel-buddy-standalone/app/admin/returning-accounts.tsx`, and the ban in `user-moderation.tsx` |
| Tests | `src/test/db/returningAfterBan.db.test.ts` (35, on a real database), `src/test/returningAccounts.test.ts`, `app/admin/__tests__/ReturningAccounts.component.test.tsx` |

One thing changes although the switch is off: an objection that is upheld now also lifts the limit that came with that trust event, and the score is worked out again. Before, the limit stayed.

## Its number

It is migration 4422, with everything that the checks ask for then: what a deletion does with the three tables, the switch in the beta policy, the known gaps of production, and the counts. It is applied nowhere yet.
