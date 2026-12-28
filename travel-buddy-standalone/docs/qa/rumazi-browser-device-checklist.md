# Browser device verification

Run on a rebuilt iOS client and Android client with browser policy version 1. Include one iPad or tablet, a small phone, and enlarged accessibility text. These are release checks; do not mark them complete from component tests or the web preview.

## Native build and fallback

- [ ] Frozen pnpm installation applies the WebView patch, and native code compiles on both platforms.
- [ ] The rebuilt app reports policy version 1 and presents the approved custom browser.
- [ ] Stock Expo Go / an older client uses the system in-app browser without crashing or using the unpatched custom viewer.
- [ ] App authentication, identity verification and recovery still use their existing flows.

## Browsing and return context

- [ ] Open a website from a place screen, an already-open place sheet, a trip reference, an event ticket and both DM/group chat.
- [ ] Close each browser and verify the source's scroll position, selected trip, open sheet and unsent message draft.
- [ ] Expand/collapse by touch, drag and screen-reader action. Confirm scrolling the website does not drag or dismiss the browser.
- [ ] Type into a webpage form, then expand, rotate, open options and invoke/cancel Share. The form and history remain intact.
- [ ] Navigate A → B, then open a `target=_blank` link back to A twice. Each action navigates, with no accidental blank page or remount.
- [ ] Android Back closes options, then pending handoffs, then goes back through page history, then returns to Rumazi.
- [ ] The website keyboard remains usable in both orientations and the Close control remains reachable.

## Ownership and urgent surfaces

- [ ] An incoming call or missed Safe Return prompt appears above browsing and closes the browser. Dismissing it does not resurrect the website.
- [ ] Return to call remains reachable during a minimized call.
- [ ] Sign out, replace the login, and switch accounts while a website or native Share is open. The old browser cannot return under the next account.
- [ ] Verify Android site cookie/localStorage cleanup when closing/reopening, switching account, killing/relaunching the app, and opening a new browser while cleanup is pending.

## Website boundaries

- [ ] Camera/microphone requests from a test website are denied even after Rumazi has app-level camera/microphone permission. Offer the external-browser path.
- [ ] An extensionless response with `Content-Disposition: attachment` produces the explicit handoff on both platforms and does not create a public Downloads file automatically.
- [ ] HTTP redirects, `tel:`, `mailto:`, `sms:`, custom schemes, unsafe schemes and unrecognized native paths follow the documented policy.
- [ ] An iframe cannot silently open a native Rumazi route or another app. Unknown-frame callbacks require confirmation before internal navigation.
- [ ] Displayed and loaded domains agree for redirects, long subdomains, international/punycode domains and non-default ports.
- [ ] Invalid certificates are not bypassed. Mixed content and local-file access remain disabled.
- [ ] Confirm representative venue, booking/ticket, payment handoff and third-party sign-in sites. Where embedded browsing is unsupported, Open in browser must remain useful and return context must survive.

## Recovery, sharing and accessibility

- [ ] Test offline startup, connection loss, slow response, HTTP errors, redirects and WebView renderer termination. Retry and the external-browser action work.
- [ ] Share the current page after redirects on iOS, iPad and Android; the URL appears once, the popover has a valid anchor, and cancel restores browsing.
- [ ] Copy the current URL and check error feedback if clipboard access is denied.
- [ ] VoiceOver/TalkBack stays in the active browser/inline menu; suspended sharing content is hidden from accessibility.
- [ ] Enlarged text, reduced motion, safe areas, rotation and split-screen leave all controls available.

Record device/OS, native build identifier, site/fixture, result and any failure evidence in the PR. This checklist intentionally remains unchecked until those observations exist.
