# Rumazi browser visual preview

Build from the native app directory:

```sh
node scripts/preview-browser.mjs
```

Start the supported local preview using the absolute path printed by that command:

```sh
sites-preview start /absolute/path/to/travel-buddy-standalone/.browser-preview
```

Open the exact URL returned by the launcher; do not substitute a host or port. The preview daemon owns the server. Existing development dependencies are used, and output plus local-only static metadata are kept in the ignored `.browser-preview/` directory. No Site is registered or published and the native checkout receives no hosting manifest.

This harness imports the actual `src/components/browser/BrowserFrame.tsx`. It does not reproduce its chrome. After changing the shared component or fixtures, rerun the build command and refresh the existing preview. `sites-preview status` reports the active preview; `sites-preview stop` stops it when review is finished.

The source trip, restaurant, address, and call toggle are local fixtures. The restaurant runs in a local iframe. The visible `https://banyantable.example/menu` address is illustrative and is never requested. No production API, account, trip, message, reservation, or call is used. Native sharing and external handoffs report that they are preview-only.

## Visual and interaction checks

1. Use a phone-sized viewport. The shared frame fills it without a decorative phone shell.
2. Close the browser, edit the trip draft, reopen the restaurant, then close it again. The source draft should remain.
3. Choose **Plan a table** inside the sample website. Type a reservation note.
4. Expand/collapse the browser and open/close options. The note should remain. Header dragging affects expansion only.
5. Use the options menu's Back and Forward. Their availability follows the iframe's sample navigation history. Both fixture pages remain in the document, preserving the note.
6. Resize to landscape or a short viewport. The expansion control moves into the toolbar and the options panel remains scrollable.
7. Return to the source trip and enable the sample call. Reopen the browser and check **Return to call** in both expansion states.

The iframe is for visual and state-preservation checks. It does not validate native WebView keyboard behavior, OS sheets, process termination, app handoffs, or native gesture timing; those need an iOS/Android device run.
