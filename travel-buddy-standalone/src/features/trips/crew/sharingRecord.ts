/**
 * What this phone knows about one person's location sharing on one trip: the last answers, and every change that was
 * SENT and may still arrive. Kept outside the section, so it survives the background, a new mount and a failed token
 * refresh, and ends with the login.
 *
 * A change is open from the moment it is sent until the server's definite answer to that very request (yes, or a
 * refusal), or until it can no longer arrive. While it is open, a read proves nothing about it: what it shows may come
 * from another phone, and this change may still arrive. Once it is over, a read that began afterwards decides.
 *
 * A read without an answer is kept as that, never as an answer.
 */
import { captureOwnerWhileAnonymous } from '../../../services/observedOwnerSnapshot.ts';
import { elapsedMs, moment, surelyElapsedMs, timeGrant, timeLeftMs, type Moment, type TimeGrant } from '../../../lib/liveShareTime.ts';
import type { ActiveLiveShare, CrewPreferences } from './tripCrewLocation.ts';

/**
 * How long after this phone gave up on a request the change may still arrive. A newer server begins no write later than
 * it says (`lateWriteSeconds`, counted from the arrival); fifteen seconds are for what is still on its way to it. An
 * older server says nothing: there five minutes, the longest that its host lets one request run and that one of its
 * database requests waits for an answer.
 */
export const LATE_UNKNOWN_MS = 5 * 60_000;
const ON_ITS_WAY_MS = 15_000;

export type SettingKey = 'ghostModeEnabled' | 'defaultVisibility';
export type Setting = Partial<Pick<CrewPreferences, SettingKey>>;
export interface Change {
  kind: 'start' | 'stop' | SettingKey;
  value?: CrewPreferences[SettingKey];
  /** How long a share would run, for an older server that says nothing about the share of somebody who is no member. */
  durationMs?: number;
  /** For how long after `gaveUp` it may still arrive. */
  lateMs: number;
  /** The request has ended on this phone without a definite answer. Before that, it is on its way. */
  gaveUp?: Moment;
  /** It cannot arrive any more, but nobody has looked since. */
  over: boolean;
  /** Of a start: a share that was not there before has shown up since, probably this one. */
  seen?: boolean;
  /** Another change of the same setting was open at the same time, so nobody knows which one the server took last. */
  crossed: boolean;
  /** Of a Stop: the starts that could not arrive any more when it was sent, so it ends them for certain. */
  ends?: Change[];
  /** Of a Stop: how many starts were sent before it. It says nothing about a later one. */
  starts?: number;
}

type Share = Pick<ActiveLiveShare, 'sessionId' | 'expiresAt' | 'secondsRemaining'>;
/** What the server last said about this account's shares. `end`: of the share that was last seen running. `unsure`: it
 * says that this person is not a member, but not whether their own share runs. */
interface Shares { is: 'unread' | 'read' | 'unanswered' | 'not_member'; running: ActiveLiveShare[]; end?: { at: string; left: TimeGrant }; unsure?: boolean }
const UNREAD: Shares = { is: 'unread', running: [] };

export interface SharingRecord {
  readonly login: { isCurrent(): boolean };
  prefs: CrewPreferences | null;
  /** The last question about the settings got no answer, so `prefs` may be out of date. */
  prefsOld: boolean;
  shares: Shares; /** What came with the shares: true while Settings hide this person from everybody, null when nobody could check. */ paused?: boolean | null;
  changes: Change[];
  /** Rises with every change that is sent or ends: an answer to an earlier question no longer counts. */
  revision: number;
  /** Stop was pressed while a start was open. It is the last word, so it is sent again once the start has ended. */
  stopWanted: boolean;
  /** A start has ended while a Stop was on its way, which may have come before it. */
  stopAgain: boolean;
  stoppedItself?: Moment;
  /** When a Stop was confirmed, if nothing was started here since (see `justStopped`). */
  stopped?: Moment;
  /** Since when no section shows this record. */
  hidden?: Moment;
  /** An older server lets only members stop. */
  stopRefused: boolean;
  /** What the person learns once, until Refresh or the next choice. */
  settingsNotice: Setting | null;
  sharesNotice: 'start' | 'stop' | 'ended' | null;
  listeners: Set<(ask: boolean) => void>;
  /** What was chosen last, until a read shows it or it can no longer come. */
  wanted: Setting;
  sessions: Set<string>;
  starts: number;
  lateMs?: number;
}

export function newRecord(login: SharingRecord['login']): SharingRecord {
  return { login, prefs: null, prefsOld: false, shares: UNREAD, changes: [], revision: 0, stopWanted: false, stopAgain: false, stopRefused: false,
    settingsNotice: null, sharesNotice: null, listeners: new Set(), wanted: {}, sessions: new Set(), starts: 0 };
}

const records = new Map<string, SharingRecord>();
/** The record of this login for this trip. Null while nobody is known to be signed in. */
export function recordFor(tripId: string): SharingRecord | null {
  for (const [id, record] of records) if (!record.login.isCurrent()) records.delete(id);
  const kept = records.get(tripId);
  if (kept) return kept;
  const login = captureOwnerWhileAnonymous(); // also while Discovery is not anonymous: it ends with the login alone
  if (!login) return null;
  const record = newRecord(login);
  records.set(tripId, record);
  return record;
}

/** `ask`: something has ended, so whoever shows this record reads again. */
export function tell(record: SharingRecord, ask = false): void {
  for (const listener of [...record.listeners]) listener(ask);
}

/** Nothing about the shares and settings stays in view while the section is hidden. The open changes do. */
export function forgetAnswers(record: SharingRecord): void {
  record.prefs = null; record.prefsOld = false; record.paused = undefined;
  record.shares = { ...UNREAD, end: record.shares.end };
  record.hidden = moment();
}
/** A section shows this record. One that is only mounted anew, after a failed token refresh, was open all the time.
 * What was learned while no section was there, such as the answer to a Stop, may be hours old: it is read again. */
export function shown(record: SharingRecord): void {
  if (record.hidden) record.shares = { ...UNREAD, end: record.shares.end };
  if (record.hidden && elapsedMs(record.hidden) >= 1_000) record.stopped = undefined;
  record.hidden = undefined;
}

/** For how long a confirmed Stop speaks for itself when a read gets no answer: two polls. Later, or after the section
 * was away, a share may have been started on another phone. */
const STOP_HOLDS_MS = 60_000;
/** The rest of that time, or 0. */
export const justStopped = (record: SharingRecord) => (record.stopped && !hasStart(record) ? Math.max(0, STOP_HOLDS_MS - elapsedMs(record.stopped)) : 0);

export const isSetting = (change: Change): change is Change & { kind: SettingKey } => change.kind !== 'start' && change.kind !== 'stop';
export const onItsWay = (change: Change) => !change.gaveUp && !change.over;
export const hasStart = (record: SharingRecord) => record.changes.some(c => c.kind === 'start');
const shownElsewhere = (record: SharingRecord, change: Change) => isSetting(change) && record.prefs?.[change.kind] !== change.value;
/** The changes of settings that may turn out differently from what is shown. */
export const unsettled = (record: SharingRecord) => record.changes.filter(c => shownElsewhere(record, c));
export const showsMore = (change: Change) => change.value === false || (change.kind === 'defaultVisibility' && change.value !== 'hidden');

function drop(record: SharingRecord, gone: (change: Change) => boolean): boolean {
  const before = record.changes.length;
  record.changes = record.changes.filter(c => !gone(c));
  return record.changes.length < before;
}

export function noteLateWrite(record: SharingRecord, answer: unknown): void {
  const seconds = (answer as { lateWriteSeconds?: unknown } | null | undefined)?.lateWriteSeconds;
  record.lateMs = typeof seconds === 'number' && seconds >= 0 && Number.isFinite(seconds) ? seconds * 1000 + ON_ITS_WAY_MS : undefined;
}

export function sent(record: SharingRecord, what: Pick<Change, 'kind' | 'value' | 'durationMs'>): Change {
  const { kind, value } = what;
  if (kind === 'stop') drop(record, c => c.kind === 'stop'); // whichever Stop arrives is as good
  const same = record.changes.filter(c => c.kind === kind);
  const change: Change = { ...what, lateMs: record.lateMs ?? LATE_UNKNOWN_MS, over: false, crossed: same.length > 0 };
  for (const other of same) other.crossed = true;
  if (kind === 'start') { record.starts++; record.stopWanted = record.stopAgain = record.stopRefused = false; record.stopped = undefined; record.sharesNotice = null; }
  else if (kind === 'stop') { record.sharesNotice = null; change.starts = record.starts; markOver(record); change.ends = record.changes.filter(c => c.kind === 'start' && c.over); if (hasStart(record)) record.stopWanted = true; }
  else { Object.assign(record.wanted, { [kind]: value }); record.settingsNotice = null; }
  record.changes.push(change);
  record.revision++;
  return change;
}

/** The request has ended. `unclear`: without a definite answer, so the change may still arrive. */
export function ended(record: SharingRecord, change: Change, how: 'done' | 'refused' | 'unclear', share?: ActiveLiveShare): void {
  record.revision++;
  const open = record.changes.includes(change); // if not, a Stop has ended it
  if (change.kind === 'start') {
    if (open && share && !record.sessions.has(share.sessionId)) { record.sessions.add(share.sessionId); record.shares = seen([share], moment()); record.sharesNotice = null; }
    if (open && how === 'refused') { drop(record, c => c === change); if (!hasStart(record)) { if (!record.stopWanted) record.sharesNotice = 'start'; record.stopWanted = false; } }
    else if (how === 'done') { if (share) drop(record, c => c === change); else change.over = true; }
  } else if (change.kind === 'stop') {
    if (how === 'done') {
      drop(record, c => c === change || change.ends!.includes(c));
      if (record.stopAgain || record.starts !== change.starts) return; // it may have come before a start that was sent or has ended meanwhile
      record.shares = { ...seen([], moment()), is: record.shares.is === 'not_member' ? 'not_member' : 'read' }; // true now; an open start may change it
      if (!hasStart(record)) { record.stopped = moment(); record.stopWanted = false; }
    } else if (how === 'refused') change.over = true;
  } else if (open && isSetting(change)) {
    if (how === 'done' && change.crossed) change.over = true;
    else if (how !== 'unclear') {
      drop(record, c => c === change);
      const left = record.changes.filter(c => c.kind === change.kind).pop();
      Object.assign(record.wanted, { [change.kind]: left?.value });
      if (how === 'refused') record.settingsNotice = { [change.kind]: change.value };
      else record.prefs = record.prefs && { ...record.prefs, [change.kind]: change.value };
    }
  }
  if (how === 'unclear') change.gaveUp = moment();
}

/** An older server lets only members stop. */
export function stopTurnedAway(record: SharingRecord, change: Change): void {
  drop(record, c => c === change);
  record.stopRefused = true; record.stopWanted = record.stopAgain = false;
}

/** Marks what can no longer arrive. Only as a read begins (or a Stop is sent, which no earlier read survives), so that
 * no answer from before that decides about it. */
export function markOver(record: SharingRecord): void {
  for (const c of record.changes) if (c.gaveUp && surelyElapsedMs(c.gaveUp) >= c.lateMs) c.over = true;
}
/** When the next change can no longer arrive. */
export function nextOverMs(record: SharingRecord): number | null {
  const left = record.changes.flatMap(c => (c.gaveUp && !c.over ? [c.lateMs - surelyElapsedMs(c.gaveUp)] : []));
  return left.length ? Math.max(0, Math.min(...left)) : null;
}

export function settingsRead(record: SharingRecord, prefs: CrewPreferences): void {
  drop(record, c => isSetting(c) && c.over);
  record.prefs = prefs; record.prefsOld = false;
  for (const kind of ['ghostModeEnabled', 'defaultVisibility'] as const) {
    const wanted = record.wanted[kind], there = wanted === prefs[kind], open = record.changes.filter(c => c.kind === kind);
    if (record.settingsNotice?.[kind] === prefs[kind]) record.settingsNotice = null; // by now it is, from another phone
    if (wanted === undefined || (there ? open.length : open.some(c => c.value === wanted))) continue; // that may still change
    if (!there) record.settingsNotice = { [kind]: wanted };
    record.wanted[kind] = undefined;
  }
}
/** Without an answer the last settings stay, and with them the controls to hide, unless this person may be more visible. */
export function settingsUnread(record: SharingRecord, refused: boolean): void {
  if (refused || unsettled(record).some(showsMore)) record.prefs = null;
  record.prefsOld = record.prefs !== null;
}

function seen(running: ActiveLiveShare[], asked: Moment): Shares {
  const last = [...running].sort((a, b) => Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0];
  return { is: 'read', running, end: last && { at: last.expiresAt, left: timeGrant(last, asked)! } };
}

/** An end this much before the time that was told is no end by the clock. */
const EARLY_MS = 10_000;
/** A share that was last seen running is gone before its time, and nothing that this phone sent can have ended it. The person
 * still counts on being seen. Who or what ended it is not known here: another phone of theirs, too. */
const endedByOthers = (record: SharingRecord) => !!record.shares.end && timeLeftMs(record.shares.end.left) > EARLY_MS
  && !record.stopWanted && !record.changes.some(c => c.kind === 'start' || c.kind === 'stop');

export function sharesRead(record: SharingRecord, running: ActiveLiveShare[], asked: Moment): void {
  const lost = !running.length && endedByOthers(record);
  const started = running.some(s => !record.sessions.has(s.sessionId));
  for (const { sessionId } of running) record.sessions.add(sessionId);
  if (started) for (const c of record.changes) if (c.kind === 'start') c.seen = true;
  const missed = !record.changes.some(c => c.seen) && drop(record, c => c.kind === 'start' && c.over) && !running.length;
  drop(record, c => c.kind === 'start' && c.over);
  if (running.length) {
    record.stopped = undefined;
    if (record.sharesNotice !== 'stop') record.sharesNotice = null;
    if (drop(record, c => c.kind === 'stop' && c.over)) record.sharesNotice = 'stop';
  } else if (!hasStart(record)) {
    drop(record, c => c.kind === 'stop');
    record.sharesNotice = missed && !record.stopWanted ? 'start' : lost ? 'ended' : record.sharesNotice === 'stop' ? null : record.sharesNotice;
    record.stopWanted = record.stopAgain = false;
  }
  record.shares = seen(running, asked);
}
/** Without an answer nothing is known, also after a Stop: `justStopped` only holds the warning back for a while. */
export function sharesUnread(record: SharingRecord): void { record.paused = undefined; // it may have been switched on again elsewhere
  if (record.shares.is !== 'not_member') record.shares = { is: 'unanswered', running: [], end: record.shares.end };
}
/** Of two questions asked together the settings were answered, so this person is a member by now, and the shares were
 * not: an earlier 'not a member' says nothing about them any more. */
export function joinedSince(record: SharingRecord): void {
  if (record.shares.is === 'not_member') record.shares = { is: 'unanswered', running: [], end: record.shares.end };
}

/** This person is not a joined member. A newer server says whether their own share still runs (`ownShare`), or that it
 * could not find out (`ownShareUnread`). */
export function notMember(record: SharingRecord, answer: unknown, asked: Moment): void {
  const { end } = record.shares, { ownShare: own, ownShareUnread: unread } = (answer ?? {}) as { ownShare?: Share | null; ownShareUnread?: boolean };
  record.prefs = null; record.prefsOld = false; record.settingsNotice = null;
  const { is, unsure } = record.shares, unknown = !answer && !record.stopRefused && (is === 'unread' || is === 'unanswered' || unsure); // a refused change says nothing about the share
  if (unread === true || unknown) { record.shares = { is: 'not_member', running: [], unsure: true }; return; } // nothing is settled by that
  if (own === null || (own && typeof own.sessionId === 'string' && Number.isFinite(Date.parse(own.expiresAt)))) {
    sharesRead(record, own ? [{ userId: '', visibilityLevel: '', startedAt: '', ...own }] : [], asked);
    record.shares.is = 'not_member';
    return;
  }
  // An older server: only the end is known, and of a start that got no answer the latest possible one.
  const late = record.changes.filter(c => c.kind === 'start' && c.over).map(c => c.durationMs ?? 0);
  drop(record, c => c.over && !isSetting(c));
  const guess = late.length ? { at: new Date(Date.now() + Math.max(...late)).toISOString(), left: { asked: moment(), ms: Math.max(...late) } } : undefined;
  record.shares = { is: 'not_member', running: [], end: guess ?? (end && timeLeftMs(end.left) > 0 ? end : undefined) };
}

/** The trips where a start of this login may still arrive. It would share after the login has ended as well. */
export function startsToCome(): string[] {
  const open = (c: Change) => c.kind === 'start' && !c.over && !(c.gaveUp && surelyElapsedMs(c.gaveUp) >= c.lateMs);
  return [...records].flatMap(([tripId, record]) => (record.login.isCurrent() && record.changes.some(open) ? [tripId] : []));
}
