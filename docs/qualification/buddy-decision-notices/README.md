# Buddy decision notices

Local candidate only. Keep 4485 and its recorded digest intact. The companion SQL is outside the ordered list and cannot be deployed by the release runner.

Apply the forward change on an isolated 4485 copy before testing the corresponding server. It keeps the page observed under lock, preserves the original reviewer and review time when a decision is repeated, and distinguishes old decisions from fresh notices. The app continues to exercise the legacy path without 4485.

To retreat, restore compatible server code and reverse this change before attempting the existing rollback for 4485. The reverse requires the exact candidate body. Both directions verify the function and server-only execute grants. Neither writes a release receipt.

The database regressions in `rentBuddyAdminDecisions.db.test.ts` cover both server paths, concurrent page creation and restoration. A promotion requires review of the new ordered migration, receipt and rollback together with the matching catalog checks.
