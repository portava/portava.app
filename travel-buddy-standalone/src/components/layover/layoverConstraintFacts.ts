/**
 * Layover §4 / §5 / §12.1 facts — the wording behind the constraints card and
 * the baggage question on the start sheet.
 *
 * ── WHY THIS FILE HAS NO IMPORTS THAT RUN ────────────────────────────────────
 * Everything here is pure and type-only-imported, so the node:test runner
 * (`pnpm test`, scripts/run-node-tests.mjs) exercises it without dragging
 * react-native through esbuild — the arrangement `layoverReturnFacts.ts` set.
 *
 * ── THIS FILE DECIDES NOTHING ────────────────────────────────────────────────
 * Whether landside is open, whether an unknown matters and which question to
 * ask are all the SERVER's (`services/airport/LayoverConstraints.ts`); they
 * arrive as `landsideGate`, `question` and `layoverState`. What lives here is
 * presentation: a sentence per closure, a label per mode. A closure or a state
 * this build has never been taught survives as itself rather than as a blank.
 *
 * The lifecycle BADGE is no longer worded here. It lived in a `STATE_COPY`
 * table keyed on `layoverState` alone, which is how a green "You can go out"
 * came to sit under an amber verdict; it is `describeLandsideBadge` in
 * `layoverVerdictFacts.ts` now, a function of the verdict both cards share.
 *
 * THE ONE RULE IT MIRRORS is `conservativeCheckedBags`, and only for a server
 * that predates `baggageMode`: that server reads `checkedBags` alone, so the
 * start sheet sends the cautious boolean beside the mode. It is pinned to the
 * server's `baggageChargesBags` table in the test.
 */
import type {
  BaggageMode,
  ConstraintQuestion,
  DeclarableConstraintField,
  LandsideClosure,
  LayoverConstraintPatch,
  LayoverConstraintsAnswer,
  LayoverCreationConstraints,
  PlanFit,
} from '../../services/layover.ts';
import { describeCautions } from './layoverVerdictFacts.ts'; import { formatList, tr } from '../../i18n/index.ts';

export const BAGGAGE_MODE_ORDER: BaggageMode[] = ['CARRY_ON_ONLY', 'CHECKED_THROUGH', 'COLLECT_RECHECK', 'UNKNOWN'];

export const BAGGAGE_MODE_COPY: Record<BaggageMode, { label: string; blurb: string }> = {
  CARRY_ON_ONLY: { label: tr('layover.carryOnOnly'), blurb: tr('layover.nothingCollectNothingDropOff') },
  CHECKED_THROUGH: { label: tr('layover.checkedThrough'), blurb: tr('layover.theAirlineMovesBagNextFlight') },
  COLLECT_RECHECK: { label: tr('layover.iCollectReCheck'), blurb: tr('layover.youClaimBagHereDropAgainBefore') },
  UNKNOWN: { label: tr('layover.notSure'), blurb: tr('layover.weCountTimeCollectReCheckUntil') },
};

/**
 * The boolean an OLDER server reads. UNKNOWN is charged, never waved through —
 * the same table as the server's `baggageChargesBags`.
 */
export function conservativeCheckedBags(mode: BaggageMode): boolean {
  return mode === 'COLLECT_RECHECK' || mode === 'UNKNOWN';
}

/**
 * Yes / No / Not sure, for the two connection facts. `null` is "not stated".
 *
 * "Not sure" is a real declaration and is SENT as `null` — it withdraws an
 * earlier answer. It is NOT "no": the server treats an unstated airport change
 * as an unknown that closes landside and asks the traveller to confirm, and an
 * unstated ticketing answer as the cautious case. (It used to read both as
 * "no", and this chip was how a traveller said so.)
 */
export const TRI_STATE_OPTIONS: Array<{ value: boolean | null; label: string }> = [
  { value: false, label: tr('common.no') },
  { value: true, label: tr('common.yes') },
  { value: null, label: tr('layover.notSure') },
];

export const CONNECTION_FIELD_COPY: Record<Exclude<DeclarableConstraintField, 'baggageMode'>, { title: string; blurb: string }> = {
  recheckRequired: {
    title: tr('layover.separateTickets'),
    blurb: tr('layover.ifFlightsBookedSeparatelyCheckAgain'),
  },
  airportChangeRequired: {
    title: tr('layover.differentAirportNextFlight'),
    blurb: tr('layover.ifFlyOutAnotherAirportGettingThere'),
  },
};

const CLOSURE_COPY: Record<LandsideClosure, string> = {
  traveller_staying_airside: tr('layover.youChoseStayAirport'),
  insufficient_time: tr('layover.thereNotEnoughTimeLeaveGetBack'),
  entry_refused: tr('layover.yourPassportNeedsSomethingCannotGet'),
  entry_unconfirmed: tr('layover.weCouldNotConfirmPassportLetsInto'),
  baggage_unknown: tr('layover.weNeedKnowWhatHappensCheckedBag'),
  airport_change: tr('layover.yourNextFlightLeavesFromDifferentAirport'),
  constraints_unreadable: tr('layover.weCouldNotReadBagConnectionDetails'),
  airport_change_unknown: tr('layover.weNeedKnowWhetherNextFlightLeaves'),
  recheck_unknown: tr('layover.weNeedKnowWhetherFlightsOneTicket'), airport_maturity_limited: tr('layover.weDontHaveCheckedInformationAboutAirports'),
};

/** One sentence per closure, in the server's order. An untaught closure is shown as its own code. */
export function describeClosures(closedBy: readonly string[]): Array<{ code: string; sentence: string }> {
  return closedBy.map((code) => ({
    code,
    sentence: (CLOSURE_COPY as Record<string, string | undefined>)[code] ?? code,
  }));
}

/**
 * The patch that answers the server's one question with one of its options.
 *
 * The card used to send `{ baggageMode: option }` for every question, because
 * bags were the only thing ever asked about. The field is the QUESTION's.
 * Returns null for a question or a value this build cannot express as a
 * declaration — the card then sends nothing rather than a guess.
 */
export function questionPatch(question: ConstraintQuestion, value: unknown): LayoverConstraintPatch | null {
  if (question.field === 'baggageMode') {
    return typeof value === 'string' && (BAGGAGE_MODE_ORDER as string[]).includes(value)
      ? { baggageMode: value as BaggageMode }
      : null;
  }
  if (typeof value !== 'boolean') return null;
  if (question.field === 'airportChangeRequired') return { airportChangeRequired: value };
  if (question.field === 'recheckRequired') return { recheckRequired: value };
  return null;
}

/** Why the traveller is being asked: the sentence under the question, per field. */
const QUESTION_WHY: Record<DeclarableConstraintField, string> = {
  baggageMode:
    tr('layover.yourAnswerDecidesWhetherHaveTimeLeave'),
  airportChangeRequired:
    tr('layover.ifNextFlightLeavesFromDifferentAirport'),
  recheckRequired:
    tr('layover.onSeparateTicketsCheckAgainWhichTakes'),
};

export function questionWhy(field: string): string {
  return (QUESTION_WHY as Record<string, string | undefined>)[field] ?? QUESTION_WHY.baggageMode;
}

/**
 * What the dashboard says when the answers given AT THE START were not kept.
 *
 * `POST /airport/sessions` reports what it did with them and the client used
 * to throw that away, so a traveller who chose "Not sure" on the start sheet
 * landed on a dashboard that showed no sign their answer had not been stored.
 * Null when everything sent was kept (or nothing was reported).
 */
export function creationNote(constraints: LayoverCreationConstraints | null | undefined): string | null {
  if (!constraints) return null;
  if (constraints.stored === 'not_stored') {
    return tr('layover.yourBagDetailsWereNotSavedWhen');
  }
  return unsavedNote(constraints.unsaved);
}

/** The route-param value the start sheet hands the dashboard, or null when there is nothing to say. */
export function creationNoteParam(constraints: LayoverCreationConstraints | null | undefined): 'not_stored' | 'unsaved' | null {
  if (!constraints) return null;
  if (constraints.stored === 'not_stored') return 'not_stored';
  return constraints.unsaved.length > 0 ? 'unsaved' : null;
}

/** The sentence for a route-param value. An unknown value says nothing rather than something wrong. */
export function creationNoteForParam(param: string | null | undefined): string | null {
  if (param === 'not_stored') return creationNote({ stored: 'not_stored', reason: 'unknown', message: '', retryable: true });
  if (param === 'unsaved') return tr('layover.someWhatToldUsWhenStartedCould');
  return null;
}

/**
 * What the card says about the bags when NO four-way answer is stored — the
 * server kept (or only ever had) a boolean. Said as what is being COUNTED, not
 * as a mode the traveller never chose.
 */
export function legacyBaggageLine(baggageCharged: boolean): string {
  return baggageCharged
    ? tr('layover.timeCollectReCheckBagBeingCounted')
    : tr('layover.noBagTimeBeingCounted');
}

/**
 * The storage posture, said plainly, or null when there is nothing to say.
 * `session_booleans_only` is not an error and is not hidden: the traveller's
 * "not sure" is being kept as "bags to collect", and they should know that is
 * why it reads back that way.
 */
export function storageNote(answer: Pick<LayoverConstraintsAnswer, 'storage'>): string | null {
  return answer.storage === 'session_booleans_only'
    ? tr('layover.forNowWeCanOnlyKeepWhether')
    : null;
}

const FIELD_NAME: Record<DeclarableConstraintField, string> = {
  baggageMode: tr('layover.fieldBagDetails'),
  recheckRequired: tr('layover.fieldWhetherCheckInAgain'),
  airportChangeRequired: tr('layover.fieldWhetherChangeAirports'),
};

/** After a save: what could NOT be kept, as a sentence, or null when everything was. */
export function unsavedNote(unsaved: readonly DeclarableConstraintField[]): string | null {
  if (unsaved.length === 0) return null;
  const names = unsaved.map((f) => FIELD_NAME[f] ?? f);
  const list = formatList(names);
  return tr('layover.weCouldNotKeepYet', { list });
}

/** The mode a control should show as selected: the declared one, or none. */
export function selectedBaggageMode(answer: Pick<LayoverConstraintsAnswer, 'constraints'>): BaggageMode | null {
  return answer.constraints?.baggageMode ?? null;
}

export type PlanFitTone = 'fits' | 'unconfirmed' | 'unknown' | 'over' | 'blocked';

const PLAN_BLOCKED_TEXT = tr('layover.thisPlanLeavesAirportWeNotSuggesting');
/** A landside plan whose gate the server did not state — an older server, or a payload that lost the field. */
const PLAN_GATE_NOT_REPORTED: { code: string; sentence: string } = {
  code: 'gate_not_reported',
  sentence: tr('layover.weCouldNotConfirmWhetherLeavingAirport'),
};

/**
 * The plan's fit meter, as words — FIVE answers, and only one of them green.
 *
 * The meter read `usableMinutes` and nothing else, and the usable window is the
 * same number whether or not the traveller may leave the airport. So a plan
 * through the city read "fits with room", in green, under a verdict of "No —
 * stay airside" for a refused border. The server now folds the landside gate
 * into `fit` and says why in `landside`; this renders both.
 *
 *   fits         every leg stated, inside the window, and the gate is open.
 *   unconfirmed  it fits the clock and the gate is not open — said in amber,
 *                with the server's cautions.
 *   blocked      the plan leaves the airport and the gate is closed — said
 *                with the server's closures.
 *   over         the lower bound overflows. Arithmetic, and certain.
 *   unknown      a leg nobody stated — and ANY value this build has not been
 *                taught, which is never rendered as a fit.
 *
 * ── `fit: "fits"` IS NOT BELIEVED ON ITS OWN ─────────────────────────────────
 * A server that predates the gate sends `fit: "fits"` from the clock alone, with
 * no `landside` and no `hasLandsideStop` — and the hosted app runs such a build
 * while clients update independently. Trusting the word drew "fits with room"
 * in green under a refused border (PR #624's verification, item 1). So green
 * needs one of two things the payload must actually say:
 *
 *   - the plan never leaves the airport (no stop outside it, by the server's
 *     flag AND by the stops this screen holds — either saying "landside" wins);
 *   - or `landside.status === "open"`.
 *
 * A landside plan whose gate was not reported is `unconfirmed`. A landside plan
 * whose gate is reported closed is `blocked`, whatever `fit` says.
 *
 * `stops` are the stops the caller renders; `fmt` is its duration formatter,
 * passed in so this file keeps no runtime import of the theme.
 */
export function describePlanFit(
  planFit: PlanFit,
  stops: ReadonlyArray<{ insideAirport?: boolean | null }>,
  fmt: (minutes: number) => string,
): { tone: PlanFitTone; text: string; reasons: Array<{ code: string; sentence: string }> } {
  const stopCount = stops.length;
  const planned = tr('layover.plannedOfUsable', { totalPlannedMin: fmt(planFit.totalPlannedMin), usableMinutes: fmt(planFit.usableMinutes) });
  switch (planFit.fit) {
    case 'fits': {
      const leavesAirport = planFit.hasLandsideStop === true || stops.some((s) => s.insideAirport !== true);
      const status = planFit.landside?.status;
      if (!leavesAirport || status === 'open') {
        return { tone: 'fits', text: tr('layover.fitsWithRoom', { planned }), reasons: [] };
      }
      if (status === 'closed') {
        return { tone: 'blocked', text: PLAN_BLOCKED_TEXT, reasons: describeClosures(planFit.landside?.closedBy ?? []) };
      }
      return {
        tone: 'unconfirmed',
        text: tr('layover.itFitsClockButNotYesYet', { planned }),
        reasons: status === 'caution' ? describeCautions(planFit.landside?.cautions ?? []) : [PLAN_GATE_NOT_REPORTED],
      };
    }
    case 'over':
      return {
        tone: 'over',
        text: tr('layover.overTrimStopShorten', { count: stopCount, overflowMin: fmt(planFit.overflowMin) }),
        reasons: [],
      };
    case 'blocked':
      return {
        tone: 'blocked',
        text: PLAN_BLOCKED_TEXT,
        reasons: describeClosures(planFit.landside?.closedBy ?? []),
      };
    case 'unconfirmed':
      return {
        tone: 'unconfirmed',
        text: tr('layover.itFitsClockButNotYesYet', { planned }),
        reasons: describeCautions(planFit.landside?.cautions ?? []),
      };
    default:
      return {
        tone: 'unknown',
        text: tr('layover.atLeastOfUsable', { neededMin: fmt(planFit.neededMin), usableMinutes: fmt(planFit.usableMinutes), value: planFit.unstatedTravelStops > 0
            ? tr('layover.stopsHaveNoTravelTimeYetSo', { count: planFit.unstatedTravelStops })
            : tr('layover.partPlanHasNoTimeYetSo') }

),
        reasons: [],
      };
  }
}
