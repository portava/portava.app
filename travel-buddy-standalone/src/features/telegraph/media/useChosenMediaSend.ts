import { useCallback, useRef, useState } from 'react';
import type { MediaUploadResult, PendingMediaAttachment, UseMessageMediaPickerReturn } from '../../../hooks/useMessageMediaPicker.ts';
import { newClientEventId } from '../../../services/clientEventId.ts';
import { sendMediaMessage } from '../../../services/messaging.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { UNCONFIRMED, type SharedCardSend } from '../sharing/sendSharedCard.ts';

/** `why` is for tellNotSent. `removed`: it went out although it was taken out of the field, and these words say so; what is in the field now is another file. */
export type ChosenMediaSend = { ok: true; removed?: { title: string; message: string } } | { ok: false; why: Exclude<SharedCardSend, { state: 'sent' }> };

/** One uploaded file for one chat: the id that all its tries carry, and what is known about them. */
interface Attempt {
  readonly upload: MediaUploadResult;
  readonly threadId: string;
  readonly clientId: string;
  /** An answer was lost, so the message may be in the chat. */
  unconfirmed?: true;
}

/**
 * Sends the photo or video that waits in the message field. The same chosen file
 * keeps one id until the server confirms it, so a repetition is answered with the
 * first message. A file chosen anew is a new upload, and so a new message. A file
 * that is taken out of the field before its message left is never sent.
 */
export function useChosenMediaSend({ media, uploadResult, upload, onItsWay }: Pick<UseMessageMediaPickerReturn, 'media' | 'uploadResult' | 'upload' | 'onItsWay'>): {
  /** The chosen file is on its way. One that was taken out of the field holds nothing up. */
  sending: boolean;
  /** Null: nothing was sent and there is nothing to say (taken out of the field, already on its way, or an upload that failed, which the field says). */
  send: (threadId: string, caption: string) => Promise<ChosenMediaSend | null>;
} {
  const attempt = useRef<Attempt | null>(null);
  const [busyWith, setBusyWith] = useState<PendingMediaAttachment | null>(null);

  const chosen = useRef(media);
  chosen.current = media;

  const sendOnce = async (file: PendingMediaAttachment, threadId: string, caption: string): Promise<ChosenMediaSend | null> => {
    const account = currentAccountKey();
    const uploaded = uploadResult ?? await upload();
    if (!uploaded || chosen.current !== file) return null;
    if (currentAccountKey() !== account) return { ok: false, why: { state: 'ended' } };
    if (attempt.current?.upload !== uploaded || attempt.current.threadId !== threadId) attempt.current = { upload: uploaded, threadId, clientId: newClientEventId() };
    const now = attempt.current;
    const over = () => { if (attempt.current === now) attempt.current = null; };

    const sent = await sendMediaMessage(threadId, {
      mediaUrl: uploaded.url,
      mediaType: uploaded.mediaType,
      thumbnailUrl: uploaded.thumbnailUrl,
      durationSeconds: uploaded.durationSeconds,
      body: caption || undefined,
      clientId: now.clientId,
    });
    if (currentAccountKey() !== account) return { ok: false, why: { state: 'ended' } };
    const what = uploaded.mediaType === 'video' ? 'video' : 'photo';
    const title = what === 'video' ? 'Video not sent' : 'Photo not sent';
    const removed = chosen.current !== file;
    if (sent.ok) {
      over();
      if (removed) {
        return sent.data?.deleted ? null : { ok: true, removed: {
          title: what === 'video' ? 'The video was sent' : 'The photo was sent',
          message: `You removed this ${what} while it was being sent, but it had already gone out and is in the chat. To take it back, delete the message there.`,
        } };
      }
      return sent.data?.deleted
        ? { ok: false, why: { state: 'refused', title, message: `This ${what} was sent here before and then removed from the chat, so nothing was sent now. To send it as a new message, press Send again.` } }
        : { ok: true };
    }
    // A repetition that is refused says nothing about the try before it, whose answer was lost.
    if (sent.unconfirmed) now.unconfirmed = true;
    if (now.unconfirmed) {
      return { ok: false, why: removed ? { ...UNCONFIRMED, message: `You removed this ${what} while it was being sent, and we could not confirm whether it arrived. Look in the chat.` } : UNCONFIRMED };
    }
    over();
    if (removed) return null; // it did not arrive, as the person wants it
    return { ok: false, why: { state: 'failed', title, message: sent.message && !/^API \d+$/.test(sent.message) ? sent.message : 'Please try again.' } };
  };
  const latest = useRef(sendOnce);
  latest.current = sendOnce;

  const send = useCallback(async (threadId: string, caption: string) => {
    const file = chosen.current;
    if (!file || onItsWay.current === file) return null;
    onItsWay.current = file;
    setBusyWith(file);
    try {
      return await latest.current(file, threadId, caption);
    } finally {
      if (onItsWay.current === file) { onItsWay.current = null; setBusyWith(null); }
    }
  }, [onItsWay]);

  return { sending: busyWith !== null && busyWith === media, send };
}
