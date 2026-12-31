# Browser and app link integration

The isolated checkout now preserves public destinations through the [tour launch](../../../public-tour/open-rumazi.js),
[mobile link policy](../../../travel-buddy-standalone/src/lib/browserLinkPolicy.ts) and
[browser handoff](../../../travel-buddy-standalone/src/lib/inAppBrowser.ts).
The [integration runner](run.mjs) tests the current files in a disposable copy. It no longer
fetches an older implementation or applies a proposed fix at test time.

## What changed

- A marked iOS visit makes one automatic attempt for a supported destination. The button retains
  the same path after cancellation. Reloads and restored pages never launch automatically.
  The waitlist stays available. The exact home link `travelbuddy:///` uses the app's session gate.
- The tour and the browser forward only public route parameters. A query cannot replace an
  invitation token or direct the visitor elsewhere. The exact HTTPS `www.rumazi.com` alias and
  canonical domain resolve to the same screen. Private screens, lookalike hosts and account
  callbacks cannot become native destinations through this path.
- A pending system presentation can be shared only by the same normalized URL, handoff method
  and session. A different request returns `false`. The [message preview](../../../travel-buddy-standalone/src/features/telegraph/linkPreview/LinkPreviewCard.tsx)
  offers a retry after a refusal. Dismissal or failure frees the next attempt. A previous login's
  delayed result cannot display an error or navigate on the next account.
- Signing out clears the active page, pending invite, deferred navigation and trusted-origin lookup.
  Opted-in secure preferences remain stored separately for each account. Declining the optional
  tools records no preference or browsing history.

## December 30 rerun

| Check | Result |
| --- | --- |
| Public launch, app links, browser policy, session store, browser tools and WebView package checks | 75 passed |
| Ten component suites including sign-in, invitation return, cancellation, retry and account replacement | 204 passed |
| API share pages and the bridge from the served invitation button to the mobile policy | 68 passed |
| Headless WebKit with a simulated iPhone viewport and cancelled OS launch | Manual link and waitlist visible, no retry on reload, private route refused |
| Native package configuration, scene lifecycle and build setup | 12 passed |
| Standalone production and test TypeScript | Zero diagnostics |

The signed-out invitation flow returned to the original preview with one GET and no automatic
acceptance. The mock Expo environment emitted a notification support warning. No live services,
phone, app installation, deployment, browser branch or census acknowledgement were changed.

## Repeat locally

Use Node 24 and the locked standalone dependencies, including the patched WebView and `tr46` 3.0.0.
From the repository root run

```sh
node docs/qualification/browser-links/run.mjs
(
  cd artifacts/api-server
  NODE_ENV=test SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
    node --require ../../travel-buddy-standalone/node_modules/tr46 --import tsx/esm --test \
      src/test/wellKnownShare.test.ts ../../docs/qualification/browser-links/api-landing.test.mjs
)
```

The [public tour](https://github.com/portava/portava.app/commit/93e30a06f6) is a separate static site.
This checkout tracks the two changed files. For the [WebKit test](tour-webkit.mjs) provide the
unchanged assets from the pinned site, a resolvable `playwright-core` and its matching WebKit.
The test serves all requests from disk and intercepts the outgoing custom scheme.

```sh
assets=$(mktemp -d)
git -C "${RUMAZI_SITE_REPO:-$HOME/rumazi-site}" archive 93e30a06f6 public-tour | tar -xf - -C "$assets"
node docs/qualification/browser-links/tour-webkit.mjs "$assets/public-tour"
```

The isolated page test supplies a nested path directly. The live tour has no verified rewrite
for nested paths. Keep actual invitation URLs on the API's private, no-store landing page.
It already emits a token-preserving button. No invitation is sent to the waitlist host.
Hosted URL rewrites, OS associations, native WebView behavior and real dismissal remain unverified.

This checkout also has a complete local copy of the static site with the changed files overlaid in
`.local/dec30/public-tour/`. Its assets and the test logs in `.local/dec30/` stay outside Git.

The mobile sources came from local `793def7508`, a descendant of [the in-app browser](https://github.com/portava/portava.app/commit/eb539d7f1c).
The prior comparison matched 18 selected mobile files against [the browser tools commit](https://github.com/portava/portava.app/commit/e013806bd6).
The isolated integration takes the browser host, its dependencies and WebView patch, session
and safety hooks and the message preview entry point. Other branch changes remain separate.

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
