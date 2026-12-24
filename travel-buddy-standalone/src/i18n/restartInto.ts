/** Carries a restart for a language out, so that nobody loses more than they were told. */
import { storeLanguage } from './languageStore.ts';
import { handOverToNextRun, takeBackFromNextRun } from './ownRestart.ts';
import { restartApp, setNativeDirection } from './phone.ts';
import type { LanguagePlan, StoredLanguage } from './startPlan.ts';

/** Far longer than this run lives once the phone has begun to restart it. */
const RESTART_MS = 5_000;

/**
 * 'signsOut': the login lives only in this run and could not be handed on. 'notNow': `now` said no.
 * 'notSaved': the choice could not be stored. After these three nothing has changed.
 * 'restartFailed': the language is stored and shows at the next start. After a restart there is nobody left to tell.
 */
export type NoRestart = 'signsOut' | 'notNow' | 'notSaved' | 'restartFailed';

export async function restartInto(
  { remember, setDirection }: Pick<LanguagePlan, 'setDirection'> & { remember: StoredLanguage },
  { seen = true, loginMayEnd = false, now = () => true }: { seen?: boolean; loginMayEnd?: boolean; now?: () => boolean } = {},
): Promise<NoRestart> {
  const { note, complete } = await handOverToNextRun(seen);
  const refusal = !complete && !loginMayEnd ? 'signsOut' : !now() ? 'notNow' : !storeLanguage({ ...remember, note }) ? 'notSaved' : null;
  if (!refusal) {
    if (setDirection) setNativeDirection(setDirection);
    try {
      await restartApp();
      await new Promise((resolve) => { setTimeout(resolve, RESTART_MS); });
    } catch { /* told below */ }
  }
  await takeBackFromNextRun();
  return refusal ?? 'restartFailed';
}
