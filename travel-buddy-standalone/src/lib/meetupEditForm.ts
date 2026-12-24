/**
 * The edit form of a meetup, as data.
 *
 * A meetup can have more than one editor over its life (the creator, then the
 * trip's organizer), so a save must never carry values the person did not
 * touch: they may be older than what the server holds. The form is therefore
 * compared with itself as it stood when it opened, and only the parts that
 * differ are sent.
 *
 * Date, exact time and time of day are ONE part ("when"): startsAt contains the
 * date, so writing one column beside somebody else's change to another would
 * store a moment nobody chose. The age limit is one part for the server as well.
 */
import type { MeetupDetail, TimeBlock, updateMeetup } from '../services/meetups.ts';
import { meetupWallTime, meetupWallUtc } from './meetupTime.ts'; import { fromHHmm } from './dateTime/formatters.ts'; import { lowerLimit, numberProblem, parseTypedInteger, tr } from '../i18n/index.ts';

export type MeetupPatch = Parameters<typeof updateMeetup>[1];

export interface MeetupEditForm {
  title: string;
  location: string;
  description: string;
  /** Local noon of the day: only the day counts. */
  date: Date | null;
  /** Only its hour and minute count, never its day: on some day the phone's clocks may skip that hour. */
  exactTime: Date | null;
  timeBlock: TimeBlock | null;
  ageLimitEnabled: boolean;
  minAge: string;
  maxAge: string;
}

export const MEETUP_EDIT_PARTS = ['title', 'location', 'description', 'when', 'age'] as const;
export type MeetupEditPart = (typeof MEETUP_EDIT_PARTS)[number];

/** The form as it opens on this meetup. A confirmed time moves startsAt and leaves approximateDate behind, so startsAt names the day. */
export function meetupEditForm(m: MeetupDetail): MeetupEditForm {
  const start = meetupWallUtc(m.startsAt);
  const day = meetupWallTime(m.startsAt)?.slice(0, 10) ?? m.approximateDate;
  return {
    title:       m.title,
    location:    m.locationName ?? '',
    description: m.description ?? '',
    date:            day ? new Date(day + 'T12:00:00') : null,
    exactTime:       start && fromHHmm(start.toISOString().slice(11, 16)),
    timeBlock:       start ? null : (m.timeBlock ?? null),
    ageLimitEnabled: m.ageLimitEnabled ?? false,
    minAge:          m.minAge != null ? String(m.minAge) : '',
    maxAge:          m.maxAge != null ? String(m.maxAge) : '',
  };
}

const two = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const clockKey = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const age = (s: string): number | undefined => parseTypedInteger(s) ?? undefined; const minAge = (f: MeetupEditForm) => age(lowerLimit(f.minAge));

/** One comparable value per part: equal keys mean the same thing on screen. */
function partKey(f: MeetupEditForm, part: MeetupEditPart): string {
  switch (part) {
    case 'title':       return f.title.trim();
    case 'location':    return f.location.trim();
    case 'description': return f.description.trim();
    case 'when':
      return [f.date && dayKey(f.date), f.exactTime && clockKey(f.exactTime), !f.exactTime && f.timeBlock].join('|');
    case 'age':
      return f.ageLimitEnabled ? `${minAge(f) ?? ''}-${age(f.maxAge) ?? ''}` : 'off';
  }
}

/** What the person changed since the form opened. An emptied title is not a change: a meetup keeps its name. */
export function changedParts(opened: MeetupEditForm, form: MeetupEditForm): MeetupEditPart[] {
  return MEETUP_EDIT_PARTS.filter((p) =>
    partKey(opened, p) !== partKey(form, p) && !(p === 'title' && !form.title.trim()));
}

/** The parts the person is about to overwrite with something else although the server's value moved since they last saw it. */
export function overwrittenParts(seen: MeetupEditForm, now: MeetupEditForm, form: MeetupEditForm, parts: MeetupEditPart[]): MeetupEditPart[] {
  return parts.filter((p) => partKey(seen, p) !== partKey(now, p) && partKey(now, p) !== partKey(form, p));
}

const PART_FIELDS: Record<MeetupEditPart, (keyof MeetupEditForm)[]> = {
  title: ['title'], location: ['location'], description: ['description'],
  when: ['date', 'exactTime', 'timeBlock'], age: ['ageLimitEnabled', 'minAge', 'maxAge'],
};

/** `opened` with the server's present value for the parts the person has now been shown: from here on, a change is measured against that. */
export function afterShowing(opened: MeetupEditForm, now: MeetupEditForm, parts: MeetupEditPart[]): MeetupEditForm {
  const shown = parts.flatMap((p) => PART_FIELDS[p]).map((field) => [field, now[field]]);
  return { ...opened, ...Object.fromEntries(shown) };
}

/** An hour is stored only together with its day. Sent without one it was dropped, and the time of day with it. */
export function needsDate(form: MeetupEditForm): boolean {
  return form.exactTime !== null && form.date === null;
}

export const DATE_NEEDED = tr('meetups.anExactTimeSavedTogetherDateChoose'); /** What to say about an age that cannot be read; null when both can. An age somebody typed is never saved as no limit. */ export const ageProblem = (form: MeetupEditForm): string | null => (form.ageLimitEnabled ? numberProblem([tr('meetups.minAge'), lowerLimit(form.minAge)], [tr('meetups.maxAge'), form.maxAge]) : null);

/** The request body for those parts, and nothing else. Not for a form that needsDate. */
export function meetupPatch(form: MeetupEditForm, parts: MeetupEditPart[]): MeetupPatch {
  const patch: MeetupPatch = {};
  if (parts.includes('title')) patch.title = form.title.trim();
  if (parts.includes('location')) patch.locationName = form.location.trim() || null;
  if (parts.includes('description')) patch.description = form.description.trim() || null;
  if (parts.includes('when')) {
    patch.approximateDate = form.date ? dayKey(form.date) : null;
    patch.timeBlock = form.exactTime ? null : form.timeBlock;
    patch.startsAt = form.date && form.exactTime ? `${dayKey(form.date)}T${clockKey(form.exactTime)}:00` : null;
  }
  if (parts.includes('age')) {
    patch.ageLimitEnabled = form.ageLimitEnabled;
    if (form.ageLimitEnabled) { patch.minAge = minAge(form); patch.maxAge = age(form.maxAge); }
  }
  return patch;
}
