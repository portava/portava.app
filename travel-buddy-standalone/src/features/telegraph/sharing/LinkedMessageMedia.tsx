import React, { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react-native';
import { PortavaObjectMessage } from './PortavaObjectMessage.tsx';
import type { MediaShareRef } from './canonicalMediaLink.ts';
import { MessageTicket } from '../ui/MessageTicket.tsx';

/** Opening an encrypted reference explicitly requests its current source from Portava. */
export function LinkedMessageMedia({refInfo, encrypted, threadId, messageId, mine}: {
  refInfo: MediaShareRef & {caption: string | null}; encrypted: boolean; threadId: string | null; messageId: string; mine: boolean;
}) {
  const [requested, setRequested] = useState(false);
  const what = refInfo.objectType === 'POST' ? 'post' : 'media';
  if (encrypted && !requested) return <MessageTicket mine={mine} kind={what === 'post' ? 'Post' : 'Media'} KindIcon={ImageIcon} caption={refInfo.caption}
    action={{ label: `Load shared ${what}`, onPress: () => setRequested(true) }} />;
  return <PortavaObjectMessage body={JSON.stringify({kind:'PORTAVA_OBJECT', ...refInfo, shareProjectionVersion:'1'})} mine={mine} threadId={threadId} messageId={messageId} />;
}
