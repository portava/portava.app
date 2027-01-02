import { useEffect, useRef, useState } from 'react';
import type { Message } from '../../../services/messaging.ts';

/**
 * The "Failed to send" banner over the message field, for the last text of one
 * chat. The text is followed by its client id: the same words can be in the chat
 * twice, and the person can edit or delete them. Once it has arrived, or was
 * taken out of the chat, the banner is over for good.
 */
export function useFailedText(messages: readonly Message[], chat: string | null | undefined): {
  /** The banner has something to say. */
  sendFailed: boolean;
  setSendFailed: (failed: boolean) => void;
  /** What `send` answered, told before `setSendFailed(true)`. */
  setLastSent: (result: { clientId?: string } | null | undefined) => void;
  /**
   * The failed message is still stored on this device and goes out again under
   * this id, so Retry must send that one. Typed again it would be a second
   * message beside it. Null: it is not in the chat, and only its words are left.
   */
  storedId: string | null;
} {
  const lastSent = useRef<string | null>(null);
  const [failed, setFailed] = useState<{ chat: typeof chat; clientId: string | null } | null>(null);
  const row = failed?.clientId ? messages.find((message) => message.clientId === failed.clientId) : undefined;
  const status = row ? row.deliveryStatus ?? 'sent' : 'absent';
  const wasStored = useRef<string | null>(null);

  useEffect(() => {
    if (!failed?.clientId) return;
    if (status === 'failed' || status === 'sending') wasStored.current = failed.clientId;
    // The confirmed row does not always carry the id, so a stored one that is gone counts as well.
    else if (status !== 'absent' || wasStored.current === failed.clientId) setFailed(null);
  }, [failed, status]);

  return {
    sendFailed: failed !== null && failed.chat === chat && (status === 'failed' || status === 'absent'),
    setSendFailed: (yes) => setFailed(yes ? { chat, clientId: lastSent.current } : null),
    setLastSent: (result) => { lastSent.current = result?.clientId ?? null; },
    storedId: failed && status === 'failed' ? failed.clientId : null,
  };
}
