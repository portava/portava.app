# Postcard upload recovery across process death (lab harness)

Test-only. Proves what the shipped postcard queue does when the server has
accepted bytes but the app died before recording the answer, including
cancellation, sign-out and a second traveler on the same device.

**This is not a native run.** No Android device or emulator is involved. What
is real and what is modelled:

| Layer | Here |
| --- | --- |
| Postcard queue, pipeline, resumable client, upload lifetime, staged-part sweep, relaunch owner (`installPostcardUploadResume`), owner snapshot, discovery viewer scope, transport switch | **Real source, unmodified**, loaded from `src/` in a worker thread |
| AsyncStorage, SecureStore session, expo-file-system | Durable file-backed stand-ins under the case's `app-data/` (one file per key, written atomically) |
| `PortavaBackgroundUpload` native module, `UploadService`, `UploadEngine`, cancellation receipts | `native-model.ts`: a Node **model** of the Kotlin (3 workers, 32 tasks, 64 KiB chunks with a cancel check, 200 ms notification debounce, SharedPreferences receipts kept to 100). Line references in the file. |
| API routes `posts`, `postcards`, `postcardMediaTransport` | **Real routers**, over HTTPS (lab CA), on the pressed Postgres built from the real migration chain |
| Supabase Storage | A durable disk store with signed upload tokens (2 h), an authoritative listing, atomic writes |

Process death and force-stop are `SIGKILL` of the disposable app process (the
OS stopped-state of force-stop is not modelled). A JS reload terminates only the
worker; the native model survives it, as `UploadRuntime` does. Home is the
module's `OnActivityEntersBackground` plus an AppState `background` event.

## Run

```bash
cd travel-buddy-standalone
node --import tsx/esm modules/portava-background-upload/tests/recovery/run-recovery.ts \
  --lab <lab dir> --out <new evidence dir> [--only K6-assemble-committed-reply-lost,...] [--owner-bound-cancel true]
```

`<lab dir>` holds `fixtures/` (synthetic postcard + manifest), `tls/` (lab CA and
server cert), `pg/` (a throwaway loopback Postgres: `local-pass`, `port`) and
`REVISION`. The fixture server is
`artifacts/api-server/scripts/upload-recovery-fixture.ts`. The transport switch
is set only through `_setTestResumableUploadFlag`; `DEFAULT_ENABLED` is untouched
and case `S1-switch-off` launches with the shipped default.

`--owner-bound-cancel true` switches the native model to the proposed
`UploadService.kt` repair (Cancel intent carries its owner).

## What the checker asserts

From the fixture server's own records (request log, storage listing, database),
never from the app's claims: one shell receipt per job; one active post with one
ready+approved media row of the declared size; one Passport entry; the assembled
object byte-equal to the fixture; one `/complete` re-store; no parts left; every
landed part equal to its byte range; parts sent only when the server listed them
missing; exact per-phase part counts; nothing touched by another traveler; no
request succeeding on a signed-out session; unrelated queue entries unchanged;
the native model quiescent (no tasks, service stopped, notification gone, ≤3
concurrent PUTs); listeners and auth subscriptions released; killed PIDs gone.

The two negative controls (`N1-lost-receipt`, `N2-cross-owner-callback`) must be
**failed** by the checker; the runner reports them as passing only when it does.
