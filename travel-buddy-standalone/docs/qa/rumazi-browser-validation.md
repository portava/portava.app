# Rumazi browser implementation validation

Recorded on December 28, 2026, on `codex/rumazi-in-app-browser-20261228`, based on `claude/rumazi-release-candidate` at `1f98dfd5fc4f0a9547b027f3bd2b72dcd5b129e1`. The initial implementation was validated as local commit `486c07405af611b516017dd26bd776bcf2d85097`; its source and validation report were published as commits `22dafee` and `a70e015`, with exact tree equality verified before publication.

The approved Astra option 3 is implemented in the existing application. The checks below establish source, component and JavaScript bundling results. They do not establish production readiness or completion of native device verification.

## Initial implementation checks

| Check | Observed result |
| --- | --- |
| Focused Jest component and integration tests | 128 tests passed in 11 suites; no failures or skipped tests reported |
| Node policy, session, native patch and existing link regression tests | 59 tests passed in 9 suites; no failures, cancellations or skipped tests |
| Combined automated tests | 187 passed |
| Full application TypeScript check | Passed with exit code 0 |
| Final iOS Expo JavaScript export | Passed with exit code 0 |
| Final Android Expo JavaScript export | Passed with exit code 0 |
| WebView native package discovery and autolinking | Checked for iOS and Android |
| Native code generation and generated command interface review | Completed for iOS and Android; this is not native compilation |
| Published native wrapper JavaScript parsing | Passed |
| Existing static guards | Import extensions/Sentry, test mocks, close-then-navigate, and route registry passed; registry represented 277 screens and 9 layouts |
| Shared BrowserFrame preview build | Passed |
| Source whitespace validation | Passed before the implementation commit |

The automated coverage includes strict link classification on Node and Expo URL runtimes, international domains, allowed native routes, account and urgent-surface invalidation, duplicate taps, deferred navigation cancellation, chat links without previews, migrated link actions, frame preservation, navigation history, sharing lifecycle and recovery. Native patch assertions and code generation verify source/packaging contracts; device behavior remains a separate requirement.

## CI repair checks

The first [PR CI run](https://github.com/portava/portava.app/actions/runs/52287900371) found three standalone integration failures that the initial focused checks did not cover: the raw keyboard wrapper, the Telegraph browser-sink scanner, and an incomplete accessibility subscription mock in a test. The application TypeScript check passed in that run.

- BrowserHost now uses the existing `KeyboardSafeScrollView` wrapper. That component provides the shared keyboard behavior without inserting another scrolling container. iOS and Android keyboard-event tests keep the same page, edited form, originating screen and browser session mounted.
- The Telegraph scanner parses both browser APIs and examines only their URL argument. The reviewed link-tap exceptions are scoped by file, sink and expression; a browser exception cannot exempt a media fetch. Negative fixtures cover nested expressions, options objects, new destinations and media reuse.
- BrowserFrame's test uses the real subscription shape supplied by the existing React Native mock instead of replacing it with an incomplete object.

| Repair check | Observed result |
| --- | --- |
| BrowserHost, BrowserFrame and both shared keyboard-wrapper suites | 47 tests passed in 4 suites |
| Telegraph message media, link preview and RichText website-link suites | 40 tests passed in 3 suites |
| Standalone test TypeScript ratchet | 0 diagnostics; baseline remains 0 |
| Raw keyboard, nested scroll and test mock guards | Passed |
| Native workflow configuration and installed patch preflight | Passed; does not establish native compilation |

The full standalone `check:all` is being rerun after these repairs. Its outcome will be recorded separately from the focused results.

### Native compilation evidence

[browser-native-verify.yml](../../../.github/workflows/browser-native-verify.yml) compiles the actual Rumazi app entry and its patched native dependencies on Android x86_64 and an iOS arm64 simulator. It uses frozen dependencies and loopback build-time service URLs, and retains compiler logs and available artifacts. It does not deploy, request a paid EAS build, use production credentials or launch a device interaction test. The build script emits `result.json` only after the native build, JavaScript bundle and native-module artifact checks succeed.

### Separate shared-database failures

The [first live DB run](https://github.com/portava/portava.app/actions/runs/52287900407) was blocked by the existing release hold with 100 migrations pending. It also reported 63 missing columns across 19 tables and 357 authorization-contract differences. These are not proof of browser runtime failures, and their guards must not be weakened to make this PR green.

A read-only check of `portava-ci` is saved in [rumazi-browser-ci-database-preflight.json](rumazi-browser-ci-database-preflight.json). The existing target verifier, whose scope ends at migration 4406, reported four function-definition STOP results and one privilege REVIEW result. No database change was made. The [release recovery procedure](../../../docs/qualification/migration-crosswalk-dec18/README.md#rollback) requires a backup of the actual target, successful restoration to a separate database, matching catalog/verifier output, stopped writers and a reviewed migration batch before the hold is lifted. The earlier reviewed batch contains 83 files; it does not approve later files automatically.

## Reproducible commands

Run from `travel-buddy-standalone/` after installing this repository's dependencies with its pnpm patch configuration.

### Component and integration tests

```sh
node_modules/.bin/jest --runInBand --runTestsByPath \
  app/settings/__tests__/privacyPolicy.component.test.tsx \
  src/components/discovery/__tests__/PlaceDetailSheet.wikidata.component.test.tsx \
  src/components/map/__tests__/MapCredit.component.test.tsx \
  src/components/place/__tests__/PlaceCard.component.test.tsx \
  src/components/trip/__tests__/TripEntrySection.serverContract.component.test.tsx \
  src/features/telegraph/__tests__/linkPreviews.component.test.tsx \
  src/components/__tests__/RichText.webLinks.component.test.tsx \
  src/components/__tests__/AboveSheets.component.test.tsx \
  src/components/browser/__tests__/BrowserFrame.component.test.tsx \
  src/components/browser/__tests__/BrowserHost.component.test.tsx \
  src/lib/__tests__/inAppBrowser.component.test.ts
```

### Node tests

```sh
node --experimental-strip-types --test \
  src/lib/__tests__/browserLinkPolicy.test.ts \
  src/lib/__tests__/browserSessionStore.test.ts \
  src/lib/__tests__/browserNativePatch.test.ts \
  src/lib/__tests__/nativeIntent.test.ts \
  src/lib/__tests__/recoveryLink.test.ts \
  src/lib/__tests__/ticketLink.test.ts \
  src/components/__tests__/richTextWebLinks.test.ts
```

### TypeScript

```sh
node --max-old-space-size=6144 node_modules/typescript/bin/tsc \
  -p tsconfig.json --noEmit --pretty false
```

### Platform JavaScript exports

```sh
CI=1 EXPO_NO_TELEMETRY=1 NODE_OPTIONS=--max-old-space-size=4096 \
  corepack pnpm exec expo export --platform ios \
  --output-dir /tmp/rumazi-browser-export-ios \
  --no-bytecode --max-workers 2

CI=1 EXPO_NO_TELEMETRY=1 NODE_OPTIONS=--max-old-space-size=4096 \
  corepack pnpm exec expo export --platform android \
  --output-dir /tmp/rumazi-browser-export-android \
  --no-bytecode --max-workers 2
```

Both final exports produced their platform JavaScript bundle and `metadata.json`. These commands do not produce an installed iOS or Android application and do not compile the native WebView patch.

### Shared visual preview

```sh
node scripts/preview-browser.mjs
```

The preview compiled successfully. The supported preview endpoint returned HTTP 403 / “Site Unavailable,” so no rendered screenshot or live visual interaction was verified. The preview uses the real BrowserFrame and a controlled local restaurant fixture; its iframe is not the production website adapter.

## Outstanding release evidence

- Obtain successful native workflow results for rebuilt iOS and Android clients containing the pinned `react-native-webview@13.15.0` patch and policy version 1. Local JavaScript/code-generation checks are not substitutes for those compiler results.
- Complete [rumazi-browser-device-checklist.md](rumazi-browser-device-checklist.md) on those clients, including form retention, keyboard, gestures, native Share, downloads, website permissions, website-data cleanup, account changes, urgent surfaces, accessibility and old-client fallback.
- Inspect the rendered design and interactions on representative phone and tablet sizes. The unavailable local preview is not visual approval.
- Obtain passing remote checks for the repaired source. Shared-database failures remain governed by the release recovery procedure above.

## Delivery status

The user subsequently approved publication to `portava/portava.app`. The implementation is in [draft PR #864](https://github.com/portava/portava.app/pull/864), targeting `claude/rumazi-release-candidate`. The connected GitHub account was used because the local Git client was not authenticated. The earlier approval rejection is resolved; the PR has not been merged or deployed.

The user then authorized fixing the reported failures. These repairs and their evidence are being added to that same branch. The native build and device checklist remain required before release.

See [rumazi-browser.md](../design/rumazi-browser.md) for the implementation design and native package boundary.
