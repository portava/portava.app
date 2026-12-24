import React from 'react';
import { Alert, Platform, Share } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { ShareSheet } from '../ShareSheet.tsx';
import { router } from 'expo-router';
import { canonicalUrl } from '../../constants/canonicalUrl.ts';
import { speaking } from '../../i18n/testing/speaking.ts';
import { setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../services/discoveryViewerScope.ts';

const mockModal = jest.fn();
// NOTE: Native modal dismissal cannot run in Jest. Capture that boundary while rendering the real sheet.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, { get(target, property, receiver) {
    if (property === 'Modal') return (props: any) => { mockModal(props); return props.visible ? require('react').createElement(target.View, null, props.children) : null; };
    return Reflect.get(target, property, receiver);
  } });
});
// NOTE: The native safe-area provider is unavailable in the test renderer.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockApprove = jest.fn();
const mockCurrent = jest.fn();
// NOTE: The real request has separate service tests. Hold it at the button/dismissal boundary.
jest.mock('../../services/posts.ts', () => ({ getPostById: async () => ({ ok: false }), capturePostShare: () => ({ check:mockApprove, isCurrent:mockCurrent }) }));
import * as Clipboard from 'expo-clipboard';
// NOTE: The native clipboard is unavailable in the test renderer.
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
// NOTE: Native navigation is asserted at its boundary after the real sheet dismisses.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const originalOS = Platform.OS;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('owner');
  mockApprove.mockReset().mockResolvedValue(true);
  mockCurrent.mockReset().mockReturnValue(true);
  mockModal.mockClear();
  jest.mocked(router.push).mockClear();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS }); });
const dismiss = async () => { await act(async () => { mockModal.mock.calls.at(-1)![0].onDismiss(); }); };

it('waits for iOS native dismissal and presents exactly once', async () => {
  const onClose = jest.fn(); const onShareSuccess = jest.fn();
  const view = await render(<ShareSheet visible postId="post" onClose={onClose} onShareSuccess={onShareSuccess} />);
  await fireEvent.press(view.getAllByText('Share Post')[1]);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(Share.share).not.toHaveBeenCalled();
  await view.rerender(<ShareSheet visible={false} postId="post" onClose={onClose} onShareSuccess={onShareSuccess} />);
  await dismiss(); await dismiss();
  expect(Share.share).toHaveBeenCalledTimes(1);
  // The link once: an iPhone sends it beside the message.
  expect(Share.share).toHaveBeenCalledWith({ message: 'Check out this post on Portava!', url: expect.stringMatching(/^https:.+\/posts\/post$/) });
  expect(onShareSuccess).toHaveBeenCalledWith('external');
});

it.each([
  ['en', 'Check out this post on Portava!'],
  ['vi', 'Xem bài viết này trên Portava nhé!'],
  ['ar', 'إليك هذا المنشور على Portava!'],
] as const)('the text behind the link is in the language of the person who shares (%s)', async (locale, text) => {
  const view = await render(<ShareSheet visible postId="post" onClose={jest.fn()} />);
  await fireEvent.press(view.getAllByText('Share Post')[1]);
  await speaking(locale, dismiss);
  const url = canonicalUrl('/posts/post');
  expect(Share.share).toHaveBeenCalledWith({ message: text, url });
});

it('reports presentation failure and does not count cancellation as a share', async () => {
  const onShareSuccess = jest.fn();
  jest.mocked(Share.share).mockRejectedValueOnce(new Error('presentation unavailable'));
  const view = await render(<ShareSheet visible postId="post" onClose={jest.fn()} onShareSuccess={onShareSuccess} />);
  await fireEvent.press(view.getAllByText('Share Post')[1]); await dismiss();
  expect(Alert.alert).toHaveBeenCalledWith('Could not open sharing', expect.any(String));
  expect(onShareSuccess).not.toHaveBeenCalled();
  await view.rerender(<ShareSheet visible={false} postId="post" onClose={jest.fn()} onShareSuccess={onShareSuccess} />);
  await view.rerender(<ShareSheet visible postId="post" onClose={jest.fn()} onShareSuccess={onShareSuccess} />);
  jest.mocked(Share.share).mockResolvedValueOnce({ action: Share.dismissedAction });
  await fireEvent.press(view.getAllByText('Share Post')[1]); await dismiss();
  expect(onShareSuccess).not.toHaveBeenCalled();
});

it('does not open queued sharing after the account changes', async () => {
  const view = await render(<ShareSheet visible postId="post" onClose={jest.fn()} />);
  await fireEvent.press(view.getAllByText('Share Post')[1]);
  await act(async () => { setDiscoveryViewerFromSession('other-owner'); });
  await dismiss();
  expect(Share.share).not.toHaveBeenCalled();
});

it('opens the profile composer after dismissal without counting an unpublished draft as shared', async () => {
  const shared = jest.fn();
  const ui = await render(<ShareSheet visible postId="source-post" onClose={jest.fn()} onShareSuccess={shared} />);
  await fireEvent.press(ui.getByText('Share to my profile'));
  expect(router.push).not.toHaveBeenCalled();
  await dismiss(); await dismiss();
  expect(router.push).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledWith({ pathname: '/create', params: { sharePostId: 'source-post' } });
  expect(shared).not.toHaveBeenCalled();
});

it('does not carry a queued profile share into another account', async () => {
  const ui = await render(<ShareSheet visible postId="source-post" onClose={jest.fn()} />);
  await fireEvent.press(ui.getByText('Share to my profile'));
  await act(async () => { setDiscoveryViewerFromSession('new-owner'); });
  await dismiss();
  expect(router.push).not.toHaveBeenCalled();
});

it.each(['Share Post','Share to my profile','Copy Link'])('rechecks before %s and refuses a withdrawn source', async label => {
  const shared = jest.fn();
  mockApprove.mockResolvedValue(false);
  jest.mocked(Clipboard.setStringAsync).mockClear();
  const ui = await render(<ShareSheet visible postId="post" onClose={jest.fn()} onShareSuccess={shared} />);
  await fireEvent.press(ui.getAllByText(label).at(-1)!);
  if (label !== 'Copy Link') {
    expect(mockApprove).not.toHaveBeenCalled();
    await dismiss();
  }
  expect(mockApprove).toHaveBeenCalledWith(label==='Share to my profile');
  expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
  expect(Share.share).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(shared).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('Sharing unavailable',expect.any(String));
});

it('ignores an old permission reply after another login, even for the same person', async () => {
  let finish!: (value:boolean) => void;
  mockApprove.mockReturnValue(new Promise<boolean>(resolve => { finish=resolve; }));
  const ui = await render(<ShareSheet visible postId="post" onClose={jest.fn()} />);
  await fireEvent.press(ui.getAllByText('Share Post')[1]!);
  await dismiss();
  expect(mockApprove).toHaveBeenCalledTimes(1);
  mockCurrent.mockReturnValue(false);
  await act(async () => { finish(true); });
  expect(Share.share).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('refuses conflicting card and post identities', async () => {
  const ui = await render(<ShareSheet visible postId="post" telegraphObject={{objectType:'POST',objectId:'other'}} onClose={jest.fn()} />);
  await fireEvent.press(ui.getAllByText('Share Post')[1]!);
  await dismiss();
  expect(Share.share).not.toHaveBeenCalled();
});

it('retires a queued share when dismissal switches to a different source', async () => {
  const view = await render(<ShareSheet visible postId="first" onClose={jest.fn()} />);
  await fireEvent.press(view.getAllByText('Share Post')[1]);
  await view.rerender(<ShareSheet visible={false} postId="second" onClose={jest.fn()} />);
  await dismiss();
  expect(Share.share).not.toHaveBeenCalled();
});
