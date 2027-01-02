/**
 * ReportSheet — dismissing while the safety photo uploads sends nothing.
 *
 * A safety report first uploads its optional photo, then sends the report.
 * If the person dismisses the sheet before the report itself is sent, the
 * report must not be sent afterwards, and nothing may be shown as submitted.
 * Without a dismissal the same path still uploads the photo and sends the
 * report with it (existing rule).
 *
 * Mounts the real ReportSheet. The media composer, picker and tray are the
 * same local stubs ReportSheet.photoClear uses; the upload is a deferred spy.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ReportSheet } from '../ReportSheet.tsx';
import { submitModerationReport } from '../../services/moderation.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';

let mockSessionRevision = 0;
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ userId: 'synthetic-viewer', sessionRevision: mockSessionRevision }),
}));

const mockUploadAll = jest.fn();

// NOTE: intentionally exhaustive — the real module imports native Supabase
// bindings and SessionContext that are unsafe under jest-expo.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({ useBlockedIds: jest.fn() }));

jest.mock('../../services/moderation.ts', () => ({
  ...jest.requireActual('../../services/moderation.ts'),
  submitModerationReport: jest.fn(),
}));

jest.mock('../../services/blocks.ts', () => ({
  ...jest.requireActual('../../services/blocks.ts'),
  blockUser: jest.fn(),
  unblockUser: jest.fn(),
}));

// NOTE: intentionally exhaustive — KeyboardAvoidingView internals are not
// needed under jest; a transparent passthrough wrapper is sufficient.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children, style }: any) => {
    const { View } = require('react-native');
    return <View style={style}>{children}</View>;
  },
}));

// NOTE: intentionally exhaustive — useMediaComposer imports expo-image-picker and
// Supabase bindings that crash jest-expo. The stub keeps items in React state and
// forwards uploadAll to a module-level spy so the test controls when it settles.
jest.mock('../../hooks/useMediaComposer.ts', () => {
  const React = require('react');
  return {
    useMediaComposer: jest.fn(() => {
      const [items, setItems] = React.useState([] as any[]);
      return {
        policy: { maxItems: 1, supportsCover: false, supportsAltText: false, allowsEditing: false, editAspect: undefined, videoMaxDuration: null, requireStoryVideoCrop: false },
        items,
        onPickResult: () => setItems([{ id: 'synthetic-item', uri: 'file:///synthetic/evidence.jpg', mimeType: 'image/jpeg', type: 'image', uploadState: 'idle', uploadedUrl: null }]),
        uploadAll: (...args: unknown[]) => mockUploadAll(...args),
        clearAll: () => setItems([]),
        removeItem: jest.fn(), reorderItems: jest.fn(), setCover: jest.fn(), setAltText: jest.fn(),
        uploadItem: jest.fn(), retryUpload: jest.fn(), cancelUpload: jest.fn(), preSeedFromUrls: jest.fn(),
        canAddMore: items.length < 1,
        primaryItem: items[0] ?? null,
      };
    }),
  };
});

// NOTE: intentionally exhaustive — the real tray uses Reanimated bindings.
jest.mock('../ui/MediaAttachmentTray.tsx', () => ({ MediaAttachmentTray: () => null }));

// NOTE: intentionally exhaustive — MediaPickerButton opens a native picker; the
// stub adds one synthetic photo through the composer.
jest.mock('../ui/MediaPickerButton.tsx', () => ({
  MediaPickerButton: ({ composer, label }: any) => {
    const { Pressable, Text } = require('react-native');
    return <Pressable accessibilityRole="button" onPress={() => composer.onPickResult({})}><Text>{label}</Text></Pressable>;
  },
}));

const mockSubmit = submitModerationReport as jest.Mock;
const UPLOADED = 'https://synthetic.invalid/evidence.jpg';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function modalHost() {
  const stack: unknown[] = [screen.root];
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.onRequestClose === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error('No modal host with onRequestClose');
}

beforeEach(() => {
  mockSessionRevision = 0;
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (useBlockedIds as jest.Mock).mockReturnValue({
    blockedIds: new Set<string>(), blockerIds: new Set<string>(), isLoading: false,
    addBlock: jest.fn(), removeBlock: jest.fn(), refresh: jest.fn(),
  });
  mockSubmit.mockResolvedValue({ ok: true });
});
afterEach(() => { jest.mocked(Alert.alert).mockRestore(); });

async function openSafetyReportWithPhoto() {
  const spies = { onClose: jest.fn(), onReported: jest.fn() };
  await render(
    <ReportSheet visible onClose={spies.onClose} onReported={spies.onReported}
      subjectType="user" subjectId="synthetic-subject" subjectUserId="synthetic-user-9" subjectName="Sam" />,
  );
  await fireEvent.press(screen.getByText('Safety concern'));
  await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(await screen.findByRole('button', { name: 'Add photo' }));
  await screen.findByRole('button', { name: 'Replace photo' });
  return spies;
}

it('dismissing while the photo uploads never sends the report', async () => {
  const upload = deferred<Map<string, { ok: boolean; url: string }>>();
  mockUploadAll.mockReturnValueOnce(upload.promise);
  const spies = await openSafetyReportWithPhoto();
  const submitting = fireEvent.press(screen.getByText('Submit report'));
  await waitFor(() => expect(mockUploadAll).toHaveBeenCalledTimes(1));
  await fireEvent(modalHost(), 'requestClose');
  expect(spies.onClose).toHaveBeenCalledTimes(1);
  await act(async () => { upload.resolve(new Map([['synthetic-item', { ok: true, url: UPLOADED }]])); });
  await submitting;
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(spies.onReported).not.toHaveBeenCalled();
  expect(screen.queryByText('Report submitted')).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('without a dismissal the uploaded photo is sent with the report', async () => {
  mockUploadAll.mockResolvedValueOnce(new Map([['synthetic-item', { ok: true, url: UPLOADED }]]));
  const spies = await openSafetyReportWithPhoto();
  await fireEvent.press(screen.getByText('Submit report'));
  await screen.findByText('Report submitted');
  expect(mockSubmit.mock.calls[0][0]).toEqual(expect.objectContaining({ category: 'safety_concern', imageUrl: UPLOADED, subjectId: 'synthetic-subject' }));
  expect(spies.onReported).toHaveBeenCalledTimes(1);
  expect(spies.onClose).not.toHaveBeenCalled();
});

it.each(['hide', 'replace', 'unmount', 'new sign-in'] as const)('never sends after the parent chooses to %s during upload', async change => {
  const upload = deferred<Map<string, { ok: boolean; url: string }>>();
  mockUploadAll.mockReturnValueOnce(upload.promise);
  const spies = await openSafetyReportWithPhoto();
  const submitting = fireEvent.press(screen.getByText('Submit report'));
  await waitFor(() => expect(mockUploadAll).toHaveBeenCalledTimes(1));
  if (change === 'new sign-in') mockSessionRevision++;
  if (change === 'unmount') await screen.unmount();
  else await screen.rerender(
    <ReportSheet visible={change !== 'hide'} {...spies} subjectType="user"
      subjectId={change === 'replace' ? 'other' : 'synthetic-subject'} subjectUserId="synthetic-user-9" subjectName="Sam" />,
  );
  await act(async () => { upload.resolve(new Map([['synthetic-item', { ok: true, url: UPLOADED }]])); });
  await submitting;
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(spies.onReported).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
  if (change === 'replace' || change === 'new sign-in') expect(screen.getByText("What's the issue?")).toBeTruthy();
});

it('keeps a failed photo attached for retry rather than filing without it', async () => {
  const spies = await openSafetyReportWithPhoto();
  mockUploadAll.mockResolvedValueOnce(new Map([['synthetic-item', { ok: false }]]));
  await fireEvent.press(screen.getByText('Submit report'));
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalled();
  expect(screen.getByText('Replace photo')).toBeTruthy();
  mockUploadAll.mockResolvedValueOnce(new Map([['synthetic-item', { ok: true, url: UPLOADED }]]));
  await fireEvent.press(screen.getByText('Submit report'));
  expect(mockSubmit.mock.calls[0][0]).toMatchObject({ imageUrl: UPLOADED });
  expect(spies.onReported).toHaveBeenCalledTimes(1);
});
