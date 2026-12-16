import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Message } from '../services/messaging.ts';
import { redactCachedMentions, subscribeTagDisplay, tagDisplayState, tagMayDisplay } from '../services/tagDisplayPrivacy.ts';
import { onTagDisplayRevision, retainTagDisplayWatch } from '../services/tagDisplayWatch.ts';

export function groupMentionStamp(message: Message): string {
  return [message.tags, message.replyToTags]
    .map(tags => tags?.map(tag => tag.displayGrant ?? '').join(',') ?? '').join('|');
}

function project(message: Message, display: ReturnType<typeof tagDisplayState>): Message {
  const hidden = message.tags?.filter(tag => !tagMayDisplay(tag, display));
  const hiddenQuotes = message.replyToTags?.filter(tag => !tagMayDisplay(tag, display));
  if (!hidden?.length && !hiddenQuotes?.length) return message;
  const body = redactCachedMentions(message.body, hidden);
  return {
    ...message,
    ...(hidden?.length ? {
      body, originalBody: body, displayBody: body ?? '', canShowOriginal: false,
      translated: false, translationLabel: null, showOriginalAlongside: false,
      tags: message.tags?.filter(tag => !hidden.includes(tag)),
    } : {}),
    ...(hiddenQuotes?.length ? {
      replyToBody: redactCachedMentions(message.replyToBody, hiddenQuotes),
      replyToTags: message.replyToTags?.filter(tag => !hiddenQuotes.includes(tag)),
    } : {}),
  };
}

/** The trip/circle thread renders translated text, quotes and reply previews as
 * plain strings. Associate each saved mention with the same live viewer grant. */
export function useGroupMentionDisplay(messages: Message[], refresh: () => void): Message[] {
  const display = useSyncExternalStore(subscribeTagDisplay, tagDisplayState, tagDisplayState);
  const grants = useMemo(() => {
    const seen = new Set<string>();
    for (const message of messages) {
      for (const tags of [message.tags, message.replyToTags]) {
        for (const tag of tags ?? []) if (tag.displayGrant) seen.add(tag.displayGrant);
      }
    }
    return [...seen].sort().join(',');
  }, [messages]);
  useEffect(() => {
    if (!grants) return;
    const unwatch = onTagDisplayRevision(refresh);
    const release = retainTagDisplayWatch(grants.split(','));
    return () => { unwatch(); release(); };
  }, [grants, refresh]);
  return useMemo(() => messages.map(message => project(message, display)), [messages, display]);
}
