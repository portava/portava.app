/**
 * Saves one change of the location settings and says what the server has afterwards.
 *
 * When no clear answer comes, the change may or may not be stored. For a setting that decides who sees the person, going
 * back to the old position would then be a guess, and "You're invisible" could be untrue. So the server is asked again.
 */
import { answerWithin, READ_ANSWER_MS } from '../lib/answerWithin.ts';
import { getMyLocationPrivacy, showMyLocationAgain, updateMyLocationPrivacy, type CrewShareInView, type LocationPrivacy } from './map.ts';

export interface LocationPrivacyChange {
  /** What to show now. Null: nobody could find out what is stored. */
  prefs: LocationPrivacy | null;
  /** 'unconfirmed': no clear answer, and `prefs` is what the server had when it was asked again, or could not say. */
  outcome: 'saved' | 'refused' | 'unconfirmed';
  /** With 'refused': why, in the server's words, when it said so. */
  message?: string;
  /** Trip crew shares that are in view again; null when that is not known; undefined when this change says nothing about it. */
  shares?: CrewShareInView[] | null;
}

const DECIDES_WHO_SEES: ReadonlyArray<keyof LocationPrivacy> = ['sharingPaused', 'locationMode', 'discoveryVisibility', 'pulseVisibility', 'trustedCircleShare', 'hotelBlurEnabled'];
export const hidesFromCrew = (p: LocationPrivacy): boolean => p.sharingPaused || p.locationMode === 'off';

export async function changeLocationPrivacy(previous: LocationPrivacy, patch: Partial<LocationPrivacy>): Promise<LocationPrivacyChange> {
  const next = { ...previous, ...patch };
  const again = hidesFromCrew(previous) && !hidesFromCrew(next) ? await showMyLocationAgain(patch) : null;
  // showMyLocationAgain names no shares (null) when it did not hear whether the change was made.
  const answer = again ? again.saved || (again.shares === null ? null : false) : await updateMyLocationPrivacy(patch);
  const message = answer && typeof answer === 'object' ? answer.refused : undefined, saved = answer && typeof answer === 'object' ? false : answer;
  const shares = again ? again.shares : saved === true && hidesFromCrew(next) ? [] : undefined;
  if (saved === true) return { prefs: next, outcome: 'saved', shares };
  if (saved === false || !DECIDES_WHO_SEES.some(key => key in patch)) return { prefs: previous, outcome: 'refused', shares, ...(message ? { message } : {}) };

  const stored = await answerWithin(READ_ANSWER_MS, () => getMyLocationPrivacy(), null);
  if (!stored) return { prefs: null, outcome: 'unconfirmed', shares };
  const made = (Object.keys(patch) as Array<keyof LocationPrivacy>).every(key => stored[key] === patch[key]);
  return { prefs: stored, outcome: made ? 'saved' : 'unconfirmed', shares: made && hidesFromCrew(stored) ? [] : shares };
}
