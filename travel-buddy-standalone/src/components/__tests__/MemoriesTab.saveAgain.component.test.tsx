/**
 * CreateMemoryModal — a save that is sent again after its answer was lost: the same form, the same photo, one memory.
 * In a file of its own, like its neighbours: the stubs carry one render.
 */

import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { CreateMemoryModal } from '../MemoriesTab.tsx';
import { uploadMedia } from '../../services/media.ts';
import { createPassportMemory } from '../../services/passportStamps.ts'; jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) }));

// ── Module mocks ───────────────────────────────────────────────────────────────

// NOTE: intentionally exhaustive — Modal's animation lifecycle leaves a floating
// async act() scope after render(), which collides with subsequent explicit
// act() calls (overlapping act() → corrupted actScopeDepth → state never
// flushes).  The Proxy replaces only 'Modal' with a synchronous View; all
// other react-native exports fall through untouched via Reflect.get.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const R = require('react') as typeof import('react');
        return ({ children, visible }: { children: import('react').ReactNode; visible?: boolean }) =>
          visible ? R.createElement(target.View as React.ComponentType, null, children) : null;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});

// NOTE: intentionally exhaustive — expo-image-picker requires native camera
// permission modules unavailable in the jest-expo runner.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchImageLibraryAsync: jest.fn().mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///picked-photo.jpg', mimeType: 'image/jpeg' }],
  }),
  MediaTypeOptions: { Images: 'Images' },
}));

// NOTE: intentionally exhaustive — uploadMedia calls the API server and Supabase
// auth stack; pulling requireActual would cause live network requests.
jest.mock('../../services/media', () => ({
  uploadMedia: jest.fn(),
}));

// NOTE: intentionally exhaustive — createPassportMemory calls the API server and
// Supabase auth stack; pulling requireActual would cause live network requests.
jest.mock('../../services/passportStamps', () => ({
  createPassportMemory: jest.fn(),
  updatePassportMemory: jest.fn(),
}));

// NOTE: intentionally exhaustive — KeyboardSafeView wraps KeyboardAvoidingView
// with native keyboard metrics that crash the jest-expo runner.
jest.mock('../ui/KeyboardSafeView', () => {
  const ReactActual = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    KeyboardSafeView: ({ children }: { children: unknown }) =>
      ReactActual.createElement(View, null, children),
  };
});

// NOTE: intentionally exhaustive — expo-av (Video component) requires native
// AV modules unavailable in the jest-expo runner; SharedVideoPlayer wraps it.
jest.mock('expo-av', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = jest.requireActual('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    Video: (props: Record<string, unknown>) => R.createElement(View, { testID: 'expo-av-video', ...props }),
    ResizeMode: { CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch', NONE: 'none' },
  };
});

// NOTE: intentionally exhaustive — SharedVideoPlayer wraps expo-av Video;
// pulling requireActual pulls in the native AV module which crashes the runner.
jest.mock('../ui/SharedVideoPlayer', () => ({
  SharedVideoPlayer: () => null,
}));

// NOTE: intentionally exhaustive — VideoThumbnail imports expo-image which
// requires a native module unavailable in the jest-expo runner.
jest.mock('../ui/VideoThumbnail.tsx', () => ({
  VideoThumbnail: () => null,
}));

// NOTE: intentionally exhaustive — SaveButton imports the saves service graph
// (Supabase + API token stack); pulling requireActual would cause OOM.
jest.mock('../SaveButton', () => ({ SaveButton: () => null }));

// NOTE: intentionally exhaustive — MediaSourceSheet renders a bottom sheet UI
// (ActionSheet + native picker buttons) that requires user interaction in the
// real app.  The stub bypasses the sheet and immediately drives the already-
// mocked expo-image-picker, so tests exercise the real upload code path.
jest.mock('../ui/MediaSourceSheet', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react') as typeof import('react');
  return {
    MediaSourceSheet: ({
      visible,
      onResult,
      onClose,
    }: {
      visible: boolean;
      onResult: (asset: unknown) => void;
      onClose: () => void;
    }) => {
      React.useEffect(() => {
        if (!visible) return;
        let cancelled = false;
        // Resolve via the already-mocked expo-image-picker so per-test
        // mockResolvedValue / mockResolvedValueOnce overrides are honoured.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const ImagePicker = require('expo-image-picker');
        ImagePicker.launchImageLibraryAsync({}).then(
          (result: { canceled: boolean; assets?: Array<{ uri: string; mimeType?: string }> }) => {
            if (cancelled) return;
            if (result.canceled || !result.assets?.length) { onClose(); return; }
            onResult(result.assets[0]);
          },
        );
        return () => { cancelled = true; };
      }, [visible]);
      return null;
    },
  };
});

// ── Typed mocks ────────────────────────────────────────────────────────────────

const uploadMediaMock          = uploadMedia          as jest.Mock;
const createPassportMemoryMock = createPassportMemory as jest.Mock;

// ── Lifecycle ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  uploadMediaMock.mockReset();
  createPassportMemoryMock.mockReset();
});

// ── Helpers ────────────────────────────────────────────────────────────────────

async function settleWith(setup: () => void): Promise<void> {
  await act(async () => {
    setup();
    await new Promise<void>((r) => setTimeout(r, 30));
  });
}

describe('CreateMemoryModal — saving again', () => {
  it('a save after a lost answer names the same form and sends the same photo; the next memory is another one', async () => {
    uploadMediaMock.mockResolvedValue({ ok: true, url: 'https://cdn.example.com/uploads/photo.jpg', mediaType: 'image/jpeg' });
    createPassportMemoryMock.mockResolvedValueOnce({ ok: false, message: 'Network error' }).mockResolvedValue({ ok: true, data: { id: 'mem-new' } });
    const onCreated = jest.fn();
    await render(<CreateMemoryModal visible onClose={jest.fn()} onCreated={onCreated} />);
    const save = () => settleWith(() => { fireEvent.press(screen.getByText('Save Memory')); });
    fireEvent.changeText(screen.getByPlaceholderText('A memorable moment\u2026'), 'Sunrise');
    await settleWith(() => { fireEvent.press(screen.getByText('Add photo or video')); });
    await waitFor(() => screen.getByText('Change'), { timeout: 5_000 });
    await save();
    expect(onCreated).not.toHaveBeenCalled();
    await save();
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(uploadMediaMock).toHaveBeenCalledTimes(1);
    fireEvent.changeText(screen.getByPlaceholderText('A memorable moment\u2026'), 'Sunset');
    await save();
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2));
    const [first, again, next] = createPassportMemoryMock.mock.calls.map(([body]) => body);
    expect(typeof first.requestKey).toBe('string');
    expect(again).toEqual(first);
    expect(next.requestKey).not.toBe(first.requestKey);
  });
});
