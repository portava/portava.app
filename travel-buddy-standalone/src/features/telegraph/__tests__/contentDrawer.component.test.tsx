/**
 * Telegraph §6.4 — the content drawer and object-aware search, rendered.
 *
 *   "MEDIA | PLACES | PORTAVA | VOICE | GIFS | LINKS | FILES … The content
 *    drawer is a structured index over exchanged content, not a second storage
 *    copy. Object-aware search must respect current authorization and
 *    unsent/deleted state."
 *
 * The authorization and tombstone halves are the SERVER's to enforce and are
 * asserted in `artifacts/api-server/src/test/telegraphKinds.test.ts`. What this
 * file settles is the surface: that the seven tabs exist with their counts,
 * that the list is the index the server returned (never a second copy the
 * client keeps), that search runs against the server, and that a failed read
 * SAYS SO instead of showing an empty drawer.
 *
 * MODAL RULE 6 (src/components/__tests__/TESTING.md): the sheet is Modal-rooted
 * and does async work, so it lives in its own file with the Proxy Modal mock.
 *
 * SHOWN RED before commit, each reverted:
 *   • the failure branch replaced with an empty list → "a failed drawer read
 *     SAYS SO" RED.
 *   • `DRAWER_TABS` trimmed to four → the seven-tab test RED.
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — TESTING.md Rule 6.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') {
        const R = require('react');
        return ({ children, visible }: any) =>
          visible ? R.createElement(target.View, null, children) : null;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});

// NOTE: intentional stub — kindsApi reaches lib/supabase, which builds a client
// at import time and fails outside an Expo runtime. The sheet's own logic is
// the real one.
jest.mock('../kinds/kindsApi.ts', () => {
  const actual = jest.requireActual('../kinds/kindsApi.ts');
  return {
    ...actual,
    sendTypedMessage: jest.fn(),
    fetchDrawer: jest.fn(),
    searchThread: jest.fn(),
  };
});

import { ContentDrawerSheet } from '../drawer/ContentDrawerSheet.tsx';
import { fetchDrawer, searchThread, DRAWER_TABS } from '../kinds/kindsApi.ts';

const mockedFetchDrawer = fetchDrawer as jest.MockedFunction<typeof fetchDrawer>;
const mockedSearch = searchThread as jest.MockedFunction<typeof searchThread>;

const drawerData = {
  ok: true as const,
  data: {
    threadId: 't1',
    tab: null,
    tabs: DRAWER_TABS,
    counts: { MEDIA: 3, PLACES: 2, PORTAVA: 1, VOICE: 0, GIFS: 1, LINKS: 1, FILES: 0 },
    items: [
      { id: 'm1', senderId: 'u1', createdAt: 'x', tab: 'MEDIA' as const, msgType: 'text', subtype: null, previewUrl: null, title: 'the rooftop', links: [] },
      { id: 'm2', senderId: 'u1', createdAt: 'x', tab: 'LINKS' as const, msgType: 'text', subtype: null, previewUrl: null, title: null, links: ['https://example.com/bar'] },
    ],
    indexOnly: true,
    scanned: 12,
    truncated: false,
  },
};

beforeEach(() => {
  mockedFetchDrawer.mockReset();
  mockedSearch.mockReset();
});

describe('§6.4 — the content drawer', () => {
  it('renders the seven tabs with the counts the server computed', async () => {
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    expect(screen.getByTestId('telegraph-content-drawer')).toBeTruthy();
    expect(DRAWER_TABS).toHaveLength(7);
    for (const tab of DRAWER_TABS) {
      expect(screen.getByTestId(`telegraph-drawer-tab-${tab}`)).toBeTruthy();
    }
    await waitFor(() => expect(screen.getByText('Media 3')).toBeTruthy());
    expect(screen.getByText('Voice 0')).toBeTruthy();
    expect(screen.getByText('Rumazi 1')).toBeTruthy();
  });

  it('lists the index it was GIVEN — including a link row', async () => {
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('the rooftop')).toBeTruthy());
    expect(screen.getByText('https://example.com/bar')).toBeTruthy();
  });

  it('a failed drawer read SAYS SO rather than showing an empty drawer', async () => {
    mockedFetchDrawer.mockResolvedValue({ ok: false, error: 'db_error' } as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('telegraph-drawer-failed')).toBeTruthy());
    expect(screen.queryByTestId('telegraph-drawer-items')).toBeNull();
  });

  it('runs object-aware search against the server and renders the matches', async () => {
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    mockedSearch.mockResolvedValue({
      ok: true,
      data: {
        threadId: 't1', query: 'rooftop', tab: null, scanned: 12,
        results: [{ id: 'm1', senderId: 'u1', createdAt: 'x', msgType: 'text', subtype: null, tab: 'MEDIA', snippet: 'the rooftop' }],
      },
    } as any);
    const open = jest.fn();
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} onOpenMessage={open} />);
    const input = screen.getByTestId('telegraph-drawer-search-input');
    fireEvent.changeText(input, 'rooftop');
    await waitFor(() => expect(screen.getByTestId('telegraph-drawer-search-input').props.value).toBe('rooftop'));
    fireEvent(screen.getByTestId('telegraph-drawer-search-input'), 'submitEditing');
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledWith('t1', 'rooftop', null));
    await waitFor(() => expect(screen.getByTestId('telegraph-drawer-results')).toBeTruthy());
    await fireEvent.press(screen.getByText('the rooftop'));
    expect(open).toHaveBeenCalledWith('m1');
  });

  it('drops superseded searches and refuses results from another conversation', async () => {
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    let finish!: () => void;
    mockedSearch.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ok:true,data:{threadId:'t1',query:'first',tab:null,results:[{id:'m1',snippet:'Retired'}]}} as any);
    })).mockResolvedValueOnce({ok:true,data:{threadId:'wrong',query:'next',tab:null,results:[{id:'m1',snippet:'Wrong'}]}} as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    for (const term of ['first','next']) {
      await act(async () => { screen.getByTestId('telegraph-drawer-search-input').props.onChangeText(term); });
      await waitFor(() => expect(screen.getByTestId('telegraph-drawer-search-input').props.value).toBe(term));
      await act(async () => { void screen.getByTestId('telegraph-drawer-search-input').props.onSubmitEditing(); });
      await waitFor(() => expect(mockedSearch).toHaveBeenCalledWith('t1', term, null));
    }
    await act(async () => { finish(); });
    expect(screen.queryByText(/Retired|Wrong/)).toBeNull();
    expect(screen.getByTestId('telegraph-drawer-failed')).toBeTruthy();
  });

  it('renders nothing when closed', async () => {
    await render(<ContentDrawerSheet visible={false} threadId="t1" onClose={() => {}} />);
    expect(screen.queryByTestId('telegraph-content-drawer')).toBeNull();
    expect(mockedFetchDrawer).not.toHaveBeenCalled();
  });
});

describe('a failed first read', () => {
  const failure = { ok: false, error: 'db_error' } as any;
  const found = { ok: true, data: { threadId: 't1', query: 'rooftop', tab: null, results: [{ id: 'm9', tab: 'MEDIA', snippet: 'Rooftop at dusk' }] } } as any;
  const search = async () => {
    await act(async () => { screen.getByTestId('telegraph-drawer-search-input').props.onChangeText('rooftop'); });
    await act(async () => { await screen.getByTestId('telegraph-drawer-search-input').props.onSubmitEditing(); });
  };

  it('does not hide a later successful search', async () => {
    mockedFetchDrawer.mockResolvedValue(failure);
    mockedSearch.mockResolvedValue(found);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    expect(await screen.findByTestId('telegraph-drawer-failed')).toBeTruthy();
    await search();
    expect(screen.getByTestId('telegraph-drawer-results')).toBeTruthy();
    expect(screen.getByText('Rooftop at dusk')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-drawer-failed')).toBeNull();
    // Clearing the search returns to the read that failed, not to an empty drawer.
    await act(async () => { screen.getByTestId('telegraph-drawer-search-input').props.onChangeText(''); });
    expect(screen.getByTestId('telegraph-drawer-failed')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-drawer-items')).toBeNull();
  });

  it('Try again repeats the read of the open tab', async () => {
    mockedFetchDrawer.mockResolvedValueOnce(failure).mockResolvedValueOnce(drawerData as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('the rooftop')).toBeTruthy();
    expect(mockedFetchDrawer.mock.calls).toEqual([['t1', null], ['t1', null]]);
    expect(screen.queryByTestId('telegraph-drawer-failed')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('Try again repeats a failed search', async () => {
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    mockedSearch.mockResolvedValueOnce(failure).mockResolvedValueOnce(found);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    await search();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Rooftop at dusk')).toBeTruthy();
    expect(mockedSearch).toHaveBeenCalledTimes(2);
    expect(mockedFetchDrawer).toHaveBeenCalledTimes(1);
  });
});

describe('incomplete conversation replies', () => {
  it('leaves unknown counts off the tab and keeps known zero counts', async () => {
    mockedFetchDrawer.mockResolvedValue({
      ...drawerData, data: { ...drawerData.data, counts: { MEDIA: 0, PLACES: -1 } },
    } as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    expect(await screen.findByText('Media 0')).toBeTruthy();
    for (const tab of ['PLACES', 'LINKS']) {
      expect(screen.getByTestId('telegraph-drawer-tab-' + tab)).toHaveTextContent(tab.charAt(0) + tab.slice(1).toLowerCase());
      expect(screen.getByTestId('telegraph-drawer-tab-' + tab).props.accessibilityLabel).toBe(tab);
    }
  });

  it.each([
    ['missing rows', undefined],
    ['invalid links', [{ ...drawerData.data.items[0], links: null }]],
    ['lost identifier', [{ ...drawerData.data.items[0], id: ' ' }]],
    ['duplicate', [drawerData.data.items[0], drawerData.data.items[0]]],
  ])('allows retry for a damaged page with %s', async (_why, items) => {
    mockedFetchDrawer.mockResolvedValueOnce({ ...drawerData, data: { ...drawerData.data, items } } as any)
      .mockResolvedValueOnce(drawerData as any);
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    expect(screen.queryByText('Nothing shared here yet')).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('the rooftop')).toBeTruthy();
  });

  it('rejects a search hit without a message and can repeat the query', async () => {
    const data = { threadId: 't1', tab: null, query: 'roof', scanned: 10 };
    mockedFetchDrawer.mockResolvedValue(drawerData as any);
    mockedSearch.mockResolvedValueOnce({ ok: true, data: { ...data, results: [null] } } as any)
      .mockResolvedValueOnce({ ok: true, data: { ...data, results: [] } });
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    const input = screen.getByTestId('telegraph-drawer-search-input');
    await fireEvent.changeText(input, 'roof');
    await fireEvent(screen.getByTestId('telegraph-drawer-search-input'), 'submitEditing');
    await fireEvent.press(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No matches')).toBeTruthy();
    expect(mockedSearch.mock.calls).toEqual([['t1', 'roof', null], ['t1', 'roof', null]]);
  });

  it('shows the search result when the first page fails after the search is done', async () => {
    let fail!: () => void;
    mockedFetchDrawer.mockImplementationOnce(() => new Promise(resolve => {
      fail = () => resolve({ ok: false, error: 'network' });
    }));
    mockedSearch.mockResolvedValue({
      ok: true, data: { threadId: 't1', tab: null, query: 'roof', scanned: 10,
        results: [{ ...drawerData.data.items[0], snippet: 'Roof garden' }] },
    });
    await render(<ContentDrawerSheet visible threadId="t1" onClose={() => {}} />);
    const input = screen.getByTestId('telegraph-drawer-search-input');
    await fireEvent.changeText(input, 'roof');
    await fireEvent(screen.getByTestId('telegraph-drawer-search-input'), 'submitEditing');
    expect(await screen.findByText('Roof garden')).toBeTruthy();
    expect(screen.queryByLabelText('Loading shared content')).toBeNull();
    await act(async () => { fail(); });
    expect(screen.getByText('Roof garden')).toBeTruthy();
    expect(screen.queryByTestId('telegraph-drawer-failed')).toBeNull();
    await fireEvent.changeText(screen.getByTestId('telegraph-drawer-search-input'), '');
    expect(screen.getByTestId('telegraph-drawer-failed')).toBeTruthy();
  });
});
