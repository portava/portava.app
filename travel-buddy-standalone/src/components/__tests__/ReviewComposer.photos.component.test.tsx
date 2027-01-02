/**
 * The photos in the review form: what leaves the phone, and what the person is told about who will see them.
 *
 * The form, the tray, the composer behind it and the review service are real. The network, the login, the upload and the
 * system's photo picker are not.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import ReviewComposerScreen from '../../../app/review/[entityType]/[entityId].tsx';
import { uploadMedia } from '../../services/media.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';

const mockToken = `e30.${btoa(JSON.stringify({ sub: '5c0e0f7e-1111-4111-8111-111111111111' }))}.c2ln`;

// NOTE: intentionally exhaustive — requireActual pulls native-module internals that are not safe under jest.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ router: { back: jest.fn(), canGoBack: () => true }, useLocalSearchParams: jest.fn() }));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ isAuthed: true }) }));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => mockToken, isCurrentSessionToken: async () => true }));
jest.mock('../../services/media.ts', () => ({ ...jest.requireActual('../../services/media.ts'), uploadMedia: jest.fn() }));
// NOTE: intentionally exhaustive — the button opens a native picker. The stub picks one photo.
jest.mock('../ui/MediaPickerButton.tsx', () => ({
  MediaPickerButton: ({ composer }: any) => jest.requireActual('react').createElement(jest.requireActual('react-native').Text, { onPress: () => composer.onPickResult({ uri: 'file:///new.jpg', type: 'image', mimeType: 'image/jpeg', width: 10, height: 10 }) }, 'Pick a photo'),
}));

const PERSON = '5c0e0f7e-1111-4111-8111-111111111111', at = (n: number) => `post-media/${PERSON}/179000000000${n}.jpg`;
const originalFetch = globalThis.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
let sent: Array<{ method: string; body: any }> = [];
let signed: string[] = [];
let mine: object = { exists: false, reviewId: null };

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  sent = [];
  signed = [];
  setDiscoveryViewerFromSession(PERSON);
  _resetBatchSignCache();
  _setTestSignTokenProvider(async () => mockToken);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(uploadMedia).mockResolvedValue({ ok: true, url: at(9), mediaType: 'image' } as Awaited<ReturnType<typeof uploadMedia>>);
  jest.mocked(useLocalSearchParams).mockReturnValue({ entityType: 'trip', entityId: 't', entityName: 'Lisbon' });
  globalThis.fetch = jest.fn(async (url: string, init: any = {}) => {
    if (String(url).includes('/media/sign')) signed.push(...JSON.parse(init.body).urls);
    if (String(url).includes('/media/sign')) return { ok: true, status: 200, json: async () => ({ signed: {}, ttlSeconds: 60 }) };
    if (String(url).includes('my-review')) return { ok: true, status: 200, json: async () => mine };
    sent.push({ method: init.method, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ id: 'r' }) };
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  await act(async () => { setDiscoveryViewerFromSession(null); });
  _setTestSignTokenProvider(null);
  jest.mocked(Alert.alert).mockRestore();
  globalThis.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

const written = (photos?: string[]) => ({ exists: true, reviewId: 'r', rating: 4, body: 'Lovely', tags: [], anonymous: false, ...(photos ? { photos } : {}) });
const removes = () => screen.queryAllByRole('button', { name: 'Remove attachment' });
async function edit(photos: string[] | undefined, change: () => Promise<void>) {
  mine = written(photos);
  await render(<ReviewComposerScreen />);
  await screen.findByRole('header', { name: 'Edit Your Review' });
  await change();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Update Review' })); });
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.method).toBe('PATCH');
  return sent[0]!.body;
}
const pick = () => act(async () => { fireEvent.press(screen.getByText('Pick a photo')); });

describe('editing a review with photos', () => {
  it('shows the ones it has, and an edit of the words does not touch them', async () => {
    const body = await edit([at(1), at(2)], async () => {
      expect(removes()).toHaveLength(2);
      await waitFor(() => expect(signed.sort()).toEqual([at(1), at(2)])); // a stored photo has to be signed before it can be seen
    });
    expect(body).toMatchObject({ rating: 4, body: 'Lovely' });
    expect(body).not.toHaveProperty('photos');
  });

  it('one that is taken out goes, and the other stays', async () => {
    expect((await edit([at(1), at(2)], async () => { await act(async () => { fireEvent.press(removes()[0]!); }); })).photos).toEqual([at(2)]);
  });

  it('taking out the last one empties them', async () => {
    expect((await edit([at(1)], async () => { await act(async () => { fireEvent.press(removes()[0]!); }); })).photos).toEqual([]);
  });

  it('a new one is added to those that are there, and there is no room for a fourth', async () => {
    expect((await edit([at(1), at(2)], async () => { await pick(); expect(screen.queryByText('Pick a photo')).toBeNull(); })).photos).toEqual([at(1), at(2), at(9)]);
  });

  it('with an older server, which does not say what there is, only a new photo is sent', async () => {
    expect(await edit(undefined, async () => {})).not.toHaveProperty('photos');
  });
});

it('a new review carries the photo that was picked', async () => {
  mine = { exists: false, reviewId: null };
  await render(<ReviewComposerScreen />);
  await fireEvent.press(await screen.findByLabelText('5 stars'));
  await pick();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Submit Review' })); });
  await waitFor(() => expect(sent).toEqual([{ method: 'POST', body: expect.objectContaining({ rating: 5, photos: [at(9)] }) }]));
});

describe('who will see the photos', () => {
  const READERS = 'Everyone who can read your review can see its photos.', GIVES_AWAY = /What a photo shows can still give you away/;
  it('is said beside them, and what stays visible when the name does not', async () => {
    mine = { exists: false, reviewId: null };
    await render(<ReviewComposerScreen />);
    await screen.findByText(READERS);
    expect(screen.queryByText(GIVES_AWAY)).toBeNull();
    await fireEvent.press(screen.getByText('Post anonymously'));
    expect(screen.getByText(GIVES_AWAY)).toBeTruthy();
  });

  it('a review of an event has no photos, so nothing is said about them', async () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ entityType: 'event', entityId: 'e', entityName: 'Fado' });
    await render(<ReviewComposerScreen />);
    await fireEvent.press(await screen.findByText('Post anonymously'));
    expect([READERS, GIVES_AWAY].map((words) => screen.queryAllByText(words).length)).toEqual([0, 0]);
  });
});
