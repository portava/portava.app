/**
 * Tells the server which language a person reads the app in (profiles.default_language), for the texts it writes when
 * nobody is asking: notifications and e-mails. Not `preferred_language`: that is the language posts and messages are
 * translated into (LanguagePreferenceContext).
 *
 * An account can be used on several devices, so each start reads what the profile says and writes only when that is
 * another language: the notices come in the language of the device that was started last. A failure stays silent and
 * is tried again at the next start.
 */
import { appLocale } from '../i18n/index.ts';
import { captureMessagingLogin } from './messagingOwnerRequest.ts';
import { onObservedLoginChange } from './observedOwnerSnapshot.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

const onItsWay = new Set<string>();

/** `settled`: the logins whose profile is known to say this language. */
async function storeAppLanguage(settled: Set<string>): Promise<void> {
  // The login that this is for. Its requests end when somebody else signs in, and never carry another token.
  const owner = captureMessagingLogin();
  if (!owner || settled.has(owner.sessionId) || onItsWay.has(owner.sessionId)) return;
  const language = appLocale();
  /** Only the profile that comes back proves anything. A refusal has none. */
  const inProfile = async (change?: object): Promise<unknown> => {
    const answer = await fetchOwnedApi('/api/me/profile', { owner, ...(change ? { method: 'PATCH', body: change } : null) });
    const profile = await answer.json() as { id?: unknown; defaultLanguage?: unknown };
    if (!answer.ok || profile.id !== owner.ownerId) throw new Error('no profile');
    return profile.defaultLanguage;
  };
  onItsWay.add(owner.sessionId);
  try {
    if (await inProfile() === language || await inProfile({ defaultLanguage: language }) === language) settled.add(owner.sessionId);
  } catch { /* the next start tries again */ } finally {
    onItsWay.delete(owner.sessionId);
  }
}

/** For the root of the app, once somebody is signed in. Returns the way to stop it. */
export function keepAppLanguageInProfile(): () => void {
  const settled = new Set<string>();
  const store = () => { void storeAppLanguage(settled); };
  store();
  return onObservedLoginChange(store); // the login may be known a moment later than the account
}
