# Discovery on mobile: cached items after access changes

December 18, 2026 · branch `claude/rc-discovery-cache-revocation` · base `03b549b628da234d3aeb6d1969accefd19c02fb1`

Eight mobile paths could show or keep something after this device knew that access had been lost. All eight are fixed. Everything here comes from mounted tests with synthetic accounts, deferred replies and mocked storage. **Nothing here was checked on a phone or against a running server.**

## What counts as known

| Situation | Expected behavior |
| --- | --- |
| This device made the change and the server accepted it | The item is gone at once, in flight, after a relaunch and offline |
| This device asked again and the server left the item out | The item is replaced by the new answer |
| The device is offline, or the change was made by the other person or on another device | There is no signal yet. Labelled saved copies stay until the next successful answer or their expiry |

The third row is a limit, not a defect. A refused or lost block is not a known change, and the tests check that nothing is removed for one.

## Defects reproduced and fixed

Each test file ran against the original code first. "Before" counts the failing cases out of all cases in the file; the cases that already passed include the positive controls.

| # | Path | What came back | Fix | Before | After |
| --- | --- | --- | --- | ---: | ---: |
| 1 | Highlight rings | Ring answers were kept by person only, so account B could see A's ring, and a block did not clear it | Cleared when access or account changes; late replies are dropped | 7 of 9 | 9 pass |
| 2 | Map, saved area | Saved pins returned offline after a block, mute or unfollow. A late reply could save them again. An empty new answer did not replace the old copy | The account's saved places are removed on the change; removals and writes run in order | 8 of 14 | 14 pass |
| 3 | Offline media library and thumbnails | Names, media records and stored files returned offline | Entries naming the person, or unable to say whose they are, are removed with their files | 8 of 13 | 13 pass |
| 4 | Now lens and perspective viewer | The old answer stayed on screen, and a staged collection could open after the change or for another account | Lens answers and staged collections belong to one access state | 4 of 5 | 5 pass |
| 5 | Search recents | A blocked person picked earlier came back as a recent for up to 30 days | Removed on a block. A mute or unfollow keeps the pick, because the person is still searchable | 1 of 3 | 3 pass |
| 6 | Unfriending | It changed nothing on the device, so friends-only items stayed in every cache | Treated like an unfollow, even when the profile was closed before the reply | 3 of 4 | 4 pass |
| 7 | Wall saved first page | It was stored without an account, so B could open A's Following page offline. A block did not remove anyone | Stored for one account; the person is removed on the change | 6 of 7 | 7 pass |
| 8 | Find Travelers | A person blocked from their profile was still listed on return, with a working Follow button. B could see A's query and results | The list is dropped and read again; each account starts empty | 6 of 7 | 7 pass |

Defect 7 applies where `roam_v2_for_you_enabled` is off. With it on, the Wall neither writes nor reads that page. The deployed value was not checked.

One shared step, `travel-buddy-standalone/src/services/accessRevocation.ts`, runs after an accepted block, mute, unfollow or unfriend. It leaves other accounts' copies, other map cache classes and other people's items in place.

## Source by source

The numbers are the sources in [the surface evidence](../discovery-surface-evidence.md). "Access change" means a change of account, or an accepted block, unblock, mute, unmute, unfollow, unfriend, "Not interested" or Compass setting.

| Source | Kept where | Cleared by | Loss becomes visible | Evidence |
| --- | --- | --- | --- | --- |
| 1–6 Category and For You pages | Memory, by account and access state | Access change | At once | Read: existing guards; no new defect |
| 7 Feed | Memory | Access change; the parent remounts | At once | Read; no new defect |
| 8 Search | Memory; picks on the device for 30 days | Access change; picks on a block | At once | Defect 5 |
| 9 Suggestions | Memory, public fields only | Access change | At once | Read; no new defect |
| 10 Community | Mounted state | The parent remounts | At once | Read; no new defect |
| 11 Gems | Mounted state; offline media library | Access change | At once | Defect 3. Gem records name no author, so all saved Gem entries go |
| 12 Map search and pins | Device, 1 hour, by account and area | Access change made here; the next answer for that area | At once here; next answer or 1 hour otherwise | Defect 2 |
| 13 Output kinds | Mounted state | The parent remounts | At once | Read; no new defect |

| Related surface | Kept where | Result |
| --- | --- | --- |
| Lenses, media search, Now, perspective viewer | Memory; offline library for 1–14 days | Defects 3 and 4 |
| Highlight rings | Memory | Defect 1 |
| Wall first page | Device, 24 hours | Defect 7 |
| Find Travelers | Mounted state | Defect 8 |
| Trail detail | Mounted state; cleared each time the screen regains focus | Read; no new defect |
| Place sheet, generic media viewer, signed media URLs | Memory, by access state | Read; no new defect |
| Category and Trail rows | Keyed by item ID in a plain list, so a row is not handed to another item | Read; native image reuse needs a phone |

"Read" means traced in the source, not newly tested.

## Impressions and delayed actions

A delayed save, trip add or hide is credited to the item and recommendation it was made on, including when the same place is served again under a new one. This was already correct. `delayedOutcome.component.test.tsx` adds 9 passing cases for the place card, place sheet and trip list. Existing suites already cover delayed adds in the plan picker, visible-only impressions and account changes during a report, so they were not repeated.

## Reported, not fixed

When every map request fails quickly, the map replaces the saved offline copy it had just drawn with an empty result. It shows too little rather than too much, so it is outside this task. The offline map tests use a request that never answers.

## Still open

- **Phone:** removal of files and decoded images from native caches, map tiles, and storage behavior when the app is killed during a clean-up. Clean-up starts with the change but is not awaited, so a kill in that moment could leave a copy.
- **Map:** a saved neighbouring area can keep an item for up to an hour when the loss was learned only from another area's answer.
- **No signal:** a block by the other person, or a change on another device, is seen only at the next successful answer.
- **Dismissals and settings:** these clear memory. They do not remove saved map or media copies.
- **Server:** that each deployed source leaves out a blocked, muted, unfollowed or unfriended person on the next answer was not exercised.
- **Trips:** a saved trip entry that names a blocked member is removed whole until the next online read.

## Checks

| Check | Result |
| --- | --- |
| All mounted mobile tests | 1,489 suites, 13,495 tests passed |
| All mobile node tests | 9,311 tests. 9,296 passed in the main run; the other 15 need a local port, which that run could not open, and passed when rerun with one |
| `typecheck` and `typecheck:tests` | Passed; the test check stays at its baseline of 132 |
| Import, mock, orphan-test, bare-image and close-then-navigate lints | Passed |
| `check:citation-targets`, `check:citation-symbols` | Passed |
| `check:doc-citations` | Fails on citations to `portavaRoutes.ts`, which this branch does not change. No failure names a file changed here |

The web Jest configuration was not run. Four existing map test files gained a `remove` function on their cache mock because the hook now calls it; no existing assertion changed.
