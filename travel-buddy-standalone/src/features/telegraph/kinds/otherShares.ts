import { showAlert } from '../../../lib/showAlert.ts';
import { deleteMessage } from '../../../services/messaging.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import type { RunningShare, SendableKind } from './kindsApi.ts';

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** A sentence about when a timed location ends, with a space before it; empty for everything else. */
export function untilWhen(payload: unknown, before: string, after = ''): string {
  const end = Date.parse(String((payload as { expiresAt?: unknown } | null)?.expiresAt));
  return Number.isNaN(end) ? '' : ` ${before} ${clock(end)}${after}.`;
}

/**
 * A timed location went out while others of the same person still run in the chat,
 * for example one whose answer was lost. They stand in the NOW strip, where a
 * message has no menu, so the person is told here and can end them here. Ending
 * a share is deleting its message. `kept` false: the new one was taken back.
 */
export function tellOtherShares(shares: readonly RunningShare[] | null | undefined, changed?: () => void, kept = true): void {
  if (shares === null) {
    showAlert(kept ? 'Shared' : 'Not checked', 'We could not check whether an earlier timed location of yours still runs in this chat. Look in the chat.');
    return;
  }
  if (!shares?.length) return;
  const account = currentAccountKey();
  const until = clock(Math.max(...shares.map((share) => Date.parse(share.expiresAt))));
  const one = shares.length === 1, there = kept ? 'is there too' : 'is still in the chat';
  showAlert(
    one ? 'An earlier share still runs' : 'Earlier shares still run',
    `${kept ? 'Your new share is in the chat. ' : ''}${one
      ? `An earlier timed location of yours, "${shares[0]!.label}", ${there} and runs until ${until}. Ending it deletes`
      : `${shares.length} earlier timed locations of yours are ${kept ? 'there too' : 'still in the chat'}. The last one ends at ${until}. Ending them deletes`} the message for everyone.`,
    [
      { text: one ? 'Keep it' : 'Keep them', style: 'cancel' },
      { text: one ? 'End it' : 'End them', style: 'destructive', onPress: () => { void endAll(); } },
    ],
  );

  async function endAll() {
    const ended: boolean[] = [];
    for (const share of shares!) {
      if (currentAccountKey() !== account) return; // another person has signed in
      ended.push((await deleteMessage(share.id).catch(() => null))?.ok === true);
    }
    if (currentAccountKey() !== account) return;
    if (!ended.every(Boolean)) {
      showAlert('Not confirmed', `We could not confirm that ${one ? 'it was' : 'all of them were'} ended. ${one ? 'It ends' : 'They end'} by ${until} at the latest.`);
    }
    changed?.();
  }
}

/**
 * Something went out although the person pressed Cancel, because it had left the
 * phone by then. They believe that nobody sees it, so they are told, and can take
 * it back here. Earlier shares that still run are told after that, one alert at a time.
 */
export function tellSentAnyway(sent: { anyway: { id: string }; otherShares?: readonly RunningShare[] | null }, kind: SendableKind, payload: unknown, changed?: () => void): void {
  const account = currentAccountKey();
  const others = (kept: boolean) => { if (currentAccountKey() === account) tellOtherShares(sent.otherShares, changed, kept); };
  showAlert(
    kind === 'LOCATION' ? 'Your location was shared' : 'Your note was sent',
    `You cancelled this while it was being sent, but it had already gone out and is in the chat.${untilWhen(payload, 'It runs until')} Taking it back deletes the message for everyone.`,
    [
      { text: 'Keep it', style: 'cancel', onPress: () => others(true) },
      { text: 'Take it back', style: 'destructive', onPress: () => { void takeBack(); } },
    ],
  );

  async function takeBack() {
    if (currentAccountKey() !== account) return; // another person has signed in
    const gone = (await deleteMessage(sent.anyway.id).catch(() => null))?.ok === true;
    if (currentAccountKey() !== account) return;
    changed?.();
    if (gone) others(false);
    else showAlert('Not confirmed', `We could not confirm that it was taken back. Look in the chat.${untilWhen(payload, 'It ends by', ' at the latest')}`, [{ text: 'OK', onPress: () => others(false) }]);
  }
}
