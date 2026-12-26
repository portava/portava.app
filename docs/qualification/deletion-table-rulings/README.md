# What happens to each table when somebody deletes the account

24 December 2026. Branch `claude/deletion-table-rulings-20261224`, made from `638d9a8`, with the release branch as of `d674192`. Made-up people and throwaway databases only. No provider was contacted, nothing was deployed, and account deletion stays switched off (`ACCOUNT_DELETION_ENABLED` is not set).

For 312 tables nobody had decided what a deletion does (`UNCLASSIFIED_BACKLOG` and `DENOMINATOR_CORRECTION_BACKLOG` in `src/lib/deletionDispositions.ts`). Now each of them has a proposal with its evidence. **On 24 December 2026 the owner said yes to 14 of the 15 groups.** One of them, `reports`, was corrected that day, so that the photos in the copy of a reported conversation stay as evidence, and the owner said yes to it again. On 25 December they decided that a suggested meeting place of a Buddy booking goes, which changed a step of `bookings`. The last one, somebody who was banned and comes back, is still open. Nothing is carried out yet: the database files below are installed nowhere, and account deletion is switched off. Paths that begin with `src/` are below `artifacts/api-server/`.

| File | What it is |
| --- | --- |
| [proposals.md](proposals.md) | The groups: what is suggested, why, and whether it is approved. From there one file for each group, with every table |
| [earlier-decisions.md](earlier-decisions.md) | What the owner and the project had said before, with the place where it is written. The numbers in the reasons (R3, MON-1) stand there |
| [table-keys-check.sql](table-keys-check.sql) | Read-only. Says whether a real database has the same keys as the one that was measured |
| [service-lines.patch](service-lines.patch) | The lines that the deletion service needed for this. They are in since the join into the release |

## Where the proposals come from

1. **Measured, not guessed.** `src/test/helpers/tableFates.ts` makes a person and a row for every column that can name one, in all 810 tables of the replayed schema, runs the real deletion service on a local PostgreSQL 16, and looks at the row afterwards: gone, still there without the name, still there with the name, or the deletion refused. 1,170 such deletions stand in `src/lib/deletion/tableFates.snapshot.json`. `src/test/db/accountDeletionTableFates.db.test.ts` holds the file to the live schema.
2. **Read, where a measurement sees nothing.** Ids inside documents, names in texts, lists. Each topic was sorted by reading the code that writes the tables.
3. **Checked by somebody else.** Each of the twelve topics was checked against the code by a reader who had sorted none of it. Two more readers looked only for tables that seem to hold nobody, and for ids inside documents.
4. **Tried.** Every step of every proposal was carried out in a database on made-up rows, in every state that the table allows (`src/test/db/accountTableRulingsProposal.db.test.ts`).

`check:deletion-coverage` prints the undecided tables and, below them, the proposals. It fails when one of the 312 has no proposal, when a step names a column that is not there, when a proposal contradicts the measurement or the older list of ids (`src/lib/deletion/leftoverIds.ts`), or when a yes no longer fits the list it was given to.

## What comes after the yes

The yes is to groups, exactly as they stand in [proposals.md](proposals.md) that day. Each group has a digest there. If a step changes later, the yes for that group no longer counts, and the check says so.

1. **Done.** The yes stands in `src/lib/deletion/approvals.ts`, one line for each group. A later one is written with `node --import tsx/esm src/scripts/approveDeletionProposals.ts --groups ... --on ...`. The test about it in `src/test/deletionProposals.test.ts` has to say the same.
2. Install these files, in this order. They got their numbers with the join into the release on 24 December 2026, and none is installed anywhere yet. Each has its rollback in `db/rollback/` and a database test.

   | File in `src/migrations/` | What it does | Without a yes |
   | --- | --- | --- |
   | `4418_event_manager_erasure.sql` | Lets the name of whoever decided about a guest go. **Without it the deletion of every host who ever confirmed a guest breaks at its last step, today already** | Works at once |
   | `4419_booking_records_without_person.sql` | Lets a Buddy booking stay without its traveller, and a Buddy page as an empty shell. Money that is still open stops the deletion of both people | Opens nothing by itself |
   | `4420_account_table_rulings.sql` | The list of steps, and the function that carries out one table. Written from the proposals by `src/scripts/renderTableRulings.ts --write` | Changes no row |
   | `4421_account_table_doors.sql` | Lets exactly these steps through where a table refuses every change | Changes no row |
   | `account_table_rulings_suggested_place.sql`, still without a number in `src/test/db/proposals/`, with its rollback beside it | The list of steps again, with the two that take away a suggested meeting place. **Until it is applied no deletion starts**, because the yes of 25 December is to these steps | Changes no row |

3. **Done** with the join into the release, after `claude/rc-erasure-files-and-writes` and the four numbers: the lines of [service-lines.patch](service-lines.patch) are in the deletion service. The patch was made on the join of this branch with `151d244`.
   - **In the service:** the question before the claim, the two moments, a last look at the five tables where a request that stays open can still write the person's id (`STILL_WRITTEN` in [approvedRulings.ts](../../../artifacts/api-server/src/services/accountDeletion/approvedRulings.ts)), the records that stop holding a deletion, the words for an administrator, and new version numbers for the rules and the worker. No line that others cite moves.
   - **In the proposals:** "needed first" goes where the other branch has built what was missing.
   - **In the tests:** the older tests of the deletion import `src/test/helpers/withoutRulings.ts`. Their stand-ins for the database know nothing of the approved steps, and some of them expect rows that now go earlier.
   - **The order matters.** With the lines and without the four files no deletion starts. That is on purpose.
4. **Done** on the schema with the four files: `src/test/helpers/tableFatesSnapshot.ts` writes the measured file and `table-keys-check.sql`. Measure again after every migration that brings a table or a key to a person; `accountDeletionTableFates.db.test.ts` fails until then.
5. Run `table-keys-check.sql` against the target database before the first deletion, and measure again what it calls different.

The deletion then asks the database, before it claims an account, whether it has exactly the approved steps. If not, it does not start.

The rollbacks go in the reverse order. The test "runs twice, and back and forth" in `src/test/db/rentBuddyBookingChat.db.test.ts` takes 4421 back first, because it applies 4405 again, and 4405 refuses a rule that was changed after it.

## The rehearsal

Tried on 24 December 2026 in a private copy: both branches joined, `service-lines.patch` applied, the four files of step 2 installed, and the owner's yes to 14 groups.

- **Everything at once.** One made-up person with 738 rows, one for nearly every column that can name somebody, was deleted. Nothing refused, and it took half a minute.
- **What still held their number afterwards:** 44 rows, and each is accounted for. In 18 a member of the team is named on purpose: 17 decisions about money, and one log that the owner keeps for twelve months. In 19 the column never holds the number of an account in reality, only in this test. Four go with the media record that they belong to. One is a copy of a photo that was still being made, which an hourly job removes. Two wait for something that is missing (see below).
- **What stops a deletion.** Of 1,170 links between tables, 71 stop a deletion today. With a yes, 56 of them no longer do. Of the other 15, three are lines in the earnings ledger (3512), four are media records whose file is not known to be theirs, one is an old kind of request, and seven are combinations that no code writes, because both rows always belong to the same person. Open bookings, disputes and payments stop a deletion on purpose, with and without a yes.
- **Cut off at every step, with the yes.** The older database tests of the deletion were run once with the yes and the four changes in place: 492 tests in seven files. 464 give the same result. The other 28 expect what the yes changes:
  - An old booking, a support report, evidence for a report, a circle chat, a small group's plan or a doubled caption no longer stops a deletion.
  - Albums keep what the others put in and lose what the person put in. An uploaded cover goes, and a report that the person filed stays with its evidence. Photos, albums and GIFs that only the copy of a reported message or conversation still names stay in storage as long as the report does.
  - A dispute, a no-show or a credit that turns up in the last moments before the identity goes is caught earlier: the step that takes the name off a booking asks for open disputes and money itself, and for Trail payments the database asks again with the number that stands in for the person.
  - The deletion asks the database five questions more.
- **Without a yes.** The same lines change nothing: all 1,332 unit tests of the deletion and the 236 database tests that cut a deletion off at every step pass with them. The patch keeps these tests that way (`withoutRulings.ts`). What the yes does is tested in `accountTableRulingsService.db.test.ts` and in the tests of the four files.
- **Time.** With the yes a deletion makes about 250 more calls to the database, one for each table, so it takes clearly longer. How long that is on the hosted database was not measured.

## What keeps it from running too early

The deletion service asks before it claims an account whether everything is there: the approved steps in the database, the other changes they need, and nothing under "Needed first" for a table with steps. If one is missing, no deletion starts. In the database the function needs the claimed deletion of that person, its token, and the digest of the steps, and it takes only tables from its own list. Nobody but the server can call it.

For a group without a yes nothing happens: the service asks the database nothing about it and names none of its tables (`src/test/approvedRulings.test.ts`).

## What is still missing

A yes alone is not enough for these. The reason stands with each table under "Needed first" or "Not certain". While an approved table with steps still needs something, no deletion starts (`approvedRulings.ts`).

| What | Why |
| --- | --- |
| Drafts of pictures that the outside service drew | The row is the only link to the file. `claude/rc-erasure-files-and-writes`, now in the release, removes the file, the copy at the service and the row |
| Covers of trips, events and circles, photos of places that members added, and the copies of forwarded photos | The steps empty the column or take the row, and then no row names the file any more. `claude/rc-erasure-files-and-writes` clears the folders of the person afterwards and finds it there. Both are in the release |
| Pictures of a Buddy tour | The deletion does not know their storage area |
| Shared posts and profiles in the chats of others | The old cards hold a copy of the name and the words. The server has to store only the reference |
| Reports about queues at an airport | They hold a keyed hash that only the server can work out. A job that deletes them after 48 hours is proposed and not approved |
| Earnings of creators, and of Buddies who have lines of their own in the new earnings ledger | The change that takes the name out waits as 3512. Until then such a person is held, as today. The tables are empty everywhere |
| Cash on which a Buddy and a traveller disagree | Both are held until one of them states what the other one did. The team has no way to close such a case (`rab_cash_reports`) |
| The end of the seven years | Nothing deletes a booking or a payment when its period is over. That job can be written once a lawyer has confirmed the period |

## Guards that stop a deletion at its last step

A table can refuse to let go of a person, and nothing asks it before the deletion starts. Then the content is gone and the identity is not. So all 1,277 keys of the schema were tried, in about 263,000 states of the rows, and each refusal was repeated with a real deletion.

| Guard | Who it stops today | What ends it |
| --- | --- | --- |
| Decisions about guests (`event_guard_manager_decision`) | **Every host who ever confirmed a guest or answered a request to join** | `4418_event_manager_erasure.sql` |
| Approved tours (`rab_protect_studio_package`) | A member of the team who approved a tour from the studio | `4419_booking_records_without_person.sql` |
| Safe returns of a layover (`layover_safe_return_timer_guard`) | Somebody whose small group on a trip was used by another person for a safe return that also belongs to a layover. The server takes such a request, the app never sends one | Nothing yet. With a yes the group loses its founder first, so it should not come up. Smallest repair: `3893_layover_safe_return_links.sql:68` asks about the time only when the person, the time or the status changes |

Four more would refuse as soon as somebody writes their column. Nothing does today: `passport_postcards.stamp_revoked_by`, `intel_evidence.media_asset_id`, `message_attachments.media_asset_id` and `rent_buddy_bookings.group_lead_id` (the last one is repaired by `4419_booking_records_without_person.sql`). No trigger writes a person who is leaving into a row that stays.

## What only the owner can still say

The yes works without these answers, and each says in its file what it assumes.

- **Messages.** The ruling of August keeps them without the sender. The code and the public privacy page delete them. The proposals fit both.
- **Reviews.** Do the stars of an event or a Buddy stay without the writer? The public page says that reviews are removed.
- **The public privacy page** says that trips, answers to events and reviews are removed. If shared trips and events stay without the name, the page has to say so.
- **A trip or an event without its organizer.** Decided (owner, 2026-12-26): somebody who is part of it can take over. An administrator asks, and that person has to say yes (`artifacts/api-server/src/routes/tripTakeover.ts`, `artifacts/api-server/src/routes/eventTakeover.ts`). It works once its two database changes are installed, which are proposals without a number. Still open: should an event that is still to come be called off when nobody takes it over?
- **A circle without its owner.** Only its name would stay, and nobody can open it. It could also go.
- **Hidden places.** Hidden gems go with the account, places shared in Discovery stay. One rule for both would be clearer.
- **A timer for a safe return that is still running.** Should the deletion wait until it is over?
- **An open report or warning about somebody who wants to leave.** Should the deletion wait until the team has decided?
- **Cash on which a Buddy and a traveller disagree.** It stops the deletion of both, and nobody but the two can end that. Should the team be able to close such a case?
- **Somebody who was banned.** Nothing recognises them when they sign up again.
- **Flights on a shared trip.** They go with the person in this proposal, as today.

## What a lawyer has to confirm

- How long bookings, payments, tips and disputes have to be kept. Seven years after the end of the financial year is only the default.
- Whether tax rules oblige us to keep the real name and the tax details of a Buddy, for example the reporting rules for platforms in the EU (DAC7) or form 1099-K in the US.
- How long reports, safety alerts and the text of a reported message may or must be kept, above all where a child may be concerned, and whether an open case may delay a deletion.
- Whether a file that was rejected for showing the abuse of a child has to be kept or reported before the account goes. Nothing checks this today.
- How long it may be kept who of the staff decided about money.
- Whether anything may be kept to recognise somebody who was banned.
- How long the number of a Buddy at the payment provider may stay in the books.

## What was not checked

- **Production.** Nobody looked at it. The keys there can differ from the replayed schema until `table-keys-check.sql` has run there, and nobody counted rows. A proposal can be about a table that is empty.
- **The hosted database service.** Its own roles and rights are not the ones of the local PostgreSQL 16. One question should be asked there before the first deletion, because the sign-in service deletes with a role of its own, and a trigger on shared memories needs rights that this role may not have: `SELECT has_table_privilege('supabase_auth_admin','public.memory_shared_experiences','SELECT,DELETE');`
- **Names in free text.** A step finds the number of an account and not a name that somebody typed. Titles, notes and reasons of others can still name the person.
- **Large tables.** A step that looks inside documents reads the whole table each time. With 200,000 rows (about 100 MB) one call took half a second to two seconds here. A very large table could run into a time limit of the hosted database, and then the deletion stops at that table.
- **Backups, logs of the server and copies on phones.** They are not part of this list.
- **How every screen looks** with a trip, event or booking that has lost its person. The places that were found to fail are repaired, with tests; nobody looked at every screen.

## Keeping it right

- A new table or a new column that names somebody: measure it with `src/test/helpers/tableFatesSnapshot.ts`, add it to the file of its group in `src/lib/deletion/proposals/`, run `src/scripts/renderTableRulings.ts --write` and `src/scripts/checkDeletionCoverage.ts --proposals ../../docs/qualification/deletion-table-rulings`. The tests fail as long as one of the files is behind.
- A changed step ends the yes of its group. Better words do not.
