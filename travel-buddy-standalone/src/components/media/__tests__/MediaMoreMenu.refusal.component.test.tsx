/**
 * MediaMoreMenu — a block, mute or unfollow the server did not accept is said,
 * and never treated as done.
 *
 * The three services resolve `ok: false` instead of throwing. Synthetic IDs;
 * nothing is sent.
 */
import React from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { MediaMoreMenu } from '../MediaMoreMenu.tsx';
import { blockUser } from '../../../services/blocks.ts';
import { muteUser } from '../../../services/mutes.ts';
import { unfollowUser } from '../../../services/follows.ts';
import { deleteMedia, reportMedia, updateMediaVisibility } from '../../../services/mediaInteractions.ts';
import { MediaStoreProvider, useVisibleMedia } from '../../../stores/mediaStore.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../lib/supabase.ts',()=>{const listeners=new Set();return {isSupabaseConfigured:true,supabase:{auth:{listeners,onAuthStateChange:(cb:unknown)=>{listeners.add(cb);return {data:{subscription:{unsubscribe:()=>listeners.delete(cb)}}};}}}};});
jest.mock('../../../services/blocks.ts', () => ({ ...jest.requireActual('../../../services/blocks.ts'), blockUser: jest.fn() }));
jest.mock('../../../services/mediaInteractions.ts', () => ({ ...jest.requireActual('../../../services/mediaInteractions.ts'), reportMedia: jest.fn(), deleteMedia: jest.fn(), updateMediaVisibility: jest.fn() }));
jest.mock('../../../services/mutes.ts', () => ({ ...jest.requireActual('../../../services/mutes.ts'), muteUser: jest.fn() }));
jest.mock('../../../services/follows.ts', () => ({ ...jest.requireActual('../../../services/follows.ts'), unfollowUser: jest.fn() }));
// NOTE: intentionally exhaustive — the native safe-area provider is unavailable under jest-expo.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const alerts = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
const removed = jest.fn();
beforeEach(() => { alerts.mockClear(); removed.mockClear(); });
afterAll(() => alerts.mockRestore());

/** Open the action, press its confirmation, and forget the confirmation itself. */
async function confirm(row: string, button: string) {
  await render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} onItemRemoved={removed} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: row }));
  const choice = alerts.mock.calls[0]![2]!.find(option => option.text === button)!;
  alerts.mockClear();
  await act(async () => { await choice.onPress!(); });
}

const cases = [
  ['block', /^Block/, 'Block', blockUser, { ok: false, error: 'You are offline.' }, 'Could not block'],
  ['mute', /^Mute/, 'Mute', muteUser, { ok: false, error: 'You are offline.' }, 'Could not mute'],
  ['unfollow', /^Unfollow/, 'Unfollow', unfollowUser, { ok: false, data: null, errorKind: 'db_error', message: 'You are offline.' }, 'Could not unfollow'],
] as const;

it.each(cases)('says that a refused %s changed nothing, and keeps the item', async (_name, row, button, service, answer, title) => {
  jest.mocked(service as jest.Mock).mockResolvedValue(answer);
  await confirm(row as unknown as string, button);
  expect(service).toHaveBeenCalledTimes(1);
  expect(alerts).toHaveBeenCalledTimes(1);
  expect(alerts.mock.calls[0]![0]).toBe(title);
  expect(alerts.mock.calls[0]![1]).toContain('You are offline.');
  expect(removed).not.toHaveBeenCalled();
});

it.each(cases)('says so when the %s call itself fails, without a machine message', async (_name, row, button, service, _answer, title) => {
  jest.mocked(service as jest.Mock).mockRejectedValue(new Error('TypeError: undefined is not an object'));
  await confirm(row as unknown as string, button);
  expect(alerts.mock.calls.map(call => call[0])).toEqual([title]);
  expect(alerts.mock.calls[0]![1]).not.toContain('TypeError');
  expect(removed).not.toHaveBeenCalled();
});

it.each(cases)('a confirmed %s raises no error (control)', async (name, row, button, service) => {
  jest.mocked(service as jest.Mock).mockResolvedValue({ ok: true, data: null });
  await confirm(row as unknown as string, button);
  expect(alerts).not.toHaveBeenCalled();
  expect(removed.mock.calls).toEqual(name === 'block' ? [['media-1']] : []);
});

it('a report or a block that somebody else answers after signing in sends nothing', async () => {
  setDiscoveryViewerFromSession('me');
  jest.mocked(blockUser).mockClear();
  await render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} isGems onItemRemoved={removed} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Block/ }));
  await fireEvent.press(screen.getByRole('button', { name: /^Report/ }));
  await fireEvent.press(screen.getByRole('button', { name: /^Wrong place/ }));
  setDiscoveryViewerFromSession('other');
  for (const [, , buttons] of [...alerts.mock.calls]) for (const button of buttons!) await act(async () => { await button.onPress?.(); });
  expect(alerts).toHaveBeenCalledTimes(3);
  expect(blockUser).not.toHaveBeenCalled();
  expect(reportMedia).not.toHaveBeenCalled();
  expect(removed).not.toHaveBeenCalled();
  setDiscoveryViewerFromSession(null);
});

it.each(cases)('a %s that somebody else answers after signing in sends nothing', async (_name, row, button, service) => {
  setDiscoveryViewerFromSession('me');
  jest.mocked(service as jest.Mock).mockClear();
  await render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} onItemRemoved={removed} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByRole('button', { name: row }));
  setDiscoveryViewerFromSession('other');
  await act(async () => { await alerts.mock.calls[0]![2]!.find(option => option.text === button)!.onPress!(); });
  setDiscoveryViewerFromSession(null);
  expect(service).not.toHaveBeenCalled();
  expect(alerts).toHaveBeenCalledTimes(1);
});

describe('an owner removes their gem, or deletes their post', () => {
  const FEED = [{ id: 'media-1', gemId: 'gem-1' }];
  function Feed({ isGems }: { isGems: boolean }) {
    const items = useVisibleMedia(isGems ? 'gem' : 'post', FEED);
    return <Text>{`${items.length} shown`}</Text>;
  }
  const show = (isGems: boolean) => render(
    <MediaStoreProvider>
      <Feed isGems={isGems} />
      <MediaMoreMenu visible mediaId="media-1" gemId={isGems ? 'gem-1' : null} creatorId="me" isOwner isGems={isGems} onItemRemoved={removed} onClose={jest.fn()} />
    </MediaStoreProvider>,
  );
  const ask = async (isGems: boolean) => {
    await show(isGems);
    await fireEvent.press(screen.getByRole('button', { name: isGems ? 'Remove gem' : 'Delete' }));
    const [title, text, buttons] = alerts.mock.calls[0]!;
    alerts.mockClear();
    return { title, text, press: () => act(async () => { await buttons!.find(b => b.style === 'destructive')!.onPress!(); }) };
  };
  beforeEach(() => { setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 's1'); jest.mocked(deleteMedia).mockReset(); });
  afterEach(() => { setDiscoveryViewerFromSession(null); disposeObservedOwnerSession(); });

  it.each([
    [true, { ok: false, message: 'We could not read this gem, so nothing was removed.' }, 'Could not remove this gem'],
    [true, new Error('TypeError: undefined is not an object'), 'Could not remove this gem'],
    [false, { ok: false, message: 'You are offline.' }, 'Could not delete this post'],
  ])('a removal that failed is said, and the item stays (gem: %s)', async (isGems, answer, title) => {
    if (answer instanceof Error) jest.mocked(deleteMedia).mockRejectedValue(answer);
    else jest.mocked(deleteMedia).mockResolvedValue(answer as never);
    await (await ask(isGems)).press();
    expect(alerts.mock.calls.map(call => call[0])).toEqual([title]);
    expect(alerts.mock.calls[0]![1]).toBe(answer instanceof Error ? 'We could not confirm it. Please try again.' : answer.message);
    expect(removed).not.toHaveBeenCalled();
    expect(screen.getByText('1 shown')).toBeTruthy();
  });

  it.each([[true, 'gem-1'], [false, 'media-1']])('a removal that succeeded takes the item off the feed at once (gem: %s)', async (isGems, id) => {
    jest.mocked(deleteMedia).mockResolvedValue({ ok: true } as never);
    await (await ask(isGems)).press();
    expect(jest.mocked(deleteMedia).mock.calls).toEqual([[id]]);
    expect(alerts).not.toHaveBeenCalled();
    expect(removed.mock.calls).toEqual([['media-1']]);
    expect(screen.getByText('0 shown')).toBeTruthy();
  });

  it('an answer that arrives after somebody else has signed in changes nothing on their screen', async () => {
    jest.mocked(deleteMedia).mockImplementation(async () => { seedObservedOwnerSession('other', 's2'); return { ok: true } as never; });
    await (await ask(true)).press();
    expect(deleteMedia).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
  });

  it('asks about a gem what removing a gem does', async () => {
    const gem = await ask(true);
    expect(gem.title).toBe('Remove this gem?');
    expect(gem.text).toMatch(/for everyone, you included, and cannot be brought back/);
    expect(gem.text).toMatch(/plan .* keeps its entry/);
    expect(deleteMedia).not.toHaveBeenCalled();
  });

  it('a question somebody else answers after signing in removes nothing', async () => {
    const gem = await ask(true);
    setDiscoveryViewerFromSession('other');
    await gem.press();
    expect(deleteMedia).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
  });
});

describe('a report, and who can see a post', () => {
  const answers = [
    ['refused', { ok: false, message: 'Too many reports. Please try again later.' }, 'Too many reports. Please try again later.'],
    ['lost', new Error('TypeError: undefined is not an object'), 'We could not confirm it. Please try again.'],
  ] as const;
  const answer = (service: unknown, value: unknown) => value instanceof Error ? jest.mocked(service as jest.Mock).mockReset().mockRejectedValue(value) : jest.mocked(service as jest.Mock).mockReset().mockResolvedValue(value);
  const said = () => alerts.mock.calls.map(([title, text]) => [title, text]);
  const reasons = [['Report', 'Spam', 'spam'], ['Report', 'Misleading', 'misinformation'], ['Report', 'Inappropriate', 'nudity'], ['Report', 'Harassment', 'harassment'], ['Wrong place', 'Report wrong place', 'media_does_not_match_place']] as const;
  async function choose(row: string, button: string, props: object) {
    await render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} onItemRemoved={removed} onClose={jest.fn()} {...props} />);
    await fireEvent.press(screen.getByRole('button', { name: row }));
    const choice = alerts.mock.calls[0]![2]!.find(option => option.text === button)!;
    alerts.mockClear();
    await act(async () => { await choice.onPress!(); });
  }

  describe.each(reasons)('%s, %s', (row, button, reason) => {
    it.each(answers)('says that a report that was %s may not have arrived, and keeps the item', async (_how, value, text) => {
      answer(reportMedia, value);
      await choose(row, button, { isGems: true, gemId: 'gem-1' });
      expect(said()).toEqual([['Could not send your report', text]]);
      expect(removed).not.toHaveBeenCalled();
    });

    it('says that a report arrived, and sends the id of the gem itself', async () => {
      answer(reportMedia, { ok: true, data: { ok: true, alreadyReported: false } });
      await choose(row, button, { isGems: true, gemId: 'gem-1' });
      expect(said()).toEqual([['Report sent', 'Thank you. We will look at it.']]);
      expect(jest.mocked(reportMedia).mock.calls).toEqual([['gem-1', reason]]);
      expect(removed.mock.calls).toEqual(row === 'Wrong place' ? [['media-1']] : []);
    });
  });

  it.each<[string, object]>([['a post', {}], ['a post that names a gem', { gemId: 'gem-1' }], ['a gem without an id of its own', { isGems: true }]])('sends the id of the item for %s', async (_what, props) => {
    answer(reportMedia, { ok: true });
    await choose('Report', 'Spam', props);
    expect(jest.mocked(reportMedia).mock.calls).toEqual([['media-1', 'spam']]);
  });

  it.each(answers)('says so when a change of who can see a post was %s', async (_how, value, text) => {
    answer(updateMediaVisibility, value);
    await choose('Change visibility', 'Private', { isOwner: true });
    expect(jest.mocked(updateMediaVisibility).mock.calls).toEqual([['media-1', 'private']]);
    expect(said()).toEqual([['Could not change who can see this post', text]]);
  });
});

describe('what takes something away, and what reports it', () => {
  const inList = (name: string) => {
    for (let at = screen.getByRole('button', { name }).parent; at; at = at.parent) if (/ScrollView/.test(String(at.type))) return true;
    return false;
  };
  const show = (props: object) => render(<MediaMoreMenu visible mediaId="media-1" creatorId="creator-1" isOwner={false} onClose={jest.fn()} {...props} />);
  const names = () => screen.getAllByRole('button').map(row => row.props.accessibilityLabel);

  it('stands below the list, where it is in sight without scrolling', async () => {
    await show({ isGems: true, gemId: 'gem-1', hideable: { category: 'nightlife', topics: ['neon'] } });
    expect(names()).toEqual(['Close', 'Not interested', 'Hide', 'Hide this category (nightlife)', 'Mute #neon', 'Mute creator', 'Unfollow creator', 'Why this?', 'Report', 'Block creator', 'Wrong place']);
    expect(['Not interested', 'Why this?', 'Report', 'Block creator', 'Wrong place'].map(inList)).toEqual([true, true, false, false, false]);
  });

  it.each([[false, ['Close', 'Edit', 'Change visibility', 'Delete']], [true, ['Close', 'Remove gem']]])('an owner has their own actions only (gem: %s)', async (isGems, rows) => {
    await show({ isOwner: true, isGems });
    expect(names()).toEqual(rows);
    expect(inList(rows.at(-1)!)).toBe(false);
  });
});
