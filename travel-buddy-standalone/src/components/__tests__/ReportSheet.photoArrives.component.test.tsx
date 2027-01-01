/**
 * A safety report with a photo: what leaves the phone, and what the person is told.
 *
 * The upload door answers `post-media/<person>/<time>.jpg`, which is no web address. The other tests of this sheet pretend
 * that it answers a full one and replace the report service, so none of them could see that the server refused every
 * report with a photo. Here the sheet and the service are real. Only the upload, the sign-in and the server's answer are not.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ReportSheet } from '../ReportSheet.tsx';

const mockUploadAll = jest.fn();

// NOTE: exhaustive. A real Supabase client starts native auth and storage at import.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true }));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'viewer', sessionId: 's', isCurrent: () => true, invalidate: () => {} }),
  messagingOwnerToken: async () => 'synthetic',
}));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ userId: 'viewer', sessionRevision: 0 }),
}));
// NOTE: intentionally exhaustive — the real module imports native Supabase bindings.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({ blockedIds: new Set(), blockerIds: new Set(), isLoading: false, addBlock: () => {}, removeBlock: () => {}, refresh: () => {} }),
}));
// NOTE: intentionally exhaustive — KeyboardAvoidingView internals are not needed under jest.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: any) => jest.requireActual('react').createElement(jest.requireActual('react-native').View, null, children),
}));
// NOTE: intentionally exhaustive — the real hook imports expo-image-picker. The stub holds one photo.
jest.mock('../../hooks/useMediaComposer.ts', () => ({
  useMediaComposer: () => ({ items: [{ id: 'photo', uploadState: 'idle', uploadedUrl: null }], uploadAll: () => mockUploadAll(), clearAll: () => {} }),
}));
// NOTE: intentionally exhaustive — the tray uses Reanimated, the button opens a native picker.
jest.mock('../ui/MediaAttachmentTray.tsx', () => ({ MediaAttachmentTray: () => null }));
jest.mock('../ui/MediaPickerButton.tsx', () => ({ MediaPickerButton: () => null }));

const UPLOADED = 'post-media/5c0e0f7e-1111-4111-8111-111111111111/1790000000000.jpg';
const original = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
const server = jest.fn();
const onReported = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
  globalThis.fetch = server;
  mockUploadAll.mockResolvedValue(new Map([['photo', { ok: true, url: UPLOADED }]]));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  jest.mocked(Alert.alert).mockRestore();
  globalThis.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

async function sendWithPhoto(status: number, body: unknown) {
  server.mockResolvedValue({ ok: status < 300, status, json: async () => body });
  await render(<ReportSheet visible onClose={() => {}} onReported={onReported} subjectType="user" subjectId="subject" />);
  await fireEvent.press(screen.getByText('Safety concern'));
  await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(screen.getByText('Submit report'));
  await waitFor(() => expect(server).toHaveBeenCalledTimes(1));
}

it('the photo goes with the report exactly as the upload named it, and then the person reads that it was sent', async () => {
  await sendWithPhoto(201, { reportId: 'receipt' });
  await screen.findByText('Report submitted');
  const [address, request] = server.mock.calls[0];
  expect(address).toBe('https://example.invalid/api/moderation/report');
  expect(JSON.parse(request.body)).toMatchObject({ category: 'safety_concern', imageUrl: UPLOADED });
  expect(onReported).toHaveBeenCalledTimes(1);
});

const REFUSAL = "That photo is someone else's upload. Attach one of your own.";
it.each([
  ['the server refuses the photo', 400, { error: 'invalid_payload', message: REFUSAL }, REFUSAL],
  ['the answer holds no receipt', 200, {}, 'Could not confirm report'],
])('when %s, nothing says that the report was sent, and the person reads why', async (_what, status, body, words) => {
  await sendWithPhoto(status, body);
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('There was a problem', words));
  expect(screen.queryByText('Report submitted')).toBeNull();
  expect(screen.getByText('Submit report')).toBeTruthy();
  expect(onReported).not.toHaveBeenCalled();
});
