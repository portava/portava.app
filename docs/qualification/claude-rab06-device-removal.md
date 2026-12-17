# Claude · RAB-06 · Remove the matching Buddy notification address when a device is removed

Finish only the missing device-removal behavior. RAB-06, RAB-TOKEN-1 and MSG-NOTIF-WK-F3 are **one assignment**. Keep this in the existing RAB owner chat if it is already underway. Check for a later patch or test under any of those identifiers first. If the behavior and proof exist, return their paths and stop. If only integration remains, identify the patch and stop. If only one check is missing, add only that check.

## Evidence and scope

[Claude’s R5 gap list](/Users/areyouok/build/rumazi-claude-handoffs/20261217T134718Z-claude-consolidated/GAPS.md#c-unfinished-blocked-active-or-not-delivered-15) records this as undelivered. [The notification report](/Users/areyouok/build/rumazi-notification-workers-lab/work/deliver/REPORT.md) found F3 by reading code. The earlier sign-out checks covered the regular profile and queued retries. Preserve those results.

I checked the integrated candidate `0b03619f3e96730e78480c5acb53a0820020a76d` on December 17. The relevant files match PR #832 at `b7d160feed5274160532d88137a0b58f237fe343`. Work in an isolated local copy using that candidate from the Git history in `/Users/areyouok/build/rumazi-pr832`. Use the existing test setup and dependencies. Skip a full rebuild.

- [Device registration and removal](../../artifacts/api-server/src/routes/notifications.ts) writes both profile copies for Expo. Removal clears only the matching `profiles.expo_push_token` before conditionally deleting the device. It leaves `rent_buddy_profiles.expo_push_token` behind.
- [Radar](../../artifacts/api-server/src/migrations/4223_rab_radar_and_staffing.sql) returns the Buddy copy. [The request sender](../../artifacts/api-server/src/routes/rentABuddyMarketplace.ts) prefers it and uses the ordinary profile as a fallback. [Initial delivery](../../artifacts/api-server/src/lib/pushWithRetry.ts) and retry delivery are distinct. This is a source finding. No actual phone delivery was claimed.

## Smallest change and acceptance

1. Extend [device-removal coverage](../../artifacts/api-server/src/test/notificationRedeliveryAfterAccessChange.test.ts) with a synthetic Buddy using the existing route. Register an Expo device, confirm both copies, remove the device and show the stale Buddy copy before the repair. Reuse [the Buddy request tests](../../artifacts/api-server/src/test/rentBuddyRequestPush.test.ts) for the existing registration and sender behavior.
2. Fix only the removal path. Clear the Buddy copy for the authenticated owner and exact removed address. Preserve unrelated devices, another owner, a renewed registration and a newer address. A user without a Buddy profile can still remove a device. Keep the existing conditional delete and failure contract. No broad cleanup.
3. Cover a failed Buddy write and a lost acknowledgement. Retain a retry path until cleanup succeeds. Repeated removal must converge. Verify the changed behavior with a disposable local database using synthetic fixtures. Check a fresh eligible Buddy notification after removal with a local recorder. The removed destination must be absent and a valid control must still receive the event. Reuse existing retry evidence where it applies. Add a focused Buddy case only if missing.
4. Return a small patch, base revision, exact commands, red and green results, and the local database result or specific blocker. Keep addresses and personal data out of logs. Separate local evidence from physical-device and provider results.

Leave RAB-05, payments, shared auth, mobile artwork, unrelated notification behavior, shared registrations and migration numbering alone. No broad replay, live providers, production data, remote writes, push to Git, or deployment. Keep rescue off, ranking in shadow and release gates open.
