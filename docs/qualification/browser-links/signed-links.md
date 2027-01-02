# Verify Rumazi iOS links before the device run

From this directory, use the signed app inside the iOS archive that still has its embedded provisioning profile. The offline command runs on macOS and has no deployment, signing or device action.

```sh
python3 -B test_signed_links.py
python3 -B signed_links.py "$SIGNED_APP"
```

The check requires an Apple signature and matches the signer, app identifier, profile period, team and Associated Domains entitlement. A successful result includes the full app ID. Its first component is the value to review for `APPLE_APP_ID_PREFIX`. The signing team may differ. A free-team build or an archive without the profile cannot supply this evidence.

After the release owner has approved and published the association, run the following read-only comparison.

```sh
python3 -B signed_links.py "$SIGNED_APP" --check-public
```

The comparison requires a direct JSON response at the origin and Apple CDN. It checks the exact single-app format used by the two Rumazi servers and the release paths, including stamps and invitation links. It will reject a different format even if another app could use it. A pass establishes consistency for that archive. It cannot prove that the device received the association.

On the same signed version, the device owner should capture an ordinary HTTPS tap from outside the app, both terminated and running, confirm the destination and return path for direct and profile stamps, test sign-in return and exercise navigation and drawer scrolling. Record build, time, OS, observed screen and any chooser or web fallback. Do not include credentials or callback tokens.

Apple documents [profile contents](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) and [universal link diagnosis](https://developer.apple.com/documentation/technotes/tn3155-debugging-universal-links).
