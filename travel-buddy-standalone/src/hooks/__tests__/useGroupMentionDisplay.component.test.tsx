import { act, renderHook } from '@testing-library/react-native';
import { useGroupMentionDisplay } from '../useGroupMentionDisplay.ts';
import type { Message } from '../../services/messaging.ts';
import { setTagDisplayGrant } from '../../services/tagDisplayPrivacy.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const mockRetain = jest.fn(() => jest.fn());
// NOTE: the display store, message annotations and React subscription are real. The wire is driven explicitly.
jest.mock('../../services/tagDisplayWatch.ts', () => ({
  retainTagDisplayWatch: (...args: unknown[]) => (mockRetain as jest.Mock)(...args),
  onTagDisplayRevision: () => () => {},
}));

const grant = 'a'.repeat(64);
const body = 'Hi @guest and @independent.';
const tag = { type: 'user' as const, id: 'guest', matchToken: 'guest', startChar: 3, endChar: 9, displayGrant: grant };
function sample(): Message {
  return {
    id:'group-message', threadId:'group', senderId:'sender', senderHandle:null, senderName:null, senderAvatarUrl:null,
    body, deleted:false, createdAt:'2026-12-01T00:00:00Z', editedAt:null, originalBody:body, displayBody:'Translation: @guest',
    originalLanguage:'en', translated:true, translationStatus:'translated', translationLabel:'English', canShowOriginal:true,
    msgType:'text', subtype:null, tags:[{...tag}], replyToBody:body, replyToTags:[{...tag}],
  };
}

it('projects the full message, translation and quote under the current account grant on a mounted screen', async () => {
  setDiscoveryViewerFromSession('viewer');
  setTagDisplayGrant('viewer', grant);
  const rows = [sample()];
  const refresh = jest.fn();
  const view = await renderHook(() => useGroupMentionDisplay(rows, refresh));
  expect(view.result.current[0]).toBe(rows[0]);
  expect(mockRetain).toHaveBeenCalledWith([grant]);
  await act(() => { setTagDisplayGrant('viewer', null); });
  const hidden = view.result.current[0]!;
  expect(hidden.body).toContain('@independent');
  expect(hidden.replyToBody).toBe(hidden.body);
  expect(hidden.displayBody).toBe(hidden.body);
  expect(JSON.stringify(hidden)).not.toContain('@guest');
  expect(hidden.tags).toEqual([]);
  expect(hidden.replyToTags).toEqual([]);
  await act(() => { setDiscoveryViewerFromSession('another-viewer'); setTagDisplayGrant('another-viewer', grant); });
  expect(view.result.current[0]?.body).not.toContain('@guest');
  await view.unmount();
  setDiscoveryViewerFromSession(null);
});
