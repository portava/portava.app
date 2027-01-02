# Story recovery on the device (Change B)

22 December 2026. Branch `claude/rc-story-recovery-store`, base `1807b80008cf27e63cad8ea8719ccfa30ba4d0fb`.
For Codex: independent review and integration.

Roadmap line 358 stays unchecked. It needs the device checks in `device-checks-20261222.md`, which have not been run.

## What changes

- **Full captions.** An unconfirmed share is saved in a Story-only SQLCipher database, one per account. Only the database key is in the keychain. Captions are never shortened.
- **Same account, new login.** The warning returns when the same account signs in again. Another account cannot open it, and a reply that arrives after a login change is ignored.
- **Failures stay visible.** A locked keychain, a missing or different key, a damaged file, a full disk or a build without encryption is shown as an error. None of them deletes or replaces a saved check, and sharing stays off meanwhile. Nothing falls back to plain text.
- **Earlier app versions.** A check saved by the current login moves into the database once. The old copy goes only after the new one is confirmed.
- **One share, one Story.** The saved check's ID is sent as `operationId`.
- **Forget.** The app asks the server first and clears the check only after `shared` or `cancelled`. Offline, 404, 429, 503 or an unclear answer keeps the warning.

`publicationCheckpoint.ts`, Telegraph and postcards are unchanged.

## Release order

Migration 4410, then the server, then this app version. Against a server without 4410, a new share is not confirmed and Forget cannot finish. Both recover once 4410 is there.

## Limits

1. **Checks from earlier logins, saved by earlier app versions, cannot be found.** Their keychain names contain the old login's ID, and the keychain cannot be listed. They stay on the device, unread. The app cannot warn about them.
2. **An unreadable database blocks Story sharing for that account on that device.** This follows the rule against silently discarding records. There is no way out in the app except repairing access or reinstalling. Restoring an Android backup without its keystore could cause this; I have not tested it.
3. **Account deletion does not remove this file from the device.** It stays encrypted, with its key in the keychain. Removing it needs a change to the shared account-deletion flow, which is outside this assignment.
4. **The web preview** keeps its check in the browser tab, for the current login only, as before. It has no encrypted storage.

## Evidence

Offline only, with synthetic accounts. No device, simulator or hosted system was used.

| Check | Result |
|---|---|
| All Story component tests | 104/104 |
| Composer restart suite against the real server from Change A, on PostgreSQL 16 and 17 | 41/41 on each |
| Encryption check against SQLCipher 4.14.0 source on macOS (`cipher-check.c`) | 12/12 |
| TypeScript and ESLint | no errors |

`check:native-config` could not be judged here, because this checkout uses another checkout's installed packages. Run it after a normal install.

## Separate finding: postcards

Saved postcard checks are also filed under the login's ID. After signing in again, the same account no longer sees its unconfirmed postcard. Postcards were not changed.
