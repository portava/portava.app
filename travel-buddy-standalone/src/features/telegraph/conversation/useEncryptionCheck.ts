/**
 * Send was pressed in a chat of which it is not known whether it is encrypted.
 * Nothing may leave the phone then, so the server is asked once more; the words
 * stay in the message field until there is an answer.
 */
import { useRef, useState } from 'react';
import { showAlert } from '../../../lib/showAlert.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts'; import { tr } from '../../../i18n/index.ts';

export function useEncryptionCheck(
  /** 'closed': the server's final answer is that this person cannot send here. */
  recheck: () => Promise<boolean | null | 'closed'>,
  /** What Send would send, and where. If any of it changes meanwhile, nothing is sent. */
  draft: readonly unknown[],
  isOpen: () => boolean,
) {
  const [checking, setChecking] = useState(false);
  const running = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;

  /** Whether the chat is encrypted. Null: do not send; the person has been told why. */
  async function check(): Promise<boolean | null> {
    if (running.current) return null;
    running.current = true;
    setChecking(true);
    const pressed = draft;
    const account = currentAccountKey();
    const encrypted = await recheck();
    running.current = false;
    setChecking(false);
    if (currentAccountKey() !== account) return null;
    if (!isOpen()) showAlert(tr('telegraph.messageNotSent'), tr('telegraph.youLeftChatBeforeWeCouldCheck'));
    else if (pressed.some((value, i) => value !== latest.current[i])) showAlert(tr('telegraph.messageNotSent'), tr('telegraph.theChatMessageChangedWhileWeChecked'));
    else if (encrypted === 'closed') showAlert(tr('telegraph.messageNotSent'), tr('telegraph.youCantSendMessagesChatSoNothing2'));
    else if (encrypted === null) showAlert(tr('telegraph.chatIsReconnecting'), tr('telegraph.weCouldNotCheckWhetherChatEncrypted2'));
    else return encrypted;
    return null;
  }

  return { checking, check };
}
