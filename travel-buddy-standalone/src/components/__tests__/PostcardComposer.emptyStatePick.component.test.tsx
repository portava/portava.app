import './composerDraftTestRuntime.ts';
/**
 * PostcardComposer — empty-state media pick test.
 *
 * Regression guard for the Camera / Library picker buttons in the empty state.
 * PostcardComposer now uses useMediaPicker (not a direct MediaSourceSheet render),
 * so these tests mock useMediaPicker and drive picks via the returned pickMedia promise.
 *
 * Tests:
 *   1. Camera and Library buttons are visible in the empty state.
 *   2. Pressing Camera calls pickMedia.
 *   3. Pressing Library calls pickMedia.
 *   4. Resolving pickMedia with an asset populates the preview and hides the picker.
 */
import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';
import type * as ImagePickerNS from 'expo-image-picker';

// ── Module mocks ──────────────────────────────────────────────────────────────

// Variables prefixed with "mock" so Jest's hoisting guard permits them inside the factory.
let resolvePick: ((assets: ImagePickerNS.ImagePickerAsset[] | null) => void) | null = null;
const mockPickMedia = jest.fn(() =>
  new Promise<ImagePickerNS.ImagePickerAsset[] | null>((resolve) => {
    resolvePick = resolve;
  }),
);

// NOTE: intentionally exhaustive — useMediaPicker is the only export used.
jest.mock('../../hooks/useMediaPicker', () => ({
  useMediaPicker: () => ({ pickMedia: mockPickMedia }),
}));

// NOTE: intentionally exhaustive — useSafeAreaInsets is the only export used.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — KeyboardSafeView is a scroll wrapper;
// we pass children through so layout assertions still work.
jest.mock('../ui/KeyboardSafeView', () => ({
  KeyboardSafeView: ({ children }: any) => children,
}));

// NOTE: intentionally exhaustive — postcards service is not called during the
// pick phase; stubs prevent Supabase network calls.
jest.mock('../../services/postcards.ts', () => ({
  validatePostcardMedia: jest.fn(() => ({ ok: true })),
  createPostcard: jest.fn(),
  getUploadUrl: jest.fn(),
  uploadToSignedUrl: jest.fn(),
  completeUpload: jest.fn(),
}));

// NOTE: intentionally exhaustive — validateMedia is called during pick to check
// video duration; stub always passes so the asset is accepted.
jest.mock('../../services/media.ts', () => ({
  validateMedia: jest.fn(() => ({ ok: true })),
}));

// NOTE: intentionally exhaustive — GlobalPlacePicker opens a full modal with
// map + network calls; stub prevents it from mounting native modules.
jest.mock('../selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ visible, onSelect }: any) => {
    const { Text } = require('react-native');
    return visible ? <Text onPress={() => onSelect({ id:'como', name:'Como', country:'Italy', city:'Como' })}>Choose Como</Text> : null;
  },
}));

// NOTE: intentionally exhaustive — StampPickerSheet opens a modal with Supabase
// stamp queries; stub prevents network calls and native dependencies.
jest.mock('../StampPickerSheet', () => ({
  StampPickerSheet: ({ visible, onSelect }: any) => {
    const { Text } = require('react-native');
    return visible ? <>
      <Text onPress={() => onSelect({ stampDefinitionId:'lake', name:'Lake stamp' })}>Choose lake stamp</Text>
      <Text onPress={() => onSelect({ stampDefinitionId:'city', name:'City stamp' })}>Choose city stamp</Text>
    </> : null;
  },
}));

// NOTE: intentionally exhaustive — StampOverlayBadge renders SVG paths that
// require native canvas; it is never shown during the empty-state pick flow.
jest.mock('../StampOverlayBadge', () => ({
  StampOverlayBadge: () => null,
}));

// NOTE: intentionally exhaustive — locationPayload helper converts a Place to API
// fields; stub returns empty object (location not exercised in this test).
jest.mock('../../lib/location/locationPayload.ts', () => ({
  placeToLocationFields: jest.fn(() => ({})),
}));

// ── Import component under test ───────────────────────────────────────────────
import { PostcardComposer } from '../PostcardComposer.tsx';
import * as draftAssets from '../../services/composerDraftAsset.ts';

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeAsset(): ImagePickerNS.ImagePickerAsset {
  return {
    uri: 'file:///test/postcard.jpg',
    type: 'image',
    mimeType: 'image/jpeg',
    width: 1200,
    height: 800,
    fileName: 'postcard.jpg',
    fileSize: 500_000,
    duration: null,
    assetId: null,
    base64: null,
    exif: null,
    pairedVideoAsset: undefined,
  } as ImagePickerNS.ImagePickerAsset;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('PostcardComposer — empty-state pick flow', () => {
  beforeEach(() => {
    mockPickMedia.mockClear();
    resolvePick = null;
    // Provide a fresh pending promise for each test.
    mockPickMedia.mockImplementation(
      () =>
        new Promise<ImagePickerNS.ImagePickerAsset[] | null>((resolve) => {
          resolvePick = resolve;
        }),
    );
  });

  async function openPhoto() {
    const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={jest.fn()} />);
    await act(async () => { fireEvent.press(view.getByText('Library')); });
    await waitFor(() => expect(resolvePick).not.toBeNull());
    await act(async () => { resolvePick!([makeAsset()]); });
    await view.findByText('Change');
    return view;
  }

  it('offers separate city selection and clearing without reopening the picker', async () => {
    const view = await openPhoto();
    await fireEvent.press(view.getByRole('button', {name: 'Search for a city'}));
    await fireEvent.press(view.getByText('Choose Como'));
    const change = view.getByRole('button', {name: 'Change city, Como, Italy'});
    const clear = view.getByRole('button', {name: 'Clear city'});
    expect(change).not.toContainElement(clear);
    await fireEvent.press(clear);
    expect(view.queryByText('Choose Como')).toBeNull();
    expect(view.queryByText('Como, Italy')).toBeNull();
    expect(view.getByRole('button', {name: 'Search for a city'})).toBeTruthy();
  });

  it('allows size, corner and ink changes without dragging, keeping placement on replacement', async () => {
    const view = await openPhoto();
    const button = (name: string) => view.getByRole('button', {name});
    await fireEvent.press(button('Add a stamp (optional)'));
    await fireEvent.press(view.getByText('Choose lake stamp'));
    const smaller = () => button('Decrease stamp size');
    const larger = () => button('Increase stamp size');
    expect(smaller().props.accessibilityValue.text).toBe('28%');
    for (let i=0; i<4; i++) await fireEvent.press(smaller());
    expect(smaller()).toBeDisabled();
    expect(smaller().props.accessibilityValue.text).toBe('12%');
    for (let i=0; i<10; i++) await fireEvent.press(larger());
    expect(larger()).toBeDisabled();
    expect(larger().props.accessibilityValue.text).toBe('50%');
    for (const label of ['Top left', 'Top right', 'Bottom left', 'Bottom right']) {
      const name = `Move stamp, ${label}`;
      await fireEvent.press(button(name));
      expect(view.getByRole('button', {name, selected:true})).toBeTruthy();
      expect(view.getAllByRole('button', {name:/Move stamp, /, selected:true})).toHaveLength(1);
    }
    const position = () => view.getByLabelText(/stamp position/);
    const move = (actionName: string) => fireEvent(position(), 'accessibilityAction', { nativeEvent: { actionName } });
    await move('left');
    await move('up');
    expect(position().props.accessibilityValue.text).toBe('78% from left, 78% from top');
    await move('right');
    for (let i = 0; i < 9; i++) await move('down');
    expect(position().props.accessibilityValue.text).toBe('80% from left, 92% from top');
    await fireEvent.press(button('Move stamp, Bottom right'));
    await fireEvent.press(button('Dark ink'));
    await fireEvent.press(button('Replace stamp'));
    await fireEvent.press(view.getByText('Choose city stamp'));
    expect(view.getByText('City stamp')).toBeTruthy();
    expect(view.getByRole('button', {name:'Dark ink', selected:true})).toBeTruthy();
    expect(view.getByRole('button', {name:'Move stamp, Bottom right', selected:true})).toBeTruthy();
    expect(larger()).toBeDisabled();
    await fireEvent.press(button('Remove stamp'));
    expect(view.queryByText('City stamp')).toBeNull();
    expect(button('Add a stamp (optional)')).toBeTruthy();
  });

  it('shows Camera and Library buttons in the empty state', async () => {
    const { getByText } = await render(
      <PostcardComposer visible={true} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );
    expect(getByText('Camera')).toBeTruthy();
    expect(getByText('Library')).toBeTruthy();
  });

  it('pressing Camera calls pickMedia', async () => {
    const { getByText } = await render(
      <PostcardComposer visible={true} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );

    await act(async () => {
      fireEvent.press(getByText('Camera'));
    });

    await waitFor(() => expect(mockPickMedia).toHaveBeenCalledTimes(1));
    expect(mockPickMedia).toHaveBeenCalledWith(
      expect.objectContaining({ mediaTypes: ['images', 'videos'], videoMaxDuration: 60 }),
    );
  });

  it('pressing Library calls pickMedia', async () => {
    const { getByText } = await render(
      <PostcardComposer visible={true} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );

    await act(async () => {
      fireEvent.press(getByText('Library'));
    });

    await waitFor(() => expect(mockPickMedia).toHaveBeenCalledTimes(1));
  });

  it('resolving pickMedia with an asset populates the preview and hides the picker', async () => {
    const { getByText, queryByText } = await render(
      <PostcardComposer visible={true} onClose={jest.fn()} onSuccess={jest.fn()} />,
    );

    // Trigger the picker.
    await act(async () => {
      fireEvent.press(getByText('Camera'));
    });

    await waitFor(() => expect(resolvePick).not.toBeNull());

    // Simulate selecting an asset.
    await act(async () => {
      resolvePick!([makeAsset()]);
    });

    // Empty-state picker buttons should be gone after asset is set.
    await waitFor(() => expect(queryByText('Camera')).toBeNull());

    // The "Change" button in the preview area should now be visible.
    expect(getByText('Change')).toBeTruthy();
  });

  it('a copy completing after close is removed without resurrecting the selected media', async () => {
    let finish!: (uri: string) => void;
    const copy = jest.mocked(draftAssets.preserveDraftAsset).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const remove = jest.mocked(draftAssets.discardDraftAsset);
    copy.mockClear(); remove.mockClear();
    try {
      const view = await render(<PostcardComposer visible onClose={jest.fn()} onSuccess={jest.fn()} />);
      await act(async () => { fireEvent.press(view.getByText('Camera')); resolvePick!([makeAsset()]); });
      await waitFor(() => expect(copy).toHaveBeenCalled());
      await act(async () => { fireEvent.press(view.getByLabelText('Close postcard composer')); });
      await act(async () => { finish('file:///owned/durable.jpg'); });
      expect(remove).toHaveBeenCalledWith('file:///owned/durable.jpg', 'draft-owner');
      expect(view.queryByText('Change')).toBeNull();
    } finally { copy.mockClear(); remove.mockClear(); }
  });
});
