/**
 * CI-only app entry. It replaces `main` in a throwaway CI checkout, so the full
 * native app is built unchanged and the PRODUCTION transport (loadExpoFs →
 * androidUploadTasks → PortavaBackgroundUpload) runs on a device against the
 * Storage server started by run-device.mjs. Never referenced by the app itself.
 */
import { registerRootComponent } from 'expo';
import { requireOptionalNativeModule } from 'expo-modules-core';
import * as FileSystem from 'expo-file-system/legacy';
import { useEffect, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import type { AndroidUploadModule } from '../../../../src/services/media/androidBackgroundUpload.ts';
import { backgroundFile, backgroundPartTransport, loadExpoFs, type FsLike } from '../../../../src/services/media/backgroundTransfer.ts';
import { createUploadLifetime, type UploadLifetime } from '../../../../src/services/media/uploadLifetime.ts';

const ORIGIN = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const PART = 4 * 1024 * 1024;
// 753 bytes of (i % 251) is three whole cycles and encodes to base64 without
// padding, so the file can be built by repetition and predicted by the server.
const CYCLE_BYTES = 753;
const SIZE = CYCLE_BYTES * 14_000;
// A fast USB reverse tunnel can buffer the entire multipart fixture before
// JavaScript observes progress. Keep a larger body just for the abort check.
const CANCEL_SIZE = SIZE * 2;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function cycleBase64(): string {
  let out = '';
  for (let i = 0; i < CYCLE_BYTES; i += 3) {
    const n = ((i % 251) << 16) | (((i + 1) % 251) << 8) | ((i + 2) % 251);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!;
  }
  return out;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(probe: () => boolean | Promise<boolean>, ms: number, message: string): Promise<void> {
  const end = Date.now() + ms;
  while (!(await probe())) {
    if (Date.now() > end) throw new Error(message);
    await sleep(100);
  }
}
async function host<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${ORIGIN}/harness/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  check(response.ok, `host ${path} answered ${response.status}`);
  return (await response.json()) as T;
}
const sign = async (name: string) => (await host<{ url: string }>('sign', { name })).url;

const native = requireOptionalNativeModule<AndroidUploadModule>('PortavaBackgroundUpload');
const run = Date.now().toString(36);
let file = '';

function session(job: string) {
  let current = true;
  let recheck = () => {};
  const lifetime: UploadLifetime = createUploadLifetime(
    { ownerId: 'device-harness', sessionId: job, isCurrent: () => current, invalidate: () => { current = false; } },
    (observer) => { recheck = observer; return () => {}; },
    `${run}_${job}`,
  );
  return { lifetime, replace: () => { current = false; recheck(); } };
}
async function transport(lifetime: UploadLifetime): Promise<FsLike> {
  const fs = await loadExpoFs(lifetime);
  check(fs, 'loadExpoFs returned null: the native module did not load');
  return fs;
}
/** Start one PUT of the first part; resolves to the bridge's outcome and never rejects. */
async function start(fs: FsLike, name: string, length = PART) {
  const url = await sign(name);
  const uri = `${fs.cacheDirectory}${name}.bin`;
  const body = length === CANCEL_SIZE
    ? cycleBase64().repeat(CANCEL_SIZE / CYCLE_BYTES)
    : await fs.readAsStringAsync(file, { encoding: 'base64', position: 0, length });
  await fs.writeAsStringAsync(uri, body, { encoding: 'base64' });
  const state = { sent: 0 };
  const task = fs.createUploadTask(url, uri,
    { httpMethod: 'PUT', uploadType: fs.uploadBinary, sessionType: fs.sessionBackground, headers: { 'Content-Type': 'application/octet-stream' } },
    (p) => { state.sent = p.totalBytesSent; });
  const done = task.uploadAsync().then((r) => ({ status: r?.status ?? 0, error: '' }), (e: unknown) => ({ status: 0, error: String(e) }));
  return { done, state };
}
const verify = (name: string, start: number, length: number) => host<{ matches: boolean; size: number }>('verify', { name, start, length });

const cases: Array<[string, () => Promise<unknown>]> = [
  ['three parts reach Storage with exact bytes', async () => {
    const { lifetime } = session('parts');
    const fs = await transport(lifetime);
    const source = await backgroundFile(file, fs);
    const ranges = [0, 1, 2].map((i) => ({ name: `parts-${run}-${i}`, start: i * PART, end: Math.min(SIZE, (i + 1) * PART) }));
    const parts = await Promise.all(ranges.map(async (r) => ({ url: await sign(r.name), part: source.slice(r.start, r.end) as unknown })));
    const sent = new Map<number, number>();
    const put = backgroundPartTransport(async () => { throw new Error('no API call belongs to this case'); }, fs).putParts;
    check(put, 'putParts is missing');
    const outcomes = await put(parts, 'application/octet-stream', (position, bytes) => { sent.set(position, bytes); });
    check(outcomes.every((o) => 'status' in o && o.status === 200), `outcomes ${JSON.stringify(outcomes)}`);
    for (const [i, r] of ranges.entries()) {
      check(sent.get(i) === r.end - r.start, `progress for part ${i} ended at ${sent.get(i)}`);
      const stored = await verify(r.name, r.start, r.end - r.start);
      check(stored.matches, `stored part ${i} differs (${stored.size} bytes)`);
    }
    lifetime.dispose();
    return { parts: ranges.length, bytes: SIZE };
  }],
  ['an upload URL on another origin is refused', async () => {
    const { lifetime } = session('origin');
    const fs = await transport(lifetime);
    const task = fs.createUploadTask('https://example.invalid/storage/v1/object/upload/sign/b/p?token=t', file,
      { httpMethod: 'PUT', uploadType: fs.uploadBinary, sessionType: fs.sessionBackground, headers: {} });
    const error = await task.uploadAsync().then(() => null, (e: unknown) => e as { code?: string });
    check(error?.code === 'ERR_UPLOAD_START', `expected ERR_UPLOAD_START, got ${JSON.stringify(error)} ${String(error)}`);
    lifetime.dispose();
  }],
  ['cancel from JavaScript stops the transfer and is remembered', async () => {
    const { lifetime } = session('jscancel');
    const name = `slow-jscancel-${run}`;
    const upload = await start(await transport(lifetime), name, CANCEL_SIZE);
    await until(() => upload.state.sent > 0, 15_000, 'no progress event reached JavaScript');
    // Native progress can precede the first byte reaching the proxy.
    const before = await host<{ bytes: number }>('started', { name });
    check(before.bytes > 0 && before.bytes < CANCEL_SIZE, 'no partial request observed before cancellation');
    const sent = upload.state.sent;
    check(sent < CANCEL_SIZE, 'native writer already finished before cancellation');
    lifetime.cancel();
    check((await upload.done).error, 'the cancelled upload resolved');
    await until(() => native!.wasCancelledAsync(lifetime.key), 5_000, 'the cancellation was not stored');
    const after = await host<{ aborted: boolean; complete: boolean; bytes: number; absent: boolean }>('aborted', { name, run });
    check(!after.complete && after.bytes < CANCEL_SIZE, 'the server saw a complete request');
    check(after.aborted, 'no client disconnect observed before the deadline');
    check(after.absent, 'Storage did not confirm that the cancelled object is absent');
    return { sent, size: CANCEL_SIZE, before: before.bytes, after: after.bytes, absent: after.absent };
  }],
  ['a replaced session stops old work and the next owner still uploads', async () => {
    const old = session('old');
    const name = `slow-replaced-${run}`;
    const first = await start(await transport(old.lifetime), name);
    await until(() => first.state.sent > 0, 15_000, 'no progress event reached JavaScript');
    old.replace();
    const next = session('next');
    const nextName = `next-${run}`;
    const second = await start(await transport(next.lifetime), nextName);
    check((await first.done).error, 'the old owner upload resolved');
    const result = await second.done;
    check(result.status === 200, `next owner got ${result.status} ${result.error}`);
    check((await verify(nextName, 0, PART)).matches, 'next owner bytes differ');
    check(!(await native!.wasCancelledAsync(old.lifetime.key)), 'a session change was stored as a user cancellation');
    next.lifetime.dispose();
  }],
  ['tapping Cancel in the notification shade reaches JavaScript', async () => {
    const { lifetime } = session('tap');
    const upload = await start(await transport(lifetime), `slow-tap-${run}`);
    await until(() => upload.state.sent > 0, 15_000, 'no progress event reached JavaScript');
    await host('tap-cancel', {});
    await until(() => lifetime.signal.aborted, 10_000, 'JavaScript never heard about the tap');
    check(lifetime.endedBy() === 'user', `ended by ${String(lifetime.endedBy())}`);
    check((await upload.done).error, 'the cancelled upload resolved');
    check(await native!.wasCancelledAsync(lifetime.key), 'the tap was not stored');
  }],
  ['an upload started in the app finishes after Home', async () => {
    const { lifetime } = session('home');
    const name = `slow-home-${run}`;
    const upload = await start(await transport(lifetime), name);
    await until(() => upload.state.sent > 0, 15_000, 'no progress event reached JavaScript');
    // React Native pauses JS timers (and so fetch) in the background. The driver
    // therefore presses Home after answering, watches Storage accept the object
    // while the app is away, and only then brings the app back.
    const seen: string[] = [];
    const watch = AppState.addEventListener('change', (state) => { seen.push(state); });
    const before = upload.state.sent;
    try {
      await host('home', { name });
      await until(() => AppState.currentState === 'active' && seen.includes('background'), 60_000, 'missing Home and return transitions');
    } finally {
      watch.remove();
    }
    const result = await upload.done;
    check(result.status === 200, `got ${result.status} ${result.error}`);
    // `before` is bytes handed to the socket; adb's tunnel buffers them, so it is reported, not asserted.
    // UploadServiceTest proves that bytes keep leaving the device after Home.
    check((await host<{ background: boolean }>('finished-away', { name })).background, 'Storage did not receive it while the app was away');
    check((await verify(name, 0, PART)).matches, 'stored bytes differ');
    lifetime.dispose();
    return { sentBeforeHome: before };
  }],
];

async function runAll(show: (line: string) => void): Promise<void> {
  let failed = 0;
  try {
    file = `${FileSystem.cacheDirectory}harness-source.bin`;
    await FileSystem.writeAsStringAsync(file, cycleBase64().repeat(SIZE / CYCLE_BYTES), { encoding: FileSystem.EncodingType.Base64 });
  } catch (error) {
    await host('done', { failed: cases.length, setup: String(error) });
    return;
  }
  for (const [name, body] of cases) {
    const began = Date.now();
    let outcome: { ok: boolean; detail?: unknown };
    try { outcome = { ok: true, detail: await body() }; } catch (error) { outcome = { ok: false, detail: String(error) }; failed++; }
    show(`${outcome.ok ? 'PASS' : 'FAIL'} ${name}`);
    await host('result', { name, ms: Date.now() - began, ...outcome });
  }
  await host('done', { failed });
}

// Android can recreate the activity while the same JS runtime and upload
// job IDs survive. Reattach the view without issuing a second set of PUTs.
let started = false;
let progress = ['running'];
let renderProgress: ((lines: string[]) => void) | undefined;

function DeviceHarness() {
  const [lines, setLines] = useState(progress);
  useEffect(() => {
    renderProgress = setLines;
    setLines(progress);
    if (!started) {
      started = true;
      void runAll(line => {
        progress = [...progress, line];
        renderProgress?.(progress);
      });
    }
    return () => { if (renderProgress === setLines) renderProgress = undefined; };
  }, []);
  return <View style={{ flex: 1, padding: 48, backgroundColor: 'white' }}>{lines.map((line) => <Text key={line}>{line}</Text>)}</View>;
}
registerRootComponent(DeviceHarness);
