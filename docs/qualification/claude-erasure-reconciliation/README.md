# Interrupted account deletion without a repeated erasure

Roadmap 53 and 36. Branch `claude/rc-erasure-reconciliation`. 18 December 2026. Synthetic accounts and disposable databases only. No provider contacted. Three provisional migrations: 4397, which only grants a read, 4402, which carries [two decisions of the owner](#two-decisions-of-the-owner), and 4403, which carries the [repairs after the review of the release](#repairs-after-the-review-of-the-release). 4403 is in the release since `d62ade48a`. A second review looked at it there, see [Repairs after the review of 22 December](#repairs-after-the-review-of-22-december). Its two questions are decided, and [both stop a deletion now](#two-more-reasons-to-stop). That brings 4411, also provisional: Codex assigns the final number. It was 4410 in the first commit, a number that `4410_story_publication_receipts.sql` already uses on another branch.

## Permanent deletion during rollout

Leave `ACCOUNT_DELETION_ENABLED` unset on every API instance. Drain older versions and reconcile active claims before a restart. The service checks again immediately before claiming permanent deletion. No setting stops an attempt already claimed.

### The off switch

The owner decided on 22 December 2026 to build it. Until then no setting kept deletion off. The server of this release was held only by missing migrations: once 4402 and 4403 are installed, one command of an administrator would have deleted an account for good. A server from `main` is not even held by those, see below.

- **Name and place:** `ACCOUNT_DELETION_ENABLED` in the environment of the API server. Each server that reaches the database has its own.
- **On:** exactly `true`. Not set, empty, `TRUE`, `1` or `true` with a space are all off. A change counts from the next start of the server.
- **Off:** `executeAccountDeletion` refuses before its first call to the database, also an erasure that keeps the account and an attempt that goes on after an interruption. The request, its claim and its report stay as they are. `POST /admin/deletion-requests/:id/execute` answers 409: "Permanent deletion is switched off on this server, for every account. It cannot be turned on in the app: whoever runs the server does that with the setting ACCOUNT_DELETION_ENABLED. A deletion that had already started stays as it is until then. This attempt erased nothing. [...]"
- **How to see it:** the list of requests says so on the admin screen and takes the button away, and the report of a request that could go on names it. The server writes a warning when it starts with deletion on. An app that talks to an older server sees nothing, and there the button works.
- **Goes on while it is off:** asking for a deletion, the list and the report, recovering an account, confirming the result of an identity deletion that was sent, releasing an attempt that never reported back (it erases nothing), closing a receipt, and the clean-up jobs for files and vendor copies that were already due.

It is not a feature flag. Those are turned on in the app, sometimes many at once, by the same administrators who may delete an account. The retired flag `account_deletion_worker_enabled` is still read by nothing.

**It does not cover a server that runs an older version, and some of those can delete an account today.** `main` at `9cb623a50` and PR 827 at `6417cb3cc` ask one question, `account_deletion_terminal_ready()` without an argument, and claim with protocol 1. Both come from 4043, and no later migration takes them away. On a disposable PostgreSQL 17.11 with every migration of `389aad9e6`, the question was answered yes and that claim was accepted (22 December 2026, in a transaction that was rolled back). The guards of 4402 and 4403 on the claim still hold whom they hold. The code that then erases is the old one, without the repairs on this page.

It is not a guard in the database either: whoever holds the service key can still call the claim there. As long as a server without the switch can run, no administrator may start a deletion. It stops the start of an attempt, not one that is running: a server that is stopped in the middle leaves a claim that nothing can release (decision 1).


## Answer

**Keep account deletion off.** Nothing here makes it ready to turn on. The [decisions](#decisions-for-the-owner), the [two open defects](#open-defects-outside-the-deletion) that lose a provider's copy, the [records this service cannot read](#what-the-service-cannot-check), and the [gaps that are known and not closed](#not-closed-and-needed-before-deletion-is-on) all come first.

An interrupted deletion can be replayed, by the same worker or a competing one, without sending any outside erasure twice. An unconfirmed count, stored file or provider answer stays on the receipt through every later attempt. A file that may remain keeps its name, or no row that names it goes. Any other failed removal is either repeated by the next attempt, finished by the removal of the sign-in identity, or stops the deletion before it. An administrator can read what is proved about one request without changing it.

One thing stays **blocked**:

- Releasing a claim that never reported back. Nothing stored proves the worker that took it has stopped. The owner has to decide.

While the identity provider **refuses** to erase its copy, or cannot be asked, the deletion waits, and no longer for good. After three refusals it goes on as if the provider had stayed silent, see [below](#repairs-after-the-review-of-the-release). Until then the sign-in identity stays, and so does everything that is only cleared when it goes: trips, highlights, events, location history, emergency contacts, **the e-mail address the person signs in with** and more.

### Two decisions of the owner

The integration lead passed both on, on 18 December 2026. Neither turns deletion on.

1. **If the identity provider never confirms, the deletion is finished all the same.** Only the provider's name and its own reference for the copy are kept, in a table of two columns (`identity_copies_unconfirmed`). No person, request, administrator or time stands beside them. No audit record, receipt, reply or log line of the deletion names the reference any more. The receipt carries the mark `identity-copy-unconfirmed`, which says that there was such a copy and not which one.
2. **A Buddy booking that is agreed or under way stops the deletion**, for the traveller and for the Buddy. That means `confirmed`, `scheduled`, `in_progress` and `completed_pending_traveler_confirmation`. It is checked before the claim, so nothing is erased and the account can still be recovered. A check that cannot be read stops the deletion as well. From the claim on, nobody can make or agree a booking with that person.

[How it works now](#how-it-works-now) has the details, and [what the decisions leave open](#what-the-two-decisions-leave-open) lists four questions.

**Use this version, not an earlier one.** Codex merged a first version in `7b0f09d58` and a corrected one in `522635a7c` and `18673bcab` ([PR 850](https://github.com/portava/portava.app/pull/850)). A review of that one found more, and this follow-up fixes it:

| Found in the merged version | Now |
|---|---|
| A provider that refused, was down or was not configured lost the only record that names its copy, because the deletion went on to remove it | If it refused or was never asked, the deletion stops just before the sign-in identity. If it never answered, its reference is kept without the person, and the deletion finishes |
| A verification the provider never reported on was skipped, with no warning, although its session id names the copy | It is asked for by its session id |
| A verification started while the provider was being asked was deleted without being asked for, and the deletion finished as confirmed | Only the verifications that were read are deleted. A later one stops the deletion before the sign-in identity, and the next attempt asks for it |
| An open Rent-a-Buddy dispute vanished with the traveller's account | It stops the deletion before the claim |
| A stop just after the claim did not say that recovery was closed | The reply and the report both say so |
| A failed attempt returned none of its warnings | It returns them, as a finished one does |

A second review found older faults, on the code before this work as well. They are fixed here:

| Found | Now |
|---|---|
| Files stayed in Storage after a deletion that reported success. An upload writes up to four files and a row names one. Highlights, albums, passport memories, recordings, event photos, profile photos and covers were not looked up at all, or only under an old address | Every column that can name a file is read, and the copies beside each file go with it |
| One refused removal of messages, hidden places, notifications about the person, the assistant's notes or place reports left the text behind for good, and the deletion still reported success | The deletion stops before the sign-in identity, says which records remain, and the next attempt tries again |
| A reported no-show that nobody had settled disappeared with the traveller's account | It counts as an open dispute and stops the deletion before the claim |
| Agreed or running Buddy bookings disappeared without a word | They stop the deletion before the claim, on either side of the booking |
| The admin screen dropped the warnings of a failed run | It shows each of them |
| Nobody with a Buddy profile could be deleted | 4397 opens the one column that is needed |

A third review, of `7135be97a`, found that a deletion could remove **another person's file**. Deletion is off, so nobody was affected. Most of these faults are older than this work, and all are fixed here:

| Found | Now |
|---|---|
| A post or a media record of the leaving person could name somebody else's file, and that file was removed. For a media record the copies went too, which this work had added. Such rows can exist, because older migrations such as 2083 copied names that an app had sent | The path decides on every route. A post's file of somebody else stays, with a warning. A media record like that stops the deletion before the claim, because its row cannot go without its file (4041) |
| A file of theirs written as a resized-image address, a relay address or with a leading slash was passed over in silence | All three are followed, with the same owner check. Any other name that carries their id and leads nowhere marks the receipt `storage-unconfirmed` |
| One refused group of 100 files left the later groups untried | Every group is tried, and the step still fails |
| A row that names only a `.feed.jpg`, a `.thumb.jpg` or a poster left the original behind | The original is looked for under every ending an upload can have |
| The list of file columns was checked by name endings that missed `_ref`, `_key`, `_uri`, `_files`, most `jsonb` columns and rows that only lose their owner | The check reads all of them. Each column is collected or has its reason in [accountFileColumns.ts](../../../artifacts/api-server/src/test/helpers/accountFileColumns.ts) |
| A photo taken out of a memory was named only by the receipt of the command that had added it, and stayed. So did a file that only the address columns of `post_media` name | Both are read (`memory_command_receipts`, `post_media`) |
| Open reports against the person were not in the report | `open_reports`, with their number |

The review of those fixes, at `c9cc0b6b6`, found no ordinary case in which another person's file is lost. It found rows of older versions that the check before the claim passed and the step after it refused, because the two did not look at the same list. Now both ask the database for every file of a media record (`media_permanent_purge_paths`, 4041), and both judge each path by the one rule in [purgePaths.ts](../../../artifacts/api-server/src/lib/media/purgePaths.ts):

| Found | Now |
|---|---|
| An old post of somebody else names the person's registered photo, or their own post names a copy of somebody else. The report offered the deletion, the claim closed recovery, and every attempt failed while saying that a retry is safe | It stops before the claim, as `held_media_post_conflict` |
| A photo sent in for somebody else, whose post names copies of that person. The deletion removed those copies and ended as completed | The same stop. Nothing is removed |
| A path with an empty part, a backslash or a step out of its folder passed the first check only | It stops before the claim, as `held_foreign_media_file` |
| A post that was taken down had shown a smaller copy, and where that copy lies was never stored | It stops before the claim, as `held_unlocated_media_copy` |
| A restored record whose first file belonged to somebody else | It stops before the claim, as `held_foreign_media_file` |
| Their post names a restored file whose record belongs to another account. The file stayed and the receipt was clean | The file still stays. The reply says so and the receipt is marked `storage-unconfirmed` |
| The smaller copies at a restored photo's first place stayed in Storage with a clean receipt. Found while answering the review | They go with the photo |
| The removal itself accepted the two paths a media record names without looking at them | `purgeStorage` refuses before its first removal if either belongs to another account than the record's owner. In an account deletion it compares with the person who is leaving, who may be the uploader |
| A failed deletion leaves a media record that only its next attempt may go on with. The clean-up job for media met it first in every pass and stopped there, so files of other people that an administrator had decided to remove waited for that attempt. Older than this work | The job passes over it and goes on |

Two reviews of that version, `67688b312`, found no way in which another person's file is lost. They found four smaller faults:

| Found | Now |
|---|---|
| A path with an escaped step out of its folder (`%2e%2e`) passed the check before the claim. Every attempt then failed after it, with recovery closed and a reply that a retry is safe | Escaped dots and slashes count like plain ones. It stops before the claim, as `held_foreign_media_file` or `held_media_post_conflict` |
| Storage was asked about a key with a question mark only up to that mark. It answered that there is no such file, so the file stayed and the receipt was clean | The question carries the whole key, escaped. A removal sends its keys in the body, which was right already. A story, message or cover that names such a key is followed as well |
| An attempt that had removed its 100 media records answered like a failure | The reply says that nothing went wrong, and to continue with the next attempt |
| [target-check.sql](target-check.sql) did not count an empty thumbnail path, over which the worker stops | It does |

Two reviews of `66074f955` found no fault that loses a file of somebody else. They found one that left a file behind, and four smaller ones:

| Found | Now |
|---|---|
| A media record can hold a name as it was given to the upload, while Storage read that name as part of an address: `a%20b.jpg` is stored as `a b.jpg`, `a?v=1.jpg` and `a#1.jpg` as `a`. The deletion then finished with a clean receipt, and the file stayed. The version before this follow-up had stopped there, unfinished | The other name is removed as well, with its smaller copies, when it lies in the person's own folder. A name that another record of theirs has is left to that record, unless the files of that record are gone already. One that a record or a post of somebody else has, or that leads out of the folder, stops the deletion before the claim, as `held_foreign_media_file`. The removal of a record is only called complete when nothing is stored under any of these names, except a name that another record of the same person has. That also holds for a removal that an administrator decided on |
| With slow storage an attempt reached its time limit before 100 records, and answered like a failure again | It starts no record in the last quarter of its 60 seconds, and the reply says to continue. It always takes at least one record |
| The clean-up job for media counted a record it may not take like a harmless race, printed `ready` and ended without an error. With more than 200 of them in front, a removal an administrator had decided on never ran, and nobody was told | Such records are counted as `refused`, and the job prints `degraded` and ends with an error. It prints `pending` when it did not get through everything |
| A path with more than about 1,000 emoji passed the check before the claim and stopped after it, because the two counted its length differently | Both count the same way, and so does [target-check.sql](target-check.sql) |
| A bucket name that the removal does not accept was not looked at before the claim. The same holds for a size below zero and a version below one | It stops before the claim, as `held_foreign_media_file`. [target-check.sql](target-check.sql) counts such records |

Two reviews of `543ee45f7` had nothing against its push, and named seven points to settle before deletion is turned on. The branch `claude/rc-erasure-owner-decisions` answers them:

| Found | Now |
|---|---|
| Only the other name itself was asked about. Its smaller copies, and the original worked out from a copy, were removed even if a record or a post of somebody else had them. A file that only a post names was removed without asking at all | Whatever no row gives and the deletion only works out is asked about first: the other name, its copies, and the original of a copy. For a media record a hit stops the deletion before the claim. For a file that only a post or another row names, the file stays, the reply says so and the receipt is marked `storage-unconfirmed` |
| An administrator's removal that meets a file under another name failed on every pass, and the reason it gave was wrong | It still fails, and now says what to do. See [Known limits](#known-limits) for who can free it |
| The count in this page and [target-check.sql](target-check.sql) missed people who are held because of a name in a post | Both read the three paths of a post as well |
| Thirteen protections could be removed without a test noticing. The most important: an answer that cannot be read must not pass as "nobody has it" | Each has a test now, the unreadable answer first |
| `1.jpg?sig=a%0Ab` was held, although the file is an ordinary `1.jpg` | What follows the question mark or the hash is no part of a name, so it cannot spoil one |
| A folder with the person's id in capital letters, named only by a post or a story, stayed with a clean receipt | It counts as theirs everywhere, as it did for media records |
| Nobody knows whether the hosted Storage also ends a name at a semicolon | Still open. See [Before release](#before-release) |

### Repairs after the review of the release

Two reviewers and a checker looked at release `de32f4ebf` on 19 December 2026. They found no way to lose somebody else's file and no booking that slips past a claim. They also found that deletion is **not ready to be switched on**. What needed no new decision is repaired here:

| Found | Now |
|---|---|
| A provider that refuses keeps the person for good, after their content is gone | A refusal ends as silence does: the reference is kept without the person, the receipt is marked, the deletion finishes. This takes three refusals. Where our side can put the reason right (a wrong key, a limit, a provider that is not configured), the first and the last must also be three days apart. Until then the report says that the provider refused |
| The 90-day clean-up of failed checks and the deletion asked the same provider without knowing of each other. The clean-up kept no record and repeated without end | Both use one rule and one record, `identity_redaction_requests`. The clean-up leaves everybody alone whose deletion was claimed, asks a refused copy once a day, and takes a day without an answer as silence. Both check whether the key is of the kind the copy was made with |
| Any readable 200 counted as "accepted" | The answer has to name this copy and a known state. Anything else is silence. What Sumsub answers is not documented, so it never counts, and everybody whom Sumsub checked ends with a mark |
| Copies of memories (titles, places, people) stayed after a clean receipt | They go in the same step as the memories, and the deletion stops if that fails. In copies made for other people the id is taken out. A new link to the account removes what is written later |
| The poster, the smaller copy and the upload parts of an unfinished postcard video stayed | They go with the upload |
| Storage answers 200 and leaves a file out. It was counted as removed | The list in the answer is compared with the request. Only what is gone is counted. The rest marks the receipt, and the next attempt tries again |
| "Check deletion result" said "verified" for a marked receipt, and the request left the list | "Verified" only appears for a receipt without a mark. A finished deletion with a mark stays in a list of its own until an administrator closes it with a reason. The names of the files in doubt stay until then |
| An open Trail payment did not stop a deletion | It does, before the claim and before the identity goes: sent to the provider and neither captured nor cancelled, a refund that is not confirmed, or an open dispute. The service gets one yes or no and no read of the payment tables |
| The check that forces a ruling read only the old dump of the schema | It reads the migrations as well: 193 columns in 782 tables name a person and have no link that clears them (22 December). Each has a line in [leftoverIds.ts](../../../artifacts/api-server/src/lib/deletion/leftoverIds.ts), and a new one fails the check |
| The database let a claim through that the service refuses: an open dispute, a reported no-show | Both are refused in the database too, at the claim and again before the identity goes |
| Two verifications started at once left a session at the provider that nobody knew of | The one that could not be stored is taken back at once |

The owner said that a deletion finishes even if the provider never confirms. That a **refusal** is covered by this is how the integration lead reads it. The numbers, three times and three days, are a choice made here.

**What stays behind today.** A made-up id was put into each of those columns, and then a real local deletion was run. 21 columns are cleared, some of them with the row they belong to, and 12 hold no person. The other 156 still had the id. Four columns of the Finance tables were added to the list since. They were judged by reading and were not part of that run. That is the worst case, because the rows were made without the rows they belong to, and many go together with those. Nine more places were found by reading, because their names do not say person, such as `admin_access_log.record_id`. For each one the list has a proposal: clear the row, take the name out, or keep it. **These are proposals, and no code acts on them.** Print them with `node --import tsx/esm src/scripts/checkDeletionCoverage.ts --leftovers`. The check cannot see an id inside a `jsonb` column.

Four questions are with the owner: old bookings and their estimated ledger rows, which hold both people for good today; bookings whose date has passed long ago; people with an active ban or restriction; and the rule for the ids above.

**What to know when reviewing:**

- The clean-up does not skip a deletion that is only waiting, because nothing was erased yet and the person can still come back.
- In a deletion, a copy from before the kind of key was recorded is asked for all the same. The clean-up leaves it.
- A refusal from before 4403 has no reason on record. It counts as one that our side can put right.
- The shared record is cleared after seven days, once no verification and no deletion needs it.
- A session that could not be stored is asked for once. If the provider refuses or stays silent, the record stays, and only a deletion of that account comes back to it.
- A copy of a memory for somebody else that is being built at that very moment can name the person again.
- Plans to fund a Trail together are not looked at. Only payments are.
- Closing a receipt deletes the file names that were kept for it. It proves nothing about the files, so the receipt keeps its mark. It is refused while a kept name was not shown.
- A receipt of a worker from before the marks is not in the new list. [target-check.sql](target-check.sql) counts it.

### Repairs after the review of 22 December

The review looked at `d62ade48a` with 4403 in it. What needed no decision and no migration is repaired in `028639461`, which the release took over as `521e47d1c`:

| Found | Now |
|---|---|
| The code did not recognise what Storage really says about a file that is gone. Nearly every finished deletion would have been marked | It does, see [What Storage says about a file that is gone](#what-storage-says-about-a-file-that-is-gone) |
| An attempt that stopped before its mark was stored could leave the name of a file behind a clean receipt | A kept name is tried again whatever the receipt says, and the mark is set if the file is still in doubt |
| The list of finished deletions could leave out kept names without saying so | It shows every name, or says that there are more. Closing is refused while there are |
| A lost reply to closing looked like a failure | It is shown as unconfirmed, and the list is read again |
| The admin screen sent people to a list that cannot show what an older worker never recorded | It says so |
| Two replies that report marks had no test that can fail | They have |
| The live check of written columns could not read one write of the deletion | The write names its columns |

One of these repairs left a test of the app behind. `adminConsole.services.component.test.ts` still expected the old reply and failed on the release from `521e47d1c` on. It expects the marks now.

Two findings waited for the owner. Both are decided and built, see [Two more reasons to stop](#two-more-reasons-to-stop).

Two more need a migration: the check before a deletion should notice that 4395 was rolled back, and erasing memories reads every copy of every user, which can take too long on a large table. Both are in a proposal on a branch of its own, `claude/rc-erasure-declined-bookings-r2`, and not in the release.

### Two more reasons to stop

The owner decided on 22 December 2026 that both stop a deletion. In both cases an attempt that cannot tell stops as well, and the next one asks again.

**1. A Trail payment that was taken and still needs an operator.** 4403 only knew payments without an outcome, and counted a captured one as settled. [4411](../../../artifacts/api-server/src/migrations/4411_trail_payment_operator_hold.sql) adds one question, `account_trail_payment_needs_operator`, which answers yes for the person who paid while

- **the operators' case is open.** 4395 decides that (`trail_fare_open_case`), and 4411 does not repeat its reasons: the others of the same fare cannot pay their share any more, one of them withdrew while this payment was being taken, or the payment blocks a newer one for the same activity. The hold ends with the case, so also when an operator closes it, and begins again if 4395 opens the case again;
- **money that has to go back did not arrive.** The provider refused the refund, it failed later, or it had no answer and an operator closed the case. Or the provider accepted it and did not say how it ended, a later credit of the carrier waits for an operator or for the payer, or the operator who closed the case said how much they send by hand. This does not depend on the case: closing a case moves no money. It ends once the refund itself arrived, or an operator records that they sent it back by hand, and begins again if that entry is corrected. If the provider returned money that nobody asked for here, nobody guesses what it was for: the hold goes on until an operator said that it was this money, or until all that was taken is back. The owner decided the second on 22 December 2026 ("Yes, with a record"). 4395 does the sum (`trail_fare_return_owed`), and 4411 does not repeat it. The operators' list of 4395 goes by the same rule, with one exception: a credit that the payer can still take and never asked for holds the payer and is not on the list, because it goes back by itself (below). `trail_fare_operator_find` shows that payment, and `trail_fare_operator_find_payer` finds it by the id of the person whose deletion waits.

4411 has a guard function and two triggers of its own, next to those of 4403. Its first versions replaced the function of 4403 instead. Undoing 4403 and applying it again then brought the older function back: the database no longer asked the question of 4411, nothing said so, and only the worker still asked. The review of 22 December found that. Triggers fire in the order of their names, so 4403 still answers first.

The question has no answer while one of these two triggers is missing, off or bound to another function. No answer is never permission: the worker starts nothing, and the trigger that is left refuses as well. An empty answer of 4395 about a payment holds its payer.

The first version of 4411 asked for the reasons one by one. It did not know that a case can be closed, so it held the payer for good after an operator had closed it. Codex found that with the revised 4395.

| Who | Held |
|---|---|
| Everybody who paid for the fare in question | Yes, each until their own case is closed or their money is back |
| Somebody who withdrew, whose withdrawal is paused, and whose share was sent | By 4403, until the provider says what became of it |
| The same, and the share was never sent | No. Nothing was taken from them. Their row stays without them, and an operator can still end it |
| Anybody else, on the same trip or not | No |

The worker asks before the claim, just after it, and before the identity goes. Before the claim it erases nothing, and the account can still be recovered. The database refuses the claim and the step before the identity deletion by itself, also for an older worker. If the question is missing, fails or answers anything but yes or no, the attempt stops with `erasure_hold_unreadable`.

**2. A file that may remain, and whose name cannot be kept.** A new step, `confirm_file_names`, comes after the files were removed and before the first row that names one goes. Every file that may remain must then have its name in `account_deletion_files_unconfirmed`. Otherwise the attempt stops there, the rows stay, and the next attempt reads them again.

| What happened | Now |
|---|---|
| A list of files could not be read, or was cut short. So was the question whether somebody else has a file, or what a restore put back | Stops: `file_names_unread`, with the lists. Before, it went on with a mark |
| The name could not be stored | Stops at `record_storage_outcome`, and the rows still have it |
| Storage refused a file or left it out of its answer | The name is stored, and the deletion goes on with the mark, as before |
| A file stays because somebody else's row names it, because a restore put it into another record, or because its name does not say whose it is | The name is stored. Before, the receipt had a mark, and no name |
| The reference in the evidence of a report cannot be opened with the key at hand | Stops until somebody corrects the key or the reference |

An administrator finds the stored names in the list of finished deletions, as before. If the text around a name is somebody's words, only the part that looks like a file is stored.

While testing this, one older gap was found and closed: an answer with neither rows nor an error was taken for an empty list, and the deletion went on. It counts as unread now.

**What to know when reviewing:**

- An attempt that stops at `confirm_file_names` was claimed, so recovery is closed, as with every stop after the claim. By then the files that were found are gone, and their media records with them. The rows that name any other file are still there.
- The worker was `2026-12-22.1` then, and is `2026-12-24.1` since the [three steps of 24 December](#three-steps-of-24-december). It refuses every deletion on a database without 4411.
- **4411 needs the 4395 in which an operator can record returned money**, the one with `trail_fare_open_case` and `trail_fare_return_owed`. On an older one it stops with an error that names the function. **The cases in `accountDeletionInterruption.db.test.ts` need the version `dfa4f749da37`**, which works out what still has to go back for each refund and credit by itself, and also counts a credit that nobody asked for. On an earlier one some of them fail, so the two are to be integrated together. Neither 4395 nor 4403 is changed here.
- **Correcting an entry stops a deletion until the moment in which the identity is handed over to be removed.** After that nothing can. 4395 then tells the operator that the account is going (`leaving`), and the payment stays on their list. If both happen in the same moment, one waits for the other: 4395 locks a payment before it changes anything about it, and the guard of 4411 locks the payments of the person before it asks. Without that both could go through, and the operator would not hear that the account is gone. No payment function locks a deletion request, so over one payment the two cannot block each other. **4395 must not start to do that.** The guard takes several payments of one person in the order of their ids. A payment function that changes several of them in another order can meet it halfway, and PostgreSQL then ends one of the two after about a second. Tried on purpose, with the deletion as the one that is ended. At the claim nothing changes and the request stays open. At the last step the attempt counts as failed and the identity stays. Trying again finished the deletion.
- **A credit that the payer saw holds them until it is settled, also when they never ask for it.** The owner decided on 23 December 2026 that such a credit goes back by itself. 4395 keeps it when the payment is read for the payer, and it is owed from then on. As long as the payer can take it, nobody else has to decide anything, so it is not on the operators' list. It becomes a question for an operator, and is on the list, when the carrier states another credit, when the payer's bank took money, or when the payment is read again after an operator closed a case of it. While the bank has not decided a dispute, the payer cannot take it either. [The change that sends it back by itself](../../../artifacts/api-server/src/test/db/fixtures/trailCreditReturnProposal.sql) reads every taken payment of which money is left once a day, and asks for such a credit a day after it was first on record. It needs neither the payer nor their account. That is so for the first credit of a payment. Once another one was asked for, a later one does not go by itself, because the carrier may have corrected the first one under another name. That one, and whatever else could not go back for a week, becomes a question for an operator as well. That week starts again once the payer's bank has decided a dispute. An operator can take one over before that, but not while the bank decides, or while another refund of that payment has no end yet: nobody could record then what they sent. One limit is left: a credit that nobody has read yet is stored nowhere and holds nobody. If it is first read after the claim, the attempt stops before the identity goes, and the next one completes once the money went back. If it is first read after the identity went, the money goes back all the same, and the books enter it on the account on which the payment itself is booked (point 9 under [Not closed](#not-closed-and-needed-before-deletion-is-on)).
- **4411 turns compiling off for its question and for all that it asks** (`SET jit=off`). On a server that has a compiler, PostgreSQL could otherwise compile rules of 4395 anew for each payment. How long that takes was not measured: the PostgreSQL used here has no compiler, so the test only checks that the setting holds.
- A database that has an earlier version of 4411 needs the rollback of that version first. The new one does not replace it by itself.
- **One refund can hold somebody for longer than it should.** If a refund of a part was refused and the carrier grants it again under a new number, 4395 counts both as owed until somebody says that they are the same money. An operator can say so (`trail_fare_operator_replaced`). The hold then follows the second refund, and it begins again if the operator corrects that.
- **Two new columns name the operator**, `trail_fare_outside_returns.recorded_by` and `corrected_by`. `deletionCoverage.test.ts` asks for a ruling. Proposed: kept with the payment, like `operator_canceled_by`. The lines go into `leftoverIds.ts` together with that 4395.
- **The guard of 4411 asks the question of 4403 once more after it waited.** 4403 answers first and does not wait. What 4411 then waits for can be the payer, who asks for a credit in that moment. The refund is on its way from then on, and that is no case for an operator, so the question of 4411 alone lets the deletion through. In the versions before 24 December 2026 it did: at the last step the deletion completed while the refund was still on its way, and at the claim the worker noticed it only after recovery was closed. 4403 itself is unchanged. The administrator reads the same as for any payment that is still open. If the payer's request comes to nothing, the deletion goes on. The setting of 4411 that turns compiling off does not cover this question, here as little as in 4403.
- 4411 and the proposal 4409 on `claude/rc-erasure-declined-bookings-r2` do not touch each other's functions, and either can come first. The two branches meet in two source files, which merge by themselves, and in tests, fixtures and this page, where both lines are needed.
- It covers the files that the lists named. A file that no list names is taken since 24 December by the step that reads the person's [folders](#three-steps-of-24-december).
- A mark that an older worker left without a name stays without one.
- `DeletionExecutor` keeps no receipt. A file in doubt always stops it.

## What was wrong

[before-after.test.mts](before-after.test.mts) runs the same sixteen cases on any version. The code before this work passes none, the first version (`746b29612`) passes 7, the merged one (`ad229d2e4`) passes 10, the one before the last review (`c9cc0b6b6`) passes 14, and this one passes all 16. "Before" describes the code before any of this work, at `6b60c992b`.

| Case | Before | Now |
|---|---|---|
| A step fails after the identity vendor accepted, then a retry | Vendor asked to erase twice | Asked once |
| The vendor's answer is lost, then a retry | Completes with no warning | Not asked again; completes with a warning, receipt marked, the reference kept without the person |
| The vendor refuses, then a retry | Completes; nothing names the copy any more | Asked again, then completes |
| A verification with a session id and no report yet | Completes; the vendor is never asked | Asked by its session id |
| An open dispute on a booking they made | Completes; the dispute is gone | Refused before anything is erased; still recoverable |
| Post and story objects refused by Storage, then a retry | Completes with objects left and nothing recorded | Completes with a warning, receipt marked |
| Counts missing from an early attempt, then two more | Last receipt reads as a full total | Marked `earlier-counts-unknown` |
| Result confirmed just before the identity deletion runs | Deadlock; the identity deletion is cancelled and never sent again | Answers "not yet"; the deletion goes through |
| The person has a creator ledger row | All content erased, then the identity deletion refused; stuck for good | Refused before anything is erased; still recoverable |
| A Buddy with another traveller's booking | Same stuck result | Same early refusal |
| The default "Saved" collection | Same stuck result | Completes |
| The chat of the person's own circle | Same stuck result | Same early refusal |
| A post shared into a moment without a caption | Same stuck result | Completes |
| A post shared to the profile that somebody replied to | Same stuck result | Completes |
| An old post of somebody else that names their registered photo | Content erased, then stuck | Refused before anything is erased; still recoverable |
| A photo sent in for somebody else, whose post names copies of that person | The other person's files are removed | They stay; refused before anything is erased |

The Saved collection is the widest. The app creates it for anyone who saves something, and a trigger from 0071 refuses to delete it.

## How it works now

**Outside effects.** A request to the identity vendor is written to `identity_redaction_requests` before it is sent and again when it is answered. Until 4403 that was the admin audit table, and the migration moves what is there.

- Recorded and never answered: not sent again.
- Proved never sent, or refused by the vendor: may be sent again, until it was refused often enough (above).
- Could not be recorded: not sent, the attempt stops, and the row that names the reference is kept.

An answer that cannot be stored at once is tried again, and once more before the identity deletion and at the end of the attempt. If it never goes through, the reply says what the vendor answered, without the reference. A later attempt knows only that the vendor was asked, and treats it as no answer.

Canonical media already worked this way. The single Auth deletion is unchanged.

**Before the sign-in identity goes.** Removing it also removes the last records that name a vendor's copy. So the last step before it, `confirm_identity_provider_erasure`, reads those records again and settles each copy. The named steps before that point have all run by then: posts, messages, media, the profile's own fields. Most other tables have no step. They are cleared by the cascade from the identity, so they wait with it.

- Refused, or never sent: the next attempt asks again. Fix the provider or its configuration first. After the last refusal it counts as never answered.
- Accepted is not the same as erased. Stripe's documentation says a redaction starts as `processing` and can take days, and Persona's says related records follow later. The receipts and the report say accepted, and nothing looks again.
- Never answered: it is not asked again. Its reference is written to `identity_copies_unconfirmed`, and the deletion goes on. If that write fails, the identity stays, and the next attempt writes it without asking the vendor again. The table holds one row for each copy however often this runs.
- If one copy was refused and another never answered, nothing is written yet. The attempt that gets past the refusal does it.

The service role can read that table and add to it. It cannot change or delete a row, and the app roles have no access. The record that names the person beside the reference goes with the profile. A test searches every table of the database for the reference, before and after. Before, it finds it in `identity_verifications`. Afterwards only in the new table. It also reads everything the worker logs at its most detailed level.

The same stop covers our own tables. Most failed steps cost nothing, because the cascade removes the same rows. For five it does not: the database only takes the name off a message, a hidden place or a notification, the assistant's notes have no link to the account at all, and place reports carry a token instead of a name. If one of those steps failed, `confirm_lasting_removals` stops the attempt. A test compares that list with the foreign keys in the live schema.

**Stored files.** `accountFiles.ts` lists the columns that name a file in rows that go with the account, and how to find the copies an upload leaves beside it. Most of these columns take what the app sends, so a row of theirs does not prove that the file is theirs. The path has to show it:

| The path | What happens |
|---|---|
| Carries the person's own id, in one of the layouts our uploads use, also in capital letters | Removed, with its copies |
| Carries somebody else's id | Kept. A `post_media` row gives a warning. Other columns say nothing, because a post may show a picture of somebody else |
| `_recovered/<media record>/…`, where a restore puts a file | Carries no person. Removed with that media record only. From a `post_media` row it is kept, and the receipt is marked if the record is still there |
| Carries nobody's id, or climbs out of its folder | Kept. From a `post_media` row, the receipt is marked |
| Stands in no row and is only worked out: another name Storage may have for the file, its copies, or the original of a copy | Removed if no record and no post of somebody else has it. Otherwise it stops the deletion of a media record before the claim, and from any other row the file stays and the receipt is marked |
| Any file the database lists for a media record of theirs, if it is neither their own nor one of that record's private files | The deletion stops before the claim. The account can still be recovered |

A test reads the live schema and fails when a column that can name a file is neither collected nor given a reason. Before the first removal by name, the worker asks which of these files a row that stays still needs, and leaves those (`set_aside_needed_files`, see [below](#three-steps-of-24-december)). If that cannot be read, none is removed.

A stop over a media record has one of three reasons. What can be put right today is narrow, because 4041 fixes whose a post's file is, and whose a record is once it was taken down or restored:

| Reason | Can be corrected, with database access | Cannot be corrected today (decision 9) |
|---|---|---|
| `held_foreign_media_file` | A record that was never taken down: find out whose file it is, then name that person as owner and uploader, or write the path, the bucket or the size the way Storage has it. The first is possible only while that person still has an account | A record that was taken down or restored. A generated cover, which is nobody's |
| `held_media_post_conflict` | The person's own post, while it is still up: where it says the copies are | A post of somebody else. Only that person's own deletion removes it |
| `held_unlocated_media_copy` | Nothing | All of them |

Nobody can put another person into this state with a new post: the row rules refuse one whose file, thumbnail or feed copy is not the writer's own. People can still put themselves into a held state, and in more ways than one: with a path for a copy that the removal does not accept, or with an address for a thumbnail whose place is missing on a post they then take down.

Until the identity goes the person can still sign in, to an account whose named content is gone. Another attempt is always safe: it repeats nothing, and it erases what they added or what a failed step left behind. So the report keeps offering one, next to the decision that is needed.

The code used to say that a vendor never holds back the erasure of what is kept here. V-7 in the [trust plan](../../trust/verified-foundation-plan.md) does not say that: it only says to ask the vendor and then delete our rows. The rule was an engineering choice. The owner has now settled it: silence holds nothing back. A refusal does for a while, because the vendor can be asked again.

**A booking that is agreed or under way.** The service looks for one with the other holds (below), three times. That alone leaves a gap, because a booking can be agreed between the last look and the claim, and the claim closes recovery for good. So 4402 puts the rule into the database, on both sides:

- The claim itself is refused while such a booking exists. If one is being agreed at that moment, the claim waits for it and then sees it.
- From the claim on, a new booking with that person is refused, and so is agreeing to one that was waiting. A booking never waits for a deletion, so the two cannot block each other. It can be refused for an instant while the request is being written, even if no claim follows. Trying again then works.
- This also holds for a request that failed, because recovery is closed there and the next attempt goes on erasing.
- It holds for both people, whichever way the booking comes about. The guard sits on the booking table itself, behind its other guards, and every way ends in a row there. A test tries a new request, a request the Buddy accepts, an offer the traveller confirms, one a coordinator confirms, a plan over several dates, a team and a handoff, for a traveller and for a Buddy. Each is refused and leaves nothing behind, also where the earlier dates of the plan were already written. The same calls go through once nobody is being deleted.
- The other person is told `booking_party_unavailable`, and not why or which of the two. Requests, offers, plans, teams and handoffs answer with 409. A rebooking, a package and the older booking form report an ordinary failed booking.

**Without 4402 no deletion starts.** The worker asks for the two names only this migration brings, `account_deletion_rules_ready` and `identity_copies_unconfirmed`. Both are on the server's list of reviewed migrations, so the request is not even sent unless the database has the receipt of exactly this file. With the receipt, the function still has to answer that the two guards are switched on and the table can be written. Anything else refuses the deletion before its claim: nothing is erased, the account can still be recovered, and the administrator reads that the current deletion rules are not installed on this database or could not be checked. A test goes through this with the server's own receipt check: never applied, applied from another version of the file, receipts that cannot be read, a receipt without the function, and a function that finds a rule missing.

Without 4397, a person with a Buddy profile is held before the claim, because one record type cannot be read (`erasure_hold_not_permitted`). Other people are not affected. The interruption suite has that case.

**Receipts.** `worker_version` now carries what the receipt cannot vouch for, such as `2026-12-19.1+storage-unconfirmed`. Every receipt owner already writes that text in the same transaction as its counts. It holds no identifier. The marks are:

| Mark | Meaning |
|---|---|
| `earlier-counts-unknown` | An earlier attempt's removals were not counted. The totals are a minimum. |
| `storage-unconfirmed` | An object may remain, and no row names it any more. Since worker `2026-12-22.1` its name is in `account_deletion_files_unconfirmed` until an administrator closes the receipt. |
| `identity-copy-unconfirmed` | The vendor never confirmed, and may still hold its copy. Its reference is in `identity_copies_unconfirmed`, and nothing connects the two. |
| `identity-requests-unrecorded` | An earlier worker may have asked the vendor and kept no record. It is not asked again. |
| `generated-copy-unconfirmed` | The AI provider never confirmed that it deleted its copy of a draft. The record that led to the copy is gone. Only the provider can tell. |

Every erasing step follows one marker row in the database. Where it is missing, no attempt reached such a step, so there is nothing to be unsure of. The next attempt and the report then ignore the marks of earlier ones.

**Holds.** The service reads the records the database would refuse to lose before the claim, again just after it, and again before the one Auth deletion. If there are any, or one cannot be read, it stops. It decides nothing about them. Five holds go further than the schema. One is a booking that is agreed or under way, and one a media record with a file that the removal would refuse (both above). The third is an unresolved Rent-a-Buddy dispute on the person's own booking, or a reported no-show that nobody has settled, which becomes a dispute when its grace period ends. The database would let it go, but the other party's case goes with it and cannot be brought back. The fourth is an open Trail payment, and the fifth a taken one that [still needs an operator](#two-more-reasons-to-stop). It also stops, with nothing erased, if it cannot read what the last attempt left unconfirmed. Since 4403 the database refuses a claim for a booking, a dispute, a no-show or a Trail payment by itself, and so does the step that prepares the identity deletion. 4411 adds the taken payment to both.

**Rows that only needed letting go.** None of these is a retention decision; the schema had already made it.

- The default Saved collection loses its default flag, so the existing cascade can remove it.
- A moment contribution with no caption is deleted with the post or photo it pointed to. The schema does not allow an empty one. A captioned one in somebody else's moment stays without the name, as 2139 ruled.
- The person's own contributions to a moment they own are deleted first. The whole moment goes with the account anyway. On a database restored from a dump, an approved caption there used to leave the deletion stuck after everything was erased.
- A profile share kept for somebody's reply lets go of its reference row.

**Settlement.** It asks whether the identity is still there before it locks the receipt, so it can no longer cancel a deletion that is running.

**Report.** `GET /admin/deletion-requests/:id/reconciliation`, where `:id` is the request. It returns the phase, whether the account can still be recovered, what each count means (`total`, `at_least` or `unknown`), the open reasons, the next safe action, and the decision needed if there is one. It writes nothing to the request, calls no provider, and leaves out tokens, people, paths and vendor references. Opening it adds the usual admin access-log row. That row is filed under `profile` with the request id, because a type of its own needs a migration.

### Three steps of 24 December

The first closes point 6, the second most of point 2 and the third point 5 of [Not closed](#not-closed-and-needed-before-deletion-is-on), as those points stood until then. All of it runs only when deletion is on, except the write block, which asks about a deletion that has started and so finds none today, and the repairs of the generation worker, which hold for everybody.

**1. AI drafts.** A row in `media_generation_jobs` has no foreign key to its owner, so nothing cascades, and it is all that names the file here and the copy at the provider. The step `erase_generated_media` ([generatedMedia.ts](../../../artifacts/api-server/src/services/accountDeletion/generatedMedia.ts)) takes each draft away from the generation worker with the worker's own lease, removes the file, asks the provider to delete its copy, and removes the row last. What is not settled keeps its row, and the reply says why. The other drafts go.

| The provider | What happens |
|---|---|
| Says `deleted` | The draft goes |
| Is still making it (409) | The draft stays and the attempt stops there. It says so. Seven days after the last request the draft goes with the same mark as in the next row, because the app gives a draft up after that time as well |
| Does not know the request (404), refuses, is silent, or the answer that names the request was lost | The draft stays for 24 hours after the last request. Then it goes. The receipt gets the mark `generated-copy-unconfirmed`, stored before the row goes. A 404 after that time needs no mark |

Every request tells the provider to delete by itself three hours after the picture is finished (`Hf-Expires-After`). How long a request may wait for its turn there is not published. The 24 hours are an estimate that is meant to cover the waiting. That the deletion goes on without a yes follows the first [decision](#two-decisions-of-the-owner) on the identity vendor. Nobody has decided it for this provider.

**Keep the provider's settings on the server while it has copies.** Without them nobody can ask: `SELECT count(*) FROM public.media_generation_jobs WHERE provider_receipt IS NOT NULL AND NOT provider_cleaned;`

**2. Files that no row names.** Nothing leads to a profile photo that was replaced, an upload that was never attached or a voice message that was never sent. So the last step before the identity, `erase_unnamed_files`, reads the person's own folders ([ownFolders.ts](../../../artifacts/api-server/src/services/accountDeletion/ownFolders.ts)), with everything inside and the id also in capital letters: `<id>/`, `stories/<id>/`, `memories/<id>/`, `avatars/<id>/`, `covers/<id>/` and `message-upload-parts/<id>/` in `post-media` and `profile-media`, and `<id>/` in `generated-media-private`. It reads all of them, asks who needs each file, removes the rest, has that confirmed, and looks again, four times at most.

| The file | What happens |
|---|---|
| Is the cover of an event, a trip or a circle that stays, or a photo of a place that the person sent in for everybody | Stays with its smaller copies as long as the row names it. The reply counts it. No mark. The approved rulings take the name out first (decision 5) |
| Is evidence for a report that stays: `moderation_reports`, `moderation_report_captures`, `telegraph_report_evidence` | The same |
| Is named by a media record or a post of somebody else, in any spelling | Stays. Its name is kept and the receipt is marked |
| Was not confirmed gone, or its name could lead out of the folder | The same |
| Is needed by nobody | Goes |

The first two also hold when a row of the person names the same file, such as the message with a reported photo. A file with a media record of theirs is the exception: the record can go only after its file, so that file goes in the first minutes.

It stops, with the identity still there, when a folder or the question who needs a file cannot be read (`own_folders_unread`, `needed_files_unread`), when a media record was made in the meantime (`media_record_made`), and when there are more than 5,000 names (`more_files_in_own_folders`; the next attempt goes on). [storageWriters.ts](../../../artifacts/api-server/src/test/helpers/storageWriters.ts) lists every place in the source that writes to Storage, and a test fails when a new one is not on the list.

**3. What the person can still save while it runs.** From the claim on, also after an attempt that failed, the account saves nothing new. Every request that is not `GET`, `HEAD` or `OPTIONS` is answered with 403 `forbidden`, the reason `account_deletion_started` and "This account is being deleted, so nothing new can be saved." Reading stays as it is, and somebody who only asked notices nothing. [accountErasureGate.ts](../../../artifacts/api-server/src/lib/accountErasureGate.ts) holds the rule and the list of what stays open, each entry with its reason: calls for help, ending a call or a Safe Return, being back from a layover, taking one's position away (also leaving a shared map, and switching location sharing off with nothing else in the request), blocking somebody, reporting abuse, signing out, two reads that are sent as `POST`, and the routes about the deletion itself. A route added later is refused by itself, and a test sends a request to every route that writes. Only an account that is not `active` is asked about, so nobody else pays for it. If the answer cannot be read, only a call for help is served, and everything else is answered with 503.

- *The start.* Another server may take an account for active for up to 34 seconds, so nothing starts in the first minute after somebody asked. The first step, `close_account`, closes an account that is still `active` (a request from before 4040) and waits those 34 seconds. Any doubt stops it before the first removal.
- *What was let in just before the claim.* `erase_late_records` runs the five lasting removals again, from one definition, and the approved rulings for the five tables where a request that stays open can still write the person's id. Then the person's folders are read, and the last step before the dispatch looks once more. A late photo, draft, post or comment stops the attempt before its only dispatch, and the next one removes it.
- *Afterwards.* A server that still remembers the sign-in asks the sign-in service before somebody without a profile saves anything.
- *Without a request.* A note derived from a chat is checked right before it is saved, a delayed post is held, and opening the chat of their circle no longer creates one.

## Every interruption

[accountDeletionInterruption.db.test.ts](../../../artifacts/api-server/src/test/db/accountDeletionInterruption.db.test.ts) kills a real worker process with SIGKILL at each point, over real PostgreSQL. A synthetic provider keeps its own file, written to disk before it replies, so what it did survives the worker. Two new workers then replay at the same time. Each case also checks which effects had happened at the kill, and which had not been asked for.

| Stopped at | Receipt after it | Two competing replays |
|---|---|---|
| Before the claim | pending, untouched | One completes |
| After the claim | held; proved nothing erased | Refused until released |
| Canonical object: recorded, not sent | held, partly erased | Not sent again; stays unfinished (decision 3) |
| Canonical object: removed, not recorded | held, partly erased | One completes; removed once |
| Canonical object: recorded as absent | held, partly erased | One completes; removed once |
| Draft upload and remaining objects: before, after, after their rows | held, partly erased | One completes; removed once |
| Vendor erasure: recorded, not sent | held, vendor outcome unknown | Not sent; one completes, the reference is kept once |
| Vendor erasure: sent, answer not recorded | held, vendor outcome unknown | Sent once; one completes, the reference is kept once |
| Vendor erasure: answer recorded | held | One completes; sent once |
| Each new step of 24 December: before and after each outside call | held, partly erased | One completes; each file and each copy at the AI provider is removed once |
| Before the identity fence | held | One completes |
| Identity deletion: recorded, or about to be sent | held, identity present | Never sent (decision 2) |
| Identity deletion: sent, before or after settlement, at the finish | confirm the result | Two confirmations, one completion |

"Until released" matters. With [4455](../account-deletion-recovery/README.md) an administrator can release a claim 15 minutes after the attempt began, and the suite uses that. Without 4455 the product cannot release one.

A worker holding an old request, or waking after another finished, changes nothing. An old token cannot finish or release a newer claim. The original token, replayed, counts nothing twice and gets no second dispatch.

## Decisions for the owner

1. **Releasing a claim that never reported back.** **Decided, 27 December:** one administrator may, 15 minutes after the attempt began ([4455](../account-deletion-recovery/README.md)). It names the request and its generation; which attempt it released is in the audit record, not in the command. Still open: a claim also closes recovery for good, even where nothing was erased. Should a release that proves nothing was erased open it again? That needs a migration.
2. **An identity deletion that was sent and did not happen.** It is never sent again. May an administrator send it again, and on what proof that the first has finished? Accounts already stuck by the Saved collection need this answer.
3. **A canonical object whose removal was never confirmed.** It may have been sent, refused or lost. May an operator send it again after checking that the object is still there?
4. **A refused removal of post and story objects.** **Decided:** the deletion may finish only if the name of every file that may remain was stored. A list of files that cannot be read stops it, see [above](#two-more-reasons-to-stop). Still open: who closes a finished deletion that carries such a mark, and who looks at those files?
5. **Records the database refuses to lose.** For each: erase it, keep it without the name, or keep the account open?
   - Creator and Buddy ledger rows (C-11; [PR 592](https://github.com/portava/portava.app/pull/592) proposes one answer).
   - Rent-a-Buddy booking, payment, support, safety and studio records.
   - Evidence on a report the person filed.
   - Recaps of a shared moment they own.
   - Trust restrictions.
   - The chat of their own circle. **This stops everyone who owns a circle chat.**
   - A plan that belongs only to a subgroup they made.
   - Two captions in somebody else's moment that would become the same nameless row.
   - An unresolved dispute on a booking they made. This one stops the deletion only because nobody has ruled on it. **Some can never clear today.** Either person can report a booking, which opens a dispute and leaves the booking as it was. The only way to resolve one refuses a booking that is not `disputed`. The same tool refuses a `disputed` booking with two open disputes, or with none until one of them reports it. One such report holds the traveller's account until somebody corrects the record.
   - A booking that is agreed, under way or waiting for confirmation. **Decided:** it stops the deletion of both people, see [above](#two-decisions-of-the-owner).
   - A cover photo on an event, trip or circle that stays without the person, and the photos of a place that they sent in for everybody. **Decided on 24 December 2026: they go.** The owner approved groups 1 to 14 of the [table rulings](https://github.com/portava/portava.app/tree/claude/deletion-table-rulings-20261224/docs/qualification/deletion-table-rulings). Their steps empty the column just before the [folders](#three-steps-of-24-december) are read, and then nothing keeps the file. Until those steps are installed the row still shows the picture, and it stays. With a private join of both branches that was tried: the covers and the photos of places went, and nothing in this branch had to change for it.
   - A photo that only the evidence of a report still names. It stays, also after those rulings, and nothing ends that. The admin screens do not show it to a moderator today. How long is it needed? A lawyer has to say. The photos in the copy of a conversation around a report stay as well. The owner decided that on 24 December 2026, and since `5699894a6` the ruling for `telegraph_report_evidence.context` leaves the address of a stored file alone. Tried in a private join with every approved group and the group for reports in force: 18 of 18 such files stayed, and 9 of 9 for the reports that the person had filed.
   - **An open report against the person.** The report stays and leads to nobody once the account is gone. It stops nothing today; the admin report shows it (`open_reports`). Should it hold the deletion until somebody has reviewed it?
6. **An identity vendor that never answered.** **Decided:** the deletion finishes, and only a reference that leads to nobody is kept, see [above](#two-decisions-of-the-owner). A vendor that keeps **refusing** now ends the same way, after three times. Is that what you meant? Is three right?
7. **Old receipts.** May one with no confirmed result be closed by hand after checking the identity provider? And is a finished one from a worker that kept no record checked, or accepted as it is? The report holds both until you say.
8. **Open commitments this service cannot read** (next section). What should happen to each when the person leaves?
9. **A media record or an old post that nobody can correct** (the last column of the [table of reasons](#how-it-works-now)). Such a deletion waits for good, and the person can still be recovered. Three ways are open:
   - An administrator may correct it, with a reason that is kept. 4041 refuses that today even to the database owner, so it needs a migration.
   - The deletion lets the record go and leaves the file where it is, and the receipt says so. It needs a migration too, because 4041 lets a record go only after its files. A file of the leaving person could then stay for good.
   - Nothing changes, and each case is settled by hand. An old post of somebody else also goes when that person's account does. The others have no such end.

   Who decides for a generated cover? Other people may still see it on an event or a trip (see also covers in decision 5).

   In one case the person can no longer be recovered: when they break their own post after the last check (first entry under [Known limits](#known-limits)).

### What the two decisions leave open

Each has the answer that was built, so that the owner can change it.

- **A booking that is not agreed yet** (`pending`, `requested`) does not stop a deletion, even where the Buddy has already accepted the price and only the traveller's yes is missing. It goes with the account. It cannot be agreed once the deletion was claimed.
- **A provider that refuses, or cannot be asked,** holds the identity back until the third time, and for at least three days where our side can put it right.
- **How long is the anonymous reference kept, and who checks with the provider?** Nothing in the product removes a row or asks about one.
- **Is the table anonymous enough?** Whoever reads it learns that some person was once checked by that provider, and not who. The provider itself can tell from its own reference. Three things could still connect a row with a person here, all with direct access to the database: a backup from before the deletion; PostgreSQL's internal transaction numbers, which show which rows were written at about the same time; and a table with a single row next to a single receipt with the mark. Writing the rows later and in groups would close the second and make the third harder.

Codex owns whether the marks should move to a column of their own. That needs a migration, so none was added.

## What the service cannot check

Some private tables give the service role no read access. Two effects:

- **Shared trip funding, Roam outings, parties and trip links, and trip reservation links.** An open one disappears with the account or is left naming a person who is gone. The report lists these under `notChecked` and asks for a look before anyone executes. [target-check.sql](target-check.sql) counts them for open deletions.
- **`rab_rescue_responses` (4306).** This one would refuse the deletion, so it cannot be skipped. Without a read, **nobody with a Buddy profile can be deleted**: every attempt stops before the claim with `erasure_hold_not_permitted`. [4397](../../../artifacts/api-server/src/migrations/4397_rescue_response_deletion_read.sql) opens the one column that is needed, to the service role alone, and refuses to apply if anything wider is open. [The rollback](../../../db/rollback/2026-12-19-4397-rescue-response-deletion-read-rollback.sql) closes it again. A test runs the rollback, sees the deletion stop, applies 4397 twice and then deletes such an account.

The release has 4397, 4402 and 4403. Target receipts and rollback rehearsal are still required.

## Open defects outside the deletion

The December 19 integration addresses two paths that could lose the reference to a provider copy.

1. The session route checks for an open attempt before it contacts the provider. A concurrent insert may win after that check. The losing request receives 409 unless the saved provider and session match exactly. A link to a different attempt is never returned. A provider may still create an unused session before a failed insert. Reconcile historical orphan sessions with each provider and verify expiry of unused sessions.
2. Retention deletes eligible mock rows directly. Real attempts require an exclusive reference, a matching provider and mode, and a successful redaction request. Removal checks the original status, timestamp and identifiers again. A refusal, a changed record or an ambiguous reference leaves work pending and raises a maintenance error. A provider request can race with a webhook or another worker. Confirm replay behavior and provider outcomes in a sandbox before rollout.

## Not closed, and needed before deletion is on

The third review named the first six, and the seventh is left from answering it. The eighth came up on 22 December 2026, the ninth a day later and the tenth on 24 December. Points 5 and 6 are closed, and point 2 names what is left of it. Each of the others is a condition for turning deletion on.

1. **A refused Storage call still ends as completed**, with a mark and with the name of the file. Nobody is assigned to look at those names. Decision 4. A list that cannot be read stops the deletion now.
2. **A file that arrives after the last look, and a kept file that nobody needs any more.** The [folders](#three-steps-of-24-december) are read until just before the identity goes. An address for an upload stays valid for two hours, so a changed app can still send a file after that. A cover or the evidence of a report stays for good once its row is gone, because nothing looks for it. Three ways are open, and none is built: start a deletion only two hours after it was asked for, look again some hours later, or a regular job that clears the folders of ids without an account. The last one closes both.
3. **Content that stays while the receipt is clean.** Trip notes, event reviews, a trip with its private notes, reports the person filed with their photo, `locate_friends_positions`, `map_telemetry_events`. `check:deletion-coverage` counts 312 tables without a ruling (D6), of the 507 in the old dump. The schema has about 270 more now. That backlog has to be worked off first, and so have the ids in [leftoverIds.ts](../../../artifacts/api-server/src/lib/deletion/leftoverIds.ts).
4. **An open report against the person does not hold the deletion.** It is in the report. Decision 5. The number counts reports about the account. An older report about one of their posts names only the post, so it is not counted.
5. **Closed on 24 December:** an account that is being deleted [saves nothing new](#three-steps-of-24-december). What is left is under [Known limits](#known-limits).
6. **Closed on 24 December:** [AI drafts](#three-steps-of-24-december) and their private bucket have a step.
7. **36 columns are listed, not cleared.** In [accountFileColumns.ts](../../../artifacts/api-server/src/test/helpers/accountFileColumns.ts) they carry the reason "nothing was seen to put a file in, but not every writer was read". Read every writer of each. Collect the column if one of them can store a file's name.
8. **A server without the off switch.** [The off switch](#the-off-switch) keeps deletion off on servers of this version only. One from `main` (`9cb623a50`) or PR 827 (`6417cb3cc`) does not know it. Every server needs this version before anybody turns deletion on, and until then no administrator may start one. The same holds for a server that only makes AI drafts: one without this version stops for everybody at the first event for a draft that a deletion took.
9. **A credit that its payer never asked for.** With 4395 alone only its payer can settle it. An operator has no direct way: closing the payment and recording money for that credit are both refused. And somebody whose deletion waits cannot take it: the app shows them nothing but the recovery of their profile, and after the claim not even that. The deletion then stays refused until the whole payment went back. [A change of its own](../../../artifacts/api-server/src/test/db/fixtures/trailCreditReturnProposal.sql) sends the first credit of a payment back by itself, a day after it was first on record. A later one waits for an operator, who finds it on the list about a week after that. It also lets an operator take any of them over before that. Its server code is in the release and does nothing by itself. Its database part is a proposal without a number, and is installed nowhere. **The condition: it is installed, the background run of the Trail payments is on, and it was seen to work for an account whose content is gone.** The case for that is in `accountDeletionInterruption.db.test.ts`: a credit is first read after the claim, the attempt stops before the identity goes, the money goes back without the payer, and the next attempt completes. **What the person has to do before the claim: nothing.** Nobody has to ask them to look at a payment or to take a credit first. The refusal says that it goes back by itself, where an operator finds it, and what to do if it does not go back. Switch deletion off again before this change is undone: only the payer can settle such a credit then, as before.
10. **4399 has to be installed first.** The [write block](#three-steps-of-24-december) stands in the server only. In a database without [4399](../../../artifacts/api-server/src/migrations/4399_client_database_access.sql) somebody with the person's sign-in can write straight into about 180 tables with the app's public key, past the server. [target-check.sql](target-check.sql) counts the tables that this key can write (`tables_the_app_key_can_write`) and says `blocked` for a single one.

## Known limits

- **A person who can still sign in can break their own post after the last check.** They give it a malformed thumbnail path (an empty part is enough), or write an address for a thumbnail without its place and take the post down. The attempt then stops after the claim, at `erase_canonical_account_media`, and recovery is closed. Every later attempt stops at the check before the claim, for the same post. **Who can free it:** while the post is up, the person themselves or somebody with database access, by correcting that path. Once the post was taken down, nobody. 4041 refuses that even to the database owner, so it waits for decision 9. A test does both. The version at `c9cc0b6b6` did not look at such a path and finished. It is not let through here: the Storage client drops empty parts when it uploads, so the file that was meant can lie under another name, and the receipt would call it gone.
- **One attempt removes at most 100 media records, and starts none after 45 seconds.** It then ends unfinished, with recovery closed, although nothing went wrong. The reply says so and asks for the next attempt, which goes on with the rest. An account with 250 needs three, or more with slow storage, and an administrator has to start each one. A single record that takes longer than the 15 seconds that are left is still cut off. That reply stays "unconfirmed", because the removal may or may not have happened (decision 3).
- **An address with an unescaped question mark or hash.** A story or message that names a file by a full address or a relay address, with one of these signs inside the file's name, leaves the file behind with a clean receipt. In an address the sign ends the path. Only a reference without an address is followed past it. The app never makes such names.
- **Names with a sign that an address reads differently.** [target-check.sql](target-check.sql) counts the media records and the posts that have one, under `rows_whose_file_may_have_another_name`. Most of them are removed without trouble. A few are held, because somebody else has the other name, and the check cannot tell which. The upload routes make no such names, but a backfill keeps what it finds, such as `1.jpg?v=2`. Nobody has run this on production. Run it on each target before deletion is turned on, read only. To look at the rows themselves:

  ```sql
  SELECT 'media_assets' AS place, id, storage_bucket, ARRAY[storage_path, thumbnail_path] AS paths
  FROM public.media_assets
  WHERE concat_ws(E'\n', storage_path, thumbnail_path) ~* '[?#]|%[0-9a-f]{2}| (\n|$)'
  UNION ALL
  SELECT 'post_media', id, storage_bucket, ARRAY[storage_path, thumbnail_storage_path, feed_storage_path]
  FROM public.post_media
  WHERE concat_ws(E'\n', storage_path, thumbnail_storage_path, feed_storage_path) ~* '[?#]|%[0-9a-f]{2}| (\n|$)'
  ORDER BY place, id;
  ```

  The paths hold account ids, so the answer stays with whoever runs it.
- **An administrator's removal does not take a file under another name.** When Storage has `a b.jpg` and the record says `a%20b.jpg`, the clean-up job removes what the record names, finds the other file and marks the record `failed`. It does so on every pass, and prints `degraded`. The file stays, because it may be another photo of the same person, and a removal cannot be undone. The old version called this complete and left the file without a word. **Who can free it:** somebody with access to Storage, by looking at the file and removing it there if it is the same one. The next pass then completes. If a record or a post of somebody else has that name, the removal waits until theirs is corrected or gone (decision 9). A deletion of the whole account takes a free one by itself.
- **A record whose files were removed, and whose own file is back.** A removal that was once confirmed is never sent a second time, so the deletion of its owner stops at that record, after the claim, on every attempt. Older than this work. **Who can free it:** somebody with access to Storage, by removing that file. The next attempt then goes on.
- **The clean-up job for media compares with the owner of a record.** When the person who leaves is the one who sent the photo in for somebody else, it refuses, and the record stays `failed`. The deletion keeps no file that way: it cannot finish while the record is there, and its next attempt removes the file. After a worker that vanished, that attempt has to wait for decision 1. An administrator's permanent removal of such a single record is refused as well, every time the job tries it. No code here writes a record whose owner and uploader differ. The job looks at up to 200 failed and 200 waiting records in one pass, the oldest first. It does not look past them, so with 200 refused records in front, what is behind them waits until the next attempts of those deletions. The job says so (`refused`, and `pageExhausted: false`). Looking past them is left for later.
- **A hold that appears between the last look and the identity deletion** is refused by the database since 4403, for a booking, a dispute, a no-show and a Trail payment, up to the moment in which the identity deletion is recorded as sent. **A payment that starts after that moment is not refused**, and the identity goes. A new booking still is. The holds that follow from a foreign key were refused there before. An unreadable table or a file conflict in that moment is not.
- **A deletion that an older worker claimed before 4402** can have a booking under way. Its next attempt stops at the first check, with recovery already closed. None should exist, because deletion is off.
- A hold written after the second read and before the third is met only once the content is gone. Two people with captions on one moment can reach this: when the first is deleted, their caption takes the nameless place, and the second can no longer lose their name. Closing the gap needs a lock or a fence in a migration. Relaxing the unique key instead would let a moment collect nameless duplicates, so do not do that.
- A verification started between the last vendor check and the identity deletion is not seen. The same lock would close that.
- A stop just after the claim erases nothing and still closes recovery. Undoing that needs a migration (decision 1).
- A receipt stamped exactly `2026-12-18.3` cannot vouch for a verification that had only a session id. None should exist, because deletion is off. [target-check.sql](target-check.sql) lists the versions it finds.
- If Storage refuses a removal and another list then cannot be read, the attempt stops. A retry removes every object, but the `storage-unconfirmed` mark can stay. It asks for a check that is not needed. It never hides a leftover.
- **A reference that cannot be opened holds the deletion for good**, until somebody corrects the key or the reference. Recovery is closed by then. The same holds for a list of more than 500,000 rows, because reading ends there. No account comes near that.
- PostgreSQL rechecks a row that loses two references in one deletion, and refuses if its parent has already gone. Which goes first depends on the order the keys were created in. Eleven tables have that shape. The moment contributions were the only ones an ordinary person could reach, and they are fixed. A test lists the other ten with the reason each is safe, and fails if a new one appears.

- **What a running request saves between the last look and the removal of the identity can stay.** Those are milliseconds. A post or a message loses its author with the identity. A note of the assistant or an AI draft would stay for good, because their tables have no foreign key to the person. A foreign key with a cascade for `compass_memories.user_id`, and a check of the owner in `media_generation_reserve`, would close it. Neither is written.
- **A changed app can upload straight into its own folder** in `post-media` after the claim, and for up to an hour after the account is gone, as long as its sign-in is valid. A rule on `storage.objects` that asks for an active profile would close it. It is not written.
- **A running Safe Return goes with the account**, and the people who wait are not told. A Buddy alert that names the person's own booking holds the deletion.
- **The pictures of official posts go with the administrator who made them.** Such a post belongs to @portava, and its media records belong to the administrator. When that person is deleted, the post stays up without its picture. Older than this work. Until it is changed, move the pictures first.
- **Files in quarantine are not read.** An operator can move files that nothing names to `_quarantine/<date>/` in the same bucket ([planStorageQuarantine.ts](../../../artifacts/api-server/src/scripts/planStorageQuarantine.ts)). The person's folder is then further down in the name, and the step does not look there. They go when the quarantine is swept, 90 days later, if somebody does that. The bucket `rent-buddy-landmarks` is not read either: no code of the server writes to it.

## What Storage says about a file that is gone

Storage answers HTTP 400 for a file that is not there, with `statusCode: "404"` and the message `Object not found` in the body. The code used to wait for HTTP 404 with `NoSuchKey`, which this Storage never sends. It now accepts the real reply, and only from a client that is shown the bucket. Anybody else gets the same words for a file that is there, so from them it proves nothing.

This was measured in a [run in GitHub Actions](https://github.com/portava/portava.app/actions/runs/51016136345), against the Storage servers 1.112.4 and 1.112.28, in a local project that existed only for that run. The fake storage of the tests gives the same reply now. Names with `#` or `%` were refused at upload there. Such a file ends up in doubt, and is not counted as removed.

**Still open:** a hosted project was not asked. Compare one reply for a missing key from a sandbox project before deletion is turned on.

## Retired proposals

4365 and 4366 stay retired. Neither is in this branch and nothing was taken from them. [target-check.sql](target-check.sql) reports `blocked` if any function, column or ledger row of either is found on a target.

## Before release

1. Run [target-check.sql](target-check.sql) on each target as the database owner. It is a read-only transaction that returns counts and object names. It stops with an error rather than count under row-level security. Open every receipt it counts in the report. It also counts, under `rows_naming_a_file_not_known_to_be_theirs`, the media records with a file that would stop the deletion of their person, and the `post_media` rows with a file that such a deletion would leave behind. It asks the database for the same list as the worker. The [table of reasons](#how-it-works-now) says which of them can be corrected first. A cover that the app drew itself (`generated-visuals/…`) can be among them, with the host of the event as its owner. Count again just before deletion is turned on.

   It also answers `blocked` unless the key from a trip to its owner, `trips_owner_id_fkey`, only empties the owner (`confdeltype` is `n`, from 2139). Where that key still cascades, the trip goes with the person, its history refuses that, and the deletion ends stuck after everything else was erased. To look at the key alone, read only:

   ```sql
   SELECT conname, confdeltype FROM pg_constraint
   WHERE contype = 'f' AND conrelid = 'public.trips'::regclass AND conname = 'trips_owner_id_fkey';
   ```
2. Verify the [provider follow-ups](#open-defects-outside-the-deletion). Apply 4397, 4402, 4403 and 4411 after release approval, in this order, and 4395 before 4403: 4403 asks a function of 4395 whether a Trail payment is settled, and stops with an error where it is missing. Later versions of 4395 have to keep `trail_fare_settled`, and for 4411 also `trail_fare_open_case` and `trail_fare_return_owed`. 4411 does not install on a 4395 without them. Stop every older worker before 4403, and the clean-up of failed checks with it: an older one writes its requests where the new one does not look. Apply them with the migration runner, because the server looks for the receipts of 4402 and 4403 and not only for their functions. The target check does not look at receipts. 4411 has no entry on the server's list of reviewed migrations yet. The worker refuses every deletion where one of the three is missing, and the clean-up stops without 4403. Settle the read for the other private tables, and compare the Storage reply of a hosted project. Configure the identity provider that issued the stored verifications. Without it, every deletion of a verified person waits for days before the identity goes, and the provider is never asked. Only one provider can be configured at a time, so a person checked by two needs an attempt under each.
3. Deploy one version at a time, and no older worker beside it, the merged version included. That one goes on after a vendor refuses, and erases an open dispute. 4402 refuses its claim while a booking is under way, but nothing stops it from losing a reference. Start no new attempt, wait until no request is `executing`, then stop the older workers. Stopping one in the middle leaves a claim that nothing can release (decision 1).
4. **The Persona adapter is corrected, and not tried.** It used an address that Persona does not document. It now sends `DELETE /api/v1/inquiries/{id}` ([reference](https://docs.withpersona.com/api-reference/inquiries/redact-an-inquiry), read 18 December 2026). What counts as an answer follows the documentation of [Stripe](https://docs.stripe.com/api/identity/verification_sessions/redact), Persona and [Sumsub](https://docs.sumsub.com/reference/deactivate-applicant-profile), read 19 December 2026. Compare each with one real answer from a sandbox before its key is certified.
5. Still unverified with real services: how Stripe, Persona and Sumsub answer a second erasure request, or one for a session that was opened and never used (a refusal costs that person's deletion three attempts), Supabase Auth error shapes and timing, and the report on a device. The admin deletion screen on the release branch now shows this report (`travel-buddy-standalone/app/admin/deletion-requests.tsx`). It was read against this version: it accepts every phase, next action and reason the report can send.
6. `intel_evidence.media_asset_id` would also refuse to be emptied, because that table is append-only. No application code writes the column today.
7. Find out whether the hosted Storage ends an address at a semicolon, as some versions of its web framework are said to do. Upload a file to a sandbox bucket with `1;a.jpg` put into the address as it is, and look at the name it got. If that is `1`, a record with such a name leaves its file behind with a clean receipt. `otherReadings` in `purgePaths.ts` and the two patterns in `target-check.sql` then need that sign as well.

## Rollback

1. From now on no administrator starts a deletion.
2. Wait until [no attempt is running](#is-an-attempt-still-running). Turning the switch off needs a restart, and a restart cuts off a running attempt.
3. List the requests that are `failed` or `executing`: `SELECT deletion_request_id, status FROM public.user_deletion_requests WHERE status IN ('failed', 'executing');`. Such a person can neither be recovered nor be erased to the end while the switch is off. Whether a `failed` one is finished first, as the one exception to step 1, is for the owner to say. Their overdue identity checks wait too: the clean-up of failed checks leaves them to the deletion and does not count them.
4. Turn [the switch](#the-off-switch) off on every server and restart them.
5. Open the report of every unfinished request before anything is reverted. The report goes with the code, and so does the switch. From then on step 1 is all that keeps deletion off: a version from `main` needs no migration after 4043.

- To undo this follow-up only, revert its merge. That returns to the version in PR 850, with the faults listed at the top.
- To undo all of it, revert the changes under `src/services/accountDeletion`, in `providerErasure.ts`, and in `routes/admin.ts`, `routes/adminDeletionReconciliation.ts` and the lines of `routes/index.ts` that mount it. They go together: `admin.ts` does not load without the new files. The release merges also carry other work, so do not revert those whole.

There are four schema changes. [The rollback of 4411](../../../db/rollback/2026-12-22-4411-trail-payment-operator-hold-rollback.sql) comes first. Run [the preflight of 4395](../rc-capture-withdrawal/preflight.sql) before it, while everything is still installed: it says whether money still has to go back. **Go on only if its reason is `Not ready: 4411 is installed`.** With any other reason leave 4411 on and settle that first. The rollback of 4395 refuses then as well, but it can say so only once 4411 and 4403 are off, and from that moment the database itself lets the payer go. **If it refuses all the same, install 4403 and then 4411 again before anything else.** Where the change of point 9 is installed, [its rollback](../../../artifacts/api-server/src/test/db/fixtures/trailCreditReturnRollbackProposal.sql) goes right before that of 4395. The rollback of 4411 removes its own two triggers, the operator check and the migration receipt. The guard installed by 4403 stays unchanged. The current 4403 rollback refuses while 4411 is present. The historical rollback test also checks that reinstalling 4403 cannot silently remove the operator check. A case that an operator closed is recorded by 4395 and stays closed. This worker then starts no deletion. An older one would let the payer of such a payment go. [The rollback of 4403](../../../db/rollback/2026-12-19-4403-account-deletion-open-ends-rollback.sql) writes the record of requests back to where the older worker reads it, so that this one does not ask twice. It keeps the list of finished deletions to check, and what was said when one was closed, for as long as they hold anything. It removes the migration's receipt. Run it after the rollback of 4411, and before those of 4402 and 4395. If 4395 goes first, the question about Trail payments fails. The worker takes that for a hold it cannot read and stops before the claim, so nothing is erased, but no deletion can start. [The rollback of 4397](../../../db/rollback/2026-12-19-4397-rescue-response-deletion-read-rollback.sql) removes no data except the migration's receipt; without the grant, a Buddy's deletion stops before the claim. [The rollback of 4402](../../../db/rollback/2026-12-19-4402-account-deletion-owner-rules-rollback.sql) removes the two booking rules and the migration's receipt, so that the migration runner would offer the file again. It keeps the table of references for as long as it has a row. It refuses while 4419 is installed: roll that one back first. Stop the workers first. This version then refuses to start, and an older one would erase a booking that is under way. To undo only the two decisions, revert the one commit of `claude/rc-erasure-owner-decisions` and run that rollback. A copy whose provider never answered then holds the identity again. The commit also has the answers to the last two reviews, so those go with it. The vendor records go with the profile.

**Run no deletion on an older worker, neither a first attempt nor a retry.** The protections stop with the code:

- It erases without looking for holds, or without looking for disputes. A dispute is then gone for good. Before PR 850, a ledger row left the account erased and stuck.
- It overwrites a marked version with its own and gives no warning, so the mark is lost. This was checked by running the older worker on a marked receipt. Find them first: `SELECT deletion_request_id FROM user_deletion_requests WHERE worker_version LIKE '%+%'`.
- It leaves copies of photos in Storage, and can finish with messages still stored.
- It can ask the identity vendor a second time, or remove the last record that names the vendor's copy.

### Is an attempt still running?

`executing` does not say. An attempt gives no sign of life, `execution_lease_expires_at` is always `infinity`, and `execution_started_at` is when the first attempt began. When the attempt that holds the claim began is in its audit row. Read only:

```sql
SELECT r.deletion_request_id, a.created_at AS this_attempt_started, r.execution_subject_id IS NOT NULL AS identity_deletion_prepared
FROM public.user_deletion_requests r
LEFT JOIN public.moderation_actions a ON a.action_type = 'account_permanent_deletion_authorized' AND a.metadata->>'execution_token' = r.execution_token::text
WHERE r.status = 'executing' ORDER BY a.created_at NULLS FIRST;
```

- **It was interrupted** if every server process that reaches this database started after `this_attempt_started`. An attempt lives in the process that claimed it, and nothing takes it up again. Allow some minutes for clocks that differ.
- **It may be running** in every other case. It has ended once the request is no longer `executing`, or once the administrator who started it was told how it ended. If the administrator lost the connection, it goes on without them. No time is known after which it must have ended.
- **`this_attempt_started` is empty** once the profile is gone, because the audit row goes with it. If `identity_deletion_prepared` is true as well, only the result is still open. "Check deletion result" confirms it and erases nothing.

Stopping a server cuts off a running attempt at once. There is no orderly shutdown that waits for it, and the claim then stays, see decision 1.

## Commands and results

From `artifacts/api-server`, on disposable PostgreSQL 17 databases with the migrations through 4396, and 4397 and 4402. The results for the repairs are [in a table of their own](#results-for-the-repairs), with every migration of the release at `cd57ccb81` and 4403. `LOCAL_DB_URL` used the `localhost` host that CI uses. CI runs PostgreSQL 16.

```bash
node --import tsx/esm --test src/test/db/accountDeletionInterruption.db.test.ts
```

| Check, before the repairs | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 148 pass |
| `accountDeletionTargetCheck.db.test.ts` | 16 pass, two of them from the release branch |
| `accountDeletionRecovery.db.test.ts` and `accountRecovery.db.test.ts` | 82 and 58 pass |
| 832 unit files: every one that loads the code that changed, and those that scan the source | 19,192 pass, 1 skipped, on the version before the answers to the last two reviews. Four files refuse to start without the hosted test database |
| 226 unit files: every one that loads what those answers changed, on this version | 5,874 pass, 1 skipped. Two of them, `eventFailedReads` and `mediaSqlRunner`, failed on an overloaded computer, the first one twice. Their steps have time limits. Both pass on a quiet one |
| The other database suites that load the media service: `postcardCanonicalLifecycle`, `postcardCaptureUpload`, `mediaAssetRetirement`, `layoverObjectiveErasure`, `layoverPressedErasure` and `layoverServiceAuditBoundary` | 313, 40, 3, 2, 8 and 7 pass |
| 20 component test files of the admin app | 396 pass, and the app typecheck is clean. Run at `7135be97a`; the app has not changed since |
| `accountDeletionMediaBoundary.native.test.ts`, with PostgreSQL 17.11 | 15 pass. One failed on the release branch before `24952fc8b`, see below |
| `schemaColumnProductionScan.test.ts` and `selectEmbedForeignKeyScan.test.ts` | 22 and 17 pass before the merge of `9cf0f95f6`, 20 and 16 after it. The three that fail name `rentBuddySafetyAlerts.ts`, `adminOwnCases.ts` and `buddySafetyAlertNotifier.ts`, and fail on the release branch too |
| Source typecheck | Clean |
| Test typecheck | 860 errors, two of them in `adminProfileActions.test.ts`, which were there before. After the merge 871. All that go beyond the allowed number are in three Trail files that need the package `fast-check`, which is not installed here |
| `before-after.test.mts` | 0 of 16 at `6b60c992b`, 7 at `746b29612`, 10 at `ad229d2e4`, 14 at `c9cc0b6b6`, 16 now |

To check that the tests can fail, the code behind a protection was removed in a throwaway copy. All 19 removals for the first part of this follow-up, all 18 for the second, all 45 for the third review, all 44 for the one after it, all 9 for the changes that followed, all 21 for the next ones, all 24 for the ones after and all 45 for the two decisions made a test fail. So did all 38 for the answers to the last two reviews, the thirteen that the reviewers had named among them. For 4397 the failing check is its own: it refuses to apply when the grant is wider. Two of the earlier removals, five of those 44 and two of the 45 for the two decisions had survived at first, so a test was added for each. A reviewer found one more without a test, the search for an upload that a media record names only by its smaller copy. It is among the 21.

Each of the 78 writes of one deletion was also refused once, last at `66074f955`. 39 of those deletions still finished, and none left a row or a file that the check looks at. In each, the cascade clears the rows the refused step would have removed, or the receipt carries a mark. An earlier version of this page said 79, which counted a read.

An earlier version of this page gave 5,054 and 396 passes for the unit files. Those runs used `--test-force-exit`, which can drop tests from the count without saying so. The figures here come from runs without it.

**The release branch at `9cf0f95f6`** had changed the same lines of `erasureHolds.ts` as PR 855. It had moved its reads to `erasureHoldReads.ts`, one for each table and written out. The conflict is resolved on `claude/rc-erasure-reconciliation-r5`, which is the head of PR 855 plus that release, and `claude/rc-erasure-owner-decisions` takes it from there. Both changes are kept, with one more table in that list, `moderation_reports`.

The release read `trust_restrictions` directly, which `check:trust-table-ownership` refuses. The Trust service now answers the question itself (`restrictionsCiteTrustEvents`): yes, no or unavailable. Unavailable stops the deletion, as it did before. Seven ways to break this and the new read were tried, and each made a test fail.

The results in the table are from before this merge unless it says otherwise. After it, the suites about deletion and recovery, `rabPlanWriteDeadline` (17 pass), the native media suite and the sixteen cases were run again and pass. `postcardCanonicalLifecycle` passed in full on `-r5`. On this branch three of its cases failed, two with a time limit, on an overloaded computer. They pass when repeated on their own. A full pass on the merged version is left to the hosted run.

A hosted run of this branch at `60bc5ee63`, where the release was merged in directly, passed every job except the unit suite. There 25 tests fail, the same 25 as on the release branch itself.

59 of 61 repository guards pass on the merged version. The other two:

- `check:census-freshness` names `accountDeletionInterruption.db.test.ts`, `accountDeletionTargetCheck.db.test.ts`, `rabPlanWriteDeadline.db.test.ts`, `purgePaths.ts` and `telegraph-phase0-inventory.md`, whose count of migrations includes 4397 and 4402. All five are from this change, and the acknowledgement is Codex's to renew.
- `check:layover-stored-replay` needs an argument, so it was not run.

**Changes to existing tests.** Each one follows a rule that changed, and no threshold moved.

For the last two reviews:

- `mediaDerivativeCleanup.test.ts`: the two cases about a file under another name are five now. The results they expected are the same. They also look at the reason that is given, and at what happens once the file was removed by hand.
- `accountDeletionTargetCheck.db.test.ts`: a record with a percent sign in its name made the answer `clear`. It is `review_receipts` now, because the file may have another name.
- `accountDeletionInterruption.db.test.ts` and `accountDeletionMediaLifecycle.test.ts` have new cases only.

For the two decisions of the owner:

- `accountDeletionInterruption.db.test.ts`: the cases in which a vendor never answered expected the identity to stay, and expect a finished deletion now. The cases in which a booking under way held nothing expect the stop. The stand-in for a recorded vendor answer is gone, because nothing needs one any more.
- `accountDeletionReconciliation.test.ts` and `adminProfileActions.test.ts`: the same two rules, and the reference may no longer stand in a reply.
- `accountDeletionCascade.test.ts`, `accountDeletionRecovery.db.test.ts` and two fixtures: one more question is asked before the claim, whether 4402 is in place.
- `accountDeletionTargetCheck.db.test.ts`: cases for the key from a trip to its owner, for 4402 and its rollback, and for the count of kept references.
- `rabPlanWriteDeadline.db.test.ts`: a new case, once for the traveller and once for the Buddy, for every way of booking. The file has the plans, teams and handoffs already, and its other cases are unchanged.
- `rentABuddy.test.ts` and `rabLifecycleTransitions.test.ts`: one new case each, for the 409.
- `accountDeletionCascade.test.ts` and `capabilityRegistry.test.ts`: a new case and a new row for a database without 4402.
- `unappliedSchemaReads.json` and `checkProductionDrift.ts` name what 4402 adds, with the reason why it is safe where 4402 is missing.

For the rest of this work:

- `unappliedSchemaReads.json` gives the reason why reading `post_media.recovery_snapshot` and calling `media_permanent_purge_paths` (both 4041) is safe where that migration is missing: the deletion refuses before its claim there, and the report falls back to the record's own two paths.
- `accountDeletionRecovery.db.test.ts`: the list of calls around a lost claim has the new read before the claim.
- `telegraphSharedCardReaders.test.ts`: one more reader of message texts is listed, see Hosted CI below.
- `mediaDerivativeCleanup.test.ts`: its fake can refuse the claim of one record. A new case has a fake of its own.
- Every fake storage that answers the media service now reads a path the way Storage does, through `helpers/storageAddress.ts`. They used to look up the text they were given, so an escaped key with a letter outside ASCII counted as missing. The Unicode case of `postcardCanonicalLifecycle.db.test.ts` also has a `?` and a `%3F` in its keys now, and fails when the service does not escape them.
- The in-memory fakes of the deletion tests answer that read. `accountDeletionPostMediaUrls.test.ts` names its restored file the way a restore does. It used to pass a shape that no restore writes, and that one is now reported as unclear.
- `checkMemoryTableOwnership.ts` asks for a written answer about every file that names one of the two memory logs. The interruption test and `accountFileColumns.ts` have theirs.
- `accountDeletionRecovery.db.test.ts`: the attempt from before counts were recorded now carries the erasure marker, as every worker that could claim a request wrote it first. Its assertions are the same. A new case covers the same attempt without the marker.
- `accountDeletionInterruption.db.test.ts` and `accountDeletionReconciliation.test.ts`: earlier attempts that had erased something carry the marker too. A vendor that did not answer now stops the deletion before the identity, so the cases that expected a finished deletion expect that stop. The report offers another attempt there instead of telling the reader to wait.
- `accountDeletionReconciliation.test.ts`: its media records have a size, a version and a bucket now, as every real one does.
- `adminProfileActions.test.ts`: its fake can hold a verification and refuse one database function.
- `accountDeletionOrphanedMedia.test.ts`: it recorded as a known gap that a passport memory's photo is kept, because the row survived. The row goes with the identity now, so it expects the photo to go, and to stay when only content is removed.
- `accountDeletionEvidenceMedia.test.ts`: the copies of an evidence photo go with it.
- `accountDeletionPagination.test.ts`: one more read of messages, for albums.
- `accountDeletionCascade.test.ts`: the profile photo in the fixture has the path the app really writes. The old one carried no owner, and a file without one is not removed.
- `accountDeletionTargetCheck.db.test.ts`: two cases about a missing Buddy read first take that read away, because 4397 grants it.
- `accountMediaDeletionFixture.ts`: PR 850 made the settlement ask whether the identity is still there, and the fixture of the native media suite did not pass that question on. One of its 15 tests failed on the release branch until `24952fc8b`, which made the same correction. Only the fixture was wrong. Its media record now lies in the folder of whoever uploaded it, as a real one does.
- `accountDeletionCascade.test.ts` again: three made-up paths (`p/1.jpg`) now start with the person's id.
- `accountDeletionMediaDebt.test.ts` and `accountDeletionMediaLifecycle.test.ts`: five cases make one read of `media_assets` fail. They now name the read they mean, because the new hold reads that table earlier.
- `accountDeletionReconciliation.test.ts`: the sentence about a no-show stands in the text it expects. This file had failed since `7135be97a`, and the earlier list of results on this page missed it.

**Hosted CI.** The [run](https://github.com/portava/portava.app/actions/runs/50398412984) for `c9cc0b6b6` failed. Test by test, its failures are those of the release branch at `03b549b62` ([run](https://github.com/portava/portava.app/actions/runs/50356243129)), and one of our own: `telegraphSharedCardReaders.test.ts` keeps a list of every place that reads message texts, and the deletion's search for album files was not on it. It is now, with its reason. The additions to that file and to `accountDeletionCascade.test.ts` stand on lines that were there before, because other documents cite both files by line. The [run](https://github.com/portava/portava.app/actions/runs/50413172284) for `67688b312` has no failing test that the release branch does not have, and its native media suite passes, which failed on the release branch at that time. The local list of files on this page had missed that test. The [run](https://github.com/portava/portava.app/actions/runs/50431356862) for `66074f955` failed in one job, with three cases of `postcardCanonicalLifecycle.db.test.ts`. The release branch passes them. The service was right to escape the keys, and the fake in that suite did not undo it, see above. The local list had only the database suites that name the deletion. It now has every one that loads the media service. The part after `c9cc0b6b6` was first pushed to a branch of its own without a pull request, where "CI (live DB)" does not start. Five earlier runs of that workflow were cancelled on PR 855 before any step reached the shared database. The owner has since allowed it to run for that pull request, and runs are left to finish. A pull request run applies no migration there, so 4397 stays off the shared database. The [run](https://github.com/portava/portava.app/actions/runs/50448198002) for `543ee45f7` failed in the same three jobs as that of the release branch at `24952fc8b` ([run](https://github.com/portava/portava.app/actions/runs/50423937620)) and skipped the same two, which says nothing about a deletion. Compared line by line, two things differ: 4397 is one more file that waits to be applied, and `check:census-freshness` names the four files of that commit. Both runs stop at 4383, which is not from this change.

**MSW was not added.** It is not installed, and CI installs from a frozen lockfile. Every worker process installs the same local handlers before it loads the service, and any other host is refused.

**Not run here.** `memoryLifecycleLive`, which needs the hosted test database. No real provider, shared database, device or deployment was used.

### Results for the repairs

22 December 2026, on the release at `1807b8000` with the corrected tests. It has the repairs of 4403 and those of 22 December. A disposable PostgreSQL 17.11 held every migration of that release, with two exceptions: 3982 needs the extension `vector`, and the `pg_cron` line of 4026 was left out. Neither is installed here.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 168 pass |
| `accountDeletionRecovery.db.test.ts` and `accountRecovery.db.test.ts` | 82 and 58 pass |
| `accountDeletionTargetCheck.db.test.ts` | 17 pass |
| `postcardCanonicalLifecycle.db.test.ts` and `postcardCaptureUpload.db.test.ts` | 313 and 40 pass |
| `mediaAssetRetirement`, `layoverObjectiveErasure`, `layoverPressedErasure` and `layoverServiceAuditBoundary` | 3, 2, 8 and 7 pass |
| 46 unit files: every one that names the code that changed, and the scans of the schema | 1,385 pass, 1 skipped (an earlier version of this line counted one file twice). `mediaDerivativeCleanupSql.test.ts` needs PGlite, which is not installed here |
| Three test files of the admin app: the deletion screen, the list of receipts and the admin service | 83 pass |
| Source typecheck of the server and of the app | Clean |
| Storage replies, [run in GitHub Actions](https://github.com/portava/portava.app/actions/runs/51016136345) | Every expectation held on 1.112.4 and 1.112.28 |

In a first run, on an overloaded computer, one case of `accountRecovery` and one of `postcardCanonicalLifecycle` failed, the second with a time limit. Both files pass in full when repeated.

The hosted run of the repairs before they were merged ([CI](https://github.com/portava/portava.app/actions/runs/51018888499), `028639461`) found two mistakes of ours that the local runs had missed: the test of the admin service named above, and seven type errors in `accountDeletionReconciliation.test.ts`. Both are corrected. It also showed that lines cited by `census-media.md` had moved. The release has corrected that.

**Changes to existing tests for the repairs.** The fake storage gives the reply that was measured. The tests of the list of receipts expect every kept name, and those of closing expect how many names were shown. No threshold moved, and no case was taken out.

### Results for the two blocks

22 December 2026, on the release at `b570db444`. The interruption, target check and two layover suites, `layoverPressedErasure` and `layoverServiceAuditBoundary`, were repeated at `9c76a11d5`. The database is of the same kind as above, with 4411 applied by hand. What was repeated after 4411 was aligned with a closed case is in [a table of its own](#results-with-the-revised-4395).

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts`, 15 cases more | 183 pass, seven times in full |
| `accountDeletionRecovery.db.test.ts` and `accountRecovery.db.test.ts` | 82 and 58 pass |
| `accountDeletionTargetCheck.db.test.ts`, one case more | 18 pass |
| `postcardCanonicalLifecycle.db.test.ts` and `postcardCaptureUpload.db.test.ts` | 313 and 40 pass |
| `mediaAssetRetirement`, `layoverObjectiveErasure`, `layoverPressedErasure` and `layoverServiceAuditBoundary` | 3, 2, 8 and 7 pass |
| 46 unit files: every one that names the code that changed, and the scans of the schema | 1,392 pass, 1 skipped, as above |
| Source typecheck of the server | Clean |
| 62 repository checks | 60 pass. `check:census-freshness` wants a review recorded for two changed test files and for the regenerated count of migrations in `telegraph-phase0-inventory.md`, which is for the integration. `check:layover-stored-replay` needs an export that is not here |
| 4411 after 4409, before it, and each rollback alone | Both guards hold in every order, and neither rollback touches the other rule |

Earlier runs on an overloaded computer were not clean. Six cases of the identity provider and one of a post failed or ran out of time, and two of `postcardCanonicalLifecycle` met a busy lock and a time limit. One layover suite could not restore its database. All of them pass when repeated.

The failures around the provider fit a fault in our own test provider, although no single one was traced to it: it closed a connection after a few idle seconds, and a worker that had stood still sent its request into it. Measured apart from the suite, 8 of 29 such requests were lost, and none without that limit. The limit is gone from the test provider.

The new cases of the interruption suite:

- Every state of a taken payment against the question of 4411, and against the operators' list of 4395.
- The question fails, or its answer is lost, before the claim, right after it, and before the identity goes. The next attempt finishes.
- The payment comes to need an operator just before the claim, while a worker is dead, or just before the identity goes. Two workers that compete afterwards both stop, and one of them finishes once the money is back.
- A worker is killed before the name of a file is stored, after it, and once the first rows are gone. A row or the list gives the name each time.
- Storing the name fails, or its reply is lost. No row goes, and the next attempt stores it once.
- Four lists of files that cannot be read. The rows stay, and the next attempt removes every file.

### Results with the revised 4395

22 December 2026, PostgreSQL 17, one computer, synthetic people only. The release has the older 4395, on which 4411 does not install. So the suites ran on copies of this branch with the revised payment files laid over it. `A` is `9648108fb` (4395 `514afd683e13`, 4403 as in the release). `B` is `A` with the changed 4403 of `41df61bf0` (`c7c37d2ea29c`). `C` is a later draft of 4395 that was not published yet (`b8a6b670a7f9`), with 4403 as in the release.

| Check | A | B | C |
|---|---|---|---|
| K45 of `1a6246c93`: the payer is held until an operator closes the case | Pass, asked with the question of 4411 instead of that of 4403. The first 4411 fails | Pass, as it stands. The first 4411 fails | Not run |
| `accountDeletionInterruption.db.test.ts`, 6 cases more | 189 pass | 16 payment cases: 10 pass, and 6 once the name of the hold is changed (below) | 189 pass, before the last change to one test |
| `accountDeletionTargetCheck.db.test.ts` | 18 pass | Not run | 18 pass |
| `accountDeletionRecovery` and `accountRecovery` | 82 and 58 pass | Not run | Not run |
| `layoverPressedErasure`, `layoverServiceAuditBoundary` and `layoverObjectiveErasure` | 8, 7 and 2 pass | Not run | Not run |
| 4411, 4403 and 4395 undone and installed again, in the right order and with 4403 undone first | Same functions, grants and triggers as before | The same | The same |

47 unit files pass (1,414, 1 skipped), and the source typecheck is clean.

- **The first full run on `A` had one failure in 189.** A test altered a table while the identity deletion of the case before it was still finishing, and the two locked the same tables in opposite order. That test waits for it now. The run after that passed in full.
- **With the changed 4403 both questions say yes for an open case.** Nobody is let go who should be held, and closing the case releases them. But the database asks 4403 first, so the administrator reads that the payment is still open and waits to be taken, cancelled or refunded, which is not so. With 4403 as in the release they read what is the matter. 4411 needs no change in 4403.
- **Four guards were broken on purpose, and the cases noticed each:** the reasons asked one by one (5 cases fail), no hold for a refund that never arrived (3), a closed case that ends that hold as well (2), and a hold for everybody on the trip (2).

### Results with money returned by hand

22 December 2026, PostgreSQL 17, one computer, synthetic people only. The release rehearsal at `e712315bb`, with the 4395 `3f9710f8241b` (its rollback `df3a64958b4d`) and the registries that go with it, in a copy outside the repository. That 4395 is not published, and its review is open. 4403 and 4411 are as in the rehearsal. Nothing ran on hosted CI.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts`, four cases more than on the rehearsal | 216 pass |
| `accountRecovery` and `accountDeletionRecovery` | 60 and 82 pass |
| `accountDeletionTargetCheck`, `layoverPressedErasure` and `layoverServiceAuditBoundary` | 21, 8 and 7 pass |
| 35 unit files that start a deletion, read its refusals or check the registries | 721 pass |
| `certifyPostconditionAmendments` and `capabilityRegistry` | 633 and 88 pass |
| The four new cases on the 4395 before it (`60ba92229a0e`) | All four fail. Three of them because it lets the person go too early, the fourth because it does not know that answer |
| 4411 broken on purpose in five ways | Each is noticed |

Only with the 4395 before it, and not repeated: six more ways of breaking 4411, each noticed; 4411, 4403 and 4395 undone and installed again in every order; `trailWithdrawalFence` (70 pass) and `layoverObjectiveErasure` (2 pass).

`memoryLifecycleLive.test.ts` was started as well. It refuses to run without a live database.

The new cases:

- A refused refund and one that failed later: closed, a part by hand, all of it, an entry that is corrected, and the rest from the provider. Held and on the operators' list are compared at each step, and somebody else with a payment of their own stays held throughout.
- The provider returns the money after all, on top of what was sent back by hand. It holds until an operator has closed it.
- An entry is corrected just before the claim, and just before the identity goes. The database stops both. Afterwards the deletion completes, and the entries stay.
- Each trigger of 4411 off, missing, renamed, bound to another function or on for replicas only. Once with a trigger that is really off, through the administrators' route.
- 4395 gives an empty answer about a payment.
- A refused refund whose case was closed, and the same money credited once more: nothing was sent by hand, the later one arrives, an operator says that it is the same money, and takes that back.
- A credit that nobody asked for, once an operator said that nothing was sent for it. It ends when the payer takes it, or when an operator sends it.
- A refund that stands for one that was refused, while it is refused itself, and two that would stand for each other.
- A sum that an operator promised when they closed the case. A part of it, another case that asks for the same, and a promise that is taken back.
- The payer's bank decides for them after an operator recorded money.
- An entry is corrected in the same moment as the claim, as the last step, and just after it.
- The provider returns money by itself, first a part and then the rest. An operator says that it was the refused refund, which covers no more than there is of it, and takes that back.
- As much was sent by hand for something else, and the provider refuses a later credit. An operator records an amount without saying what for, while the payer can take a credit. Only a part was sent for a later credit. All three stay held.

### Results with the 4395 that counts an unclaimed credit

23 December 2026, PostgreSQL 17, one computer, synthetic people only. The release candidate at `294f33a43`, with the 4395 `dfa4f749da37` (its rollback `5d66e59e63dd`) and the server code, support screen and registries that go with it, in a copy outside the repository. The database was replayed from all migrations, without 3982, which needs an extension that is missing here, and with a stand-in for `pg_cron` in 4026. 4403 is `7932d5102dde`, 4411 is `e323381337e9`. That 4395 is not published. This branch still has an older one, on which some of these cases fail. Nothing ran on hosted CI or on PostgreSQL 16.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 236 pass |
| `accountDeletionRecovery` and `accountRecovery` | 82 and 60 pass |
| `accountDeletionTargetCheck`, `layoverPressedErasure`, `layoverServiceAuditBoundary` and `layoverObjectiveErasure` | 21, 8, 7 and 2 pass |
| `trailWithdrawalFence` and `trailPaymentCancellation`, with 4411 | 70 pass, and 264, run in parts on several databases |
| 44 unit files that start a deletion, read its refusals or check the registries | 1,207 pass. Three more skip themselves without a PostgreSQL or PGlite of their own |
| `certifyPostconditionAmendments`, `capabilityRegistry` and `trailPaymentNotice` | 634, 91 and 24 pass |
| Types of the server's tests | No errors |
| The case about a credit that nobody asked for and the one about a lost dispute, on the 4395 of the release candidate (`f7ca979eb647`) | Both fail there |
| 4411 broken on purpose in twelve ways | Each is noticed by a case that is about it. Without a fault the same cases pass |
| 4411, 4403 and 4395 undone and installed again, twice, on a database without payments | The six wrong orders that were tried are refused. The schema is the same as before |
| The same with payments on record: a credit that nobody asked for, a lost dispute, a closed case with all or a part sent by hand, and a payment with nothing open | Where money still has to go back, 4395 does not come off, and the wrong orders are refused. A refusal changes no row. The question of 4411 has the same answer after everything is installed again. While 4411 is off, the database lets a claim through for these payers |
| A transaction that locks two payments of the person in the other order, tried once, not a test in the repository | As described under [Two more reasons to stop](#two-more-reasons-to-stop): the deletion is ended, the identity stays, and trying again finishes it |

`memoryLifecycleLive.test.ts` was started as well. It refuses to run without a live database.

What is new in the cases:

- A credit that the payer saw and never asked for. The payer is held, can still take it, and there is no case that an operator could close. The payer is let go once the money went back.
- The same against a whole deletion. Two workers are refused before the claim, nothing is erased, and the account can still be recovered. The next attempt completes once the payer took the credit and the money went back. A credit that is seen for the first time just before the claim, or just before the identity goes, stops the deletion in the database. If both happen in the same moment, the deletion waits and is then refused. After a stop just before the identity goes the content is erased and recovery is closed, as with every late hold.
- The same after a lost dispute. The hold stays after the case was closed, and after an operator said that the bank's money was no part of it. The payer cannot take the credit any more. It ends once the whole credit was sent by hand.
- The carrier states a second credit before the first was taken. Both are owed, and the second one does not settle the first.
- The provider returned money by itself before the carrier credited any, a credit larger than what is left, and a case that promised money besides a later credit.
- The cases read the operators' list with the function that the support screen uses (`trail_fare_payment_window`).

### Results for the three steps of 24 December

24 December 2026, PostgreSQL 16, one computer, synthetic people only, on this branch with the release candidate `d67419285`.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts` | 236 pass |
| `accountDeletionRecovery` and `accountRecovery` | 83 and 60 pass |
| `accountDeletionTargetCheck` and `layoverPressedErasure` | 21 and 8 pass |
| `accountDeletionGeneratedMedia`, `accountDeletionLeftoverFiles` and `accountDeletionWriteBlock`, all new | 30, 47 and 16 pass |
| Checks of the repository | 49 of 53 pass. The other four ask a hosted test database |
| Source types of the server and types of the app | No errors |
| Tests of the app's admin screens and of the request they use | 601 pass |
| The new rules broken on purpose, in 25 ways, after the last repairs | Each is noticed. Eight were not at first, and got a test |

After the first six of the suites on the database only comments, texts, the list of hooks and how one read is written were changed. `accountDeletionLeftoverFiles`, the one that covers that read, ran again after it.

The unit tests ran as GitHub runs them, with Node 24. Of the main run, 50,864 of 50,865 pass. The one failure is a fare review in `eventFailedReads` that ran out on a busy computer, and the file passes on its own. The first part, 3,144 tests, ran on GitHub with one failure, which was in this work and is corrected: the register of the required database suites did not count the three new ones.

GitHub's database job passed all its 6,353 tests on the full schema. It then stopped at a test that builds a small database of its own, and a run here found a second one behind it. Neither is in any other run. `accountDeletionMediaBoundary.native` had no table for AI drafts, and the storage of `memoryImportBatches.pglite` had no folders to list. Both have what the new steps ask for, and pass with 15 and 25 cases. No other test outside the normal run uses the deletion.

No real provider, shared database, device or deployment was used. The AI provider's replies follow its published pages. Nobody has asked it for a deletion yet, so do that once with a synthetic draft before deletion is turned on.

### Results with the change that sends such a credit back

24 December 2026, PostgreSQL 17, one computer, synthetic people only. On `638d9a8b5`, in a copy outside the repository, with [the change](../../../artifacts/api-server/src/test/db/fixtures/trailCreditReturnProposal.sql) (`1e36b0b07a8d`) and the server code that goes with it as they were on that day. 4395, 4403 and 4411 are unchanged. Nothing ran on hosted CI or on PostgreSQL 16.

The first part of `accountDeletionInterruption.db.test.ts` got a copy of a finished schema instead of replaying the migrations itself: the server used here has too few locks to empty and restore a whole schema at once. That schema lacked some older migrations. What these cases need of them was added to the copy: 4044, 4045, 4076 and 4087, and one column of 4074.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts`, two cases more | 238 pass |
| `accountDeletionReconciliation`, `accountDeletionMediaLifecycle`, `accountDeletionCascade` and `accountDeletionSwitch` | 54, 83, 49 and 4 pass |
| The component tests of the app's account screen | 36 pass |
| Types of the server, of the app and of their tests | No errors |
| The words as they were, a background run that does not look for credits, and the app's screen as it was | Each is noticed by a case that is about it |

The same again on `53ea79bb6`, with everything of this branch: 238 pass on the same copied schema. The component tests of the account screen pass, and the types have no error. The cases say that the person asked an hour ago, because a deletion does not start in the first minute.

What is new in the cases:

- A credit that nobody asked for, of somebody whose deletion waits. They have three payments with one such credit each. The first is read before the claim, the second once the content is gone, the third after the identity went. The first stops the deletion before the claim, the second just before the identity goes. Nobody acts as the payer. Each credit goes back a day after it was read, with one refund, and the books enter it. After the second one the next attempt completes.
- A later credit of a payment of which one went back already. It does not go by itself and holds the deletion. An operator takes it over and records the money that they sent by hand, and then it holds nothing any more.
- The carrier cannot be read any more. The payment is not on the operators' list, and a search for the person finds it. An operator takes the credit over and records the money that they sent by hand, and the deletion completes. The carrier then states the same credit again. Nobody is offered it, and nothing is sent.
- An attempt that ends before the step that a test waits for says which step failed, and why.
- The app, while the content is gone and the sign-in is not. It said that the account could not be verified, and to check the connection. It says now that the account was permanently deleted, and offers only to sign out.

### The cases with the revised 4395

- Three share a fare, two paid, and the third withdrew, once with a share that was sent and once without. Who is held, before and after an operator ends the share and closes each case. Somebody else with a payment is never held.
- A refund that was refused, or that failed later, with and without an open case. It holds after the case was closed, with a part of it back, and again when a later refund fails. It ends with as much as was granted, or all of it.
- A case that opens again because of a newer fare.
- A paused withdrawal, and a refused refund, that begin just before the claim, or just before the identity goes.
- The person who withdrew is deleted first. An operator can still end their share and close the case, and the payer's deletion then completes.
- 4411 undone and installed again, with one open case, one closed case and one refund that never arrived.

**Changes to existing tests.** Cases that expected a deletion to go on after an unread list now expect the stop, the rows and a clean second attempt. Nothing was taken out, and no threshold moved.

Claude reported these results on the separate deletion branch at eb3b11442. After the review, with the state of the switch in the list, the report and the app: 34 unit files with 687 cases, 15 test files of the admin screens and the deletion services of the app with 320 and `adminConsole.services.component.test.ts`, `accountDeletionInterruption`, `accountRecovery` and `accountDeletionRecovery` with 169, 58 and 82, all pass. The typecheck of the server and of the app is clean. Five breakages of the new parts are noticed.

The suites that delete accounts turn the switch on for themselves. The server in these tests is a synthetic one: no setting was made on any real server.

### Results with the second look of 4411

24 December 2026, PostgreSQL 17, one computer, synthetic people only. The same copy as in [the results before](#results-with-the-4395-that-counts-an-unclaimed-credit), with 4411 `d4ba4bfcb2f6`. 4395 (`dfa4f749da37`) and 4403 (`7932d5102dde`) are unchanged. Nothing ran on hosted CI or on PostgreSQL 16.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts`, four cases more | 240 pass |
| `accountDeletionRecovery` and `accountRecovery` | 82 and 60 pass |
| `accountDeletionTargetCheck`, one case more, `layoverPressedErasure`, `layoverServiceAuditBoundary` and `layoverObjectiveErasure` | 22, 8, 7 and 2 pass |
| `trailWithdrawalFence` and `trailPaymentCancellation`, with 4411 | 70 and 264 pass |
| The unit files and registries named before | 1,956 pass |
| Types of the server's tests | No errors |
| 4411 broken on purpose in fourteen ways, two of them new: without the second look, and with it before the wait | Each is noticed. Without a fault the same cases pass |
| 4411, 4403 and 4395 undone and installed again, without payments and with payments on record | As before |

The four cases are a payer who takes a credit in the same moment as the claim, or as the last step. The deletion waits each time. If the payer's request stands, it is refused, the identity stays, and the next attempt completes once the money went back. At the claim nothing is claimed or erased, and the account can still be recovered. If the request comes to nothing, the deletion completes.

The case in `accountDeletionTargetCheck.db.test.ts` is a database on which 4403 was undone while 4411 is still there. Only the former rollback of 4403 leads to that, the current one refuses. The question of 4403 is gone then, so the guard of 4411 ends with an error, and neither a claim nor a last step goes through, also for somebody without any payment. Once 4403 is back both do. The case notices a guard without the second look, one that leaves it out when the question is missing, one that passes over the error, and one that asks only at the claim.

### How the suites that kill a worker end

28 December 2026, PostgreSQL 16.15, one computer, synthetic people only.

After its last test a suite closes its workers and providers, waits for their database sessions, and drops its database. Until this day it waited five seconds and then went on in silence, in four places: twice in `accountDeletionInterruption.db.test.ts`, and once each in `accountDeletionLeftoverFiles.db.test.ts` and `accountDeletionGeneratedMedia.db.test.ts`. A session that stayed was ended by the forced drop, and the suite passed.
Nothing recorded such a session, so no earlier result can say that there was none.

All four use [endOfSuite.ts](../../../artifacts/api-server/src/test/helpers/endOfSuite.ts) now. A session that stays fails the suite and is named. Sessions of another database or another name do not count. Every step of the clean-up runs, also after one that failed.

| Check | Result |
|---|---|
| `accountDeletionInterruption.db.test.ts`, four cases more, `accountDeletionLeftoverFiles.db.test.ts` and `accountDeletionGeneratedMedia.db.test.ts` | 246, 47 and 31 pass |
| The clean-up as it was, with a session that stays | The suite passes, which is the fault |

## Buddy deletion preflight on December 18

The [read-only target check](target-check.sql) used to say `clear` for an open deletion held by a Buddy with no rescue replies. The [worker](../../../artifacts/api-server/src/services/accountDeletion/erasureHolds.ts) still has to read the Buddy reference column to establish that there are no replies. On the release schema, 4306 withholds that read.

The report now counts distinct affected owners under `buddy_owners_with_uncheckable_rescue_hold`. A positive count requires receipt review. Retired objects and failed protocol checks still take precedence. The check requires schema usage, effective read permission on the Buddy column and, when row security is enabled, a role able to bypass it. It leaves a pre-feature database alone. A zero count does not establish that the worker can handle future requests or that an identity provider completed an erasure.

The new regression reproduced the false clear on a disposable PostgreSQL 16.15 copy through 4390. All ten [target tests](../../../artifacts/api-server/src/test/db/accountDeletionTargetCheck.db.test.ts) passed after the correction. The tests cover no replies, a different column grant, the exact column grant, an absent table, open versus closed requests and a simultaneous retired scheduler marker. All simulated grants were rolled back. This change grants no access and does not run a deletion.
