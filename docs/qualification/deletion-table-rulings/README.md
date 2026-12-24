# What happens to each table when somebody deletes the account

24 December 2026. Branch `claude/deletion-table-rulings-20261224`, made from `638d9a8`. Made-up people and throwaway databases only. No provider was contacted, nothing was deployed, and account deletion stays switched off (`ACCOUNT_DELETION_ENABLED` is not set).

For 312 tables nobody had decided what a deletion does (`UNCLASSIFIED_BACKLOG` and `DENOMINATOR_CORRECTION_BACKLOG` in `src/lib/deletionDispositions.ts`). Now each of them has a proposal with its evidence. **A proposal decides nothing.** The owner says yes or no to groups of tables, and until then no table is touched under these proposals. Paths that begin with `src/` are below `artifacts/api-server/`.

| File | What it is |
| --- | --- |
| [proposals.md](proposals.md) | The groups: what is suggested, why, and whether it is approved. From there one file for each group, with every table |
| [earlier-decisions.md](earlier-decisions.md) | What the owner and the project had said before, with the place where it is written. The numbers in the reasons (R3, MON-1) stand there |
| [table-keys-check.sql](table-keys-check.sql) | Read-only. Says whether a real database has the same keys as the one that was measured |

## Where the proposals come from

1. **Measured, not guessed.** `src/test/helpers/tableFates.ts` makes a person and a row for every column that can name one, in all 810 tables of the replayed schema, runs the real deletion service on a local PostgreSQL 16, and looks at the row afterwards: gone, still there without the name, still there with the name, or the deletion refused. 1,170 such deletions stand in `src/lib/deletion/tableFates.snapshot.json`. `src/test/db/accountDeletionTableFates.db.test.ts` holds the file to the live schema.
2. **Read, where a measurement sees nothing.** Ids inside documents, names in texts, lists. Each topic was sorted by reading the code that writes the tables.
3. **Checked by somebody else.** Each of the twelve topics was checked against the code by a reader who had sorted none of it. Two more readers looked only for tables that seem to hold nobody, and for ids inside documents.
4. **Tried.** Every step of every proposal was carried out in a database on made-up rows, in every state that the table allows (`src/test/db/accountTableRulingsProposal.db.test.ts`).

`check:deletion-coverage` prints the undecided tables and, below them, the proposals. It fails when one of the 312 has no proposal, when a step names a column that is not there, when a proposal contradicts the measurement or the older list of ids (`src/lib/deletion/leftoverIds.ts`), or when a yes no longer fits the list it was given to.

## After the owner says yes

The yes is to groups, exactly as they stand in [proposals.md](proposals.md) that day. Each group has a digest there. If a step changes later, the yes for that group no longer counts, and the check says so.

1. Write the yes down: `node --import tsx/esm src/scripts/approveDeletionProposals.ts --all --on 2026-12-24`, or `--groups trips,chats --on ...`. A group with an open question (`returning`) cannot be approved, and `--all` leaves it out. The test "today nothing is approved" in `src/test/deletionProposals.test.ts` has to say the same.
2. Number and install these files, in this order. Each has its rollback and a database test beside it. None has a number yet, because the release chat gives those.

   | File in `src/test/db/` | What it does | Without a yes |
   | --- | --- | --- |
   | `fixtures/eventManagerErasureProposal.sql` | Lets the name of whoever decided about a guest go. **Without it the deletion of every host who ever confirmed a guest breaks at its last step, today already** | Works at once |
   | `proposals/booking_records_without_person.sql` | Lets a Buddy booking stay without its traveller, and a Buddy page as an empty shell. Money that is still open stops the deletion of both people | Opens nothing by itself |
   | `proposals/account_table_rulings.sql` | The list of steps, and the function that carries out one table. Written from the proposals by `src/scripts/renderTableRulings.ts --write` | Changes no row |
   | `proposals/account_table_doors.sql` | Lets exactly these steps through where a table refuses every change | Changes no row |

3. Put the lines into the deletion service. They stand at the head of `src/services/accountDeletion/approvedRulings.ts` and `approvedHolds.ts`. They were left out here, because another branch was changing the service at the same time.
4. Run `table-keys-check.sql` against the target database before the first deletion, and measure again what it calls different.

The deletion then asks the database, before it claims an account, whether it has exactly the approved steps. If not, it does not start.

## What happens without a yes

Nothing. `approvals.ts` is empty, so the service has no work, asks the database no question and names no table (`src/test/approvedRulings.test.ts`). In the database the function needs the claimed deletion of that person, its token, and the digest of the steps, and it takes only tables from its own list. Nobody but the server can call it.

## What is still missing

These tables have a proposal, but a yes alone is not enough for them. The reason stands with each table under "Needed first".

| What | Why |
| --- | --- |
| Drafts of pictures that the outside service drew | The row is the only link to the file. The branch for erased files is building that step |
| Photos of places that members added, and the cover of a trip | The deletion does not collect these files yet. Both columns belong into `src/services/accountDeletion/accountFiles.ts` |
| Pictures of a Buddy tour | The deletion does not know their storage area |
| Shared posts and profiles in the chats of others | The old cards hold a copy of the name and the words. The server has to store only the reference |
| Reports about queues at an airport | They hold a keyed hash that only the server can work out. A job that deletes them after 48 hours is proposed and not approved |
| A group's request for places in an outing | The number of places has to follow the list of people |
| Earnings of creators | The change that takes the name out waits as 3512. The table is empty everywhere |

## What only the owner can say

The proposals work without these answers, and each says in its file what it assumes.

- **Messages.** The ruling of August keeps them without the sender. The code and the public privacy page delete them. The proposals fit both.
- **Reviews.** Do the stars of an event or a Buddy stay without the writer? The public page says that reviews are removed.
- **The public privacy page** says that trips, answers to events and reviews are removed. If shared trips and events stay without the name, the page has to say so.
- **A trip or an event without its organizer.** Nobody can invite, change or cancel it any more. Should somebody else take over, or should an event that is still to come be called off?
- **A circle without its owner.** Only its name would stay, and nobody can open it. It could also go.
- **Hidden places.** Hidden gems go with the account, places shared in Discovery stay. One rule for both would be clearer.
- **Places that only one person's posts put on the list.** They stay today.
- **A timer for a safe return that is still running.** Should the deletion wait until it is over?
- **An open report or warning about somebody who wants to leave.** Should the deletion wait until the team has decided?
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
- **The hosted database service.** Its own roles and rights are not the ones of the local PostgreSQL 16.
- **Names in free text.** A step finds the number of an account and not a name that somebody typed. Titles, notes and reasons of others can still name the person.
- **Large tables.** A step that looks inside documents reads the whole table each time.
- **Backups, logs of the server and copies on phones.** They are not part of this list.
- **How every screen looks** with a trip, event or booking that has lost its person. The places that were found to fail are repaired, with tests; nobody looked at every screen.

## Keeping it right

- A new table or a new column that names somebody: measure it with `src/test/helpers/tableFatesSnapshot.ts`, add it to the file of its group in `src/lib/deletion/proposals/`, run `src/scripts/renderTableRulings.ts --write` and `src/scripts/checkDeletionCoverage.ts --proposals ../../docs/qualification/deletion-table-rulings`. The tests fail as long as one of the files is behind.
- A changed step ends the yes of its group. Better words do not.
