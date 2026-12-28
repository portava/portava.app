# Native dependency patches

`react-native-reanimated@4.1.7.patch` changes only Android CMake linking. The
published package imports Worklets from a hard-coded `intermediates/cmake`
directory, but this app's actual Gradle build emits that library under a hashed
`intermediates/cxx` directory. The full isolated app build reproduced the missing
`libworklets.so` failure after Worklets itself had compiled successfully.

The patch consumes Worklets' existing published Prefab target instead. Gradle
already declares the project dependency, and Worklets already publishes its
headers and library through Prefab. No JavaScript API, animation behavior,
compiler safety option or dependency version is changed. pnpm applies and hashes
the patch from `pnpm-workspace.yaml` and the lockfile; do not edit shared installed
dependencies by hand.

Primary upstream context: [Reanimated4.1.7 CMake source](https://github.com/software-mansion/react-native-reanimated/blob/4.1.7/packages/react-native-reanimated/android/CMakeLists.txt),
[Worklets0.5.1 Gradle source](https://github.com/software-mansion/react-native-reanimated/blob/worklets-0.5.1/packages/react-native-worklets/android/build.gradle).

Validation is recorded in `docs/media/completion-work-20261105.md` at the repository
root. Remove this patch only after an upstream version resolves the same linking
path and a clean native build passes without it.

`expo-image-picker@17.0.11.patch` adds `OffsetTimeOriginal` to Android's existing
EXIF field allowlist. The picker already returns `DateTimeOriginal`; without its
offset a travel photo's wall clock cannot be converted to UTC honestly. The app
requests EXIF for a selected photo, retains only a validated capture instant,
and discards the EXIF object. This patch adds no permission, SDK or upload path.
A native Android build/device check remains required. Retire it when the pinned
upstream picker exports the same offset and the capture-time tests pass unpatched.

## Rumazi browser: react-native-webview 13.15.0

`react-native-webview@13.15.0.patch` supplies the native boundaries required by
Rumazi's first and only embedded website browser. It is pinned in
`pnpm-workspace.yaml` and hashed in `pnpm-lock.yaml`; install with pnpm, then
rebuild the iOS/Android development client or release binary. An OTA JavaScript
update cannot supply these changes. Expo Go uses the upstream native binary.

The synchronous native contract is:

```ts
TurboModuleRegistry.get('RNCWebViewModule')?.getBrowserPolicyVersion?.() // 1
```

Query it defensively before loading the native browser component. A missing
module/method, a thrown call, or an unsupported version must use the system
browser. The marker is implemented by both native modules, not by JavaScript.

The patch changes these specific behaviors:

- Android denies webpage permission requests instead of automatically granting
  camera or microphone access already granted to the Rumazi app. Sites requiring
  those capabilities can be opened in the system browser. Native Rumazi camera,
  microphone and calling features keep their existing permission flows.
- Android attachment responses emit the existing `onFileDownload` event with
  `nativeEvent.downloadUrl`. Both Fabric and legacy managers register the event;
  the Android wrapper already forwards the callback in `otherProps`. The native
  listener does not create DownloadManager jobs, export cookies, or save files.
  JavaScript can present the explicit handoff, including for extensionless URLs.
- Android navigation callbacks carry `WebResourceRequest.isForMainFrame` as
  `isTopFrame`. The legacy string callback leaves it absent because the frame
  is unknown. JavaScript must never treat absent provenance as a known main frame.
- Android views with `incognito` explicitly enabled clear WebStorage, cookies,
  cache, history and form data at creation and destruction. Initial source loads
  and explicit URL commands wait for asynchronous cookie clearing. Destroyed or
  superseded views cannot resume queued loads, and a late old-view destruction
  does not erase the newer browser's data. Stopping a load cancels a pending load.
- The public WebView ref gains `loadUrl(url)`, a deliberate GET navigation on
  iOS and Android using the existing codegen command. The iOS Fabric and legacy
  bridges call `WKWebView.loadRequest`; Android uses its existing native command.
  The same WebView and history stay alive even when a popup URL equals an older
  `source.uri`. Callers must validate the URL before invoking it. No navigation
  script or message bridge is introduced.

### Android storage boundary

Android's CookieManager and WebStorage are shared across the app's WebViews.
This cleanup is appropriate because Rumazi currently has one browser WebView.
Review the policy before adding another embedded WebView or a concurrent browser.
Cleanup reduces data retained between browser/account sessions; it does not
promise zero on-disk persistence or private-mode guarantees from the Android OS.

### Validation and native release gate

`src/lib/__tests__/browserNativePatch.test.ts` checks the installed dependency,
patch registration, both native event registrations, capability marker and
navigation bridges. It is a source/packaging guard, not a native behavioral test.
React Native codegen has generated the Android and iOS artifacts successfully.
Native compilation was unavailable in the implementation workspace.

Before release, build both platforms and verify on devices: a website cannot
inherit previously granted camera/microphone access; an extensionless attachment
opens the confirmation without a background download; iframes cannot navigate
Rumazi or open OS apps; a new browser/account session has no prior localStorage
or cookies; repeated popup URLs retain back/forward navigation; and native share
returns to the same page. Confirm that Expo Go and an old development client use
the system-browser fallback. Remove this patch only after an upstream dependency
provides the same native guarantees and those checks pass without it.
