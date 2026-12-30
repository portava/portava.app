# Browser and app link rehearsal

The direct invitation path survived sign-in. Two handoffs still need attention before merge.

- The [public tour](https://github.com/portava/portava.app/commit/93e30a06f6) attempts `travelbuddy:///` once on eligible iOS visits. A cancelled attempt leaves the waitlist and manual launch link available. Even when given an invitation path, the button targets the app root. Expo Router extracts an empty destination, and the content browser blocks that root. A destination-preserving web fallback remains unproven.
- While a device browser is open, the [browser tools candidate](https://github.com/portava/portava.app/commit/e013806bd6) reports success for a different URL without presenting it. The same happens if the account changes during the first presentation. [The control](pending-control.ts) reproduces it. [The proposed patch](pending-browser.patch) runs only in the second temporary pass.

The mobile reader also recognizes `www.rumazi.com` as an app origin. The browser policy sends those links to the web. Keep the explicit host policy under review before expanding native routing.

## Repeat locally

From the repository root, with Git, tar, Node 24 and the existing standalone dependencies available, run

```sh
RUMAZI_SITE_REPO="$HOME/rumazi-site" node docs/qualification/browser-links/run.mjs
```

The site path defaults to the example above. It must contain the public tour commit. The mobile repository needs the commit objects pinned in [run.mjs](run.mjs). The runner uses a fresh temporary directory, symlinks existing dependencies and removes the directory on exit. It requires the browser branch's `tr46` 3.0.0, here already available under `whatwg-url/node_modules`. The standalone's top-level 0.0.3 is unsuitable. The full `tsx` loader preserves the CommonJS mapping table on Node 24.

The runner combines the app and tests from `ed3b7b8a6c` with the browser files from `793def7508`, a descendant of [the in-app browser](https://github.com/portava/portava.app/commit/eb539d7f1c). The GitHub commit `e013806bd6` was unavailable in both local repositories. An independent comparison matched 18 mobile source blobs between it and `793def7508`, including the browser host, tools, libraries, session context and root layout. This comparison covers selected files only. The offline runner uses the local commit and its tests.

Only the browser host registration and session invalidation changes are applied to the integrated layout and session provider. The integration's canonical URL helpers and account handling remain in place. The test fragments in this directory extend disposable copies of existing suites, keeping their SDK, router, native storage and WebView fixtures. No API, census or native project changes enter this rehearsal.

## Results on December 30

| Pass | Passed | What the checks establish |
| --- | ---: | --- |
| Node | 65 | Public launch and cancellation, restored pages, direct HTTPS and app links on cold and warm starts, policy, session store and tools |
| Original browser in the integration | 163 | Six component suites, including the known failure reproduced as a control |
| Proposed patch in the same temporary integration | 106 | Four rerun component suites, including revised handoff expectations, rejection, dismissal and recovery |

The last pass repeats coverage from the previous pass. The counts are separate.

The invite screen remembered the browser's sanitized invitation route, returned to the same preview after synthetic sign-in and made a single GET with no acceptance. Cancelling a handoff kept the edited form. Closing the tools with history and sponsored personalization off produced no preference write. A signed-out or replaced session cleared the live browser, trusted-origin lookup, remembered invitation and pending route. Opted-in secure preferences remain stored per account and become available again to that same account.

The patch shares one pending result only for the same normalized URL and session generation. A different URL or generation gets `false` without a second presentation. A stale completion cannot show an error to the new viewer. A subsequent tap works after dismissal or failure. The OS still controls the actual window until its promise settles.

These tests use synthetic authentication, responses, timers, storage and native boundaries. The Expo notification mock logs warnings during the session tests. No site was published, no app was installed, and no device or live service was exercised. Installed-app routing, OS association files, WebView behavior and real browser dismissal need separate evidence.

## Safe Return comparison

Keep the [local service](../../../artifacts/api-server/src/services/safeReturn/SafeReturnService.ts).
The [staging version](https://github.com/portava/portava.app/commit/b42805a12c) reads an unreviewed
session before updating it. It exempts timers already late at setup and checks the saved deadline
once. Its update filters on the session, owner and pending state. The local update also tests the
stored deadline against the sampled start time in the same statement.

The [comparison](safe-return.mjs) ran both implementations through the same local SQL bridge on
PostgreSQL 16. It checked the actual row and the count of start events after each call.

| Unreviewed start | Local | Staging |
| --- | --- | --- |
| One second before the end or no deadline | Active, one start | Active, one start |
| Exactly at the end or one second after | Pending, no start | Pending, no start, marked expired |
| Already overdue at creation | Pending, no start | Active, one start |
| Deadline changed to the sampled start time just before the write | Pending, no start | Active, one start |

Staging describes the late-at-setup exception as intentional for layovers. It needs an explicit
product decision before adoption. Neither unreviewed path rechecks the wall clock after waiting on
a row lock. Both reviewed paths call the [reviewed start function](../../../artifacts/api-server/src/migrations/4361_safe_return_reviewed_start.sql),
which takes the later of the database clock and the supplied time after it locks and validates the setup.

To repeat, run from `artifacts/api-server` with the [disposable local database](../../../artifacts/api-server/scripts/local-db/README.md)
and its `LOCAL_DB_URL` and `PORTAVA_TEST_CLUSTER_ID`. If the staging commit is missing locally, point
`STAGING_SAFE_RETURN` at the unmodified `SafeReturnService.ts` from that commit. The runner checks the
Git blob ID before loading the file in a temporary directory.

```sh
node --import tsx/esm ../../docs/qualification/browser-links/safe-return.mjs
```
