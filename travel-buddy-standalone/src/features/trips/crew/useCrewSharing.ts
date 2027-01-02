import { useCallback, useEffect, useRef, useState } from 'react';
import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { captureOwnerWhileAnonymous } from '../../../services/observedOwnerSnapshot.ts';
import { signedInAccount } from '../../../services/missingToken.ts';
import { answerWithin } from '../../../lib/answerWithin.ts';
import { elapsedMs, moment, timeLeftMs } from '../../../lib/liveShareTime.ts';
import {
  getCrewPreferences, getActiveLiveShares, startLiveShare, stopLiveShare, enableGhostMode, disableGhostMode, updateCrewPreferences,
  type CrewPreferences, type ActiveLiveShare,
} from './tripCrewLocation.ts';
import * as sharing from './sharingRecord.ts';
import type { Change, SharingRecord } from './sharingRecord.ts';

type Owner = Pick<MessagingOwnerRequest, 'ownerId' | 'isCurrent' | 'invalidate'>;

/** Whose shares and settings these are. A failed token refresh makes Discovery anonymous while the account is still
 * signed in and may be sharing: then its login says so, and ends this owner when it ends. */
function captureOwner(): Owner | null {
  const owner = captureMessagingOwnerRequest();
  if (owner) return owner;
  const login = captureOwnerWhileAnonymous(), account = signedInAccount();
  if (!login || !account) return null;
  let valid = true;
  return { ownerId: account.slice('u:'.length), isCurrent: () => valid && login.isCurrent(), invalidate: () => { valid = false; } };
}

/** A request may stay open without an answer; after this it counts as unanswered, and the controls work again. */
export const ANSWER_LIMIT_MS = 15_000;
/** A Stop that is sent again by itself does not follow the last one at once, when the server turns it away. */
const STOP_AGAIN_MS = 10_000;

/** Why this account's shares are not known. `notMember`: the server says that this person is not a joined member of the
 * trip. `until`: when their own share ends at the latest; `running`: the server says that it does run; `unsure`: it could
 * not find out. */
export type SharesUnknown = 'unanswered' | { notMember: true; until?: string; running: boolean; unsure: boolean; stopRefused: boolean };

type Setting = { ghostModeEnabled: boolean } | { defaultVisibility: CrewPreferences['defaultVisibility'] };
type Answer = { ok: true; data: { ok?: boolean } } | { ok: false; temporary?: boolean; unheard?: true; code?: string; body?: unknown } | null;
/** Anything but a plain yes, a refusal or "surely not started" leaves it open whether the change is made, now or later. */
const howItEnded = (result: Answer) => (result?.ok ? (result.data?.ok === true ? 'done' : 'unclear') : result && !result.unheard && (!result.temporary || (result.body as { reason?: unknown } | undefined)?.reason === 'not_started') ? 'refused' : 'unclear');
const isNotMember = (result: Answer) => result?.ok === false && result.code === 'not_member';

/** Every Stop goes through here, also one that is pressed outside the crew section (CrewSharesInView): a share that the
 * record saw running and that is gone without a Stop is told as ended by somebody else. */
export async function sendStop(tripId: string, record: SharingRecord): Promise<Answer> {
  const change = sharing.sent(record, { kind: 'stop' });
  sharing.tell(record);
  const result = await answerWithin(ANSWER_LIMIT_MS, signal => stopLiveShare(tripId, signal), null);
  if (!record.login.isCurrent()) return null;
  if (isNotMember(result)) { sharing.stopTurnedAway(record, change); sharing.notMember(record, undefined, moment()); }
  else sharing.ended(record, change, howItEnded(result));
  if (record.stopAgain) { record.stopAgain = false; stopItself(tripId, record, true); }
  sharing.tell(record, true);
  return result;
}

/** Stop was the person's last word, but the start may have come after it. `now`: that start has just ended. */
function stopItself(tripId: string, record: SharingRecord, now = false): void {
  if (!record.stopWanted) return;
  if (record.changes.some(c => c.kind === 'stop' && sharing.onItsWay(c))) { record.stopAgain ||= now; return; }
  if (!now && record.stoppedItself && elapsedMs(record.stoppedItself) < STOP_AGAIN_MS) return;
  record.stoppedItself = moment();
  void sendStop(tripId, record);
}

const START_OPEN = 'Your request to share is not confirmed yet. You may be visible to the people you chose.';
const START_STOPPED = 'Your request to share may still arrive after your Stop, so you may be visible. While this screen is open, it is stopped as soon as it shows up.';
const EARLIER_START = 'Your earlier request to share may still arrive, so this one was not sent. Close this and press Stop sharing, or try again later.';
const SETTINGS_OLD = 'Could not check your location settings again. If you changed them on another phone, you may be visible.';
const NOTICES = {
  start: 'Your request to share was not confirmed. Nothing is being shared now.',
  stop: 'Could not confirm that sharing stopped. It is still on. Try again.',
  ended: 'Your location share ended before its time, so nobody can see you through it any more.',
};

function settingsWarnings(record: SharingRecord): string[] {
  const open = sharing.unsettled(record), more = open.some(sharing.showsMore);
  if (open.some(c => !sharing.onItsWay(c))) {
    const late = open.some(c => c.gaveUp && !c.over); // otherwise the next read decides
    return ['Could not confirm the change. Check your location settings again.',
      ...(late ? [more ? 'It may still arrive, so you may be visible.' : 'It may still arrive.'] : more ? ['You may be visible.'] : []), ...(record.prefsOld && !more ? [SETTINGS_OLD] : [])];
  }
  if (more) return ['Saving. You may already be visible.'];
  return [...(record.settingsNotice ? [`Your last change is not in effect.${record.prefs && !record.prefsOld ? ' The settings below are current.' : ''}`] : []),
    ...(record.prefsOld ? [SETTINGS_OLD] : [])];
}

export function useCrewSharing(tripId: string) {
  const [nobody] = useState(() => sharing.newRecord({ isCurrent: () => true })); // while nobody is known to be signed in
  const [record, setRecord] = useState(nobody);
  const [, redraw] = useState(0);
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState(''); // why the last press changed nothing
  const [signInWarning, setSignInWarning] = useState('');
  const current = useRef<{ owner: Owner | null; record: SharingRecord } | null>(null);
  const reads = useRef(0);

  /** `quiet`: nobody asked for it, so nothing on screen changes until there is an answer. */
  const read = useCallback((quiet = false) => {
    const now = current.current;
    if (!now?.owner?.isCurrent()) {
      setLoading(false);
      if (now?.record.shares.is === 'unread') { sharing.sharesUnread(now.record); redraw(n => n + 1); }
      return;
    }
    const { owner, record: r } = now, id = ++reads.current, asked = moment(), revision = r.revision;
    sharing.markOver(r);
    const valid = () => id === reads.current && owner.isCurrent();
    /** An answer to a question from before a change was sent, or before it ended, says nothing: ask again. */
    const counts = () => { if (!valid()) return false; if (r.revision === revision) return true; read(true); return false; };
    let member = false, silent = false; // of these two questions: the settings were answered, the shares were not
    if (!quiet) setLoading(true);
    const preferences = answerWithin(ANSWER_LIMIT_MS, signal => getCrewPreferences(tripId, signal), null).then(result => {
      if (!counts()) return;
      if (result?.ok && typeof result.data?.ghostModeEnabled === 'boolean'
        && ['hidden','city_only','neighborhood','nearby','arrived_only'].includes(result.data.defaultVisibility)) {
        sharing.noteLateWrite(r, result.data);
        sharing.settingsRead(r, result.data);
        member = true;
      } else sharing.settingsUnread(r, result !== null && !result.ok && !result.temporary);
      sharing.tell(r);
    });
    const sessions = answerWithin(ANSWER_LIMIT_MS, signal => getActiveLiveShares(tripId, signal), null).then(result => {
      if (!counts()) return;
      if (result?.ok && Array.isArray(result.data?.liveShares)) {
        sharing.noteLateWrite(r, result.data);
        sharing.sharesRead(r, result.data.liveShares.filter(s => s.userId === owner.ownerId), asked); r.paused = result.data.sharingPaused;
        setSignInWarning(''); // what is on is in view again
      } else if (result && !result.ok && result.code === 'not_member') {
        sharing.noteLateWrite(r, result.body);
        sharing.notMember(r, result.body, asked);
      } else { sharing.sharesUnread(r); silent = true; }
      if (r.shares.running.length) stopItself(tripId, r);
      sharing.tell(r);
    });
    void Promise.allSettled([preferences, sessions]).then(() => {
      if (!valid()) return;
      if (member && silent) { sharing.joinedSince(r); sharing.tell(r); }
      setLoading(false);
    });
  }, [tripId]);

  usePrivateFocusEffect(useCallback(() => {
    const owner = captureOwner(), r = sharing.recordFor(tripId) ?? nobody;
    current.current = { owner, record: r };
    sharing.shown(r); setRecord(r);
    const listener = (ask: boolean) => { redraw(n => n + 1); if (ask) read(true); };
    r.listeners.add(listener);
    read();
    return () => {
      owner?.invalidate();
      r.listeners.delete(listener);
      if (!r.listeners.size) sharing.forgetAnswers(r);
      current.current = { owner: null, record: r };
      reads.current++;
      setWarning(''); setSignInWarning(''); redraw(n => n + 1);
    };
  }, [read, tripId, nobody]));

  const { shares } = record;
  useEffect(() => {
    if (!shares.end || (shares.is !== 'read' && shares.is !== 'not_member')) return;
    const left = timeLeftMs(shares.end.left);
    // The server decides when sharing ends. If this phone thinks that it is over already, only `poll` asks again.
    if (shares.running.length && !(left > 0)) return;
    const timer = setTimeout(() => {
      if (shares.running.length) read(true); else { record.shares = { ...shares, end: undefined }; sharing.tell(record); }
    }, Math.min(Math.max(left, 0), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [shares, record, read]);

  // As soon as a change can no longer arrive, a new answer decides about it.
  const overIn = sharing.nextOverMs(record);
  useEffect(() => {
    if (overIn === null) return;
    const timer = setTimeout(() => read(true), overIn + 50);
    return () => clearTimeout(timer);
  }, [overIn, read]);

  // The warning that a confirmed Stop holds back comes when that time is over.
  const noAnswer = shares.is === 'unanswered' || shares.unsure === true, held = noAnswer ? sharing.justStopped(record) : 0;
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => redraw(n => n + 1), held);
    return () => clearTimeout(timer);
  }, [held]);

  /** With every poll of the crew map, which stops while the screen is hidden: another phone may change all of this. */
  const poll = () => read(true);

  async function save(setting: Setting) {
    const now = current.current;
    if (!now?.owner?.isCurrent()) { setWarning('Could not check your sign-in, so nothing was changed. Try again.'); return; }
    const r = now.record;
    if (r.changes.some(c => sharing.isSetting(c) && sharing.onItsWay(c))) { setWarning('That choice was not sent, because an earlier change was still being saved. Try again.'); return; }
    setWarning('');
    const change = sharing.sent(r, 'ghostModeEnabled' in setting ? { kind: 'ghostModeEnabled', value: setting.ghostModeEnabled } : { kind: 'defaultVisibility', value: setting.defaultVisibility });
    sharing.tell(r);
    const result = await answerWithin(ANSWER_LIMIT_MS, signal => 'ghostModeEnabled' in setting
      ? (setting.ghostModeEnabled ? enableGhostMode(tripId, signal) : disableGhostMode(tripId, signal))
      : updateCrewPreferences(tripId, setting, signal), null);
    if (!r.login.isCurrent()) return;
    sharing.ended(r, change, howItEnded(result));
    if (isNotMember(result)) sharing.notMember(r, undefined, moment());
    sharing.tell(r, true); // whichever section shows it by now
  }

  async function stop() {
    const now = current.current;
    if (!now?.owner?.isCurrent()) { setSignInWarning('Could not check your sign-in. Sharing may still be on. Try again.'); return; }
    if (now.record.changes.some(c => c.kind === 'stop' && sharing.onItsWay(c))) return; // the button is disabled and says so
    setWarning(''); setSignInWarning('');
    await sendStop(tripId, now.record);
  }

  /** From the moment it is sent a share may be running, and Stop is there. Answers with an error, or null. */
  async function start(options: Parameters<typeof startLiveShare>[1], durationMs: number): Promise<string | null> {
    const owner = captureMessagingOwnerRequest(), r = current.current?.record;
    if (!owner || !r) return 'Check your account before sharing.'; if (r.changes.some(c => c.kind === 'start' && !c.over)) return EARLIER_START; // it may still land, with other people
    setWarning(''); setSignInWarning('');
    const change: Change = sharing.sent(r, { kind: 'start', durationMs });
    sharing.tell(r);
    const result = await answerWithin(ANSWER_LIMIT_MS, signal => startLiveShare(tripId, options, signal), null);
    if (!r.login.isCurrent()) return null;
    const how = howItEnded(result), data = result?.ok ? result.data : null;
    const share: ActiveLiveShare | undefined = how === 'done' && data?.sessionId && Date.parse(data.expiresAt) > Date.now()
      ? { userId: owner.ownerId, sessionId: data.sessionId, expiresAt: data.expiresAt, visibilityLevel: options.visibilityLevel ?? '',
        allowedMemberIds: options.allowedMemberIds, startedAt: new Date().toISOString() } : undefined;
    sharing.ended(r, change, how, share);
    if (how !== 'refused') stopItself(tripId, r, true);
    sharing.tell(r, true);
    return share ? null : result && !result.ok ? result.error : 'Could not confirm location sharing. Check your active shares.';
  }

  const own = shares.is === 'read' || (shares.is === 'unanswered' && held) ? shares.running : null;
  const unknown: SharesUnknown | null = shares.is === 'unanswered' ? (held ? null : 'unanswered')
    : shares.is === 'not_member' ? { notMember: true, until: shares.end?.at, running: shares.running.length > 0, unsure: shares.unsure === true && !held, stopRefused: record.stopRefused } : null;
  const stops = record.changes.filter(c => c.kind === 'stop'), starting = sharing.hasStart(record);
  const stopping = stops.some(sharing.onItsWay), idle = own?.length === 0 && !starting && !stops.length;
  /** Who was taken off the trip counts on being seen as much as a member does. */
  const goneOutside = record.sharesNotice === 'ended' && shares.is === 'not_member' && !shares.running.length && !shares.unsure && !starting && !stops.length;
  return {
    prefs: record.prefs, own, unknown, loading, warning, stopping, /** Settings hide this person: true, false, null (could not be checked), or undefined (an older server, or no answer). */ paused: record.paused,
    saving: record.changes.some(c => sharing.isSetting(c) && sharing.onItsWay(c)),
    settingsWarnings: settingsWarnings(record),
    /** A request to share may still arrive. */
    startWarning: starting ? (record.stopWanted ? START_STOPPED : START_OPEN) : '',
    stopWarning: signInWarning || (stops.length && !stopping ? 'Could not confirm that sharing stopped. Sharing may still be on. Try again.' : ''),
    sharesNotice: record.sharesNotice && (record.sharesNotice === 'stop' ? shares.running.length > 0 : goneOutside || (idle && shares.is === 'read')) ? NOTICES[record.sharesNotice] : '',
    /** Nothing runs, and nothing that was sent can change that. */ idle,
    /** Ghost Mode is on, and no change can have turned it off. */
    ghostSure: record.prefs?.ghostModeEnabled === true && !record.prefsOld && !sharing.unsettled(record).some(c => c.kind === 'ghostModeEnabled'),
    save, stop, start, poll,
    reload: () => { record.settingsNotice = null; record.sharesNotice = null; setWarning(''); setSignInWarning(''); read(); },
  };
}
