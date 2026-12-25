/**
 * The help under a field while somebody types, in the reader's language, as an answer leaves (routes/inputAssistance.ts).
 *
 * The rows are built, ranked and spread out in English, and the ranker weighs their words, so nothing before the exit
 * changes. Most labels are names: of cities, people, trips, or what the person searched before. Those are never looked
 * at. A row is known to be ours by its id, which says who built it, and what a composed row says is put together again
 * from its structured value. Queries, ids and values that a tap sends back stay as they are.
 */
import { countryForReader, placeWithCountry } from '../../i18n/countries';
import { formatDate, formatList, intlTag, withUnit } from '../../i18n/format';
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from '../../i18n/index';
import { trName } from '../../i18n/names';
import { storedText } from '../../i18n/stored';
import { MEDIA_POST_TITLE, placeWord, searchResultForReader } from '../placeWords';
import type { ResolvedPasteItem } from './pasteExtraction';
import type { FreshnessState, InputSuggestion, SuggestionAction } from './types';

type Value = Record<string, unknown>;

const reasonText = (locale: ServerLocale, english: string): string =>
  storedText(locale, 'inputReason', english, (name, value) => (name === 'country' || name === 'other' ? countryForReader(locale, value) : value));
const rowText = (locale: ServerLocale, english: string): string => storedText(locale, 'inputRow', english);

/** An invisible mark around a name helps on a line that is read. In a field that is edited and sent it would only be in the way. */
const typed = (text: string): string => text.replace(/[\u2068\u2069]/g, '');
const capital = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase());

// ── When ─────────────────────────────────────────────────────────────────────

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Friday", as the reader's language writes it inside a line. 2023-01-01 was a Sunday. */
function weekday(locale: ServerLocale, english: string): string {
  const day = WEEKDAYS.indexOf(english);
  if (day < 0) return english;
  const own = formatDate(locale, Date.UTC(2023, 0, 1 + day), { weekday: 'long', timeZone: 'UTC' });
  return own.replace(/^./u, (first) => first.toLocaleLowerCase(locale));
}

/** "Tonight", "In 2 hours", "Friday after dinner": the time a sentence or a search was understood to mean. */
export function timeLabelForReader(locale: ServerLocale, english: string | null): string | null {
  if (locale === SOURCE_LOCALE || english === null) return english;
  if (WEEKDAYS.includes(english)) return capital(weekday(locale, english));
  if (english === tr(SOURCE_LOCALE, 'inputRow.nearbyWithoutLocation')) return english; // the search screen compares it and asks for the location in its own words
  if (english === tr(SOURCE_LOCALE, 'inputReason.nearby')) return tr(locale, 'inputReason.nearby');
  return capital(storedText(locale, 'inputRow', english, (name, value) => (name === 'day' ? weekday(locale, value) : value)));
}

/** The digits of a clock, as every language but English writes them here. */
const clock = (time: unknown): string => String(time ?? '');

/** What was read out of the typed text as a number of people, a length or a time (structuredValues.ts structuredValueLabel). */
function valueLabel(locale: ServerLocale, value: Value, english: string): string {
  if (value.kind === 'party_size') return tr(locale, 'inputRow.people', { count: Number(value.count) });
  if (value.kind === 'duration') {
    const minutes = Number(value.minutes);
    const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
    const parts = [hours ? withUnit(locale, hours, 'hour') : null, rest || !hours ? withUnit(locale, rest, 'minute') : null].filter((part) => part !== null);
    return locale === 'zh' ? parts.join(' ') : new Intl.ListFormat(intlTag(locale), { type: 'unit', style: 'narrow' }).format(parts);
  }
  if (value.kind !== 'event_time') return english;
  const day = value.date ? formatDate(locale, String(value.date), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  const hours = value.startTime ? [clock(value.startTime), value.endTime ? clock(value.endTime) : null].filter(Boolean).join(' – ') : null;
  return [day, hours].filter(Boolean).join(' · ');
}

// ── What was understood of a sentence (semanticIntent.ts) ────────────────────

const qualities = (locale: ServerLocale, list: unknown): string =>
  formatList(locale, (Array.isArray(list) ? list : []).map((one) => trName(locale, 'inputRow', `like_${one}`, String(one))));

const kindOf = (locale: ServerLocale, category: string): string => {
  const own = placeWord(locale, category);
  return own === category ? trName(locale, 'inputRow', `kind_${category}`, category.replace(/_/g, ' ')) : own;
};

/** The kind of place, else how it should be, else the person's own words. `subject` is what the search runs with, in English. */
function subjectOf(locale: ServerLocale, part: Value): string {
  if (typeof part.category === 'string') return kindOf(locale, part.category);
  const wanted = (Array.isArray(part.experienceQualifiers) ? part.experienceQualifiers : []).map((one) => String(one).replace(/_/g, ' ')).join(', ');
  return wanted && part.subject === wanted ? qualities(locale, part.experienceQualifiers) : String(part.subject ?? '');
}

const sideBySide = (parts: Array<string | null>): string => capital(parts.filter(Boolean).join(' · '));
const lower = (locale: ServerLocale, text: string | null): string | null => text && text.replace(/^./u, (first) => first.toLocaleLowerCase(locale));

function semanticLabel(locale: ServerLocale, row: InputSuggestion, value: Value): string {
  const time = value.temporal as { label?: string } | undefined;
  const when = lower(locale, timeLabelForReader(locale, time?.label ?? null));
  if (value.kind === 'sequence_stage') return `${value.stageIndex}. ${capital(subjectOf(locale, value))}`;
  if (value.kind === 'experience') return sideBySide([subjectOf(locale, value), qualities(locale, value.experienceQualifiers), when]);
  const stages = (Array.isArray(value.stages) ? value.stages : []) as Value[];
  if (value.sequence) return stages.map((stage) => capital(subjectOf(locale, stage))).join(locale === 'ar' ? ' ← ' : ' → ');
  const anchor = value.anchor as { kind: string; text?: string; city?: string | null } | undefined;
  const near = !anchor ? null : anchor.kind === 'place' ? tr(locale, 'inputRow.near_place', { place: anchor.city || anchor.text })
    : trName(locale, 'inputRow', `near_${anchor.kind}`, anchor.kind);
  const stage = stages[0] ?? {};
  const subject = subjectOf(locale, { ...stage, category: value.category });
  const how = qualities(locale, value.experienceQualifiers);
  // The proposal for Compass leaves out how the place should be, as it does in English.
  return sideBySide([subject, row.type === 'action' && how !== subject ? how : null, near, when]);
}

// ── Questions for Compass ────────────────────────────────────────────────────

/** The questions that name nothing: the ones on the server's own list by their id, and the one for a trip. */
const QUESTIONS = ['right_now', 'tonight', 'meet', 'build_day', 'surprise', 'my_trip', 'eat_nearby', 'after_this', 'hidden_gem', 'nextOnTrip'] as const;
const inEnglish = (key: string, city?: string): string => tr(SOURCE_LOCALE, `inputPrompt.ask_${key}` as MessageKey, { city });

/** The question an English text stands for, and the place it names. Null for a text that is none of ours. */
function askedAs(english: string, city: string | null | undefined): { key: string; where?: string } | null {
  const known = QUESTIONS.find((key) => inEnglish(key) === english);
  if (known) return { key: known };
  const here = city ? ['tonightIn', 'eatIn'].find((key) => inEnglish(key, city) === english) : undefined;
  if (here) return { key: here, where: city! };
  const again = inEnglish('again', '');
  return english.startsWith(again) ? { key: 'again', where: english.slice(again.length) } : null;
}

const askIn = (locale: ServerLocale, { key, where }: { key: string; where?: string }): string =>
  typed(tr(locale, `inputPrompt.ask_${key}` as MessageKey, { city: where && placeWithCountry(locale, where) }));

/** A question of ours as the reader would type it, so that the words they type find it. */
export function questionInOtherWords(locale: ServerLocale, english: string, city: string | null | undefined): string {
  const asked = locale === SOURCE_LOCALE ? null : askedAs(english, city);
  return asked ? askIn(locale, asked) : english;
}

function questionForReader(locale: ServerLocale, row: InputSuggestion): InputSuggestion {
  const { city } = (row.structuredValue ?? {}) as { city?: string | null };
  const asked = askedAs(row.replacementText ?? '', city);
  if (!asked) return row;
  const text = askIn(locale, asked);
  return {
    ...row, label: tr(locale, `inputPrompt.label_${asked.key}` as MessageKey, { city: city ?? asked.where }), replacementText: text,
    ...(row.action?.type === 'replace_text' ? { action: { ...row.action, text } } : {}),
  };
}

// ── One row ──────────────────────────────────────────────────────────────────

/** Who built the row: what its id says behind the field it is for. */
const builtAs = (row: InputSuggestion): string => (row.id.startsWith(`${row.context}:`) ? row.id.slice(row.context.length + 1) : row.id);

const LABEL_IS_OURS = /^(?:validation|dup|correction|completion|zero|action|telegraph-action):/;
const SUBTITLE_IS_OURS = /^(?:validation:(?:duplicates|trip-dates-unreadable)$|correction:|zero:|structured_value:|hashtag:)/;
const SUBTITLE_IS_THE_REASON = /^(?:dup:|validation:city-country$)/;
const POSTS = /^(\d+) posts$/;

function subtitleForReader(locale: ServerLocale, row: InputSuggestion, built: string, subtitle: string): string {
  const posts = row.entityType === 'hashtag' ? POSTS.exec(subtitle)?.[1] : undefined;
  if (posts !== undefined) return tr(locale, 'discovery.hashtagPosts', { count: Number(posts) });
  if (SUBTITLE_IS_THE_REASON.test(built)) return reasonText(locale, subtitle);
  if (SUBTITLE_IS_OURS.test(built)) return rowText(locale, subtitle);
  if (row.type === 'action') return subtitle;
  if (row.entityType === 'hidden_gem') return trName(locale, 'gemCategory', subtitle, subtitle);
  if (row.entityType !== 'place' && row.entityType !== 'activity') return subtitle;
  // "Đà Nẵng · cafe" or the kind of place alone.
  const parts = subtitle.split(' · ');
  return [...parts.slice(0, -1), placeWord(locale, parts.at(-1)!)].join(' · ');
}

function freshnessForReader(locale: ServerLocale, freshness: FreshnessState): FreshnessState {
  const own = (english: string) => storedText(locale, 'inputLive', english, (name, value) =>
    (name === 'minutes' ? withUnit(locale, value, 'minute') : name === 'hours' ? withUnit(locale, value, 'hour') : withUnit(locale, value, 'day')));
  return { ...freshness, ...(freshness.label ? { label: own(freshness.label) } : {}), ...(freshness.updatedAtLabel ? { updatedAtLabel: own(freshness.updatedAtLabel) } : {}) };
}

/** The sentences inside a value: why a username is refused, why a stop cannot be shared. Everything else in it is data. */
function valueForReader(locale: ServerLocale, raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const value = raw as Value;
  if (value.kind === 'username_validation' && typeof value.reason === 'string') return { ...value, reason: reasonText(locale, value.reason) };
  return typeof value.ineligibleReason === 'string' ? { ...value, ineligibleReason: rowText(locale, value.ineligibleReason) } : raw;
}

function rowForReader(locale: ServerLocale, row: InputSuggestion): InputSuggestion {
  const built = builtAs(row);
  const value = (row.structuredValue ?? {}) as Value;
  const own: InputSuggestion = {
    ...row,
    ...(row.reason ? { reason: reasonText(locale, row.reason) } : {}),
    ...(row.subtitle ? { subtitle: subtitleForReader(locale, row, built, row.subtitle) } : {}),
    ...(row.freshness ? { freshness: freshnessForReader(locale, row.freshness) } : {}),
    ...(row.structuredValue !== undefined ? { structuredValue: valueForReader(locale, row.structuredValue) } : {}),
    ...(row.action?.type === 'set_structured_value' ? { action: { ...row.action, value: valueForReader(locale, row.action.value) } as SuggestionAction } : {}),
    ...(row.mapResult ? { mapResult: mapResultForReader(locale, row.mapResult) } : {}),
  };
  if (/^(?:ai|memory):/.test(built)) return questionForReader(locale, own); // what the model proposed ("aiwrite:") is left alone
  if (built.startsWith('semantic:')) return { ...own, label: semanticLabel(locale, row, value) };
  if (built.startsWith('structured_value:')) return { ...own, label: valueLabel(locale, value, row.label) };
  if (LABEL_IS_OURS.test(built)) {
    const label = built === 'validation:city-country' ? storedText(locale, 'inputRow', row.label, (_name, place) => placeWithCountry(locale, place)) : rowText(locale, row.label);
    return { ...own, label: label === row.label ? reasonText(locale, label) : label };
  }
  if (row.entityType === 'post' && row.label === MEDIA_POST_TITLE) return { ...own, label: tr(locale, 'discovery.mediaPost') };
  // A person whose profile has neither a name nor a handle.
  if (row.entityType === 'user' && !row.subtitle && row.label === tr(SOURCE_LOCALE, 'inputRow.unknownPerson')) return { ...own, label: tr(locale, 'inputRow.unknownPerson') };
  return own;
}

/** A row of the map's search carries the same words a search result does. */
function mapResultForReader(locale: ServerLocale, result: NonNullable<InputSuggestion['mapResult']>): NonNullable<InputSuggestion['mapResult']> {
  const { subtitle, metadata } = searchResultForReader(locale, { type: result.serverType, title: '', subtitle: result.subtitle, matchedReason: null, metadata: result.metadata });
  return { ...result, subtitle, metadata: metadata as Record<string, unknown> | null };
}

export const suggestionsForReader = (locale: ServerLocale, rows: InputSuggestion[]): InputSuggestion[] =>
  locale === SOURCE_LOCALE ? rows : rows.map((row) => rowForReader(locale, row));

// ── A pasted text ────────────────────────────────────────────────────────────

/** A line that was found is the person's own. The words in place of any other line, and why it was not found, are ours. */
export function pasteForReader(locale: ServerLocale, items: ResolvedPasteItem[]): ResolvedPasteItem[] {
  if (locale === SOURCE_LOCALE) return items;
  const own = (english: string) => storedText(locale, 'inputPaste', english, (_name, value) => (value === tr(SOURCE_LOCALE, 'untitled.event') ? tr(locale, 'untitled.event') : value));
  return items.map((item) => ({
    ...item,
    raw: item.status !== 'resolved' || item.source === 'event_link' ? own(item.raw) : item.raw,
    reason: item.reason && own(item.reason),
    candidates: suggestionsForReader(locale, item.candidates),
  }));
}
