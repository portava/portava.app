# Rumazi in-app browser

Implementation of the approved Astra option 3: a compact, real source header above an expandable website sheet. The app source is `travel-buddy-standalone/`; this change is based on `claude/rumazi-release-candidate`.

## Experience

An ordinary website link opens over the current Rumazi screen. The header names the place, event, conversation, or source that actually opened it. It never invents a trip title or participant avatars. Tap the handle or drag the browser header upward to give the website the full available screen; drag downward to show its Rumazi context again. Website scrolling does not control the sheet, and dragging cannot accidentally close a form.

The persistent controls are Close, the current website domain, Share, and Options. The domain opens the full selectable URL. Options contains Back, Forward, Reload/Stop, Copy link, Open in browser, and expansion. The domain is an address, not a Rumazi endorsement or safety badge. Long addresses remain available in full. Controls have 48-point touch targets, the menu scrolls, reduced motion is respected, and landscape uses a compact toolbar.

Closing clears the browser session rather than popping the app navigator. The originating route and any originating native sheet remain mounted while browsing. Expansion, opening options, and native sharing preserve the existing WebView. A failed webpage has Retry and an external-browser option. A terminated webpage process can be explicitly re-created through Retry.

Android Back dismisses browser options or a pending handoff first, then navigates webpage history, then closes the browser. iOS retains WebView back/forward gestures. Minimized calls have a visible Return to call action. Incoming calls and Safe Return prompts close and block browsing while their urgent surfaces are visible.

## Link integration

| Destination | Behavior |
| --- | --- |
| Place website or booking link | In-app browser, with actual place context |
| Event ticket website | Existing HTTPS ticket validator, then in-app browser |
| Trip entry-requirement source | In-app browser with actual destination country |
| Telegraph preview or plain HTTP/HTTPS message link | In-app browser; raw message links work even when previews are disabled |
| Place Wikipedia/Wikidata, privacy/help pages, map attribution | In-app browser |
| Recognized public Rumazi share link | Existing native route, with existing route/account authorization |
| Rumazi authentication or recovery callback | Dedicated existing account flow; the content browser does not take ownership |
| Existing phone, emergency, maps/directions, verification and provider flows | Existing intent-specific handlers |
| Webpage telephone, email or SMS handoff | Explicit confirmation with its destination displayed |
| File/document link or attachment response | Explicit Open in browser action; no custom download manager |
| Unencrypted HTTP website | External-browser choice without weakening the app's transport settings |
| Web build | Ordinary browser tab; arbitrary websites are not put into an iframe |

`openInAppBrowser(url, { source, beforeNavigate })` is the shared entry point. A source sheet supplies `beforeNavigate: onClose` only so it can be dismissed before a native Rumazi route is pushed. The callback is not run on ordinary browser close. Duplicate opens cannot replace a website already in use.

## Implementation

- `src/lib/browserSessionStore.ts`: one memory-only request, stable source context, stale-close protection and urgent-surface blockers. No browsing-history database or analytics sink is added.
- `src/lib/browserLinkPolicy.ts`: validates input and every redirected/popup destination. Exact trusted app hosts and explicit public paths are required for native routing. Credentials, dangerous schemes, malformed encoding, ambiguous authorities and unsafe control characters are rejected. `tr46` normalizes international hostnames consistently across Node and Expo's URL runtime, and the normalized ASCII host is displayed.
- `src/lib/inAppBrowser.ts`: dispatches content links, native routes and compatible fallback handling.
- `src/lib/browserNativeSupport.ts`: verifies the installed native policy, rather than trusting a JavaScript dependency version.
- `src/components/browser/BrowserHost.tsx`: session lifetime, loading/recovery, history, popups, native Share, Copy, handoffs and account changes.
- `src/components/browser/BrowserFrame.tsx`: the shared, responsive visual frame. It does not perform navigation or network requests.
- `src/components/browser/BrowserPage.tsx`: the native WebView adapter. It has no injected content scripts, application auth headers or `onMessage` bridge.
- `app/_layout.tsx`: one browser host beside the navigator.
- `AboveSheets.tsx`: existing urgent call/safety surfaces acquire and release a browser blocker.

The iOS host uses `FullWindowOverlay` so it can be presented above an already-open place sheet without destroying that sheet. Browser menus are inline views. Before native Share, the browser frame becomes invisible and inaccessible while its WebView stays mounted. Sharing restores the frame only if the same browser session still owns it. The iPad share button provides a popover anchor. Android uses a native Modal and its `onRequestClose` callback.

The host uses the shared `KeyboardSafeScrollView` as a bare keyboard-avoidance wrapper. It adds no scroll container: the webpage keeps its own scrolling. The wrapper uses padding on iOS, height on Android, and the full-window host needs no additional header offset. Controlled keyboard-event tests preserve the page instance, edited form, URL and source context; physical-device keyboard and WebView behavior remain device acceptance checks.

### Native package boundary

Expo SDK 54 uses `react-native-webview` **13.15.0**. The committed pnpm patch is part of this implementation, not an optional local edit:

1. Android websites cannot inherit Rumazi's previously granted camera or microphone permissions.
2. Android attachment responses are reported through the existing `onFileDownload` callback; they do not silently enqueue DownloadManager work or copy cookies into a download request.
3. Android navigation events carry main-frame provenance where the native API supplies it. Unknown provenance cannot automatically dismiss Rumazi context for a native route.
4. Explicit `loadUrl` navigation works through the existing native command on both platforms, including repeated popup targets, without rebuilding the current WebView or injecting a script.
5. Incognito Android views clean their website data at creation and teardown. Android's WebView data store is shared within the application; this cleanup must be reconsidered if a future feature introduces an independent persistent WebView.
6. Both native platforms report browser policy version 1. Stock Expo Go and older clients use the existing system in-app browser instead of running the custom shell with unpatched native behavior.

Website storage is not a claim of forensic erasure or protection from the website itself. iOS uses a nonpersistent WebKit data store; Android cleanup, app termination, and account-switch behavior are device verification cases. Rumazi does not read or upload webpage contents, form values, website passwords or browsing history through this feature.

### Native build required

The custom sheet requires a rebuilt development client or application containing the patched native dependency. A JavaScript-only update cannot install it. Keep the capability check and pnpm patch together. Existing authentication remains on its dedicated `expo-web-browser` flows.

## Validation and preview

Targeted tests cover URL policy on both URL runtimes, international domains, internal-route limits, repeated opens, stale sessions, urgent blockers, chat URL rendering, the migrated link actions, frame/form preservation, host history and sharing, and failure recovery. Run the focused commands recorded with this change rather than unfiltered Jest, which also discovers this repository's unrelated Node test suites.

The development preview uses the actual `BrowserFrame` with a local sample restaurant page and a sample trip draft. Its iframe is controlled fixture content only. Native Share and external-app actions show explicit preview feedback. It is a visual/interaction aid, not proof of WKWebView or Android WebView behavior.

Before release, complete [rumazi-browser-device-checklist.md](../qa/rumazi-browser-device-checklist.md) on rebuilt iOS and Android clients. Type checking, JavaScript bundles and React tests do not substitute for native compilation or physical-device checks.

The final iOS and Android Expo JavaScript exports passed. Native compilation and real-device QA remain pending. See [rumazi-browser-validation.md](../qa/rumazi-browser-validation.md) for the recorded automated results, reproducible commands and delivery status.
