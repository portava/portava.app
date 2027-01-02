/**
 * Whose things may still be on this phone. A login can end without the app hearing of it: one that was not to be
 * remembered is gone as soon as the app is ended. What it had set to ring, its open share starts, its unsent messages
 * and the conversations it kept for offline reading would stay, and its route check-ins, which name no account, would go to whoever signs in next. So the app keeps the id of every account
 * that signed in here (no token, no secret) until its things have been cleared, the latest login last.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { clearTelegraphOutboxForOwner } from '../features/telegraph/outbox/runtime.ts'; import { forgetUnsentCity } from '../hooks/activeLocation.unsent.ts';
import { forgetShareStarts } from '../services/safeReturnShareReceipt.ts';
import { dropAlertsOfEndedLogin } from './endedLoginAlerts.ts';

export const LOGINS_KEY = '@travel_buddy/logins_to_clear_v1';

// Every change of the list, and every clearing of what names no account, in turn. Nothing slow belongs in here: the
// next login waits for it.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(step: () => Promise<T>): Promise<T> {
  const result = queue.then(step);
  queue = result.catch(() => {});
  return result;
}

async function listed(): Promise<string[]> {
  const raw = await AsyncStorage.getItem(LOGINS_KEY);
  try {
    const ids: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && !!id) : [];
  } catch { return []; }
}
const write = (ids: string[]) => (ids.length ? AsyncStorage.setItem(LOGINS_KEY, JSON.stringify(ids)) : AsyncStorage.removeItem(LOGINS_KEY));

/**
 * `uid` is signed in and waits for this. What names no account is cleared unless it is its own: `before` is the account
 * that was here until now, when that is known, otherwise the latest login counts. `atStart`: the app has just started
 * with this login, so with nobody listed there is nobody to take over from. Answers whether it was somebody else's.
 */
export function beginLogin(uid: string, before: string | null, atStart: boolean, clearUnnamed: () => Promise<unknown>): Promise<boolean> {
  return inOrder(async () => {
    const ids = await listed().catch((): string[] => []);
    const owner = before ?? ids.at(-1) ?? null;
    const others = owner !== uid && (owner !== null || !atStart);
    if (others) await clearUnnamed().catch(() => {});
    if (ids.at(-1) !== uid) await write([...ids.filter(id => id !== uid), uid]).catch(() => {});
    return others;
  });
}

const running = new Set<string>();
async function clear(id: string, signedIn: () => string | null, unnamed: boolean): Promise<void> {
  if (running.has(id)) return;
  running.add(id);
  try {
    const done = await Promise.all([forgetShareStarts(id), dropAlertsOfEndedLogin(id, unnamed), clearTelegraphOutboxForOwner(id), forgetUnsentCity(id)]); // the last two: its unsent messages and offline conversations, and a city that the server did not hear
    // Only what is cleared leaves the list, and never an account that is back meanwhile.
    if (!done.includes(false)) await inOrder(async () => { if (signedIn() !== id) await write((await listed()).filter(other => other !== id)); });
  } catch { /* it stays listed: the next start or return to the front tries again */ } finally { running.delete(id); }
}

/** Clears for every login but the present one. `named`: one that is known to have ended. `unnamed`: also the notices that name no account. */
export async function clearEndedLogins(signedIn: () => string | null, named: string | null, unnamed: boolean): Promise<void> {
  const ids = new Set(await inOrder(listed).catch((): string[] => []));
  if (named) ids.add(named);
  await Promise.all([...ids].filter(id => id !== signedIn()).map(id => clear(id, signedIn, unnamed)));
}

/** Nobody is signed in and the phone keeps no login: whatever is left belongs to logins that have ended. */
export async function clearForNobody(signedIn: () => string | null, named: string | null, clearUnnamed: () => Promise<unknown>): Promise<void> {
  await inOrder(async () => { if (!signedIn()) await clearUnnamed(); });
  if (!signedIn()) await clearEndedLogins(signedIn, named, true);
}
