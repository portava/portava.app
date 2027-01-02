/**
 * What this phone knows of the traveller's own share with the crew: the one that ran when last looked, and the requests
 * to share that got no answer yet. It is kept outside the card, because a request can still arrive after the person has
 * left the screen and come back. Only times are kept, for one account and one layover; while nobody is signed in, only
 * for as long as the card is open.
 *
 * The phone's storage gets less: that a share may run, and until when (`cacheMayShare`). It is for an app that was closed
 * meanwhile, which must still be able to offer the Stop when no read is answered. It does not tell a share that ran from
 * a request without an answer, so after a start it is taken for such a request (`restored`).
 */
import { moment, pause, surelyElapsedMs, timeLeftMs, type Moment, type TimeGrant } from '../../lib/liveShareTime.ts';
import { cacheMayShare, LONGEST_MAY_SHARE_MS, readMayShareMs } from '../../lib/layoverPlanCache.ts';
import { layoverAccountRevision } from '../../lib/layoverOfflineStorage.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';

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
  /** Not a request that this app knows of: what was stored before it started. There may have been none. */
  restored?: true;
  /** `restored`, but nothing was read: the storage has not answered, so a record is only taken for there. */
  guessed?: true;
}

export interface ShareMemory {
  /** From being sent until it is answered, or until an answered read settles it. Time alone does not: see `shareSeen`. */
  open: ShareAttempt[];
  /** The share that ran when last looked. While there is one, what a read shows need not be one of `open`. */
  own: OwnShare | null;
  /** How many Stops were answered. */
  stops: number;
  /** `own` was first seen after a Stop was answered, while an earlier request could still have arrived. */
  arrived: boolean;
  /** Stop was pressed on this phone and no share was made or seen since, so an end needs no word from us. */
  stopPressed: boolean;
  /** When that Stop was answered: a read that began later shows another share. Null: it was not. */
  stopAnsweredAt: Moment | null;
  /** Something was learned since the app started, so the storage is not asked any more. */
  known: boolean;
  /** While the storage has not answered. */
  reading: Promise<void> | null;
  /** Where it is stored; null while nobody is signed in. `until`: what was stored last, undefined when that is not known. */
  store: { account: string; sessionId: string; revision: number; until?: number } | null;
  /** The open cards. */
  watchers: Set<() => void>;
}

const memories = new Map<string, ShareMemory>();
/** No request from before this can have been sent later. */
let started = moment();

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
  const key = `${account} ${sessionId}`;
  const memory: ShareMemory = memories.get(key) ?? { open: [], own: null, stops: 0, arrived: false, stopPressed: false, stopAnsweredAt: null, known: false, reading: null, store: null, watchers: new Set() };
  memory.open = memory.open.filter((a) => mayArrive(a) || mayRun(a.own));
  for (const a of memory.open) a.waiting = false;
  if (account?.startsWith('u:')) {
    memories.set(key, memory);
    memory.store = { account, sessionId, revision: layoverAccountRevision() };
    if (shareUnsettled(memory)) store(memory); // signing out has erased it, and the same person is back
  }
  return memory;
}

/** Calls `watcher` after every change, also one by a card that was left. Returns what ends it. */
export function watchShare(memory: ShareMemory, watcher: () => void): () => void {
  memory.watchers.add(watcher);
  return () => { memory.watchers.delete(watcher); };
}

function tell(memory: ShareMemory): void {
  for (const watcher of [...memory.watchers]) watcher();
}

function changed(memory: ShareMemory): void {
  memory.known = true;
  store(memory);
  tell(memory);
}

/** Stores until when a share may run, or erases it when none may. Not for somebody who has signed out since. */
function store(memory: ShareMemory): void {
  const at = memory.store, guessed = memory.open.some((a) => a.guessed);
  if (!at) return;
  const left = [memory.own, ...memory.open.filter((a) => !a.guessed).map((a) => a.own)].filter(mayRun).map((own) => own.atMostMs - surelyElapsedMs(own.grant.asked));
  const until = left.length > 0 ? Date.now() + Math.max(...left) : 0;
  if (guessed && until === 0) return; // what is stored was not read yet: a guess is not written over it, nor is it erased
  if (at.until !== undefined && (until === 0 ? at.until === 0 : Math.abs(at.until - until) < 5_000)) return; // each read says it again
  at.until = until;
  void cacheMayShare(at.account, at.sessionId, until, () => currentAccountKey() === at.account && layoverAccountRevision() === at.revision);
}

/**
 * After a start of the app: a share may run by what was stored, or a request for one may still arrive, for `lateMs` after
 * the start. What was learned otherwise counts instead.
 */
export function restoreShare(memory: ShareMemory, lateMs: number): Promise<void> {
  const at = memory.store;
  if (!at || !nothingKnown(memory)) return Promise.resolve();
  return memory.reading ??= readMayShareMs(at.account, at.sessionId).then((ms) => {
    memory.reading = null;
    const taken = memory.open.find((a) => a.restored); // `beforeAnswer` did not wait for this
    if (taken && ms > 0) Object.assign(taken, { own: mayRunFor(ms), guessed: undefined });
    else if (taken) memory.open = memory.open.filter((a) => a !== taken);
    else if (ms > 0 && nothingKnown(memory)) return takeStored(memory, lateMs, ms);
    if (taken) changed(memory);
  });
}

function nothingKnown(memory: ShareMemory): boolean {
  return !memory.known && memory.own === null && memory.open.length === 0;
}
/** It may run; that it does, nobody has said. */
function mayRunFor(ms: number): OwnShare {
  return { grant: { asked: moment(), ms: 0 }, atMostMs: ms };
}
function takeStored(memory: ShareMemory, lateMs: number, ms: number, guessed?: true): void {
  memory.open.push({ at: started, ms: lateMs, own: mayRunFor(ms), stops: memory.stops, waiting: false, restored: true, guessed });
  tell(memory);
}

/** How long an answered read waits for the storage. */
const STORAGE_ANSWER_MS = 2_000;

/**
 * Before an answered read is looked at, which would erase what is stored. One that shows my share (`shown`) does not
 * wait, any other only for a short time. A storage that has not answered by then may hold a record, so one is taken for
 * there until it does. `off`: when a read began that is answered with "switched off". Such answers never settle anything, so
 * once no request from before the start can arrive any more, the first of them ends what was only taken for there.
 */
export async function beforeAnswer(memory: ShareMemory, lateMs: number, shown: boolean, off: Moment | null): Promise<void> {
  if (!shown) {
    const answered = new AbortController();
    await Promise.race([restoreShare(memory, lateMs), pause(STORAGE_ANSWER_MS, answered.signal)]);
    answered.abort();
  }
  if (!memory.reading) return;
  if (off && off.steady - started.steady >= lateMs) dropGuess(memory);
  else if (nothingKnown(memory)) takeStored(memory, lateMs, LONGEST_MAY_SHARE_MS, true);
}

/** The storage may still answer, so it is written only when something was learned since the start. */
function dropGuess(memory: ShareMemory): void {
  if (!memory.open.some((a) => a.guessed)) return;
  memory.open = memory.open.filter((a) => !a.guessed);
  if (memory.known) store(memory);
  tell(memory);
}

/** As if the app had been closed: only what is stored is left. */
export function _forgetShareMemoryForTests(): void { memories.clear(); started = moment(); }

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
 * cannot any more, but no read has told whether it did. `arrived`: a share runs that may be it. `..._before_start`: the same
 * when only what was stored is left, so that nobody knows whether there was a request. `before_start`: it may arrive, and Stop was not
 * answered since the start.
 */
export function afterStop(memory: ShareMemory): 'arrived' | 'may_arrive' | 'unchecked' | 'before_start' | 'may_arrive_before_start' | 'unchecked_before_start' | null {
  if (mayRun(memory.own)) return memory.arrived ? 'arrived' : null;
  const left = memory.open.filter((a) => (mayArrive(a) || mayRun(a.own)) && (stoppedAfter(memory, a) || !a.waiting));
  if (left.length === 0) return null;
  const restored = left.every((a) => a.restored), arriving = left.some(mayArrive);
  if (!left.every((a) => stoppedAfter(memory, a))) return restored && arriving ? 'before_start' : null;
  if (restored) return arriving ? 'may_arrive_before_start' : 'unchecked_before_start';
  return arriving ? 'may_arrive' : 'unchecked';
}

export function shareSent(memory: ShareMemory, request: LateChange & { own: OwnShare }): ShareAttempt {
  const attempt = { ...request, stops: memory.stops, waiting: true };
  memory.stopPressed = false;
  memory.open.push(attempt);
  changed(memory);
  return attempt;
}

/** The app waits no longer, or the server could not say whether it was saved. It may still arrive, as `request` says. */
export function shareUnanswered(memory: ShareMemory, attempt: ShareAttempt, request: LateChange & { own: OwnShare }): void {
  Object.assign(attempt, request, { waiting: false });
  changed(memory);
}

/** Saved (`saved`: the share it made) or refused (null). */
export function shareAnswered(memory: ShareMemory, attempt: ShareAttempt, saved: OwnShare | null): void {
  memory.open = memory.open.filter((a) => a !== attempt);
  if (saved) Object.assign(memory, { own: saved, arrived: false });
  changed(memory);
}

/** `over`: the requests that could no longer arrive when Stop was pressed. Whatever came of them has ended. */
export function stopAnswered(memory: ShareMemory, over: ShareAttempt[]): void {
  memory.open = memory.open.filter((a) => !over.includes(a));
  Object.assign(memory, { own: null, stops: memory.stops + 1, arrived: false, stopAnsweredAt: moment() });
  changed(memory);
}

/**
 * What an answered read shows. `over`: the requests that could no longer arrive when it was asked for; only such a read
 * settles them. A share it shows settles none: nothing tells it from one that was made on another phone, and then the
 * request may still arrive. For what was stored before the start the time counts from there: `asked`, when this read began,
 * and `lateMs`, for how long a request can arrive, as the answer says.
 * Returns whether the share that ran when last looked is gone too early: see `goneEarly`.
 */
export function shareSeen(memory: ShareMemory, own: OwnShare | null, over: ShareAttempt[], asked: Moment, lateMs: number): boolean {
  const { open } = memory, fresh = own !== null && memory.own === null, early = own === null && goneEarly(memory);
  const settled = (a: ShareAttempt) => (a.restored ? asked.steady - a.at.steady >= lateMs : over.includes(a));
  if (own && memory.stopAnsweredAt && asked.steady > memory.stopAnsweredAt.steady) Object.assign(memory, { stopPressed: false, stopAnsweredAt: null });
  memory.arrived = own !== null && (memory.arrived || (fresh && open.length > 0 && open.every((a) => stoppedAfter(memory, a))));
  memory.own = own;
  for (const a of open) if (a.restored) a.ms = lateMs;
  memory.open = open.filter((a) => !settled(a));
  changed(memory);
  return early;
}

/**
 * The question left the phone before my share was known: another card may have asked while it was being saved. An answer
 * without my share says nothing of it then.
 */
export function askedBefore(memory: ShareMemory, asked: Moment): boolean {
  return memory.own !== null && asked.steady < memory.own.grant.asked.steady;
}

/** For an answered read that does not show it: my share had time left, and no Stop on this phone was meant for it. */
function goneEarly(memory: ShareMemory): boolean {
  return memory.own !== null && !memory.stopPressed && timeLeftMs(memory.own.grant) > 0;
}

/** The server says that this traveller is in no crew, so nobody is shown a share of theirs; or nothing was left to settle. Returns the same as `shareSeen`. */
export function shareGone(memory: ShareMemory): boolean {
  if (memory.reading && nothingKnown(memory)) return false; // the storage has not answered: what it may hold is not erased
  const early = goneEarly(memory);
  Object.assign(memory, { open: [], own: null, arrived: false });
  changed(memory);
  return early;
}
