# December 27 review of changed architecture evidence

The freshness check at `d5e98cf883` failed for all 13 architecture reports. 400 counted files had changed since their last review. They make 469 pairs of a file and a report. The check names files in steps: a file that the ledger had never named appears only after the changed ones are renewed. The review therefore had two rounds, of 312 and 157 pairs.

Each file was read against the rows and statements that rest on it. A second reader then tried to refute each finding and looked for statements the first one had missed. Findings that did not stand were dropped.

No verdict, count or measured commit changes. Statements that are out of date are corrected at the end of each report, under the date 2026-12-27. The earlier text stays as it was written.

| Report | Files | What the changes touch |
| --- | ---: | --- |
| [Compass](../architecture/census-compass.md) | 15 | CT-11, CX-09 and CC-12. The Safe Return hold also covers Ask Compass, Telegraph cards and Compass Home. A flag table that cannot be read closes the capabilities and leaves the safety stops on. |
| [Discovery](../architecture/census-discovery.md) | 22 | The serve-path table and DV-83. The feed, the community list and the category counts leave out more for one viewer than the report said. A viewer who could not be checked no longer sees places that people submitted. |
| [Highlights and Memories](../architecture/census-highlights-memories.md) | 17 | The four statements about a file whose Story is gone. Memories, events, gems and Buddy listings now decide by the rule of their own page, and a failed read closes the file. |
| [Input intelligence](../architecture/census-input-intelligence.md) | 12 | Nothing is out of date. |
| [Layover](../architecture/census-layover.md) | 22 | L99 and L261, and the statements about timed reminders. A report of being back at the airport now also stops the reminders and warnings that send the person back. L261 stays open: there are no snapshots on the server. |
| [Map](../architecture/census-map.md) | 58 | M65, M67, M226, M227 and M254. Consent for route flow, the navigation contribution and protected places are built. M65 and M67 stay open while the consent is switched off, and no cold start on a phone is recorded. |
| [Media](../architecture/census-media.md) | 45 | MD282 and MD284. Both Android modules are in the tree. The rows stay open: resumable upload is off and no run on a real phone is recorded. |
| [Passport](../architecture/census-passport.md) | 21 | Nothing is out of date. |
| [Sensing](../architecture/census-sensing.md) | 5 | Nothing is out of date. |
| [Telegraph](../architecture/census-telegraph.md) | 55 | T62, T265, T349, T422 and T430. A removed member now gets an event, a share without an end time counts as ended, and both cards show live information. T265 should be graded again. |
| [Trips](../architecture/census-trips.md) | 163 | TR6, TR23, TR87, TR103, TR116, TR150, TR213, TR319, TR376, TR401 and TR402. Several rows named a migration or a switch as the obstacle that has since reached production. TR23, TR87 and TR319 should be graded again. |
| [Trust](../architecture/census-trust.md) | 24 | TV-4a and the statements about 3705 and 3994. Reported content of more kinds can be removed. The capture flag is still off. |
| [Wall](../architecture/census-wall.md) | 10 | W87 and W88. The handoff to Compass is a question in words. W88 should be read again on that point. |

## A repair that came out of the review

The Trips report said that the number of trips on a Passport and the trip list follow the same rule. They did not: the number still counted deleted and archived trips, and the kept record of a trip that is open again. [The count](../../artifacts/api-server/src/domain/trips/services/tripCounts.ts) now follows the list. Two new tests failed before the change and pass after it.

## Does the check notice a different file?

In a temporary Git index, `routes/safeReturn.ts` was replaced by its older version. The check then failed for each report that pins this file. With the real index it passes. Nothing in the working tree was changed for this.

## Files that were covered by name only

Older entries of the ledger name a file without the version that was read. The check then accepts any later change of that file. In this branch 657 such files had changed, in 920 pairs of a file and a report, and nobody had been asked to read them.

They have now been read, each change against the rows that rest on it. Every pair whose file still exists is pinned to its version. No verdict or count changes. 31 statements were out of date and are corrected at the end of the seven reports concerned: Telegraph, Media, Trips, Discovery, Layover, Highlights and Memories, and Wall. T31 should be graded again.

The reading also found a defect. After a block between a member and the owner of a Shared Moment, the page of the Moment was closed, but its title still stood beside a picture. The same gap was found in the member's own list, the feed, adding to it, managing it, what the app remembers, and the picture audience "members of the Moment". [One question](../../artifacts/api-server/src/lib/places/sharedMoments.ts) now closes them all. Leaving a Moment and reporting it stay possible.

Files that are covered by name only and that this branch did not change keep their older entries. Until now a later change of such a file passed unnoticed. The ledger holds the version of each one since (`notedBlobs`), so its next change makes the report stale as well. That says nothing about whether the file was ever read.

A judge who had no part in the work then found six more changed files that were covered by name only, and 38 pairs that the commits giving updates their numbers had pinned without a reason. All 44 are read. Four statements of the Trips report were out of date and are corrected there.

## Later readings, December 28 to 30

The repairs of these days changed watched files again. Every newly recorded version was read before it was recorded, and a small program refused to record a pair whose file had changed after its reading. The table now has 1,807 lines, one for each pair, and 101 of them say that a statement was corrected.

The last reading, on December 30, followed the switch of Rent a Buddy, the check of a request, the age rule for Buddies and the two lists of posts. Five reports were corrected for it: Discovery, Input intelligence, Highlights and Memories, Telegraph and Trust. Discovery and Input intelligence now also watch the shared rule for what is suggested. No verdict and no count changes.

The numbers in the table of reports above are those of December 27.

## The reason for each file

[The table of files](census-review-20261227-files.csv) has one line for every pair of a report and a file: what changed, which rows were read and why they hold, and whether a statement was corrected.

## Limits

- The review read code and reports. It ran nothing in production and nothing on a phone.
- What production holds was taken from the schema captures and the migration record in this repository.
- Rows marked "should be graded again" keep their present grade until somebody grades them.
- A renewed ledger says that these versions were read. It does not say that a verdict is right.
