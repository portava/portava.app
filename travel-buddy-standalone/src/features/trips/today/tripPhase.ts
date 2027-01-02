/**
 * Trips spec §3.2 — the active operational phase, and the screen that switches
 * on it (census-trips TR38–TR45).
 *
 * WHY THIS FILE EXISTS
 * ====================
 * §3.2 is a two-column table: eight phases, and for each one a PRIMARY UI /
 * BEHAVIOUR. The server has derived the phase and served §3.2's second column
 * verbatim since §40.4, and the census has held all eight rows at BUILT-BUT-
 * WRONG ever since for one stated reason: *"the row is derivation AND UI
 * switch, and no screen switches on it yet."* This is the switch.
 *
 * THE VOCABULARY WAS WRONG HERE, AND THAT IS A FINDING
 * ===================================================
 * `tripToday.ts` declared seven phases — FREE_TIME, ACTIVE_PLAN, TRANSIT,
 * LEAVE_BY_WINDOW, DISRUPTED, AT_RISK, REST. Three of them (LEAVE_BY_WINDOW,
 * AT_RISK, and the absent eighth) are values `TripOperationalPhase.ts` has
 * never emitted, and three the server DOES emit — ARRIVAL_DAY, NIGHTLIFE,
 * DEPARTURE_DAY — were missing. A client type describing a vocabulary
 * production never sends is a type that cannot catch a mistake. The eight
 * below are the server's, in the server's order.
 *
 * WHAT A PHASE IS ALLOWED TO DO
 * =============================
 * A phase REORDERS what the card leads with and, in two cases, SUPPRESSES.
 * It never invents content: every section is drawn from the projection the
 * card already read, and a section with nothing in it is not rendered. REST
 * suppresses opportunities because §3.2 says "suppress low-value
 * interruptions"; DISRUPTED deprioritises them because it says
 * "recovery-first ... entertainment/commercial surfaces are deprioritized".
 * Neither hides safety: the §17.2 banner is above all of this and is not a
 * phase's to move.
 *
 * §17.2 OUTRANKS THE PHASE, AND THIS WAS A REAL DEFECT
 * ===================================================
 * The first version of this file let NIGHTLIFE and FREE_TIME lead with
 * opportunities while the server's attention switch had `suppression.discovery`
 * set — the screen test for a SAFETY_EVENT caught it offering a museum during
 * an open safety event. A phase decides ORDER; the switch decides whether a
 * surface may appear at all, and it wins. The withholding is reported with the
 * server's own reason, never silently.
 */
import type { TodayCurrentPlan, TodayFreeWindow, TodayNextCommitment, TripToday } from './tripToday.ts';
import { plainSentence, commitmentWords, countOf, healthWords, lengthWords, tripMoment } from '../shared/tripWords.ts';

/** §3.2's eight, exactly as `domain/trips/services/TripOperationalPhase.ts` emits them. */
export const OPERATIONAL_PHASES = [
  'ARRIVAL_DAY', 'FREE_TIME', 'ACTIVE_PLAN', 'TRANSIT', 'NIGHTLIFE', 'REST', 'DEPARTURE_DAY', 'DISRUPTED',
] as const;
export type OperationalPhase = (typeof OPERATIONAL_PHASES)[number];

export function isOperationalPhase(v: unknown): v is OperationalPhase {
  return typeof v === 'string' && (OPERATIONAL_PHASES as readonly string[]).includes(v);
}

/** The card's renderable sections. Every one is a field of the projection. */
export const SECTION_KEYS = ['plan', 'commitment', 'windows', 'crew', 'opportunities', 'actions', 'health'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export interface PhasePresentation {
  /** What this part of the trip is called. */
  label: string;
  /** Why the trip is in it right now. */
  why: string;
  /** What this phase leads with, in order. */
  lead: SectionKey[];
  /** What this phase withholds, and why. */
  suppress: SectionKey[];
  suppressionReason: string | null;
}

const P: Record<OperationalPhase, PhasePresentation> = {
  ARRIVAL_DAY: {
    label: 'Arrival day', why: 'Today your trip begins.',
    lead: ['actions', 'crew', 'commitment'], suppress: [], suppressionReason: null,
  },
  FREE_TIME: {
    label: 'Free time', why: 'Nothing is planned for right now.',
    lead: ['windows', 'opportunities', 'crew'], suppress: [], suppressionReason: null,
  },
  ACTIVE_PLAN: {
    label: 'On a plan', why: 'One of your plans is under way.',
    lead: ['plan', 'commitment', 'crew'], suppress: [], suppressionReason: null,
  },
  TRANSIT: {
    label: 'On the way', why: 'It is time to be on the way to what comes next.',
    lead: ['commitment', 'crew', 'plan'], suppress: [], suppressionReason: null,
  },
  NIGHTLIFE: {
    label: 'Night out', why: 'Your evening is under way.',
    lead: ['crew', 'opportunities', 'commitment'], suppress: [], suppressionReason: null,
  },
  REST: {
    label: 'Resting', why: 'It is night where your trip is, and nothing is planned.',
    lead: ['health', 'actions'], suppress: ['opportunities', 'windows'],
    suppressionReason: 'while you rest',
  },
  DEPARTURE_DAY: {
    label: 'Departure day', why: 'Today your trip ends.',
    lead: ['commitment', 'actions', 'opportunities'], suppress: [], suppressionReason: null,
  },
  DISRUPTED: {
    label: 'Something went wrong', why: 'First things first: what happened, and what to do about it.',
    lead: ['health', 'actions', 'commitment'], suppress: ['opportunities'],
    suppressionReason: 'until this is solved',
  },
};

/**
 * What this phase leads with. An unknown or absent phase leads with nothing
 * and suppresses nothing: the card falls back to §11.2's five answers, which
 * is the order that holds when the phase is not known.
 */
export function phasePresentation(phase: unknown): PhasePresentation | null {
  return isOperationalPhase(phase) ? P[phase] : null;
}

/** "Free time" and "nothing is planned" is also what the server falls back to when it knows of no plan. Without the repeating ones it cannot know. */
const NOT_SURE: Partial<Record<OperationalPhase, Pick<PhasePresentation, 'label' | 'why'>>> = {
  FREE_TIME: { label: 'No plan found for now', why: 'There may be one, because we could not check the repeating plans of this trip.' },
  REST: { label: P.REST.label, why: 'It is night where your trip is, and we found no plan for now. There may be one, because we could not check the repeating plans of this trip.' },
};
/** What the phase is called on the page, and why; null when it is not known. */
export function phaseWords(t: TripToday): Pick<PhasePresentation, 'label' | 'why'> | null {
  const { phase } = t.nowState;
  return isOperationalPhase(phase) ? (repeatingUnread(t) ? NOT_SURE[phase] : null) ?? P[phase] : null;
}

export interface PhaseSection { key: SectionKey; label: string; detail: string }

// ── sentences both halves of the card use ───────────────────────────────────

export const currentPlanWords = (p: TodayCurrentPlan): string => `${p.title ?? 'A plan'}${p.locationName ? ` at ${p.locationName}` : ''}`;

/** What comes next, on the trip's clock. A leave-by time that could not be worked out is said, not left out. */
export function nextWords(c: TodayNextCommitment, zone: string | null | undefined, now: number = Date.now()): string {
  const what = commitmentWords(c.type), known = (iso: string | null) => !!iso && Number.isFinite(Date.parse(iso));
  const be = known(c.arriveBy) ? `, be there by ${tripMoment(c.arriveBy, zone, now)}` : '';
  return `${what}${be}. ${known(c.mustLeaveBy) ? `Leave by ${tripMoment(c.mustLeaveBy!, zone, now)}.` : 'We cannot say yet when to leave.'}`;
}

/** Repeating plans are fixed plans too. While they could not be read, nothing about now or next is complete. */
export const repeatingUnread = (t: TripToday): boolean => t.routineSource?.status === 'unread';
/** The next fixed plan that is known, and that another one may come before it when the repeating plans were not read. */
export const comesNext = (t: TripToday, c: TodayNextCommitment, now: number = Date.now()): string =>
  `${nextWords(c, t.timezone, now)}${repeatingUnread(t) ? ' Something else may come before it, because we could not check the repeating plans of this trip.' : ''}`;

export function freeWords(w: TodayFreeWindow, zone: string | null | undefined, now: number = Date.now()): string {
  const from = Date.parse(w.beginsAt), left = (Date.parse(w.endsAt) - now) / 60_000, until = `until ${tripMoment(w.endsAt, zone, now)}`;
  return `${from > now ? `From ${tripMoment(w.beginsAt, zone, now)} ${until}` : `${lengthWords(Number.isFinite(left) ? left : w.durationMinutes)}, ${until}`}${w.certified ? '' : ' (estimate)'}`;
}

/** Why no ideas are offered while the trip needs attention. */
export const pausedWords = (t: TripToday): string =>
  plainSentence(t.attention.suppression.detail) || (t.attention.mode === 'SAFETY_EVENT' ? 'Ideas are on hold until everybody is safe.' : 'Ideas are on hold until the problem on this trip is solved.');

/** The content of one section, drawn from the projection. Null when it has nothing to say. */
function section(key: SectionKey, t: TripToday, now: number = Date.now()): PhaseSection | null {
  switch (key) {
    case 'plan': return t.currentPlan ? { key, label: 'Now', detail: currentPlanWords(t.currentPlan) } : null;
    case 'commitment': return t.nextCommitment ? { key, label: 'Next', detail: comesNext(t, t.nextCommitment, now) } : null;
    case 'windows': {
      const w = t.freeWindows[0];
      return w ? { key, label: 'Free time', detail: freeWords(w, t.timezone, now) } : null;
    }
    case 'crew': {
      const c = t.crewSummary;
      if (!c.featureEnabled) return null;
      const bits = [`${c.accepted} of ${c.total} on this trip`];
      if (c.liveSharing) bits.push(`${c.liveSharing} sharing ${c.liveSharing === 1 ? 'a' : 'their'} location`);
      if (c.safeReturnActive) bits.push(`${c.safeReturnActive} on Safe Return`);
      return { key, label: 'Crew', detail: bits.join(' · ') };
    }
    case 'opportunities': {
      if (t.opportunities.status !== 'ok' || t.opportunities.items.length === 0) return null;
      const names = t.opportunities.items.map((o) => o.title ?? o.label).filter((x): x is string => !!x);
      const more = t.opportunities.items.length - Math.min(names.length, 2);
      return { key, label: 'Ideas', detail: names.length === 0 ? countOf(t.opportunities.items.length, 'idea') : `${names.slice(0, 2).join(', ')}${more > 0 ? ` and ${more} more` : ''}` };
    }
    case 'actions': {
      if (t.unresolvedActions.length === 0) return null;
      // Each of them is listed at the end of the card; here it is said how many there are.
      const urgent = t.unresolvedActions.filter((u) => u.severity === 'critical').length;
      return { key, label: 'To sort out', detail: `${countOf(t.unresolvedActions.length, 'open thing')}${urgent > 0 ? `, ${urgent} urgent` : ''}` };
    }
    case 'health': {
      if (t.health === 'HEALTHY' && t.healthReasons.length === 0) return null;
      return { key, label: 'What is going on', detail: t.healthReasons.length > 0 ? healthWords(t.healthReasons[0]!) : 'Something on this trip needs a look' };
    }
    default:
      return null;
  }
}

/** What is hidden, in a sentence of its own. */
const HIDDEN: Partial<Record<SectionKey, string>> = { opportunities: 'Ideas are hidden', windows: 'Free time is hidden' };

export interface PhaseView {
  phase: OperationalPhase | null;
  sections: PhaseSection[];
  /** Sections this phase withheld that WOULD have had content, and a sentence that says so. Never silent. */
  withheld: { key: SectionKey; reason: string }[];
}

/**
 * The phase block the card renders above §11.2's answers. Suppression is
 * REPORTED, not silent: a withheld section that had something to say is named
 * with the reason, because a card that quietly drops content and a card with
 * nothing to show look identical.
 */
export function phaseView(t: TripToday, now: number = Date.now()): PhaseView {
  const phase = isOperationalPhase(t.nowState.phase) ? t.nowState.phase : null;
  const pres = phase ? P[phase] : null;
  if (!pres) return { phase: null, sections: [], withheld: [] };
  const suppressed = new Map<SectionKey, string>();
  for (const k of pres.suppress) suppressed.set(k, `${HIDDEN[k] ?? 'Some of it is hidden'} ${pres.suppressionReason ?? 'for now'}.`);
  // §17.2 outranks §3.2: a switch that suppressed discovery suppresses it in
  // the phase block too, and says why.
  if (t.attention.suppression.discovery || t.attention.suppression.commercial) suppressed.set('opportunities', pausedWords(t));
  const sections = pres.lead
    .filter((k) => !suppressed.has(k))
    .map((k) => section(k, t, now))
    .filter((s): s is PhaseSection => s !== null);
  const withheld = [...suppressed.entries()]
    .filter(([k]) => section(k, t) !== null)
    .map(([key, reason]) => ({ key, reason }));
  return { phase, sections, withheld };
}

/** Is this section suppressed by the phase? The card asks before rendering anything below the block. */
export function phaseSuppresses(t: TripToday, key: SectionKey): boolean {
  if (key === 'opportunities' && (t.attention.suppression.discovery || t.attention.suppression.commercial)) return true;
  const pres = phasePresentation(t.nowState.phase);
  return pres ? pres.suppress.includes(key) : false;
}
