/**
 * Tells the server which language a person reads the app in (profiles.default_language), for the texts it writes when
 * nobody is asking: notifications and e-mails. Not `preferred_language`: that is the language posts and messages are
 * translated into (LanguagePreferenceContext).
 *
 * Written once for each account on this phone, and again when the language is another one. A failure stays silent and
 * is tried again at the next start.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { appLocale } from '../i18n/index.ts';
import { captureMessagingLogin } from './messagingOwnerRequest.ts';
import { onObservedLoginChange } from './observedOwnerSnapshot.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

const storedKey = (userId: string) => `@travel_buddy/app_language_v1:${userId}`;
const onItsWay = new Set<string>();

async function storeAppLanguage(): Promise<void> {
  // The login that this is for. Its request ends when somebody else signs in, and never carries another token.
  const owner = captureMessagingLogin();
  if (!owner || onItsWay.has(owner.sessionId)) return;
  const language = appLocale();
  onItsWay.add(owner.sessionId);
  try {
    if (await AsyncStorage.getItem(storedKey(owner.ownerId)) === language) return;
    const answer = await fetchOwnedApi('/api/me/profile', { owner, method: 'PATCH', body: { defaultLanguage: language } });
    // Only the profile that comes back proves it. A refusal has none.
    const profile = await answer.json() as { id?: unknown; defaultLanguage?: unknown };
    if (profile.id === owner.ownerId && profile.defaultLanguage === language) await AsyncStorage.setItem(storedKey(owner.ownerId), language);
  } catch { /* the next start tries again */ } finally {
    onItsWay.delete(owner.sessionId);
  }
}

/** For the root of the app, once somebody is signed in. Returns the way to stop it. */
export function keepAppLanguageInProfile(): () => void {
  const store = () => { void storeAppLanguage(); };
  store();
  return onObservedLoginChange(store); // the login may be known a moment later than the account
}
