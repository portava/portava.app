/**
 * The limits a host types for an event. A field that is empty is no limit; one whose text cannot be read is a problem to
 * tell the host about, never "no limit": otherwise "20 pp" opens the event to everybody.
 */
import { lowerLimit, numberProblem, parseTypedInteger, parseTypedNumber, tr } from '../i18n/index.ts';

export interface TypedLimits { maxAttendees: string; ageMin: string; ageMax: string; trustScoreMin: string }

/** The limits as the server takes them. Only for texts without a problem. */
export const eventLimits = (typed: TypedLimits) => ({
  maxAttendees: parseTypedInteger(typed.maxAttendees) ?? undefined,
  ageMin: parseTypedInteger(lowerLimit(typed.ageMin)) ?? undefined,
  ageMax: parseTypedInteger(typed.ageMax) ?? undefined,
  trustScoreMin: parseTypedNumber(lowerLimit(typed.trustScoreMin), 2) ?? undefined,
});

export const capacityProblem = (typed: TypedLimits): string | null => numberProblem([tr('events.maxAttendeesField'), typed.maxAttendees]);
export const ageAndTrustProblem = (typed: TypedLimits): string | null => numberProblem(
  [tr('events.minAge'), lowerLimit(typed.ageMin)], [tr('events.maxAge'), typed.ageMax],
  [tr('events.minimumTrustScoreField'), lowerLimit(typed.trustScoreMin), 2],
);
