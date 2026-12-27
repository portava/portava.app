import { useEffect } from 'react';
import { Platform, AppState } from 'react-native';
import { runE0Migration } from '../lib/e0Migration.ts';
import { initCryptoIdentity, onKeyPackageConsumed } from '../lib/cryptoIdentity.ts';
import { askUntilRead } from '../lib/askUntilRead.ts';
import { useSession } from '../context/SessionContext.tsx';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';
import { supabase } from '../lib/supabase.ts';
/** `unreached`: the server gave no answer of its own, so another try can work. */
async function apiRequest(owner: MessagingOwnerRequest, method: 'GET' | 'POST' | 'PUT', path: string, body?: object): Promise<{ data?: unknown; error?: unknown; unreached?: boolean }> {
  try {
    const response = await fetchOwnedApi(`/api${path}`, { owner, method, body });
    const data: unknown = await response.json();
    return response.ok ? { data } : { error: 'Crypto registration was refused.', unreached: response.status >= 500 };
  } catch { return { error: 'Crypto registration was interrupted.', unreached: true }; }
}
export function useCryptoInit(): void {
  const { userId } = useSession();
  useEffect(() => { void runE0Migration().catch(() => {}); }, []);
  useEffect(() => {
    if (!userId || Platform.OS === 'web') return;
    let active = true;
    let captured: MessagingOwnerRequest | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<void> | null = null;
    let completedSession: string | null = null;
    let rerun = false;
    let refillGeneration = 0;
    let stopWaiting = () => {};
    let waited = false;
    const start = () => {
      if (!active) return;
      if (running) { rerun = true; return; }
      const owner = captureMessagingOwnerRequest();
      if (!owner || owner.ownerId !== userId || owner.sessionId === completedSession) return;
      captured?.invalidate(); captured = owner;
      stopWaiting();
      const generation = refillGeneration;
      let unreached = false;
      const ask = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: object) => {
        const answer = await apiRequest(owner, method, path, body);
        unreached ||= answer.unreached === true;
        return answer;
      };
      running = initCryptoIdentity({ owner,
        apiGet: (path) => ask('GET', path),
        apiPost: (path, body) => ask('POST', path, body),
        apiPut: (path, body) => ask('PUT', path, body),
      }).then(() => { if (owner.isCurrent() && generation === refillGeneration) completedSession = owner.sessionId; })
        .catch(() => { if (active && unreached && !waited) { waited = true; waitForServer(); } })
        .finally(() => { running = null; if (rerun && active) { rerun = false; clearTimeout(timer); timer = setTimeout(start, 0); } });
    };
    // The server can have registered this phone although its answer was lost, and another request would register it
    // twice. So a read waits for the server, and then it is tried once more; after that, at the next return to the app.
    const waitForServer = () => { let over = false; // each wait has its own: a read answered after its wait has ended starts nothing
      const stop = askUntilRead(async () => { const owner = captureMessagingOwnerRequest();
        if (!owner || owner.ownerId !== userId || (await apiRequest(owner, 'GET', '/me/crypto-devices')).unreached || over) return over;
        over = true; clearTimeout(timer); timer = setTimeout(start, 0); return true; });
      stopWaiting = () => { over = true; stop(); };
    };
    const refill = onKeyPackageConsumed(() => { refillGeneration += 1; completedSession = null; clearTimeout(timer); timer = setTimeout(start, 0); });
    start();
    // Never await auth calls inside the SDK auth callback.
    const auth = supabase.auth.onAuthStateChange(() => { waited = false; clearTimeout(timer); timer = setTimeout(start, 0); });
    const app = AppState.addEventListener('change', (state) => { if (state === 'active') { waited = false; start(); } });
    return () => { refill(); active = false; stopWaiting(); captured?.invalidate(); clearTimeout(timer); auth.data.subscription.unsubscribe(); app.remove(); };
  }, [userId]);
}
