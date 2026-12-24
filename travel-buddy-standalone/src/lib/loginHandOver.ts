/**
 * Carries a login that lives only in memory ("Remember me" was not ticked) over a restart that the app makes itself.
 *
 * Without the tick a login ends when the app is closed, and that stays so: it is written right before the restart,
 * under the phone's own encryption like a remembered login (in a browser into the memory of this one tab), and the
 * next start deletes it before it looks at it. It counts only in the run that this very restart began, and only for
 * seconds. If the phone stops the app in between, the next start deletes it unused.
 */
import { Platform } from 'react-native';
import { justWritten, restartThatBeganThisRun } from '../i18n/ownRestart.ts';
import { deleteSecure, getSecure, setSecure } from './secureStore.ts';

const NAME = 'portava.login_over_restart';

/** What the auth client stores: the login under each of its keys. */
type Login = [key: string, value: string][];

const tab = () => window.sessionStorage;
const read = async (): Promise<string | null> => (Platform.OS === 'web' ? tab().getItem(NAME) : getSecure(NAME));
const write = async (text: string): Promise<void> => (Platform.OS === 'web' ? tab().setItem(NAME, text) : setSecure(NAME, text));

export async function dropLoginHandOver(): Promise<void> {
  if (Platform.OS === 'web') tab().removeItem(NAME); else await deleteSecure(NAME);
}

/** False when the phone did not keep it. */
export async function handLoginOver(restart: string, login: Login): Promise<boolean> {
  const text = JSON.stringify({ restart, at: Date.now(), login });
  try {
    await write(text);
    if (await read() === text) return true;
  } catch { /* half of it may be there */ }
  await dropLoginHandOver().catch(() => {});
  return false;
}

/** Once, when a run begins. Whatever is there is gone afterwards; the login comes back only right after our restart. */
export async function takeLoginOver(): Promise<Login> {
  try {
    const text = await read();
    if (text === null) return [];
    await dropLoginHandOver();
    // What cannot be deleted could be used again, so it is not used at all.
    if (await read() !== null) return [];
    const { restart, at, login } = JSON.parse(text) as { restart?: unknown; at?: unknown; login?: unknown };
    return typeof restart === 'string' && restart === restartThatBeganThisRun() && justWritten(at) && Array.isArray(login) ? login as Login : [];
  } catch { return []; }
}
