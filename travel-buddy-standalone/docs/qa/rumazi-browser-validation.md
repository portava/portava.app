# Rumazi browser implementation validation

Recorded on December 28, 2026. These results apply to implementation commit `486c07405af611b516017dd26bd776bcf2d85097` on `codex/rumazi-in-app-browser-20261228`, based on `claude/rumazi-release-candidate` at `1f98dfd5fc4f0a9547b027f3bd2b72dcd5b129e1`.

The approved Astra option 3 is implemented in the existing application. The checks below establish source, component and JavaScript bundling results. They do not establish production readiness or completion of native device verification.

## Completed checks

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

- Compile rebuilt iOS and Android clients containing the pinned `react-native-webview@13.15.0` patch and policy version 1. No Xcode, Java or Gradle compilation was available in this environment.
- Complete [rumazi-browser-device-checklist.md](rumazi-browser-device-checklist.md) on those clients, including form retention, keyboard, gestures, native Share, downloads, website permissions, website-data cleanup, account changes, urgent surfaces, accessibility and old-client fallback.
- Inspect the rendered design and interactions on representative phone and tablet sizes. The unavailable local preview is not visual approval.
- Run remote CI after the implementation is pushed. No remote CI result exists for this branch yet.

## Delivery status

The implementation is committed locally. Automatic approval review rejected the attempted push because sending the source to `portava/portava.app` and creating a remote branch had not been explicitly authorized for that destination. No alternative push path was used, and no remote branch, draft PR or deployment was created.

The proposed remote action is to push `codex/rumazi-in-app-browser-20261228` to `portava/portava.app` and open a draft PR targeting `claude/rumazi-release-candidate`. The native build and device checklist remain required before release.

See [rumazi-browser.md](../design/rumazi-browser.md) for the implementation design and native package boundary.
