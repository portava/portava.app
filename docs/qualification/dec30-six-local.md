# Rumazi local integration results · December 30, 2026

The baseline was `ed3b7b8a6c`. The checkout includes the published local booking
rehearsal `d90422c807`, Buddy guard `ca0e6161e5` and selected browser sources.
The census review below covers the integrated sources through `bb513edb8d`. The staging API
remains separate. The hardware checks used temporary packages on the Galaxy A16.
No hosted target, issue status, release approval or requirement verdict changed.

## Results

| Area | Local commit | Evidence |
| --- | --- | --- |
| [Unread counts](../../travel-buddy-standalone/src/hooks/__tests__/useUnreadCounts.shared.component.test.ts) | `95141263de` | 458 tests in 20 mobile suites passed. The two badge suites also passed all 25 tests with open-handle detection and a normal Jest exit. |
| [API shutdown](trip-invitations/README.md#shutdown-regression-on-the-december-30-integration) | `287928c087` | 783 focused API tests passed, including seven lifecycle tests. Both invitation paths preserved the reply before timeout and produced just one decision after retries. |
| [Migration compatibility](migration-crosswalk-dec18/dec29-local-4501.md) | `2e04f2b867` | All 121 crosswalk tests passed. The original 4485 fixture refused unsafe edits with 503 before writing. The legacy and separate companion fixtures saved the change. |
| [Offline permissions](../../artifacts/api-server/scripts/local-db/README.md#client-authorization-on-postgresql-16-and-17) | `4557b580a4` | Seven tests passed on each of PostgreSQL 16.15 and 17.11. Each catalog covered 91 relations and 277 policies. |
| [Holiday hours](../../artifacts/api-server/src/test/venueSchedules.test.ts) | `58a40bf0e3` | 30 tests passed. All 90,720 minute comparisons matched, including the early close, full closure and return to normal hours. Withdrawal removed the executable recommendation. |
| [Browser and Safe Return](browser-links/README.md) | `048f2ae7c6`, `2cc0118e3d`, `1679745a6a` | The handoff rerun passed 75 Node, 204 component and 68 API checks plus headless WebKit. Twelve earlier service cases compared local and staging writes on PostgreSQL. |

Counts overlap and should be read separately. A focused 41-test database run covered
permissions, the three Buddy fixtures, Safe Return recovery and invitation rehearsal consistency.
API production typechecking, API and standalone test typechecking, test registration, scheduler
coverage, scheduler relative windows, document citations, census integrity and schema references
passed. The static schema check reported zero known dead references.

## Full local suites, 30 December

Both package commands exited successfully on `bb513edb8d` in the isolated checkout.
Each ran from start to finish with its default test list, worker settings and timeouts.
The runs used local fixtures and dummy service credentials. The counts below come
from the two complete commands. Earlier attempts and focused reruns are excluded.

| Suite | Passed | Coverage |
| --- | ---: | --- |
| API pretest | 3,158 | 113 registered files |
| API embedded SQL | 18 media and 69 memory | Six media files and three memory files |
| API main | 56,681 | 2,564 registered files |
| Standalone Node | 10,915 | 528 files |
| Standalone native components | 22,093 | 1,929 suites |
| Standalone web components | 103 | 17 suites |

The API runner reports zero skipped individual tests. The detailed log marks
297 suites as skipped under the default package configuration. All 297 passed in
[separate database runs](#excluded-api-suites). No hosted target or phone was used.

Both packages passed production and test typechecking. The standalone image, configuration,
meeting card, proxy and test registration checks passed. Separate local runs passed 368 tests
on PostgreSQL 17, 57 account and memory tests on PostgreSQL 16, 15 database race tests,
273 Telegraph integration tests and two real encoding tests with FFmpeg and FFprobe 8.0.

The media worker now finishes staging checks before renaming its output directory. Browser
navigation dismisses a covering page and preserves a minimized one. The destination picker
owns its recipient list and delivery confirmation. Badge broadcasts accept only the four
numeric totals. No conversation-to-memory exception was added.

The push deadline test waits for the logger before controlling the clock. The event
read-failure fixture uses a fixed trip clock for dispatch and departure. The trip privacy
fixture closes each connection so a long source scan cannot leave the next request with a
stale socket. The earlier intermittent API and standalone failures cleared in
the complete runs.

On the first run, the embedded database used the machine clock while the menu review
used a simulated time. Aligning only the receipt and proposal exposed a later funding
conflict. The fixture now keeps the API and embedded database at the same time through
the review transaction and checks both issuance timestamps. The event case passed
in 435 seconds with its expiry assertions intact. The Wall test now measures process
CPU time directly. Adding 6.6 ms of CPU time to 98 sequential database rounds at
4 ms each gave a modelled 399 ms against the 500 ms limit. The separate elapsed
p50 and p95 checks also passed.

The successful commands used the repository's package runner.

```sh
CI=true bash .github/scripts/pnpm-run.sh artifacts/api-server @workspace/api-server test
CI=true bash .github/scripts/pnpm-run.sh travel-buddy-standalone travel-buddy-standalone check:all
```

Each log directory under `.local/dec30/` contains the tested commit, start time,
end time, exit code and full output in `run.log`. The passing directories are
`complete-api.hOuizV8l` and `complete-standalone.VP4zHCcw`.
The standalone command passed all 11 checks. Census logs for these commands use
the prefix `uninterrupted-final-`.

### Excluded API suites

The [suite ledger](dec30-excluded-api-suites.tsv) accounts for all 297 distinct
suite names in the package log, seven in pretest and 290 in the main run.
The 297 suites span 237 files. Earlier runs covered 294 suites. The three
remaining suites passed on separate copies of the migrated PostgreSQL 16.15
database in the isolated checkout at `280b25e4e7`.

| Evidence | Suites | Tests passed within those suites |
| --- | ---: | ---: |
| Earlier PostgreSQL 16 kernel runs | 275 | 2,137 |
| Earlier PostgreSQL 17 native runs | 18 | 307 |
| Earlier PostgreSQL 16 own-media run | 1 | 17 |
| Discovery §74 | 1 | 5 |
| Telegraph 2812 report evidence | 1 | 2 |
| Telegraph 2813 request origin | 1 | 4 |
| **Total** | **297** | **2,472** |

The three complete files passed 75 tests with no failures, cancellations, skips
or todos. Only the 11 previously excluded cases count toward the table. Discovery
checked the Unicode fold, search, duplicate detection and stored slug migration.
Telegraph checked forced row security, policies, foreign keys, feature flags,
column defaults and rejected inserts. A synthetic profile ensured that the
request-origin inserts attempted to write a row. All three copies were removed
and the private server stopped. No code or test changes were needed.

Ledger line numbers start at one. Package lines refer to
`complete-api.hOuizV8l/run.log` under `.local/dec30/`. Evidence paths use that
same base and source paths start at `artifacts/api-server/`. Each TAP entry
points to a passing suite with the same title. Native runner entries use the
[manifest](../../artifacts/api-server/scripts/run-memory-native-tests.mjs)
to match the exact title to its file and executed count. Only completed suites
from the accepted kernel results below count. The totals overlap the database
runs elsewhere in this report. Census logs after this review use `excluded-final-`.

### Standalone test coverage

The inventory accounts for **2,480 JavaScript and TypeScript test files**. The
main runners cover 2,474. The two Jest discovery lists matched every passing
file in the uninterrupted run, including 1,929 native and 17 web suites.
The Node runner has no known-broken exclusions. On rerun all 10,915 tests
in 528 files passed, with no skips, cancellations or todos. The orphan
allowlist is empty.

Six files sit outside those discovery roots. The avatar guard passed 14 cases
and the separate [Telegraph observer](telegraph/pair/observer.mts) passed 10.
The native configuration command previously ran three files. It now includes
[the Android link plugin tests](../../travel-buddy-standalone/plugins/withLatestAndroidLink.test.cjs).
Both new cases passed, bringing the four-file check to 14 passes.

Some cases register only when the server sources or local fixtures are present.
The following results overlap the main runs. They count complete files, including
the cases that need those fixtures.

| Follow-up | Local result |
| --- | --- |
| Map projection and address sharing | All seven projection comparisons ran. The two map components and checkout passed 107 cases, including all 17 address checks that require the server sources. |
| Creator earnings | Seven API cases produced synthetic responses on a private PostgreSQL 16 copy. Five screen tests passed, including the two creators’ correction histories. |
| Pulse and Trip Plan | All 224 event API tests passed. The connected client ran three cases and the server verified eight menu responses across both surfaces. |
| Story restart | All 54 component tests passed against the loopback API and disposable PostgreSQL 17. Uploads and stamps used fixtures. |
| Compass booking | The connected replay failed when the screen chose December 2030 for a different offer. It now uses the API fixture’s start time and checks the requested time and stored date. All 242 booking API tests passed with the replay enabled. |

The Compass replay selects one checkout case. The complete checkout file also
passed in the 107-case run. Both packages passed test typechecking. The
changes affect test registration and fixtures only.

Separate native runs passed 16 JVM tests, seven Swift policy fixtures, 23
AVFoundation cases and 11 Rust tests. The video core compiled against both iOS
SDKs. A fresh Android 36 emulator passed three nearby, six upload and three
video tests. The module harnesses repeated 13 of the JVM cases. That emulator review did
not cover the installed app or Maestro. The Android follow-up below covers both.

The local inventory is `.local/dec30/standalone-review/all-standalone.tsv`.
The same folder holds the test logs and verification scripts. Census logs
after this review use the prefix `standalone-review-final-`.

### Android OpenMLS follow-up, 31 December

All five [OpenMLS instrumentation tests](../../travel-buddy-standalone/vendor/expo-openmls/android/src/androidTest/java/expo/modules/openmls/FfiBar2InstrumentedTest.kt)
passed on a fresh Android 16 emulator (API 36, ARM64) at `21b4049928`.
AndroidJUnitRunner reported a start and a pass for each method, with no skips.
The tests verified the Android runtime, packaged native library loading, a
UniFFI call and a two-party message round trip. After restoring the receiver's
saved state, the final test rejected the previously read message and accepted
the next one.

The test APKs used the unchanged test class, Kotlin bindings generated from
the checkout and a release build of its locked Rust dependencies with NDK
27.1.12297006. The packaged OpenMLS and JNA libraries matched the build output
and the JNA 5.14.0 Android archive byte for byte. This run covered the ARM64
module in an isolated test app. The [earlier Android record](../telegraph/completion-work-20261105.md)
documents the other architecture builds. The emulator and its private ADB
server were stopped after the run.

Local evidence is in `.local/dec30/openmls-review/instrumentation.log` and
`.local/dec30/openmls-review/verified.json`. Census logs use `openmls-final-`.

### Galaxy A16 with the earlier QA runtime, 31 December

The Galaxy A16 ran Android 17, API 37, on ARM64. Each test used its own
temporary Android package. The app already installed on the phone kept its
package and data. The checkout supplied all three Expo entries and their
assets. The native runtime came from the checksum-verified 29 December QA
APK. Its Android upload sources matched the checkout. The test packages
contained the upload service, Expo bridge, React Native and OpenMLS libraries.
This run reused the native runtime and did not run Gradle's full release build.

| Check | Result |
| --- | --- |
| [Production entry](../../travel-buddy-standalone/modules/portava-background-upload/tests/device/smoke-app.sh) | The full bundle started JavaScript on a cold launch. The same process survived 30 seconds with no crash. |
| [Device harness](../../travel-buddy-standalone/modules/portava-background-upload/tests/device/DeviceHarness.tsx) | All six cases passed together against local Supabase Storage 1.84.19 and PostgreSQL 17. The tests compared all three parts, rejected a different origin, verified JavaScript and notification cancellation, replaced an upload session and checked completion after Home. |
| [Maestro](../../travel-buddy-standalone/e2e/maestro/saved_places_filter_reset.yaml) | The real trip saved-places section and map ran inside a two-screen Expo Router fixture. The selected category survived reopening. Removing its only pin reset the selection and cleared the stored preference. The flow checked the result after another remount. |

The proxy received 3,923,968 more bytes while the launcher had focus, then
verified the stored 4 MiB part. In the cancellation check, the connection
closed before the 21,084,000-byte body finished. The Storage listing contained
the three control parts and no cancelled object. The larger cancellation body
keeps a USB tunnel from buffering the entire transfer before the first progress
callback. The harness also preserves a single run across activity remounts.

For another hardware run, use separate QA application IDs under
`com.passporttravelbuddy.qual` with the original Java namespace. The three
suffixes are `full`, `upload` and `maestro`. Use the CI localhost settings and
a localhost-only certificate in the upload package. The smoke script accepts
`-` as its APK argument for an installed QA build. Set `UPLOAD_PREINSTALLED=1`
for the upload runner and `STORAGE_DIRECT=1` when serving Storage without a
gateway. The [Maestro entry](../../travel-buddy-standalone/e2e/maestro/SavedPlacesHarness.tsx)
checks its native application ID before mounting the synthetic trip. This
flow covers the trip section with local data. Account sign-in and a live
crew sync are outside its scope.

Evidence is under `.local/dec30/android-full/`. The census logs have the
prefix `android-full-final-`.

### Galaxy A16 with fresh Gradle releases, 31 December

At `0612f5cf76`, a fresh Expo prebuild from the isolated checkout supplied
three ARM64 release APKs. Gradle 8.14.3 and JDK 17 ran
`:app:assembleRelease -PreactNativeArchitectures=arm64-v8a` for the full
app, upload harness and Maestro entry. Each used test signing, the separate
QA IDs above and local service settings. No previous APK supplied any code.

The first attempt stopped when one module requested an unavailable NDK.
A local Gradle init script selected Expo's NDK 27.1.12297006 for all modules
and disabled C++ debug symbols. The next attempt built OpenMLS and then ran
out of space while bundling JavaScript. After reclaiming space, we verified
the checksums of the three freshly compiled Rust libraries and generated
Kotlin bindings. Gradle resumed with `-x :expo-openmls:buildRustAndroid` to
keep those outputs. All three APKs matched the Gradle outputs for OpenMLS,
Expo Modules Core, React Native and Hermes. Each had a distinct JS bundle.

| Galaxy A16 check | Result |
| --- | --- |
| Full app | The production entry cold-started in 2,849 ms. JavaScript started and the same process ran for 30 seconds without a crash. |
| Uploads | All six tests passed together against local Storage and PostgreSQL. The three parts matched all 10,542,000 bytes. The cancelled object was absent. The server received 4,005,888 additional bytes after Home and verified the complete 4 MiB part. |
| Maestro | The saved-places flow passed all 28 steps in 56.7 seconds. In the synthetic Paris trip, Restaurants survived reopening. Removing its last pin restored All in storage and on the reopened map. |

After cleanup, no test packages or test port mappings remained. The original
app's version and installation timestamps matched the pre-test record.
The local APKs and checksums are in `.local/dec30/android-release/apks/`
and `.local/dec30/android-release/evidence/summary.json`. The census log
prefix is `gradle-release-final-`.

### Uninterrupted Galaxy release builds, 31 December

At `ac2dab4462`, a single Gradle 8.14.3 invocation assembled the full
app, upload harness and Maestro flow as three test-signed ARM64 release
variants. It ran `clean :app:assembleRelease` with `--rerun-tasks`, the
build cache disabled and no excluded tasks. The successful run took
19 minutes 4 seconds and executed 1,726 of 1,758 actionable tasks. Gradle
reported 32 up to date. The log shows fresh Rust builds for all three
architectures, binding generation, Kotlin compilation and separate Hermes
bundles. All three APKs passed signature and alignment checks.

Two setup attempts ended before packaging. The isolated build now reclaims
temporary Cargo files only after staging the native libraries and generating
the bindings. The NDK includes the architecture-specific linker runtimes.
The successful invocation started without a Cargo target directory and
ran through packaging without a restart.

All six upload cases passed together against local Storage. The server
received 3,989,504 more bytes after Home and verified the complete 4 MiB
object. The cancelled upload stopped after 8,790,016 of 21,084,000 bytes
and left no stored object. Maestro passed all 28 steps in 56 seconds,
including the saved category and its reset after the last restaurant
was removed from the synthetic trip.

A different APK appeared under `com.passporttravelbuddy.qual.full` while
Gradle ran. The install guard preserved it. A second uninterrupted clean
build used `com.passporttravelbuddy.qual.cleana16.full` and took 29 minutes
58 seconds. Only the package ID changed in the local copy of the smoke
script. The 20,567,340-byte Hermes bundle matched the first full variant.
All 37 native libraries matched this second build's Gradle outputs. Seven
differed between builds and had identical exported symbol names. The two
OpenMLS libraries embed different build paths.

The Galaxy cold-started the second full-app APK in 2,348 ms. JavaScript
started and the same process ran for 30 seconds without a crash. Cleanup
removed the three installed test packages. The original app's version and
installation timestamps and the other QA app's checksum were unchanged.
No test drivers or tunnel mappings remained.

Local logs, APKs and checksums are in `.local/dec30/android-clean/` and
`.local/dec30/android-clean-full/`. The combined report is
`android-clean/evidence/summary.json` under `.local/dec30/`. The census
log prefix is `gradle-clean-final-`.

### Native library comparison, 31 December

Of the 37 ARM64 libraries in the two saved full-app APKs, 30 were identical.
The other seven recorded 93 local source paths in total. Six C++ libraries
embedded the Gradle cache path to `propsConversions.h` in logging code.
Screens also embedded its checkout path to `RNSScreenShadowNode.cpp`.
OpenMLS recorded 85 Cargo registry paths and one generated UniFFI path.
The different path lengths shifted data addresses. The differing instruction
bits were confined to immediates in ARM64 address, addition and load/store
instructions. Shared library dependencies and exported names matched.

The [Expo plugin](../../travel-buddy-standalone/plugins/withAndroidNativePaths.js)
maps C++ macro paths in release builds. The
[Android Rust task](../../travel-buddy-standalone/vendor/expo-openmls/android/build.gradle)
maps the module and Cargo directories while keeping filenames for diagnostics.

Two fresh Expo prebuilds used different directory lengths and Gradle home
paths. The second used the relocated dependency cache offline. With Gradle
8.14.3, JDK 17 and NDK 27.1.12297006, both runs executed all 93 tasks for
`:app:buildCMakeRelWithDebInfo[arm64-v8a]` and `:expo-openmls:buildRustAndroid`.
Both used the earlier release settings, including disabled C++ debug symbols.
All 139 C++ compile commands in each run contained both mappings.

All seven ARM64 outputs matched byte for byte before and after NDK stripping.
They retained their exported names and dependencies and contained no local
paths from either build. OpenMLS also matched on ARMv7 and x86-64. This
comparison covered the native targets only. The original APKs remain intact.

Run the [comparison](../../travel-buddy-standalone/scripts/check-android-native-paths.mjs)
from the checkout root with two full APKs or two extracted ARM64 directories.
The saved outputs can be checked with the following command.

```sh
node travel-buddy-standalone/scripts/check-android-native-paths.mjs \
  .local/dec30/native-diff/north/stripped \
  .local/dec30/native-diff/south-longer/stripped
```

The original and rebuilt hashes are recorded in `baseline.json` and
`comparison.json` under `.local/dec30/native-diff/`. The Sensing and Wall
reviews cover the added plugin registration in `app.json`. Sensing consent,
device orientation and tablet support are unchanged. Census logs use the
prefix `native-paths-final-`.

### Clean release APK comparison, 31 December

At `b55c986535`, two separate Expo prebuilds ran Gradle 8.14.3
`clean :app:assembleRelease` with `--rerun-tasks`, no build cache and no
excluded tasks. The first assembled the full, upload and Maestro variants
in 18m 26s. The second built the full app alone offline in 8m 43s.
The second run reused the Gradle dependency cache in a new directory.
Each run compiled OpenMLS for ARM64, ARMv7 and x86-64, generated Kotlin
bindings and built the ARM64 app. All four test-signed APKs passed
signature verification and 16 KiB alignment checks.

All 37 ARM64 shared libraries matched byte for byte across both full APKs
and both harness APKs. Each packaged library also matched its own Gradle
output. This includes all seven libraries that previously recorded local
paths. The full APKs contained the same 20,567,340-byte Hermes bundle.

Of the 1,746 entries in each full APK, 1,742 matched. The four differences
were `classes4.dex`, `classes5.dex`, `classes6.dex` and the baseline profile.
The [DEX and profile audit](#dex-and-baseline-profile-audit-31-december)
below accounts for those differences. The whole APK hashes differ.

The Galaxy A16 was initially unavailable over USB. Both full APKs
cold-started on a fresh ARM64 API 36 emulator in 476 ms and 560 ms.
Both started JavaScript and kept the same process for 30 seconds without
a crash. All six upload cases passed against local Storage. A further
4,055,040 bytes arrived after Home, and cancellation left no stored object.

Maestro initially waited for the default ADB listener before running
any steps. After the emulator connected over loopback, Maestro 2.14.0
passed all 28 steps of the saved places filter reset flow in 37.054 seconds.
The temporary emulator, Storage service and database were stopped.

The APKs use the QA package prefix `com.passporttravelbuddy.qual.pairb55c`
and local service settings. In `.local/dec30/release-pair-b55c/`, the full
APKs are `apks/full-a.apk` and `apks/full-b.apk`. The `evidence/` directory
contains `apks.sha256`, `library-comparison.json`, `zip-entries.json`,
`dex-string-diff.json` and the `emulator/` test reports. The census log
prefix is `release-pair-final-`.

### Galaxy A16 verification of the clean APKs, 31 December

After the Galaxy A16 (SM-A166U, ARM64, API 37) reconnected over USB, the
same four APKs passed checksum, signature and alignment checks. All 37
native libraries still matched. The phone cold-started `full-a.apk` in
4,447 ms and `full-b.apk` in 2,650 ms. Each started JavaScript and kept
the same process for 30 seconds without a crash.

All six upload cases passed against local Storage. JavaScript cancellation
left no stored object, and the notification's Cancel action reached
JavaScript. Storage received 3,989,504 more bytes after Home and verified
the complete 4 MiB object. Maestro 2.14.0 passed all 28 steps of the saved
places flow in 53.986 seconds, including the reset from Restaurants to All.

Cleanup removed the temporary apps, Maestro drivers and test port mappings.
The original app and the pre-existing QA app retained their APK checksums,
versions and installation timestamps. Both local services were stopped.
The hardware reports are under
`.local/dec30/release-pair-b55c/evidence/galaxy-20261231-1216/`.
The census log prefix is `galaxy-pair-1216-`.

### DEX and baseline profile audit, 31 December

The two signed APKs used the same application ID and different Gradle
variants. The build logs confirm that both the app and Expo generated
`BuildConfig` and compiled Kotlin for `fullRelease` in `full-a.apk` and
`release` in `full-b.apk`.

| File | Difference in the flavored APK |
| --- | --- |
| `classes4.dex` | Expo adds `BuildConfig.FLAVOR = "full"`. Six Expo delegate and host method IDs use the `$expo_fullRelease` suffix. |
| `classes5.dex` | The app adds `BuildConfig.FLAVOR = "full"` and uses the Kotlin module name `app_fullRelease`. |
| `classes6.dex` | Two Expo fetch method IDs use the `$expo_fullRelease` suffix. |

The audit resolved string and field references before comparing the code
sections. Across 28,035 classes in those three files, all 158,784 code
items matched after accounting for index and debug offset changes. All
30 calls to the renamed methods retained their owners and prototypes.
The generated flavor fields had no direct code references. The other
four DEX files matched byte for byte.

The decompressed `baseline.prof` files differed in exactly 12 bytes.
Each of the three changed CRC32 values matched the corresponding DEX
entry in its own APK. The class lists, hot methods, method flags and
`baseline.profm` metadata matched. No app or profile change was needed.
Use the same Gradle variant on both sides for a whole-APK reproducibility
test.

The local audit and its four negative controls are in
`.local/dec30/dex-profile-audit/`. With Android SDK Build Tools 35.0.0
on `PATH`, rerun them from the checkout root.

```sh
cd .local/dec30/dex-profile-audit
apks=../release-pair-b55c/apks
python3 audit.py "$apks/full-a.apk" "$apks/full-b.apk"
python3 test_audit.py "$apks/full-a.apk" "$apks/full-b.apk"
```

The saved results are `audit.json` and `tests.log`. The census log prefix
is `dex-profile-final-`.

### Byte comparison of two clean release APKs, 31 December

Two independent issues affected the plain `release` variant even after
the native paths were fixed.

- React Native recorded a network address from the build host in
  `react_native_dev_server_ip`. This was the only resource that changed
  between the earlier plain release and a clean rebuild. The
  [Expo plugin](../../travel-buddy-standalone/plugins/withAndroidNativePaths.js)
  now sets that resource to `localhost` for release builds.
- With that fix, two ordinary builds had identical ZIP contents and APK
  v2 signatures. Only block `0x504b4453` differed. It matched Gradle's
  `sdkDependencyData.pb` output. Android documents the
  [optional Play dependency report](https://developer.android.com/build/dependencies).
  For reproducibility checks, pass `-Prumazi.reproducibleApk=true`.
  The flag omits this report from APKs only. Ordinary builds and app
  bundles keep it.

At `c217141d0b`, two fresh Expo prebuilds produced the same test-signed
ARM64 QA app in separate directories. Both used Gradle 8.14.3, JDK 17,
NDK 27.1.12297006 and the same key. The Gradle homes started with only
downloaded dependencies. Each rebuilt the native code, JavaScript and
Android resources from scratch. Both used this command in the prepared
Android project.

```sh
gradle clean :app:assembleRelease -PreactNativeArchitectures=arm64-v8a \
  --rerun-tasks --offline -Prumazi.reproducibleApk=true --no-daemon \
  --max-workers=2 --no-parallel --no-build-cache --no-configuration-cache \
  --console=plain --stacktrace
```

Run A completed in 9m 04s and run B in 8m 55s. Both executed 1,542 of
1,576 actionable tasks. Gradle reported 34 up to date. Each APK passed
signature verification and 16 KiB alignment checks. The two signed
files matched byte for byte with `cmp`, including their signing blocks,
ZIP metadata, all 37 ARM64 libraries, seven DEX files, both profile files
and the Hermes bundle. Both were 108,986,680 bytes and had SHA-256
`7036bbef1ddc97ad26fc8b9a55f9d69cb3d89addbbaa9b9a0c85d702a81763fc`.
All 1,746 packaged entries also matched the ordinary-build controls.

Gradle reported dependency metadata enabled for ordinary APKs and for
bundles in both modes. Debug resource values matched with and without the
flag and retained Metro host discovery. All 14 standalone script tests
passed.

The artifacts are in `.local/dec30/release-same-variant/`. The final pair
is `apks/release-a.apk` and `apks/release-b.apk`. The reports are
`evidence/comparison.json`, `evidence/metadata-check.json` and
`control/evidence/metadata-delta.json`. The census log prefix is
`same-release-final-`.

### Galaxy A16 verification of the byte-identical pair, 31 December

The Galaxy A16 (SM-A166U, ARM64, API 37) cold-started a fresh install
of `release-a.apk` in 3,265 ms and a fresh install of `release-b.apk` in
2,951 ms. Both installed APKs matched the SHA-256 above. Each started
JavaScript and kept the same process alive for 30 seconds without a crash.

The separate upload and Maestro APKs from `.local/dec30/release-pair-b55c/apks/`
matched all 37 native libraries in both full apps. All six upload cases
passed against local Storage. Cancellation left no stored object. Storage
received another 3,973,120 bytes after Home and verified the complete
4 MiB object. Maestro 2.14.0 passed all 28 steps in 55.377 seconds. Removing
the last restaurant reset the saved filter to All, which stayed selected
when the map reopened.

Cleanup removed the test packages, drivers and port mappings and stopped
both local services. The two existing apps retained their APK checksums,
versions and installation timestamps. The device reports are in
`.local/dec30/release-same-variant/evidence/galaxy-20261231-2123/`.
The census log prefix is `same-release-galaxy-final-`.

### Upload and Maestro inside both installed releases, 31 December

The Galaxy A16 ran both suites on fresh installations of the signed
`release-a.apk` and `release-b.apk` above. The same Android instrumentation
runner checked the installed APK's SHA-256 before each suite and started
the normal app in `com.passporttravelbuddy.qual.pairb55c.full`. The tests
then imported the JavaScript modules from the running release. Both files
still matched byte for byte after testing.

| Full release | Upload cases | Bytes received after Home | Maestro steps | Flow time |
| --- | ---: | ---: | ---: | ---: |
| A | 6/6 | 3,973,120 | 28/28 | 53.831 s |
| B | 6/6 | 3,989,504 | 28/28 | 53.873 s |

The [upload cases](../../travel-buddy-standalone/modules/portava-background-upload/tests/device/DeviceHarness.tsx)
used the release's transport and native upload service. The test clients
trusted the local Storage certificate inside the instrumented process.
Both cancellations from JavaScript left no stored object. Both background
uploads delivered the complete 4 MiB file.

The runner fixes separated the test assertion and module checks, imported
the filesystem module directly and gave the synthetic Paris trip its own
navigation stack. The [Maestro flow](../../travel-buddy-standalone/e2e/maestro/saved_places_filter_reset.yaml)
kept each release process running at launch. All subsequent steps matched
the original flow. The release's saved-places screen persisted Restaurants
and reset to All after removal, including on reopening the map. This covers
local trip data and local Storage. Hosted sign-in and live trips were outside
the run.

Cleanup removed the temporary packages, drivers and port mappings.
The two existing apps retained their checksums, versions and installation
timestamps. The runner, per-release logs and report are in
`.local/dec30/release-same-variant/evidence/installed-20261231-2142/`.
The census log prefix is `installed-pair-galaxy-final-`.

### Normal app UI on both signed releases, 31 December

On the Galaxy A16, each fresh installation opened the regular sign-in
screen. A same-key Android test helper verified the installed APK hash
and configured the app's HTTP clients to trust the local test certificate.
It contained no JavaScript or screens. The Galaxy's trust settings stayed
unchanged. A local test API supplied disposable accounts and trip data.

Maestro completed **56 actions and assertions per APK**. It signed in,
declined notifications and location, and opened Paris Trip through Trips
and plans. Wishlist Map retained Restaurants on the second visit. After
removing the bistro, All was selected immediately and on the third visit.
The API returned only the park and museum on the last read.

From New trip, Maestro opened Add cover photo and Choose from Library.
The picker step matched all 48 visible tiles of the test image twice before
selecting it. After the upload, Maestro verified the Change and Remove
controls, removed the cover and checked that the picker control returned.
Neither run published a trip.

| Release | Sign-in through opening the picker | Cover checks | Upload response | Stored JPEG |
| --- | ---: | ---: | ---: | ---: |
| A | 198.275 s | 5.006 s | HTTP 201 | 16,478 bytes |
| B | 192.242 s | 5.527 s | HTTP 201 | 16,478 bytes |

Both [foreground uploads](../../travel-buddy-standalone/app/trip/new.tsx)
sent the same 20,048 bytes. The checkout's `storeVerifiedMediaUpload`
handler processed each JPEG. Both files read back from local Supabase
Storage matched by SHA-256 and retained all 64 tiles at 1,024 × 768.
The [transport switch](../../travel-buddy-standalone/src/services/media/uploadTransportFlag.ts)
was off in this earlier pair. The six programmatic
transport cases above are separate from this UI coverage.

The final runs used the corrected Expo client lookup, local account-status
response and first-run prompt handling. Cleanup removed the test album,
temporary packages and port mappings. Both pre-existing apps retained
their checksums, versions and installation timestamps. The flows, test
client, fixture API and results are in
`.local/dec30/release-same-variant/evidence/ui-20261231-2212/`.
The census log prefix is `normal-ui-pair-final-`.

### Background postcard uploads on both releases, 31 December

The [postcard transport](../../travel-buddy-standalone/src/services/media/uploadTransportFlag.ts)
had resumable transfers on at launch here; off since 1 January 2027. The foreground fallback remains
available on devices without the native service. Trip covers and message
attachments have their own transports.

Each ARM64 QA APK used its corresponding clean Gradle build above as the
native input. A control build of the old app reproduced the original Hermes
bytecode exactly. Two independent Expo and Hermes builds of `5185532c70`
produced the same new bytecode. After alignment and signing, A and B
matched byte for byte. Only `assets/index.android.bundle` changed among
1,746 entries. The other 1,745 entries include all 37 native libraries,
the DEX files and the baseline profile.

Both APKs have SHA-256
`1e94429feff301d7a58980a0a1438cfb497b6e625e096c8255c279d764ded2af`.

The Galaxy A16 ran the normal launcher activity and application bundle.
A same-key instrumentation helper checked the installed file and provided
test-only TLS trust for the local API, Expo FileSystem and native upload
clients. Device trust settings stayed unchanged. Maestro signed in, opened
Passport, chose the first-postcard action, opened Library and selected
Only me before posting. The Android picker step selected the synthetic
photo only after matching all 48 visible color tiles twice.

Both runs used real signed PUTs to local Supabase Storage and the checkout's
part listing, assembly and byte verification code. The account, slot,
publication and Passport responses came from the local fixture. The API
used the production 4 MiB part size. Android reported the upload service in
the foreground while the launcher was visible.

- **A** uploaded both parts. The server read 7,894,350 of 7,910,734 bytes
  after Home appeared. Assembly finished while the launcher was visible.
  The same app process completed publication on return.
- **B** stored the first 4,194,304 bytes before the QA process stopped
  during the second PUT. Remember me was off. Signing back into the same
  account in a fresh process resumed the existing job. The next session
  reported part 0 present and requested only the remaining 3,716,430 bytes.

Each local account received one private postcard. Maestro verified both in
Passport. Both stored images retained all 64 tiles and had SHA-256
`6e924e02cc1831a71f9437284454305aa5ab5be6d93169a7903160664abb91b3`.
These checks cover Android with a local backend. The iPhone run follows below.

The first B recovery attempt waited at Android's second notification
prompt until the signed URL expired. The fixture converted Storage's
HTTP 400 to HTTP 500. The proxy now preserves the Storage response, and
Maestro handles the second prompt. A fresh installation repeated the
interruption and recovery with no extra foreground transition. All seven
final Maestro flows passed, three on A and four on B.

Cleanup removed the test packages, generated photo, album, Maestro
drivers and port mappings. The two pre-existing apps retained their
versions, installation times and APK checksums.

Both TypeScript checks passed. The focused media runs passed 244 Node tests,
141 media component tests, 56 composer tests and 70 API transport tests.
The report and sanitized test inputs are in
`.local/dec30/background-releases-20261231/evidence/galaxy-2246/`.
The final census log prefix is `background-pair-final-`.

### iPhone background upload and recovery, 31 December

Both private postcards reached local Storage intact. The iPhone 13 Pro ran
Rumazi Test with the isolated checkout's normal Expo Router entry and Hermes
bundle from `d201f0c05e`. I used the test app's sign-in, Passport, postcard
composer, Library and **Only me** controls with two synthetic accounts.

**Draft restoration.** The first test exposed a stale absolute file URI. After
an in-place update, the generated JPEG remained in the account's Documents
folder but the composer could no longer open it. The fix resolves a generated
filename under the same account in the current iOS container and retains that
URI for publication. Both new tests failed before the fix. The updated build
restored the original draft without reselecting the image.

**Background transfer.** All three signed PUT requests started before Home.
The app recorded entry into the background at 04:50:40.389 UTC on 1 January.
Its half-second timer then paused for 33.518 seconds. Local Storage verified
the three parts during that gap, the last at 04:51:13.793. The same process
resumed at 04:51:13.908 and the server recorded publication at 04:51:14.172.
The app returned to the foreground at 04:51:42.902. This is evidence of
suspension from the app timer and storage receipts. The UI automation
reported Home later than the lifecycle event, so the transfer log's
`away` flag alone cannot establish timing for this run.

**Interrupted transfer.** On a fresh pick of the same generated grid, the
local proxy held back parts 1 and 2. Storage verified part 0 in the background.
I terminated only the verified test app process, then updated the app in
place with the same JavaScript and native code. After sign-in, the server
reported 4,194,304 bytes received. The app automatically sent parts 1 and 2
(4,194,304 and 8,517 bytes). It reused the original slot. Each account had
one publication, one private postcard in Passport and an empty draft folder.
Both 8,397,125-byte JPEGs matched all 64 samples and shared SHA-256
`a055c39ea3133b0932364ea4c0fcad7cec0fd1c1c440296df6420c66f70e8d00`.

**Scope.** The signed QA builds reused local iOS build objects. The installed
Expo file system, picker and image manipulator sources matched the checkout.
The temporary native code verified the local USB server certificate and
recorded lifecycle events without requesting background time. A local HTTPS
fixture handled synthetic sign-in and postcard state. It used local Supabase
Storage and the API's part listing, assembly and verification code. Hosted
services, the large video and locked-screen cases, Low Power Mode variants
and the full OS matrix remain unverified. Process termination used Xcode.
An app-switcher force-quit has different iOS restart behavior.

**Cleanup and checks.** Photos confirmed removal of the generated grid.
The test app was updated in place with the fixed bundle and the temporary
native instrumentation removed. It opened to sign-in. Its local test endpoint
was then shut down. The regular app's version, build and installation path
were unchanged. The focused runs passed 131 service tests, 64 component tests
and both TypeScript checks. The sanitized records and `verify.py` are in
`.local/dec30/ios-background-20261231/evidence/`. The census log prefix is
`ios-background-final-`.

### Large iPhone videos, 1 January

On the iPhone 13 Pro, Rumazi Test used the normal sign-in, Passport, Library
and **Only me** controls. The build used the isolated checkout at `2be22fd46b`
and the local HTTPS and Storage setup described above. Each pick was a silent,
generated 1280 × 720 H.264 chart. The picker exported a different file for
upload, so the size that matters for the device matrix is the exported size.

| Duration | Source bytes | Exported bytes | Confirmed parts | Result |
| --- | ---: | ---: | ---: | --- |
| 42 s | 73,766,922 | 55,092,949 | 14 | Recovered from expired signed URLs |
| 54 s | 94,782,287 | 70,780,375 | 17 | Completed in one session with Low Power Mode off |

The first run held each batch long enough for eight signed links to expire.
Storage returned HTTP 400. The app opened a fresh session and retained six
confirmed parts (25,165,824 bytes). It resent only the eight missing parts.
The second run applied the delay once across all batches. In each case the
API transport assembled and verified the parts. Reading the stored object
back produced the same SHA-256 as the assembled bytes. A container probe
confirmed the duration and dimensions. Storage also returned the poster
after a separate write. Passport showed one private publication per account.

The remote lock gesture opened Siri setup. Both runs above used unlocked
screens. The subsequent checks below used the same app bundle with a
[foreground test helper](ios-uploads/README.md) linked only into Rumazi Test.

The focused checks passed 131 service tests, 64 component tests, 67 API
video tests and both TypeScript checks. The API tests used loopback networking.
The local evidence and verifier are in
`.local/dec30/ios-video-20270101/evidence/`.

### Locked screen and Low Power Mode, 1 January

The iPhone 13 Pro on iOS 27.2.1 finished a 54-second video upload while locked
with Low Power Mode on. Storage accepted all 17 parts and the server recorded
one new private publication. The client did not need a foreground transition.

| Test | Low Power Mode | Lock evidence | Result |
| --- | --- | --- | --- |
| Build 21 | On | Unlocked throughout | 17 parts, one publication and a poster |
| Build 22 | On | Locked through all 17 receipts and publication | 17 parts, one publication and a poster |

Build 21 restored the draft after an in-place update. The USB sleep request
returned successfully but the lock readings remained zero. Build 22 kept the
screen awake during setup, then restored the normal idle timer for the upload.
The test operator selected the generated clip in Library and verified **Only me**
before publication. The test proxy delayed the first batch to allow time for
Auto-Lock. The initial lock probe was unavailable, so the host sent the
[one-shot signal](ios-uploads/README.md#run-a-locked-transfer) directly to
the test container and sampled Xcode's passcode-required flag.

On 1 January UTC, iOS signaled loss of protected data access at 06:02:35.807
and background entry at 06:02:35.913. The lock samples stayed positive from
06:02:36.032 through 06:02:58.580. The first and last storage receipts were at
06:02:36.696 and 06:02:47.676. Six PUTs had started before lock. Eleven more
began while locked, and the proxy read 47,678,935 of 70,780,375 bytes after
lock confirmation. The app timer paused for 10.834 seconds. Low Power Mode
remained on. The server verified the poster and recorded publication at
06:02:49.886. After the owner unlocked the phone, Passport showed three
private posts, up from two.

The test app confirmed that Low Power Mode was back **off**. The cleanup
helper verified removal of the generated 54-second clip from Photos using
its recorded asset ID. Rumazi Test build 24 opened at sign-in with the same
JavaScript bundle and the foreground keep-awake helper. This build omits the
temporary USB certificate handler and lifecycle logger. The local services
were stopped, so the test sign-in endpoint is offline. The regular Rumazi
app retained its original version, build number and installation path.

The three 54-second exports had different MP4 hashes. Each stored object
matched the bytes assembled for its own run. Decoding all 1,620 frames of
each file produced the same SHA-256 over the visible luma and chroma planes,
`0bd39051ab0b4acc94d09ba5018a25be28353ba037f0a7bcecdceb8a5d608da6`.

These runs use local services. The later tests below cover the app switcher
and the locked screen with Low Power Mode off. The original lock samples,
app events and verification report are in
`.local/dec30/ios-video-20270101/evidence/`. The census log prefix
is `ios-video-locked-`.

### App-switcher recovery and lock with Low Power Mode off, 1 January

Rumazi Test build 26 ran the isolated checkout at `07e625eefe` on the same
iPhone 13 Pro. The normal Passport composer picked a generated 54-second
video and used **Only me**. The local USB fixture and Storage setup matched
the earlier tests. The temporary Photos helper initially exited at launch.
Adding a scene delegate and scene configuration fixed the helper for iOS
27.2.1. The full app already used scenes.

**App-switcher force-quit.** Storage confirmed part 0 at 06:33:55.476 UTC.
The proxy held six other requests open. Swiping the Rumazi Test card out
of the app switcher produced a termination event at 06:34:35.361. Xcode
confirmed the process was gone. The proxy closed the held requests after
that confirmation. No further parts arrived and no publication occurred
while the app was stopped.

A new process launched 24.643 seconds after termination on the same
installation. With Remember me off, the tester signed back in to the same
synthetic account. The app requested a session for the original slot.
Storage reported 4,194,304 bytes present. The app automatically uploaded
parts 1 through 16, assembled the 70,780,375-byte video and published once
at 06:36:54.702. Passport showed one private postcard. The tester did not
reselect the video or resubmit the post.

Two further attempts completed with the screen unlocked. The remote sleep
gesture opened Siri setup and the system Auto-Lock interval was **Never**.
Both attempts recovered when their signed URLs expired. Neither counts
as a locked transfer.

**Low Power Mode off.** With the owner's approval, the test used a
30-second Auto-Lock interval. The proxy delayed the first batch of PUTs
until the phone UI service reported a locked device. The first of 11
`DEVICE_LOCKED` responses arrived at 06:54:32.801 UTC and the last at
06:54:46.151. The maximum gap was under three seconds. All 17 Storage
receipts fell between 06:54:34.937 and 06:54:39.277. Eleven PUTs began
after lock confirmation. The proxy read 70,682,071 of 70,780,375 bytes
after that confirmation. The server verified the poster, published at
06:54:40.541 and returned four private postcards, up from three.

The app entered the background at 06:54:12.781, about 28 seconds after
the upload session opened. Its timer paused for 25.898 seconds. There was
no foreground transition before publication and Low Power Mode remained
off. Xcode reported `passcodeRequired=false` throughout, and protected
data remained available. The phone UI service provided the screen lock
evidence. This test does not establish behavior when protected data is
unavailable with Low Power Mode off, or the two-second background timing
in §37.3. The other OS versions remain open.

**Integrity.** Both target uploads matched the SHA-256 of their respective
assembled bytes on readback. Decoding each produced the same 1,620 frames
as the reference clip. All 131 service, 64 component and 67 API tests passed.
No production changes were required. The local evidence directory is
`.local/dec30/ios-quit-20270101/evidence/`. Run `python3 check-report.py`
in the extracted evidence archive to verify the results offline.

**After unlock.** Passport showed all four private entries. Settings
confirmed Auto-Lock was back to **Never**. The fixture helper confirmed
Low Power Mode was off and verified removal of the generated clip by
its recorded Photos identifier. Rumazi Test build 28 opened to sign-in
with the foreground keep-awake helper and the same JavaScript bundle.
The temporary USB certificate handler and logger were removed. The local
services were stopped. The regular app retained its version, build number
and installation path. The census log prefix is `ios-quit-checked-`.

### Two-second backgrounding and passcode requirement, 1 January

**Background entry took 1.462 seconds.** Rumazi Test build 30 used the
isolated checkout at `f01a6fbb2a`, the same iPhone 13 Pro and the private
USB fixture. The tester picked the generated 54-second video in Library
and selected **Only me**. Low Power Mode was off. A one-shot observer
in the test app timestamped touch-down on Publish, then declined the
gesture so the normal composer handled it.

| Event | Time on 1 January, UTC | Source |
| --- | --- | --- |
| Publish touch-down | 07:36:27.719 | Test app |
| Entered background | 07:36:29.181 | Test app |
| First locked screen observation | 07:37:07.682 | iPhone UI service |
| First and last of 17 verified parts | 07:37:18.574 to 07:37:23.249 | Storage proxy |
| Private publication | 07:37:27.363 | Local server |
| Last locked screen observation | 07:37:32.082 | iPhone UI service |

The host opened Settings when the server created the private post.
Both timing endpoints use the device clock. The proxy delayed the first
batch for up to 47.7 seconds. Rumazi Test's half-second timer paused for
54.237 seconds. All 17 parts, the poster and publication completed before
the app returned to the foreground. The UI service reported 15 locked
observations. Xcode's passcode-required flag stayed false, so this run
establishes timing and screen lock only.

The first attempt was excluded from the timing result. The launch command
put the device argument after the bundle identifier and exited with code 64.
The fallback switch took 22 seconds from touch-down. The corrected command
puts all options before the bundle identifier.

**Passcode-required lock.** The owner confirmed the timed run required
a passcode to unlock. Xcode had returned false during that transfer.
A separate upload therefore tested the requirement directly. The test
released the foreground idle timer after the first signed PUT. iOS
locked from Rumazi Test with Auto-Lock set to 30 seconds. The app entered
the background 27.852 seconds after the tap. Low Power Mode stayed off.

| Event | Time on 1 January, UTC |
| --- | --- |
| Protected data will become unavailable | 07:48:49.872 |
| First confirmed passcode requirement | 07:48:49.964 |
| First and last of 17 verified parts | 07:48:52.302 to 07:48:56.664 |
| Private publication | 07:48:59.030 |
| First sample with protected data unavailable | 07:49:00.321 |
| Final passcode-required sample started | 07:49:03.776 |

All 17 consecutive Xcode samples in that interval reported
`passcodeRequired=true`. Eleven PUTs began after lock confirmation. The
proxy read 70,682,071 of 70,780,375 bytes after that point. The app
remained in the background. The sampled loss of protected data access
came after publication, so this run does not establish whether assembly
would finish with that data already unavailable.

**Verification.** Each of the two target runs used one upload session.
Storage readback matched the assembled bytes. Both exports matched the
reference across all 1,620 decoded frames. Each produced one poster and
one new private postcard. The offline checks rejected copies with a late
background transition, no passcode requirement or a missing part. The
focused checks passed 131 service, 64 component and 67 API tests, plus
both TypeScript checks. No production upload changes were required.

The local evidence archive is
`.local/dec30/ios-timing-20270101/upload-checks.zip`. After extracting
it, run `python3 check-report.py` for the measured results and
`python3 test-verifier.py` for the negative tests. The census log prefix
is `ios-timing-checked-`.

**Cleanup.** After unlock, Passport showed three private entries including
the control. Settings confirmed Auto-Lock was back to **Never**. Low Power
Mode remained off. The helper verified removal of the generated clip by
Photos identifier. Rumazi Test build 32 opened at sign-in with the same
JavaScript bundle and the foreground keep-awake helper. The temporary
timing observer, USB certificate handler and logger were removed. The
local services were stopped. The regular app retained its original
version, build number and installation path.

### Combined iPhone upload, 1 January

**One upload passed both checks.** Rumazi Test build 34 from
`ccc50d5178` ran on the iPhone 13 Pro with Low Power Mode off. The
tester selected a generated 54-second video in Library, chose **Only me**
and tapped **Publish postcard** once. The app entered the background
**1.398 seconds** after touch-down. Xcode then reported
`passcodeRequired=true` in 23 consecutive samples spanning all 17 part
receipts, assembly, poster storage and the single private publication.

| Event | Time on 1 January, UTC |
| --- | --- |
| Publish touch-down | 09:13:59.743 |
| Background entry in the same app process | 09:14:01.141 |
| First passcode-required sample returned | 09:14:27.544 |
| First and last verified part receipts | 09:14:29.785 to 09:14:34.259 |
| Assembled video read back | 09:14:36.537 |
| Poster read back | 09:14:36.858 |
| Private post published | 09:14:36.923 |
| First sample with protected data unavailable | 09:14:37.468 |
| Last passcode-required sample started | 09:14:42.145 |

The host switched to Settings as soon as the local API created the post.
Both timing endpoints came from the test app's clock. Auto-Lock was set
to 30 seconds. The USB proxy paused the first six PUTs after their first
chunks until Xcode confirmed the passcode requirement. Eleven PUTs began
after confirmation. The proxy read 70,682,071 of 70,780,375 bytes after
that point. The UI service also reported the screen locked. Rumazi Test
stayed in the background through publication.

The first observation of protected data being unavailable came 0.545
seconds after publication. The
[follow-up run](#iphone-assembly-with-protected-data-unavailable-1-january)
checked the state before assembly began.

**Integrity.** One post ID and one media ID linked the 17 receipts to a
single upload session. Storage readback matched the assembled video and
poster. The [picker settings](../../travel-buddy-standalone/src/lib/media/normalizeUpload.ts)
request a compatible H.264 export. All 1,620 decoded frames matched the
earlier iPhone export. Compared directly with the generated source,
the export preserved every presentation timestamp and the 1280 × 720
dimensions. Re-encoding changed pixel values, with an aggregate YUV
peak signal-to-noise ratio of 36.388 dB. The server returned one new
private postcard. No upload code changes were needed.

The archive at `.local/dec30/ios-combined-20270101/upload-checks.zip`
contains the measurements and offline checks. After extraction,
`python3 check-report.py` reproduces the results. `python3 test-verifier.py`
rejects a late background transition, a missing passcode requirement,
a missing receipt and receipts from another post or media slot. The
131 service, 64 component and 67 API tests passed, along with both
TypeScript checks. The census log prefix is `ios-combined-checked-`.

**Cleanup.** After unlock, Passport showed one private video. Settings
confirmed Auto-Lock was back to **Never**. Low Power Mode remained off.
The helper verified removal of the generated clip by its Photos ID.
Rumazi Test build 36 opened at sign-in with the same JavaScript bundle
and the foreground keep-awake helper. The timing observer and local
certificate handler were removed. The regular app retained its version,
build number and installation path. The local services were stopped.

### iPhone assembly with protected data unavailable, 1 January

**Passed in one upload.** Rumazi Test build 38 from `b2a9921cef` entered
the background **1.337 seconds** after the Publish tap. The iPhone 13 Pro
reported protected data unavailable **0.509 seconds before assembly**
and **8.216 seconds before publication**. All 19 readings from the first
unavailable sample through the first sample after publication reported
`UIApplication.protectedDataAvailable == false`.

The test used the normal Passport composer, a generated 54-second video
from Library and **Only me**. Low Power Mode was off. The host switched
to Settings when the private API created the post. Auto-Lock was set to
30 seconds. The USB proxy paused the initial six PUTs until 10.942
seconds after Xcode first confirmed the passcode requirement. Eleven more
PUTs started after lock confirmation.

| Event | Time on 1 January, UTC |
| --- | --- |
| Publish touch-down | 09:43:33.035 |
| Same process entered the background | 09:43:34.372 |
| First passcode-required sample returned | 09:44:00.800 |
| First and last of 17 verified receipts | 09:44:14.597 to 09:44:19.877 |
| Server received the assembly request | 09:44:20.042 |
| First two readings with protected data unavailable | 09:44:20.057 and 09:44:20.131 |
| Host received the app log containing both readings | 09:44:20.514 |
| Server began assembling the parts | 09:44:20.566 |
| Assembled video read back | 09:44:27.936 |
| Poster read back | 09:44:28.209 |
| Private post published | 09:44:28.273 |
| First reading after publication, still unavailable | 09:44:28.695 |
| Final passcode-required sample started | 09:44:39.823 |

The local server received the assembly request 15 ms before the first
unavailable reading. It held that request for 524 ms. The host copied the
app log over USB, checked both readings and a fresh positive passcode
sample, then released the server to call `assembleParts`. The saved log
from before assembly matches the start of the full lifecycle trace.
This establishes the order independently of clock synchronization.
This run covered assembly and publication. The
[next run](#iphone-protected-data-before-the-assembly-request-1-january)
measured the state before the app sent the request.

**Verification.** Xcode returned 52 consecutive positive passcode samples.
One post ID, media ID and upload session covered all 70,780,375 bytes.
Storage readback matched the assembled video and poster. All 1,620
decoded frames matched the prior iPhone export. The source and export
also matched in frame timing and resolution. The app stayed in the
background through the single private publication.

The 131 service tests, 64 component tests and both TypeScript checks
passed. The sandbox blocked the API suites' local listeners. All 67 API tests
passed on rerun with loopback access. No production changes were needed.

The archive at `.local/dec30/ios-protected-20270101/upload-checks.zip`
includes the log captured before assembly, the full trace and the server
events. After extraction, run `python3 check-report.py` to verify the
measurements and `python3 test-verifier.py` to check ten altered copies.
The census log prefix is `ios-protected-checked-`.

**Cleanup.** After unlock, Passport showed exactly one private video.
Settings confirmed Auto-Lock was back to **Never**. Low Power Mode
remained off. The helper verified removal of the generated video by its
Photos ID. Rumazi Test build 40 opened at sign-in with the foreground
keep-awake helper and the same JavaScript bundle. The timing observer
and USB certificate handler were removed. The regular app retained its
version, build number and installation path. The local services stopped.

### iPhone protected data before the assembly request, 1 January

**Passed in one upload.** The iPhone 13 Pro first reported protected data
unavailable **65.429 ms before** the app handed the assembly request to
its HTTP handler. All 17 part callbacks reported the same state. The last
callback preceded the handoff by **19.379 ms**. The app recorded 27
consecutive unavailable readings through the first timer sample after
publication.

Rumazi Test build 42 used `a38bc622b6` and the normal Passport composer.
The tester chose a generated 54-second video in Library, set **Only me**
and tapped Publish once. The host switched to Settings, and the app
entered the background in **1.211 seconds**. Low Power Mode was off.
Auto-Lock was set to 30 seconds. The USB proxy held the initial PUTs
until 13.010 seconds after Xcode confirmed a passcode requirement. The
server began assembly immediately on receiving the request.

| iPhone event | Device clock on 1 January, UTC | Protected data available |
| --- | --- | --- |
| Publish touch-down | 09:59:21.796779 | Yes |
| App entered the background | 09:59:23.008203 | Yes |
| First unavailable timer reading | 10:00:09.509815 | No |
| First part callback | 10:00:09.545550 | No |
| Final part callback | 10:00:09.555865 | No |
| Immediately before the assembly HTTP handler | 10:00:09.575244 | No |
| Handler returned with the assembly task resumed | 10:00:09.575515 | No |
| Immediately before the publication HTTP handler | 10:00:11.313962 | No |
| Handler returned with the publication task resumed | 10:00:11.315266 | No |
| Next timer reading | 10:00:11.597029 | No |

**How the order was verified.** A test-only observer sampled
`UIApplication.protectedDataAvailable` on the main thread before Expo
delivered each part completion and on either side of the React Native
HTTP handler. The handler creates and resumes the URL session task.
The observer forwarded each call once regardless of the reading. All
intervals above use one process and one device clock. The server clock
had an offset, so request order comes from the phone trace. Digests of
the post and media IDs link the native calls to one upload session.

**Checks.** All 17 receipts, assembly, poster storage and one private
publication fell within 47 consecutive positive Xcode passcode samples.
The app remained in the background. Storage readback verified 70,780,375
bytes and the poster. All 1,620 decoded frames matched the earlier iPhone
export. The generated source and export had the same dimensions and
presentation timestamps. All 131 service, 64 component and 67 API tests
and both TypeScript checks passed. No production code changes were needed.

The archive at `.local/dec30/ios-presend-20270101/upload-checks.zip`
contains the observer excerpt, lifecycle trace and receipts. After
extraction, run `python3 check-report.py` and `python3 test-verifier.py`.
The negative tests use the phone's own timestamps to change its event
sequence. All 16 altered cases were rejected. The census log prefix is
`ios-presend-checked-`.

**Cleanup.** After unlock, Passport showed one private video. Settings
confirmed Auto-Lock was back to **Never**. Low Power Mode remained off.
The helper verified removal of the generated clip by its Photos ID.
Rumazi Test build 44 opened at sign-in with the same JavaScript bundle
and the foreground keep-awake helper. The temporary observer and USB
certificate handler were removed. The regular app retained its version,
build number and installation path. The local services were stopped.

### iPhone assembly request in Low Power Mode, 1 January

**One upload passed all three checks.** Rumazi Test build 46 from
`b26080b0f1` entered the background **1.240 seconds** after touch-down.
Low Power Mode was on at all 34 observations from the tap through the
first sample after publication. The first observation of protected data
being unavailable came **81.894 ms before** the app handed the assembly
request to its HTTP handler. All 17 part callbacks reported unavailable,
including the final callback **14.345 ms before** that handoff.

The tester chose the generated 54-second video through Passport and
Library on the iPhone 13 Pro. The composer showed **Only me** before
and after turning on Low Power Mode in Settings. The app confirmed
Low Power Mode before the single Publish tap. The host switched to
Settings when the local API created the private post. The USB proxy
held the first PUTs until 13.447 seconds after Xcode confirmed the
passcode requirement. Assembly began as soon as the request arrived.

| Event | iPhone clock on 1 January, UTC | Protected data available |
| --- | --- | --- |
| Publish touch-down | 10:16:02.273734 | Yes |
| App entered the background | 10:16:03.513471 | Yes |
| First unavailable timer reading | 10:16:49.826402 | No |
| First part callback | 10:16:49.882831 | No |
| Final part callback | 10:16:49.893951 | No |
| Immediately before the assembly HTTP handler | 10:16:49.908296 | No |
| Handler returned with the assembly task resumed | 10:16:49.908603 | No |
| Immediately before the publication HTTP handler | 10:16:51.292028 | No |
| Handler returned with the publication task resumed | 10:16:51.293298 | No |
| First timer sample after publication | 10:16:51.420762 | No |

The [native observer](ios-uploads/README.md#check-protected-data-before-the-app-sends-an-assembly-request)
recorded 26 consecutive unavailable readings. The timing comparison uses
one process and one iPhone clock. The server clock had a separate offset.
Digests of the post and media IDs matched the native requests to the
server receipts. The app stayed in the background through publication.

**Checks.** Xcode reported 48 consecutive positive passcode samples
spanning the 17 verified parts, assembly, poster and single private
publication. Storage verified all 70,780,375 bytes and the poster. All
1,620 decoded frames matched the earlier iPhone export. Resolution and
frame timestamps matched the generated source. The 131 service tests,
64 component tests, 67 API tests and both TypeScript checks passed.
No production changes were needed.

The archive at `.local/dec30/ios-lowpower-presend-20270101/upload-checks.zip`
contains the observer excerpt, traces, verification scripts and census
logs. After extraction, run `python3 check-report.py` to reproduce the
measurements and `python3 test-verifier.py` to check 25 altered cases.
The verifier also rejected the previous run with Low Power Mode off.
The census log prefix is `ios-lowpower-presend-checked-`.

**Cleanup.** Passport showed one private video after unlock. Settings
and the app confirmed Low Power Mode was off again. Auto-Lock returned
to **Never**. The helper verified removal of the generated clip by
its Photos ID. Rumazi Test build 48 opened at sign-in with the same
JavaScript bundle and the foreground keep-awake helper. The temporary
observers and USB certificate handler were removed. The regular app
retained its version, build number and installation path. The private
services were stopped.

### iPhone protected data before the first video part, 1 January

**Passed on the iPhone 13 Pro.** Rumazi Test build 50 from `b29bc3cd2d`
entered the background **1.165 seconds** after the Publish tap. Protected
data was unavailable **1.009 seconds before** the app registered its first
video upload task. All 17 tasks were still suspended with zero bytes sent
and received at their individual checks. Each first progress callback and
each completion also reported unavailable. Low Power Mode was on at all
254 device observations from touch-down through the first sample after
publication.

**Test setup.** The tester chose the generated 54-second video in Library
from Passport and selected **Only me**. The host switched to Settings when
the private API created the post. A temporary copy of the Metro bundle
requested a one-byte background download after the session opened and
before staging any part. The host released that byte 13 seconds after
Xcode first confirmed that a passcode was required. This controlled the
timing of the test. The shipping app does not wait for a lock. The
control carried no video. The server accepted signed PUTs and assembly
without waiting for any further lock signal.

| Event | iPhone clock, UTC | Protected data available |
| --- | --- | --- |
| Publish touch-down | 11:12:13.601388 | Yes |
| Background entry | 11:12:14.766494 | Yes |
| First unavailable reading | 11:12:54.423025 | No |
| Control download completed | 11:12:54.443261 | No |
| First upload delegate registered before resume | 11:12:55.432162 | No |
| Last upload delegate registered before resume | 11:12:55.676012 | No |
| Last part callback | 11:15:41.370882 | No |
| Before assembly handoff | 11:15:41.431585 | No |
| Before publication handoff | 11:15:42.912529 | No |

Xcode recorded 346 positive passcode samples from 11:12:41.263 through
11:15:53.937 UTC. The app timer paused for 51.722 and 24.816 seconds
between transfers. There were no app readings inside those gaps. Xcode
continued sampling the lock, and the same process reported unavailable
on both sides. The phone UI reported a locked screen before the first
transfer and after publication. No foreground return occurred.

On the server clock, the earliest PUT began at 11:14:22.219 UTC and
the first body bytes arrived at 11:14:22.221. The verifier matched each
native path digest to its request, first body read and Storage receipt.
One session delivered all **70,780,375 bytes**. Assembly began at
11:15:41.397 and the private post published once at 11:15:42.853 with
its poster. Event order on the phone uses its own clock. The stored
object matched the assembly digest. All 1,620 decoded frames matched the
earlier iPhone picker export. The picker recompressed the source, retaining
1280 × 720 and every presentation timestamp at 30 fps.

**Expired links.** On the first attempt, the local Storage default was
60 seconds. The first PUT arrived 161.140 seconds after the session
opened. Storage rejected all 17 expired links. The app refreshed the
session and recovered after unlock. That separate post is excluded from
the locked result. The rerun used a verified 7,200-second lifetime on the
local Storage process and fresh post and media IDs.

The [procedure](ios-uploads/README.md#require-protected-data-to-be-unavailable-before-the-first-video-part)
covers setup and verification. The offline verifier rejected 39 altered
copies of the evidence. The focused checks passed 131 service tests, 64
component tests, 67 API tests and both TypeScript checks.

### iPhone expired upload link recovery, 1 January

**URL renewal passed while locked on all three attempts. These runs
did not verify delivery under continuous lock.** On the iPhone 13 Pro, Rumazi Test
build 54 requested fresh URLs for the original post and media slot and
queued all 20 replacements without another Publish tap. Xcode stopped
reporting a passcode requirement before the first successful receipt
on each attempt. The app returned to the foreground before the replacement
uploads completed. Each post published once in the private local account.

| Attempt | Tap to background | Last HTTP 400 to fresh session | Passcode still required after refresh | Verified parts before lock ended |
| --- | ---: | ---: | ---: | ---: |
| First | 1.199 s | 162 ms | 115.8 s | 0/20 |
| Second | 1.190 s | 170 ms | 661.0 s | 0/20 |
| Third | 1.205 s | 162 ms | 31.4 s | 0/20 |

The passcode interval runs from the refresh to the first check that
reported no passcode requirement. The app timer can pause while iOS
suspends it. Xcode sampled the lock independently. The phone reported
Low Power Mode on and protected data unavailable before the first video
task, at each initial rejection, on both sides of the refresh request
and when it registered every replacement task. All 60 expired links
produced real HTTP 400 responses from local Storage. The fresh sessions each reported
zero bytes stored and supplied 20 new URLs for the same paths.

On the third attempt, Storage rejected the last expired part at
12:29:18.928 UTC. The server returned the second session at 12:29:19.090.
The first negative passcode sample began at 12:29:50.509. The phone
reported foreground entry at 12:32:10.904 and protected data available
at all 20 successful callbacks, assembly and publication. Low Power Mode
remained on during that attempt. On the first two attempts the phone
reported it off when the app returned to the foreground.

The tester chose the generated 54-second clip through Passport and
Library and selected **Only me**. The
[recovery procedure](ios-uploads/README.md#recover-expired-upload-links-without-unlocking)
uses a 15-second signer for the first session and a 7,200-second signer
for replacements. An earlier test helper also tried the one-byte
download on a refreshed session. This run limited that delay to the
first batch per slot in the temporary export. Production upload code
and server settings were unchanged.

All 80,897,560 bytes matched across the two rounds on each attempt.
The final stored MP4 differed from the generated source in 12 bytes
inside the movie metadata box. The media payload, all 1,620 decoded
frames and their timestamps matched. The verifier rejected 31 altered
copies of the refresh evidence. All three runs failed the continuous
lock check.

The new [batch regression test](../../travel-buddy-standalone/src/services/media/__tests__/mediaVendorDevice.test.ts)
checks replacement URLs, staged bytes, one assembly and cleanup after
a full batch of HTTP 400 responses. The focused checks passed 132
service tests, 64 component tests, 67 API tests and both TypeScript checks.

The tester verified three private entries in Passport, restored Low
Power Mode to off and Auto-Lock to Never, and removed the generated
clip. Rumazi Test build 56 restored the original app bundle and
foreground keep-awake helper. The regular app retained its version,
build and installation path. The private services were stopped.

### iPhone expired link retry, 2 January

**Renewal passed. This run stopped before delivery.** On
the iPhone 13 Pro, the tester tapped Publish once with **Only me**
selected. Rumazi Test entered the background in 1.387 seconds. All
retries used the same private post and media slot. No attempt accepted
any video bytes into Storage or published the post.

The first two intervals had a locked display without a passcode
requirement. On the first timeout the test helper allowed one fallback
PUT, which Storage rejected. The [corrected helper](ios-uploads/prepare-control.py)
guards both batch and single-part staging. A second timeout started zero
video tasks. The third interval lost its passcode requirement before
Storage received the first PUT. These intervals do not qualify.

After sign-in, build 59 resumed the pending job and went into the
background in 1.512 seconds. The device first reported protected data
unavailable 5.890 seconds before the first video task. Low Power Mode
was on and protected data was unavailable at all 20 registrations,
progress callbacks and rejections, on both sides of the refresh and
at all 20 replacement registrations.

| Event on 2 January | UTC | Observation |
| --- | --- | --- |
| First positive passcode check | 02:14:01.001 | No interruption in 5,090 readings |
| Last Storage rejection | 02:31:34.521 | All 20 expired URLs returned HTTP 400 |
| Refreshed session | 02:31:34.618 | Zero bytes stored, 20 new links for the same paths |
| Last replacement registration | 02:31:35.460 | All 20 registered with zero bytes sent |
| Last in-app reading | 02:32:45.050 | Low Power Mode on, protected data unavailable |
| End of lock monitoring | 02:58:34.102 | No replacement PUT, assembly or publication |

The app stopped recording timer samples. Independent lock checks
continued, but cannot establish the power or protected-data state after
the last in-app reading. In the 1,619.5 seconds after renewal, the
USB server received no replacement request. The refreshed links had
two-hour lifetimes. The trace contains no replacement callback or error
that explains the delay. The server paused with the original post pending.

A separate integration run used the same local Storage signers and the
app's transport with a Node filesystem adapter. It verified 20 HTTP 400
responses, 20 successful replacements and one assembly. All 80,897,560
bytes matched the generated video. This check does not exercise iOS
scheduling. The [test procedure](ios-uploads/README.md#recover-expired-upload-links-without-unlocking)
still requires delivery and publication while locked. Production upload
code and server settings were unchanged.

After unlock, Rumazi Test confirmed removal of the generated video.
Settings showed Low Power Mode off and Auto-Lock set to Never. The
clean test build 60 opened at Sign In. Regular Rumazi retained its
version, build and installation path. The private services stopped
without publishing the post.

### Locked iPhone retry through publication, 2 January

**The resumed upload published once while locked.** Rumazi Test build
61 on the iPhone 13 Pro used the private USB server and local Supabase
Storage. It resumed the original **Only me** post and video slot after
sign-in. The first timing check had ended with a locked display and
protected data still available. It issued no video requests. The
qualifying interval starts with the resumed session. There was one
Publish tap across both intervals.

The [iOS retry change](../../travel-buddy-standalone/src/services/media/iosUploadTask.ts)
at `fd579b0415` gives renewed links a chance to transfer immediately
during a background callback. The initial 20 PUTs used the OS background
session. The 20 replacements used the default URL session while the app
remained in the background. A ten-second timer can cancel a slow
replacement. A fallback waits for that task to settle. This run needed
no fallback. A separate test covers the cancellation race.

| Event on 2 January | UTC | Evidence |
| --- | --- | --- |
| Resumed session | 06:48:59.337 | Same slot, zero stored bytes, 20 links with a 15-second lifetime |
| Passcode required | 06:49:27.184 | Independent checks continued through 06:55:33.709 |
| First protected-data-unavailable reading | 06:49:41.373 | 1.273 seconds before the first video task |
| Last expired PUT rejected | 06:55:16.701 | 20 HTTP 400 responses and 20 Storage expiry errors |
| Links renewed | 06:55:16.813 | Same 20 paths, zero stored bytes, two-hour lifetimes |
| First replacement PUT | 06:55:18.539 | 1.726 seconds after renewal |
| Last successful readback | 06:55:20.995 | 20 HTTP 200 responses, 80,897,560 bytes |
| Assembly requested | 06:55:21.054 | One assembly, followed by poster and metadata |
| Private publication | 06:55:23.350 | 6.537 seconds after renewal |

The resumed session entered the background in 1.423 seconds. Xcode
recorded 661 consecutive passcode-required readings. The app timer
paused four times between transfers, for up to 75.44 seconds. Independent
lock checks covered those pauses. Low Power Mode was on and protected
data was unavailable at registration, first progress and completion of
all 40 tasks, on both sides of renewal, assembly and publication, and
at the first timer sample after publication. The app did not return to
the foreground during this interval.

Every replacement matched the rejected part's path, size and SHA-256.
The stored MP4 differed from the generated source in 12 bytes of movie
metadata. All media bytes, 1,620 decoded frames and presentation
timestamps matched. This result covers the tested iPhone and local
server. Other devices and OS versions remain open under MD284.

The saved session contained one completed, published post with the
original post and media identifiers. The evidence verifier rejected
54 altered traces, including a lost passcode requirement at publication,
a missing transfer callback and an incomplete saved post.

After unlock, Passport showed a single card marked **Private**. Both
reads at 07:10:03 UTC returned the original post and media slot. The
local Passport fixture uses a placeholder thumbnail. The video checks
above used the assembled file. Four additional checks rejected a missing
Passport response, a duplicate post, a different post and a different
media identifier.

Rumazi Test confirmed removal of the generated 54-second clip. The
private services stopped. Xcode installed clean test build 62 in place.
Regular Rumazi retained its version, build and installation path.

All eight census and citation checks and 103 guard tests passed. All
13 census documents were fresh. The integrity check read 3,518 verdicts.

### Supplemental database tests

The separate [kernel database job](../../artifacts/api-server/scripts/local-db/run-tests.sh)
ran serially on a private PostgreSQL 16.15 cluster with PostGIS 3.7.0 and PostgREST 16.6.
It replayed 948 migrations with the two documented exceptions below. The booking fixture
passed with the private cluster set to UTC. The event rollback fixture now records and checks the
migration receipt on its private database. Both files passed on rerun.

All **433 kernel files passed with 9,788 tests** across the initial run, recovery and
file reruns. The first 264 files accounted for 5,641 tests. The resumed run started
`rabDuplicateDecisions.db.test.ts` from the beginning and covered all 169 remaining
files. The 165 files that passed on the first attempt contributed 3,877 tests. Four affected files
passed all 270 tests on rerun, including two added regression cases. The resumed
total of 4,147 excludes partial and superseded results. No tests were skipped or
cancelled in the accepted runs.

- Three fixtures now restore the original 4476 group host function before undoing
  4476. They reapply 4499 on a private copy, record its SQL checksum and run the
  original rollback. The new control confirms that a conflicting receipt stops it.
- An API process using New York time read offset-free plan times five hours later than
  PostgreSQL did for the March fixture. Both edit retries and confirmations now
  use the shared stored-time reader. The regression tests reproduced a false
  change warning and a false scheduling conflict before the fix and passed after it.
  A real change to the time still triggers the warning.

API production and test typechecking passed. The sandbox blocked the local HTTP
listener on the first focused API run. With loopback access, all 307 plan and kernel
tests passed. The registration and rollback documentation checks passed 140 tests.
The local kernel logs are `logs/resume169.7ZxWbChj` and `logs/kernel169-fixed.kWOTR77P`
under `.local/dec30/sql-full/`. Each of the 169 reports was checked against the
manifest and the source hash recorded when the file ran.

## Census review

Twelve censuses were stale at the baseline. The shutdown change to the
[map projection worker](../../artifacts/api-server/src/lib/mapTripProjectionWorker.ts)
raised the count to 13. The initial 30 December source reviews covered 135 distinct files.
The [review ledger](../../artifacts/api-server/src/scripts/CENSUS_STALENESS_ACKNOWLEDGED.json)
records their versions and the reasons for retaining the historical grades.

The [freshness check](../../artifacts/api-server/src/scripts/checkCensusFreshness.ts) now
watches the shared live-claim reader for Trips, the unread-count hook for Telegraph,
and scheduler startup and database fixture cleanup for Discovery. All 13 censuses passed
freshness and scope coverage. Integrity parsed 3,518 verdicts. All 103 census tests passed.
The final run also passed policy citations, row move labels and all three document
citation checks. The ledger records the shared trip route review in six censuses.
These checks establish source coverage and internal consistency. The scores retain their
original measurement dates.

## Unread badge measurement

The original synthetic fixture and the new hook tests count requests to the unread-counts
URL under a simulated clock. Refreshes during a pending read queue one follow-up. Losing
visibility or the last reader retires the poll. An older response cannot overwrite a local
read. A degraded category retains its own last value.

| Readers | Mount | Next minute | One refresh | After final unmount |
| --- | ---: | ---: | ---: | ---: |
| One, before and after | 1 | 4 | 1 | 0 |
| Two, before | 2 | 8 | 2 | 0 |
| Two, after | 1 | 4 | 1 | 0 |

This measures concurrent readers for one login. Battery and live traffic effects remain unmeasured.

## Decisions and remaining checks

- The API stops admission and scheduled claims on SIGTERM or SIGINT. The default grace period is
  25 seconds. The live probe stays available while work drains. Counts include admitted HTTP requests,
  scheduled jobs and explicitly tracked effects. The older control and the forced timeout both
  demonstrated that SQL can finish after process exit. Check database activity independently before
  migrations. Deployed builds, router configuration and second-screen evidence remain outstanding.
- The owner pin still covers 151 files only. The 160-file list remains a proposal. The Buddy notice
  SQL and booking recovery pair remain outside both. Both lists contain 4491.
- The local catalog tests use the existing authorization evaluator plus relation, row security,
  predicate and record checks. The [local harness exceptions](../../artifacts/api-server/scripts/local-db/KNOWN_UNREPLAYABLE.json)
  cover pgvector at 3982 on both versions and MAINTAIN at 2490 on version 16.
  The [live authorization check](../../.github/workflows/live-db.yml) stays mandatory and was not run.
  Authorized venue publication and withdrawal also need separate evidence.
- Keep the local Safe Return update. Staging started a timer that expired between its read and write.
  The [handoff follow-up](browser-links/README.md) fixed lost destinations, the exact www alias and
  competing presentations in this checkout. Live URL routing and device behavior remain unverified.

Selected local logs are under `.local/dec30/` in this checkout, outside Git. The pinned
staging source for the [timer comparison](browser-links/README.md#safe-return-comparison) is
`.local/dec30/stage-safe-return.ts`. The local database servers were stopped. The kernel
run's data and logs remain under `.local/dec30/sql-full/`.
