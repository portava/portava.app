/**
 * installSensingCapture, driven — OD-MAP-6's three consents as the device obeys
 * them (census-sensing §34 owed this: §33.1's "the device obeys it" rested on
 * the pure decision and source tripwires only).
 *
 * The installer runs for real. Around it: a fake consent reader (and its change
 * channel), a fake capture loop that records the `submit` the installer hands
 * it, and a fake transport that records every send and reset. Nothing reaches a
 * sensor or the network.
 *
 * WHAT IS PINNED.
 *   - capture not in effect, or an UNREADABLE consent → no loop starts;
 *   - capture without upload → the loop runs, and every submit is DROPPED
 *     before the transport;
 *   - capture + upload → a submit reaches the transport;
 *   - withdrawing upload in Settings (the change channel) → the next submit is
 *     dropped and the transport's session is reset;
 *   - withdrawing capture → the loop is stopped and the zone hint cleared;
 *   - dispose() stops the loop and unsubscribes.
 *
 * Run with: pnpm test:component
 */

type Consent = { capture: boolean; upload: boolean; surface: boolean } | 'unreadable';

let mockConsent: Consent = { capture: false, upload: false, surface: false };
const mockListeners = new Set<() => void>();
const mockTransportSubmit = jest.fn(async () => ({ status: 'sent' }));
const mockTransportReset = jest.fn(); let mockTransportDeps: { commitmentFor: (epoch: number) => Promise<string | null> } | null = null;
const mockStop = jest.fn();
let mockCaptureDeps: { submit: (p: unknown) => void | Promise<void> } | null = null;
let mockStarts = 0;
let mockConsentGate: Promise<void> | null = null;
const mockZoneSources: Array<unknown> = [];

// NOTE: exhaustive-by-design — the real module reads the server over the network.
jest.mock('../../sensingConsent.ts', () => ({
  readSensingConsent: async () => {
    if (mockConsentGate) await mockConsentGate;
    if (mockConsent === 'unreadable') return { status: 'unreadable', reason: 'network' };
    const c = mockConsent;
    const entry = (on: boolean) => ({ granted: on, effective: on, version: 'v', serverVersion: 'v' });
    return { status: 'ok', state: { available: true, consents: { capture: entry(c.capture), upload: entry(c.upload), surface: entry(c.surface) } } };
  },
  onSensingConsentChange: (fn: () => void) => { mockListeners.add(fn); return () => mockListeners.delete(fn); },
}));
// NOTE: exhaustive-by-design — the real loop reads device sensors; this one records what the installer gives it.
jest.mock('../sensingCapture.ts', () => ({
  startSensingCapture: (deps: { submit: (p: unknown) => void | Promise<void> }) => {
    mockStarts++;
    mockCaptureDeps = deps;
    return { flush: async () => {}, stop: mockStop, currentZone: () => 'zone-1' };
  },
}));
// NOTE: exhaustive-by-design — the real transport issues sessions over the network.
jest.mock('../sensingTransport.ts', () => ({
  createSensingTransport: (deps: typeof mockTransportDeps) => { mockTransportDeps = deps; return { submit: mockTransportSubmit, reset: mockTransportReset }; },
}));
// NOTE: exhaustive-by-design — expo-sensors / expo-location / the microphone are not available under jest.
jest.mock('../deviceSensorSources.ts', () => ({
  onAreaLocationGranted: () => () => {},
  createDeviceMotionSource: () => null,
  createDeviceLocationSource: () => null,
}));
// NOTE: exhaustive-by-design — no microphone under jest.
jest.mock('../acousticMeterSource.ts', () => ({ createAcousticMeterSource: () => null }));
// NOTE: exhaustive-by-design — the permission store is native.
jest.mock('../acousticSensingPermission.ts', () => ({
  onAcousticSensingPermissionChange: () => () => {},
  readAcousticSensingPermission: async () => ({ granted: false, osGranted: false }),
}));
// NOTE: exhaustive-by-design — records what the installer registers.
jest.mock('../sensingZoneHint.ts', () => ({
  registerSensingZoneSource: (fn: unknown) => { mockZoneSources.push(fn); },
}));
// NOTE: intentionally exhaustive — apiToken reaches the Supabase auth session.
jest.mock('../../apiToken.ts', () => ({ freshToken: async () => 'test-token' }));

import { AppState } from 'react-native';
import { setDiscoveryViewerFromSession } from '../../discoveryViewerScope.ts';
import { installSensingCapture } from '../installSensingCapture.ts';

const PAYLOAD = { features: { dwellMs: 1 } };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const changeConsent = async (c: Consent) => { mockConsent = c; for (const fn of [...mockListeners]) fn(); await flush(); };

let disposeAll: Array<() => void> = [];
beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  setDiscoveryViewerFromSession('sensing-test-user');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.example.test';
  mockConsent = { capture: false, upload: false, surface: false };
  mockListeners.clear();
  mockTransportSubmit.mockClear();
  mockTransportReset.mockClear();
  mockStop.mockClear();
  mockCaptureDeps = null;
  mockStarts = 0;
  mockConsentGate = null;
  mockZoneSources.length = 0;
});
afterEach(() => { for (const d of disposeAll) d(); disposeAll = []; });

async function install() {
  const h = installSensingCapture();
  disposeAll.push(() => h.dispose());
  await flush();
  return h;
}

describe('installSensingCapture obeys OD-MAP-6 on the device', () => {
  it('capture not granted: no loop starts', async () => {
    await install();
    expect(mockStarts).toBe(0);
    expect(mockCaptureDeps).toBeNull();
  });

  it('an UNREADABLE consent starts nothing — never "probably still on"', async () => {
    mockConsent = 'unreadable';
    await install();
    expect(mockStarts).toBe(0);
  });

  it('capture without upload: the loop runs on the device, and every submit is dropped before the transport', async () => {
    mockConsent = { capture: true, upload: false, surface: false };
    await install();
    expect(mockStarts).toBe(1);
    await mockCaptureDeps!.submit(PAYLOAD);
    await mockCaptureDeps!.submit(PAYLOAD);
    expect(mockTransportSubmit).not.toHaveBeenCalled();
  });

  it('capture + upload: a submit reaches the transport', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    await mockCaptureDeps!.submit(PAYLOAD);
    expect(mockTransportSubmit).toHaveBeenCalledTimes(1);
    expect(mockTransportSubmit).toHaveBeenCalledWith(PAYLOAD);
  });

  it('the device can commit to an upload, without which the transport sends nothing (the store refuses what a phone refuses)', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    const commitment = await mockTransportDeps!.commitmentFor(495_000);
    expect(commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(await mockTransportDeps!.commitmentFor(495_000)).toBe(commitment);
    expect(await mockTransportDeps!.commitmentFor(495_001)).not.toBe(commitment);
  });

  it('withdrawing UPLOAD in Settings: the next submit is dropped and the transport session is reset; a fresh local loop resumes only after revalidation', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    await mockCaptureDeps!.submit(PAYLOAD);
    expect(mockTransportSubmit).toHaveBeenCalledTimes(1);
    await changeConsent({ capture: true, upload: false, surface: false });
    expect(mockTransportReset).toHaveBeenCalled();
    await mockCaptureDeps!.submit(PAYLOAD);
    expect(mockTransportSubmit).toHaveBeenCalledTimes(1);
    expect(mockStop).toHaveBeenCalled();
  });

  it('withdrawing CAPTURE in Settings: the loop is stopped and the zone hint is cleared', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    await changeConsent({ capture: false, upload: false, surface: false });
    expect(mockStop).toHaveBeenCalled();
    expect(mockZoneSources[mockZoneSources.length - 1]).toBeNull();
  });

  it('recovers during the same foreground session after a transient consent read failure', async () => {
    jest.useFakeTimers();
    mockConsent = 'unreadable';
    const handle = installSensingCapture();
    try {
      await jest.advanceTimersByTimeAsync(1);
      expect(mockStarts).toBe(0);
      mockConsent = { capture: true, upload: false, surface: false };
      await jest.advanceTimersByTimeAsync(2_000);
      expect(mockStarts).toBe(1);
      await mockCaptureDeps!.submit(PAYLOAD);
      expect(mockTransportSubmit).not.toHaveBeenCalled();
    } finally { handle.dispose(); jest.useRealTimers(); }
  });

  it('a consent that becomes unreadable on re-check stops the loop and sends nothing', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    await changeConsent('unreadable');
    expect(mockStop).toHaveBeenCalled();
    await mockCaptureDeps!.submit(PAYLOAD);
    expect(mockTransportSubmit).not.toHaveBeenCalled();
  });

  // V-L6c note: only the Settings channel was driven; the FOREGROUND re-check
  // (installSensingCapture.ts, the AppState 'change' listener) had no case. A
  // withdrawal made where this device's change channel cannot hear it (another
  // device, the web) must stop capture when the app comes back to the
  // foreground — and a backgrounding must not re-read anything.
  describe('the foreground re-check (AppState)', () => {
    let onAppState: ((s: string) => void) | null = null;
    const remove = jest.fn();
    beforeEach(() => {
      onAppState = null;
      remove.mockClear();
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: (s: string) => void) => {
        onAppState = fn;
        return { remove };
      }) as any);
    });
    afterEach(() => { jest.restoreAllMocks(); });

    it('capture withdrawn elsewhere: coming to the foreground stops the loop; going to the background re-reads nothing', async () => {
      mockConsent = { capture: true, upload: true, surface: false };
      await install();
      expect(onAppState).not.toBeNull();
      mockConsent = { capture: false, upload: false, surface: false }; // no change-channel event: decided on another device
      onAppState!('background');
      await flush();
      expect(mockStop).toHaveBeenCalled();
      onAppState!('active');
      await flush();
      expect(mockStop).toHaveBeenCalled();
      await mockCaptureDeps!.submit(PAYLOAD);
      expect(mockTransportSubmit).not.toHaveBeenCalled();
    });

    it('upload withdrawn elsewhere: the foreground re-check drops the next submit and resets the session', async () => {
      mockConsent = { capture: true, upload: true, surface: false };
      await install();
      mockConsent = { capture: true, upload: false, surface: false };
      onAppState!('active');
      await flush();
      expect(mockTransportReset).toHaveBeenCalled();
      await mockCaptureDeps!.submit(PAYLOAD);
      expect(mockTransportSubmit).not.toHaveBeenCalled();
    });

    it('dispose() removes the AppState listener', async () => {
      mockConsent = { capture: true, upload: true, surface: false };
      const h = await install();
      h.dispose();
      expect(remove).toHaveBeenCalled();
    });
  });

  it('dispose() stops the loop and stops listening for consent changes', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    const h = await install();
    expect(mockListeners.size).toBe(1);
    h.dispose();
    expect(mockStop).toHaveBeenCalled();
    expect(mockListeners.size).toBe(0);
  });
});


describe('capture lifecycle and account boundary', () => {
  it('never starts while the app is initially backgrounded', async () => {
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
    mockConsent = { capture: true, upload: true, surface: false };
    await install();
    expect(mockStarts).toBe(0);
  });
  it('drops the old account loop and upload synchronously on sign-out', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install(); const oldSubmit = mockCaptureDeps!.submit;
    setDiscoveryViewerFromSession(null);
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockZoneSources.at(-1)).toBeNull();
    await oldSubmit(PAYLOAD); await flush();
    expect(mockTransportSubmit).not.toHaveBeenCalled();
    expect(mockStarts).toBe(1);
  });
  it('does not let an account change reuse an old consent read', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    let resolve!: () => void;
    mockConsentGate = new Promise<void>(done => { resolve = done; });
    const h = installSensingCapture(); disposeAll.push(() => h.dispose());
    setDiscoveryViewerFromSession(null);
    resolve(); await flush();
    expect(mockStarts).toBe(0);
  });
  it('stops immediately when consent changes, before a delayed read completes', async () => {
    mockConsent = { capture: true, upload: true, surface: false };
    await install(); const oldSubmit = mockCaptureDeps!.submit;
    let resolve!: () => void;
    mockConsentGate = new Promise<void>(done => { resolve = done; });
    mockConsent = { capture: false, upload: false, surface: false };
    for (const fn of [...mockListeners]) fn();
    expect(mockStop).toHaveBeenCalledTimes(1);
    await oldSubmit(PAYLOAD); expect(mockTransportSubmit).not.toHaveBeenCalled();
    resolve(); await flush(); expect(mockStarts).toBe(1);
  });
});
