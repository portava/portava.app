import './composerDraftTestRuntime.ts';
/**
 * PulseCreate — posting TO a trip (/create?tripId=…, the trip page's Add Post).
 *
 * The trip page's Add Post used to open the composer with no trip, so the post
 * was a standalone post and never reached the trip's Trip Posts list. With a
 * tripId the composer says it is posting to the trip and who will see it, sends
 * `tripId`, and does not offer Highlight, whose own composer cannot post to a trip.
 */
import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';

const mockCreate = jest.fn(async (..._args: unknown[]) => ({ ok: true, data: { id: 'post-1' } }));
// NOTE: intentionally exhaustive — create/submitting are the only hook fields the composer reads.
jest.mock('../../hooks/usePosts.ts', () => ({
  usePostActions: () => ({ create: (...a: unknown[]) => mockCreate(...a), submitting: false }),
}));

// NOTE: intentionally exhaustive — signOut is the only session field the composer reads.
jest.mock('../../context/SessionContext.tsx', () => ({
  useSession: () => ({ userId: 'draft-owner', signOut: jest.fn() }),
}));

// NOTE: intentionally exhaustive — useSafeAreaInsets is the only export used.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — a pass-through scroll wrapper.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: any) => children,
  KeyboardSafeView: ({ children }: any) => children,
}));

import * as tagging from '../../services/tagging.ts';
// NOTE: intentionally exhaustive — the place picker is a full modal.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentionally exhaustive — the highlight composer is a separate flow.
jest.mock('../HighlightComposer.tsx', () => ({ HighlightComposer: () => null }));
// NOTE: intentionally exhaustive — the filter editor is a separate flow.
jest.mock('../MediaFilterEditor.tsx', () => ({ MediaFilterEditor: () => null }));
// NOTE: intentionally exhaustive — no media is picked in these tests.
jest.mock('../../hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn(async () => null) }) }));
// NOTE: intentionally exhaustive — a native spinner.
jest.mock('@react-native-community/datetimepicker', () => () => null);
// NOTE: intentionally exhaustive — upload is never reached without media.
jest.mock('../../services/media.ts', () => ({
  uploadMedia: jest.fn(),
  validateMedia: jest.fn(() => ({ ok: true })),
}));

import { Alert } from 'react-native';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { composerDraftKey } from '../../services/localComposerDraft.ts';
import { UnifiedPostComposer } from '../PulseCreate.tsx';

async function postUpdate(view: Awaited<ReturnType<typeof render>>) {
  fireEvent.press(view.getByText('Post Update'));
  await waitFor(() => expect(view.getByPlaceholderText('Share a tip, story, or update…')).toBeTruthy());
  await act(async () => { fireEvent.changeText(view.getByPlaceholderText('Share a tip, story, or update…'), 'Ferry at 9'); });
  await act(async () => { fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!); });
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  return mockCreate.mock.calls[0]![0] as Record<string, unknown>;
}

describe('posting to a trip', () => {
  beforeEach(() => mockCreate.mockClear());

  it('says it posts to the trip, offers no Highlight, and sends the tripId', async () => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} tripId="trip-1" />);
    expect(view.getByText('Posting to this trip')).toBeTruthy();
    expect(view.getByText("Only the people on this trip can see it, in the trip's Trip Posts.")).toBeTruthy();
    expect(view.queryByText('Highlight')).toBeNull();
    expect(await postUpdate(view)).toMatchObject({ tripId: 'trip-1', content: 'Ferry at 9' });
  });

  // It said "not in the public feeds" and sent a public post: Pulse, Media and search showed it to strangers.
  it('is for the people on the trip unless its author chooses otherwise', async () => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} tripId="trip-only" />);
    expect(await postUpdate(view)).toMatchObject({ tripId: 'trip-only', visibility: 'trip_only' });
  });

  it.each([
    ['Visibility, Public', 'public', "Everybody can see it: in the trip's Trip Posts, in Pulse and in Media."],
    ['Visibility, Private', 'private', 'Only you can see it.'],
  ])('%s says who will see it and sends that', async (choice, visibility, sentence) => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} tripId={`trip-${visibility}`} />);
    fireEvent.press(view.getByText('Post Update'));
    await waitFor(() => expect(view.getByLabelText(choice)).toBeTruthy());
    expect(view.getByLabelText('Visibility, Trip only').props.accessibilityState).toMatchObject({ selected: true });
    await act(async () => { fireEvent.press(view.getByLabelText(choice)); });
    expect(view.getByText(sentence)).toBeTruthy();
    await act(async () => { fireEvent.changeText(view.getByPlaceholderText('Share a tip, story, or update…'), 'Ferry at 9'); });
    await act(async () => { fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!); });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ visibility });
  });

  it('control: a post without a trip is public and has no choice for a trip', async () => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} />);
    const sent = await postUpdate(view);
    expect(sent.visibility).toBe('public');
    expect(view.queryByLabelText('Visibility, Trip only')).toBeNull();
  });

  it('control: without a trip there is no note, Highlight is offered, and no tripId is sent', async () => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} />);
    expect(view.queryByText('Posting to this trip')).toBeNull();
    expect(view.getByText('Highlight')).toBeTruthy();
    expect((await postUpdate(view)).tripId).toBeUndefined();
  });

  it('opens a shared link as an editable profile draft and only publishes on submit', async () => {
    const link = 'https://rumazi.com/posts/11111111-1111-4111-8111-111111111111';
    const view = await render(<UnifiedPostComposer onClose={() => {}} initialText={link} />);
    expect(view.getByPlaceholderText('Share a tip, story, or update…').props.value).toBe(link);
    expect(mockCreate).not.toHaveBeenCalled();
    await fireEvent.changeText(view.getByPlaceholderText('Share a tip, story, or update…'), `Worth a visit\n${link}`);
    await fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ content: `Worth a visit\n${link}` });
    expect((mockCreate.mock.calls[0]![0] as Record<string, unknown>).tripId).toBeUndefined();
  });
});

it('posts the two selected occurrences after trimming and editing the beginning', async () => {
  const event = { type: 'event' as const, id: '33333333-3333-4333-8333-000000000001', name: 'Harbor 1' };
  const place = { type: 'place' as const, id: '33333333-3333-4333-8333-000000000002', name: 'Community 2' };
  const fetch = jest.spyOn(tagging, 'fetchMentionSuggestions').mockResolvedValueOnce([event]).mockResolvedValueOnce([place]);
  try {
    mockCreate.mockClear();
    const view = await render(<UnifiedPostComposer onClose={() => {}} />);
    await fireEvent.press(view.getByText('Post Update'));
    const input = () => view.getByPlaceholderText('Share a tip, story, or update…');
    for (const [caption, choice] of [['@Har', 'Harbor 1'], ['@Harbor 1 by @Com', 'Community 2']] as const) {
      await fireEvent.changeText(input(), caption);
      await fireEvent.press(await view.findByText(choice));
    }
    expect(input().props.value).toBe('@Harbor 1 by @Community 2 ');
    await fireEvent.changeText(input(), '   🌅 ' + input().props.value);
    await fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({
      content: '🌅 @Harbor 1 by @Community 2',
      entityMentions: [{ type: 'event', id: event.id, startChar: 3, endChar: 12 },
        { type: 'place', id: place.id, startChar: 16, endChar: 28 }],
    });
  } finally { fetch.mockRestore(); }
});

it('retains the same selection and publication key when retrying a post after reopening the draft', async () => {
  const event = { type: 'event' as const, id: '33333333-3333-4333-8333-000000000001', name: 'Harbor 1' };
  const suggestions = jest.spyOn(tagging, 'fetchMentionSuggestions').mockResolvedValueOnce([event]);
  try {
    mockCreate.mockClear();
    mockCreate.mockResolvedValueOnce({ ok: false, data: null, message: 'Response lost' } as any);
    const first = await render(<UnifiedPostComposer onClose={jest.fn()} />);
    await fireEvent.press(first.getByText('Post Update'));
    const title = 'Share a tip, story, or update…';
    await fireEvent.changeText(first.getByPlaceholderText(title), '@Har');
    await fireEvent.press(await first.findByText('Harbor 1'));
    await fireEvent.press(first.getAllByText('Post Update').slice(-1)[0]!);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const payload = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload).toMatchObject({ composerPublicationOperationId: expect.any(String),
      entityMentions: [{ type: 'event', id: event.id, startChar: 0, endChar: 9 }] });
    await first.unmount();
    const second = await render(<UnifiedPostComposer onClose={jest.fn()} />);
    await waitFor(() => expect(second.getByPlaceholderText(title).props.value).toBe('@Harbor 1 '));
    await fireEvent.press(second.getAllByText('Post Update').slice(-1)[0]!);
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(2));
    expect(mockCreate.mock.calls[1]![0]).toMatchObject({ composerPublicationOperationId: payload.composerPublicationOperationId,
      entityMentions: payload.entityMentions });
    expect(suggestions).toHaveBeenCalledTimes(1);
  } finally { suggestions.mockRestore(); }
});

// The app before "Trip only" saved every trip draft as public, under a note that said it would not be in the public feeds.
describe('a trip draft that is still on the phone', () => {
  const key = (tripId: string) => composerDraftKey('draft-owner', `post:${tripId}::`);
  const older = { selectedType: 'post_update', selectedCategory: 'tip', text: 'Ferry at 9', placeName: '', media: null, vis: 'public', selectedPlace: null,
    addToPassport: false, filterId: 'original', filterIntensity: 100, locationPrivacyMode: 'none', scheduledTime: null };
  const reopen = async (tripId: string) => {
    const view = await render(<UnifiedPostComposer onClose={() => {}} tripId={tripId} />);
    await waitFor(() => expect(view.getByPlaceholderText('Share a tip, story, or update…').props.value).toBe('Ferry at 9'));
    return view;
  };
  const send = async (view: Awaited<ReturnType<typeof render>>) => {
    await act(async () => { fireEvent.press(view.getAllByText('Post Update').slice(-1)[0]!); });
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    return mockCreate.mock.calls[0]![0];
  };
  beforeEach(() => mockCreate.mockClear());

  it('from the older app keeps its words and is for the people on the trip', async () => {
    const publication = '44444444-4444-4444-8444-000000000001';
    await AsyncStorage.setItem(key('trip-old'), JSON.stringify({ ...older, publicationOperation: publication }));
    const view = await reopen('trip-old');
    expect(view.getByLabelText('Visibility, Trip only').props.accessibilityState).toMatchObject({ selected: true });
    // Still the same publication: if the older app's request did arrive, the server answers with that post and makes no second one.
    expect(await send(view)).toMatchObject({ tripId: 'trip-old', content: 'Ferry at 9', visibility: 'trip_only', composerPublicationOperationId: publication });
  });

  // The older app's request did arrive and its answer was lost: the server answers the retry with that post, which is public.
  describe('whose earlier request did arrive', () => {
    const answered = async (tripId: string, post: Record<string, unknown>) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}), close = jest.fn();
      try {
        await AsyncStorage.setItem(key(tripId), JSON.stringify({ ...older, publicationOperation: '44444444-4444-4444-8444-000000000002' }));
        mockCreate.mockResolvedValueOnce({ ok: true, data: { id: 'post-old', tripId, status: 'active', ...post } } as any);
        const view = await render(<UnifiedPostComposer onClose={close} tripId={tripId} />);
        await waitFor(() => expect(view.getByPlaceholderText('Share a tip, story, or update…').props.value).toBe('Ferry at 9'));
        expect(await send(view)).toMatchObject({ visibility: 'trip_only' });
        await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
        return [...alert.mock.calls];
      } finally { alert.mockRestore(); }
    };

    it('says that everybody can see the post, and opens it', async () => {
      const notices = await answered('trip-lost', { visibility: 'public', postStatus: 'published' });
      expect(notices.map(([title, words]) => [title, words])).toEqual([['Already posted as Public', "Everybody can see it: in the trip's Trip Posts, in Pulse and in Media."]]);
      const push = jest.spyOn(router, 'push').mockImplementation(() => {});
      try {
        notices[0]![2]!.find((b) => b.text === 'View post')!.onPress!();
        expect(push).toHaveBeenCalledWith('/post/post-old');
      } finally { push.mockRestore(); }
    });

    it('says it in the one notice of a post that waits', async () => {
      const notices = await answered('trip-waits', { visibility: 'public', postStatus: 'pending_location_exit' });
      expect(notices).toHaveLength(1);
      expect(notices[0]![0]).toBe('Posted — not live yet');
      expect(notices[0]![1]).toContain('It was already sent as Public, not as Trip only.');
    });

    it('control: says nothing about a post that is for those it was sent for', async () => {
      expect(await answered('trip-quiet', { visibility: 'trip_only' })).toEqual([]);
    });

    // Its visibility still says "public", or what was asked for, but nobody else can see it: closing without a word said that it was posted.
    it.each([
      ['deleted', { status: 'deleted' }, 'This post was deleted', 'Nobody can see it, and nothing new was posted.', []],
      ['deleted while it waited', { status: 'deleted', postStatus: 'pending_location_exit' }, 'This post was deleted', 'Nobody can see it, and nothing new was posted.', []],
      ['hidden', { status: 'hidden' }, 'This post is hidden', 'Other people cannot see it, and nothing new was posted.', []],
      ['cancelled', { postStatus: 'canceled' }, 'This post was cancelled', 'Only you can see it.', ['View pending posts', '/pending-posts']],
      ['taken down by a moderator', { postStatus: 'private' }, 'This post was taken down', 'a moderator took it down. Only you can see it.', ['View post', '/post/post-old']],
      ['a draft', { postStatus: 'draft' }, 'This post is not live', 'Only you can see it.', ['View post', '/post/post-old']],
      ['past its time', { postStatus: 'expired' }, 'This post is not live', 'Only you can see it.', ['View post', '/post/post-old']],
    ])('says that others cannot see a post that is %s', async (what, state, title, words, [opens, page]) => {
      for (const visibility of ['public', 'trip_only']) {
        mockCreate.mockClear();
        const notices = await answered(`trip-unseen-${what}-${visibility}`, { visibility, postStatus: 'published', ...state });
        expect(notices.map(([said]) => said)).toEqual([title]);
        expect(notices[0]![1]).toContain(words);
        expect(notices[0]![1]).not.toContain('Everybody');
        expect(notices[0]![2]!.map((b) => b.text)).toEqual([...(opens ? [opens] : []), 'OK']);
        if (!opens) continue;
        const push = jest.spyOn(router, 'push').mockImplementation(() => {});
        try { notices[0]![2]![0]!.onPress!(); expect(push).toHaveBeenCalledWith(page); } finally { push.mockRestore(); }
      }
    });
  });

  it('control: from the older app and private stays private', async () => {
    await AsyncStorage.setItem(key('trip-own'), JSON.stringify({ ...older, vis: 'private' }));
    expect(await send(await reopen('trip-own'))).toMatchObject({ visibility: 'private' });
  });

  it.each([['a new draft', null], ['a draft of the older app', older]])('stays public when its author has chosen that: %s', async (_what, saved) => {
    if (saved) await AsyncStorage.setItem(key('trip-chosen'), JSON.stringify(saved));
    const first = await render(<UnifiedPostComposer onClose={() => {}} tripId="trip-chosen" />);
    if (!saved) await fireEvent.press(first.getByText('Post Update'));
    await fireEvent.changeText(await first.findByPlaceholderText('Share a tip, story, or update…'), 'Ferry at 9');
    await fireEvent.press(first.getByLabelText('Visibility, Private'));
    await fireEvent.press(first.getByLabelText('Visibility, Public'));
    await first.unmount();
    expect(await send(await reopen('trip-chosen'))).toMatchObject({ visibility: 'public' });
  });
});
