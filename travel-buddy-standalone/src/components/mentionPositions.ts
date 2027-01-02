import type { TagSpan } from '../services/tagging.ts';

export type EntityMention = Pick<TagSpan, 'id' | 'startChar' | 'endChar'> & { type: 'place' | 'event' };

// Native selection callbacks may precede or follow onChangeText. Anchor the
// changed region to the previous caret when several equal titles are present.
export function mentionEdit(previous: string, text: string, caret: number) {
  let start = 0;
  while (start < previous.length && start < text.length && previous[start] === text[start]) start++;
  let end = previous.length;
  const delta = text.length - previous.length;
  const floor = Math.min(start, Math.max(0, caret + Math.min(delta, 0)));
  while (end > floor && end + delta > floor && previous[end - 1] === text[end + delta - 1]) end--;
  return { start: Math.min(start, end, end + delta), end, delta };
}

export function editedMentions(tags: TagSpan[], text: string, edit: ReturnType<typeof mentionEdit>) {
  const remaining: TagSpan[] = [];
  for (const tag of tags) {
    if (tag.endChar > edit.start && tag.startChar < edit.end) continue;
    const offset = tag.startChar >= edit.end ? edit.delta : 0;
    const startChar = tag.startChar + offset, endChar = tag.endChar + offset;
    if (text.slice(startChar, endChar) !== tag.displayText) continue;
    remaining.push(offset ? { ...tag, startChar, endChar } : tag);
  }
  return remaining;
}

export function postEntityMentions(tags: TagSpan[], text: string, prefix: string): EntityMention[] {
  const offset = prefix.length - (text.length - text.trimStart().length);
  const content = (prefix + text.trim()).trim();
  const result: EntityMention[] = [];
  for (const { type, id, displayText, startChar, endChar } of tags) {
    if (type !== 'event' && type !== 'place') continue;
    if (startChar + offset < 0 || endChar + offset > content.length ||
        content.slice(startChar + offset, endChar + offset) !== displayText) continue;
    result.push({ type, id, startChar: startChar + offset, endChar: endChar + offset });
  }
  return result.sort((a, b) => a.startChar - b.startChar);
}
