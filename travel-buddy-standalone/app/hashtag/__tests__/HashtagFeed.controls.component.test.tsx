/**
 * Hashtag feed — the header and post controls are separate, named actions.
 *
 * Accessibility inventory: A11Y-08 (the post row was one press target around
 * the author link and the inline links), A11Y-11 (three unnamed Back buttons)
 * and A11Y-13 (the unnamed report flag). Also checks that Follow keeps its name
 * while busy and that the scope and tab choices say which one is on.
 *
 * Mounts the real screen, RichText, TagPreviewSheet and SaveButton with
 * synthetic posts. Every service is a local spy; nothing is sent.
 */
import React from 'react';
import { Alert, type AlertButton } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../../src/__fixtures__/accessibilityGroup.ts';
import {
  getHashtag, getHashtagFeed, getUserByHandle, reportHashtag, unfollowHashtag,
  type FeedPostItem,
} from '../../../src/services/hashtag.ts';
import HashtagFeedScreen from '../[slug].tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ slug: 'nightmarket' }),
}));

jest.mock('../../../src/services/hashtag.ts', () => ({
  ...jest.requireActual('../../../src/services/hashtag.ts'),
  getHashtag: jest.fn(),
  getHashtagFeed: jest.fn(),
  getUserByHandle: jest.fn(),
  followHashtag: jest.fn(),
  unfollowHashtag: jest.fn(),
  reportHashtag: jest.fn(),
}));

jest.mock('../../../src/services/collections.ts', () => ({
  ...jest.requireActual('../../../src/services/collections.ts'),
  checkSaved: jest.fn(async () => ({ saved: false, collectionIds: [], ok: true })),
}));

jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'),
  useSession: () => ({ userId: 'synthetic-viewer', isAuthed: true }),
}));

const mockLocation = { locationState: { place: { city: null } } };
jest.mock('../../../src/context/LocationContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/LocationContext.tsx'),
  useLocationContext: () => mockLocation,
}));

// NOTE: intentionally exhaustive — the real module needs a native SafeAreaProvider.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const META = {
  id: 'tag-1', slug: 'nightmarket', name: 'nightmarket', usageCount: 4,
  isFollowing: false, topCity: null, createdAt: '2026-12-01T00:00:00Z',
};

const TEXT = 'Go with @linh or @ghost to #danang';
const span = (token: string) => ({ startChar: TEXT.indexOf(token), endChar: TEXT.indexOf(token) + token.length });
const linh = { type: 'user' as const, id: 'user-linh', matchToken: 'linh', ...span('@linh') };
const ghost = { type: 'user' as const, id: 'user-ghost', matchToken: 'ghost', ...span('@ghost') };
const danang = { slug: 'danang', hashtagId: 'tag-2', ...span('#danang') };
const mai = { id: 'private-author-id', handle: 'mai_private_handle', name: 'Mai Tran', avatarUrl: null };

function post(id: string, overrides: Partial<FeedPostItem> = {}): FeedPostItem {
  return {
    id, type: 'post', content: 'Plain words', mediaUrls: [], createdAt: new Date().toISOString(),
    likeCount: 3, commentCount: 1, author: mai, tags: [], hashtagUsages: [], ...overrides,
  };
}
const richPost = () => post('post-rich', { content: TEXT, tags: [linh, { ...ghost, isBlocked: true }], hashtagUsages: [danang] });

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const names = () => screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string | undefined);
const pushes = () => jest.mocked(router.push).mock.calls.map(([to]) => to);

async function openFeed(items: FeedPostItem[], page: { hasMore?: boolean; nextCursor?: string | null } = {}) {
  jest.mocked(getHashtagFeed).mockResolvedValue({
    ok: true, data: { items, hasMore: false, nextCursor: null, tab: 'recent', scope: 'global', ...page },
  });
  await render(<HashtagFeedScreen />);
  if (items.length === 0) await screen.findByText('No recent content yet');
  else await waitFor(() => expect(screen.getAllByRole('button', { name: /^Open post/ })).toHaveLength(items.length));
}

let alertSpy: jest.SpiedFunction<typeof Alert.alert>;
const alertTitles = () => alertSpy.mock.calls.map(([title]) => title);

/** Runs a reason (or Cancel) from the nth report dialog that was opened. */
async function choose(text: string, dialog = 0) {
  const opened = alertSpy.mock.calls.filter(([title]) => title === 'Report #nightmarket');
  const choice = opened[dialog]![2]!.find((b: AlertButton) => b.text === text)!;
  await act(async () => { choice.onPress?.(); });
}

type ReportResult = Awaited<ReturnType<typeof reportHashtag>>;
function holdReport() {
  let resolve!: (value: ReportResult) => void;
  jest.mocked(reportHashtag).mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
  return (value: ReportResult) => act(async () => { resolve(value); });
}

beforeEach(() => {
  jest.clearAllMocks();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(getHashtag).mockReset().mockResolvedValue({ ok: true, data: META });
  jest.mocked(getHashtagFeed).mockReset();
  jest.mocked(reportHashtag).mockReset().mockResolvedValue({ ok: true, data: { ok: true } });
  jest.mocked(getUserByHandle).mockReset().mockResolvedValue({ ok: false });
});

describe('Hashtag feed — Back', () => {
  it('offers one named Back while the hashtag is loading', async () => {
    jest.mocked(getHashtag).mockReturnValue(new Promise(() => {}));
    await render(<HashtagFeedScreen />);
    expect(names()).toEqual(['Back']);
    expectSeparateAction(button('Back'));
    await fireEvent.press(button('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('offers only Back when the hashtag is unavailable', async () => {
    jest.mocked(getHashtag).mockResolvedValue({ ok: false, error: 'gone' });
    await render(<HashtagFeedScreen />);
    await screen.findByText('This hashtag is unavailable');
    expect(names()).toEqual(['Back']);
    expectSeparateAction(button('Back'));
    await fireEvent.press(button('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(getHashtagFeed).not.toHaveBeenCalled();
  });

  it('keeps Back separate from Follow, Save and Report once loaded', async () => {
    await openFeed([]);
    expect(screen.getAllByRole('button', { name: 'Back' })).toHaveLength(1);
    for (const name of ['Back', 'Save to collection', 'Report hashtag']) expectSeparateAction(button(name));
    await fireEvent.press(button('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(reportHashtag).not.toHaveBeenCalled();
  });
});

describe('Hashtag feed — post rows', () => {
  it('opens the post or the author, each once', async () => {
    await openFeed([post('post-a')]);
    const open = button(/^Open post/);
    const author = button(/^View author/);
    expectSeparateAction(open);
    expectSeparateAction(author);
    await fireEvent.press(open);
    expect(pushes()).toEqual(['/post/post-a']);
    await fireEvent.press(author);
    expect(pushes()).toEqual(['/post/post-a', '/u/mai_private_handle']);
  });

  it('still opens the post when its plain text is touched', async () => {
    await openFeed([post('post-a')]);
    await fireEvent.press(screen.getByText('Plain words'));
    expect(pushes()).toEqual(['/post/post-a']);
  });

  it('offers no author action on a post without an author', async () => {
    await openFeed([post('post-a', { author: null })]);
    expect(screen.queryByRole('button', { name: /author/i })).toBeNull();
    expect(button(/^Open post/).props.accessibilityLabel).toBe('Open post 1');
    expect(button(/^Open post/).props.accessibilityValue).toEqual({ text: '3 likes, 1 comment' });
    await fireEvent.press(button(/^Open post/));
    expect(pushes()).toEqual(['/post/post-a']);
  });

  it('opens a photo-only post', async () => {
    await openFeed([post('post-photo', { content: '', mediaUrls: ['https://media.invalid/private-path.jpg'] })]);
    expectSeparateAction(button(/^Open post/));
    expectSeparateAction(button(/^View author/));
    expect(JSON.stringify(names())).not.toContain('private-path');
    await fireEvent.press(button(/^Open post/));
    expect(pushes()).toEqual(['/post/post-photo']);
  });

  it('follows an inline mention or hashtag without also opening the post', async () => {
    await openFeed([richPost()]);
    await fireEvent.press(screen.getByText('@linh'));
    expect(pushes()).toEqual(['/u/linh']);
    await fireEvent.press(screen.getByText('#danang'));
    expect(pushes()).toEqual(['/u/linh', '/hashtag/danang']);
  });

  it('previews an inline mention on long press without opening anything', async () => {
    await openFeed([richPost()]);
    await fireEvent(screen.getByText('@linh'), 'longPress');
    await waitFor(() => expect(getUserByHandle).toHaveBeenCalledWith('linh'));
    expect(router.push).not.toHaveBeenCalled();
  });

  it('previews an inline hashtag on long press without opening anything', async () => {
    await openFeed([richPost()]);
    await fireEvent(screen.getByText('#danang'), 'longPress');
    await waitFor(() => expect(getHashtag).toHaveBeenLastCalledWith('danang'));
    expect(router.push).not.toHaveBeenCalled();
  });

  it('leaves the inline links outside every grouped stop', async () => {
    await openFeed([richPost()]);
    for (const link of ['@linh', '#danang']) {
      // The paragraph is the text's own stop; nothing above it may group it.
      const paragraph = screen.getByText(link).parent!;
      for (let up = paragraph.parent; up; up = up.parent) expect(up.props.accessible).not.toBe(true);
    }
  });

  it('puts only the visible author name in the labels', async () => {
    await openFeed([
      richPost(),
      post('post-deleted', { content: TEXT, tags: [{ ...ghost, isDeleted: true }] }),
      post('post-unannotated', { content: TEXT }),
    ]);
    const spoken = screen.getAllByRole('button', { name: /^(Open post|View author)/ });
    expect(spoken).toHaveLength(6);
    const all = JSON.stringify(spoken.map((b) => [b.props.accessibilityLabel, b.props.accessibilityHint, b.props.accessibilityValue]));
    expect(all).toContain('Mai Tran');
    for (const hidden of ['ghost', 'linh', 'mai_private_handle', 'private-author-id', 'post-rich', 'post-deleted']) expect(all).not.toContain(hidden);
  });

  it('tells apart several posts, even by the same author, and opens the chosen one', async () => {
    await openFeed([post('post-1'), post('post-2'), post('post-3', { author: null }), post('post-4', { author: null })]);
    const opens = screen.getAllByRole('button', { name: /^Open post/ });
    expect(opens.map((b) => b.props.accessibilityLabel)).toEqual([
      'Open post 1 by Mai Tran', 'Open post 2 by Mai Tran', 'Open post 3', 'Open post 4',
    ]);
    await fireEvent.press(button('Open post 2 by Mai Tran'));
    await fireEvent.press(button('Open post 4'));
    expect(pushes()).toEqual(['/post/post-2', '/post/post-4']);
  });

  it('loads the next page from the cursor and keeps numbering the rows', async () => {
    await openFeed([post('post-1')], { hasMore: true, nextCursor: 'cursor-1' });
    jest.mocked(getHashtagFeed).mockClear().mockResolvedValue({
      ok: true, data: { items: [post('post-2')], hasMore: false, nextCursor: null, tab: 'recent', scope: 'global' },
    });
    await fireEvent(screen.getByText('Plain words'), 'endReached');
    await waitFor(() => expect(button('Open post 2 by Mai Tran')).toBeTruthy());
    expect(getHashtagFeed).toHaveBeenCalledTimes(1);
    expect(getHashtagFeed).toHaveBeenCalledWith('nightmarket', 'recent', 'global', null, 'cursor-1');
    expect(button('Open post 1 by Mai Tran')).toBeTruthy();
  });

  it('asks for a page that failed again only when Try again is pressed', async () => {
    await openFeed([post('post-1')], { hasMore: true, nextCursor: 'cursor-2' });
    jest.mocked(getHashtagFeed).mockResolvedValue({ ok: false, status: 503, error: 'offline' });
    await fireEvent(screen.getByText('Plain words'), 'endReached');
    const again = await screen.findByRole('button', { name: 'Try again' });
    const asked = jest.mocked(getHashtagFeed).mock.calls.length;
    // The list is short now, and so its end is reached at once.
    await fireEvent(again, 'endReached');
    expect(getHashtagFeed).toHaveBeenCalledTimes(asked);
    await fireEvent.press(again);
    expect(getHashtagFeed).toHaveBeenCalledTimes(asked + 1);
  });
});

describe('Hashtag feed — Report hashtag', () => {
  it('asks for a reason and sends nothing on Cancel', async () => {
    await openFeed([]);
    const report = button('Report hashtag');
    expectSeparateAction(report);
    expect(report.props.accessibilityState).toEqual(expect.objectContaining({ busy: false, disabled: false }));
    await fireEvent.press(report);
    expect(alertTitles()).toEqual(['Report #nightmarket']);
    expect(alertSpy.mock.calls[0]![2]!.map((b) => b.text)).toEqual(['Spam', 'Misleading', 'Abusive content', 'Cancel']);
    await choose('Cancel');
    expect(reportHashtag).not.toHaveBeenCalled();
    expect(alertTitles()).toEqual(['Report #nightmarket']);
  });

  it('sends the reason once, is busy while pending, and confirms only after the reply', async () => {
    const settle = holdReport();
    await openFeed([]);
    await fireEvent.press(button('Report hashtag'));
    await choose('Misleading');
    expect(jest.mocked(reportHashtag).mock.calls).toEqual([['nightmarket', 'misleading']]);
    expect(button('Report hashtag').props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
    expect(alertTitles()).not.toContain('Reported');

    await fireEvent.press(button('Report hashtag'));
    expect(alertTitles()).toEqual(['Report #nightmarket']);
    expect(reportHashtag).toHaveBeenCalledTimes(1);

    await settle({ ok: true, data: { ok: true } });
    expect(alertTitles()).toEqual(['Report #nightmarket', 'Reported']);
    expect(button('Report hashtag').props.accessibilityState).toEqual(expect.objectContaining({ busy: false, disabled: false }));
  });

  it('sends one report when two dialogs were opened before a reason was chosen', async () => {
    const settle = holdReport();
    await openFeed([]);
    await fireEvent.press(button('Report hashtag'));
    await fireEvent.press(button('Report hashtag'));
    await choose('Spam', 0);
    await choose('Abusive content', 1);
    expect(jest.mocked(reportHashtag).mock.calls).toEqual([['nightmarket', 'spam']]);
    await settle({ ok: true, data: { ok: true } });
    expect(alertTitles().filter((title) => title === 'Reported')).toHaveLength(1);
  });

  it('reports a failure without claiming success, then allows a retry', async () => {
    jest.mocked(reportHashtag).mockResolvedValueOnce({ ok: false, error: 'Synthetic failure' });
    await openFeed([]);
    await fireEvent.press(button('Report hashtag'));
    await choose('Spam');
    expect(alertSpy).toHaveBeenLastCalledWith('Failed', 'Synthetic failure');
    expect(alertTitles()).not.toContain('Reported');
    expect(button('Report hashtag').props.accessibilityState).toEqual(expect.objectContaining({ busy: false, disabled: false }));

    await fireEvent.press(button('Report hashtag'));
    await choose('Spam', 1);
    expect(jest.mocked(reportHashtag).mock.calls).toEqual([['nightmarket', 'spam'], ['nightmarket', 'spam']]);
    expect(alertTitles().at(-1)).toBe('Reported');
  });
});

describe('Hashtag feed — Follow, scope and tabs', () => {
  const on = (role: 'button' | 'tab', labels: string[]) =>
    labels.filter((name) => screen.getByRole(role, { name }).props.accessibilityState?.selected);
  const SCOPES = ['Global', 'Current City', 'Nearby'];
  const TABS = ['Top', 'Recent', 'Events', 'People', 'Places', 'Circles', 'Trips'];

  it('keeps saying Following while an unfollow is pending and after it fails', async () => {
    let settle!: (value: Awaited<ReturnType<typeof unfollowHashtag>>) => void;
    jest.mocked(unfollowHashtag).mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    jest.mocked(getHashtag).mockResolvedValue({ ok: true, data: { ...META, isFollowing: true } });
    await openFeed([]);
    const follow = () => button('Following');
    expectSeparateAction(follow());
    expect(follow().props.accessibilityState).toEqual(expect.objectContaining({ selected: true, busy: false, disabled: false }));
    await fireEvent.press(follow());
    expect(follow().props.accessibilityState).toEqual(expect.objectContaining({ selected: true, busy: true, disabled: true }));
    await fireEvent.press(follow());
    expect(jest.mocked(unfollowHashtag).mock.calls).toEqual([['nightmarket']]);
    await act(async () => { settle({ ok: false, error: 'Synthetic failure' }); });
    expect(follow().props.accessibilityState).toEqual(expect.objectContaining({ selected: true, busy: false, disabled: false }));
  });

  it('says which scope is on and moves it with the choice', async () => {
    await openFeed([]);
    for (const name of SCOPES) expectSeparateAction(button(name));
    expect(on('button', SCOPES)).toEqual(['Global']);
    await fireEvent.press(button('Nearby'));
    await waitFor(() => expect(on('button', SCOPES)).toEqual(['Nearby']));
    expect(on('tab', TABS)).toEqual(['Recent']);
  });

  it('says which tab is on and moves it with the choice', async () => {
    await openFeed([]);
    for (const name of TABS) expectSeparateAction(screen.getByRole('tab', { name }));
    expect(on('tab', TABS)).toEqual(['Recent']);
    await fireEvent.press(screen.getByRole('tab', { name: 'People' }));
    await waitFor(() => expect(on('tab', TABS)).toEqual(['People']));
    expect(on('button', SCOPES)).toEqual(['Global']);
  });
});

describe('Hashtag feed — what the other tabs list', () => {
  it.each([
    ['Events', { id: 'ev 1', type: 'event', name: 'Harbour walk', location: 'Pier', startAt: null, endAt: null }, /Harbour walk/, '/event/ev 1'],
    ['Places', { id: 'pl-1', type: 'place', name: 'Night market', city: 'Da Nang', placeType: 'market', imageUrl: null }, /Night market/, '/place/pl-1?mention=1'],
  ])('opens one of the %s', async (tab, item, name, to) => {
    await openFeed([]);
    jest.mocked(getHashtagFeed).mockResolvedValue({ ok: true, data: { items: [item as never], hasMore: false, nextCursor: null, tab: tab.toLowerCase() as never, scope: 'global' } });
    await fireEvent.press(screen.getByRole('tab', { name: tab }));
    await fireEvent.press(await screen.findByRole('button', { name }));
    expect(pushes()).toEqual([to]);
  });

  it('names one of the People without a shown name as @handle, once (291)', async () => {
    await openFeed([]);
    jest.mocked(getHashtagFeed).mockResolvedValue({ ok: true, data: { items: [{ id: 'u-1', type: 'user', handle: 'lab_ana', name: null, avatarUrl: null } as never], hasMore: false, nextCursor: null, tab: 'people', scope: 'global' } });
    await fireEvent.press(screen.getByRole('tab', { name: 'People' }));
    expect(await screen.findAllByText('@lab_ana')).toHaveLength(1);
    expect(screen.queryByText('lab_ana')).toBeNull();
  });
});
