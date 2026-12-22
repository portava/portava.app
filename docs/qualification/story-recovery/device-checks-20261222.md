# Story recovery: device checks

Prepared 22 December 2026. **Not run.** Running them, and any hosted change, needs separate clearance.

## Before starting

Codex confirms each item and records the evidence.

| Item | Evidence |
|---|---|
| The beta backend shares no database, storage or accounts with production | |
| Migrations 4399 and 4410 are installed on the beta database | |
| The beta server contains Change A (commit) | |
| The app is an internal `beta` release-mode build containing Change B (commit, build number) | |
| The build's API address is the beta backend | |
| Two synthetic accounts, A and B, exist only on beta | |

Do not use `preview` builds, production addresses, real accounts or production storage. Stop if the build shows anything else.

## How to record

Run every check on one iPhone and one Android phone. For each, note the device, OS version, build number, start time, result, and a screenshot or recording. After each check, count on the beta database, for the synthetic account only:

- Stories created since the start time
- receipts, by state
- capture stamps for those Stories

Test captions, 1,000 characters each: `旅` repeated 1,000 times, and `🧳` repeated 500 times (the app counts it as 1,000).

## Checks

| # | Check | Steps | Pass |
|---|---|---|---|
| 1 | Real camera | Record a clip in the Story composer. Turn on the recording stamp. Share. | One Story, one stamp, the clip plays |
| 2 | Full caption | Add the `旅` caption. Turn on airplane mode right after the upload ends. Force-quit. Reconnect and reopen the composer. | The warning appears. After Check status or Forget, any Story has the whole caption |
| 3 | Repeat 2 with the `🧳` caption | As above | As above |
| 4 | Locked device | With a saved warning, restart the phone and open the app right after the first unlock | The warning appears, or an error with a working retry. Never an empty composer |
| 5 | Killed during upload | Force-quit during the upload. Reopen. Share again. | One Story |
| 6 | Killed after posting | Force-quit as soon as the status says it is confirming. Reopen. Check status. | One Story, reported as shared |
| 7 | Killed during a stamp retry | Lose the connection after posting with a stamp. Reopen, check, retry the stamp, force-quit. Reopen and check. | One Story, one stamp |
| 8 | Forget, offline | With a warning, go offline. Forget. | The warning stays |
| 9 | Forget, not posted | Reconnect. Forget. | "Share cancelled". No Story. One cancelled receipt |
| 10 | Forget, already posted | Repeat 6, but choose Forget. | "This story was shared". The Story stays. |
| 11 | Repost | After 9, share the same photo again. | One new Story |
| 12 | Same account, new login | With a warning on A, sign out, sign in as A. | The warning returns |
| 13 | Two accounts | With a warning on A, sign in as B, share, sign in as A. | B never sees A's warning. A's returns |
| 14 | App update | Leave a warning on the previous beta build. Install the new build over it. | The warning is still there |
| 15 | Storage | On an iOS simulator or a debuggable Android build, copy out `story_recovery_v2_<account>.db` while a warning is saved. | The caption and the text "SQLite format" are not in the file |

Checks 5 to 7 depend on timing. Repeat each three times, and record the attempts that missed the moment too.

## Result sheet

| # | Phone and OS | Build | Time | Stories | Receipts | Stamps | Result | Evidence |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |
