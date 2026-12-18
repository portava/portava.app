/**
 * useMediaComposer — photo-URL upload path tests.
 *
 * Verifies that for each optional-photo policy the upload result URL is
 * available for inclusion in a submit payload after a successful upload.
 *
 * uploadItem now reads item data from an itemsRef snapshot (kept fresh via
 * useEffect) rather than relying on React's eager state evaluation.  This
 * makes the tests runnable under React 19 concurrent mode in jest-expo.
 */

import React from 'react';
import { TouchableOpacity } from 'react-native';
import { render, renderHook, act } from '@testing-library/react-native';
import { fireEvent } from '@testing-library/react-native';
import { useMediaComposer } from '../../hooks/useMediaComposer.ts';
import type { ContentPolicyKey } from '../../lib/contentMediaPolicy.ts';
import type * as ImagePickerNS from 'expo-image-picker';
import { uploadMedia } from '../../services/media.ts';

// NOTE: exhaustive by design — only the two permission functions are used here;
// spreading requireActual would pull in native expo-image-picker bindings that
// crash jest without a device or Expo Go context.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: true, status: 'granted' }),
  ),
  requestCameraPermissionsAsync: jest.fn(() =>
    Promise.resolve({ granted: true, status: 'granted' }),
  ),
}));

const UPLOADED_URL = 'https://cdn.example.com/uploads/test-photo.jpg';

// NOTE: exhaustive by design — only validateMedia and uploadMedia are exercised;
// spreading requireActual would pull in real Supabase / fetch network calls.
jest.mock('../../services/media.ts', () => ({
  validateMedia: jest.fn(() => ({ ok: true })),
  uploadMedia: jest.fn(() =>
    Promise.resolve({ ok: true, url: UPLOADED_URL }),
  ),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeImageAsset(id = 'img'): ImagePickerNS.ImagePickerAsset {
  return {
    uri: `file:///test/${id}.jpg`,
    type: 'image',
    mimeType: 'image/jpeg',
    width: 1200,
    height: 900,
    fileName: `${id}.jpg`,
    fileSize: 512000,
    duration: null,
    assetId: null,
    base64: null,
    exif: null,
    pairedVideoAsset: undefined,
  } as ImagePickerNS.ImagePickerAsset;
}

function UploadHarness({
  policyKey,
  assetId = 'test',
  onDone,
}: {
  policyKey: ContentPolicyKey;
  assetId?: string;
  onDone: (url: string | null) => void;
}) {
  const { items, onPickResult, uploadItem } = useMediaComposer(policyKey);

  React.useEffect(() => {
    onPickResult({ ...makeImageAsset(assetId), photoCapturedAt: '2026-03-04T05:06:07.000Z' } as ImagePickerNS.ImagePickerAsset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpload = () => {
    const item = items[0];
    if (!item) return;
    uploadItem(item.id).then((r) => onDone(r?.url ?? null));
  };

  return <TouchableOpacity testID="upload" onPress={handleUpload} />;
}

describe('useMediaComposer — photo URL reaches submit payload', () => {
  it("'tripCover': upload result URL is passed to onDone after successful upload", async () => {
    const onDone = jest.fn();
    const view = await render(<UploadHarness policyKey="tripCover" assetId="cover" onDone={onDone} />);

    await act(async () => {
      fireEvent.press(view.getByTestId('upload'));
      await new Promise<void>((r) => setTimeout(r, 30));
    });

    expect(onDone).toHaveBeenCalledWith(UPLOADED_URL);
    expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ photoCapturedAt: '2026-03-04T05:06:07.000Z' }));
  });

  it('retains the completed file when another transfer throws and retries only the failed file', async () => {
    const { result } = await renderHook(() => useMediaComposer('review'));
    await act(async () => {
      result.current.onPickResult(makeImageAsset('first'));
      result.current.onPickResult(makeImageAsset('second'));
    });
    const ids = result.current.items.map(item => item.id);
    expect(ids).toHaveLength(2);
    const upload = jest.mocked(uploadMedia);
    upload.mockClear();
    upload.mockRejectedValueOnce(new Error('Connection lost'));
    await act(async () => {
      const batch = await result.current.uploadAll();
      expect(batch.get(ids[0]!)).toBeNull();
      expect(batch.get(ids[1]!)?.url).toBe(UPLOADED_URL);
    });
    expect(result.current.items.map(item => item.uploadState)).toEqual(['error', 'done']);
    await act(async () => { await result.current.retryUpload(ids[0]!); });
    expect(result.current.items.map(item => item.uploadState)).toEqual(['done', 'done']);
    expect(upload.mock.calls.map(([asset]) => asset.uri)).toEqual([
      'file:///test/first.jpg', 'file:///test/second.jpg', 'file:///test/first.jpg',
    ]);
  });

  it("'review': upload result URL is passed to onDone after successful upload", async () => {
    const onDone = jest.fn();
    const view = await render(<UploadHarness policyKey="review" assetId="ev1" onDone={onDone} />);

    await act(async () => {
      fireEvent.press(view.getByTestId('upload'));
      await new Promise<void>((r) => setTimeout(r, 30));
    });

    expect(onDone).toHaveBeenCalledWith(UPLOADED_URL);
  });

  it("'buddyApplication': upload result URL is passed to onDone after successful upload", async () => {
    const onDone = jest.fn();
    const view = await render(<UploadHarness policyKey="buddyApplication" assetId="profile" onDone={onDone} />);

    await act(async () => {
      fireEvent.press(view.getByTestId('upload'));
      await new Promise<void>((r) => setTimeout(r, 30));
    });

    expect(onDone).toHaveBeenCalledWith(UPLOADED_URL);
  });

  it("'hiddenGem': upload result URL is passed to onDone after successful upload", async () => {
    const onDone = jest.fn();
    const view = await render(<UploadHarness policyKey="hiddenGem" assetId="gem" onDone={onDone} />);

    await act(async () => {
      fireEvent.press(view.getByTestId('upload'));
      await new Promise<void>((r) => setTimeout(r, 30));
    });

    expect(onDone).toHaveBeenCalledWith(UPLOADED_URL);
  });
});
