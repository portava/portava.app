# iPhone upload tests

[VideoTestAwake.m](VideoTestAwake.m) keeps the screen awake during setup
in the local Rumazi Test build. Link it as a separate Objective-C object
with ARC and UIKit in the device test target only. It checks the bundle ID
`com.passporttravelbuddy.app.test`. The regular app and store builds have
no dependency on this file.

The helper saves the previous idle timer setting when the app becomes
active. It restores that setting when the app resigns active or consumes
the test signal. The side button, passcode and system Auto-Lock settings
remain under the owner's control. The helper requests no background time.

## Run a locked transfer

1. Confirm the test phone and the test app's bundle ID. Record the
   current Low Power Mode and Auto-Lock settings. If Auto-Lock is set to
   Never, releasing the app timer alone will leave the display awake.
   Arrange a manual lock or a temporary interval with the owner.
   Sign in to a private fixture account, open Passport, add a postcard,
   choose the generated video in Library and select **Only me**.
2. Start recording the iPhone lock state before submitting. Tap
   **Publish postcard** once. After the server observes the first signed
   PUT, copy a small file named `rumazi-test-allow-idle` into the test
   app's Documents directory. The helper consumes this one-shot signal
   on the main thread. The same app session can rearm on the next
   activation.
3. Keep the transfer active until iOS locks. Check the lock samples
   against the server's part receipts and the app's background and
   power events. A screen-sleep request, an elapsed timer or the
   Home screen alone cannot establish a locked transfer. Record screen
   lock, passcode requirement and protected data availability separately.
   The UI service can report a locked screen while Xcode still reports
   `passcodeRequired=false`.
4. Ask the owner to unlock the phone after the transfer. Check the
   server's part list, assembly, stored object readback and poster.
   Verify exactly one new private entry in Passport. Restore the
   original settings and remove only the generated fixture.

## Measure background entry

1. Use the device test target to record a one-shot timestamp at touch-down
   on **Publish postcard**. Arm it only after checking the clip and visibility.
   Leave handling of the gesture to the normal composer.
2. Start a local watcher before the tap. When the API creates the private
   postcard, switch to Settings with the pinned iPhone identifier. Put
   `--device` and `--timeout` before `com.apple.Preferences` in the
   `xcrun devicectl device process launch` command. Check the exit code.
3. Compare the tap to the next `UIApplicationDidEnterBackgroundNotification`
   in the same process. Use the app clock for both. Require at most two
   seconds and check for a foreground return before the last receipt.
   Record the first and last locked observations separately.
4. For the passcode-required case, record Xcode's `passcodeRequired` samples
   over the transfer. Check the protected data notifications too. A configured
   passcode alone does not establish the state during an upload.

## Verify both conditions in one upload

1. Prepare a private video as above. Start the Xcode lock sampler while
   the phone is unlocked. Arm the tap observer and use the same watcher
   to switch to Settings. The app restores its idle timer when it resigns
   active. Let the phone lock without returning to Rumazi Test.
2. Pause the first signed PUTs at the local proxy after reading one chunk
   per request. Release them when Xcode confirms the passcode requirement.
   Bound the pause to stay within the request timeout. If the pause expires
   before confirmation, mark the lock check unverified.
3. Require background entry within two seconds of touch-down. Check that
   the same post and media IDs appear in a single session, every receipt,
   assembly, poster, completion and publication. Require consecutive
   positive passcode samples from before the first receipt through
   publication, with no foreground return. Record protected data
   availability separately.
4. Verify the stored video and poster, then confirm one new private post
   in Passport after unlock. Restore the original settings and remove the
   generated clip.

[Combined upload results](../dec30-six-local.md#combined-iphone-upload-1-january)

## Require protected data to be unavailable before assembly

1. Use the combined upload procedure. Record the app process, event time,
   power mode and `UIApplication.sharedApplication.protectedDataAvailable` on the main
   thread at each lifecycle event and on a half-second timer. The timer
   can pause while iOS suspends the app. The notification that protected
   data *will* become unavailable can precede the actual change.
2. Keep the first batch of PUTs in flight for at least 10.5 seconds after
   the first confirmed passcode requirement, within the transport timeout.
   This delay allows time for the state to change. Verify it directly.
3. Record request arrival separately from the start of assembly. Have the
   local server wait before calling `assembleParts`. Read the app log over
   USB and require two fresh unavailable samples from the same background
   process, plus a current positive passcode sample. Preserve this snapshot.
   If the evidence is missing or stale, time out without assembling.
4. Match the snapshot to the full trace. Require uninterrupted unavailable
   readings from before assembly through a sample after publication, with
   no gap over three seconds. Check for any foreground return or unlock.
   Verify private publication, stored bytes, poster and cleanup as above.

[Protected data results](../dec30-six-local.md#iphone-assembly-with-protected-data-unavailable-1-january)

## Check protected data before the app sends an assembly request

1. Run the combined upload from the normal composer. Keep the initial
   PUTs in flight while iOS locks. Allow the API to assemble immediately
   when it receives the request. A delay after receipt cannot establish
   what the app could access when it sent the request.
2. In the device test target only, sample
   `UIApplication.sharedApplication.protectedDataAvailable` on the main thread
   before Expo delivers each successful part completion to the app.
   Record the process ID and time. Forward every callback once regardless
   of the reading. Keep the observations free of URLs and credentials.
3. In the same process, sample again immediately before the original
   React Native HTTP handler creates and resumes the assembly task and
   again when the handler returns. Repeat for publication. Match the
   request to the server receipts by the post and media identifiers.
   Log only their digests. Never wait for a desired reading in the app.
4. Require an unavailable reading at the final part callback strictly
   before the assembly handoff. Require the same state at both sides of
   that handoff, through publication and at a subsequent sample. Reject
   missing, duplicated, reversed or mismatched observations. Check that
   the phone stayed locked and the app stayed in the background, then
   verify the stored content and restore the device as above.

[Pre-send results](../dec30-six-local.md#iphone-protected-data-before-the-assembly-request-1-january)

## Repeat the pre-send check in Low Power Mode

1. Record the original Low Power Mode and Auto-Lock values. Prepare the
   private draft first, then turn on Low Power Mode in Settings. Return
   to Rumazi Test and confirm **Only me** is still selected.
2. Check `NSProcessInfo.processInfo.lowPowerModeEnabled` in the app before
   tapping Publish. Record it alongside protected data availability
   at touch-down, background entry, each part callback, both sides of the
   assembly and publication calls and the next timer sample. Reject any
   reading with Low Power Mode off or a power mode transition during that
   interval.
3. Apply the same lock, callback and native request checks as above. Check
   both flags independently. Require a single post, media slot and session.
   After unlock, verify the private entry, restore the original power
   setting and confirm the Auto-Lock value. Remove the generated video.

[Low Power Mode results](../dec30-six-local.md#iphone-assembly-request-in-low-power-mode-1-january)

## Require protected data to be unavailable before the first video part

1. Set `UPLOAD_SIGNED_URL_EXPIRATION_TIME=7200` on the isolated Storage
   process before starting it. Verify the difference between `exp` and
   `iat` on a fresh signed upload URL. Keep the URL and token private.
   The local default of 60 seconds can expire while iOS schedules the
   transfer. Use a separate run to test recovery from expired URLs.
2. Follow the Low Power Mode procedure. Use the local test build and the
   private USB API. In a temporary copy of the Metro export, insert one
   background download after the upload session returns and before
   `putPartsInBackground` stages the first byte range. Keep a clean bundle
   for restoration. The control GET returns one byte and carries no video.
3. Hold the control response while iOS locks. After Xcode first confirms
   the passcode requirement, allow at least 13 seconds for protected data
   to become unavailable. Let the download finish and normal staging
   proceed. Check the state on the phone. Elapsed time alone cannot prove
   unavailability. Use the normal signed PUT and assembly endpoints with
   no delay waiting for a lock.
4. Record protected data availability and power mode when the download
   completes. Sample them again where Expo registers each upload delegate
   before calling `resume()`. Verify the task is suspended and its byte
   counters are zero. Record only a digest of the path, with no signed
   query string. Match every digest to the request, first body read and
   Storage receipt for that part.
5. Require unavailable data before the first task registration, on all
   registrations and through publication. Require Low Power Mode from the
   tap through the next sample after publication. Reject any video PUT or
   video byte before lock confirmation. Check the first progress callback
   and completion of each task. The app timer can pause between transfers
   when iOS suspends the app. Report any gaps and require independent
   passcode samples throughout them. Reject missing readings at transfer
   boundaries or gaps over three seconds from the last callback through
   publication. Verify the stored object and the private entry, clean up
   the clip and restore the original bundle and power settings.

[First-part results](../dec30-six-local.md#iphone-protected-data-before-the-first-video-part-1-january)

## Recover expired upload links without unlocking

Before submitting a private post, confirm that the owner has configured
a passcode and the phone requires it immediately. A dark display and a
positive screen-lock reading can coincide with available protected data.
Leave changes to the passcode to the owner.

Apply [the timing helper](prepare-control.py) to a separate, unminified
Metro export for the device test. The helper checks the one-byte control
response before staging any ranges. If that response fails, the normal
transport can retry a single part. The helper covers this path too. After
one successful check it allows replacement URLs for the same slot without
a second wait. Keep the original bundle for restoration.

```sh
python3 docs/qualification/ios-uploads/test-control.py
python3 docs/qualification/ios-uploads/prepare-control.py clean.jsbundle timed.jsbundle
```

1. Use the private test account and USB API. Run two local Storage
   processes against the same private bucket and database. Give the first
   signer `UPLOAD_SIGNED_URL_EXPIRATION_TIME=15` and the replacement signer
   `UPLOAD_SIGNED_URL_EXPIRATION_TIME=7200`. Check both lifetimes on freshly
   issued links. Keep the signing keys, URLs and query strings private.
2. Use the first-part procedure with the generated clip and **Only me**.
   Limit the one-byte control download to the first batch for the slot.
   Wait for the passcode requirement and protected-data loss before
   staging. Do not hold or rewrite a video PUT, the refresh or assembly.
3. Require each initial PUT to reach Storage after its link expires.
   Verify HTTP 400 for every part and a matching number of timestamp
   expiry errors in Storage. An offline device or a simulated refusal
   cannot establish that the links expired.
4. Require the app to request a second session for the same post and
   media slot, with zero bytes accepted so far. The second batch must use
   fresh links for the same paths. Compare part indices, lengths and
   SHA-256 digests from both batches and check every successful readback.
   Reject extra sessions during the expiration cycle, a whole-file
   fallback or a second Publish tap. If a timing check expires without
   sending any video, record it separately and verify the original post
   and slot before resuming. Record the URL session type at first progress
   for each part so the initial and replacement paths can be distinguished.
5. Require a passcode throughout both rounds. Check Low Power Mode and
   protected data on the phone at task registration, first progress and
   completion, and immediately before and after dispatching the refresh,
   assembly and publication requests. Account for any timer pauses while
   iOS suspends the app. Verify one private post after unlock, restore
   settings, remove the generated clip and restore the clean test build.

[First recovery runs](../dec30-six-local.md#iphone-expired-upload-link-recovery-1-january),
[the stalled retry](../dec30-six-local.md#iphone-expired-link-retry-2-january)
and [locked publication](../dec30-six-local.md#locked-iphone-retry-through-publication-2-january)

## Check recovery after a force-quit

1. Start another private upload and wait for Storage to confirm a part.
   Hold later requests at the test proxy. Record the session, slot, part
   numbers and process ID.
2. Open the app switcher and swipe away only Rumazi Test. Check that the
   process exits and stays stopped. Record which requests the proxy closed
   and verify no additional parts or posts appeared while the app was gone.
3. Open the same installation. Sign back in to the same fixture account if
   prompted. Let the persisted job resume without choosing the video or
   tapping Publish again. Compare its requested parts with the server's
   missing list. Check the final bytes, poster and private entry count.

[App-switcher recovery](../dec30-six-local.md#app-switcher-recovery-and-lock-with-low-power-mode-off-1-january)
and [background timing and passcode results](../dec30-six-local.md#two-second-backgrounding-and-passcode-requirement-1-january)
