/**
 * What is going on in a trip, in the reader's language: today, free time, a new plan for the day, where to meet, what
 * a finished trip leaves behind.
 *
 * The builders write English. It goes into the decision ledger, into proposals that the crew reads later and to the
 * assistant, and some of it is compared, so it is translated in the routes, on its way to one reader, and found again
 * by its wording (i18n/stored.ts). The ids in it say nothing to a person: the other languages leave them out.
 *
 * The app says many of these notes in its own words, and reads the kind, the names and the numbers out of the English.
 * So the English goes along beside the translation, as `reasonEn`, `detailEn` and `explanationEn`; an English answer has
 * it in the text itself.
 */
import { formatDate, formatList, semicolon, utcMoment, withUnit } from "../../../i18n/format.js";
import { translateFailure } from "../../../i18n/errors/translate.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../../i18n/index.js";
import { trName } from "../../../i18n/names.js";
import { storedSentences, storedText } from "../../../i18n/stored.js";
import { stampName } from "../../../services/passport/passportTexts.js";

const ID = "(?:(?:fw|rec):[\\w:-]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})";
const IDS = new RegExp(`(\\()${ID}, | ${ID}`, "gi");
const CONFLICT_CODE = /^(?:PLAN_OVERLAP|OVERLAP|NO_TIME_TO_TRAVEL): /;

const MINUTES = new Set(["min", "prep", "longest", "ideal"]);
const MOMENTS = new Set(["at", "until", "by"]);
const DAYS = new Set(["day", "date", "start", "end"]);
/** The kind of a code in tripWord.ts, by the name of the value that holds it. */
const WORDS: Record<string, string> = { type: "commitment", other: "commitment", from: "commitment", kind: "disruption", severity: "severity", likelihood: "level", impact: "level", mode: "mode", what: "idea" };

/** An hour on the clock of the trip. The projections say "UTC" also for a trip without a known zone: that hour says so. */
function moment(locale: ServerLocale, iso: string, zone: string | null | undefined): string {
  if (Number.isNaN(Date.parse(iso))) return iso;
  return !zone || zone === "UTC" ? utcMoment(locale, iso)
    : formatDate(locale, iso, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone });
}

const dayText = (locale: ServerLocale, day: string): string =>
  (/^\d{4}-\d{2}-\d{2}$/.test(day) ? formatDate(locale, `${day}T00:00:00Z`, { day: "numeric", month: "long", timeZone: "UTC" }) : day);

/** One of the texts in catalogs/en/tripNow.ts; any other text, such as what a member of the crew wrote, as it is. */
export function tripNowText(locale: ServerLocale, english: string, zone?: string | null): string {
  if (locale === SOURCE_LOCALE) return english;
  const text = english.replace(CONFLICT_CODE, "").replace(IDS, "$1");
  const own = storedText(locale, "tripNow", text, (name, value) =>
    MINUTES.has(name) ? withUnit(locale, value, "minute")
      : MOMENTS.has(name) ? moment(locale, value, zone)
        : DAYS.has(name) ? dayText(locale, value)
          : WORDS[name] ? trName(locale, "tripWord", `${WORDS[name]}_${value}`, value)
            : name === "conflict" ? tripNowText(locale, value, zone)
              : name === "message" ? translateFailure(locale, value) ?? value : value);
  return own === text ? english : own;
}

/** The clauses of a proposal from before December 2026: 'move plan "Museum"; changes a confirmed plan; …'. The title can have semicolons of its own. */
export function impactText(locale: ServerLocale, english: string): string { if (english.length <= LONGEST_IMPACT && IMPACT_SENTENCES.test(english)) return impactSentences(locale, english);
  const change = /^(?:(?:move|cancel|remove) plan "[\s\S]*"|add plan|move commitment \w+(?: [\w:-]+)?)(?=; )/.exec(english)?.[0];
  if (locale === SOURCE_LOCALE || change === undefined) return english;
  return [change, ...english.slice(change.length + 2).split("; ")].map((clause) => tripNowText(locale, clause)).join(semicolon(locale));
}

type Explained = { explanation: readonly string[] };
const explained = <T extends Explained>(locale: ServerLocale, zone?: string | null) => (one: T): T =>
  ({ ...one, explanation: one.explanation.map((line) => tripNowText(locale, line, zone)) });
/** The same for an idea for free time, with the English beside it. */
const idea = (locale: ServerLocale, zone?: string | null) => <T extends Explained>(one: T): T => ({ ...explained<T>(locale, zone)(one), explanationEn: one.explanation });

/** The Today card: why the day is what it is, what is wrong, what waits for a decision, why suggestions are held back. */
export function todayForReader<T extends {
  nowState: { reason: string }; healthReasons: readonly { detail: string }[]; unresolvedActions: readonly { detail: string }[];
  attention: { suppression: { detail: string | null } };
}>(locale: ServerLocale, today: T): T {
  if (locale === SOURCE_LOCALE) return today;
  const detail = <D extends { detail: string }>(one: D): D => ({ ...one, detail: tripNowText(locale, one.detail), detailEn: one.detail });
  const { suppression } = today.attention;
  return {
    ...today, nowState: { ...today.nowState, reason: tripNowText(locale, today.nowState.reason), reasonEn: today.nowState.reason },
    healthReasons: today.healthReasons.map(detail), unresolvedActions: today.unresolvedActions.map(detail),
    attention: { ...today.attention, suppression: { ...suppression, detail: suppression.detail && tripNowText(locale, suppression.detail), detailEn: suppression.detail } },
  };
}

/** The note under an answer that explains itself in one text: free time, the pulse, the timeline. */
export const readingForReader = <T extends { reading: string }>(locale: ServerLocale, answer: T): T =>
  (locale === SOURCE_LOCALE ? answer : { ...answer, reading: tripNowText(locale, answer.reading) });

export function opportunitiesForReader<T extends { reading: string; windows: readonly { executable: readonly Explained[] }[] }>(
  locale: ServerLocale, zone: string | null, answer: T,
): T {
  if (locale === SOURCE_LOCALE) return answer;
  return { ...readingForReader(locale, answer), windows: answer.windows.map((one) => ({ ...one, executable: one.executable.map(idea(locale, zone)) })) };
}

/** "I am bored": the free time of now and what fits into it. */
export function boredForReader<T extends {
  timezone: string | null; candidates: { executable: readonly unknown[] } | null; readings: { window: string; candidates: string };
}>(locale: ServerLocale, answer: T): T {
  if (locale === SOURCE_LOCALE) return answer;
  const { timezone: zone, candidates, readings } = answer;
  return {
    ...answer, candidates: candidates && { ...candidates, executable: (candidates.executable as readonly Explained[]).map(idea(locale, zone)) },
    readings: { ...readings, window: tripNowText(locale, readings.window, zone), candidates: tripNowText(locale, readings.candidates, zone) },
  };
}

/** What a replan proposes. The proposals the crew votes on are stored with the English texts (proposalForReader). */
export function replanForReader<T extends { summary: string; entries: readonly { detail: string }[] }>(locale: ServerLocale, zone: string | null, diff: T): T {
  if (locale === SOURCE_LOCALE) return diff;
  return { ...diff, summary: tripNowText(locale, diff.summary, zone), entries: diff.entries.map((entry) => ({ ...entry, detail: tripNowText(locale, entry.detail, zone), detailEn: entry.detail })) };
}

/** What a change would touch. `safetyImplications` keeps its English lines: the app looks for a name in them. */
export const impactForReader = <T extends { summary: string }>(locale: ServerLocale, impact: T): T =>
  (locale === SOURCE_LOCALE ? impact : { ...impact, summary: impactText(locale, impact.summary) });

/** A change tried out: its first line is the summary of what it touches, and the only one an app shows. */
export function simulationForReader<T extends { explanation: readonly string[]; impact: { summary: string } }>(locale: ServerLocale, simulation: T): T {
  if (locale === SOURCE_LOCALE) return simulation;
  const [touched, ...rest] = simulation.explanation;
  return { ...simulation, impact: impactForReader(locale, simulation.impact), explanation: touched === undefined ? [] : [impactText(locale, touched), ...rest] };
}

export function meetingPointForReader<T extends Explained & { recommended: Explained | null; alternatives: readonly Explained[] }>(locale: ServerLocale, point: T): T {
  if (locale === SOURCE_LOCALE) return point;
  const own = explained<Explained>(locale);
  return { ...explained<T>(locale)(point), recommended: point.recommended && own(point.recommended), alternatives: point.alternatives.map(own) };
}

/** Why a change was proposed and what it touches, where the replan wrote it; what a member wrote stays. */
export const proposalForReader = <T extends { rationale: string | null; impactSummary: string | null }>(locale: ServerLocale, proposal: T): T =>
  (locale === SOURCE_LOCALE ? proposal : {
    ...proposal, rationale: proposal.rationale && tripNowText(locale, proposal.rationale), impactSummary: proposal.impactSummary && impactText(locale, proposal.impactSummary),
  });

/** What a finished trip offers to keep. The draft stays English: a memory made from it is recognized by its title. */
export function memoryCandidatesForReader<T extends { candidates: readonly { kind: string; title: string }[] }>(locale: ServerLocale, answer: T): T {
  if (locale === SOURCE_LOCALE) return answer;
  return {
    ...answer, candidates: answer.candidates.map((one) => {
      const count = one.kind === "people" ? /^\d+/.exec(one.title)?.[0] : undefined;
      const title = count !== undefined ? tr(locale, "tripNow.travelledWith", { count: Number(count) })
        : one.kind === "regroup_met" || one.title === "a stamp" || one.title === "that plan" ? tripNowText(locale, one.title)
          : one.kind === "stamp" ? stampName(locale, null, one.title) : one.title;
      return { ...one, title };
    }),
  };
}

/** What a change touches as previewImpact writes it: 'This moves "Museum". The plan is already confirmed. It affects …'. It always says whether something clashes, so a sentence of somebody's own is not taken for it. */
/** A title has 200 characters at most, and the rest is ours. Whoever makes a proposal can send a text of their own instead, of any length. */
const LONGEST_IMPACT = 1_000;
const IMPACT_SENTENCES = /^This (?:(?:moves|cancels|removes|adds) (?:"[^]+"|a plan)|moves a fixed time)\. (?:[^]+ )?It clashes with /;

const impactSentences = (locale: ServerLocale, english: string): string =>
  storedSentences(locale, "tripNow", english, (name, value) => (name === "things"
    ? formatList(locale, value.split(/, | and /).map((one) => storedText(locale, "tripNow", one))) : value));
