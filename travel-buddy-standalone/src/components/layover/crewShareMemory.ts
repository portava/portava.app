/**
 * What this phone knows of the traveller's own share with the crew: the one that ran when last looked, and the requests
 * to share that got no answer yet. It is kept outside the card, because a request can still arrive after the person has
 * left the screen and come back. Only times are kept, for one account and one layover; while nobody is signed in, only
 * for as long as the card is open.
 */
import { surelyElapsedMs, type Moment, type TimeGrant } from '../../lib/liveShareTime.ts';

/** A change without an answer at `at`. The server may go on with it, but no longer than `ms` after that. */
export interface LateChange { at: Moment; ms: number }

/** `grant`: until when it is said to run. `atMostMs`: after that it cannot run any more, even if no answer comes. */
export interface OwnShare { grant: TimeGrant; atMostMs: number }

export interface ShareAttempt extends LateChange {
  own: OwnShare;
  /** How many Stops had been answered when it was sent. */
  stops: number;
  /** The card that sent it still waits for the answer and shows that itself. */
  waiting: boolean;
}

export interface ShareMemory {
  /** From being sent until it is answered, or until an answered read settles it. Time alone does not: see `shareSeen`. */
  open: ShareAttempt[];
  /** The share that ran when last looked. While there is one, what a read shows need not be one of `open`. */
  own: OwnShare | null;
  /** How many Stops were answered. */
  stops: number;
  /** `own` is a request that arrived after a Stop was answered. */
  arrived: boolean;
}

const memories = new Map<string, ShareMemory>();

export function mayArrive(late: LateChange | null): boolean {
  return late !== null && surelyElapsedMs(late.at) < late.ms;
}
export function shareMayArrive(memory: ShareMemory): boolean {
  return memory.open.some(mayArrive);
}
function mayRun(own: OwnShare | null): own is OwnShare {
  return own !== null && surelyElapsedMs(own.grant.asked) < own.atMostMs;
}
/** A Stop was answered after this request had been sent. */
export function stoppedAfter(memory: ShareMemory, attempt: ShareAttempt): boolean {
  return memory.stops > attempt.stops;
}

export function shareMemory(account: string | undefined, sessionId: string): ShareMemory {
  const key = `${account} ${sessionId}`, memory = memories.get(key) ?? { open: [], own: null, stops: 0, arrived: false };
  memory.open = memory.open.filter((a) => mayArrive(a) || mayRun(a.own));
  for (const a of memory.open) a.waiting = false;
  if (account?.startsWith('u:')) memories.set(key, memory);
  return memory;
}

/**
 * The share that needs a Stop on the screen, or null. A request that may have arrived counts for as long as the share it
 * asks for could run; one that was stopped since, only once it can no longer be on its way: until then the text says so.
 */
export function shareToStop(memory: ShareMemory): OwnShare | null {
  if (mayRun(memory.own)) return memory.own;
  return memory.open.filter((a) => mayRun(a.own) && (stoppedAfter(memory, a) ? !mayArrive(a) : !a.waiting)).at(-1)?.own ?? null;
}

/** A share may run or may still arrive, so an answer that says nothing about it settles nothing. */
export function shareUnsettled(memory: ShareMemory): boolean {
  return shareToStop(memory) !== null || shareMayArrive(memory);
}

/**
 * What there is to say after a Stop that was answered. `may_arrive`: an earlier request may still come. `unchecked`: it
 * cannot any more, but no read has told whether it did. `arrived`: it did.
 */
export function afterStop(memory: ShareMemory): 'arrived' | 'may_arrive' | 'unchecked' | null {
  if (mayRun(memory.own)) return memory.arrived ? 'arrived' : null;
  const left = memory.open.filter((a) => (mayArrive(a) || mayRun(a.own)) && (stoppedAfter(memory, a) || !a.waiting));
  if (left.length === 0 || !left.every((a) => stoppedAfter(memory, a))) return null;
  return left.some(mayArrive) ? 'may_arrive' : 'unchecked';
}

export function shareSent(memory: ShareMemory, request: LateChange & { own: OwnShare }): ShareAttempt {
  const attempt = { ...request, stops: memory.stops, waiting: true };
  memory.open.push(attempt);
  return attempt;
}

/** Saved (`saved`: the share it made) or refused (null). */
export function shareAnswered(memory: ShareMemory, attempt: ShareAttempt, saved: OwnShare | null): void {
  memory.open = memory.open.filter((a) => a !== attempt);
  if (saved) Object.assign(memory, { own: saved, arrived: false });
}

/** `over`: the requests that could no longer arrive when Stop was pressed. Whatever came of them has ended. */
export function stopAnswered(memory: ShareMemory, over: ShareAttempt[]): void {
  memory.open = memory.open.filter((a) => !over.includes(a));
  Object.assign(memory, { own: null, stops: memory.stops + 1, arrived: false });
}

/**
 * What an answered read shows. `over`: the requests that could no longer arrive when it was asked for; only such a read
 * settles them. A share it shows is the answer to an open request only if it can be no other one.
 */
export function shareSeen(memory: ShareMemory, own: OwnShare | null, over: ShareAttempt[]): void {
  const { open } = memory, fresh = own !== null && memory.own === null;
  memory.arrived = own !== null && (memory.arrived || (fresh && open.length > 0 && open.every((a) => stoppedAfter(memory, a))));
  memory.own = own;
  memory.open = fresh && open.length === 1 ? [] : open.filter((a) => !over.includes(a));
}

/** The server says that this traveller is in no crew, so nobody is shown a share of theirs; or nothing was left to settle. */
export function shareGone(memory: ShareMemory): void {
  Object.assign(memory, { open: [], own: null, arrived: false });
}
