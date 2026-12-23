import { newClientEventId } from '../../../services/clientEventId.ts';
import type { SendableKind } from './kindsApi.ts';

/** One typed message on its way to the chat: the id that every repetition carries. */
export interface TypedAttempt {
  readonly clientId: string;
  readonly content: string;
  readonly at: number;
  readonly payload: unknown;
  /** Its place among all presses, counted anew at every repetition. */
  pressed: number;
  /** An earlier answer was lost, so the message may be in the chat. */
  unconfirmed?: true;
  /** While it waits for an answer: whether the person has pressed Cancel since. */
  cancelled?: () => boolean;
}

/**
 * How long the same words still count as the same try. A status is short: who says
 * "I need help" again some minutes later wants it to be heard again. So is a timed
 * location: answered with the first share it would end earlier than was asked for.
 */
const SAME_TRY_MS = 30 * 60_000, SHORT_TRY_MS = 2 * 60_000;
const tryFor = (kind: SendableKind, payload: unknown) =>
  kind === 'SAFETY' || (kind === 'LOCATION' && (payload as { expiresAt?: unknown } | null)?.expiresAt) ? SHORT_TRY_MS : SAME_TRY_MS;

let presses = 0;
let kept: { account: string | undefined; tries: Map<string, TypedAttempt> } | null = null;

/**
 * What the person chose, without what the sheet makes new at every press: the id
 * of a Memory Note, and the end of a timed location, which is counted from now.
 */
function contentOf(payload: unknown, now: number): string {
  return JSON.stringify(payload, (key, value: unknown) => {
    if (key === 'memoryNoteId') return undefined;
    return key === 'expiresAt' && typeof value === 'string' ? Math.round((Date.parse(value) - now) / 60_000) : value;
  });
}

/**
 * The last try of this kind in this chat when it said the same and was not answered
 * yet, otherwise a new one. The sheets close and the screens go in between, so the
 * tries are kept here, until another account sends. A try that was cancelled and
 * waits for its answer is not joined: the person may still take that one back, and
 * this would delete what they send now.
 */
export function typedAttempt(account: string | undefined, threadId: string, kind: SendableKind, payload: unknown, now = Date.now()): { attempt: TypedAttempt; payload: unknown; end: () => void; confirmed: () => void } {
  if (!kept || kept.account !== account) kept = { account, tries: new Map() };
  const { tries } = kept;
  const key = `${threadId} ${kind}`;
  const content = contentOf(payload, now);
  const before = tries.get(key);
  const same = before && !before.cancelled?.() && before.content === content && now - before.at < tryFor(kind, payload) ? before : null;
  const attempt = same ?? { clientId: newClientEventId(), content, at: now, payload, pressed: 0 };
  attempt.pressed = ++presses;
  tries.set(key, attempt);
  const end = () => { if (tries.get(key) === attempt) tries.delete(key); };
  return {
    attempt,
    // The server compares a repetition with the message, so the note keeps the id of the first try.
    payload: same && kind === 'MEMORY_NOTE' ? same.payload : payload,
    end,
    /**
     * The chat has it. A status also ends every status of this chat pressed before it: "I need help" after a
     * confirmed "I'm OK" or "Arrived" is a new call, not the repetition of one whose answer was lost before that.
     */
    confirmed: () => {
      end();
      if (kind !== 'SAFETY') return;
      const chat = threadId.split(' ')[0];
      for (const [other, before] of tries) {
        if (other.startsWith(`${chat} `) && other.endsWith(' SAFETY') && before.pressed < attempt.pressed) tries.delete(other);
      }
    },
  };
}
