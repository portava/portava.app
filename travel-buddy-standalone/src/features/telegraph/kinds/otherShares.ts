import { showAlert } from '../../../lib/showAlert.ts';
import { deleteMessage } from '../../../services/messaging.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import type { RunningShare, SendableKind } from './kindsApi.ts'; import { formatTime, tr, sentenceGap } from '../../../i18n/index.ts';

const clock = (at: number) => formatTime(at, { hour: '2-digit', minute: '2-digit' });
/** One of our sentences about when a timed location ends, with the space that belongs before it; empty for everything else. */
export function untilWhen(payload: unknown, sentence: 'telegraph.itRunsUntil' | 'telegraph.itEndsBy' | 'telegraph.ifDidEnds' | 'telegraph.yourLocationMaySharedChatNowUntil'): string {
  const end = Date.parse(String((payload as { expiresAt?: unknown } | null)?.expiresAt));
  return Number.isNaN(end) ? '' : `${sentenceGap()}${tr(sentence, { clock: clock(end) })}`;
}

/**
 * A timed location went out while others of the same person still run in the chat,
 * for example one whose answer was lost. They stand in the NOW strip, where a
 * message has no menu, so the person is told here and can end them here. Ending
 * a share is deleting its message. `kept` false: the new one was taken back.
 */
export function tellOtherShares(shares: readonly RunningShare[] | null | undefined, changed?: () => void, kept = true): void {
  if (shares === null) {
    showAlert(kept ? tr('telegraph.shared') : tr('telegraph.notChecked'), tr('telegraph.weCouldNotCheckWhetherEarlierTimed'));
    return;
  }
  if (!shares?.length) return;
  const until = lastEnd(shares);
  const one = shares.length === 1, count = shares.length, label = shares[0]!.label;
  showAlert(
    one ? tr('telegraph.anEarlierShareStillRuns') : tr('telegraph.earlierSharesStillRun'),
    one
      ? (kept ? tr('telegraph.otherShareThere', { label, until }) : tr('telegraph.otherShareStillThere', { label, until }))
      : (kept ? tr('telegraph.otherSharesThere', { count, until }) : tr('telegraph.otherSharesStillThere', { count, until })),
    [
      { text: one ? tr('telegraph.keepIt') : tr('telegraph.keepThem'), style: 'cancel' },
      { text: one ? tr('telegraph.endIt') : tr('telegraph.endThem'), style: 'destructive', onPress: endAll(shares, changed) },
    ],
  );
}

const lastEnd = (shares: readonly RunningShare[]) => clock(Math.max(...shares.map((share) => Date.parse(share.expiresAt))));

/** For the question that is on the screen now: whoever has signed in since ends nothing of it. */
function endAll(shares: readonly RunningShare[], changed?: () => void): () => void {
  const account = currentAccountKey();
  const one = shares.length === 1;
  return () => { void (async () => {
    const ended: boolean[] = [];
    for (const share of shares) {
      if (currentAccountKey() !== account) return;
      ended.push((await deleteMessage(share.id).catch(() => null))?.ok === true);
    }
    if (currentAccountKey() !== account) return;
    if (!ended.every(Boolean)) {
      showAlert(tr('telegraph.notConfirmed'), one ? tr('telegraph.shareEndNotConfirmed', { clock: lastEnd(shares) }) : tr('telegraph.sharesEndNotConfirmed', { clock: lastEnd(shares) }));
    }
    changed?.();
  })(); };
}

/** "End it" on the person's own timed location in the NOW strip, where a message has no menu. */
export function askToEndShare(share: RunningShare, changed?: () => void): void {
  showAlert(tr('telegraph.endThisShare'), tr('telegraph.yourTimedLocationRunsUntilEndingDeletes', { label: share.label, lastEnd: lastEnd([share]) }), [
    { text: tr('telegraph.keepIt'), style: 'cancel' },
    { text: tr('telegraph.endIt'), style: 'destructive', onPress: endAll([share], changed) },
  ]);
}

/** The first try had arrived after all, so the server made nothing new of the same words. The next try is a new message. */
export function alreadyThere(createdAt?: string | null, button = tr('common.send')): string {
  const at = Date.parse(String(createdAt));
  return Number.isNaN(at) ? tr('telegraph.theFirstOneHadArrivedChatSo', { button }) : tr('telegraph.theFirstOneHadArrivedChatSo2', { clock: clock(at), button });
}

/**
 * Something went out although the person pressed Cancel, because it had left the
 * phone by then. They believe that nobody sees it, so they are told, and can take
 * it back here. Earlier shares that still run are told after that, one alert at a time.
 */
export function tellSentAnyway(sent: { anyway: { id: string }; otherShares?: readonly RunningShare[] | null }, kind: SendableKind | 'VOICE', payload: unknown, changed?: () => void): void {
  const account = currentAccountKey();
  const others = (kept: boolean) => { if (currentAccountKey() === account) tellOtherShares(sent.otherShares, changed, kept); };
  showAlert(
    kind === 'LOCATION' ? tr('telegraph.yourLocationWasShared') : kind === 'VOICE' ? tr('telegraph.yourVoiceMessageSent') : tr('telegraph.yourNoteWasSent'),
    tr('telegraph.youCancelledWhileBeingSentButHad', { untilWhen: untilWhen(payload, 'telegraph.itRunsUntil') }),
    [
      { text: tr('telegraph.keepIt'), style: 'cancel', onPress: () => others(true) },
      { text: tr('telegraph.takeItBack'), style: 'destructive', onPress: () => { void takeBack(); } },
    ],
  );

  async function takeBack() {
    if (currentAccountKey() !== account) return; // another person has signed in
    const gone = (await deleteMessage(sent.anyway.id).catch(() => null))?.ok === true;
    if (currentAccountKey() !== account) return;
    changed?.();
    if (gone) others(false);
    else showAlert(tr('telegraph.notConfirmed'), tr('telegraph.weCouldNotConfirmTakenBackLook', { untilWhen: untilWhen(payload, 'telegraph.itEndsBy') }), [{ text: tr('common.ok'), onPress: () => others(false) }]);
  }
}
