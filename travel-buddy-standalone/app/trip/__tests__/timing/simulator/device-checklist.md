# Real-device checklist: iPhone and Android

**No phone has been measured.** The commands marked "not run" have been checked against each tool's own options only. Final performance sign-off waits for the results of this checklist.

The simulator run used the same probe, fixture and plans, so only the build, the connection to the Mac and the frame trace differ.

## Acceptance criteria

Written December 22, 2026, before any device sample. On the owner's instruction they stay as written here and are frozen before the first phone sample. Record the commit that holds this file with the results. "Candidate" is the release commit; "baseline" is `903004044`.

| # | Measure | Passes when |
| --- | --- | --- |
| 1 | Valid cold opens | At least 100 per version per phone; 200 is the target |
| 2 | Failed launches | At most 2% per version, each listed with its reason |
| 3 | Trip Detail readiness shown, first open in a new process | The upper end of the 99% interval of the change is at most +5% at p50 and +10% at p95 |
| 4 | The same, in absolute terms | p95 at most 1,000 ms on the older phone of each platform, with 20 ms fixture replies |
| 5 | Each of the six screens, repeat passes | Same limits as 3, screen by screen. A pass on the total does not excuse a failed screen |
| 6 | iPhone hitch time ratio over the six-screen run | At most 5 ms per second, and no single hitch over 100 ms on Trip Detail |
| 7 | Android frames over the six-screen run | At most 5% janky, and no frozen frame (over 700 ms) |
| 8 | Trip readiness requests | Exactly 1 per open and 1 per pull |
| 9 | Booking and payer writes | Exactly 1 per confirmation |
| 10 | Accumulation over passes 2 to 12 | Timers, app-state listeners and sockets do not grow; live JS memory grows by at most 0.1 MB a pass (median) |
| 11 | Return from background | The trip is on screen and changed facts appear without a pull, in every return |

An interval that crosses its limit is **inconclusive**, not a pass: collect more rounds, up to 200, then report it as it stands.

## Phones and conditions

- One current and one older phone per platform. Record model, OS build, battery level and free storage.
- Release build, no debugger, no screen recording, no Metro. Low Power Mode or Battery Saver off, brightness fixed, on charge above 50%, automatic updates off.
- Turn on Do Not Disturb. Close other apps. Restart the phone, then wait 5 minutes.
- Record the thermal state before every block of 25 rounds. Pause 10 minutes if the phone is warm; keep the interrupted round in the raw file and note why it was left out.
- All versions go on the same phone and run in rotating order, as the runner does.

## Build

From `travel-buddy-standalone`, on Node 24. `LAB` is a work folder that holds `src/`, an export of the repository with dependencies installed and `expo prebuild` done. The scripts swap the app source in that export and never touch your checkout. `fixture-account.json` sits next to the scripts, is ignored by Git and holds made-up values: `{"userId": "<uuid>", "email": "…", "password": "…", "flags": {"wall_enabled": true}}`.

The versions must share one native build. Before using this, confirm that `ios/`, `android/`, `plugins/`, `modules/`, `patches/`, `app.json`, `app.config.ts` and the lockfile are the same in all three commits. They were for the three measured here. If they differ, build each version natively and say so in the results.

### iPhone (not run)

An iPhone cannot reach `127.0.0.1` on the Mac, so the bundle needs the Mac's `.local` name. The app already allows local networking. iOS asks once for Local Network access.

```sh
cd app/trip/__tests__/timing/simulator
export LAB=<work folder> LAB_TARGET=ios LAB_DEVICE=<iPhone UDID> LAB_HOST=$(scutil --get LocalHostName).local LAB_BIND=0.0.0.0
for v in "903004044 before" "97d5d9556 after" "<release commit> release"; do ./bundle.sh ${=v}; done
```

Then make one signed Release app as in [docs/eas-runbook.md](../../../../../../docs/eas-runbook.md) under "personal team", and check it with `scripts/verify-ios-release-runtime.py`. For each version copy the app, replace `main.jsbundle` and `assets`, and sign it again with the same identity and entitlements. A Personal Team profile covers one bundle ID, so either register `com.lab.perf.before`, `.after` and `.release` with the owner's team, or install the versions one after another and note that they were not alternated within a round.

`LAB_BIND=0.0.0.0` opens the made-up fixture to the local network. Use a private network and stop the runner afterwards.

### Android (not run)

Release builds refuse plain HTTP. In the `LAB` export only, set `android:usesCleartextTraffic="true"` in `android/app/src/main/AndroidManifest.xml`. This must never reach the repository.

```sh
export LAB=<work folder> LAB_PLATFORM=android LAB_TARGET=android LAB_DEVICE=<adb serial>
adb -s $LAB_DEVICE reverse tcp:47321 tcp:47321
adb -s $LAB_DEVICE reverse tcp:47331 tcp:47331
(cd $LAB/src/travel-buddy-standalone/android && ./gradlew :app:assembleRelease)
```

For Android, `bundle.sh` must use the `hermesc` that ships with React Native (`node_modules/react-native/sdks/hermesc/osx-bin/hermesc`). Give each version its own `applicationId` (`com.lab.perf.<version>`) and put its bundle at `assets/index.android.bundle` before signing. Do not cut the native build down with `-PreactNativeArchitectures` for one version only.

## Measure

Run these for each phone, in this order. The plans and steps are those of the simulator run.

```sh
node run.mjs signin   1  runs/signin.ndjson      # once per version
node run.mjs tutorial 1  runs/tutorial.ndjson    # once per version
node run.mjs cold   100  runs/cold-1.ndjson
node run.mjs mixed    8  runs/mixed.ndjson
node run.mjs pull    20  runs/pull.ndjson
node run.mjs resume  10  runs/resume.ndjson
node run.mjs cold   100  runs/cold-2.ndjson
node summarize-sim.mjs runs results.csv
```

App launch time in these files compares the phone's clock with the Mac's, so **do not use it on a phone**. Take it from the App Launch trace on iPhone and from `TotalTime` in `am start -W` on Android. Times inside the app use one clock and are valid.

### Screen sequence

One pass, in this order, leaving each screen before the next: Discovery (food, Tokyo), Buddy search, Trail details, Trip Detail, Booking (confirm, refused for age), Payer conflict (review, approve, current terms). `mixed` makes 12 passes in one process; pass 1 is reported apart.

### Frames

Trace separate `mixed` runs, because tracing changes the timings.

```sh
# iPhone: start this, then `node run.mjs mixed 3 …` in another terminal
xcrun xctrace record --template 'Animation Hitches' --device $LAB_DEVICE --all-processes --time-limit 20m --output hitches.trace

# Android: around each launch
adb -s $LAB_DEVICE shell dumpsys gfxinfo com.lab.perf.release reset
adb -s $LAB_DEVICE shell dumpsys gfxinfo com.lab.perf.release framestats > gfx-release-1.txt
```

The plans do not scroll. After each traced run, scroll Discovery and Trip Detail by hand, five flicks each way, and record those frames in their own rows.

### Memory

Take live JS memory and counters from the `mixed` file. For the whole process use the Activity Monitor template on iPhone and `adb shell dumpsys meminfo <package>` on Android, at passes 1 and 12.

## Results

Fill in [device-results-template.csv](device-results-template.csv), one row per phone, version and measure. Keep raw files, traces and every failed round outside this public repository, with a `SHA256SUMS`. For anything left out, give the round, version and reason.

- [ ] Phones, conditions and commits recorded
- [ ] Native inputs shown to match, or the difference stated
- [ ] Commit of the frozen criteria recorded before the first sample
- [ ] iPhone: cold, mixed, pull, resume, frames, memory
- [ ] Android: cold, mixed, pull, resume, frames, memory
- [ ] Failed rounds listed; raw files hashed
- [ ] Each criterion marked pass, fail or inconclusive
