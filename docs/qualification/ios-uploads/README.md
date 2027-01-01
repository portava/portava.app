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
   current Low Power Mode setting. Use a private fixture account and
   a generated video. Sign in, open Passport, add a postcard, choose
   the clip in Library and select **Only me**.
2. Start recording the iPhone lock state before submitting. Tap
   **Publish postcard** once. After the server observes the first signed
   PUT, copy a small file named `rumazi-test-allow-idle` into the test
   app's Documents directory. The helper consumes this one-shot signal
   on the main thread. The same app session can rearm on the next
   activation.
3. Keep the transfer active until iOS locks. Check the lock samples
   against the server's part receipts and the app's background and
   power events. A screen-sleep request, an elapsed timer or the
   Home screen alone cannot establish a locked transfer.
4. Ask the owner to unlock the phone after the transfer. Check the
   server's part list, assembly, stored object readback and poster.
   Verify exactly one new private entry in Passport. Restore the
   initial power setting and remove only the generated fixture.

[Device results](../dec30-six-local.md#large-iphone-videos-1-january)
