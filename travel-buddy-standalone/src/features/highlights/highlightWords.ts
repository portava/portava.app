/**
 * What each privacy control and each lifetime of a highlight means, in the reader's language. Which ones there are
 * comes from the server, and one that this version has never heard of keeps the server's own words.
 */
import { appLocale, tr } from '../../i18n/index.ts';
import type { HighlightLifetimeClass, LifetimeClassOption } from './lifetimeApi.ts';
import type { ControlCatalogueEntry, ResurfacingControl } from './privacyControlsApi.ts';

const CONTROL_NOTES: Partial<Record<ResurfacingControl, string>> = {
  DO_NOT_RESURFACE: tr('stories.noteDontResurface'),
  DO_NOT_INCLUDE_IN_RECAPS: tr('stories.noteOutOfRecaps'),
  KEEP_PRIVATE_FOREVER: tr('stories.notePrivateForever'),
  RETAIN_BUT_DO_NOT_PERSONALIZE: tr('stories.noteNotPersonalised'),
};
/** In English too: the server's notes are written for the people who build it. */
export const controlNote = ({ control, note }: ControlCatalogueEntry): string => CONTROL_NOTES[control] ?? note;

type Words = Pick<LifetimeClassOption, 'example' | 'defaultBehavior'>;
const LIFETIMES: Partial<Record<HighlightLifetimeClass, Words>> = {
  LIVE: { example: tr('stories.lifetimeLiveExample'), defaultBehavior: tr('stories.lifetimeLive') },
  DAY: { example: tr('stories.lifetimeDayExample'), defaultBehavior: tr('stories.lifetimeDay') },
  TRIP: { example: tr('stories.lifetimeTripExample'), defaultBehavior: tr('stories.lifetimeTrip') },
  SEASONAL: { example: tr('stories.lifetimeSeasonalExample'), defaultBehavior: tr('stories.lifetimeSeasonal') },
  PERMANENT: { example: tr('stories.lifetimePermanentExample'), defaultBehavior: tr('stories.lifetimePermanent') },
};
export const lifetimeWords = (option: LifetimeClassOption): Words => (appLocale() === 'en' ? option : LIFETIMES[option.cls] ?? option);
