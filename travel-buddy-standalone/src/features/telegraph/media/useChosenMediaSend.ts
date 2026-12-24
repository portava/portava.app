import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaUploadResult, PendingMediaAttachment, UseMessageMediaPickerReturn } from '../../../hooks/useMessageMediaPicker.ts';
import { showAlert } from '../../../lib/showAlert.ts';
import { newClientEventId } from '../../../services/clientEventId.ts';
import { sendMediaMessage } from '../../../services/messaging.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { UNCONFIRMED, type SharedCardSend } from '../sharing/sendSharedCard.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts';

/** `why` is for tellNotSent. `removed`: it went out although it was taken out of the field, and these words say so; what is in the field now is another file. */
export type ChosenMediaSend = { ok: true; removed?: { title: string; message: string } } | { ok: false; why: Exclude<SharedCardSend, { state: 'sent' }> };

/** One uploaded file for one chat: the id that all its tries carry, and what is known about them. */
interface Attempt {
  readonly file: PendingMediaAttachment;
  readonly account: string | undefined;
  readonly upload: MediaUploadResult;
  readonly threadId: string;
  readonly clientId: string;
  /** The message left the phone and its answer was lost, so it may be in the chat or still arrive. */
  unconfirmed?: true;
}

/** What the screen knows about its chat, for words that are read when that chat may be closed. */
export interface ChatOnScreen {
  name?: string | null;
  /** Asked when the answer is in. */
  open?: () => boolean;
}

/**
 * Sends the photo or video that waits in the message field. The same chosen file
 * keeps one id until the server confirms it, so a repetition is answered with the
 * first message. A file chosen anew is a new upload, and so a new message. A file
 * that is taken out of the field before its message left is never sent, and one
 * whose message left without an answer is not taken out without a word.
 */
export function useChosenMediaSend({ media, uploadResult, upload, onItsWay, uploadFailure }: Pick<UseMessageMediaPickerReturn, 'media' | 'uploadResult' | 'upload' | 'onItsWay'> & Partial<Pick<UseMessageMediaPickerReturn, 'uploadFailure'>>): {
  /** The chosen file is on its way. One that was taken out of the field holds nothing up. */
  sending: boolean;
  /** Null: nothing was sent and there is nothing to say (taken out of the field, already on its way, or an upload that failed while the chat is open, which the field says). */
  send: (threadId: string, caption: string, chat?: ChatOnScreen) => Promise<ChosenMediaSend | null>;
} {
  const attempt = useRef<Attempt | null>(null);
  const [busyWith, setBusyWith] = useState<PendingMediaAttachment | null>(null);

  const chosen = useRef(media);
  chosen.current = media;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Taken out of the field after 'Not confirmed': nothing watches that message any more, and it can still arrive.
  useEffect(() => {
    const kept = attempt.current;
    if (!kept?.unconfirmed || kept.file === media || onItsWay.current === kept.file) return;
    attempt.current = null;
    if (currentAccountKey() !== kept.account) return;
    const what = wordFor(kept.upload.mediaType);
    showAlert(tr('telegraph.theMayStillArrive', { what }), tr('telegraph.youRemovedButHadAlreadyLeftPhone', { what }));
  }, [media, onItsWay]);

  const sendOnce = async (file: PendingMediaAttachment, threadId: string, caption: string, chat: ChatOnScreen): Promise<ChosenMediaSend | null> => {
    const account = currentAccountKey();
    const uploaded = uploadResult ?? await upload();
    if (chosen.current !== file) return null;
    if (currentAccountKey() !== account) return { ok: false, why: { state: 'ended' } };
    if (!uploaded) {
      if (mounted.current && chat.open?.() !== false) return null; // the field says it
      const it = wordFor(file.mediaType);
      const where = chat.name ? tr('telegraph.toTheChatNamed', { name: chat.name }) : tr('telegraph.toTheChatYouLeft');
      return { ok: false, why: { state: 'failed', title: file.mediaType === 'video' ? tr('telegraph.videoNotSent') : tr('telegraph.photoNotSent'), message: tr('telegraph.thisNotUploadedSoNothingSent', { it, where, current: uploadFailure?.current ?? tr('common.pleaseTryAgain') }) } };
    }
    if (attempt.current?.upload !== uploaded || attempt.current.threadId !== threadId) attempt.current = { file, account, upload: uploaded, threadId, clientId: newClientEventId() };
    const now = attempt.current;
    const over = () => { if (attempt.current === now) attempt.current = null; };

    const sent = await sendMediaMessage(threadId, {
      mediaUrl: uploaded.url,
      mediaType: uploaded.mediaType,
      thumbnailUrl: uploaded.thumbnailUrl,
      durationSeconds: uploaded.durationSeconds,
      body: caption || undefined,
      clientId: now.clientId,
    }, () => chosen.current === file && currentAccountKey() === account);
    if (currentAccountKey() !== account) return { ok: false, why: { state: 'ended' } };
    const what = wordFor(uploaded.mediaType);
    const title = uploaded.mediaType === 'video' ? tr('telegraph.videoNotSent') : tr('telegraph.photoNotSent');
    const removed = chosen.current !== file;
    const wentOut: ChosenMediaSend = { ok: true, removed: {
      title: uploaded.mediaType === 'video' ? tr('telegraph.theVideoWasSent') : tr('telegraph.thePhotoWasSent'),
      message: tr('telegraph.youRemovedWhileBeingSentButHad', { what }),
    } };
    if (sent.ok) {
      over();
      if (removed) return sent.data?.deleted ? null : wentOut;
      return sent.data?.deleted
        ? { ok: false, why: { state: 'refused', title, message: tr('telegraph.thisSentHereBeforeThenRemovedFrom2', { what }) } }
        : { ok: true };
    }
    // A repetition that is refused says nothing about the try before it, whose answer was lost.
    if (sent.unconfirmed) now.unconfirmed = true;
    if (sent.reason === 'other_words') { // the first try did arrive; only its caption was another one
      over();
      return removed ? wentOut : { ok: false, why: { state: 'refused', title, message: tr('telegraph.thisAlreadyChatEarlierWordsSoNothing', { what }) } };
    }
    if (now.unconfirmed) {
      if (removed) over();
      return { ok: false, why: { ...UNCONFIRMED, message: removed
        ? tr('telegraph.youRemovedWhileBeingSentWeCould', { what })
        : tr('telegraph.weCouldNotConfirmMayChatStill', { what }) } };
    }
    over();
    if (removed) return null; // it did not arrive, as the person wants it
    return { ok: false, why: { state: 'failed', title, message: errorCopy(sent.message, tr('common.pleaseTryAgain')) } };
  };
  const latest = useRef(sendOnce);
  latest.current = sendOnce;

  const send = useCallback(async (threadId: string, caption: string, chat: ChatOnScreen = {}) => {
    const file = chosen.current;
    if (!file || onItsWay.current === file) return null;
    onItsWay.current = file;
    setBusyWith(file);
    try {
      return await latest.current(file, threadId, caption, chat);
    } finally {
      if (onItsWay.current === file) { onItsWay.current = null; setBusyWith(null); }
    }
  }, [onItsWay]);

  return { sending: busyWith !== null && busyWith === media, send };
}

/** The word for the file inside the sentences above. */
const wordFor = (mediaType: string): string => (mediaType === 'video' ? tr('telegraph.wordVideo') : tr('telegraph.wordPhoto'));
