# Rumazi browser implementation validation

Recorded on December 28, 2026, on `codex/rumazi-in-app-browser-20261228`, based on `claude/rumazi-release-candidate` at `1f98dfd5fc4f0a9547b027f3bd2b72dcd5b129e1`. The initial implementation was validated as local commit `486c07405af611b516017dd26bd776bcf2d85097`; its source and validation report were published as commits `22dafee` and `a70e015`, with exact tree equality verified before publication.

The approved Astra option 3 is implemented in the existing application. The checks below record source, component, JavaScript bundling and observed native compilation results. They do not establish production readiness or completion of native device verification.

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
- The complete Node run exposed five date-sensitive failures in `eventPlaces.test.ts`: its December 26 event had become past while the test still expected an upcoming subtitle. The phone child process now pins only the status clock to December 25. Venue and phone timezone differences, all assertions and production date formatting are unchanged; all six cases in the file pass.

| Repair check | Observed result |
| --- | --- |
| BrowserHost, BrowserFrame and both shared keyboard-wrapper suites | 47 tests passed in 4 suites |
| Telegraph message media, link preview and RichText website-link suites | 40 tests passed in 3 suites |
| Standalone test TypeScript ratchet | 0 diagnostics; baseline remains 0 |
| Raw keyboard, nested scroll and test mock guards | Passed |
| Native workflow configuration and installed patch preflight | Passed; does not establish native compilation |

### Complete app regression results

| Check | Observed result |
| --- | --- |
| Full app Node suite | 10,526 passed; 0 failed, cancelled or skipped |
| Full native-renderer Jest component suite | 19,340 passed in 1,803 suites; 0 failed or pending |
| Full web-renderer Jest component suite | 100 passed in 16 suites; 0 failed or pending |
| Combined app tests in these three runners | 29,966 passed |
| Test mock, private-media, avatar/icon, development-proxy and orphan-test guards | Passed; 14 avatar/icon guard cases passed; 0 orphan tests |
| Full application and test TypeScript checks | Both passed; test ratchet remains at 0 diagnostics / baseline 0 |

These are the existing standalone `check:all` stages, executed individually after the clock repair. The native Jest run used `--maxWorkers=3` with the existing worker memory limit; no test file, assertion or guard was excluded. The earlier monolithic run was interrupted during its component stage after the Node clock failures had been diagnosed; it is not reported as a passing aggregate run.

### Backend static-check repairs

The schema-reference extractor now follows lexical bindings, relative named exports, finite projections and bounded row builders. Parameters no longer borrow unrelated same-named declarations from other scopes. Unknown runtime inputs, arbitrary callback shapes, mutated projections and unresolved computed keys remain visible as unresolved. Existing bounded write helpers name their current fields explicitly; optional fields remain omitted and explicit null/false values are preserved.

The unresolved ledger is reduced from 133 sites across 70 keys to 79 sites across 50 keys. Twenty obsolete keys were removed; no new key or higher ceiling was added. Database, read-side schema and authorization baselines are unchanged.

| Check | Observed result |
| --- | --- |
| Final focused scanner and affected API behavior batch | 340 passed |
| Crew, evidence, mirror and Highlight payload-preservation batch | 157 passed |
| Extractor and map/flatMap regression batch | 28 passed |
| Canonical schema-reference check | 7,294 references checked; no new undeclared columns |
| Remaining unresolved sites versus ledger | Exact match |
| Targeted extractor TypeScript check with repository strictness | Passed |
| All seven changed API test files and their imported source | Passed with the existing test compiler options and ambient declarations; this is a targeted check, not the complete test corpus |
| Test registration and CI package-script preflight | Passed |
| Documentation citations | 22,865 checked; all error categories zero |
| Census freshness | 13 of 13 checkable; zero stale |
| Census scope, integrity and row labels | Passed; historical verdicts and totals unchanged |
| Full production API TypeScript check | Passed with exit code 0 |
| Full API-test TypeScript check for the repaired backend | Local compiler terminated without diagnostics at the repository's normal 8,192 MB heap budget; unscorable, not a pass. Verification on the larger CI runner remains required |

The focused batches overlap and are not added into a single test total. They are source, compiler and controlled behavior evidence; no live database migration or hosted behavior is inferred from them.

### Native compilation evidence

[browser-native-verify.yml](../../../.github/workflows/browser-native-verify.yml) compiles the actual Rumazi app entry and its patched native dependencies on Android x86_64 and an iOS arm64 simulator. It uses frozen dependencies and loopback build-time service URLs, and retains compiler logs and available artifacts. It does not deploy, request a paid EAS build, use production credentials or launch a device interaction test. The build script emits `result.json` only after the native build, JavaScript bundle and native-module artifact checks succeed.

| Platform at browser implementation commit `825c907efcc04db56a7f7e74f72b039a9ea62447` | Observed result |
| --- | --- |
| [Android x86_64 Release](https://github.com/portava/portava.app/actions/runs/52296956403/job/161734037218) | Passed. Gradle reported `BUILD SUCCESSFUL` in 23m 50s; the patched WebView Kotlin source compiled, the production JavaScript bundle and native libraries were packaged, and the native DEX policy-symbol checks passed |
| [iOS arm64 simulator Release](https://github.com/portava/portava.app/actions/runs/52296956403/job/161734037575) | Native compilation in progress; no success claimed |

The Android workflow produced artifact `browser-native-android` (ID `18052008380`, 62,414,302 bytes; archive SHA-256 `416ef07201da3e41fa3285088a05ab1e872755c0b016c96634647c53ce173142`). This is compiler, linker and bundle evidence, not device interaction or visual approval.

### Separate shared-database failures

The [first live DB run](https://github.com/portava/portava.app/actions/runs/52287900407) was blocked by the existing release hold with 100 migrations pending. It also reported 63 missing columns across 19 tables and 357 authorization-contract differences. These are not proof of browser runtime failures, and their guards must not be weakened to make this PR green.

A read-only check of `portava-ci` is saved in [rumazi-browser-ci-database-preflight.json](rumazi-browser-ci-database-preflight.json). The existing target verifier, whose scope ends at migration 4406, reported four function-definition STOP results and one privilege REVIEW result. No database change was made. The [release recovery procedure](../../../docs/qualification/migration-crosswalk-dec18/README.md#rollback) requires a backup of the actual target, successful restoration to a separate database, matching catalog/verifier output, stopped writers and a reviewed migration batch before the hold is lifted. The earlier reviewed batch contains 83 files; it does not approve later files automatically.

A second read-only query compared the complete SHA-256 of those four function definitions with the existing December 21 rehearsal record. All four still match the documented target definitions exactly. That record explains comment/whitespace differences and the dependent readiness pins; this check establishes that the same definitions remain, not that the restoration prerequisite is met. The original STOP and REVIEW results are retained unchanged. The restricted `ranking_debug_samples` grant remains restricted.

[rumazi-browser-ci-pending-migrations.csv](rumazi-browser-ci-pending-migrations.csv) preserves the 100-file planner order observed in [the schema job](https://github.com/portava/portava.app/actions/runs/52287900407/job/161707551728) at `2026-12-28T12:08:42Z`, with checksums computed from this checkout. Compared with the December 21 plan, 82 files match, `4395_trail_payment_cancellation.sql` has a changed checksum, and 17 files are additional. This is a review inventory, not an apply receipt or approval. The planner and target must be read again immediately before an eventual apply.

The CSV's `planner_sql_classification` preserves the planner's terminology: `unwrapped` means a file contains an outer `BEGIN; … COMMIT;` that the planner strips before placing its body and ledger receipt in a per-file transaction. Any postcondition tail after the original `COMMIT` runs afterwards in a separate transaction; assertions already inside the body remain with it. The complete 100-file sequence is not one atomic transaction.

[rumazi-browser-database-batch-review.md](rumazi-browser-database-batch-review.md) reviews the changed payment migration and all 17 additions, including data changes, visibility defaults, erasure readiness, dependencies and reversal limits. It is a source review, not migration approval or a restored-target rehearsal. The payment recovery procedure must reconcile post-backup provider activity and complete payment/operator records before any refund process restarts.

The [proposed ordered refund-recovery procedure](../../../docs/qualification/trail-refund-recovery-proposal-20261228.md) now specifies the comparison manifest, record dependencies, provider/manual-return decisions, journal and webhook consistency, restart conditions and required rehearsal cases. It remains unqualified: no target-specific importer, external reconciliation, restored-target rehearsal or restart approval is established by writing the proposal. Existing recovery holds remain in force.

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

- Obtain the remaining iOS native workflow result for a rebuilt client containing the pinned `react-native-webview@13.15.0` patch and policy version 1. Android compilation has passed; local JavaScript/code-generation checks are not substitutes for the iOS result.
- Complete [rumazi-browser-device-checklist.md](rumazi-browser-device-checklist.md) on those clients, including form retention, keyboard, gestures, native Share, downloads, website permissions, website-data cleanup, account changes, urgent surfaces, accessibility and old-client fallback.
- Inspect the rendered design and interactions on representative phone and tablet sizes. The unavailable local preview is not visual approval.
- Obtain passing remote checks for the repaired source. Shared-database failures remain governed by the release recovery procedure above.

## Delivery status

The user subsequently approved publication to `portava/portava.app`. The implementation is in [draft PR #864](https://github.com/portava/portava.app/pull/864), targeting `claude/rumazi-release-candidate`. The connected GitHub account was used because the local Git client was not authenticated. The earlier approval rejection is resolved; the PR has not been merged or deployed.

The user then authorized fixing the reported failures. This repair batch and its evidence belong to that same branch and draft PR. Android native compilation has passed; the remaining iOS result, remote checks, device checklist and shared-database recovery requirements remain necessary before release.

See [rumazi-browser.md](../design/rumazi-browser.md) for the implementation design and native package boundary.
