/** The camera that opens by itself on the post page opens once for each visit, also when the login ends meanwhile. */
import './composerDraftTestRuntime.ts';
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { emitObservedAuthEvent } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

// NOTE: the phone's camera; the page only asks for it and gets nothing back.
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: null })),
}));
// NOTE: nothing is posted in these cases.
jest.mock('../../hooks/usePosts.ts', () => ({ usePostActions: () => ({ create: jest.fn(), submitting: false }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import { UnifiedPostComposer } from '../PulseCreate.tsx';

const cameras = () => jest.mocked(ImagePicker.launchCameraAsync).mock.calls.length;
beforeEach(() => { jest.mocked(ImagePicker.launchCameraAsync).mockClear(); });

async function open() {
  const view = await render(<UnifiedPostComposer onClose={jest.fn()} openCameraOnMount />);
  await waitFor(() => expect(cameras()).toBe(1));
  return view;
}

it('opens no second camera when the login ends: the form starts again while the page is already leaving', async () => {
  const view = await open();
  await act(async () => { fireEvent.press(view.getByText('Post Update')); });
  await act(async () => { setDiscoveryViewerFromSession(null); emitObservedAuthEvent('SIGNED_OUT', null); });
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(view.queryByLabelText('Discard post draft')).toBeNull(); // it did start again: nothing is chosen any more
  expect(cameras()).toBe(1);
});

it('opens no second camera over the form when somebody is muted or blocked meanwhile', async () => {
  await open();
  await act(async () => { invalidateDiscoveryCaches(); });
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(cameras()).toBe(1);
});

it('still opens the camera when the form starts again before the camera has come up', async () => {
  let allow!: (answer: { granted: boolean }) => void;
  jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockImplementationOnce((() => new Promise((resolve) => { allow = resolve; })) as never);
  await render(<UnifiedPostComposer onClose={jest.fn()} openCameraOnMount />);
  await act(async () => { setDiscoveryViewerFromSession(null); });
  await act(async () => { allow({ granted: true }); });
  await waitFor(() => expect(cameras()).toBe(1));
});

it('opens it again on the next visit', async () => {
  const first = await open();
  await first.unmount();
  await render(<UnifiedPostComposer onClose={jest.fn()} openCameraOnMount />);
  await waitFor(() => expect(cameras()).toBe(2));
});
