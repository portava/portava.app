/**
 * The login that the phone keeps while the app shows nobody signed in. There are three answers, and only one of them
 * means that a login has ended: 'none' is saved; one is kept but cannot be used, as after a start without network; or
 * the phone does not say, because it is locked ('unreadable').
 */
import { loginUnderWay } from './signInPersistence.ts';
import { supabase } from './supabase.ts';

/** The client's own parts: it has no public way to read its login once more. SessionContext.appRestart turns red without them. */
type ClientParts = {
  storage: { look(key: string): Promise<{ value: string | null; readable: boolean }> };
  storageKey: string;
  lockAcquireTimeout: number;
  _acquireLock(limit: number, work: () => Promise<void>): Promise<void>;
  _recoverAndRefresh(): Promise<void>;
};

/** 'unknown': this client does not let its store be asked. */
export type SavedLogin = 'none' | 'unreadable' | 'unknown' | { userId: string | null };

export async function savedLogin(): Promise<SavedLogin> {
  try {
    const { storage, storageKey } = supabase.auth as unknown as Partial<ClientParts>;
    if (!storage || !storageKey) return 'unknown';
    const { value, readable } = await storage.look(storageKey);
    if (!value) return readable ? 'none' : 'unreadable';
    const id: unknown = JSON.parse(value)?.user?.id;
    return { userId: typeof id === 'string' && id ? id : null };
  } catch { return 'unreadable'; }
}

/**
 * The client reads its login at the start only. When the phone did not give it then, this reads it again and tells
 * everybody who listens, as the client itself does on the web when its page comes back to the front.
 */
export async function readLoginAgain(nobodyYet: () => boolean): Promise<void> {
  try {
    await supabase.auth.getSession(); // the first read is through
    const client = supabase.auth as unknown as ClientParts;
    await client._acquireLock(client.lockAcquireTimeout, async () => {
      if (nobodyYet() && !loginUnderWay()) await client._recoverAndRefresh();
    });
  } catch { /* the next return to the front tries again */ }
}
