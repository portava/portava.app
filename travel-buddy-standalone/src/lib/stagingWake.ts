import { requestDeadline } from './requestDeadline.ts';

const STAGING_API = 'https://rumazi-staging.onrender.com';
const SLEEP_MS = 15 * 60 * 1000;
const WAKE_MS = 105_000;
let pending: Promise<void> | undefined;
let lastActive = 0;

// One request on launch or after a long absence. No background keep-alives.
// A failed probe never blocks entry to the app or substitutes for real data.
export function wakeStagingApi(): Promise<void> | undefined {
  if (process.env.EXPO_PUBLIC_API_BASE_URL !== STAGING_API) return;
  const now = Date.now();
  const idle = now - lastActive;
  lastActive = now;
  if (pending || idle < SLEEP_MS) return pending;
  const budget = requestDeadline(WAKE_MS);
  pending = budget.wait(async () => {
    const response = await fetch(STAGING_API + '/api/healthz', {
      method: 'GET', headers: { Accept: 'application/json' }, signal: budget.signal,
    });
    if (!response.ok || (await response.json() as { status?: unknown }).status !== 'ok') throw new Error('Staging unavailable');
  }).catch(() => { lastActive = 0; }).finally(() => {
    budget.dispose();
    pending = undefined;
  });
  return pending;
}

// Only the shared cold start is outside the normal 15 s place deadline.
// Cancelling a screen must not cancel the warm-up for the rest of the app.
export function stagingStartup(signal?: AbortSignal): Promise<void> | undefined {
  const ready = wakeStagingApi();
  if (!ready || !signal || signal.aborted) return signal?.aborted ? undefined : ready;
  return new Promise<void>(resolve => {
    const finish = () => { signal.removeEventListener('abort', finish); resolve(); };
    signal.addEventListener('abort', finish, { once: true });
    void ready.then(finish);
  });
}
