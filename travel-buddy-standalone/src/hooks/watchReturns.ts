/**
 * Coming back from Settings, where the traveler may just have withdrawn their location: the position the pages
 * still hold must not go to the server once more. What reads again on a return, or on a timer, and sends a
 * position goes through here.
 *
 * From the moment the app leaves until the permission is known again, the way is shut. Granted: it opens at once.
 * Otherwise it opens when LocationContext has taken the position away. No answer: it stays shut, and the next
 * tick, focus or return asks anew.
 */
import { AppState } from 'react-native';
import { permissionNow, positionGoneFor } from './positionHeld.ts';

/** How long the phone gets to say whether the permission stands. */
const ANSWER_MS = 3_000;
/** How long LocationContext gets to take a withdrawn position away, and how often that is looked at. */
const WITHDRAWAL_MS = 1_000;
const LOOKS = 5;
/** A page's own copy of the position goes a render or two after LocationContext's. */
const COPIES_GONE_MS = 100;

export interface ReturnWatch {
  /** Whether a position may be sent now. If not, `read` runs as soon as it may. */
  ready: () => boolean;
  /** The same for a timer, which also rests while the app is not in front. */
  tick: () => boolean;
  stop: () => void;
}

/**
 * Calls `read` once for each return from the background. `read` looks the position up itself, when it runs.
 * While `carriesPosition` says no, it runs at once.
 */
export function watchReturns(read: () => void, carriesPosition: () => boolean = () => true): ReturnWatch {
  let away = AppState.currentState === 'background';
  let front = !away && AppState.currentState !== 'inactive';
  let open = !away;
  let asking = false;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Forgets the question that is under way, so that its answer does nothing. */
  const drop = () => { turn += 1; asking = false; clearTimeout(timer); };
  const finish = () => { drop(); open = true; read(); };
  const ask = () => {
    drop();
    asking = true;
    const mine = turn;
    timer = setTimeout(drop, ANSWER_MS);
    void permissionNow().catch(() => 'unavailable').then((permission) => {
      if (mine !== turn) return;
      clearTimeout(timer);
      if (permission === 'granted') { finish(); return; }
      let looks = LOOKS;
      const look = () => {
        looks -= 1;
        if (positionGoneFor() >= COPIES_GONE_MS) finish();
        else if (looks > 0) timer = setTimeout(look, WITHDRAWAL_MS);
        else drop();
      };
      timer = setTimeout(look, WITHDRAWAL_MS);
    });
  };

  const app = AppState.addEventListener('change', (state) => {
    front = state === 'active';
    if (state === 'background') { away = true; open = false; drop(); }
    if (!front || !away) return;
    away = false;
    if (carriesPosition()) ask(); else read();
  });

  const ready = () => {
    if (away) return false;
    if (open || !carriesPosition()) return true;
    if (!asking) ask();
    return false;
  };
  return { ready, tick: () => front && ready(), stop: () => { away = true; drop(); app?.remove(); } };
}
